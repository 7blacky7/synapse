/**
 * Schema-Start (t277-Befund): die FK-Migration auf DEFERRABLE (code_symbols/code_references/code_chunks -> code_files) baute bei JEDEM
 * ensureSchema DROP+ADD neu; auf Produktion (~11,3 Mio Zeilen) brach die Validierung am statement_timeout (57014).
 * Jetzt nur, wenn die Constraint noch NICHT deferrable ist. Nur gegen synapse_test (DATABASE_URL aus der Synapse-Shell).
 *   node --test packages/core/tests/schema-fk-deferrable-p29-t3.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const wurzel = new URL('../../../', import.meta.url).pathname;
const core = await import(pathToFileURL(join(wurzel, 'packages/core/dist/index.js')).href);
const mitDb = /synapse_test/.test(process.env.DATABASE_URL ?? '');
const FKS = [['code_symbols', 'code_symbols_project_file_path_fkey'], ['code_references', 'code_references_project_file_path_fkey'], ['code_chunks', 'code_chunks_project_file_path_fkey']];

async function stand(pool) {
  const r = await pool.query(
    "SELECT conname, oid::text AS oid, condeferrable, condeferred, convalidated FROM pg_constraint WHERE conname = ANY($1::text[]) AND connamespace = current_schema()::regnamespace ORDER BY conname",
    [FKS.map((f) => f[1])]);
  return Object.fromEntries(r.rows.map((z) => [z.conname, z]));
}

test('Quelltext: Umbau nur bei NOT condeferrable (kein information_schema-Namensvergleich mehr)', async () => {
  const { readFileSync } = await import('node:fs');
  const q = readFileSync(join(wurzel, 'packages/core/src/db/schema.ts'), 'utf8');
  for (const [tabelle, name] of FKS) {
    assert.ok(q.includes(`conname = '${name}' AND conrelid = '${tabelle}'::regclass AND NOT condeferrable`), name);
    assert.ok(!q.includes(`constraint_name = '${name}'`), 'alte Bedingung weg: ' + name);
  }
});

test('Testdatenbank: zweites ensureSchema fasst deferrable FKs nicht an; nicht-deferrable wird einmal umgebaut', { skip: !mitDb && 'keine Testdatenbank', timeout: 300_000 }, async () => {
  const pool = core.getPool();
  try {
    await core.ensureSchema();
    let s = await stand(pool);
    for (const [, name] of FKS) assert.ok(s[name], 'FK vorhanden: ' + name);
    for (const [, name] of FKS) assert.equal(s[name].condeferrable, true, 'deferrable nach erstem Lauf: ' + name);

    const vorher = Object.fromEntries(Object.values(s).map((z) => [z.conname, z.oid]));
    await core.ensureSchema();
    s = await stand(pool);
    for (const [, name] of FKS) assert.equal(s[name].oid, vorher[name], 'kein DROP/ADD beim zweiten Lauf (gleiche OID): ' + name);

    // Altbestand simulieren: eine FK nicht deferrable -> der naechste Lauf baut genau diese um.
    await pool.query('ALTER TABLE code_chunks DROP CONSTRAINT code_chunks_project_file_path_fkey');
    await pool.query('ALTER TABLE code_chunks ADD CONSTRAINT code_chunks_project_file_path_fkey FOREIGN KEY (project, file_path) REFERENCES code_files(project, file_path) ON DELETE CASCADE');
    s = await stand(pool);
    assert.equal(s.code_chunks_project_file_path_fkey.condeferrable, false);
    const alt = s.code_chunks_project_file_path_fkey.oid;
    await core.ensureSchema();
    s = await stand(pool);
    assert.equal(s.code_chunks_project_file_path_fkey.condeferrable, true, 'wieder deferrable');
    assert.notEqual(s.code_chunks_project_file_path_fkey.oid, alt, 'umgebaut (neue OID)');
    assert.equal(s.code_symbols_project_file_path_fkey.oid, vorher.code_symbols_project_file_path_fkey, 'andere FK unberuehrt');
    assert.equal(s.code_references_project_file_path_fkey.oid, vorher.code_references_project_file_path_fkey, 'andere FK unberuehrt');
  } finally {
    await pool.end().catch(() => {});
  }
});
