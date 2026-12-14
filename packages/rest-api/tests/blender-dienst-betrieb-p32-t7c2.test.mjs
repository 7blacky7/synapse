/**
 * P32-T7c2 (ahorn 47164/47169): die reinen Teile der Verdrahtung und ein Rauchtest mit Fakes. Kein Docker, kein Blender, keine echte Datenbank, kein echter Speicher. Lauf erst in der Testphase, Blender-Satz.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
import { holeBlenderAssetIntelAnbindung, setzeBlenderAssetIntelAnbindung } from '@synapse/core';
import { BLENDER_ABSENDER, blenderMelde, erzeugeLeseDateiInfo, leseBlenderKontingent, starteBlenderBetrieb, uebernommenAus } from '../dist/services/blender-dienst-betrieb.js';

test('Fertigmeldung: fester Systemabsender blender-dienst an den Ausloeser, nie als koordinator; ohne Agent keine Meldung', async () => {
  const aufrufe = [];
  const melde = blenderMelde(async (p, s, t, e) => { aufrufe.push([p, s, t, e]); });
  await melde({ project: 'p', agent: 'agent-x', account_id: 'a', auftrag_id: 'i', text: 'Blender info i: fertig' });
  await melde({ project: 'p', agent: null, account_id: 'a', auftrag_id: 'i', text: 'x' });
  assert.deepEqual(aufrufe, [['p', 'blender-dienst', 'Blender info i: fertig', 'agent-x']]);
  assert.equal(BLENDER_ABSENDER, 'blender-dienst');
  assert.notEqual(BLENDER_ABSENDER, 'koordinator');
});

test('M1: uebernommen nur bei betretenem Lauf oder vom Register selbst beendeter Zeile (Kapazitaet)', () => {
  assert.equal(uebernommenAus(true, { fehler_code: null }), true);
  assert.equal(uebernommenAus(false, { fehler_code: 'warteschlange_voll' }), true);
  assert.equal(uebernommenAus(false, { fehler_code: 'wartefrist_abgelaufen' }), true);
  assert.equal(uebernommenAus(false, { fehler_code: null }), false);
  assert.equal(uebernommenAus(false, undefined), false);
  assert.equal(uebernommenAus(false, { fehler_code: 'blender_exit_1' }), false);
});

test('Kontingent: Einstellwert aus der Umgebung (1..50), sonst Standard 3 mit Quelle', () => {
  assert.deepEqual(leseBlenderKontingent({}), { max: 3, quelle: 'standard' });
  assert.deepEqual(leseBlenderKontingent({ SYNAPSE_BLENDER_AUFTRAEGE_OFFEN_MAX: '5' }), { max: 5, quelle: 'einstellung' });
  for (const schlecht of ['0', '51', 'x', '2.5', '', ' ']) assert.deepEqual(leseBlenderKontingent({ SYNAPSE_BLENDER_AUFTRAEGE_OFFEN_MAX: schlecht }), { max: 3, quelle: 'standard' });
});

const zeile = (teil = {}) => ({ transport_revision: 4, file_size: 100, storage_key: 'geheim-1', storage_kind: 'assets', ...teil });
function fakeDb(z) { const aufrufe = []; return { aufrufe, query: async (sql, w) => { aufrufe.push({ sql, w }); return { rows: z ? [z] : [] }; } }; }
function fakeSpeicher(inhalt = Buffer.from('BLENDER17-01v0501')) {
  const aufrufe = [];
  return { aufrufe, readStorageStream: async (adresse, key, offset, laenge) => { aufrufe.push({ adresse, key, offset, laenge }); return Readable.from([inhalt.subarray(offset, offset + laenge)]); } };
}

test('Dateiinfo: Revision aus dem Index; nur fertige, nicht vorbereitete Dateien; nicht vorhanden -> null', async () => {
  const db = fakeDb(zeile());
  const info = await erzeugeLeseDateiInfo(db, fakeSpeicher())('p', 'assets/x.png');
  assert.deepEqual(info, { revision: 4, kopf: null });
  assert.match(db.aufrufe[0].sql, /storage_status = 'ready'/);
  assert.match(db.aufrufe[0].sql, /prepared_upload_id IS NULL/);
  assert.match(db.aufrufe[0].sql, /deleted_at IS NULL/);
  assert.equal(await erzeugeLeseDateiInfo(fakeDb(null), fakeSpeicher())('p', 'assets/x.png'), null);
});

test('Dateiinfo .blend: Kopf ueber readStorageStream mit Bereich (nie die ganze Datei), Adresse aus dem Index; Fehler statt geratener Version', async () => {
  const sp = fakeSpeicher();
  const info = await erzeugeLeseDateiInfo(fakeDb(zeile()), sp, async (q) => { const b = await q.readRange(0, 17); return b.length === 17 ? { ok: true, kopf: { format: 'neu', version_zahl: 501, serie: '5.1', komprimierung: 'keine' } } : { ok: false, code: 'kopf_unbekannt', meldung: 'x' }; })('p', 'assets/s.blend');
  assert.equal(info.revision, 4);
  assert.equal(info.kopf.serie, '5.1');
  assert.deepEqual(sp.aufrufe[0].adresse, { bereich: 'projekt', ziel_ref: 'p', storage_kind: 'assets', logischer_pfad: 'assets/s.blend' });
  assert.equal(sp.aufrufe[0].key, 'geheim-1');
  assert.equal(sp.aufrufe[0].offset, 0);
  assert.ok(sp.aufrufe[0].laenge <= 1024 * 1024);
  assert.equal(JSON.stringify(info).includes('geheim'), false);
  const unbekannt = await erzeugeLeseDateiInfo(fakeDb(zeile()), fakeSpeicher(), async () => ({ ok: false, code: 'kopf_unbekannt', meldung: 'Kopf unbekannt.' }))('p', 'assets/s.blend');
  assert.deepEqual(unbekannt, { revision: 4, kopf: null, fehler: { code: 'kopf_unbekannt', meldung: 'Kopf unbekannt.' } });
  const wirft = await erzeugeLeseDateiInfo(fakeDb(zeile()), fakeSpeicher(), async () => { throw new Error('/srv/geheim kaputt'); })('p', 'assets/s.blend');
  assert.equal(wirft.fehler.code, 'kopf_nicht_lesbar');
  assert.equal(JSON.stringify(wirft).includes('/srv'), false);
  const ohneKey = await erzeugeLeseDateiInfo(fakeDb(zeile({ storage_key: null })), fakeSpeicher(), async () => ({ ok: true, kopf: {} }))('p', 'assets/s.blend');
  assert.equal(ohneKey.fehler.code, 'speicher_fehlt');
});

test('Rauchtest: Betrieb setzt die asset_intel-Anbindung, nachNeustart meldet Unterbrochene an den Ausloeser und nimmt (leere) Warteschlange auf, beende raeumt die Anbindung weg', async () => {
  setzeBlenderAssetIntelAnbindung(null);
  const gesendet = []; const logs = [];
  const db = { query: async (sql) => { if (sql.includes("WHERE status = 'wartet' ORDER BY")) return { rows: [] }; throw new Error('unerwartet: ' + sql.slice(0, 40)); } };
  const b = starteBlenderBetrieb({ db, speicher: fakeSpeicher(), sende: async (...a) => { gesendet.push(a); }, schalterAn: async () => false, lage: () => ({ ramFreiMb: 8192, ramGesamtMb: 16384 }), log: (t) => logs.push(t) });
  assert.ok(holeBlenderAssetIntelAnbindung());
  await b.nachNeustart([{ auftrag_id: 'a1', project: 'p', agent: 'agent-x', account_id: 'acc', operation: 'export' }, { auftrag_id: 'a2', project: 'p', agent: null, account_id: 'acc', operation: 'info' }]);
  assert.deepEqual(gesendet, [['p', 'blender-dienst', 'Blender export a1: fehler (abgebrochen_neustart)', 'agent-x']]);
  await b.beende();
  assert.equal(holeBlenderAssetIntelAnbindung(), null);
});
