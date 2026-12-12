/**
 * Asset-Paket (Koordinator 44868): vier Asset-Schalter eines Projekts gemeinsam. Nur gegen synapse_test (DATABASE_URL), eigenes Testprojekt,
 * Aufraeumen der Schalterzeilen am Ende.
 *   node packages/rest-api/tests/asset-paket-p22-t348.test.mjs
 */
import assert from 'node:assert/strict';
const C = await import(new URL('../../core/dist/index.js', import.meta.url).href);
const url = process.env.DATABASE_URL;
assert.ok(url && /synapse_test/.test(url), 'nur gegen synapse_test (DATABASE_URL)');
const P = 'asset-paket-test-' + Math.random().toString(36).slice(2, 8);
const pool = C.getPool();
const code = async (f) => { try { await f(); return null; } catch (e) { return e.code ?? e.message; } };
const user = { art: 'user' };
try {
  // Testprojekt in der Registry anlegen (sonst projekt_unbekannt). hostname und path sind Pflichtspalten; Fehler hier NICHT verschlucken.
  await pool.query("INSERT INTO projects (name, hostname, path) VALUES ($1, 'asset-paket-test', '/tmp/' || $1) ON CONFLICT DO NOTHING", [P]);

  // 1) Ausgangslage: alles aus
  let s = await C.leseAssetPaket(P);
  assert.equal(s.zustand, 'aus'); assert.equal(s.schalter.length, 4);
  assert.deepEqual(s.schalter.map((x) => x.funktion).sort(), [...C.ASSET_PAKET_FUNKTIONEN].sort());

  // 2) Pflichtfelder und Rechte
  assert.equal(await code(() => C.setzeAssetPaket(user, P, 'ja', 'Test Paket')), 'aktiv_fehlt');
  assert.equal(await code(() => C.setzeAssetPaket(user, P, true, 'ab')), 'grund_fehlt');
  assert.equal(await code(() => C.setzeAssetPaket(null, P, true, 'Test Paket')), 'recht_fehlt');
  assert.equal(await code(() => C.setzeAssetPaket({ art: 'identity', identity_id: 'gibt-es-nicht' }, P, true, 'Test Paket')), 'recht_fehlt');
  assert.equal(await code(() => C.leseAssetPaket('  ')), 'project_fehlt');
  assert.equal((await C.leseAssetPaket(P)).zustand, 'aus', 'abgelehnte Aufrufe aendern nichts');

  // 3) EIN: alle vier, Ebene projekt
  s = await C.setzeAssetPaket(user, P, true, 'Test Paket EIN');
  assert.equal(s.zustand, 'an');
  assert.ok(s.schalter.every((x) => x.aktiv && x.ebene === 'projekt'));
  assert.match(s.hinweis, /asset_sync\.aktiv/);
  // andere Projekte bleiben unberuehrt
  assert.equal((await C.leseAssetPaket(P + '-anderes')).zustand, 'aus');

  // 4) einzelner Schalter AUS -> teilweise; Paket erneut EIN -> wieder an (idempotent)
  await C.setzeProfilProduktSchalter({ ebene: 'projekt', project: P, funktion: 'asset_pc_zustellung', aktiv: false, grund: 'Test teilweise' }, { system: 'user' });
  assert.equal((await C.leseAssetPaket(P)).zustand, 'teilweise');
  assert.equal((await C.setzeAssetPaket(user, P, true, 'Test Paket wieder EIN')).zustand, 'an');
  assert.equal((await C.setzeAssetPaket(user, P, true, 'Test Paket nochmal EIN')).zustand, 'an');

  // 5) AUS: alle vier aus
  s = await C.setzeAssetPaket(user, P, false, 'Test Paket AUS');
  assert.equal(s.zustand, 'aus'); assert.ok(s.schalter.every((x) => !x.aktiv));

  // 6) unbekanntes Projekt
  assert.equal(await code(() => C.setzeAssetPaket(user, P + '-phantom', true, 'Test Phantom')), 'projekt_unbekannt');
  console.log('Asset-Paket: ok');
} finally {
  await pool.query('DELETE FROM agent_profil_schalter WHERE project = $1', [P]).catch(() => undefined);
  await pool.query('DELETE FROM projects WHERE name = $1', [P]).catch(() => undefined);
  await pool.end().catch(() => undefined);
}
