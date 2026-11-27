/** P6-T55: Doppel-Waits (Retry nach Timeout) und erledigte Waits - rein + gegen synapse_test (nur Testdatenbank).
 * Herkunft: Befund 5cf5df0a / Fundliste 5e46df9e (9e2f4c28 + 8be97aff -> 38335 verklemmt).
 * Aufruf: node tests/coedit-doppel-p6-t55.test.mjs (nach Build von packages/core). */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
const url = new URL(process.env.DATABASE_URL || 'http://ungueltig');
assert.equal(url.port, '5433'); assert.equal(url.pathname, '/synapse_test');
const D = await import('../dist/services/file-coedit-doppel.js');
let fehler = 0;
const check = async (name, fn) => { try { await fn(); console.log('OK ' + name); } catch (e) { fehler++; console.error('FEHLER ' + name + ': ' + e.stack); } };
const key = (op) => JSON.stringify(op);
const op1 = { action: 'search_replace', file_path: 'z.ts', search: 'a', replace: 'b' };
const op2 = { action: 'search_replace', file_path: 'z.ts', search: 'c', replace: 'd' };

await check('rein: Doppel ohne Beitrag wird erkannt, der linked/beitragende bleibt', async () => {
  const w = (wait_token, status, contributed_files, deferred_ops) => ({ wait_token, status, contributed_files, deferred_ops });
  assert.deepEqual(D.doppelWaitTokens([w('b', 'linked', ['z.ts'], [op1]), w('a', 'waiting', [], [op1])], key), ['a'], 'wie 9e2f4c28/8be97aff');
  assert.deepEqual(D.doppelWaitTokens([w('a', 'waiting', [], [op1]), w('b', 'waiting', [], [op1])], key), ['b'], 'Gleichstand: kleinerer Token bleibt');
  assert.deepEqual(D.doppelWaitTokens([w('a', 'waiting', [], [op1]), w('b', 'waiting', [], [op2])], key), [], 'verschiedene Ops sind kein Doppel');
  assert.deepEqual(D.doppelWaitTokens([w('a', 'waiting', [], [op1, op2]), w('b', 'linked', [], [op1])], key), [], 'Obermenge bleibt');
  assert.deepEqual(D.doppelWaitTokens([w('a', 'linked', ['z.ts'], [op1]), w('b', 'linked', ['z.ts'], [op1])], key), [], 'Waits mit Beitrag nie doppelt');
  assert.deepEqual(D.doppelWaitTokens([w('a', 'waiting', [], [])], key), [], 'leerer Wait nie doppelt');
});

const W = await import('../dist/services/intern-waits.js');
const { getPool, closePool } = await import('../dist/db/client.js');
const pool = getPool();
const P = 'p6-t55-' + randomUUID();
const plan = async (status) => (await pool.query(
  "INSERT INTO file_batch_plans(project,owner_agent_id,ops,expected_hashes,previews,status,expires_at) VALUES($1,'p6t55-a','[]'::jsonb,'{}'::jsonb,'[]'::jsonb,$2,NOW()+INTERVAL '1 day') RETURNING id::text",
  [P, status])).rows[0].id;
const wait = async (source, ziel, status, { contributed = [], no_change = [] } = {}) => (await pool.query(
  `INSERT INTO file_batch_waits(source_plan_id,project,waiting_agent,primary_agent,shared_files,deferred_ops,deferred_op_indexes,expires_at,primary_plan_id,status,contributed_files,no_change_files)
   VALUES($1::bigint,$2,'p6t55-a','p6t55-b',ARRAY['z.ts'],$3::jsonb,ARRAY[0],NOW()-INTERVAL '5 minutes',$4::bigint,$5,$6::text[],$7::text[]) RETURNING wait_token::text`,
  [source, P, JSON.stringify([op1]), ziel, status, contributed, no_change])).rows[0].wait_token;
const statusVon = async (token) => (await pool.query('SELECT status FROM file_batch_waits WHERE wait_token=$1::uuid', [token])).rows[0].status;

try {
  await check('erledigte Waits: waits_tot-Vorschau zeigt sie, schliesseErledigteWaits sichert/schliesst', async () => {
    const quelle = await plan('committed');
    const ziel = await plan('committed');
    const zielOffen = await plan('open');
    const verpasst = await wait(quelle, ziel, 'waiting');
    const behandelt = await wait(quelle, ziel, 'ready', { contributed: ['z.ts'] });
    const offen = await wait(quelle, zielOffen, 'linked', { contributed: ['z.ts'] });
    const vorschau = (await W.toteWaitsListe({ project: P })).map((w) => w.wait_token);
    assert.ok(vorschau.includes(verpasst) && vorschau.includes(behandelt), 'Altbestand in der Vorschau');
    assert.ok(!vorschau.includes(offen), 'Ziel offen -> nicht erledigt');
    const r = await W.schliesseErledigteWaits(ziel);
    assert.deepEqual(r, { direkt: 1, gesichert: 1 });
    assert.equal(await statusVon(behandelt), 'closed'); assert.equal(await statusVon(verpasst), 'closed'); assert.equal(await statusVon(offen), 'linked');
    const sicherung = await pool.query("SELECT content FROM thoughts WHERE project=$1 AND 'wait-sicherung' = ANY(tags)", [P]);
    assert.equal(sicherung.rows.length, 1, 'nur der verpasste Wait wird als thought gesichert');
    assert.ok(sicherung.rows[0].content.includes(verpasst));
  });
} finally {
  await pool.query('DELETE FROM thoughts WHERE project=$1', [P]).catch(() => {});
  await pool.query('DELETE FROM file_batch_waits WHERE project=$1', [P]).catch(() => {});
  await pool.query('DELETE FROM file_batch_plans WHERE project=$1', [P]).catch(() => {});
  await closePool();
}
if (fehler) { console.error(fehler + ' Fehler'); process.exit(1); }
console.log('P6-T55 alle Checks gruen');
process.exit(0);
