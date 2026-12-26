// Prüft die Rechenregeln der App, ohne Datenbank und ohne Netz. Start: node --test .github/tests/app.test.mjs
// App (index.html) und Push-Dienst (send.mjs) rechnen Müll und Wiederholungen getrennt aus; hier wird geprüft, dass beide dasselbe ergeben.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';

process.env.TZ = 'Europe/Berlin';
const root = new URL('../../', import.meta.url);
const html = readFileSync(new URL('index.html', root), 'utf8');
const sw = readFileSync(new URL('sw.js', root), 'utf8');
const push = readFileSync(new URL('.github/push/send.mjs', root), 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const app = scripts.find(s => s.includes('function expandEvents'));

// Schneidet eine Funktion oder Konstante am Zeilenanfang samt Klammern heraus
function part(src, head) {
  const i = src.indexOf('\n' + head); assert.ok(i >= 0, `nicht gefunden: ${head}`);
  let depth = 0, seen = false;
  for (let j = i + head.length; j < src.length; j++) {
    if ('([{'.includes(src[j])) { depth++; seen = seen || src[j] === '{' || src[j] === '['; }
    if (')]}'.includes(src[j])) { depth--; if (!depth && seen && src[j] !== ')') return src.slice(i, j + 1); }
  }
  throw new Error('kein Ende: ' + head);
}
const fn = (src, ...names) => names.map(n => part(src, 'function ' + n + '(')).join('');
const plain = o => JSON.parse(JSON.stringify(o));

const A = vm.createContext({ S: {}, MAXY: 10 });
vm.runInContext(fn(app, 'key', 'parse', 'addDays', 'diffDays', 'isLeap', 'easter', 'holidays', 'holidayOn', 'nextPickup', 'repOf', 'repUntil', 'repNth', 'expandEvents', 'evEnd', 'bdParts', 'bdayOn', 'changes')
  .replace('function easter', 'const HOL_CACHE={};function easter') +
  ';function today(){return new Date(2026,11,26)};const firebase={firestore:{FieldValue:{delete:()=>"WEG"}}};globalThis.D=Date;globalThis.setS=x=>Object.assign(S,x);', A);
const P = vm.createContext({});
vm.runInContext(push.slice(push.indexOf('const pad ='), push.indexOf('// Werden in tick()')) + fn(push, 'nextPickup') +
  '\n' + push.match(/^const isDate =.*\nconst evEnd =.*$/m)[0] + fn(push, 'repNth', 'expand') + ';globalThis.D=Date;globalThis.key=key;globalThis.parse=parse;', P);

test('Skripte sind fehlerfrei lesbar', () => { for (const s of [...scripts, sw]) new vm.Script(s); });

test('alle mitgelieferten Dateien sind da und im Offline-Speicher', () => {
  const used = [...html.matchAll(/vendor\/[\w.-]+/g)].map(m => m[0]);
  assert.ok(used.length > 10);
  for (const f of used) assert.ok(existsSync(new URL(f, root)), f);
  for (const f of used.filter(f => f.endsWith('.js'))) assert.ok(sw.includes(f.slice(7)), f + ' fehlt in sw.js');
});

test('App lädt nichts Ausführbares von fremden Servern', () => assert.equal(/<(script|link)[^>]+(src|href)="https?:/.test(html), false));

test('Wiederholungen: App und Push-Dienst sind sich einig', () => {
  const ev = [
    { id: 'w', title: 'x', date: '2026-11-02', repeat: 'w' },
    { id: 'z', title: 'x', date: '2026-01-07', repeat: '2w', skip: ['2027-01-06'] },
    { id: 'm', title: 'x', date: '2026-08-31', repeat: 'm' },
    { id: 'j', title: 'x', date: '2024-02-29', repeat: 'y' },
    { id: 'e', title: 'x', date: '2026-12-01', endDate: '2026-12-03', repeat: 'w', repeatUntil: '2027-01-15' },
    { id: 'n', title: 'x', date: '2027-01-04' }
  ];
  const lo = '2026-12-20', hi = '2027-12-31', f = l => plain(l).map(e => e.id + '|' + e.date + '|' + (e.endDate || '')).sort();
  const a = f(A.expandEvents(ev).filter(e => e.date >= lo && e.date <= hi)), b = f(P.expand(ev, lo, hi));
  assert.deepEqual(a, b);
  assert.ok(a.includes('m~2027-02-28|2027-02-28|') && a.includes('j~2027-02-28|2027-02-28|'), 'Monatsende');
  assert.ok(!a.some(x => x.startsWith('z~2027-01-06')), 'gelöschter Tag bleibt weg');
});

test('Müll: App und Push-Dienst sind sich einig, auch nach dem letzten eingetragenen Termin', () => {
  const muell = { rest: { start: '2026-12-02', weeks: 2, dates: ['2026-12-16', '2026-12-30', '2027-01-13'] }, bio: { start: '2027-01-06', weeks: 2, dates: [] }, papier: { start: '2026-12-30', weeks: 4 } };
  A.setS({ muell });
  for (const id in muell) for (let i = 0; i < 400; i++) {
    const a = A.nextPickup({ id, w: 2 }, new A.D(2026, 11, 1 + i)), b = P.nextPickup(muell, { id, w: 2 }, new P.D(2026, 11, 1 + i));
    assert.equal(A.key(a), P.key(b), id + ' Tag ' + i);
  }
});

test('Feiertage in Schleswig-Holstein', () => {
  const h = plain(A.holidays(2027));
  assert.equal(h['2027-03-26'], 'Karfreitag'); assert.equal(h['2027-05-06'], 'Christi Himmelfahrt'); assert.equal(h['2027-10-31'], 'Reformationstag');
  assert.equal(Object.keys(h).length, 12);
});

test('Geburtstag am 29. Februar', () => {
  const b = { date: '2004-02-29' };
  assert.equal(A.bdayOn(b, new A.D(2027, 1, 28)), true); assert.equal(A.bdayOn(b, new A.D(2028, 1, 28)), false); assert.equal(A.bdayOn(b, new A.D(2028, 1, 29)), true);
});

test('Speichern schreibt nur geänderte Felder', () => {
  const old = { title: 'a', time: '10:00', endTime: '11:00', fremd: 1 };
  assert.deepEqual(plain(A.changes(old, { title: 'b', time: '10:00', endTime: undefined, place: '', persons: [] })), { title: 'b', endTime: 'WEG' });
  assert.deepEqual(plain(A.changes(old, { title: 'a', time: '10:00' })), {});
  assert.deepEqual(plain(A.changes({}, { remind: [] })), { remind: [] }); // „keine Erinnerung“ ist eine bewusste Wahl
});
