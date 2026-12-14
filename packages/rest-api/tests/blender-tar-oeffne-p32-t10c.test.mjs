/**
 * P32-T10 (c) Schritt A (Pruefung ahorn 9b55a662 F1c/F1d/W1/W4): baueEingabeTar mit asynchronem oeffne, Oeffnungsfehler als Codefehler, Abbruch ueber signal.
 * Kein Docker, kein Blender, keine Datenbank. Lauf erst in der Testphase (gebuendelt).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { baueEingabeTar } from '../dist/services/blender-tar.js';

const MIB = 1024 * 1024;
const G = { maxBytes: MIB, maxDateien: 10 };
const sha = (b) => createHash('sha256').update(b).digest('hex');
async function sammle(strom) { const teile = []; for await (const c of strom) teile.push(c); return Buffer.concat(teile); }
function datei(pfad, inhalt, oeffne, shaWert) {
  const b = Buffer.from(inhalt);
  return { pfad, groesse: b.length, sha256: shaWert ?? sha(b), oeffne: oeffne ?? (() => Readable.from([b])) };
}
const warte = () => new Promise((r) => setImmediate(r));

test('F1c: asynchrones oeffne wird mit await geoeffnet und ergibt ein gueltiges Tar', async () => {
  const b = Buffer.from('inhalt');
  let aufrufe = 0;
  const d = datei('assets/a.png', 'inhalt', async () => { aufrufe++; await warte(); return Readable.from([b]); });
  const t = await sammle(baueEingabeTar([d], '{"x":1}', G));
  assert.equal(aufrufe, 1);
  assert.ok(t.includes(Buffer.from('assets/a.png')));
  assert.ok(t.includes(Buffer.from('inhalt')));
});

test('F1c: Oeffnungsfehler (async und synchron) kommt mit seinem Code als Fehler des Stroms an', async () => {
  const fehler = (code) => Object.assign(new Error('x'), { code });
  await assert.rejects(sammle(baueEingabeTar([datei('assets/a.png', 'a', async () => { throw fehler('pfad_ungueltig'); })], '{}', G)), (e) => e.code === 'pfad_ungueltig');
  await assert.rejects(sammle(baueEingabeTar([datei('assets/a.png', 'a', () => { throw fehler('bereich_ungueltig'); })], '{}', G)), (e) => e.code === 'bereich_ungueltig');
  await assert.rejects(sammle(baueEingabeTar([datei('assets/a.png', 'a', async () => { throw 'kein Error'; })], '{}', G)), (e) => e.code === 'oeffnen_fehlgeschlagen');
});

test('F1d: andere sha256 als im Index -> sha256_abweichend (Aufrufer macht daraus eingabe_veraltet), kein Teilerfolg', async () => {
  await assert.rejects(sammle(baueEingabeTar([datei('assets/a.png', 'alt', undefined, sha(Buffer.from('neu')))], '{}', G)), (e) => e.code === 'sha256_abweichend');
  await assert.rejects(sammle(baueEingabeTar([datei('assets/a.png', 'alt', async () => Readable.from([Buffer.from('ganzandere')]))], '{}', G)), (e) => e.code === 'groesse_abweichend');
});

test('W1: Abbruch waehrend des Lesens zerstoert den Strom UND die geoeffnete Quelle', async () => {
  const ac = new AbortController();
  const quelle = new Readable({ read() {} });
  quelle.push(Buffer.from('abc'));
  const d = { pfad: 'assets/a.png', groesse: 10, sha256: H64(), oeffne: async () => quelle };
  const p = sammle(baueEingabeTar([d], '{}', { ...G, signal: ac.signal }));
  await warte(); await warte();
  ac.abort();
  await assert.rejects(p, (e) => e.code === 'abgebrochen');
  await warte();
  assert.equal(quelle.destroyed, true);
});

test('W1: bereits abgebrochenes Signal -> abgebrochen, oeffne wird nie aufgerufen', async () => {
  const ac = new AbortController();
  ac.abort();
  let aufrufe = 0;
  const d = datei('assets/a.png', 'a', () => { aufrufe++; return Readable.from([Buffer.from('a')]); });
  await assert.rejects(sammle(baueEingabeTar([d], '{}', { ...G, signal: ac.signal })), (e) => e.code === 'abgebrochen');
  assert.equal(aufrufe, 0);
});

test('W1: Abbruch, waehrend oeffne noch laeuft -> die spaet gelieferte Quelle wird geschlossen', async () => {
  const ac = new AbortController();
  let spaet = null;
  const d = { pfad: 'assets/a.png', groesse: 3, sha256: H64(), oeffne: () => new Promise((res) => { setTimeout(() => { spaet = new Readable({ read() {} }); res(spaet); }, 30); }) };
  const p = sammle(baueEingabeTar([d], '{}', { ...G, signal: ac.signal }));
  await warte();
  ac.abort();
  await assert.rejects(p, (e) => e.code === 'abgebrochen');
  await new Promise((r) => setTimeout(r, 80));
  assert.ok(spaet);
  assert.equal(spaet.destroyed, true);
});

function H64() { return 'a'.repeat(64); }
