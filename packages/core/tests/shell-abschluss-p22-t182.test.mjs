/**
 * P22-T182: Abschluss abgelöster Queue-Jobs für die eigene Identität.
 * Die Schema-Migration muss auf synapse_test angewendet sein.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pruefeTestDbUrl } from '../../../scripts/lib/test-db-schutz.mjs';

pruefeTestDbUrl('P22-T182');
process.env.SYNAPSE_DATABASE_URL = process.env.DATABASE_URL;
const { getPool, closePool } = await import('../dist/db/client.js');
const { mitAgentAufrufKontext } = await import('../dist/services/agent-bezug.js');
const { waitForShellJob } = await import('../dist/services/shell-queue.js');
const { claimShellJobHints, markShellJobSeenForToolCall } = await import('../dist/services/shell-hints.js');
const { sammleZustellungen } = await import('../dist/services/hauptagent-zustellung.js');

const pool = getPool();
const project = 'test-p22-t182-' + randomUUID();
const starter = randomUUID();
const dritter = randomUUID();
const bezug = { modus: 'neu', standard: 'neu', quelle: 'standard', bis: null, letzter_fehler: null };

function als(identity_id, agent_id, arbeit) {
  const principal = { art: 'identity', project, agent_id, identity_id, rolle: 'subagent',
    modell: null, context_epoch: 0, lauf_id: null };
  return mitAgentAufrufKontext({ principal, bezug }, arbeit);
}

function warteAls(identityId, agentId, job) {
  return als(identityId, agentId, () => waitForShellJob(job, 5));
}

async function jobAnlegen(status = 'running') {
  const { rows } = await pool.query(
    `INSERT INTO shell_jobs(project, command, status, agent_id, owner_identity_id, claimed_at)
     VALUES($1, 'NICHT-ZUSTELLEN', $2, 'starter', $3, NOW()) RETURNING id`,
    [project, status, starter],
  );
  return rows[0].id;
}

async function beenden(id, status = 'done', exitCode = 0) {
  await pool.query(
    'UPDATE shell_jobs SET status=$2, exit_code=$3, completed_at=NOW() WHERE id=$1',
    [id, status, exitCode],
  );
}

async function meldungen() {
  const { rows } = await pool.query(
    "SELECT id, target_identity_id, payload FROM agent_events WHERE project=$1 AND event_type='SHELL_JOB_DONE' ORDER BY id",
    [project],
  );
  return rows;
}

try {
  assert.equal((await pool.query('SELECT current_database() AS db')).rows[0].db, 'synapse_test');
  await pool.query(
    `INSERT INTO agent_identitaeten(id, project, name, agent_id, erstellt_von)
     VALUES ($1, $2, 'Starter', 'starter', 'test'), ($3, $2, 'Dritter', 'dritter', 'test')`,
    [starter, project, dritter],
  );
  await pool.query(
    `INSERT INTO agent_profil_schalter(ebene, project, funktion, aktiv, gesetzt_von)
     VALUES ('projekt', $1, 'shell_abschlussmeldung', FALSE, 'test')`,
    [project],
  );

  const ohneFreigabe = await jobAnlegen();
  assert.equal((await warteAls(starter, 'starter', ohneFreigabe)).status, 'running_background');
  await beenden(ohneFreigabe);
  assert.deepEqual(await meldungen(), [], 'P22-T182 AUS: kein Ereignis');

  await pool.query('UPDATE agent_profil_schalter SET aktiv=true WHERE project=$1', [project]);
  const synchron = await jobAnlegen('done');
  assert.equal((await warteAls(starter, 'starter', synchron)).status, 'done');
  const fremd = await jobAnlegen();
  assert.equal((await warteAls(dritter, 'dritter', fremd)).status, 'running_background');
  await beenden(fremd);
  assert.deepEqual(await meldungen(), [], 'P22-T182 kurzer oder fremder Job erzeugt kein Ereignis');

  const lang = await jobAnlegen();
  const antwort = await warteAls(starter, 'starter', lang);
  assert.equal(antwort.status, 'running_background');
  assert.doesNotMatch(antwort.message, /Fertigmeldung .* vorgemerkt/, 'M2: kein registrierter Mod-Empfang');
  assert.deepEqual(await meldungen(), [], 'P22-T182 vor Prozessende kein Ereignis');
  await beenden(lang, 'failed', 7);
  await beenden(lang, 'failed', 7);
  const alle = await meldungen();
  assert.equal(alle.length, 1, 'P22-T182 genau ein terminales Ereignis');
  assert.equal(alle[0].target_identity_id, starter);
  const inhalt = JSON.parse(alle[0].payload);
  assert.equal(inhalt.job_id, lang);
  assert.equal(inhalt.status, 'failed');
  assert.equal(inhalt.exit_code, 7);
  assert.equal(typeof inhalt.dauer_ms, 'number');
  assert.doesNotMatch(alle[0].payload, /NICHT-ZUSTELLEN/);

  assert.equal(await sammleZustellungen(starter, undefined, 'starter', true), 1, 'P22-T182 bestehender Zustellweg');
  assert.equal(await sammleZustellungen(dritter, undefined, 'dritter', true), 0);
  assert.equal(await sammleZustellungen(starter, undefined, 'starter', true), 0, 'P22-T182 keine zweite Zustellung');
  // M1: Nur der Eigentümer quittiert seine Fertigmeldung. Auch bereits gesammelte Meldungen werden erledigt.
  const liesErgebnis = (identityId, agentId) => als(identityId, agentId, () =>
    markShellJobSeenForToolCall('get', { id: lang }, { success: true, job: { status: 'failed' } }, agentId));
  const ledger = async () => (await pool.query(
    "SELECT status, quittiert_am FROM agent_zustellungen WHERE identity_id=$1 AND weg='event' AND message_id=$2",
    [starter, alle[0].id],
  )).rows[0];
  await liesErgebnis(dritter, 'dritter');
  assert.equal((await ledger()).status, 'pending');
  await liesErgebnis(starter, 'starter');
  assert.equal((await ledger()).status, 'zugestellt');
  assert.ok((await ledger()).quittiert_am);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM agent_identitaet_event_acks WHERE event_id=$1 AND identity_id=$2',
    [alle[0].id, starter])).rows[0].n, 1);

  const gelesenAlsHinweis = await jobAnlegen();
  await warteAls(starter, 'starter', gelesenAlsHinweis);
  await beenden(gelesenAlsHinweis);
  const hints = await als(starter, 'starter', () => claimShellJobHints(project, 'starter', 3));
  assert.ok(hints.some(h => h.kind === 'done' && h.job_id === gelesenAlsHinweis));
  assert.equal(await sammleZustellungen(starter, undefined, 'starter', true), 0, 'M1: Gesehener Fertig-Hinweis weckt nicht erneut');

  // M3: Genaue @Erwähnung, Direktnachricht und erlaubte, adressierte Ereignisse werden gesammelt.
  const { rows: [channel] } = await pool.query(
    "INSERT INTO specialist_channels(name,project,created_by) VALUES ('probe',$1,'test') RETURNING id", [project]);
  await pool.query(
    "INSERT INTO agent_identitaet_channel_mitglieder(channel_id,identity_id,agent_name) VALUES($1,$2,'starter')",
    [channel.id, starter]);
  await pool.query(
    `INSERT INTO specialist_channel_messages(channel_id,sender,sender_identity_id,content)
     SELECT $1,'dritter',$2,inhalt FROM unnest($3::text[]) AS nachrichten(inhalt)`,
    [channel.id, dritter, ['allgemeiner Post', '@starter-lang bitte lesen', '@starter. Bitte lesen']]);
  await pool.query(
    "INSERT INTO specialist_inbox(project,from_agent,to_agent,from_identity_id,to_identity_id,content) VALUES($1,'dritter','starter',$2,$3,'Direktnachricht')",
    [project,dritter,starter]);
  const wichtigeEvents = ['WORK_STOP', 'CRITICAL_REVIEW', 'PLAN_READY', 'PLAN_WAITING'];
  await pool.query(
    `INSERT INTO agent_events(project,event_type,scope,source_id,target_identity_id,payload)
     SELECT $1,typ,'identity:' || $2,'test',$2,typ FROM unnest($3::text[]) AS events(typ)
     UNION ALL SELECT $1,'WORK_STOP','identity:' || $4,'test',$4,'fremder Stopp'`,
    [project,starter,[...wichtigeEvents, 'PLAN_CHANGED', 'ANNOUNCEMENT'],dritter]);
  assert.equal(await sammleZustellungen(starter, { aktiv: true, channel_modus: 'alle', turn_warte_ms: 5000, nur_adressiert: true }, 'starter', true), 6);
  const { rows: neueZustellungen } = await pool.query(
    "SELECT zustellung->>'inhalt' AS inhalt FROM agent_zustellungen WHERE identity_id=$1 AND status='pending'",
    [starter]);
  assert.deepEqual(neueZustellungen.map(z => z.inhalt).sort(),
    ['@starter. Bitte lesen', 'Direktnachricht', ...wichtigeEvents].sort());

  console.log('PASS P22-T182 Abschlussmeldung, Quittierung und adressierte Mod-Inbox');
} finally {
  for (const table of ['agent_zustellungen', 'agent_zustell_wasserstaende']) {
    await pool.query(`DELETE FROM ${table} WHERE identity_id IN ($1, $2)`, [starter, dritter]);
  }
  for (const table of ['agent_events', 'shell_jobs', 'agent_profil_schalter', 'specialist_inbox', 'specialist_channels', 'agent_identitaeten']) {
    await pool.query(`DELETE FROM ${table} WHERE project=$1`, [project]);
  }
  await closePool();
}
