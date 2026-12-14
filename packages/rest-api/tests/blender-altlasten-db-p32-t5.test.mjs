/**
 * P32-T13 (T5): raeumeBlenderAltlastenAuf gegen synapse_test mit FAKE-Docker: nur Auftraege/Container, die VOR der Startzeit entstanden sind (Z2/Y1), Instanz-Filter (R8),
 * verwaiste Auftraege mit den Pfaden MIT Datensatz (A3), Fehler des Loesch-Rueckrufs werden gemeldet, nicht geworfen.
 * ACHTUNG (W1, ahorn): STRENG NACHEINANDER zu den anderen Blender-Suiten (blender-db-p32-t13 in core u. a.), nie parallel: die Funktion bricht ALLE offenen Blender-Auftraege der
 * Datenbank ab (Filter nur ueber die Startzeit 'vor'); dieser Test setzt 'vor' selbst, aber Auftraege einer parallel laufenden Suite waeren davon betroffen.
 * ABSICHERUNG: nur synapse_test (:5433), eigene Testprojekte t32a-*; sonst uebersprungen. Voraussetzung: core und rest-api gebaut.
 */
import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import { randomUUID } from 'node:crypto';

const url = new URL(process.env.DATABASE_URL || 'http://ungueltig');
const testDb = url.port === '5433' && url.pathname === '/synapse_test';
process.env.SYNAPSE_DATABASE_URL = url.href;
const skip = !testDb && 'kein synapse_test';
const PROJEKT = 't32a-alt';
const HEX = (c) => c.repeat(64);
let core, pool, lauf;

async function neu(status, erstelltSql = 'clock_timestamp()') {
  const r = await pool.query('INSERT INTO blender_auftraege(project, ausloeser_account, operation, quelle_datei, status, erstellt_at) VALUES($1,$2,$3,$4,$5,' + erstelltSql + ') RETURNING id::text', [PROJEKT, 'acc-t32a', 'vorschau', 'assets/x.blend', status]);
  return r.rows[0].id;
}
const status = async (id) => (await pool.query('SELECT status, fehler_code FROM blender_auftraege WHERE id=$1', [id])).rows[0];
function fakeDocker(liste) {
  const log = { filter: null, entfernt: [] };
  return { log, listContainers: async (o) => { log.filter = o; return liste; }, getContainer: (id) => ({ remove: async () => { log.entfernt.push(id); } }) };
}
async function aufraeumen() {
  await pool.query('DELETE FROM blender_ergebnisse WHERE project = $1', [PROJEKT]);
  await pool.query('DELETE FROM blender_auftraege WHERE project = $1', [PROJEKT]);
}

before(async () => {
  if (!testDb) return;
  core = await import('@synapse/core');
  lauf = await import('../dist/services/blender-bruecke-lauf.js');
  const { BLENDER_SCHEMA_SQL } = await import('../../core/dist/db/blender-schema.js');
  pool = core.getPool();
  assert.equal((await pool.query('SELECT current_database() d')).rows[0].d, 'synapse_test');
  await pool.query(BLENDER_SCHEMA_SQL);
  await aufraeumen();
});
after(async () => { if (testDb) { await aufraeumen(); await core.closePool?.(); } });

test('Y1/Z2: nur Auftraege bis zur Startzeit werden abgebrochen, neuere bleiben; fertige bleiben', { skip }, async () => {
  const alt1 = await neu('laeuft', "clock_timestamp() - interval '1 hour'");
  const alt2 = await neu('wartet', "clock_timestamp() - interval '1 hour'");
  const fertig = await neu('fertig', "clock_timestamp() - interval '1 hour'");
  const neuer = await neu('wartet', "clock_timestamp() + interval '1 hour'");
  const vor = (await pool.query("SELECT clock_timestamp() t")).rows[0].t.toISOString();
  const r = await lauf.raeumeBlenderAltlastenAuf(pool, fakeDocker([]), 'test-instanz', { vor });
  // T7c1 (ahorn A3): 'laeuft' -> fehler/abgebrochen_neustart (mit Meldung an den Ausloeser), 'wartet' BLEIBT (aufnehmen startet es)
  assert.equal((await status(alt1)).status, 'fehler');
  assert.equal((await status(alt1)).fehler_code, 'abgebrochen_neustart');
  assert.equal((await status(alt2)).status, 'wartet');
  assert.equal((await status(fertig)).status, 'fertig');
  assert.equal((await status(neuer)).status, 'wartet');
  assert.ok(r.auftraege >= 1);
  assert.ok(r.unterbrochen.some((x) => x.auftrag_id === alt1 && x.project === PROJEKT && x.account_id === 'acc-t32a' && x.operation === 'vorschau'));
  assert.equal(r.unterbrochen.some((x) => x.auftrag_id === alt2), false);
});

test('R8/Z2: Container nur mit Label UND Instanzkennung, und nur die vor der Startzeit erzeugten', { skip }, async () => {
  const vor = new Date().toISOString();
  const jetzt = Math.floor(Date.now() / 1000);
  const d = fakeDocker([{ Id: 'alt-container-1', Created: jetzt - 3600 }, { Id: 'neu-container-2', Created: jetzt + 3600 }]);
  const r = await lauf.raeumeBlenderAltlastenAuf(null, d, 'test-instanz', { vor });
  assert.deepEqual(d.log.filter.filters.label, ['synapse.blender=1', 'synapse.blender.instanz=test-instanz']);
  assert.deepEqual(d.log.entfernt, ['alt-container-1']);
  assert.equal(r.container, 1);
});

test('A3: verwaiste Auftraege mit Praefix und den Pfaden MIT Datensatz; Fehler des Loesch-Rueckrufs werden gemeldet, nicht geworfen', { skip }, async () => {
  const id = await neu('laeuft', "clock_timestamp() - interval '1 hour'");
  const pfad = 'assets/_blender/' + id + '/behalten.png';
  await core.legeBlenderErgebnisAn(pool, { auftrag_id: id, pfad, art: 'vorschau', quelle_datei: 'assets/x.blend', quelle_manifest_hash: HEX('b'), operation: 'vorschau', blender_version: '5.1.1', knoten: 'server', sha256: HEX('c') });
  const aufgerufen = [];
  const vor = new Date().toISOString();
  const r = await lauf.raeumeBlenderAltlastenAuf(pool, fakeDocker([]), 'test-instanz', { vor, loescheVerwaiste: async (v) => { aufgerufen.push(v); throw new Error('asset weg'); } });
  const v = r.verwaiste.find((x) => x.auftrag_id === id);
  assert.equal(v.project, PROJEKT);
  assert.equal(v.praefix, 'assets/_blender/' + id + '/');
  assert.deepEqual(v.behalte, [pfad]);
  assert.ok(aufgerufen.some((x) => x.auftrag_id === id));
  assert.ok(r.fehler.some((f) => f.includes('verwaist ' + id.slice(0, 8))));
  assert.equal((await status(id)).status, 'fehler');
  assert.equal((await status(id)).fehler_code, 'abgebrochen_neustart');
});

test('Ohne Datenbank und ohne Docker: keine Ausnahme, Fehler stehen im Ergebnis', { skip }, async () => {
  const kaputt = { listContainers: async () => { throw new Error('kein docker'); }, getContainer: () => ({ remove: async () => undefined }) };
  const r = await lauf.raeumeBlenderAltlastenAuf(null, kaputt, 'x');
  assert.equal(r.container, 0);
  assert.ok(r.fehler[0].startsWith('docker:'));
});
