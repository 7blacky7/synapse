// P32-T10 (b): Ablage und Loeschweg mit FAKES (keine Datenbank, kein Speicher). Der echte Upload und 'Rueckruf wirft' folgen in T13 (D2 mit synapse_test + Speicherwurzel).
import assert from 'node:assert/strict';
import test from 'node:test';
import { legeBlenderErgebnisAlsAssetAb, loescheVerwaisteBlenderDatei, stelleBlenderAblagenWiederHer, BLENDER_LAUFENDE_ABLAGEN, BlenderAblageFehler, BLENDER_API_HOST } from '../dist/services/blender-ablage.js';
import { AssetUploadFehler } from '../dist/services/asset-upload.js';
import { herkunftVonHost } from '../dist/services/asset-intern-inventar.js';

const ID = 'a1b2c3d4-0000-4000-8000-000000000001';
const SHA = 'a'.repeat(64);
const asset = { name: 'vorschau.png', art: 'vorschau', groesse: 10, sha256: SHA, mime: 'image/png', breite: 960, hoehe: 540 };
const herkunft = { art: 'vorschau', quelle_datei: 'assets/x.blend', quelle_manifest_hash: 'b'.repeat(64), operation: 'vorschau', blender_version: '5.1.1', knoten: 'server' };
const auftragZeile = (teil = {}) => ({ project: 'p-t10', status: 'laeuft', ausloeser_account: 'acc', quelle_datei: 'assets/x.blend', operation: 'vorschau', ...teil });
const code = (p) => p.then(() => null, (e) => e.code);
const nieGelesen = () => { throw new Error('darf nicht gelesen werden'); };
function fakeDb(antworten) {
  const log = [];
  return { log, query: async (sql, p) => { log.push(sql); for (const [k, v] of antworten) if (sql.includes(k)) return { rows: typeof v === 'function' ? v(p) : v, rowCount: 1 }; throw new Error('unerwartetes SQL: ' + sql); } };
}
const eingabe = (teil = {}) => ({ auftrag_id: ID, asset, oeffne: nieGelesen, herkunft, ...teil });

test('herkunftVonHost: blender-api ist keine PC-Herkunft', () => {
  assert.equal(herkunftVonHost(BLENDER_API_HOST), 'blender');
  assert.equal(herkunftVonHost('reverse-api'), 'reverse_uebernehmen');
  assert.equal(herkunftVonHost('pc-x'), 'pc');
});

test('A1: kein Upload, wenn der Auftrag nicht (mehr) laeuft oder unbekannt ist; nur der Status wird gelesen', async () => {
  for (const st of ['abgebrochen', 'fehler', 'fertig', 'wartet']) {
    const db = fakeDb([['FROM blender_auftraege WHERE id=$1', [auftragZeile({ status: st })]]]);
    assert.equal(await code(legeBlenderErgebnisAlsAssetAb(eingabe(), { db, konfiguration: {} })), 'auftrag_beendet', st);
    assert.equal(db.log.length, 1);
  }
  const leer = fakeDb([['FROM blender_auftraege WHERE id=$1', []]]);
  assert.equal(await code(legeBlenderErgebnisAlsAssetAb(eingabe(), { db: leer, konfiguration: {} })), 'auftrag_unbekannt');
});

test('M1: alles, was der Datensatz pruefen wuerde, wird VOR dem Upload geprueft (Operation, Quelle, Ausloeser, Art, Hash)', async () => {
  const mit = (zeile, h = herkunft, a = asset) => legeBlenderErgebnisAlsAssetAb(eingabe({ herkunft: h, asset: a }), { db: fakeDb([['FROM blender_auftraege WHERE id=$1', [zeile]]]), konfiguration: {} });
  assert.equal(await code(mit(auftragZeile({ operation: 'export' }))), 'operation_stimmt_nicht');
  assert.equal(await code(mit(auftragZeile({ quelle_datei: 'assets/anders.blend' }))), 'quelle_stimmt_nicht');
  assert.equal(await code(mit(auftragZeile(), { ...herkunft, art: 'unbekannt' })), 'art_ungueltig');
  assert.equal(await code(mit(auftragZeile(), { ...herkunft, quelle_manifest_hash: 'kein-hash' })), 'manifest_hash_ungueltig');
  assert.equal(await code(mit(auftragZeile(), herkunft, { ...asset, sha256: 'zzz' })), 'sha256_ungueltig');
});

test('Ziel mit anderem Inhalt, geloescht oder nicht ready -> ergebnis_schon_vorhanden, nie ueberschreiben', async () => {
  for (const alt of [{ id: '7', revision: '1', transport_sha256: 'c'.repeat(64), storage_status: 'ready', deleted_at: null }, { id: '7', revision: '1', transport_sha256: SHA, storage_status: 'prepared', deleted_at: null }, { id: '7', revision: '2', transport_sha256: SHA, storage_status: 'ready', deleted_at: new Date() }]) {
    const db = fakeDb([['FROM blender_auftraege WHERE id=$1', [auftragZeile()]], ['FROM asset_files WHERE project=$1', [alt]]]);
    assert.equal(await code(legeBlenderErgebnisAlsAssetAb(eingabe(), { db, konfiguration: {} })), 'ergebnis_schon_vorhanden');
  }
});

test('Pfad liegt fest unter assets/_blender/<auftrag_id>/ (Name wird bereinigt)', async () => {
  const db = fakeDb([['FROM blender_auftraege WHERE id=$1', [auftragZeile()]], ['FROM asset_files WHERE project=$1', (p) => { assert.equal(p[1].split('/').length, 4); assert.ok(p[1].startsWith('assets/_blender/' + ID + '/')); return [{ id: '7', revision: '1', transport_sha256: 'c'.repeat(64), storage_status: 'ready', deleted_at: null }]; }]]);
  assert.equal(await code(legeBlenderErgebnisAlsAssetAb(eingabe({ asset: { ...asset, name: '../../x/vorschau.png' } }), { db, konfiguration: {} })), 'ergebnis_schon_vorhanden');
});

test('W1: der Waechter laesst Sitzungen aus, die dieser Prozess gerade veroeffentlicht; andere werden angefasst', async () => {
  const id = 'f0f0f0f0-0000-4000-8000-000000000001';
  const zeile = [['FROM asset_upload_sitzungen', [{ id, ziel_ref: 'p-t10' }]]];
  const db = fakeDb(zeile);
  BLENDER_LAUFENDE_ABLAGEN.add(id);
  try {
    const r = await stelleBlenderAblagenWiederHer({ db, konfiguration: {} });
    assert.deepEqual(r, { wiederhergestellt: [], offen: [], uebersprungen: [id], zeilen_entfernt: [], zeilen_behalten: [] });
    assert.equal(db.log.length, 1, 'nur die Suche, kein Eingriff');
  } finally { BLENDER_LAUFENDE_ABLAGEN.delete(id); }
  // Nicht laufend: der Kern wird versucht (mit der Fake-Konfiguration scheitert er und steht unter offen, nichts wird als wiederhergestellt gezaehlt).
  const r2 = await stelleBlenderAblagenWiederHer({ db: fakeDb(zeile), konfiguration: {} });
  assert.deepEqual([r2.wiederhergestellt.length, r2.offen.length, r2.uebersprungen.length], [0, 1, 0]);
  assert.equal(r2.offen[0].sitzung, id);
});

function fakeKern(fehler) {
  const aufrufe = [];
  return { aufrufe, mutieren: async (ctx, art, e) => { aufrufe.push({ ctx, art, e }); if (fehler) throw fehler; return { ok: true }; } };
}
const verwaist = { project: 'p-t10', auftrag_id: ID, file_path: 'assets/_blender/' + ID + '/a.png', asset_id: '42', revision: '3', storage_status: 'ready' };

test('Loeschweg: feste event_id, Host blender-api, basis_revision; nicht ready wird ausgelassen und gemeldet', async () => {
  const k = fakeKern();
  assert.deepEqual(await loescheVerwaisteBlenderDatei(verwaist, { kern: k }), { status: 'geloescht', file_path: verwaist.file_path });
  assert.deepEqual(k.aufrufe[0], { ctx: { bereich: 'projekt', ziel_ref: 'p-t10', host_id: 'blender-api' }, art: 'loeschen', e: { event_id: 'blender-verwaist:42:3', asset_id: '42', basis_revision: '3' } });
  const k2 = fakeKern();
  assert.equal((await loescheVerwaisteBlenderDatei({ ...verwaist, storage_status: 'prepared' }, { kern: k2 })).status, 'nicht_bereit');
  assert.equal((await loescheVerwaisteBlenderDatei({ ...verwaist, revision: null }, { kern: k2 })).status, 'nicht_bereit');
  assert.equal(k2.aufrufe.length, 0);
});

test('Loeschweg: mutation_laeuft wird gemeldet (nicht als geloescht), andere Fehler werden weitergeworfen', async () => {
  assert.equal((await loescheVerwaisteBlenderDatei(verwaist, { kern: fakeKern(new AssetUploadFehler('mutation_laeuft', 409, 'laeuft')) })).status, 'mutation_laeuft');
  await assert.rejects(loescheVerwaisteBlenderDatei(verwaist, { kern: fakeKern(new AssetUploadFehler('revision_konflikt', 409, 'x')) }), (e) => e.code === 'revision_konflikt');
  assert.ok(BlenderAblageFehler);
});
