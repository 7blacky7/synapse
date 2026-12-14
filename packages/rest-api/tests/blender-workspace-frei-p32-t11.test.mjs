/**
 * P32-T11 (User-Vorgabe 54568ed1, C9), Testfall der Testphase T13: Blender-Auftraege brauchen NUR Projekt, Account und Dienst - kein Workspace, kein Tray-PC, kein lokaler Daemon, kein Agent-Container.
 * Echter Code: erzeugeLeseDateiInfo (rest-api) und legeBlenderAuftragAn (core) gegen Fake-Datenbank und Fake-Speicher. Die Abhaengigkeiten kennen KEINEN Workspace/Rechner.
 *   A Asset mit Bytes auf dem Share (ready): Auftrag wird angelegt
 *   B Asset nur lokal (legacy_local): klare Meldung datei_nur_lokal, kein INSERT, keine Pfade/Schluessel in der Antwort
 *   C Asset in Aufnahme (anderer Status, oder ready mit vorbereitetem Upload): datei_nicht_bereit
 *   D Datei nicht im Index: datei_fehlt (unveraendert)
 * Kein Docker, kein Blender, keine echte Datenbank. Lauf erst in der Testphase, Blender-Satz, NACHEINANDER zu den anderen Suiten.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { erzeugeLeseDateiInfo } from '../dist/services/blender-dienst-betrieb.js';

const A = await import(new URL('../../core/dist/services/blender-dienst-auftrag.js', import.meta.url).href);
const ACC = randomUUID();
const KOPF = { format: 'neu', version_zahl: 501, serie: '5.1', komprimierung: 'keine' };
const kopfLeser = async () => ({ ok: true, kopf: KOPF });
const speicher = { readStorageStream: async () => Readable.from([Buffer.from('BLENDER17-01v0501')]) };

/** Index-Fake: bereit = Zeile der ersten Abfrage (storage_status = 'ready'), status = Antwort der zweiten (nur Status). */
function aufbau({ bereit = null, status = null } = {}) {
  const inserts = []; const abfragen = [];
  const db = {
    query: async (sql, w) => {
      abfragen.push(sql);
      if (sql.startsWith('INSERT INTO blender_auftraege')) { inserts.push(w); return { rows: [{ id: w[0] }] }; }
      if (sql.includes('FROM auth_accounts a')) return { rows: [{ gesperrt: false, zugewiesen: true }] };
      if (sql.includes('SELECT count(*)')) return { rows: [{ n: 0 }] };
      if (sql.includes('FROM blender_projekt_einstellung')) return { rows: [] };
      if (sql.includes('FROM asset_files') && sql.includes("= 'ready'")) return { rows: bereit ? [bereit] : [] };
      if (sql.includes('FROM asset_files')) return { rows: status ? [{ storage_status: status }] : [] };
      throw new Error('unerwartete Abfrage: ' + sql.slice(0, 60));
    },
  };
  // KEIN Workspace, KEIN Rechner, KEIN Daemon: nur Schalter, Mitgliedschaft (P31), Dateiinfo aus dem Index.
  const abh = { db, schalter_an: true, installiert: { '5.1': '5.1.1' }, istProjektMitglied: async () => true, leseDateiInfo: erzeugeLeseDateiInfo(db, speicher, kopfLeser) };
  const anlegen = (pfad = 'assets/s.blend') => A.legeBlenderAuftragAn(abh, { account_id: ACC, project: 'p', agent: 'agent-x', operation: 'info', eingabe: { file_path: pfad } });
  return { db, abh, anlegen, inserts, abfragen };
}
const fertig = { transport_revision: 4, file_size: 100, storage_key: 'geheim-1', storage_kind: 'assets' };

test('A Asset mit Bytes auf dem Share: Auftrag ohne Workspace und ohne Rechner angelegt', async () => {
  const a = aufbau({ bereit: fertig });
  const r = await a.anlegen();
  assert.equal(r.ok, true);
  assert.equal(r.status, 'wartet');
  assert.equal(a.inserts.length, 1);
  assert.equal(a.abfragen.some((s) => /workspace|daemon|tray|container/i.test(s)), false);
});

test('B Asset nur lokal (legacy_local): klare Meldung datei_nur_lokal, kein INSERT, keine Pfade oder Schluessel', async () => {
  const a = aufbau({ status: 'legacy_local' });
  const r = await a.anlegen('assets/geheimer-ordner/s.blend');
  assert.equal(r.ok, false);
  assert.equal(r.code, 'datei_nur_lokal');
  assert.match(r.meldung, /nur auf einem Rechner/);
  assert.equal(JSON.stringify(r).includes('geheimer-ordner'), false);
  assert.equal(a.inserts.length, 0);
});

test('C Asset in Aufnahme: datei_nicht_bereit (anderer Status und ready mit vorbereitetem Upload), kein INSERT', async () => {
  for (const status of ['prepared', 'uploading', 'ready']) {
    const a = aufbau({ status });
    const r = await a.anlegen();
    assert.equal(r.ok, false, status);
    assert.equal(r.code, 'datei_nicht_bereit', status);
    assert.equal(a.inserts.length, 0, status);
  }
});

test('D Datei nicht im Index: datei_fehlt wie bisher; die Abfrage nennt nur Projekt und Pfad, kein Schluessel', async () => {
  const a = aufbau();
  const r = await a.anlegen();
  assert.equal(r.ok, false);
  assert.equal(r.code, 'datei_fehlt');
  assert.equal(a.inserts.length, 0);
  const info = await erzeugeLeseDateiInfo(aufbau({ status: 'legacy_local' }).db, speicher, kopfLeser)('p', 'assets/x.blend');
  assert.equal(info.revision, null);
  assert.equal(info.kopf, null);
  assert.equal(JSON.stringify(info).includes('geheim'), false);
});
