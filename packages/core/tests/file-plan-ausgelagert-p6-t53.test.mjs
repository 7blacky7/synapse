/** P6-T53: ausgelagerte Ops (Co-Edit-Waits) im Ursprungsplan sichtbar - rein + gegen synapse_test (nur Testdatenbank).
 * Herkunft: Befund f7070d91 / Fundliste e57ae068 (Plan 38343, Doppel-Wait 9e2f4c28 + 8be97aff).
 * Aufruf: node tests/file-plan-ausgelagert-p6-t53.test.mjs (nach Build von packages/core). */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
const url = new URL(process.env.DATABASE_URL || 'http://ungueltig');
assert.equal(url.port, '5433'); assert.equal(url.pathname, '/synapse_test');
const A = await import('../dist/services/file-plan-ausgelagert.js');
const { getPool, closePool } = await import('../dist/db/client.js');
let fehler = 0;
const check = async (name, fn) => { try { await fn(); console.log('OK ' + name); } catch (e) { fehler++; console.error('FEHLER ' + name + ': ' + e.stack); } };

// Rein: Zustandstabelle.
await check('zustandAusgelagert', async () => {
  const z = (wait_status, ziel_status, abgelaufen = false, beigetragen = false) => A.zustandAusgelagert({ wait_status, ziel_status, abgelaufen, beigetragen });
  assert.equal(z('ready', 'committed', true, true), 'committet');
  assert.equal(z('waiting', 'committed', true, false), 'verpasst');
  assert.equal(z('ready', 'cancelled', false, true), 'ziel_verworfen');
  assert.equal(z('waiting', 'cancelled'), 'verpasst');
  assert.equal(z('closed', 'open'), 'geschlossen');
  assert.equal(z('no_changes', 'open'), 'no_changes');
  assert.equal(z('conflict', 'open'), 'konflikt');
  assert.equal(z('linked', 'open'), 'eingehaengt');
  assert.equal(z('waiting', 'open', true), 'abgelaufen');
  assert.equal(z('waiting', 'open', false), 'wartet');
  assert.equal(z('waiting', null, false), 'wartet');
});

const pool = getPool();
const P = 'p6-t53-' + randomUUID();
const plan = async (owner, status, ops) => (await pool.query(
  "INSERT INTO file_batch_plans(project,owner_agent_id,ops,expected_hashes,previews,status,expires_at) VALUES($1,$2,$3::jsonb,'{}'::jsonb,'[]'::jsonb,$4,NOW()+INTERVAL '1 day') RETURNING id::text",
  [P, owner, JSON.stringify(ops), status])).rows[0].id;
const op = (f, agent) => ({ action: 'search_replace', file_path: f, search: 'a', replace: 'b', agent_id: agent });
const wait = async (source, ziel, status, files, ops, { abgelaufen = false, beigetragen = false } = {}) => (await pool.query(
  `INSERT INTO file_batch_waits(source_plan_id,project,waiting_agent,primary_agent,shared_files,deferred_ops,deferred_op_indexes,expires_at,primary_plan_id,status,contributed_files)
   VALUES($1::bigint,$2,'p6t53-a','p6t53-b',$3::text[],$4::jsonb,$5::int[],NOW()+($6||' minutes')::interval,$7::bigint,$8,$9::text[]) RETURNING wait_token::text`,
  [source, P, files, JSON.stringify(ops), ops.map((_, i) => i + 1), abgelaufen ? '-5' : '30', ziel, status, beigetragen ? files : []])).rows[0].wait_token;

try {
  await check('ohne ausgelagerte Ops: kein Feld (Antwort unveraendert)', async () => {
    const leer = await plan('p6t53-a', 'open', [op('x.ts', 'p6t53-a')]);
    assert.equal(await A.leseAusgelagerteOps(leer), null);
    assert.deepEqual(await A.ausgelagertFeld(leer), {});
  });
  await check('Plan wie 38343: Zaehler, Zustaende, doppelt_mit, auch geschlossene Waits', async () => {
    const zielOffen = await plan('p6t53-b', 'open', [op('z.ts', 'p6t53-b')]);
    const zielFertig = await plan('p6t53-b', 'committed', [op('y.ts', 'p6t53-b')]);
    const quelle = await plan('p6t53-a', 'committed', [op('a.ts', 'p6t53-a'), op('b.ts', 'p6t53-a')]);
    const traeger = await plan('p6t53-a', 'open', []);
    const dOp = [op('z.ts', 'p6t53-a')];
    const wQuelle = await wait(quelle, zielOffen, 'waiting', ['z.ts'], dOp, { abgelaufen: true });
    const wTraeger = await wait(traeger, zielOffen, 'linked', ['z.ts'], dOp, { beigetragen: true });
    await wait(quelle, zielFertig, 'waiting', ['y.ts'], [op('y.ts', 'p6t53-a')], { abgelaufen: true });
    await wait(quelle, zielOffen, 'closed', ['w.ts'], [op('w.ts', 'p6t53-a')]);
    const a = await A.leseAusgelagerteOps(quelle);
    assert.ok(a && !a.fehler, JSON.stringify(a));
    assert.equal(a.im_plan, 2); assert.equal(a.ausgelagert, 3); assert.equal(a.angefragt, 5);
    const nach = Object.fromEntries(a.waits.map((w) => [w.dateien[0], w]));
    assert.equal(nach['z.ts'].zustand, 'abgelaufen'); assert.deepEqual(nach['z.ts'].doppelt_mit, [wTraeger], 'Doppel-Wait sichtbar');
    assert.equal(nach['z.ts'].ziel_plan_id, zielOffen); assert.equal(nach['z.ts'].ops[0].file_path, 'z.ts');
    assert.equal(nach['y.ts'].zustand, 'verpasst', 'Ziel committet ohne Beitrag');
    assert.equal(nach['w.ts'].zustand, 'geschlossen', 'geschlossener Wait bleibt sichtbar');
    assert.equal(nach['w.ts'].doppelt_mit, undefined);
    assert.equal(a.nicht_geschrieben, 3);
    const t = await A.leseAusgelagerteOps(traeger);
    assert.equal(t.waits[0].zustand, 'eingehaengt'); assert.deepEqual(t.waits[0].doppelt_mit, [wQuelle]);
    assert.equal(t.nicht_geschrieben, 0);
    assert.ok((await A.ausgelagertFeld(quelle)).ausgelagerte_ops, 'Feld fuer plan_status/commit');
  });
  await check('plan_status (pollPlanStatus) traegt ausgelagerte_ops', async () => {
    process.env.SYNAPSE_PLAN_PRUEFUNG = '0';
    const batch = await import('../dist/services/file-batch.js');
    const quelle = (await pool.query("SELECT source_plan_id::text AS id FROM file_batch_waits WHERE project=$1 AND status='closed' LIMIT 1", [P])).rows[0].id;
    const s = await batch.pollPlanStatus({ plan_id: quelle });
    assert.equal(s.ausgelagerte_ops?.angefragt, 5, JSON.stringify(s.ausgelagerte_ops));
  });
} finally {
  await pool.query('DELETE FROM file_batch_waits WHERE project=$1', [P]).catch(() => {});
  await pool.query('DELETE FROM file_batch_plans WHERE project=$1', [P]).catch(() => {});
  await closePool();
}
if (fehler) { console.error(fehler + ' Fehler'); process.exit(1); }
console.log('P6-T53 alle Checks gruen');
process.exit(0);
