import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const { Pool } = createRequire(import.meta.url)('pg');

test('P35-T47 (#48325): Teamübersicht liest Herkunft mit einer Abfrage der Jobhistorie', async () => {
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(url.pathname, '/synapse_test');
  assert.equal(url.port, '5433');
  const schema = 'p35_t47_herkunft_' + randomUUID().replaceAll('-', '');
  url.searchParams.delete('options');
  delete process.env.SYNAPSE_DATABASE_URL;
  process.env.SYNAPSE_INTERN_TOOL = '0';
  const admin = new Pool({ connectionString: url.href });
  let C;
  try {
    await admin.query('CREATE SCHEMA ' + schema);
    await admin.query(`
      CREATE TABLE ${schema}.specialist_jobs(project text, target_identity_id text, args jsonb, claimed_by text, claimed_at timestamptz);
      CREATE TABLE ${schema}.wrapper_status(project text, agent_name text);
      CREATE TABLE ${schema}.agent_identitaet_laeufe(identity_id text, herkunftsort text, erstellt_am timestamptz);
      CREATE TABLE ${schema}.agent_identitaeten(id text, start_ort text, start_ziel text);
      CREATE TABLE ${schema}.agent_identitaet_wrapper_status(identity_id text, project text, socket_path text, provider text, last_activity timestamptz);
      CREATE TABLE ${schema}.agent_profil_schalter(ebene text, project text, funktion text, aktiv boolean, grund text, gesetzt_von text, gesetzt_am timestamptz);
    `);
    url.searchParams.set('options', '-c search_path=' + schema);
    process.env.DATABASE_URL = url.href;
    C = await import('../dist/index.js');
    const pool = C.getPool();
    await pool.query(`
      INSERT INTO specialist_jobs VALUES
        ('fixture', 'id-alt', '{"name":"nom"}', 'daemon-pc-alt-321', NOW()-interval '2 hours'),
        ('fixture', 'id-neu', '{"agent":"nom"}', 'daemon-synapse-runtime-codex-34', NOW()-interval '1 hour'),
        ('fixture', 'id-alt', '{}', 'daemon-pc-ident-64', NOW()),
        ('fixture', null, '{"agent_name":"dritter"}', 'daemon-host3-1', NOW()),
        ('fixture', null, '{"specName":"vierter"}', 'daemon-host4-2', NOW()),
        ('fixture', null, '{"name":"leer"}', '', NOW()),
        ('fixture', null, '{"name":"vierter"}', 'daemon-ohne-zeit', null),
        ('fixture', null, '{"name":"fremd"}', null, NOW()),
        ('anders', null, '{"name":"fremd"}', 'daemon-fremd-3', NOW());
      INSERT INTO wrapper_status VALUES ('fixture','wrapper'),('anders','fremd');
      INSERT INTO agent_identitaet_laeufe VALUES ('id-lauf','chatgpt.com',NOW()),('id-lauf','alt',NOW()-interval '1 hour');
      INSERT INTO agent_identitaeten VALUES ('id-alt','container','claude'),('id-lauf','extern','direkt');
      INSERT INTO agent_identitaet_wrapper_status VALUES ('id-lauf','fixture','/root/.synapse/agent-runs/x','openai',NOW());
      INSERT INTO agent_profil_schalter VALUES ('projekt','fixture','runtime_agenten_uebersicht',false,'Fixture','user',NOW());
    `);
    const agenten = [
      { agent:'nom', identity_id:'id-alt' }, { agent:'nom' }, { agent:'dritter' }, { agent:'vierter' },
      { agent:'wrapper' }, { agent:'lauf', identity_id:'id-lauf' }, { agent:'fremd' }, { agent:'leer' },
    ];
    const einzeln = () => Promise.all(agenten.map(a => C.ermittleAgentHerkunft('fixture', a)));
    const vorher = await einzeln();
    assert.deepEqual(vorher.map(x => x.ort), ['pc-ident','codex','host3','host4',null,'chatgpt.com',null,'']);

    const query = pool.query;
    let jobAbfragen = 0;
    pool.query = function (sql, ...args) {
      if (String(sql).includes('FROM specialist_jobs')) jobAbfragen++;
      return query.call(this, sql, ...args);
    };
    try {
      assert.deepEqual(await C.ermittleAgentenHerkunft('fixture', agenten), vorher);
      assert.equal(jobAbfragen, 1, 'die Übersicht scannt die Jobhistorie einmal');
      await pool.query("UPDATE agent_profil_schalter SET aktiv=true WHERE funktion='runtime_agenten_uebersicht'");
      const neu = await C.ermittleAgentenHerkunft('fixture', agenten);
      assert.equal(neu[0].quelle, 'agent_identitaeten.start_ort');
      assert.equal(neu[5].quelle, 'agent_identitaet_wrapper_status.socket_path');
      assert.deepEqual(neu, await einzeln());
    } finally { pool.query = query; }
  } finally {
    await C?.closePool();
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await admin.end();
  }
});
