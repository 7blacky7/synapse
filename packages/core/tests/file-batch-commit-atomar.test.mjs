/** P22-T256 / 44740: ein Transaktionsabbruch und eine verlorene COMMIT-Antwort beim Einzelplan. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const ziel = new URL(process.env.DATABASE_URL ?? 'http://ungueltig');
assert.equal(ziel.port, '5433', 'Nur die Testinstanz darf benutzt werden');
assert.equal(ziel.pathname, '/synapse_test');
process.env.SYNAPSE_SKIP_EMBEDDINGS = '1';
process.env.PARSER_LOOP_DISABLED = '1';
delete process.env.SYNAPSE_DATABASE_URL;

const { getPool } = await import('../dist/db/client.js');
const { planBatch, commitBatch } = await import('../dist/services/file-batch.js');
const pool = getPool();
const project = 'test-commit-atomar-' + randomUUID();
const agent_id = 'test-commit-atomar';
const plan = (ops) => planBatch({ project, agent_id, ops });
const commit = (plan_id) => commitBatch({ plan_id, agent_id });
const lesen = async () => (await pool.query(
  'SELECT file_path, content FROM code_files WHERE project = $1 AND deleted_at IS NULL ORDER BY file_path', [project],
)).rows;
const status = async (id) => (await pool.query(
  'SELECT status::text FROM file_batch_plans WHERE id = $1 AND project = $2', [id, project],
)).rows[0]?.status;
const versionen = async (id) => (await pool.query(
  'SELECT count(*)::int AS n FROM file_versions WHERE batch_id = $1 AND project = $2', [id, project],
)).rows[0].n;

async function mitVerbindungsfehler(planId, nachCommit, lauf) {
  const verbinden = pool.connect;
  let ausgeloest = false;
  pool.connect = function (...args) {
    if (args.length) return verbinden.apply(this, args);
    return verbinden.call(this).then(client => {
      const query = client.query;
      const release = client.release;
      let statusSchreiben = false;
      client.release = function (...werte) {
        this.query = query;
        this.release = release;
        return release.apply(this, werte);
      };
      client.query = function (sql, ...werte) {
        if (typeof sql !== 'string') return query.call(this, sql, ...werte);
        if (sql.includes("UPDATE file_batch_plans SET status = 'committed'") && String(werte[0]?.[0]) === planId) {
          statusSchreiben = true;
          if (!nachCommit) {
            ausgeloest = true;
            return Promise.reject(new Error('Simulierter Verbindungsfehler vor Statuswechsel'));
          }
        }
        if (statusSchreiben && nachCommit && sql === 'COMMIT') {
          return query.call(this, sql, ...werte).then(() => {
            ausgeloest = true;
            throw new Error('Simulierter Verlust der COMMIT-Antwort');
          });
        }
        return query.call(this, sql, ...werte);
      };
      return client;
    });
  };
  try {
    await lauf();
    assert.equal(ausgeloest, true, 'Der Fehler muss die Transaktion des gewünschten Plans treffen');
  } finally {
    pool.connect = verbinden;
  }
}

try {
  const basis = await plan([
    { file_path: 'alt.txt', action: 'create', content: 'alt' },
    { file_path: 'weg.txt', action: 'create', content: 'weg' },
  ]);
  assert.equal((await commit(basis.plan_id)).success, true);

  const entwurf = await plan([
    { file_path: 'alt.txt', action: 'search_replace', search: 'alt', replace: 'geändert' },
    { file_path: 'neu.txt', action: 'create', content: 'neu' },
    { file_path: 'weg.txt', action: 'delete' },
  ]);
  assert.equal(entwurf.total_ops, 3);
  assert.deepEqual(entwurf.previews.map(op => op.ok), [true, true, true], JSON.stringify(entwurf.previews));

  await mitVerbindungsfehler(entwurf.plan_id, false, async () => {
    await assert.rejects(commit(entwurf.plan_id), /Simulierter Verbindungsfehler/);
  });
  assert.equal(await status(entwurf.plan_id), 'open');
  assert.equal(await versionen(entwurf.plan_id), 0);
  assert.deepEqual(await lesen(), [{ file_path: 'alt.txt', content: 'alt' }, { file_path: 'weg.txt', content: 'weg' }]);

  await mitVerbindungsfehler(entwurf.plan_id, true, async () => {
    const ergebnis = await commit(entwurf.plan_id);
    assert.equal(ergebnis.success, true);
    assert.equal(ergebnis.committed_ops, 3);
  });
  assert.equal(await status(entwurf.plan_id), 'committed');
  assert.equal(await versionen(entwurf.plan_id), 3);
  assert.deepEqual(await lesen(), [{ file_path: 'alt.txt', content: 'geändert' }, { file_path: 'neu.txt', content: 'neu' }]);

  const erneut = await commit(entwurf.plan_id);
  assert.equal(erneut.error, 'already_committed');
  assert.equal(await versionen(entwurf.plan_id), 3);
} finally {
  for (const tabelle of ['file_batch_waits', 'file_batch_plans', 'file_reservations', 'file_versions', 'code_files']) {
    await pool.query('DELETE FROM ' + tabelle + ' WHERE project = $1', [project]);
  }
  await pool.end();
}
