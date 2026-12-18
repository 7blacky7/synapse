// P34-T2: Schema-Spiegel und Constraints nur auf synapse_test:5433 prüfen.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const require = createRequire(import.meta.url);
const { Client } = require('pg');
const url = new URL(process.env.SYNAPSE_TEST_DATABASE_URL || process.env.DATABASE_URL || 'http://invalid');
assert.equal(url.port, '5433');
assert.equal(url.pathname, '/synapse_test');

const sql = await readFile(new URL('../src/db/schema-sql/203_env_geheimnisse.sql', import.meta.url), 'utf8');
const spiegel = await readFile(new URL('../src/db/env-geheimnisse-schema.ts', import.meta.url), 'utf8');
assert.equal(spiegel.split(String.fromCharCode(96))[1].trim(), sql.trim());

const db = new Client({ connectionString: url.href });
const schema = 'p34_env_' + randomUUID().replaceAll('-', '');
const konto = randomUUID();
const fremd = randomUUID();
const geheimnis = randomUUID();
const anderes = randomUUID();
const wert = randomUUID();
const fingerprint = Buffer.alloc(32, 7);
const name = 'SYNAPSE_SEC_TEST_SSH_PASSWORT';

await db.connect();
try {
  await db.query('BEGIN');
  await db.query('CREATE SCHEMA ' + schema);
  await db.query('SET LOCAL search_path TO ' + schema);
  await db.query('CREATE TABLE auth_accounts (id UUID PRIMARY KEY)');
  await db.query('INSERT INTO auth_accounts VALUES ($1), ($2)', [konto, fremd]);
  await db.query(sql);
  await db.query(sql);

  const legeAn = (id, account, n) => db.query(
    "INSERT INTO env_geheimnisse (id, account_id, name, ziel_schluessel, ziel_dienst, ziel_host, art, ursprungsprojekt, erstellt_von) VALUES ($1,$2,$3,'ssh:test','ssh','test','passwort','testprojekt','test')",
    [id, account, n],
  );
  const speichereWert = (id, account, geheimnisId, hash) => db.query(
    "INSERT INTO env_geheimnis_werte (id, account_id, geheimnis_id, ziel_schluessel, wert_fingerprint, chiffre, schluessel_id) VALUES ($1,$2,$3,'ssh:test',$4,'test-chiffre','test-schluessel')",
    [id, account, geheimnisId, hash],
  );
  const binde = (account, geheimnisId, wertId, typ, zielId) => db.query(
    'INSERT INTO env_geheimnis_bindungen (account_id, geheimnis_id, wert_id, ziel_typ, ziel_id) VALUES ($1,$2,$3,$4,$5)',
    [account, geheimnisId, wertId, typ, zielId],
  );
  const gibFrei = (account, geheimnisId, quelle, zustimmung = null) => db.query(
    "INSERT INTO env_geheimnis_freigaben (account_id, geheimnis_id, project, quelle, gesetzt_von, user_zustimmung) VALUES ($1,$2,'testprojekt',$3,'test',$4)",
    [account, geheimnisId, quelle, zustimmung],
  );
  async function lehntAb(code, arbeit) {
    await db.query('SAVEPOINT pruefung');
    try {
      await assert.rejects(arbeit, { code });
    } finally {
      await db.query('ROLLBACK TO SAVEPOINT pruefung');
    }
  }

  await legeAn(geheimnis, konto, name);
  await legeAn(anderes, fremd, name);
  const variante = randomUUID();
  await legeAn(variante, konto, name + '_2');
  await lehntAb('23505', () => legeAn(randomUUID(), konto, name));
  await speichereWert(wert, konto, geheimnis, fingerprint);
  await speichereWert(randomUUID(), fremd, anderes, fingerprint);
  await lehntAb('23505', () => speichereWert(randomUUID(), konto, variante, fingerprint));
  await speichereWert(randomUUID(), konto, variante, Buffer.alloc(32, 8));

  await binde(konto, geheimnis, wert, 'rechner', 'pc-a');
  await binde(konto, geheimnis, wert, 'workspace', 'workspace-a');
  await lehntAb('23503', () => binde(fremd, anderes, wert, 'rechner', 'pc-a'));
  await lehntAb('23505', () => binde(konto, geheimnis, wert, 'rechner', 'pc-a'));
  await lehntAb('23514', () => binde(konto, geheimnis, wert, 'alle', 'pc-a'));
  const rotation = randomUUID();
  await speichereWert(rotation, konto, geheimnis, Buffer.alloc(32, 9));
  await db.query("UPDATE env_geheimnis_bindungen SET wert_id=$1 WHERE geheimnis_id=$2 AND ziel_typ='rechner'", [rotation, geheimnis]);
  const bindungen = await db.query('SELECT wert_id FROM env_geheimnis_bindungen ORDER BY ziel_typ');
  assert.deepEqual(bindungen.rows.map(row => row.wert_id), [rotation, wert]);

  await gibFrei(konto, geheimnis, 'ursprung');
  await lehntAb('23505', () => gibFrei(konto, geheimnis, 'user'));
  await lehntAb('23503', () => gibFrei(fremd, geheimnis, 'user'));
  await lehntAb('23514', () => gibFrei(konto, variante, 'koordinator', ' '));
  await lehntAb('23514', () => db.query("UPDATE env_geheimnis_freigaben SET entzogen_von='test' WHERE geheimnis_id=$1", [geheimnis]));
  await db.query("UPDATE env_geheimnis_freigaben SET entzogen_am=clock_timestamp(), entzogen_von='test' WHERE geheimnis_id=$1", [geheimnis]);
  await gibFrei(konto, geheimnis, 'koordinator', 'User hat zugestimmt');
  await db.query("INSERT INTO env_geheimnis_audit (account_id, geheimnis_id, aktion, akteur) VALUES ($1,$2,'rotiert','test')", [konto, geheimnis]);

  console.log('P34-T2: Spiegel, idempotentes Schema, Kontogrenzen, Dubletten, Rotation und Freigaben geprüft.');
} finally {
  await db.query('ROLLBACK').finally(() => db.end());
}
