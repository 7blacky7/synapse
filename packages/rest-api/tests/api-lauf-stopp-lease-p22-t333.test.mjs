/**
 * P22-T333 Lease-Fix: Stoppen kuerzt die Lauf-Sperre auf hoechstens 5 s. Nur gegen synapse_test (DATABASE_URL), privates Schema, nichts anderes angefasst.
 *   node packages/rest-api/tests/api-lauf-stopp-lease-p22-t333.test.mjs
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
// pg nicht direkt aus rest-api laden (im sauberen pnpm-Worktree fehlt es dort): ueber packages/core aufloesen, wo es Abhaengigkeit ist.
const pg = createRequire(new URL('../../core/package.json', import.meta.url))('pg');
const { STEUER_SQL } = await import(new URL('../../core/dist/services/api-agent-lauf-dienst.js', import.meta.url).href);
const { PRUEFE_AKTIV_SQL } = await import(new URL('../dist/services/api-agent-lauf.js', import.meta.url).href);

const url = process.env.DATABASE_URL;
assert.ok(url && /synapse_test/.test(url), 'nur gegen synapse_test (DATABASE_URL)');
const schema = 't333_' + Math.random().toString(36).slice(2, 8);
const c = new pg.Client({ connectionString: url });
await c.connect();
try {
  await c.query('CREATE SCHEMA ' + schema);
  await c.query('SET search_path TO ' + schema);
  await c.query(`CREATE TABLE api_agent_laeufe (identity_id text PRIMARY KEY, status text NOT NULL DEFAULT 'bereit', lease_token uuid, lease_bis timestamptz,
    aktualisiert_am timestamptz NOT NULL DEFAULT now())`);
  const zeile = (id, status, leaseSek) => c.query(
    `INSERT INTO api_agent_laeufe (identity_id, status, lease_token, lease_bis) VALUES ($1, $2, CASE WHEN $3::int IS NULL THEN NULL ELSE gen_random_uuid() END, CASE WHEN $3::int IS NULL THEN NULL ELSE now() + make_interval(secs => $3::int) END)`, [id, status, leaseSek]);
  const rest = async (id) => (await c.query('SELECT status, lease_token IS NOT NULL AS hat, EXTRACT(EPOCH FROM (lease_bis - now()))::float8 AS rest FROM api_agent_laeufe WHERE identity_id=$1', [id])).rows[0];

  // 1) laufender Lauf mit 120-s-Sperre: Stopp -> gestoppt, Sperre hoechstens 5 s
  await zeile('a', 'laeuft', 120);
  assert.equal((await c.query(STEUER_SQL.stoppen, ['a'])).rowCount, 1);
  let r = await rest('a');
  assert.equal(r.status, 'gestoppt'); assert.equal(r.hat, true); assert.ok(r.rest <= 5.5, 'Sperre gekuerzt: ' + r.rest);

  // 2) kuerzere Sperre bleibt unveraendert (nicht verlaengert)
  await zeile('b', 'laeuft', 2);
  await c.query(STEUER_SQL.stoppen, ['b']);
  r = await rest('b');
  assert.equal(r.status, 'gestoppt'); assert.ok(r.rest <= 2.5, 'nicht verlaengert: ' + r.rest);

  // 3) ohne Sperre: nur Status, lease_bis bleibt leer
  await zeile('c', 'bereit', null);
  await c.query(STEUER_SQL.stoppen, ['c']);
  r = await rest('c');
  assert.equal(r.status, 'gestoppt'); assert.equal(r.hat, false); assert.equal(r.rest, null);

  // 4) schon gestoppt mit langer (verwaister) Sperre: zweites Stoppen kuerzt sie
  await zeile('d', 'gestoppt', 120);
  assert.equal((await c.query(STEUER_SQL.stoppen, ['d'])).rowCount, 1);
  r = await rest('d');
  assert.ok(r.rest <= 5.5, 'verwaiste Sperre gekuerzt: ' + r.rest);

  // 5) schon gestoppt ohne lange Sperre: nichts zu tun (rowCount 0 -> lauf_status_unpassend wie bisher)
  assert.equal((await c.query(STEUER_SQL.stoppen, ['c'])).rowCount, 0);
  assert.equal((await c.query(STEUER_SQL.stoppen, ['d'])).rowCount, 0);

  // 6) Pause bleibt unberuehrt (Sperre unveraendert)
  await zeile('e', 'laeuft', 120);
  await c.query(STEUER_SQL.pausieren, ['e']);
  r = await rest('e');
  assert.equal(r.status, 'pausiert'); assert.ok(r.rest > 100, 'Pause kuerzt die Sperre nicht: ' + r.rest);
  // 7) ahorn NO-GO 38799: ein Turn, der nach dem Stopp noch ein langes Werkzeug ausfuehrt, behaelt seine Sperre (Takt verlaengert sie auf 10 s)
  await zeile('f', 'laeuft', 120);
  const token = (await c.query("SELECT lease_token::text AS t FROM api_agent_laeufe WHERE identity_id='f'")).rows[0].t;
  await c.query(STEUER_SQL.stoppen, ['f']);
  r = await rest('f');
  assert.ok(r.rest <= 5.5, 'direkt nach dem Stopp kurz: ' + r.rest);
  const takt = await c.query(PRUEFE_AKTIV_SQL, ['f', token, 120]);
  assert.equal(takt.rows[0].status, 'gestoppt');
  r = await rest('f');
  assert.ok(r.rest > 8 && r.rest <= 10.5, 'laufender gestoppter Turn: Sperre bleibt gueltig (~10 s): ' + r.rest);
  assert.equal((await c.query("SELECT (lease_token IS NOT NULL AND lease_bis > now()) AS aktiv FROM api_agent_laeufe WHERE identity_id='f'")).rows[0].aktiv, true);
  // ohne weiteren Takt (Werkzeug fertig, Turn raeumt auf / Prozess weg) laeuft die Sperre nach hoechstens 10 s aus: kein Takt -> keine Verlaengerung
  // (gibFrei setzt lease_token=NULL: dann findet der Takt keine Zeile und bricht ab)
  await c.query("UPDATE api_agent_laeufe SET lease_token = NULL, lease_bis = NULL WHERE identity_id='f'");
  assert.equal((await c.query(PRUEFE_AKTIV_SQL, ['f', token, 120])).rowCount, 0);
  // 8) normale Laeufe werden wie bisher voll verlaengert, falsches Token verlaengert nichts
  await zeile('g', 'laeuft', 5);
  const tokenG = (await c.query("SELECT lease_token::text AS t FROM api_agent_laeufe WHERE identity_id='g'")).rows[0].t;
  assert.equal((await c.query(PRUEFE_AKTIV_SQL, ['g', tokenG, 120])).rows[0].status, 'laeuft');
  r = await rest('g');
  assert.ok(r.rest > 115, 'laufender Turn: volle Dauer: ' + r.rest);
  assert.equal((await c.query(PRUEFE_AKTIV_SQL, ['g', '00000000-0000-0000-0000-000000000000', 120])).rowCount, 0);
  console.log('P22-T333 Stopp gibt Lease frei: ok');
} finally {
  await c.query('SET search_path TO public').catch(() => undefined);
  await c.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE').catch(() => undefined);
  await c.end();
}
