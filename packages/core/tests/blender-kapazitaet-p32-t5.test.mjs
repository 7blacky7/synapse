/**
 * P32-T13 (T5): Kapazitaet des Server-Knotens. Rein, keine Datenbank, kein Docker. Kurze Zeiten ueber kleine Fristen/Intervalle.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { BlenderKapazitaet, BlenderKapazitaetFehler, pruefeBlenderPlatz, blenderKapazitaetEinstellung, blenderReserveMb, BLENDER_KAPAZITAET_STANDARD } from '../dist/services/blender-kapazitaet.js';

const GROSS = { ramFreiMb: 64000, ramGesamtMb: 64000 };
const E = (t = {}) => blenderKapazitaetEinstellung({ pruefIntervallMs: 15, ...t });
const K = (t = {}, lage = GROSS) => new BlenderKapazitaet({ einstellung: { pruefIntervallMs: 15, ...t }, lage: () => lage });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
function signal() {
  const s = { aborted: false, h: new Set(), addEventListener(_t, f) { this.h.add(f); }, removeEventListener(_t, f) { this.h.delete(f); }, abort() { this.aborted = true; for (const f of [...this.h]) f(); } };
  return s;
}
const fehlerCode = (p) => p.then(() => null, (e) => (e instanceof BlenderKapazitaetFehler ? e.code : 'anderer:' + e.message));

test('Reserve = Groesseres aus 4 GB und 25 % des Gesamtspeichers; Einstellung ungueltig -> Fehler', () => {
  assert.equal(blenderReserveMb({ ramFreiMb: 1, ramGesamtMb: 8000 }, E()), 4096);
  assert.equal(blenderReserveMb({ ramFreiMb: 1, ramGesamtMb: 64000 }, E()), 16000);
  assert.throws(() => blenderKapazitaetEinstellung({ kernDeckel: 0 }), /blender_kapazitaet_ungueltig/);
  assert.throws(() => blenderKapazitaetEinstellung({ reserveAnteil: 1 }), /blender_kapazitaet_ungueltig/);
  assert.equal(BLENDER_KAPAZITAET_STANDARD.renderMax, 1);
});

test('K2: Render-Spitze wird nur abgezogen, wenn gerade KEIN Render laeuft', () => {
  const lage = { ramFreiMb: 6000, ramGesamtMb: 16000 };
  const e = E({ kernDeckel: 8 });
  assert.equal(pruefeBlenderPlatz('bearbeitung', lage, { render: 0, bearbeitung: 0 }, e).plaetzeRam, 1);
  assert.equal(pruefeBlenderPlatz('bearbeitung', lage, { render: 1, bearbeitung: 0 }, e).plaetzeRam, 3);
});

test('Platzurteil: ein Render zur Zeit, zu wenig Speicher, zu wenig Kerne, Lage unbekannt', () => {
  const e = E({ kernDeckel: 4 });
  assert.equal(pruefeBlenderPlatz('render', GROSS, { render: 1, bearbeitung: 0 }, e).grund, 'render_belegt');
  assert.equal(pruefeBlenderPlatz('render', GROSS, { render: 0, bearbeitung: 0 }, e).frei, true);
  assert.equal(pruefeBlenderPlatz('bearbeitung', { ramFreiMb: 4500, ramGesamtMb: 16000 }, { render: 0, bearbeitung: 0 }, e).grund, 'zu_wenig_speicher');
  assert.equal(pruefeBlenderPlatz('render', { ramFreiMb: 5000, ramGesamtMb: 16000 }, { render: 0, bearbeitung: 0 }, e).grund, 'zu_wenig_speicher');
  assert.equal(pruefeBlenderPlatz('bearbeitung', GROSS, { render: 0, bearbeitung: 2 }, e).grund, 'zu_wenig_kerne');
  assert.equal(pruefeBlenderPlatz('bearbeitung', { ramFreiMb: Number.NaN, ramGesamtMb: 1 }, { render: 0, bearbeitung: 0 }, e).grund, 'lage_unbekannt');
});

test('FIFO: Standard ein Container zur Zeit, die Wartenden starten in Reihenfolge', async () => {
  const k = K();
  const reihe = [];
  const a = await k.erwerbe('bearbeitung');
  const pb = k.erwerbe('bearbeitung').then((f) => { reihe.push('B'); return f; });
  const pc = k.erwerbe('bearbeitung').then((f) => { reihe.push('C'); return f; });
  await pause(40);
  assert.deepEqual(reihe, []);
  assert.equal(k.zustand().wartend, 2);
  a.freigeben();
  const b = await pb;
  assert.deepEqual(reihe, ['B']);
  b.freigeben();
  const c = await pc;
  c.freigeben();
  assert.deepEqual(reihe, ['B', 'C']);
  assert.deepEqual(k.zustand().belegung, { render: 0, bearbeitung: 0 });
});

test('Hoechstens ein Render gleichzeitig, auch bei viel Platz; freigeben ist idempotent', async () => {
  const k = K({ kernDeckel: 8 });
  const r1 = await k.erwerbe('render');
  let zweiter = false;
  const p2 = k.erwerbe('render').then((f) => { zweiter = true; return f; });
  await pause(40);
  assert.equal(zweiter, false);
  r1.freigeben();
  r1.freigeben();
  const r2 = await p2;
  assert.equal(k.zustand().belegung.render, 1);
  r2.freigeben();
  assert.equal(k.zustand().belegung.render, 0);
});

test('Wartefrist: Fehler mit Grund; volle Warteschlange sofort; Abbruch ueber Signal', async () => {
  const k = K({ warteschlangeMax: 1 });
  const halter = await k.erwerbe('bearbeitung');
  const frist = k.erwerbe('bearbeitung', { fristSekunden: 0.06 });
  assert.equal(await fehlerCode(k.erwerbe('bearbeitung')), 'warteschlange_voll');
  let grund = null;
  await frist.catch((e) => { grund = e.grund; });
  assert.equal(grund, 'zu_wenig_kerne');
  assert.equal(await fehlerCode(frist), 'wartefrist_abgelaufen');
  const s = signal();
  const abbr = fehlerCode(k.erwerbe('bearbeitung', { signal: s, fristSekunden: 5 }));
  await pause(20);
  s.abort();
  assert.equal(await abbr, 'abgebrochen');
  assert.equal(k.zustand().wartend, 0);
  const schon = signal();
  schon.abort();
  assert.equal(await fehlerCode(k.erwerbe('bearbeitung', { signal: schon })), 'abgebrochen');
  halter.freigeben();
});

test('Lage nicht lesbar: der Auftrag wartet und scheitert mit Frist (lage_unbekannt)', async () => {
  const k = new BlenderKapazitaet({ einstellung: { pruefIntervallMs: 15 }, lage: () => { throw new Error('kein /proc'); } });
  let grund = null;
  await k.erwerbe('bearbeitung', { fristSekunden: 0.06 }).catch((e) => { grund = e.grund; });
  assert.equal(grund, 'lage_unbekannt');
});

test('Ein Platz wird frei, wenn der Speicher spaeter genug ist (regelmaessige Neupruefung)', async () => {
  const lage = { ramFreiMb: 3000, ramGesamtMb: 16000 };
  const k = new BlenderKapazitaet({ einstellung: { pruefIntervallMs: 15 }, lage: () => lage });
  const p = k.erwerbe('bearbeitung', { fristSekunden: 2 });
  await pause(50);
  assert.equal(k.zustand().wartend, 1);
  lage.ramFreiMb = 20000;
  const f = await p;
  f.freigeben();
});
