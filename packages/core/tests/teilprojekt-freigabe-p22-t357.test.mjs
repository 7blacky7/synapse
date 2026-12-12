import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {TEILPROJEKT_FREIGABE_SCHEMA_SQL} from '../dist/db/teilprojekt-freigabe-schema.js';
import {
  bindeTeilprojektFreigabeAnJob, erstelleTeilprojektFreigabe,
  leseTeilprojektBytesFuerJob, leseTeilprojektManifestFuerJob,
} from '../dist/services/teilprojekt-freigabe.js';

const {Client} = createRequire(import.meta.url)('pg');
const url = new URL(process.env.DATABASE_URL || 'http://ungueltig');
assert.equal(url.port, '5433');
assert.equal(decodeURIComponent(url.pathname), '/synapse_test');
const db = new Client({connectionString: url.href});
const account = randomUUID();
const akteur = {accountId: account, ausweis: {identity_id: 'agent-a', project: 'quelle', context_epoch: 7}};
const andererAkteur = {...akteur, ausweis: {...akteur.ausweis, identity_id: 'agent-b'}};
const daemon = {hostname: 'mac-test', daemonId: 'daemon-mac-test-42', tokenHash: 'fixture-hash'};
const quellzugang = async nachweis => nachweis.quellprojekt === 'quelle' &&
  nachweis.identity_id === akteur.ausweis.identity_id && nachweis.account_id === account;
const eingabe = {quellprojekt: 'quelle', ziel: {projekt: 'ausfuehrung', hostname: daemon.hostname},
  akteur, auswahl: {dateien: ['ausgewaehlt.ts']}};

before(async () => {
  await db.connect();
  assert.equal((await db.query('SELECT current_database() AS name')).rows[0].name, 'synapse_test');
  await db.query(`
    CREATE TEMP TABLE auth_accounts (id uuid PRIMARY KEY, gesperrt boolean NOT NULL DEFAULT false);
    CREATE TEMP TABLE auth_tokens (token_hash text PRIMARY KEY, kind text, scope text, account_id uuid, expires_at timestamptz);
    CREATE TEMP TABLE agent_identitaeten (id text PRIMARY KEY, project text, status text, context_epoch int, account_id uuid);
    CREATE TEMP TABLE daemon_restore_host_bindings (token_hash text PRIMARY KEY, hostname text);
    CREATE TEMP TABLE projects (name text, enabled boolean, hostname text, path text);
    CREATE TEMP TABLE shell_jobs (id uuid PRIMARY KEY, project text, status text, target_hostname text, claimed_by text, cancelled_at timestamptz);
    CREATE TEMP TABLE code_files (project text, file_path text, content text, deleted_at timestamptz, PRIMARY KEY(project, file_path));
    CREATE TEMP TABLE asset_files (project text, file_path text, deleted_at timestamptz, PRIMARY KEY(project, file_path));
  `);
  const mirror = await readFile(new URL('../src/db/schema-sql/197_teilprojekt_freigaben.sql', import.meta.url), 'utf8');
  assert.equal(TEILPROJEKT_FREIGABE_SCHEMA_SQL.trim(), mirror.trim());
  // Die Tabellen des Testlaufs einschließlich der Freigabetabelle bleiben sitzungslokal.
  const schema = TEILPROJEKT_FREIGABE_SCHEMA_SQL.replace('CREATE TABLE IF NOT EXISTS', 'CREATE TEMP TABLE IF NOT EXISTS');
  await db.query(schema);
  await db.query(schema);

  await db.query('INSERT INTO auth_accounts (id) VALUES ($1)', [account]);
  await db.query("INSERT INTO auth_tokens VALUES ($1,'service','daemon',$2,NULL)", [daemon.tokenHash, account]);
  await db.query('INSERT INTO daemon_restore_host_bindings VALUES ($1,$2)', [daemon.tokenHash, daemon.hostname]);
  await db.query("INSERT INTO agent_identitaeten VALUES ('agent-a','quelle','aktiv',7,$1),('agent-b','quelle','aktiv',7,$1)", [account]);
  await db.query(`
    INSERT INTO projects VALUES ('quelle',true,'quelle-pc','/quelle'),('ausfuehrung',true,'mac-test','/ausfuehrung');
    INSERT INTO code_files VALUES ('quelle','ausgewaehlt.ts','ausgewählt',NULL),('quelle','fremd.ts','ausgeschlossen',NULL);
  `);
});

after(async () => db.end());

async function job(hostname = daemon.hostname) {
  const id = randomUUID();
  await db.query("INSERT INTO shell_jobs (id,project,status,target_hostname) VALUES ($1,'ausfuehrung','pending',$2)", [id, hostname]);
  return id;
}

test('Freigabe setzt Quellrecht und eindeutigen Ziel-Token voraus', async () => {
  await assert.rejects(erstelleTeilprojektFreigabe(eingabe, async () => false, db), {code: 'freigabe_verboten'});
  await assert.rejects(erstelleTeilprojektFreigabe({...eingabe, ziel: {...eingabe.ziel, hostname: 'fremd'}}, quellzugang, db),
    {code: 'freigabe_ziel_nicht_eindeutig'});
  await db.query("INSERT INTO auth_tokens VALUES ('zweiter-hash','service','daemon',$1,NULL)", [account]);
  await db.query("INSERT INTO daemon_restore_host_bindings VALUES ('zweiter-hash','mac-test')");
  try {
    await assert.rejects(erstelleTeilprojektFreigabe(eingabe, quellzugang, db), {code: 'freigabe_ziel_nicht_eindeutig'});
  } finally {
    await db.query("DELETE FROM daemon_restore_host_bindings WHERE token_hash = 'zweiter-hash'");
    await db.query("DELETE FROM auth_tokens WHERE token_hash = 'zweiter-hash'");
  }
});

test('Nur derselbe Ausweis kann an einen passenden frischen Job binden', async () => {
  const {freigabe_id: freigabeId} = await erstelleTeilprojektFreigabe(eingabe, quellzugang, db);
  const jobId = await job();
  const andererHost = await job('fremd');
  await assert.rejects(bindeTeilprojektFreigabeAnJob(db, {freigabeId, jobId, akteur: andererAkteur}), {code: 'freigabe_verboten'});
  await assert.rejects(bindeTeilprojektFreigabeAnJob(db, {freigabeId, jobId: andererHost, akteur}), {code: 'freigabe_verboten'});
  await bindeTeilprojektFreigabeAnJob(db, {freigabeId, jobId, akteur});
  await assert.rejects(bindeTeilprojektFreigabeAnJob(db, {freigabeId, jobId: await job(), akteur}), {code: 'freigabe_verboten'});
});

test('Abruf gilt für aktiven Claim, gebundenen Token und gespeicherten Pfad', async () => {
  const {freigabe_id: freigabeId} = await erstelleTeilprojektFreigabe(eingabe, quellzugang, db);
  const jobId = await job();
  await bindeTeilprojektFreigabeAnJob(db, {freigabeId, jobId, akteur});
  const manifest = (wer = daemon, id = jobId, zugang = quellzugang) => leseTeilprojektManifestFuerJob(id, wer, zugang, db);
  await assert.rejects(manifest(), {code: 'freigabe_verboten'});
  await db.query("UPDATE shell_jobs SET status='running', claimed_by=$2 WHERE id=$1", [jobId, daemon.daemonId]);
  assert.deepEqual((await manifest()).eintraege.map(e => e.pfad), ['ausgewaehlt.ts']);
  assert.deepEqual(await leseTeilprojektBytesFuerJob(jobId, 'ausgewaehlt.ts', daemon, quellzugang, db), Buffer.from('ausgewählt'));
  await assert.rejects(manifest({...daemon, tokenHash: 'anderer-token-gleicher-host'}), {code: 'freigabe_verboten'});
  await assert.rejects(manifest({...daemon, daemonId: 'daemon-mac-test-43'}), {code: 'freigabe_verboten'});
  await assert.rejects(manifest(daemon, await job()), {code: 'freigabe_verboten'});
  await assert.rejects(manifest(daemon, jobId, async () => false), {code: 'freigabe_verboten'});
  await assert.rejects(leseTeilprojektBytesFuerJob(jobId, 'fremd.ts', daemon, quellzugang, db), {code: 'pfad_nicht_freigegeben'});
  await db.query('UPDATE teilprojekt_freigaben SET gueltig_bis = clock_timestamp() WHERE id=$1', [freigabeId]);
  await assert.rejects(manifest(), {code: 'freigabe_verboten'});
});
