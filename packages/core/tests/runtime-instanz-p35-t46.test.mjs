import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { bewerteTestDbUrl } from '../../../scripts/lib/test-db-schutz.mjs';
import { CLI_KATALOG_SCHEMA_SQL } from '../dist/db/cli-katalog-schema.js';
import { RUNTIME_INSTANZ_SCHEMA_SQL } from '../dist/db/runtime-instanz-schema.js';
import { getPool } from '../dist/db/client.js';
import { PROFIL_PRODUKT_FUNKTIONEN, NUR_AUSDRUECKLICH, STANDARD_EIN } from '../dist/services/agent-profil-schalter.js';
import { normalisiereInstanz, waehleInstanz } from '../dist/services/cli-katalog-dienst.js';
import {
  RUNTIME_INSTANZEN_FUNKTION, listeRuntimeInstanzen, listeRuntimeInstanzFreigaben,
  registriereRuntimeInstanz, meldeRuntimeInstanzStand, pruefeRuntimeInstanz,
  setzeRuntimeInstanzFreigabe, widerrufeRuntimeInstanzFreigabe,
} from '../dist/services/runtime-instanz.js';

const standard = normalisiereInstanz('synapse-runtime-cli');
const stand = { zustand: 'bereit', clis: { codex: 'bereit', claude: 'nicht_angemeldet' } };
const ids = xs => xs.map(x => x.id);

test('Instanzschalter ist standardmäßig aus und AUS fasst das Register nicht an', async () => {
  assert.ok(PROFIL_PRODUKT_FUNKTIONEN.includes(RUNTIME_INSTANZEN_FUNKTION));
  assert.ok(NUR_AUSDRUECKLICH.includes(RUNTIME_INSTANZEN_FUNKTION));
  assert.ok(!STANDARD_EIN.includes(RUNTIME_INSTANZEN_FUNKTION));
  await assert.rejects(() => listeRuntimeInstanzen(randomUUID(), 'nutzen', {
    schalter: async () => false,
    db: { query() { assert.fail('Registerquery bei AUS'); } },
  }), {code: 'funktion_aus'});
});

test('additives Schema, bestehender Standard, Generation und Konto- plus Knoten-Freigabe', async () => {
  const sicher = bewerteTestDbUrl(process.env.DATABASE_URL);
  assert.ok(sicher.ok, sicher.grund);
  const schema = 'p35t46_' + randomUUID().replaceAll('-', '');
  const pool = getPool();
  const db = await pool.connect();
  const d = { db, schalter: async () => true };
  const [a, b, c] = Array.from({length: 3}, () => randomUUID());
  try {
    await db.query('BEGIN');
    await db.query('CREATE SCHEMA ' + schema + '; SET LOCAL search_path TO ' + schema);
    await db.query(`CREATE TABLE auth_accounts (id uuid PRIMARY KEY, gesperrt boolean NOT NULL DEFAULT false);
      CREATE TABLE auth_tokens (token_hash text PRIMARY KEY, account_id uuid, kind text, scope text, expires_at timestamptz);
      CREATE TABLE embedding_knoten (node_id text PRIMARY KEY, service_token_hash text, gesperrt_vom_user boolean DEFAULT false, capabilities jsonb);
      CREATE TABLE compute_node_policy (node_id text PRIMARY KEY, ausfuehrungsfreigabe boolean, modus text,
        usersperre jsonb DEFAULT '{}', faehigkeit_schalter jsonb DEFAULT '{}');
      CREATE TABLE agent_runtime_instances (LIKE public.agent_runtime_instances INCLUDING ALL);
      INSERT INTO agent_runtime_instances (runtime, driver, role, root_path, image, container_name, assigned_to_main)
        VALUES ('codex', 'codex', 'main', '/runtime', 'fixture-image', 'synapse-runtime-cli', true);`);
    await db.query(CLI_KATALOG_SCHEMA_SQL);
    await db.query(`INSERT INTO cli_katalog (id, anzeige, bin_name) VALUES ('codex', 'Codex', 'codex');
      INSERT INTO cli_container_auswahl (container_name, cli_id) VALUES ('synapse-runtime-cli', 'codex');`);
    const altantwort = async () => {
      const r = await db.query(`SELECT runtime, driver, role, root_path, image, container_name,
        COALESCE(ort,'server') AS ort, COALESCE(knoten_id,'') AS knoten_id
        FROM agent_runtime_instances WHERE assigned_to_main`);
      const z = r.rows[0];
      const instanz = waehleInstanz([normalisiereInstanz({container: z.container_name, ort: z.ort, knoten_id: z.knoten_id})], null);
      const auswahl = (await db.query('SELECT * FROM cli_container_auswahl ORDER BY cli_id')).rows;
      return Buffer.from(JSON.stringify({ runtime: z, instanz, auswahl }));
    };
    const alt = await altantwort();
    const spiegel = await readFile(new URL('../src/db/schema-sql/213_runtime_instanz.sql', import.meta.url), 'utf8');
    assert.equal(RUNTIME_INSTANZ_SCHEMA_SQL.trim(), spiegel.trim());
    await db.query(RUNTIME_INSTANZ_SCHEMA_SQL);
    await db.query(RUNTIME_INSTANZ_SCHEMA_SQL);
    await db.query('INSERT INTO auth_accounts (id) VALUES ($1), ($2), ($3)', [a, b, c]);
    await db.query("INSERT INTO auth_tokens VALUES ('fixture-a', $1, 'service', 'compute-node:k1', NULL), ('fixture-b', $2, 'service', 'compute-node:k2', NULL)", [a, b]);
    await db.query(`INSERT INTO embedding_knoten (node_id,service_token_hash,capabilities)
      VALUES ('k1','fixture-a','[{"id":"agent_runtime"}]'), ('k2','fixture-b','[{"id":"agent_runtime"}]')`);
    const mehrfach = normalisiereInstanz('synapse-runtime-cli', {ort:'knoten', knoten_id:'k1'});
    const andere = {...mehrfach, knoten_id:'k2'};
    await assert.rejects(() => registriereRuntimeInstanz(andere, a, stand, d), {code:'registrierung_abgelehnt'});
    const server = await registriereRuntimeInstanz(standard, a, stand, d);
    const knoten = await registriereRuntimeInstanz(mehrfach, a, stand, d);
    const zweiterKnoten = await registriereRuntimeInstanz(andere, b, stand, d);
    await assert.rejects(() => registriereRuntimeInstanz(mehrfach, a, stand, d), {code:'registrierung_abgelehnt'});
    assert.deepEqual(ids(await listeRuntimeInstanzen(a, 'einsehen', d)), [server.id, knoten.id]);
    assert.deepEqual(ids(await listeRuntimeInstanzen(b, 'einsehen', d)), [zweiterKnoten.id]);
    assert.deepEqual(ids(await listeRuntimeInstanzen(a, 'nutzen', d)), [server.id]);
    assert.deepEqual(await listeRuntimeInstanzFreigaben(knoten.id, a, d), []);
    await assert.rejects(() => listeRuntimeInstanzFreigaben(knoten.id, b, d), {code:'instanz_unbekannt'});
    await assert.rejects(() => setzeRuntimeInstanzFreigabe(knoten.id, b, c, ['nutzen'], null, d), {code:'freigabe_abgelehnt'});
    await assert.rejects(() => setzeRuntimeInstanzFreigabe(knoten.id, a, a, ['nutzen'], null, d), {code:'freigabe_abgelehnt'});
    const waehle = (konto, cli = 'codex', generation = 1) =>
      pruefeRuntimeInstanz(konto, 'nutzen', { id: knoten.id, generation, cli }, d);
    await setzeRuntimeInstanzFreigabe(knoten.id, a, b, ['einsehen', 'nutzen'], null, d);
    assert.deepEqual(ids(await listeRuntimeInstanzen(b, 'einsehen', d)), [knoten.id, zweiterKnoten.id]);
    assert.equal(await waehle(b), null);
    await db.query("INSERT INTO compute_node_policy VALUES ('k1', true, 'manuell', '{}', '{}')");
    assert.equal(await waehle(b), null);
    await db.query(`UPDATE compute_node_policy SET faehigkeit_schalter = '{"agent_runtime":true}'`);
    assert.equal((await waehle(b)).id, knoten.id);
    assert.deepEqual(await listeRuntimeInstanzen(b, 'nutzen', {...d, schalter: async name => name !== 'runtime_knoten'}), []);
    assert.deepEqual(await listeRuntimeInstanzen(b, 'steuern', d), []);
    assert.equal(await waehle(c), null);
    assert.equal(await waehle(b, 'claude'), null);
    await db.query('UPDATE auth_accounts SET gesperrt = true WHERE id = $1', [b]);
    assert.equal(await waehle(b), null);
    await db.query('UPDATE auth_accounts SET gesperrt = false WHERE id = $1', [b]);
    await db.query(`UPDATE compute_node_policy SET usersperre = '{"agent_runtime":true}'`);
    assert.equal(await waehle(b), null);
    await db.query("UPDATE compute_node_policy SET usersperre = '{}'");
    await db.query("UPDATE auth_tokens SET expires_at = statement_timestamp() - interval '1 second' WHERE token_hash = 'fixture-a'");
    assert.equal(await waehle(b), null);
    await db.query("UPDATE auth_tokens SET expires_at = NULL WHERE token_hash = 'fixture-a'");
    assert.equal(await widerrufeRuntimeInstanzFreigabe(knoten.id, c, b, d), false);
    assert.equal(await widerrufeRuntimeInstanzFreigabe(knoten.id, a, b, d), true);
    assert.equal(await waehle(b), null);
    await setzeRuntimeInstanzFreigabe(knoten.id, a, b, ['nutzen'], new Date(Date.now() + 60000).toISOString(), d);
    await db.query("UPDATE konto_ressource_freigaben SET gueltig_bis = statement_timestamp() - interval '1 second'");
    assert.equal(await waehle(b), null);
    await setzeRuntimeInstanzFreigabe(knoten.id, a, b, ['nutzen'], null, d);
    assert.equal((await meldeRuntimeInstanzStand(knoten.id, a, 1, stand, true, d)).generation, 2);
    assert.equal(await meldeRuntimeInstanzStand(knoten.id, a, 1, stand, false, d), null);
    assert.equal(await waehle(b), null);
    assert.equal((await waehle(b, 'codex', 2)).generation, 2);
    assert.deepEqual(await altantwort(), alt);
  } finally {
    await db.query('ROLLBACK');
    db.release();
    await pool.end();
  }
});
