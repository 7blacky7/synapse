/**
 * P32-T7c1 (ahorn 47164, A1-A4): Start, Aufnehmen, Meldung und Anbindung gegen Fakes (Fake-DB, Fake-Dienst, Fake-Melder). Kein Docker, kein Blender, keine echte Datenbank. Lauf erst in der Testphase, Blender-Satz.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { erzeugeBlenderDienstStart, baueBlenderAuftragAusZeile, istBlenderProjektMitglied } from '../dist/services/blender-dienst-start.js';

const ACC = randomUUID();
const zeile = (teil = {}) => ({ id: randomUUID(), project: 'p', ausloeser_account: ACC, ausloeser_agent: 'agent-x', operation: 'vorschau', quelle_datei: 'assets/s.blend', parameter: { breite: 640 }, blender_version: '5.1.1', knoten: 'server', status: 'wartet', alter_min: 1, erstellt: 0, fehler_code: null, ...teil });

function fakeDb(zeilen, ident = { eigen: false, projekt: false }) {
  const aufrufe = [];
  return {
    zeilen, aufrufe,
    query: async (sql, w) => {
      aufrufe.push(sql);
      if (sql.includes('FROM blender_auftraege WHERE id')) { const z = zeilen.find((x) => x.id === w[0]); return { rows: z ? [{ ...z }] : [] }; }
      if (sql.includes("WHERE status = 'wartet' ORDER BY")) return { rows: zeilen.filter((z) => z.status === 'wartet').map((z) => ({ id: z.id })) };
      if (sql.startsWith('UPDATE blender_auftraege SET status')) { const z = zeilen.find((x) => x.id === w[0]); if (z && ['wartet', 'laeuft'].includes(z.status)) { z.status = w[1]; z.fehler_code = w[2]; return { rows: [{ id: z.id }], rowCount: 1 }; } return { rows: [], rowCount: 0 }; }
      if (sql.includes('FROM auth_accounts a')) return { rows: [{ gesperrt: false, zugewiesen: true }] };
      if (sql.includes('FROM agent_identitaeten') && sql.includes('agent_id = $1')) return { rows: ident.eigen ? [{ x: 1 }] : [] };
      if (sql.includes('FROM agent_identitaeten')) return { rows: ident.projekt ? [{ x: 1 }] : [] };
      throw new Error('unerwartet: ' + sql.slice(0, 50));
    },
  };
}

function aufbau(zeilen, teil = {}) {
  const db = fakeDb(zeilen, teil.ident);
  const aufrufe = []; const meldungen = []; const logs = [];
  let schalter = teil.schalter ?? true;
  const abh = {
    db, schalterAn: async () => schalter, log: (t) => logs.push(t),
    melde: teil.melde ?? (async (m) => { meldungen.push(m); }),
    fuehreAus: teil.fuehreAus ?? (async (a) => { aufrufe.push(a); const z = zeilen.find((x) => x.id === a.auftrag_id); if (z) z.status = 'fertig'; return { status: 'fertig', fehler_code: null }; }),
    ...(teil.maxAlterMin ? { maxAlterMin: teil.maxAlterMin } : {}),
    ...(teil.kontext ?? {}),
  };
  // M1: die Fakes uebernehmen die Zeile (uebernommen:true), solange ein Test es nicht ausdruecklich anders liefert
  const roh = abh.fuehreAus;
  abh.fuehreAus = async (a) => ({ uebernommen: true, ...(await roh(a)) });
  return { dienst: erzeugeBlenderDienstStart(abh), db, aufrufe, meldungen, logs, abh, setzeSchalter: (v) => { schalter = v; } };
}

test('Start: Auftrag aus der Zeile neu gebaut (job_id = Zeilen-id), genau ein Lauf, eine Meldung nur an den Ausloeser ohne Pfade', async () => {
  const z = zeile();
  const t = aufbau([z]);
  assert.equal(await t.dienst.starte(z.id), 'gestartet');
  assert.equal(t.aufrufe.length, 1);
  assert.equal(t.aufrufe[0].auftrag.job_id, z.id);
  assert.equal(t.aufrufe[0].auftrag.file_path, 'assets/s.blend');
  assert.equal(t.aufrufe[0].auftrag.breite, 640);
  assert.equal(t.aufrufe[0].version, '5.1.1');
  assert.equal(t.meldungen.length, 1);
  assert.equal(t.meldungen[0].agent, 'agent-x');
  assert.equal(t.meldungen[0].text, 'Blender vorschau ' + z.id + ': fertig');
  assert.equal(t.meldungen[0].text.includes('assets'), false);
});

test('A1: Schalter AUS oder Zuweisung weg beim Start -> fehler zugriff_<grund>, kein Lauf, Meldung mit Code', async () => {
  const z = zeile();
  const t = aufbau([z], { schalter: false });
  assert.equal(await t.dienst.starte(z.id), 'abgelehnt');
  assert.equal(t.aufrufe.length, 0);
  assert.equal(z.status, 'fehler');
  assert.equal(z.fehler_code, 'zugriff_schalter_aus');
  assert.match(t.meldungen[0].text, /fehler \(zugriff_schalter_aus\)/);
});

test('Zu alt: wartend laenger als maxAlterMin -> fehler zu_alt statt Start', async () => {
  const z = zeile({ alter_min: 61 });
  const t = aufbau([z]);
  assert.equal(await t.dienst.starte(z.id), 'abgelehnt');
  assert.equal(z.fehler_code, 'zu_alt');
  assert.equal(t.aufrufe.length, 0);
  const z2 = zeile({ alter_min: 61 });
  const t2 = aufbau([z2], { maxAlterMin: 120 });
  assert.equal(await t2.dienst.starte(z2.id), 'gestartet');
});

test('A2: kein Doppelstart (parallel, und nicht wartend)', async () => {
  const z = zeile();
  let freigeben;
  const warte = new Promise((r) => { freigeben = r; });
  const t = aufbau([z], { fuehreAus: async (a) => { await warte; z.status = 'fertig'; return { status: 'fertig' }; } });
  const a = t.dienst.starte(z.id);
  const b = await t.dienst.starte(z.id);
  assert.equal(b, 'schon_aktiv');
  freigeben();
  assert.equal(await a, 'gestartet');
  assert.equal(await t.dienst.starte(z.id), 'nicht_wartend');
  assert.equal(await t.dienst.starte(randomUUID()), 'nicht_wartend');
});

test('A3: Ausnahme im Lauf -> fehler intern_start (nie in laeuft haengen), Meldung; Lauf ohne Endstatus -> lauf_ohne_ende', async () => {
  const z = zeile();
  const t = aufbau([z], { fuehreAus: async () => { z.status = 'laeuft'; throw Object.assign(new Error('boom /srv/geheim'), { code: 'kaputt' }); } });
  assert.equal(await t.dienst.starte(z.id), 'abgelehnt');
  assert.equal(z.status, 'fehler');
  assert.equal(z.fehler_code, 'intern_start');
  assert.equal(t.meldungen[0].text.includes('/srv'), false);
  const z2 = zeile();
  const t2 = aufbau([z2], { fuehreAus: async () => { z2.status = 'laeuft'; return { status: 'fertig' }; } });
  assert.equal(await t2.dienst.starte(z2.id), 'gestartet');
  assert.equal(z2.status, 'fehler');
  assert.equal(z2.fehler_code, 'lauf_ohne_ende');
});

test('Meldung wirft -> nichts kippt, wird geloggt; ohne Ausloeser-Agent keine Meldung', async () => {
  const z = zeile();
  const t = aufbau([z], { melde: async () => { throw Object.assign(new Error('x'), { code: 'zustellung' }); } });
  assert.equal(await t.dienst.starte(z.id), 'gestartet');
  assert.ok(t.logs.some((l) => l.includes('Meldung fehlgeschlagen: zustellung')));
  const z2 = zeile({ ausloeser_agent: null });
  const t2 = aufbau([z2]);
  assert.equal(await t2.dienst.starte(z2.id), 'gestartet');
  assert.equal(t2.meldungen.length, 0);
});

test('nimmAuf: wartende nacheinander (nie zwei gleichzeitig), aeltere als 60 min als zu_alt', async () => {
  const a = zeile(); const b = zeile(); const alt = zeile({ alter_min: 90 });
  let gleichzeitig = 0; let max = 0; const reihenfolge = [];
  const t = aufbau([a, b, alt], { fuehreAus: async (x) => { gleichzeitig++; max = Math.max(max, gleichzeitig); reihenfolge.push(x.auftrag_id); await new Promise((r) => setTimeout(r, 5)); gleichzeitig--; const z = [a, b].find((q) => q.id === x.auftrag_id); z.status = 'fertig'; return { status: 'fertig' }; } });
  const r = await t.dienst.nimmAuf();
  assert.deepEqual(r, { gestartet: 2, abgelehnt: 1, uebersprungen: 0 });
  assert.equal(max, 1);
  assert.deepEqual(reihenfolge, [a.id, b.id]);
  assert.equal(alt.fehler_code, 'zu_alt');
});

test('Unterbrochene Auftraege (Neustart) werden dem Ausloeser gemeldet, ohne Agent nicht', async () => {
  const t = aufbau([]);
  await t.dienst.meldeUnterbrochene([{ auftrag_id: 'a1', project: 'p', agent: 'agent-x', account_id: ACC, operation: 'export' }, { auftrag_id: 'a2', project: 'p', agent: null, account_id: ACC, operation: 'info' }]);
  assert.deepEqual(t.meldungen.map((m) => m.text), ['Blender export a1: fehler (abgebrochen_neustart)']);
});

test('A4 kontext: erzwungene Konten ohne Zugang -> recht_fehlt (nie Bestand); nicht erzwungen -> Bestand; mit Zugang -> dieser Account', async () => {
  const info = { revision: 3, kopf: null };
  const k = (teil) => aufbau([], { kontext: { bestandsAccount: '00000000-0000-4000-8000-000000000001', leseDateiInfo: async () => info, kontingent: () => ({ max: 3, quelle: 'standard' }), installiert: { '5.1': '5.1.1' }, ...teil } }).dienst.anbindung;
  assert.equal(await k({ accountsErzwungen: () => true, aktuellerAccount: () => undefined }).kontext({ project: 'p' }), 'recht_fehlt');
  const bestand = await k({ accountsErzwungen: () => false }).kontext({ project: 'p' });
  assert.equal(bestand.account_id, '00000000-0000-4000-8000-000000000001');
  assert.equal(bestand.abh.schalter_an, true);
  assert.deepEqual(bestand.abh.kontingent, { max: 3, quelle: 'standard' });
  const mit = await k({ accountsErzwungen: () => true, aktuellerAccount: () => ACC }).kontext({ project: 'p', agentId: 'agent-x' });
  assert.equal(mit.account_id, ACC);
  const aus = aufbau([], { schalter: false, kontext: { bestandsAccount: ACC, leseDateiInfo: async () => info } }).dienst.anbindung;
  assert.equal((await aus.kontext({ project: 'p' })).abh.schalter_an, false);
  const ohneInfo = aufbau([], { kontext: { bestandsAccount: ACC } }).dienst.anbindung;
  assert.equal(await ohneInfo.kontext({ project: 'p' }), null);
});

test('V1 Mitgliedschaft: eigene Identitaet des Accounts ODER aktive Identitaet des Accounts im Projekt; sonst nein', async () => {
  assert.equal(await istBlenderProjektMitglied(fakeDb([], { eigen: true, projekt: false }), { account_id: ACC, project: 'p', agentId: 'agent-x' }), true);
  assert.equal(await istBlenderProjektMitglied(fakeDb([], { eigen: false, projekt: true }), { account_id: ACC, project: 'p', agentId: 'agent-x' }), true);
  assert.equal(await istBlenderProjektMitglied(fakeDb([], { eigen: false, projekt: true }), { account_id: ACC, project: 'p' }), true);
  assert.equal(await istBlenderProjektMitglied(fakeDb([], { eigen: true, projekt: false }), { account_id: ACC, project: 'p' }), false);
  assert.equal(await istBlenderProjektMitglied(fakeDb([], { eigen: false, projekt: false }), { account_id: ACC, project: 'p', agentId: 'agent-x' }), false);
});

test('M1: ohne Uebernahme (kein Platz, UPDATE verloren, fremd laufend) bleibt die Zeile unberuehrt: kein lauf_ohne_ende, keine Meldung', async () => {
  const z = zeile();
  const t = aufbau([z], { fuehreAus: async () => ({ uebernommen: false }) });
  assert.equal(await t.dienst.starte(z.id), 'nicht_uebernommen');
  assert.equal(z.status, 'wartet');
  assert.equal(t.meldungen.length, 0);
  const fremd = zeile();
  const t2 = aufbau([fremd], { fuehreAus: async () => { fremd.status = 'laeuft'; return { uebernommen: false }; } });
  assert.equal(await t2.dienst.starte(fremd.id), 'nicht_uebernommen');
  assert.equal(fremd.status, 'laeuft');
  assert.equal(fremd.fehler_code, null);
  const unbekannt = zeile();
  const t3 = aufbau([unbekannt], { fuehreAus: async () => ({ status: 'fertig', uebernommen: undefined }) });
  // ohne ausdrueckliches uebernommen:true wird nie angefasst (Standard: nicht uebernommen)
  assert.equal(await t3.dienst.starte(unbekannt.id), 'nicht_uebernommen');
});

test('M2: ein wartender Auftrag wird nach dem Ende eines Laufs aufgenommen; keine Ueberlappung, keine Endlosschleife', async () => {
  const a = zeile(); const b = zeile(); const c = zeile();
  const ids = []; let gleichzeitig = 0; let max = 0;
  const t = aufbau([a, b, c], {
    fuehreAus: async (x) => {
      gleichzeitig++; max = Math.max(max, gleichzeitig); ids.push(x.auftrag_id);
      await new Promise((r) => setTimeout(r, 5));
      gleichzeitig--;
      if (x.auftrag_id === c.id) return { uebernommen: false };
      [a, b].find((q) => q.id === x.auftrag_id).status = 'fertig';
      return { status: 'fertig' };
    },
  });
  assert.equal(await t.dienst.starte(a.id), 'gestartet');
  await t.dienst.ruhe();
  assert.deepEqual(ids, [a.id, b.id, c.id]);
  assert.equal(max, 1);
  assert.equal(c.status, 'wartet');
  assert.equal(t.meldungen.length, 2);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(ids.filter((x) => x === c.id).length, 1);
});

test('Zeile -> Auftrag: Parameter werden uebernommen, ungueltiger Pfad wirft (Aufrufer endet mit auftrag_ungueltig)', () => {
  const a = baueBlenderAuftragAusZeile({ id: randomUUID(), operation: 'vorschau', quelle_datei: 'assets/s.blend', parameter: { breite: 640, hoehe: 360, samples: 8 } });
  assert.equal(a.breite, 640);
  assert.equal(a.hoehe, 360);
  assert.equal(a.samples, 8);
  assert.throws(() => baueBlenderAuftragAusZeile({ id: randomUUID(), operation: 'vorschau', quelle_datei: '../x.blend', parameter: {} }));
});
