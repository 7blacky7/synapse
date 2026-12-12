/** P9-T35: Beide Daemons benutzen die produktive Queue-Funktion. Nur synapse_test, eigenes Schema. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pruefeTestDbUrl } from '../../../scripts/lib/test-db-schutz.mjs';

pruefeTestDbUrl('P9-T35');
const url = new URL(process.env.DATABASE_URL);
const schema = 'p9t35_' + randomUUID().replaceAll('-', '');
url.searchParams.set('options', '-c search_path=' + schema + ',public');
process.env.DATABASE_URL = url.toString();
process.env.SYNAPSE_DATABASE_URL = url.toString();

const { getPool, closePool } = await import('../dist/db/client.js');
const { claimPendingProjectInitJob, enqueueProjectInitJob, getProjectInitJob } = await import('../dist/services/project-init-queue.js');
const pool = getPool();
const linux = 'linux-fixture';
const mac = 'mac-fixture';

try {
  assert.equal((await pool.query('SELECT current_database() AS db')).rows[0].db, 'synapse_test');
  await pool.query(`
    CREATE SCHEMA "${schema}";
    CREATE TABLE "${schema}".project_init_jobs (LIKE public.project_init_jobs INCLUDING ALL);
    CREATE TABLE "${schema}".agent_profil_schalter (LIKE public.agent_profil_schalter INCLUDING ALL);
    CREATE TABLE "${schema}".runtime_ueberwachung_einstellungen (LIKE public.runtime_ueberwachung_einstellungen INCLUDING ALL);
  `);

  const aus = await enqueueProjectInitJob({ name: 'probe-altverhalten' });
  assert.equal((await getProjectInitJob(aus.id)).hostname, null);
  assert.equal((await claimPendingProjectInitJob('mac-worker', mac)).id, aus.id, 'AUS: bisherige Queue');

  const alt = await enqueueProjectInitJob({ name: 'probe-altauftrag' });
  await pool.query(`
    INSERT INTO agent_profil_schalter (ebene, funktion, aktiv, gesetzt_von)
    VALUES ('global','projekt_init_hostbindung',true,'test')
  `);
  assert.equal(await claimPendingProjectInitJob('mac-worker', mac), null, 'EIN ohne Standard: kein namenloser Claim');
  await assert.rejects(enqueueProjectInitJob({ name: 'probe-ohne-ziel' }), /projekt_init_standard_host/);
  const macOhneStandard = await enqueueProjectInitJob({ name: 'probe-mac-ziel', hostname: mac });
  assert.equal((await claimPendingProjectInitJob('mac-worker', mac)).id, macOhneStandard.id, 'explizites Ziel ohne Standard');

  await pool.query(`
    INSERT INTO runtime_ueberwachung_einstellungen (name, wert, grund, gesetzt_von)
    VALUES ('projekt_init_standard_host',$1::jsonb,'Test-Standard','test')
  `, [JSON.stringify(linux)]);
  const standard = await enqueueProjectInitJob({ name: 'probe-standard' });
  const lokal = await enqueueProjectInitJob({ name: 'probe-lokal', kontext_hostname: mac });
  const explizit = await enqueueProjectInitJob({ name: 'probe-explizit', kontext_hostname: mac, hostname: linux });
  assert.equal((await getProjectInitJob(standard.id)).hostname, linux);
  assert.equal((await getProjectInitJob(lokal.id)).hostname, mac);
  assert.equal((await getProjectInitJob(explizit.id)).hostname, linux);

  const [alterJob, lokalerJob] = await Promise.all([
    claimPendingProjectInitJob('linux-worker', linux), claimPendingProjectInitJob('mac-worker', mac),
  ]);
  assert.equal(alterJob.id, alt.id, 'Nur Standard-Host darf einen alten ungebundenen Job claimen');
  assert.equal(alterJob.hostname, linux, 'Beim Claim wird der Altauftrag dauerhaft gebunden');
  assert.equal(lokalerJob.id, lokal.id, 'Lokaler Mac-Aufruf bleibt auf dem Mac');
  assert.equal(await claimPendingProjectInitJob('mac-worker', mac), null, 'Mac übernimmt keine Linux-Aufträge');
  assert.equal((await claimPendingProjectInitJob('linux-worker', linux)).id, standard.id);
  assert.equal((await claimPendingProjectInitJob('linux-worker', linux)).id, explizit.id);
  console.log('PASS P9-T35 Standard-Host, lokaler Aufruf, explizites Ziel und alter ungebundener Auftrag');
} finally {
  await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await closePool();
}
