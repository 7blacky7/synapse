/**
 * P32-T13: Datenbanktests des Blender-Dienstes (core). Abgedeckt: Ergebnisse (E1 Reihenschluessel, E2 Gegenprobe, E3 Pfad, B3 idempotente Ablage, B4 Auftragsstatus), Auftrags-Steuerung
 * (bedingte Statusuebergaenge, A1), Loesch-Blocker (offene Auftraege), Projekt mit Ergebnissen LOESCHEN (E4: Ergebnisse vor Auftraegen), Z3 (verwaiste Dateien, wiederholbar)
 * und die Eingabe-Abfragen (M1 Hauptdatei getrennt + Tiefe, M2 _blender ausgeschlossen, R1 Revision, transport_sha256).
 *
 * ACHTUNG (W1, ahorn): Die Blender-Suiten (diese, blender-altlasten-db-p32-t5 in rest-api, blender-lauf-register) laufen STRENG NACHEINANDER, nie parallel: raeumeBlenderAltlastenAuf
 * bricht ALLE offenen Blender-Auftraege der Datenbank ab, nicht nur die eines Testprojekts, und wuerde die Auftraege einer parallel laufenden Suite kippen.
 * ABSICHERUNG: NUR gegen synapse_test (:5433/synapse_test, DATABASE_URL des Shell-Jobs), sonst alles uebersprungen. Eigene Testprojekte t32b-*, synthetischer Rechner pc-t32b-h,
 * Pfade /synthetic/... Qdrant ist ein Fake. Voraussetzung: core gebaut.
 */
import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import { randomUUID } from 'node:crypto';

const url = new URL(process.env.DATABASE_URL || 'http://ungueltig');
const testDb = url.port === '5433' && url.pathname === '/synapse_test';
process.env.SYNAPSE_DATABASE_URL = url.href;
const skip = !testDb && 'kein synapse_test';

const HOST = 'pc-t32b-h';
const P = { erg: 't32b-erg', steu: 't32b-steu', blk: 't32b-blk', del: 't32b-del', z3: 't32b-z3', idx: 't32b-idx', idx2: 't32b-idx2' };
const PROJEKTE = Object.values(P);
const HEX = (c) => c.repeat(64);
let core, pool;
const geheim = {};
const fakeQdrant = { liste: async () => [], punkte: async () => 0, loesche: async () => undefined };

const code = (p) => p.then(() => null, (e) => e.code);
const codeFuer = (versatz = 0) => core.totpCode(core.base32Dekodieren(geheim[HOST]), core.zeitschrittVon(Date.now()) + versatz);

async function neuerAuftrag(project, status = 'laeuft', o = {}) {
  const r = await pool.query(
    'INSERT INTO blender_auftraege(project, ausloeser_account, operation, quelle_datei, status) VALUES($1,$2,$3,$4,$5) RETURNING id::text',
    [project, o.account ?? 'acc-t32b', o.operation ?? 'vorschau', o.quelle ?? 'assets/x.blend', status]);
  return r.rows[0].id;
}
const eingang = (id, teil = {}) => ({
  auftrag_id: id, pfad: 'assets/_blender/' + id + '/vorschau.png', art: 'vorschau', quelle_datei: 'assets/x.blend', quelle_manifest_hash: HEX('b'),
  operation: 'vorschau', blender_version: '5.1.1', knoten: 'server', sha256: HEX('c'), groesse: 10, ...teil,
});
const zaehle = async (tabelle, project) => Number((await pool.query('SELECT count(*) n FROM ' + tabelle + ' WHERE project = $1', [project])).rows[0].n);
async function asset(project, pfad, o = {}) {
  await pool.query(
    "INSERT INTO asset_files(project,file_path,file_name,status,storage_status,transport_sha256,transport_revision,file_size,deleted_at) VALUES($1,$2,$3,'ok',$4,$5,$6,$7,$8)",
    [project, pfad, pfad.split('/').pop(), o.storage ?? 'ready', o.sha === undefined ? HEX('a') : o.sha, o.revision ?? 1, o.groesse ?? 10, o.geloescht ? new Date() : null]);
}
async function seed(p) {
  await pool.query('INSERT INTO projects(name,hostname,path,enabled) VALUES($1,$2,$3,true)', [p, HOST, '/synthetic/' + HOST + '/' + p]);
  await pool.query('INSERT INTO project_host_bindings(project,hostname,enabled,updated_at) VALUES($1,$2,true,NOW())', [p, HOST]);
  await pool.query("INSERT INTO projects(name,hostname,path,enabled) VALUES($1,'rest-api','/virtual/rest-api',true)", [p]);
}
async function blockiert(project) {
  const o = { db: pool, qdrant: fakeQdrant, konfig: null, agent: 'test-t32b', env: {}, project, hostname: HOST };
  // W2 (ahorn): NUR eine vorhandene Blockierliste gilt; jeder andere Fehler oder eine Antwort ohne Liste wird weitergeworfen, sonst waeren die Pruefungen 'nicht mehr blockiert' leer-gruen.
  try {
    const v = await core.projektLoeschenVorschau(o);
    if (Array.isArray(v.blockiert)) return v.blockiert.map((b) => b.grund);
    if (v.status === 'vorschau') return [];
    throw new Error('Vorschau ohne blockiert-Liste: ' + JSON.stringify(v).slice(0, 300));
  } catch (e) {
    const liste = (e && e.details && e.details.blockiert) || (e && e.blockiert);
    if (!Array.isArray(liste)) throw e;
    return liste.map((b) => b.grund);
  }
}
async function aufraeumen() {
  await pool.query('DELETE FROM blender_ergebnisse WHERE project = ANY($1::text[])', [PROJEKTE]);
  await pool.query('DELETE FROM blender_auftraege WHERE project = ANY($1::text[])', [PROJEKTE]);
  await pool.query('DELETE FROM asset_files WHERE project = ANY($1::text[])', [PROJEKTE]);
  await pool.query('DELETE FROM project_host_bindings WHERE project = ANY($1::text[])', [PROJEKTE]);
  await pool.query('DELETE FROM projects WHERE name = ANY($1::text[])', [PROJEKTE]);
  await pool.query('DELETE FROM loesch_auftraege WHERE project = ANY($1::text[]) OR hostname = $2', [PROJEKTE, HOST]).catch(() => undefined);
  await pool.query('DELETE FROM loesch_geheimnisse WHERE hostname = $1', [HOST]).catch(() => undefined);
  await pool.query('DELETE FROM loesch_login_fehlversuche WHERE hostname = $1', [HOST]).catch(() => undefined);
}

before(async () => {
  if (!testDb) return;
  core = await import('../dist/index.js');
  const { BLENDER_SCHEMA_SQL } = await import('../dist/db/blender-schema.js');
  pool = core.getPool();
  assert.equal((await pool.query('SELECT current_database() d')).rows[0].d, 'synapse_test');
  await pool.query(core.LOESCH_TOKEN_SCHEMA_SQL);
  await pool.query(BLENDER_SCHEMA_SQL);
  await aufraeumen();
});
after(async () => { if (testDb) { await aufraeumen(); await core.closePool?.(); } });

test('E1: gleiche Quelle mit zwei Ergebnisarten ergibt zwei Reihen (Art im Reihenschluessel); Kamera mit Doppelpunkt kollidiert nicht (B1)', { skip }, async () => {
  const id = await neuerAuftrag(P.erg);
  const a = await core.legeBlenderErgebnisAn(pool, eingang(id));
  const b = await core.legeBlenderErgebnisAn(pool, eingang(id, { pfad: 'assets/_blender/' + id + '/manifest.json', art: 'manifest', sha256: HEX('d') }));
  assert.notEqual(a.reihenschluessel, b.reihenschluessel);
  assert.equal(await zaehle('blender_ergebnisse', P.erg), 2);
  assert.notEqual(core.blenderReihenschluessel('C', 'vorschau', 'A:B', 'vorschau'), core.blenderReihenschluessel('B:C', 'vorschau', 'A', 'vorschau'));
  assert.notEqual(core.blenderReihenschluessel('x', 'vorschau', null, 'vorschau'), core.blenderReihenschluessel('x', 'vorschau', '-', 'vorschau'));
});

test('E2: falsches Projekt, falscher Ausloeser, falsche Quelle, falsche Operation werden abgewiesen; unbekannter Auftrag', { skip }, async () => {
  const id = await neuerAuftrag(P.erg);
  assert.equal(await code(core.legeBlenderErgebnisAn(pool, eingang(id, { project: 'anderes-projekt' }))), 'projekt_stimmt_nicht');
  assert.equal(await code(core.legeBlenderErgebnisAn(pool, eingang(id, { ausloeser_account: 'fremd' }))), 'ausloeser_stimmt_nicht');
  assert.equal(await code(core.legeBlenderErgebnisAn(pool, eingang(id, { quelle_datei: 'assets/andere.blend' }))), 'quelle_stimmt_nicht');
  assert.equal(await code(core.legeBlenderErgebnisAn(pool, eingang(id, { operation: 'export' }))), 'operation_stimmt_nicht');
  const fremd = randomUUID();
  assert.equal(await code(core.legeBlenderErgebnisAn(pool, eingang(fremd))), 'auftrag_unbekannt');
});

test('E3: Pfad nur unter assets/_blender/<eigene Auftrags-ID>/ (fremde ID, .., Grossschreibung der ID, Backslash)', { skip }, async () => {
  const id = await neuerAuftrag(P.erg);
  const andere = randomUUID();
  for (const pfad of ['assets/_blender/' + andere + '/x.png', 'assets/_blender/' + id + '/../x.png', 'assets/_blender/' + id.toUpperCase() + '/x.png', 'assets/_blender/' + id + '\\x.png', 'assets/_blender/' + id + '/', 'assets/x.png']) {
    assert.equal(await code(core.legeBlenderErgebnisAn(pool, eingang(id, { pfad }))), 'pfad_nicht_im_auftragsordner', pfad);
  }
});

test('B3: doppelte Ablage mit gleicher sha256 -> vorhandene ID, andere sha256 oder ohne sha256 -> ergebnis_schon_vorhanden; genau eine Zeile', { skip }, async () => {
  const id = await neuerAuftrag(P.erg);
  const a = await core.legeBlenderErgebnisAn(pool, eingang(id));
  const b = await core.legeBlenderErgebnisAn(pool, eingang(id));
  assert.equal(a.id, b.id);
  assert.equal(await code(core.legeBlenderErgebnisAn(pool, eingang(id, { sha256: HEX('e') }))), 'ergebnis_schon_vorhanden');
  const ohne = await neuerAuftrag(P.erg);
  await core.legeBlenderErgebnisAn(pool, eingang(ohne, { sha256: null }));
  assert.equal(await code(core.legeBlenderErgebnisAn(pool, eingang(ohne, { sha256: null }))), 'ergebnis_schon_vorhanden');
  const n = Number((await pool.query('SELECT count(*) n FROM blender_ergebnisse WHERE auftrag_id = $1', [id])).rows[0].n);
  assert.equal(n, 1);
});

test('B4: Ablage bei Status fehler und abgebrochen abgelehnt, bei laeuft und fertig erlaubt', { skip }, async () => {
  for (const st of ['fehler', 'abgebrochen']) {
    const id = await neuerAuftrag(P.erg, st);
    assert.equal(await code(core.legeBlenderErgebnisAn(pool, eingang(id))), 'auftrag_beendet', st);
  }
  for (const st of ['laeuft', 'fertig']) {
    const id = await neuerAuftrag(P.erg, st);
    assert.equal(await code(core.legeBlenderErgebnisAn(pool, eingang(id))), null, st);
  }
});

test('Steuerung: wartet->laeuft nur einmal; laeuft->fertig/fehler nur aus wartet|laeuft; abgebrochen ueberschreibt nie fertig; A1 pruefeBlenderAuftragAktiv', { skip }, async () => {
  const id = await neuerAuftrag(P.steu, 'wartet');
  assert.equal(await code(core.pruefeBlenderAuftragAktiv(pool, id)), 'auftrag_beendet');
  assert.equal(await core.starteBlenderAuftrag(pool, id, 'server'), true);
  assert.equal(await core.starteBlenderAuftrag(pool, id), false);
  assert.deepEqual(await core.pruefeBlenderAuftragAktiv(pool, id), { project: P.steu });
  assert.equal(await core.beendeBlenderAuftrag(pool, id, { ok: true, dauer_ms: 5, ergebnis: { a: 1 } }), true);
  assert.equal(await core.beendeBlenderAuftrag(pool, id, { ok: false, fehler_code: 'x' }), false);
  assert.equal(await core.brecheBlenderAuftragInDb(pool, id), false);
  assert.equal((await pool.query('SELECT status FROM blender_auftraege WHERE id=$1', [id])).rows[0].status, 'fertig');
  const f = await neuerAuftrag(P.steu, 'laeuft');
  assert.equal(await core.beendeBlenderAuftrag(pool, f, { ok: false, fehler_code: 'boom', fehler_text: 'kaputt' }), true);
  const r = (await pool.query('SELECT status, fehler_code FROM blender_auftraege WHERE id=$1', [f])).rows[0];
  assert.deepEqual([r.status, r.fehler_code], ['fehler', 'boom']);
  const w = await neuerAuftrag(P.steu, 'wartet');
  assert.equal(await core.beendeBlenderAuftrag(pool, w, { ok: false, fehler_code: 'wartefrist_abgelaufen' }), true);
  const a = await neuerAuftrag(P.steu, 'laeuft');
  assert.equal(await core.brecheBlenderAuftragInDb(pool, a), true);
  assert.equal(await core.beendeBlenderAuftrag(pool, a, { ok: true }), false);
  assert.equal(await code(core.pruefeBlenderAuftragAktiv(pool, a)), 'auftrag_beendet');
  assert.equal(await code(core.pruefeBlenderAuftragAktiv(pool, randomUUID())), 'auftrag_unbekannt');
  assert.equal(await code(core.pruefeBlenderAuftragAktiv(pool, 'kein-uuid')), 'auftrag_id_ungueltig');
});

test('Blocker: wartende und laufende Blender-Auftraege blockieren das Loeschen, nach dem Abbruch nicht mehr (nur diese Tabelle)', { skip }, async () => {
  await seed(P.blk);
  const w = await neuerAuftrag(P.blk, 'wartet');
  assert.ok((await blockiert(P.blk)).includes('blender_auftrag_offen'));
  await core.starteBlenderAuftrag(pool, w);
  assert.ok((await blockiert(P.blk)).includes('blender_auftrag_offen'));
  await core.brecheBlenderAuftragInDb(pool, w);
  assert.ok(!(await blockiert(P.blk)).includes('blender_auftrag_offen'));
  await neuerAuftrag(P.blk, 'fertig');
  assert.ok(!(await blockiert(P.blk)).includes('blender_auftrag_offen'));
});

test('E4: Projekt mit Auftraegen UND Ergebnissen loeschen: Ergebnisse vor Auftraegen, nichts bleibt', { skip }, async () => {
  await seed(P.del);
  const e = await core.loeschTokenEinrichten(HOST, { db: pool, von: 'test-t32b' });
  geheim[HOST] = new URL(e.otpauth_uri.replace('otpauth://', 'http://x/')).searchParams.get('secret');
  await core.loeschTokenBestaetigen(HOST, codeFuer(-1), { db: pool });
  const id = await neuerAuftrag(P.del, 'fertig');
  await core.legeBlenderErgebnisAn(pool, eingang(id));
  await neuerAuftrag(P.del, 'abgebrochen');
  const v = await core.projektLoeschenVorschau({ db: pool, qdrant: fakeQdrant, konfig: null, agent: 'test-t32b', env: {}, project: P.del, hostname: HOST });
  assert.equal(v.status, 'vorschau', JSON.stringify(v.blockiert));
  await core.projektLoeschenAusfuehren({ db: pool, qdrant: fakeQdrant, konfig: null, agent: 'test-t32b', env: {}, loesch_auftrag_id: v.loesch_auftrag_id, loesch_code: codeFuer(0) });
  assert.equal(await zaehle('blender_ergebnisse', P.del), 0);
  assert.equal(await zaehle('blender_auftraege', P.del), 0);
});

test('Z3: findeVerwaisteBlenderDateien ist wiederholbar, findet abgebrochene/fehlerhafte Auftraege ohne Datensatz, nicht fertige, nicht Dateien mit Datensatz, nicht geloeschte', { skip }, async () => {
  const ab = await neuerAuftrag(P.z3, 'abgebrochen');
  const fe = await neuerAuftrag(P.z3, 'fehler');
  const fer = await neuerAuftrag(P.z3, 'fertig');
  const mit = await neuerAuftrag(P.z3, 'abgebrochen');
  const dir = (id) => 'assets/_blender/' + id + '/';
  await asset(P.z3, dir(ab) + 'a.png');
  await asset(P.z3, dir(fe) + 'b.png');
  await asset(P.z3, dir(fer) + 'c.png');
  await asset(P.z3, dir(mit) + 'd.png');
  await asset(P.z3, dir(ab) + 'geloescht.png', { geloescht: true });
  await pool.query("UPDATE blender_auftraege SET status='laeuft' WHERE id=$1", [mit]);
  await core.legeBlenderErgebnisAn(pool, eingang(mit, { pfad: dir(mit) + 'd.png' }));
  await pool.query("UPDATE blender_auftraege SET status='abgebrochen' WHERE id=$1", [mit]);
  const erst = (await core.findeVerwaisteBlenderDateien(pool, { project: P.z3 })).map((x) => x.file_path).sort();
  assert.deepEqual(erst, [dir(ab) + 'a.png', dir(fe) + 'b.png'].sort());
  const zweit = (await core.findeVerwaisteBlenderDateien(pool, { project: P.z3 })).map((x) => x.file_path).sort();
  assert.deepEqual(zweit, erst);
});

test('Eingabe-Index: nur ready und nicht geloeschte, transport_sha256 und Revision, exakter Pfad im Schluessel', { skip }, async () => {
  await asset(P.idx, 'assets/a.png', { sha: HEX('1'), revision: 4 });
  await asset(P.idx, 'assets/b.png', { storage: 'pending' });
  await asset(P.idx, 'assets/c.png', { geloescht: true });
  await asset(P.idx, 'assets/D.png', { sha: null });
  const m = await core.ladeBlenderIndex(pool, P.idx, ['assets/a.png', 'assets/b.png', 'assets/c.png', 'assets/d.png', '../x', 'assets/fehlt.png']);
  assert.deepEqual([...m.keys()].sort(), ['assets/D.png', 'assets/a.png']);
  assert.equal(m.get('assets/a.png').sha256, HEX('1'));
  assert.equal(m.get('assets/a.png').revision, 4);
  assert.equal(m.get('assets/D.png').sha256, null);
});

test('M1/M2: Ordner mit mehr als 302 Dateien, Hauptdatei alphabetisch zuletzt -> ordner_zu_gross (nicht hauptdatei_fehlt); tiefe Ordner und assets/_blender/ ausgeschlossen', { skip }, async () => {
  const haupt = 'modelle/auto/zzz.gltf';
  await asset(P.idx2, haupt, { revision: 5 });
  await pool.query("UPDATE asset_files SET sha256 = $3 WHERE project = $1 AND file_path = $2", [P.idx2, haupt, HEX('f')]);
  await pool.query(
    "INSERT INTO asset_files(project,file_path,file_name,status,storage_status,transport_sha256,transport_revision,file_size) SELECT $1, 'modelle/auto/d' || lpad(i::text,4,'0') || '.png', 'd.png', 'ok', 'ready', $2, 1, 10 FROM generate_series(1,$3::int) i",
    [P.idx2, HEX('a'), 305]);
  await asset(P.idx2, 'modelle/auto/a/b/c/d/zu_tief.png');
  await asset(P.idx2, 'assets/_blender/' + randomUUID() + '/ergebnis.png');
  const liste = await core.ladeBlenderOrdner(pool, P.idx2, haupt);
  assert.equal(liste[0].pfad, haupt);
  assert.equal(liste[0].sha256, HEX('a'));
  assert.equal(liste[0].revision, 5);
  assert.ok(liste.length <= 303, String(liste.length));
  assert.ok(!liste.some((x) => x.pfad.includes('zu_tief') || x.pfad.startsWith('assets/_blender/')));
  assert.equal(core.waehleBlenderOrdnerEingabe({ haupt, kandidaten: liste }).code, 'ordner_zu_gross');
  const klein = await core.ladeBlenderOrdner(pool, P.idx, 'assets/a.png');
  assert.equal(core.waehleBlenderOrdnerEingabe({ haupt: 'assets/a.png', kandidaten: klein }).ok, true);
});
