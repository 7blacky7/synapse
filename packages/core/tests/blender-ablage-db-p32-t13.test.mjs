/**
 * P32-T13 (zu T10 b, ahorn 44fee182): Ablage eines Blender-Ergebnisses als Asset mit ECHTEM AssetUploadKern gegen ein eigenes Wegwerf-Schema in synapse_test:5433 und eine temporaere Speicherwurzel
 * (Muster asset-upload-p13-a6.test.mjs). Faelle: erfolgreiche Ablage mit Datensatz; Wiederholung mit gleichem Inhalt; anderer Inhalt am Ziel; Abbruch waehrend des Uploads (danach geht ein
 * anderer Upload im selben Projekt, die Datei wird als verwaist gefunden und geloescht); Datenbankfehler im Rueckruf (Zustand von Datei, Sitzung und Bereichssperre wird festgehalten).
 * ACHTUNG: nur gegen synapse_test (DSN und Datenbank werden vor jeder Verbindung geprueft), sonst uebersprungen. Eigene Projekte p32-abl-*. Der Fall 'Rueckruf wirft' laeuft ZULETZT in einem eigenen Projekt,
 * weil er die Bereichssperre dieses Projekts stehen lassen kann.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const ziel = new URL(process.env.DATABASE_URL ?? 'postgres://invalid/invalid');
const testDb = ziel.port === '5433' && ziel.pathname === '/synapse_test';
const skip = !testDb && 'kein synapse_test';
const pg = createRequire(new URL('../package.json', import.meta.url))('pg');
async function testClient() {
  assert.equal(new URL(process.env.DATABASE_URL ?? 'postgres://invalid/invalid').pathname, '/synapse_test');
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  assert.equal((await c.query('SELECT current_database() AS n')).rows[0].n, 'synapse_test');
  return { query: (sql, v) => c.query(sql, v), end: () => c.end() };
}
let api, ablage, steuerung, AssetSpeicher, ladeAssetKonfiguration;
const sha = (b) => createHash('sha256').update(b).digest('hex');
const schema = 'p32_abl_' + randomUUID().replaceAll('-', '');
let admin, root, cfg, pool;

// 1x1-PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const PNG2 = Buffer.concat([PNG, Buffer.from('anderer-inhalt')]);

before(async () => {
  if (!testDb) return;
  api = await import('../dist/services/asset-upload.js');
  ablage = await import('../dist/services/blender-ablage.js');
  steuerung = await import('../dist/services/blender-auftrag-steuerung.js');
  ({ AssetSpeicher } = await import('../dist/services/asset-speicher.js'));
  ({ ladeAssetKonfiguration } = await import('../dist/config/asset-konfig.js'));
  admin = await testClient();
  await admin.query('CREATE SCHEMA ' + schema);
  await admin.query('SET search_path TO ' + schema + ',public');
  for (const sql of ['95_asset_intel.sql', '96_asset_transport.sql', '98_asset_upload.sql', '99_asset_manifest.sql', '100_asset_konflikte.sql', '200_blender_dienst.sql']) await admin.query(await fs.readFile(new URL('../src/db/schema-sql/' + sql, import.meta.url), 'utf8'));
  root = await fs.mkdtemp(join(tmpdir(), 'p32-abl-'));
  cfg = ladeAssetKonfiguration({ SYNAPSE_ASSET_ENABLED: '1', SYNAPSE_REVERSE_ENABLED: '1', SYNAPSE_PROJEKTE_ROOT: join(root, 'projekt'), SYNAPSE_REVERSE_ROOT: join(root, 'reverse') });
  pool = {
    async connect() { const c = await testClient(); await c.query('SET search_path TO ' + schema + ',public'); return { ...c, release: () => c.end() }; },
    async query(sql, values) { const c = await this.connect(); try { return await c.query(sql, values); } finally { await c.release(); } },
  };
});
after(async () => { if (admin) { await admin.query('DROP SCHEMA ' + schema + ' CASCADE'); await admin.end(); } if (root) await fs.rm(root, { recursive: true, force: true }); });

const herkunft = { art: 'vorschau', quelle_datei: 'assets/x.blend', quelle_manifest_hash: 'b'.repeat(64), operation: 'vorschau', blender_version: '5.1.1', knoten: 'server' };
async function neuerAuftrag(project, status = 'laeuft') {
  return (await pool.query('INSERT INTO blender_auftraege(project, ausloeser_account, operation, quelle_datei, status) VALUES($1,$2,$3,$4,$5) RETURNING id::text', [project, 'acc-p32-abl', 'vorschau', 'assets/x.blend', status])).rows[0].id;
}
const assetVon = (bytes) => ({ name: 'vorschau.png', art: 'vorschau', groesse: bytes.length, sha256: sha(bytes), mime: 'image/png', breite: 1, hoehe: 1 });
const eingabe = (id, bytes, teil = {}) => ({ auftrag_id: id, asset: assetVon(bytes), oeffne: () => Readable.from([bytes]), herkunft, ...teil });
const ablegen = (e) => ablage.legeBlenderErgebnisAlsAssetAb(e, { db: pool, konfiguration: cfg, sperreWarteMs: 20 });
async function finde(dir, name) {
  for (const d of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = join(dir, d.name);
    if (d.isDirectory()) { const r = await finde(p, name); if (r) return r; } else if (d.name === name) return p;
  }
  return null;
}
const code = (p) => p.then(() => null, (e) => e.code);
// Ein normaler Upload desselben Projekts (zeigt, ob die Bereichssperre frei ist).
async function andererUpload(project, name) {
  const k = new api.AssetUploadKern({ db: pool, konfiguration: cfg, quelle: 'share', transferGenerisch: async () => false });
  const c = { bereich: 'projekt', ziel_ref: project, host_id: 'user:p32-abl' };
  const b = Buffer.from('anderer-upload-' + name);
  const s = await k.erstellen(c, { logischer_pfad: name, storage_kind: 'assets', groesse: b.length, sha256: sha(b), basis_revision: '0', idempotency_key: 'abl-' + randomUUID() });
  await k.teil(c, s.id, 0, b.length, [b]);
  return k.finalisieren(c, s.id);
}

test('Erfolgreiche Ablage: Datei ready (Quelle share, eine Revision), Datensatz mit Asset und Revision, Bytes im Speicher', { skip }, async () => {
  const P = 'p32-abl-a';
  const id = await neuerAuftrag(P);
  const r = await ablegen(eingabe(id, PNG));
  assert.equal(r.pfad, 'assets/_blender/' + id + '/vorschau.png');
  assert.equal(r.revision, '1');
  assert.equal(r.unveraendert, false);
  const f = (await pool.query('SELECT id::text, storage_status, transport_sha256, deleted_at FROM asset_files WHERE project=$1 AND file_path=$2', [P, r.pfad])).rows[0];
  assert.deepEqual([f.storage_status, f.transport_sha256, f.deleted_at], ['ready', sha(PNG), null]);
  const e = (await pool.query('SELECT id::text, asset_id::text, asset_revision::text, sha256, project FROM blender_ergebnisse WHERE auftrag_id=$1', [id])).rows;
  assert.equal(e.length, 1);
  assert.deepEqual([e[0].id, e[0].asset_id, e[0].asset_revision, e[0].sha256, e[0].project], [r.ergebnis_id, f.id, '1', sha(PNG), P]);
  assert.equal((await pool.query('SELECT quelle FROM asset_revisionen WHERE asset_id=$1', [f.id])).rows[0].quelle, 'share');
  const datei = await finde(join(cfg.speicher.root, P), 'vorschau.png');
  assert.ok(datei, 'Datei im Speicher nicht gefunden');
  assert.deepEqual(await fs.readFile(datei), PNG);
});

test('Wiederholung mit gleichem Inhalt: dieselbe ID, keine zweite Revision, ein Datensatz (B3)', { skip }, async () => {
  const P = 'p32-abl-a';
  const id = await neuerAuftrag(P);
  const a = await ablegen(eingabe(id, PNG));
  const b = await ablegen(eingabe(id, PNG));
  assert.equal(b.unveraendert, true);
  assert.deepEqual([b.ergebnis_id, b.asset_id, b.revision], [a.ergebnis_id, a.asset_id, a.revision]);
  assert.equal(Number((await pool.query('SELECT count(*) n FROM blender_ergebnisse WHERE auftrag_id=$1', [id])).rows[0].n), 1);
  assert.equal(Number((await pool.query('SELECT count(*) n FROM asset_revisionen WHERE asset_id=$1', [a.asset_id])).rows[0].n), 1);
});

test('Anderer Inhalt am Ergebnispfad: ergebnis_schon_vorhanden, Datei bleibt unveraendert', { skip }, async () => {
  const P = 'p32-abl-a';
  const id = await neuerAuftrag(P);
  const a = await ablegen(eingabe(id, PNG));
  assert.equal(await code(ablegen(eingabe(id, PNG2))), 'ergebnis_schon_vorhanden');
  assert.equal((await pool.query('SELECT transport_sha256 FROM asset_files WHERE id=$1', [a.asset_id])).rows[0].transport_sha256, sha(PNG));
});

test('Auftrag nicht mehr aktiv VOR dem Upload: nichts geschrieben', { skip }, async () => {
  const P = 'p32-abl-a';
  const id = await neuerAuftrag(P, 'abgebrochen');
  assert.equal(await code(ablegen(eingabe(id, PNG))), 'auftrag_beendet');
  assert.equal(Number((await pool.query('SELECT count(*) n FROM asset_files WHERE project=$1 AND file_path LIKE $2', [P, '%' + id + '%'])).rows[0].n), 0);
});

test('Abbruch WAEHREND des Uploads: kein Datensatz und auftrag_beendet; ein anderer Upload im selben Projekt geht; die Datei wird als verwaist gefunden und geloescht', { skip }, async () => {
  const P = 'p32-abl-b';
  const id = await neuerAuftrag(P);
  const e = eingabe(id, PNG, {
    oeffne: () => Readable.from((async function* () {
      await pool.query("UPDATE blender_auftraege SET status='abgebrochen', beendet_at=clock_timestamp() WHERE id=$1", [id]);
      yield PNG;
    })()),
  });
  assert.equal(await code(ablegen(e)), 'auftrag_beendet');
  assert.equal(Number((await pool.query('SELECT count(*) n FROM blender_ergebnisse WHERE auftrag_id=$1', [id])).rows[0].n), 0);
  // Die Bereichssperre ist frei: ein anderer Upload desselben Projekts klappt.
  const anders = await andererUpload(P, 'danach.png');
  assert.equal(anders.status, 'finalisiert');
  // Die Datei liegt ready ohne Datensatz und wird gefunden (abgebrochener Auftrag).
  const v = (await steuerung.findeVerwaisteBlenderDateien(pool, { project: P })).find((x) => x.auftrag_id === id);
  assert.ok(v, 'verwaiste Datei nicht gefunden');
  assert.deepEqual([v.storage_status, v.revision], ['ready', '1']);
  assert.equal((await ablage.loescheVerwaisteBlenderDatei(v, { db: pool, konfiguration: cfg })).status, 'geloescht');
  assert.ok((await pool.query('SELECT deleted_at FROM asset_files WHERE id=$1', [v.asset_id])).rows[0].deleted_at);
  assert.equal((await steuerung.findeVerwaisteBlenderDateien(pool, { project: P })).filter((x) => x.auftrag_id === id).length, 0);
  // Wiederholbar: ein zweiter Aufruf mit derselben Zeile wirft nicht.
  await assert.doesNotReject(ablage.loescheVerwaisteBlenderDatei(v, { db: pool, konfiguration: cfg }));
});

test('Dateizeile nach Rueckbau: nur die beweisbar nie veroeffentlichte Zeile unter assets/_blender/ wird entfernt; alles andere bleibt', { skip }, async () => {
  const P = 'p32-abl-d';
  const zeile = async (pfad, o = {}) => (await pool.query("INSERT INTO asset_files(project,file_path,file_name,status,storage_status,storage_key,transport_revision,transport_sha256,file_size) VALUES($1,$2,$3,'ok',$4,$5,$6,$7,1) RETURNING id::text", [P, pfad, pfad.split('/').pop(), o.status ?? 'legacy_local', o.key ?? null, o.rev ?? null, o.sha ?? null])).rows[0].id;
  const da = async (pfad) => Number((await pool.query('SELECT count(*) n FROM asset_files WHERE project=$1 AND file_path=$2', [P, pfad])).rows[0].n);
  const leer = 'assets/_blender/' + randomUUID() + '/leer.png';
  await zeile(leer);
  assert.equal(await ablage.entferneNeueLeereBlenderDateizeile(pool, P, leer), true);
  assert.equal(await da(leer), 0);
  assert.equal(await ablage.entferneNeueLeereBlenderDateizeile(pool, P, leer), false, 'zweiter Aufruf: nichts mehr da');
  // Veroeffentlicht (Bytes + Revision): bleibt.
  const fertig = 'assets/_blender/' + randomUUID() + '/fertig.png';
  const id = await zeile(fertig, { status: 'ready', key: 'k1', rev: 1, sha: 'a'.repeat(64) });
  await pool.query("INSERT INTO asset_revisionen(asset_id,revision,sha256,groesse,storage_key,quelle) VALUES($1,1,$2,1,'k1','share')", [id, 'a'.repeat(64)]);
  assert.equal(await ablage.entferneNeueLeereBlenderDateizeile(pool, P, fertig), false);
  assert.equal(await da(fertig), 1);
  // legacy_local, aber MIT Revision (war einmal veroeffentlicht): bleibt.
  const alt = 'assets/_blender/' + randomUUID() + '/alt.png';
  const id2 = await zeile(alt);
  await pool.query("INSERT INTO asset_revisionen(asset_id,revision,sha256,groesse,storage_key,quelle) VALUES($1,1,$2,1,'k2','share')", [id2, 'b'.repeat(64)]);
  assert.equal(await ablage.entferneNeueLeereBlenderDateizeile(pool, P, alt), false);
  assert.equal(await da(alt), 1);
  // Ausserhalb des Ergebnisbereichs: nie.
  const aussen = 'assets/texturen/leer.png';
  await zeile(aussen);
  assert.equal(await ablage.entferneNeueLeereBlenderDateizeile(pool, P, aussen), false);
  assert.equal(await da(aussen), 1);
});

test('Rueckruf wirft (echter Datenbankfehler im Datensatz): Zustand von Datei, Sitzung und Bereichssperre wird festgehalten; kein Datensatz', { skip }, async (t) => {
  const P = 'p32-abl-c';
  const id = await neuerAuftrag(P);
  // dauer_ms ausserhalb von INTEGER: die Vorab-Pruefung prueft das nicht, der INSERT im Rueckruf scheitert.
  const e = eingabe(id, PNG, { herkunft: { ...herkunft, dauer_ms: 9999999999999 } });
  const fehler = await ablegen(e).then(() => null, (x) => x);
  assert.ok(fehler, 'der Fehler im Rueckruf muss die Ablage scheitern lassen');
  assert.equal(Number((await pool.query('SELECT count(*) n FROM blender_ergebnisse WHERE auftrag_id=$1', [id])).rows[0].n), 0);
  const datei = (await pool.query('SELECT storage_status, prepared_upload_id IS NOT NULL AS prepared FROM asset_files WHERE project=$1 AND file_path=$2', [P, 'assets/_blender/' + id + '/vorschau.png'])).rows[0] ?? null;
  const sitzung = (await pool.query("SELECT status FROM asset_upload_sitzungen WHERE ziel_ref=$1 AND logischer_pfad=$2 ORDER BY created_at DESC LIMIT 1", [P, 'assets/_blender/' + id + '/vorschau.png'])).rows[0] ?? null;
  let sperre = 'frei';
  try { await andererUpload(P, 'nach-fehler.png'); } catch (x) { sperre = 'gesperrt: ' + String(x.code ?? x.message).slice(0, 80); }
  // Festgehalten statt vorab behauptet: Dieser Fall belegt den echten Zustand fuer den Wiederherstellungsweg (ahorn 44fee182).
  t.diagnostic('Rueckruf-wirft-Zustand: ' + JSON.stringify({ fehler: String(fehler.code ?? fehler.message).slice(0, 120), datei, sitzung, bereichssperre: sperre }));
  // D2 t323: nach dem Fehler bleibt die Bereichssperre stehen (Datei prepared, Sitzung vollstaendig). WIEDERHERSTELLUNG: Solange die Lease laeuft, tut die Funktion nichts (recovery_unbestaetigt/kein Treffer);
  // nach Ablauf der Lease (hier per UPDATE vorgezogen) stellt sie die Sitzung ueber AssetUploadKern.recovery wieder her.
  const vorher = await ablage.stelleBlenderAblagenWiederHer({ db: pool, konfiguration: cfg });
  assert.deepEqual(vorher.wiederhergestellt, [], 'vor Ablauf der Lease darf nichts wiederhergestellt werden');
  await pool.query("UPDATE asset_upload_sitzungen SET finalisierer_bis = clock_timestamp() - interval '1 second' WHERE ziel_ref=$1 AND host_id='blender-api' AND status='vollstaendig'", [P]);
  const rec = await ablage.stelleBlenderAblagenWiederHer({ db: pool, konfiguration: cfg });
  t.diagnostic('Wiederherstellung: ' + JSON.stringify(rec));
  assert.equal(rec.wiederhergestellt.length, 1, JSON.stringify(rec));
  assert.deepEqual(rec.offen, []);
  // Danach ist die Bereichssperre frei, die Datei nicht mehr prepared, die Sitzung nicht mehr vollstaendig, und es gibt weiterhin KEINEN Datensatz.
  const nachher = await andererUpload(P, 'nach-wiederherstellung.png');
  assert.equal(nachher.status, 'finalisiert');
  const d2 = (await pool.query('SELECT storage_status, prepared_upload_id IS NOT NULL AS prepared FROM asset_files WHERE project=$1 AND file_path=$2', [P, 'assets/_blender/' + id + '/vorschau.png'])).rows[0] ?? null;
  assert.equal(d2, null, 'die leere Dateizeile der neuen Datei muss nach dem Rueckbau entfernt sein: ' + JSON.stringify(d2));
  assert.deepEqual(rec.zeilen_entfernt, ['assets/_blender/' + id + '/vorschau.png']);
  assert.deepEqual(rec.zeilen_behalten, []);
  assert.notEqual((await pool.query('SELECT status FROM asset_upload_sitzungen WHERE ziel_ref=$1 AND logischer_pfad=$2 ORDER BY created_at DESC LIMIT 1', [P, 'assets/_blender/' + id + '/vorschau.png'])).rows[0].status, 'vollstaendig');
  assert.equal(Number((await pool.query('SELECT count(*) n FROM blender_ergebnisse WHERE auftrag_id=$1', [id])).rows[0].n), 0);
  // Wiederholbar: ein zweiter Lauf findet nichts mehr.
  assert.deepEqual((await ablage.stelleBlenderAblagenWiederHer({ db: pool, konfiguration: cfg })).wiederhergestellt, []);
});
