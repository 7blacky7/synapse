/**
 * P32-T13 (T5): Lauf-Register mit FAKE-Datenbank (nur Statusuebergaenge) und echter Kapazitaet. Keine Datenbank, kein Docker.
 * Abgedeckt: Erfolg/Fehler/Ausnahme, A2 Abbruchreihenfolge, Z1 Abbruch laenger als die Frist, Abbruch in der Warteschlange, Y2/K3 Endstatus mit Wiederholung, Z2 Tor.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { BlenderKapazitaet } from '@synapse/core';
import { BlenderLaufRegister, beginneBlenderAltlasten, warteAufBlenderAltlasten } from '../dist/services/blender-lauf-register.js';

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const kap = (t = {}) => new BlenderKapazitaet({ einstellung: { pruefIntervallMs: 15, ...t }, lage: () => ({ ramFreiMb: 64000, ramGesamtMb: 64000 }) });

function fakeDb(status = 'wartet', o = {}) {
  const st = { status, fehler_code: null, fehlerEnde: o.fehlerEnde ?? 0 };
  const ok = (n) => ({ rows: n ? [{ id: 'x' }] : [], rowCount: n });
  return {
    st,
    query: async (sql, p) => {
      if (sql.includes("SET status='laeuft'")) { if (st.status === 'wartet') { st.status = 'laeuft'; return ok(1); } return ok(0); }
      if (sql.includes('SET status=$2')) {
        if (st.fehlerEnde > 0) { st.fehlerEnde--; throw new Error('db weg'); }
        if (st.status === 'wartet' || st.status === 'laeuft') { st.status = p[1]; st.fehler_code = p[2]; return ok(1); }
        return ok(0);
      }
      if (sql.includes("SET status='abgebrochen'")) { if (st.status === 'wartet' || st.status === 'laeuft') { st.status = 'abgebrochen'; st.fehler_code = p[1]; return ok(1); } return ok(0); }
      throw new Error('unerwartetes SQL: ' + sql);
    },
  };
}

test('Erfolg: wartet -> laeuft -> fertig, Platz wird freigegeben', async () => {
  const db = fakeDb(); const k = kap(); const r = new BlenderLaufRegister(db, k);
  let waehrend = null;
  const res = await r.fuehreAus(randomUUID(), 'bearbeitung', async () => { waehrend = db.st.status; return { ok: true, dauer_ms: 3 }; });
  assert.deepEqual([res.status, waehrend, db.st.status], ['fertig', 'laeuft', 'fertig']);
  assert.deepEqual(k.zustand().belegung, { render: 0, bearbeitung: 0 });
});

test('Fehler und Ausnahme des Laufs werden als fehler gebucht (lauf_ausnahme)', async () => {
  const db = fakeDb(); const r = new BlenderLaufRegister(db, kap());
  assert.deepEqual(await r.fuehreAus(randomUUID(), 'bearbeitung', async () => ({ ok: false, fehler_code: 'blender_exit_2' })), { status: 'fehler', fehler_code: 'blender_exit_2' });
  assert.equal(db.st.fehler_code, 'blender_exit_2');
  const db2 = fakeDb(); const r2 = new BlenderLaufRegister(db2, kap());
  assert.equal((await r2.fuehreAus(randomUUID(), 'bearbeitung', async () => { throw new Error('boom'); })).fehler_code, 'lauf_ausnahme');
  assert.equal(db2.st.status, 'fehler');
});

test('A2: Abbrechen = Signal, Lauf laeuft aus, ERST DANN Status abgebrochen', async () => {
  const db = fakeDb(); const k = kap(); const r = new BlenderLaufRegister(db, k);
  const id = randomUUID();
  let statusBeimAuslaufen = null;
  const lauf = r.fuehreAus(id, 'bearbeitung', (signal) => new Promise((res) => {
    signal.addEventListener('abort', () => setTimeout(() => { statusBeimAuslaufen = db.st.status; res({ ok: false, fehler_code: 'abgebrochen' }); }, 30));
  }));
  await pause(30);
  assert.equal(db.st.status, 'laeuft');
  await r.brecheAb(id);
  assert.equal(statusBeimAuslaufen, 'laeuft');
  assert.equal(db.st.status, 'abgebrochen');
  assert.equal((await lauf).status, 'abgebrochen');
  assert.deepEqual(k.zustand().belegung, { render: 0, bearbeitung: 0 });
});

test('Z1: Abbruch dauert laenger als die Frist -> brecheAb wirft, Status bleibt; endet der Lauf spaeter, setzt fuehreAus selbst abgebrochen', async () => {
  const db = fakeDb(); const r = new BlenderLaufRegister(db, kap());
  const id = randomUUID();
  const lauf = r.fuehreAus(id, 'bearbeitung', (signal) => new Promise((res) => { signal.addEventListener('abort', () => setTimeout(() => res({ ok: true }), 120)); }));
  await pause(30);
  await assert.rejects(r.brecheAb(id, { fristMs: 20 }), /abbruch_dauert_zu_lange/);
  assert.equal(db.st.status, 'laeuft');
  assert.equal((await lauf).status, 'abgebrochen');
  assert.equal(db.st.status, 'abgebrochen');
});

test('Abbruch in der Warteschlange: der Auftrag startet nie, Status abgebrochen', async () => {
  const k = kap();
  const db1 = fakeDb(); const db2 = fakeDb();
  const r1 = new BlenderLaufRegister(db1, k); const r2 = new BlenderLaufRegister(db2, k);
  let freigeben = () => undefined;
  const erster = r1.fuehreAus(randomUUID(), 'bearbeitung', () => new Promise((res) => { freigeben = () => res({ ok: true }); }));
  await pause(30);
  const id2 = randomUUID();
  let gestartet = false;
  const zweiter = r2.fuehreAus(id2, 'bearbeitung', async () => { gestartet = true; return { ok: true }; });
  await pause(30);
  await r2.brecheAb(id2);
  assert.equal((await zweiter).status, 'abgebrochen');
  assert.equal(gestartet, false);
  assert.equal(db2.st.status, 'abgebrochen');
  freigeben();
  assert.equal((await erster).status, 'fertig');
});

test('Y2: Kapazitaetsfehler (Frist) endet mit fehler_code und gespeichertem Endstatus, auch nach EINEM Datenbankfehler (K3)', async () => {
  const k = kap();
  const hal = await k.erwerbe('bearbeitung');
  const db = fakeDb('wartet', { fehlerEnde: 1 }); const r = new BlenderLaufRegister(db, k);
  const res = await r.fuehreAus(randomUUID(), 'bearbeitung', async () => ({ ok: true }), { fristSekunden: 0.05 });
  assert.deepEqual([res.status, res.fehler_code, db.st.status, db.st.fehler_code], ['fehler', 'wartefrist_abgelaufen', 'fehler', 'wartefrist_abgelaufen']);
  hal.freigeben();
});

test('K3: Endstatus einmal wiederholt; scheitert auch der zweite Versuch, meldet der Rueckgabewert status_speichern_fehlgeschlagen', async () => {
  const db = fakeDb(); db.st.fehlerEnde = 1;
  assert.equal((await new BlenderLaufRegister(db, kap()).fuehreAus(randomUUID(), 'bearbeitung', async () => ({ ok: true }))).status, 'fertig');
  assert.equal(db.st.status, 'fertig');
  const db2 = fakeDb(); db2.st.fehlerEnde = 2;
  const res = await new BlenderLaufRegister(db2, kap()).fuehreAus(randomUUID(), 'bearbeitung', async () => ({ ok: true }));
  assert.deepEqual([res.status, res.fehler_code], ['fehler', 'status_speichern_fehlgeschlagen']);
});

test('Z2: solange das Aufraeumen nach dem Start laeuft, startet kein Lauf; danach geht es weiter', async () => {
  const frei = beginneBlenderAltlasten();
  try {
    const db = fakeDb(); const r = new BlenderLaufRegister(db, kap());
    let gestartet = false;
    const lauf = r.fuehreAus(randomUUID(), 'bearbeitung', async () => { gestartet = true; return { ok: true }; });
    await pause(50);
    assert.equal(gestartet, false);
    assert.equal(db.st.status, 'wartet');
    frei();
    assert.equal((await lauf).status, 'fertig');
  } finally { frei(); }
  await warteAufBlenderAltlasten();
});

test('Derselbe Auftrag laeuft nicht zweimal in einer Instanz', async () => {
  const db = fakeDb(); const r = new BlenderLaufRegister(db, kap());
  const id = randomUUID();
  let ende = () => undefined;
  const a = r.fuehreAus(id, 'bearbeitung', () => new Promise((res) => { ende = () => res({ ok: true }); }));
  await pause(30);
  await assert.rejects(r.fuehreAus(id, 'bearbeitung', async () => ({ ok: true })), /auftrag_laeuft_schon/);
  ende();
  assert.equal((await a).status, 'fertig');
});
