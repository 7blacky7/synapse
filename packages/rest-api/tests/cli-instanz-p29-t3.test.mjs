/**
 * P29-T3 Y1 (Plan 91bd311d, Opus-Auflagen A1-A4 cdb2938d): Auswahl je Instanz (ort, knoten_id, container_name).
 *   node --test packages/rest-api/tests/cli-instanz-p29-t3.test.mjs
 * Herkunft: Muster cli-katalog-p29-t3.test.mjs (core/dist laden). Die Migration laeuft in einem PRIVATEN Schema der Testdatenbank synapse_test
 * (search_path), nie in public; ohne Testdatenbank werden nur die reinen Tests ausgefuehrt.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';

const wurzel = new URL('../../../', import.meta.url).pathname;
const lade = (rel) => import(pathToFileURL(join(wurzel, rel)).href);
const core = await lade('packages/core/dist/index.js');
const { CLI_KATALOG_SCHEMA_SQL, CLI_AUSWAHL_INSTANZ_SCHEMA_SQL } = await lade('packages/core/dist/db/cli-katalog-schema.js');
const A = await lade('packages/rest-api/dist/services/agent-runtime/cli-katalog-ausfuehrung.js');
const mitDb = /synapse_test/.test(process.env.DATABASE_URL ?? '');
const sqlDatei = (name) => readFile(join(wurzel, 'packages/core/src/db/schema-sql', name), 'utf8');

test('normalisiereInstanz: Server-Alias, Knoten, Fehler (kein stiller Rueckfall)', () => {
  assert.deepEqual(core.normalisiereInstanz('synapse-runtime-cli'), { ort: 'server', knoten_id: '', container: 'synapse-runtime-cli' });
  assert.deepEqual(core.normalisiereInstanz('synapse-runtime-cli', { ort: 'server' }), { ort: 'server', knoten_id: '', container: 'synapse-runtime-cli' });
  assert.deepEqual(core.normalisiereInstanz('synapse-runtime-cli', { ort: 'knoten', knoten_id: 'k1' }), { ort: 'knoten', knoten_id: 'k1', container: 'synapse-runtime-cli' });
  assert.deepEqual(core.normalisiereInstanz({ container: 'synapse-runtime-cli', ort: 'knoten', knoten_id: 'k_2:a@b' }).knoten_id, 'k_2:a@b');
  const schlecht = [
    ['synapse-runtime-cli', { ort: 'knoten' }],
    ['synapse-runtime-cli', { ort: 'knoten', knoten_id: '' }],
    ['synapse-runtime-cli', { ort: 'server', knoten_id: 'k1' }],
    ['synapse-runtime-cli', { knoten_id: 'k1' }],
    ['synapse-runtime-cli', { ort: 'mond' }],
    ['synapse-runtime-cli', { ort: 'knoten', knoten_id: 5 }],
    ['synapse-runtime-cli', { ort: 'knoten', knoten_id: 'a b' }],
    ['synapse-runtime-cli', { ort: 'knoten', knoten_id: 'x'.repeat(121) }],
  ];
  for (const [c, opt] of schlecht) assert.throws(() => core.normalisiereInstanz(c, opt), (e) => e.code === 'instanz_ungueltig', JSON.stringify(opt));
  assert.throws(() => core.normalisiereInstanz('postgres'), (e) => e.code === 'container_ungueltig');
});

test('waehleInstanz (A3): ohne Angabe Server-Standard, unbekannte Instanz = instanz_unbekannt', () => {
  const liste = [
    { ort: 'server', knoten_id: '', container: 'synapse-runtime-cli' },
    { ort: 'server', knoten_id: '', container: 'synapse-runtime-claude' },
    { ort: 'knoten', knoten_id: 'k1', container: 'synapse-runtime-cli' },
  ];
  assert.deepEqual(core.waehleInstanz(liste, null), liste[0]);
  assert.deepEqual(core.waehleInstanz(liste, core.normalisiereInstanz('synapse-runtime-cli', { ort: 'knoten', knoten_id: 'k1' })), liste[2]);
  assert.throws(() => core.waehleInstanz(liste, core.normalisiereInstanz('synapse-runtime-cli', { ort: 'knoten', knoten_id: 'k2' })), (e) => e.code === 'instanz_unbekannt');
  assert.throws(() => core.waehleInstanz(liste, core.normalisiereInstanz('synapse-runtime-weg')), (e) => e.code === 'instanz_unbekannt');
  assert.throws(() => core.waehleInstanz([], null), (e) => e.code === 'instanz_unbekannt');
});

test('A1: Katalog-Aktion fuer eine Knoten-Instanz wird abgelehnt, bevor irgendein Container angefasst wird', async () => {
  for (const aktion of ['install', 'update', 'rollback', 'list']) {
    await assert.rejects(
      A.fuehreKatalogAktionAus({ container: 'synapse-runtime-cli', ort: 'knoten', knoten_id: 'k1', cli_id: 'gemini', aktion, akteur: 'test' }),
      (e) => e.code === 'knoten_aktion_fehlt', aktion);
  }
});

test('Spiegel: 192_cli_auswahl_instanz.sql steht unveraendert in CLI_KATALOG_SCHEMA_SQL', async () => {
  const datei = (await sqlDatei('192_cli_auswahl_instanz.sql')).trim();
  assert.ok(CLI_AUSWAHL_INSTANZ_SCHEMA_SQL.includes(datei), 'Spiegel des Instanz-Teils weicht von der SQL-Datei ab');
  assert.ok(CLI_KATALOG_SCHEMA_SQL.includes(datei));
  assert.ok(CLI_KATALOG_SCHEMA_SQL.indexOf('CREATE TABLE IF NOT EXISTS cli_container_auswahl') < CLI_KATALOG_SCHEMA_SQL.indexOf(datei), 'Migration steht nach der Basistabelle');
});

test('A4 Migration im privaten Schema: Altzeile bleibt (ort server), PK-Tausch einmalig, zweiter Lauf idempotent, CHECKs, drei Instanzen mit gleichem Namen', { skip: !mitDb && 'keine Testdatenbank' }, async () => {
  const pool = core.getPool();
  const client = await pool.connect();
  const schema = 'p29t3_y1_' + process.pid + '_' + Math.random().toString(36).slice(2, 8);
  const pk = async () => (await client.query("SELECT array_agg(a.attname::text ORDER BY k.ord) AS s FROM pg_constraint c CROSS JOIN LATERAL unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord) JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum WHERE c.conrelid = 'cli_container_auswahl'::regclass AND c.contype = 'p'")).rows[0].s;
  const neuerPk = ['ort', 'knoten_id', 'container_name', 'cli_id'];
  try {
    await client.query('CREATE SCHEMA ' + schema);
    await client.query('SET search_path TO ' + schema);
    await client.query(await sqlDatei('191_cli_katalog.sql'));
    await client.query("INSERT INTO cli_katalog (id, anzeige, bin_name) VALUES ('gemini', 'Gemini', 'gemini')");
    await client.query("INSERT INTO cli_container_auswahl (container_name, cli_id) VALUES ('synapse-runtime-cli', 'gemini')");
    assert.deepEqual(await pk(), ['container_name', 'cli_id']);

    await client.query(CLI_KATALOG_SCHEMA_SQL);
    assert.deepEqual(await pk(), neuerPk);
    const alt = (await client.query('SELECT ort, knoten_id, besitzer, container_name, cli_id FROM cli_container_auswahl')).rows;
    assert.deepEqual(alt, [{ ort: 'server', knoten_id: '', besitzer: null, container_name: 'synapse-runtime-cli', cli_id: 'gemini' }]);

    await client.query(CLI_KATALOG_SCHEMA_SQL);
    await client.query(await sqlDatei('192_cli_auswahl_instanz.sql'));
    assert.deepEqual(await pk(), neuerPk, 'zweiter Lauf aendert nichts');
    const checks = (await client.query("SELECT conname FROM pg_constraint WHERE conrelid = 'cli_container_auswahl'::regclass AND contype = 'c' AND conname LIKE 'cli_container_auswahl_%' ORDER BY conname")).rows.map((r) => r.conname);
    assert.ok(checks.includes('cli_container_auswahl_ort_check') && checks.includes('cli_container_auswahl_instanz_check'));

    await client.query("INSERT INTO cli_container_auswahl (ort, knoten_id, container_name, cli_id) VALUES ('knoten', 'k1', 'synapse-runtime-cli', 'gemini'), ('knoten', 'k2', 'synapse-runtime-cli', 'gemini')");
    assert.equal((await client.query('SELECT 1 FROM cli_container_auswahl')).rowCount, 3, 'gleicher Name, drei Instanzen');
    await assert.rejects(client.query("INSERT INTO cli_container_auswahl (ort, knoten_id, container_name, cli_id) VALUES ('knoten', 'k1', 'synapse-runtime-cli', 'gemini')"), (e) => e.code === '23505');
    await assert.rejects(client.query("INSERT INTO cli_container_auswahl (ort, knoten_id, container_name, cli_id) VALUES ('server', 'x', 'synapse-runtime-claude', 'gemini')"), (e) => e.code === '23514');
    await assert.rejects(client.query("INSERT INTO cli_container_auswahl (ort, knoten_id, container_name, cli_id) VALUES ('knoten', '', 'synapse-runtime-claude', 'gemini')"), (e) => e.code === '23514');
    await assert.rejects(client.query("INSERT INTO cli_container_auswahl (ort, knoten_id, container_name, cli_id) VALUES ('mond', '', 'synapse-runtime-claude', 'gemini')"), (e) => e.code === '23514');
  } finally {
    await client.query('RESET search_path').catch(() => {});
    await client.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE').catch(() => {});
    client.release();
    await pool.end().catch(() => {});
  }
});
