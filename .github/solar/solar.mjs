// Holt alle 2 Minuten die Werte der Solaranlage aus iSolarCloud (Sungrow) und legt sie in Firestore ab (config/solar).
// Läuft als GitHub Action (.github/workflows/solar.yml).
// Die iSolarCloud-Zugangsdaten gibt man in der App ein (Einstellungen > Solaranlage). Die App verschlüsselt sie
// mit dem öffentlichen Push-Schlüssel; nur diese Action kann sie mit dem geheimen Teil aus PUSH_GEHEIM wieder lesen.
// Es werden nur Werte gelesen, an der Anlage wird nichts verändert. DRY=1 zeigt nur an, was gespeichert würde.
import crypto from 'node:crypto';

const API_KEY = 'AIzaSyA40ZFUpG5i5G8337ItJ4yxnHyGPW4iKgw';
const PROJECT = 'frahm-a5202';
const DRY = !!process.env.DRY;
const GATEWAYS = { eu: 'https://gateway.isolarcloud.eu', int: 'https://gateway.isolarcloud.com.hk', cn: 'https://gateway.isolarcloud.com', au: 'https://augateway.isolarcloud.com' };

const [CODE, VAPID_PRIVATE] = String(process.env.PUSH_GEHEIM || '').split('|').map(s => s.trim());
if (!CODE || !VAPID_PRIVATE) { console.log('Secret PUSH_GEHEIM fehlt, nichts zu tun.'); process.exit(0); }
const BASE = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents/families/${CODE}`;

/* ---------- Firestore REST ---------- */
function val(v) {
  if (!v) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(val);
  if ('mapValue' in v) { const o = {}; for (const k in v.mapValue.fields || {}) o[k] = val(v.mapValue.fields[k]); return o; }
  return null;
}
function enc(v) {
  if (v === null || v === undefined || (typeof v === 'number' && !isFinite(v))) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(enc) } };
  if (typeof v === 'object') { const f = {}; for (const k in v) f[k] = enc(v[k]); return { mapValue: { fields: f } }; }
  return { stringValue: String(v) };
}
async function get(path) {
  const r = await fetch(`${BASE}/${path}?key=${API_KEY}`);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Firestore ${path}: ${r.status}`);
  const d = await r.json(); const o = {};
  for (const k in d.fields || {}) o[k] = val(d.fields[k]);
  return o;
}
async function put(path, data) {
  if (DRY) { console.log('[DRY]', path, JSON.stringify(data)); return; }
  const fields = {}; for (const k in data) fields[k] = enc(data[k]);
  const r = await fetch(`${BASE}/${path}?key=${API_KEY}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fields }) });
  if (!r.ok) throw new Error(`Firestore ${path}: ${r.status} ${await r.text()}`);
}

/* ---------- Zugangsdaten entschlüsseln (ECDH P-256 + AES-GCM, Gegenstück in index.html) ---------- */
function decrypt(z) {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(Buffer.from(VAPID_PRIVATE, 'base64url'));
  const shared = ecdh.computeSecret(Buffer.from(z.epk, 'base64url'));
  const key = crypto.createHash('sha256').update(Buffer.concat([shared, Buffer.from('frahm-solar')])).digest();
  const ct = Buffer.from(z.ct, 'base64url');
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(z.iv, 'base64url'));
  d.setAuthTag(ct.subarray(ct.length - 16));
  return JSON.parse(Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]).toString('utf8'));
}

/* ---------- iSolarCloud ---------- */
class ApiError extends Error { constructor(code, msg) { super(`${msg || 'Fehler'} (${code})`); this.code = code; } }
let acc = null, accKey = '', token = '', psId = '', psName = '', lastSig = '', lastWrite = 0;

async function call(path, body, auth = true) {
  const r = await fetch(acc.gw + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json;charset=UTF-8', 'x-access-key': acc.secret, sys_code: '901', lang: '_de_DE' },
    body: JSON.stringify(Object.assign({ appkey: acc.appkey, lang: '_de_DE' }, auth ? { token } : {}, body))
  });
  const text = await r.text();
  let j; try { j = JSON.parse(text); } catch { throw new ApiError('HTTP ' + r.status, text.slice(0, 120)); }
  if (j.result_code === undefined) throw new ApiError(path.split('/').pop(), `unerwartete Antwort ${r.status}: ${text.replace(/"token"\s*:\s*"[^"]*"/g, '"token":"…"').slice(0, 160)}`);
  if (String(j.result_code) !== '1') throw new ApiError(j.result_code, `${j.result_msg} [${path.split('/').pop()}]`);
  return j.result_data || {};
}
async function login() {
  const d = await call('/openapi/login', { user_account: acc.user, user_password: acc.pass }, false);
  if (String(d.login_state) !== '1' || !d.token) {
    const why = { '-1': 'Benutzername oder Passwort falsch', '0': 'Passwort falsch', '2': 'Konto gesperrt', '-2': 'Konto existiert nicht' }[String(d.login_state)];
    throw new ApiError('login ' + d.login_state, why || d.msg || 'Anmeldung fehlgeschlagen');
  }
  token = d.token;
}
async function findPlant() {
  const d = await call('/openapi/getPowerStationList', { curPage: 1, size: 10 });
  const list = d.pageList || [];
  if (!list.length) throw new ApiError('keine Anlage', 'In diesem Konto wurde keine Anlage gefunden');
  psId = String(list[0].ps_id); psName = list[0].ps_name || '';
}

// Messpunkte der ganzen Anlage (Quelle: Community-Integrationen wie pysolarcloud; Einheiten W, Wh, %).
const POINTS = { 83033: 'Leistung', 83067: 'PV-Leistung', 83022: 'Ertrag heute', 83024: 'Ertrag gesamt', 83252: 'Akku', 83129: 'Akku (alt)',
  83549: 'Netz', 83106: 'Verbrauch', 83118: 'Verbrauch heute', 83119: 'Einspeisung heute', 83102: 'Bezug heute', 83324: 'Akku laden', 83325: 'Akku entladen' };
// Werte eines Geräts (Wechselrichter). Punkt-Nummern laut Community-Projekten (GoSungrow, octo42/isolarcloud).
const HYBRID = { 13003: 'pv', 13112: 'today', 13134: 'total', 13119: 'load', 13141: 'soc', 13121: 'exportW', 13149: 'buyW',
  13126: 'battChargeW', 13150: 'battDisW', 13199: 'loadToday', 13122: 'feedToday', 13147: 'buyToday', 13011: 'acW' };
const STRING = { 24: 'pv', 1: 'today', 2: 'total' };
let mode = '', dev = null;
const num = v => v !== undefined && v !== null && v !== '' && !isNaN(+v) ? +v : undefined;
async function plantPoints(bearer) {
  const body = { ps_id_list: [psId], point_id_list: Object.keys(POINTS) };
  const r = await fetch(acc.gw + '/openapi/platform/getPowerStationRealTimeData', {
    method: 'POST', headers: { 'content-type': 'application/json;charset=UTF-8', 'x-access-key': acc.secret, sys_code: '901', authorization: 'Bearer ' + token },
    body: JSON.stringify(Object.assign({ appkey: acc.appkey, lang: '_de_DE', token }, body))
  });
  const j = await r.json().catch(() => ({}));
  if (String(j.result_code) !== '1') throw new ApiError('plant ' + r.status, j.result_msg || j.error || 'Fehler');
  const row = ((j.result_data || {}).device_point_list || [])[0] || {}, p = {};
  for (const id in POINTS) { const v = num(row['p' + id]); if (v !== undefined) p[id] = v; }
  if (!Object.keys(p).length) throw new ApiError('plant leer', 'keine Werte');
  const soc = p[83252] ?? p[83129];
  return { pv: p[83067] ?? p[83033] ?? null, today: p[83022] ?? null, total: p[83024] ?? null,
    soc: soc === undefined ? null : (soc <= 1 ? Math.round(soc * 1000) / 10 : soc), grid: p[83549] ?? null, gridSign: 0, load: p[83106] ?? null,
    loadToday: p[83118] ?? null, feedToday: p[83119] ?? null, buyToday: p[83102] ?? null,
    raw: Object.fromEntries(Object.entries(p).map(([id, v]) => ['p' + id, v])) };
}
async function devicePoints() {
  if (!dev) {
    const d = await call('/openapi/getDeviceList', { ps_id: psId, curPage: 1, size: 50 });
    const list = d.pageList || [];
    console.log('Geräte:', list.map(x => `${x.device_type}:${x.device_name || x.type_name || ''}`).join(', '));
    dev = list.find(x => +x.device_type === 14) || list.find(x => +x.device_type === 1);
    if (!dev) throw new ApiError('kein Gerät', 'Kein Wechselrichter gefunden (' + list.map(x => x.device_type).join(',') + ')');
  }
  const map = +dev.device_type === 14 ? HYBRID : STRING;
  const d = await call('/openapi/getDeviceRealTimeData', { device_type: +dev.device_type, ps_key_list: [dev.ps_key], point_id_list: Object.keys(map) });
  const row = ((d.device_point_list || [])[0] || {}).device_point || (d.device_point_list || [])[0] || {};
  const v = {}, raw = {};
  for (const id in map) { const x = num(row['p' + id]); if (x !== undefined) { v[map[id]] = x; raw['p' + id] = x; } }
  if (!Object.keys(v).length) throw new ApiError('Gerät leer', 'keine Werte: ' + Object.keys(row).slice(0, 12).join(','));
  const soc = v.soc;
  return { pv: v.pv ?? null, today: v.today ?? null, total: v.total ?? null,
    soc: soc === undefined ? null : (soc <= 1 ? Math.round(soc * 1000) / 10 : soc),
    grid: v.buyW !== undefined || v.exportW !== undefined ? (v.buyW || 0) - (v.exportW || 0) : null, gridSign: 1,
    load: v.load ?? null, loadToday: v.loadToday ?? null, feedToday: v.feedToday ?? null, buyToday: v.buyToday ?? null,
    batt: v.battChargeW !== undefined || v.battDisW !== undefined ? (v.battChargeW || 0) - (v.battDisW || 0) : null, raw };
}
// Einmal pro Lauf: alle Messpunkte des Geräts abfragen und in config/solarDebug ablegen (nur Zahlen, keine Zugangsdaten).
let debugDone = false;
async function debugPoints() {
  if (debugDone || !dev) return; debugDone = true;
  const all = {};
  for (let a = 13000; a < 13300; a += 50) {
    const ids = Array.from({ length: 50 }, (_, i) => String(a + i));
    try {
      const d = await call('/openapi/getDeviceRealTimeData', { device_type: +dev.device_type, ps_key_list: [dev.ps_key], point_id_list: ids });
      const row = ((d.device_point_list || [])[0] || {}).device_point || {};
      for (const k in row) if (/^p\d+$/.test(k) && num(row[k]) !== undefined) all[k] = num(row[k]);
    } catch (e) { all['err' + a] = e.message.slice(0, 80); }
  }
  // Weitere Geräte (z. B. Stromzähler Typ 7, Akku Typ 43) ebenfalls auflisten
  const devs = {};
  try {
    const d = await call('/openapi/getDeviceList', { ps_id: psId, curPage: 1, size: 50 });
    for (const x of d.pageList || []) {
      const t = +x.device_type; devs['t' + t] = (x.device_name || x.type_name || '') + '';
      if (t === +dev.device_type) continue;
      const base = t === 7 ? 8000 : t === 43 ? 58600 : 0; if (!base) continue;
      for (let a = base; a < base + 200; a += 50) {
        const ids = Array.from({ length: 50 }, (_, i) => String(a + i));
        try {
          const r = await call('/openapi/getDeviceRealTimeData', { device_type: t, ps_key_list: [x.ps_key], point_id_list: ids });
          const row = ((r.device_point_list || [])[0] || {}).device_point || {};
          for (const k in row) if (/^p\d+$/.test(k) && num(row[k]) !== undefined) all['t' + t + '_' + k] = num(row[k]);
        } catch (e) { all['err' + t + '_' + a] = e.message.slice(0, 80); }
      }
    }
  } catch (e) { devs.err = e.message.slice(0, 80); }
  await put('config/solarDebug', { at: Date.now(), type: +dev.device_type, devices: devs, points: all });
}
async function realtime() {
  if (mode !== 'device') {
    try { const r = await plantPoints(); mode = 'plant'; return r; }
    catch (e) { if (mode === 'plant') throw e; console.log('Anlagenwerte nicht verfügbar:', e.message, '- nehme Gerätewerte'); }
  }
  const r = await devicePoints(); mode = 'device'; return r;
}

// Verlauf für die Diagramme: heute bei jeder Änderung ein Punkt (config/solarTag), dazu die Tagessummen der letzten 60 Tage (config/solarTage).
const pad = n => String(n).padStart(2, '0');
// Firestore sparen (kostenloses Tageslimit!): Verlauf nur einmal pro Lauf lesen, danach im Speicher fortschreiben.
let tagCache = null, tageCache = null, tageSig = '';
async function getTag() { if (!tagCache) tagCache = (await get('config/solarTag')) || {}; return tagCache; }
async function history(d) {
  const now = new Date(), day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const t = now.getHours() * 60 + now.getMinutes();
  const tag = await getTag();
  let pts = tag && tag.date === day && Array.isArray(tag.pts) ? tag.pts : [];
  pts = pts.filter(x => x && x.t < t);
  pts.push({ t, pv: d.pv, load: d.load, soc: d.soc, grid: d.grid, lt: d.loadToday, bt: d.buyToday, ft: d.feedToday });
  tagCache = { date: day, pts: pts.slice(-800) };
  await put('config/solarTag', tagCache);
  if (!tageCache) tageCache = (await get('config/solarTage')) || {};
  const tage = tageCache;
  const days = tage.days && typeof tage.days === 'object' ? tage.days : {};
  days[day] = { pv: d.today, feed: d.feedToday, buy: d.buyToday, load: d.loadToday };
  const keep = Object.keys(days).sort().slice(-60);
  tageCache = { days: Object.fromEntries(keep.map(k => [k, days[k]])) };
  const sig = JSON.stringify(days[day]);
  if (sig !== tageSig) { tageSig = sig; await put('config/solarTage', tageCache); }
}

async function tick() {
  const z = await get('config/solarZugang');
  if (!z || !z.ct) { if (acc) console.log('Solaranlage wurde in der App getrennt.'); acc = null; return; }
  const k = z.ct;
  if (k === accKey && !acc) return; // unlesbare Zugangsdaten, schon gemeldet
  if (k !== accKey) { mode = ''; dev = null;
    let c;
    try { c = decrypt(z); }
    catch (e) { await put('config/solar', { ok: false, msg: 'Zugangsdaten konnten nicht gelesen werden. Bitte in der App neu eingeben.', errAt: Date.now() }); accKey = k; acc = null; return; }
    acc = { appkey: c.appkey, secret: c.secret, user: c.user, pass: c.pass, gw: GATEWAYS[c.region] || GATEWAYS.eu };
    accKey = k; token = ''; psId = '';
    console.log('Zugangsdaten geladen.');
  }
  try {
    if (!token) {
      try { await login(); }
      catch (e) {
        if (!/appkey/i.test(e.message)) throw e;
        // Anderes Rechenzentrum probieren, falls das Konto nicht in Europa angelegt ist
        let ok = false;
        for (const [r, gw] of Object.entries(GATEWAYS)) {
          if (gw === acc.gw) continue;
          const old = acc.gw; acc.gw = gw;
          try { await login(); ok = true; console.log('Rechenzentrum:', r); break; } catch (e2) { console.log(r, e2.message); acc.gw = old; }
        }
        if (!ok) { const ak = acc.appkey || ''; throw new ApiError(e.code, `${e.message.replace(/ \(.*\)$/, '')}: Appkey passt nicht (eingegeben: ${ak.length} Zeichen${/^[0-9A-F]+$/i.test(ak) ? '' : ', enthält Sonderzeichen'})`); }
      }
    }
    if (!psId) await findPlant();
    let p;
    try { p = await realtime(); }
    catch (e) { // Anmeldung abgelaufen: einmal neu anmelden
      if (!/E00003|token/i.test(e.message)) throw e;
      await login(); p = await realtime();
    }
    const data = Object.assign({ ok: true, at: Date.now(), msg: '', name: psName }, p);
    // Ohne Zähler-Livewerte: Hausverbrauch und Netz aus der Zunahme der Tageszähler der letzten 10–30 Minuten schätzen
    if (data.load == null && data.loadToday != null) {
      try {
        const now = new Date(), t = now.getHours() * 60 + now.getMinutes(), day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
        const tag = await getTag();
        const ref = (tag && tag.date === day && Array.isArray(tag.pts) ? tag.pts : []).filter(x => x && x.lt != null && x.t <= t - 10 && x.t >= t - 30).sort((a, b) => a.t - b.t)[0];
        if (ref) {
          const dt = (t - ref.t) / 60, rate = (a, b) => a != null && b != null ? Math.max(0, a - b) / dt : null;
          // Zähler zählen in 100-Wh-Schritten. Ohne Zunahme gibt es keine verlässliche Aussage, dann lieber nichts anzeigen als „0 W“.
          const ld = rate(data.loadToday, ref.lt);
          if (ld > 0) { data.load = Math.round(ld); data.est = true; }
          const buy = rate(data.buyToday, ref.bt), feed = rate(data.feedToday, ref.ft);
          if (data.grid == null && (buy > 0 || feed > 0)) { data.grid = Math.round((buy || 0) - (feed || 0)); data.gridSign = 1; data.est = true; }
        }
      } catch (e) { console.log('Schätzung:', e.message); }
    }
    // Nur schreiben, wenn sich etwas geändert hat (Sungrow liefert etwa alle 5 Minuten neue Zahlen), spätestens alle 15 Minuten
    const sig = JSON.stringify(p);
    if (sig === lastSig && Date.now() - lastWrite < 15 * 6e4) { console.log('unverändert'); return; }
    lastSig = sig; lastWrite = Date.now();
    await put('config/solar', data);
    await history(data).catch(e => console.log('Verlauf:', e.message));
    console.log(`Solar: ${data.pv ?? '?'} W, heute ${data.today ?? '?'} Wh, Akku ${data.soc ?? '-'} %`);
  } catch (e) {
    token = '';
    if (/x-access-key|E912/i.test(e.message)) { const sk = acc.secret || ''; e.message = `Secret Key passt nicht (eingegeben: ${sk.length} Zeichen)`; }
    console.log('Solar-Fehler:', e.message);
    const old = await get('config/solar').catch(() => null);
    await put('config/solar', Object.assign({}, old || {}, { ok: false, msg: e.message, errAt: Date.now() }));
  }
}

// Wie bei den Push-Nachrichten: ein Lauf arbeitet 25 Minuten lang und fragt alle 2 Minuten ab.
const LOOP_MIN = process.env.NOW || DRY ? 0 : 25;
const t0 = Date.now();
for (;;) {
  try { await tick(); } catch (err) { console.log('Fehler:', err.message); }
  if (Date.now() - t0 >= LOOP_MIN * 6e4) break;
  await new Promise(r => setTimeout(r, 120e3 - (Date.now() % 120e3) + 5e3));
}
