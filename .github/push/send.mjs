// Prüft alle paar Minuten, ob eine Erinnerung fällig ist, und schickt sie als Push-Nachricht.
// Läuft als GitHub Action (.github/workflows/push.yml) mit TZ=Europe/Berlin.
// Secret PUSH_GEHEIM = "<Familien-Code>|<VAPID Private Key>", erzeugt in der App unter Familie > Push-Nachrichten.
// Der passende öffentliche Schlüssel liegt in config/push. DRY=1 zeigt nur an, was gesendet würde.
// Erinnert an Termine (auch wiederkehrende), Geburtstage und die Müllabfuhr und schickt sonntags um 18 Uhr den Wochenüberblick.
import webpush from 'web-push';

const API_KEY = 'AIzaSyA40ZFUpG5i5G8337ItJ4yxnHyGPW4iKgw';
const PROJECT = 'frahm-a5202';
const APP_URL = 'https://jannikfrahm1-design.github.io/Frahm/';
const DRY = !!process.env.DRY;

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
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(val);
  if ('mapValue' in v) return obj(v.mapValue.fields);
  return null;
}
function obj(f) { const o = {}; for (const k in f || {}) o[k] = val(f[k]); return o; }
function fromDoc(d) { return Object.assign({ id: d.name.split('/').pop() }, obj(d.fields)); }
async function list(col) {
  const out = []; let tok = '';
  do {
    const r = await fetch(`${BASE}/${col}?key=${API_KEY}&pageSize=300${tok ? '&pageToken=' + tok : ''}`);
    if (!r.ok) throw new Error(`${col}: ${r.status} ${await r.text()}`);
    const j = await r.json(); (j.documents || []).forEach(d => out.push(fromDoc(d))); tok = j.nextPageToken || '';
  } while (tok);
  return out;
}
async function get(path) {
  const r = await fetch(`${BASE}/${path}?key=${API_KEY}`);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return fromDoc(await r.json());
}
// Legt das Dokument nur an, wenn es noch nicht existiert. true = wir sind die Ersten.
async function claim(id, date) {
  if (DRY) return true;
  const r = await fetch(`${BASE}/pushlog?documentId=${encodeURIComponent(id)}&key=${API_KEY}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fields: { date: { stringValue: date }, at: { integerValue: String(Date.now()) } } })
  });
  if (r.ok) return true;
  if (r.status === 409) return false;
  throw new Error(`pushlog ${id}: ${r.status} ${await r.text()}`);
}
async function del(path) { if (!DRY) await fetch(`${BASE}/${path}?key=${API_KEY}`, { method: 'DELETE' }); }

// Beim Start bis zu 5 Minuten auf Firestore warten, statt sofort abzubrechen (z. B. Kontingent kurz erschöpft).
let pushCfg;
for (let i = 0; ; i++) {
  try { pushCfg = await get('config/push'); break; }
  catch (err) { if (i >= 4) throw err; console.log('Firestore nicht erreichbar, neuer Versuch in 1 Minute:', err.message); await new Promise(r => setTimeout(r, 6e4)); }
}
if (!pushCfg || !pushCfg.vapidPublic) { console.log('Push ist in der App noch nicht eingerichtet.'); process.exit(0); }
webpush.setVapidDetails('mailto:frahm@users.noreply.github.com', pushCfg.vapidPublic, VAPID_PRIVATE);

/* ---------- Datum ---------- */
const pad = n => String(n).padStart(2, '0');
const key = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const diffDays = (a, b) => Math.round((parse(key(b)) - parse(key(a))) / 864e5);
const at = (d, hhmm) => { const [h, m] = hhmm.split(':').map(Number); const x = new Date(d); x.setHours(h, m, 0, 0); return x; };
const hm = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

// Werden in tick() für jeden Durchlauf neu gesetzt.
let now, today, tomorrow, T;
const inWin = (from, to) => now >= from && now < to;

/* ---------- Müll: gleiche Logik wie nextPickup() in index.html ---------- */
const BINS = [
  { id: 'rest', n: 'Restabfall (graue Tonne)', w: 2 },
  { id: 'bio', n: 'Bioabfall (Biotonne)', w: 2 },
  { id: 'gelb', n: 'Wertstofftonne (gelbe Tonne)', w: 2 },
  { id: 'papier', n: 'Papier (blaue Tonne)', w: 4 }
];
function nextPickup(muell, bin, from) {
  const cfg = muell && muell[bin.id]; if (!cfg) return null;
  const dates = (Array.isArray(cfg.dates) ? cfg.dates : []).slice().sort();
  const listed = dates.find(k => parse(k) >= from);
  if (listed) return parse(listed);
  if (!cfg.start) return null;
  const d = parse(cfg.start), step = (+cfg.weeks || bin.w) * 7;
  let floor = from; const last = dates[dates.length - 1];
  if (last && addDays(parse(last), Math.ceil(step / 2)) > floor) floor = addDays(parse(last), Math.ceil(step / 2));
  if (d >= floor) return d;
  const n = Math.ceil(diffDays(d, floor) / step); return addDays(d, n * step);
}

/* ---------- Wiederkehrende Termine: gleiche Regeln wie expandEvents() in index.html ----------
   repeat: 'w' jede Woche, '2w' alle 2 Wochen, 'm' jeden Monat, 'y' jedes Jahr; repeatUntil = letzter Tag; skip = gelöschte Tage. */
const isDate = k => /^\d{4}-\d\d-\d\d$/.test(k || '');
const evEnd = e => isDate(e.endDate) && e.endDate > e.date ? e.endDate : e.date;
function repNth(b, r, i) {
  if (r === 'w') return addDays(b, 7 * i);
  if (r === '2w') return addDays(b, 14 * i);
  const mo = b.getMonth() + (r === 'm' ? i : 12 * i), y = b.getFullYear(), last = new Date(y, mo + 1, 0).getDate();
  return new Date(y, mo, Math.min(b.getDate(), last));
}
// Alle Termine, die zwischen lo und hi (Datum als Text) beginnen
function expand(events, lo, hi) {
  const out = [];
  for (const e of events) {
    if (!e.title || !isDate(e.date)) continue;
    const r = ['w', '2w', 'm', 'y'].includes(e.repeat) ? e.repeat : '';
    if (!r) { if (e.date >= lo && e.date <= hi) out.push(e); continue; }
    const b = parse(e.date), span = diffDays(b, parse(evEnd(e)));
    const until = isDate(e.repeatUntil) && e.repeatUntil >= e.date ? e.repeatUntil : hi;
    const skip = new Set(Array.isArray(e.skip) ? e.skip : []), L = parse(lo);
    let i = 0;
    if (r === 'w' || r === '2w') { const st = r === 'w' ? 7 : 14, d0 = diffDays(b, L); if (d0 > 0) i = Math.floor(d0 / st); }
    else { const m0 = (L.getFullYear() - b.getFullYear()) * 12 + L.getMonth() - b.getMonth(); if (m0 > 1) i = Math.floor((m0 - 1) / (r === 'm' ? 1 : 12)); }
    for (let n = 0; n < 400; n++, i++) {
      const d = repNth(b, r, i), k = key(d);
      if (k > until || k > hi) break;
      if (k < lo || skip.has(k)) continue;
      const o = Object.assign({}, e, { id: `${e.id}~${k}`, date: k });
      if (span) o.endDate = key(addDays(d, span)); else delete o.endDate;
      out.push(o);
    }
  }
  return out;
}

/* ---------- Daten, sparsam geladen ----------
   Firestore erlaubt im kostenlosen Tarif 50.000 Lesezugriffe pro Tag, die App der Familie braucht davon auch etwas.
   Termine, Müll und Geräte höchstens alle 10 Minuten, Geburtstage (ändern sich selten) nur einmal pro Lauf. */
let cache = null, cacheAt = 0, bdays = null;
async function data() {
  if (!cache || Date.now() - cacheAt >= 10 * 6e4) {
    if (!bdays) bdays = await list('birthdays');
    const [events, muellDoc, subs] = await Promise.all([list('events'), get('config/muell'), list('push')]);
    cache = { events, bdays, muellDoc, subs }; cacheAt = Date.now();
  }
  return cache;
}

const sent = new Set(); // in diesem Lauf schon erledigt, spart Lese- und Schreibzugriffe

/* ---------- Was ist fällig? ---------- */
async function due() {
  const out = []; // {id, title, body, to?: name}
  const { events, bdays, muellDoc } = await data();

  // Müll: am Vorabend ab 18 Uhr
  if (inWin(at(today, '18:00'), at(today, '22:00'))) {
    const muell = muellDoc || {};
    const bins = BINS.filter(b => { const p = nextPickup(muell, b, tomorrow); return p && key(p) === key(tomorrow); });
    if (bins.length) out.push({ kind: 'muell', id: `muell_${key(tomorrow)}`, title: '🗑️ Morgen ist Müllabfuhr', body: bins.map(b => b.n).join(', ') + ' – heute Abend rausstellen' });
  }

  // Geburtstage: am Tag ab 8 Uhr
  if (inWin(at(today, '08:00'), at(today, '21:00'))) {
    for (const b of bdays) {
      const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(b.date || ''); if (!b.name || !m) continue;
      const y = +m[1], mo = +m[2] - 1, d = +m[3];
      let hit = today.getMonth() === mo && today.getDate() === d;
      // 29. Februar in Nicht-Schaltjahren am 28. feiern
      if (mo === 1 && d === 29 && addDays(new Date(today.getFullYear(), 1, 28), 1).getMonth() !== 1) hit = today.getMonth() === 1 && today.getDate() === 28;
      if (!hit || (y && y > today.getFullYear())) continue;
      const age = y ? today.getFullYear() - y : null, wed = /hochzeitstag/i.test(b.name);
      out.push({ kind: 'geburtstage', id: `bd_${T}_${b.id}`, title: wed ? '💍 Hochzeitstag' : '🎂 Geburtstag', body: wed ? `Heute: ${b.name}${age ? ` (${age}.)` : ''} 🎉` : `${b.name} hat heute Geburtstag${age ? ` und wird ${age}` : ''}! 🎉` });
    }
  }

  // Termine: Erinnerungen laut e.remind (Minuten vorher), Standard 24 Std, 2 Std und 30 Min. Ohne Uhrzeit zählt 9 Uhr.
  // Jede Erinnerung darf bis zur nächsten (oder höchstens 90 Minuten) verspätet kommen, nie nach Terminbeginn.
  for (const e of expand(events, T, key(addDays(today, 9)))) {
    const timed = /^\d\d:\d\d$/.test(e.time || '');
    const start = at(parse(e.date), timed ? e.time : '09:00');
    if (start <= now || start - now > 8 * 864e5) continue;
    const offs = (Array.isArray(e.remind) ? e.remind : [1440, 120, 30]).map(Number).filter(n => n > 0).sort((a, b) => b - a);
    offs.forEach((off, i) => {
      const from = new Date(start - off * 6e4);
      const next = i + 1 < offs.length ? new Date(start - offs[i + 1] * 6e4) : start;
      const to = new Date(Math.min(+from + 90 * 6e4, +next, +start));
      if (!inWin(from, to)) return;
      const days = diffDays(today, parse(e.date));
      const when = (days === 0 ? 'Heute' : days === 1 ? 'Morgen' : days === 2 ? 'Übermorgen' : `Am ${parse(e.date).getDate()}.${parse(e.date).getMonth() + 1}.`) + (timed ? (/^\d\d:\d\d$/.test(e.endTime || '') ? ` von ${e.time} bis ${e.endTime} Uhr` : ` um ${e.time} Uhr`) : '') + (/^\d{4}-\d\d-\d\d$/.test(e.endDate || '') && e.endDate > e.date ? ` bis ${parse(e.endDate).getDate()}.${parse(e.endDate).getMonth() + 1}.` : '');
      const rest = [e.place, Array.isArray(e.persons) && e.persons.length ? e.persons.join(', ') : ''].filter(Boolean).join(' · ');
      out.push({ kind: 'termine', persons: Array.isArray(e.persons) ? e.persons : [], id: `ev_${e.id}_${e.date}_${e.time || 'x'}_${off}`, title: `📅 ${e.title}`, body: when + (rest ? ' · ' + rest : '') });
    });
  }
  // Wochenüberblick: sonntags ab 18 Uhr, Montag bis Sonntag der neuen Woche
  if (now.getDay() === 0 && inWin(at(today, '18:00'), at(today, '22:00'))) out.push(weekly(events, bdays, muellDoc));
  return out;
}

/* ---------- Wochenüberblick ---------- */
const WDS = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const MOS = ['Jan.', 'Feb.', 'März', 'Apr.', 'Mai', 'Juni', 'Juli', 'Aug.', 'Sep.', 'Okt.', 'Nov.', 'Dez.'];
const BIN_SHORT = { rest: 'Restmüll', bio: 'Biotonne', gelb: 'Gelbe Tonne', papier: 'Papier' };
function bdayOn(b, d) {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(b.date || ''); if (!b.name || !m) return false;
  const y = +m[1], mo = +m[2] - 1; let day = +m[3];
  if (y && d.getFullYear() < y) return false;
  if (mo === 1 && day === 29 && new Date(d.getFullYear(), 1, 29).getMonth() !== 1) day = 28;
  return d.getMonth() === mo && d.getDate() === day;
}
function weekly(events, bdays, muellDoc) {
  const mon = tomorrow, sun = addDays(mon, 6), lines = [];
  const evs = expand(events, key(mon), key(sun));
  let nEv = 0, nBd = 0;
  for (let i = 0; i < 7; i++) {
    const d = addDays(mon, i), k = key(d), parts = [];
    evs.filter(e => e.date === k).sort((a, b) => (a.time || '').localeCompare(b.time || '')).forEach(e => { nEv++; parts.push((/^\d\d:\d\d$/.test(e.time || '') ? e.time + ' ' : '') + e.title); });
    bdays.filter(b => bdayOn(b, d)).forEach(b => { nBd++; parts.push((/hochzeitstag/i.test(b.name) ? '💍 ' : '🎂 ') + b.name); });
    const bins = BINS.filter(b => { const p = nextPickup(muellDoc || {}, b, d); return p && key(p) === k; });
    if (bins.length) parts.push('🗑️ ' + bins.map(b => BIN_SHORT[b.id]).join(', '));
    if (parts.length) lines.push(`${WDS[d.getDay()]}: ${parts.join(' · ')}`);
  }
  const head = [nEv ? `${nEv} ${nEv === 1 ? 'Termin' : 'Termine'}` : 'Keine Termine', nBd ? `${nBd} ${nBd === 1 ? 'Geburtstag' : 'Geburtstage'}` : ''].filter(Boolean).join(' · ');
  let body = head + (lines.length ? '\n' + lines.join('\n') : '\nEine ruhige Woche 😌');
  if (body.length > 700) body = body.slice(0, 690).replace(/\s+\S*$/, '') + ' …';
  return { kind: 'woche', id: `woche_${T}`, title: `🗓️ Eure Woche · ${mon.getDate()}. ${MOS[mon.getMonth()]} – ${sun.getDate()}. ${MOS[sun.getMonth()]}`, body };
}

/* ---------- Wünsche pro Handy (in der App unter Einstellungen > Benachrichtigungen) ----------
   prefs.<art> = false: diese Art nicht schicken. mine: nur Termine, bei denen die Person eingetragen ist (oder ohne Personen).
   quiet: 22 bis 7 Uhr nichts. Ältere Abos ohne diese Felder bekommen weiter alles. */
function wants(s, it) {
  const p = s.prefs || {};
  if (it.kind && p[it.kind] === false) return false;
  if (s.quiet && (now.getHours() >= 22 || now.getHours() < 7)) return false;
  if (it.kind === 'termine' && s.mine && s.name && it.persons && it.persons.length && !it.persons.includes(s.name)) return false;
  return true;
}

/* ---------- Senden ---------- */
// Bei kurzen Störungen (kein Netz, Dienst überlastet) bis zu zwei weitere Versuche; ein abgelaufenes Abo meldet sofort einen Fehler.
async function deliver(s, payload) {
  for (let n = 0; ; n++) {
    try { return await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 4 * 3600, timeout: 15000 }); }
    catch (err) {
      const brief = !err.statusCode || err.statusCode === 429 || err.statusCode >= 500;
      if (!brief || n >= 2) throw err;
      await new Promise(r => setTimeout(r, 2000 * (n + 1)));
    }
  }
}
async function tick() {
  now = process.env.NOW ? new Date(process.env.NOW) : new Date();
  today = parse(key(now)); tomorrow = addDays(today, 1); T = key(today);
  const subs = (await data()).subs;
  if (DRY && !subs.length) subs.push({ id: 'test', name: '', endpoint: 'x' });
  const items = await due();
  console.log(`${hm(now)} · ${subs.length} Handy(s) angemeldet · ${items.length} fällig`);
  for (const it of items) {
    const targets = subs.filter(s => s.endpoint && (!it.to || !s.name || s.name === it.to) && (!it.not || s.name !== it.not) && wants(s, it));
    if (!targets.length || sent.has(it.id)) continue;
    // Klappt das Eintragen ins Protokoll nicht, bleibt die Nachricht offen und kommt in der nächsten Minute noch einmal dran.
    let mine;
    try { mine = await claim(it.id, T); } catch (err) { console.log(`Später nochmal: ${it.title}: ${err.message}`); continue; }
    sent.add(it.id);
    if (!mine) continue; // schon geschickt
    const payload = JSON.stringify({ title: it.title, body: it.body, tag: it.id, url: APP_URL });
    for (const s of targets) {
      if (DRY) { console.log(`[DRY] an ${s.name || '?'}: ${it.title} – ${it.body}`); continue; }
      try { await deliver(s, payload); console.log(`gesendet an ${s.name || '?'}: ${it.title}`); }
      catch (err) {
        if (err.statusCode === 404 || err.statusCode === 410) { console.log(`Abo von ${s.name || '?'} abgelaufen, entfernt`); await del(`push/${s.id}`); }
        else console.log(`Fehler bei ${s.name || '?'}: ${err.statusCode || ''} ${err.body || err.message}`);
      }
    }
  }

  // Alte Protokoll-Einträge (älter als 14 Tage) aufräumen, einmal am Tag
  if (now.getHours() === 3 && now.getMinutes() < 15) {
    const cut = key(addDays(today, -14));
    for (const l of await list('pushlog')) if (!l.date || l.date < cut) await del(`pushlog/${l.id}`);
  }
}

// GitHub startet geplante Läufe oft verspätet. Deshalb prüft jeder Lauf mehrere Minuten lang jede Minute;
// der nächste Lauf wartet in der Warteschlange (concurrency in push.yml).
const LOOP_MIN = process.env.NOW || DRY ? 0 : 25;
const t0 = Date.now();
for (;;) {
  try { await tick(); } catch (err) { console.log('Fehler:', err.message); }
  if (Date.now() - t0 >= LOOP_MIN * 6e4) break;
  await new Promise(r => setTimeout(r, 60e3 - (Date.now() % 60e3) + 2e3));
}
