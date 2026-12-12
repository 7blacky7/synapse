import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createTestFixtureCleanup } from './_helfer/test-fixture-cleanup.mjs';
import { fixtureCleanupCheckpoint } from './_helfer/fixture-cleanup-checkpoint.mjs';

const datenbank = new URL(process.env.DATABASE_URL || 'http://invalid');
assert.equal(datenbank.pathname, '/synapse_test');
assert.equal(datenbank.port, '5433');
delete process.env.SYNAPSE_DATABASE_URL;

test('Shell und Spezialisten eines doppelt gebundenen Projekts bleiben beim Zielhost', async () => {
  const { getPool, closePool } = await import('../dist/db/client.js');
  const { enqueueShellJob, claimPendingShellJob } = await import('../dist/services/shell-queue.js');
  const { enqueueSpecialistJob, claimPendingSpecialistJob } = await import('../dist/services/specialist-queue.js');
  const { lokalerProjektpfadFuerHost } = await import('../dist/services/daemon-jobs-vertrag.js');
  const { getProjectRoot } = await import('../dist/services/project-registry.js');
  const { upsertDaemonHeartbeat, clearDaemonHeartbeat, isDaemonAliveForProject } = await import('../dist/services/daemon-heartbeat.js');
  const { execKeyFuer } = await import('../dist/services/shell-teilbar.js');
  const { mitAccountZugang } = await import('../dist/services/auth-account.js');
  const { mitAgentAufrufKontext } = await import('../dist/services/agent-bezug.js');
  const cleanup = createTestFixtureCleanup();
  const project = 'test-doppelbindung-' + randomUUID();
  const hostA = 'test-host-a';
  const hostB = 'test-host-b';
  const pool = getPool();
  const kontobetrieb = process.env.SYNAPSE_ACCOUNTS_ENABLED;
  const uuid = randomUUID();
  const identitaet = 'test-' + uuid;
  const command = 'printf doppelbindung';

  try {
    delete process.env.SYNAPSE_ACCOUNTS_ENABLED;
    cleanup.trackProject(project);
    const pfadA = await cleanup.createRoot('synapse-doppel-a-');
    const pfadB = await cleanup.createRoot('synapse-doppel-b-');
    await fixtureCleanupCheckpoint();
    await pool.query(
      `INSERT INTO projects (name,hostname,path,created_at)
       VALUES ($1,$2,$3,'2026-01-01'), ($1,$4,$5,'2026-01-02')`,
      [project, hostA, pfadA, hostB, pfadB],
    );
    assert.equal(await lokalerProjektpfadFuerHost(project, hostA), pfadA);
    assert.equal(await lokalerProjektpfadFuerHost(project, hostB), pfadB);
    assert.equal(await getProjectRoot(project, hostB), pfadB);
    assert.equal(await getProjectRoot(project, 'nicht-gebunden'), null);
    assert.notEqual(execKeyFuer({ project, command, hostname: hostA }), execKeyFuer({ project, command, hostname: hostB }));

    await upsertDaemonHeartbeat(project, hostA, 100);
    await upsertDaemonHeartbeat(project, hostB, 200);

    for (const [ziel, anderer, pfad] of [[hostA, hostB, pfadA], [hostB, hostA, pfadB]]) {
      const shell = await enqueueShellJob({ project, command, hostname: ziel, target: 'local', force: true });
      assert.equal(shell.hostname, ziel);
      assert.equal(await claimPendingShellJob(project, 'daemon-' + anderer, anderer), null);
      const shellClaim = await claimPendingShellJob(project, 'daemon-' + ziel, ziel);
      assert.equal(shellClaim?.id, shell.id);
      assert.equal(shellClaim?.target_hostname, ziel);

      const specialist = await enqueueSpecialistJob({ project, action: 'status', args: {}, hostname: ziel });
      assert.equal(specialist.hostname, ziel);
      assert.equal(await claimPendingSpecialistJob(project, 'daemon-' + anderer, anderer), null);
      const specialistClaim = await claimPendingSpecialistJob(project, 'daemon-' + ziel, ziel);
      assert.equal(specialistClaim?.id, specialist.id);
      assert.equal(specialistClaim?.args.project_path, pfad);
      assert.equal(specialistClaim?.args.target_hostname, ziel);
    }

    await assert.rejects(enqueueShellJob({ project, command, force: true }), {
      code: 'projekt_host_uneindeutig', message: /hostname.*test-host-a.*test-host-b/,
    });
    const altShell = await enqueueShellJob({ project, command, hostname: hostA, force: true });
    await pool.query('UPDATE shell_jobs SET target_hostname=NULL WHERE id=$1', [altShell.id]);
    assert.equal(await claimPendingShellJob(project, 'daemon-a', hostA), null);
    assert.equal(await claimPendingShellJob(project, 'daemon-b', hostB), null);
    const altSpecialist = await enqueueSpecialistJob({ project, action: 'status', args: {}, hostname: hostA });
    await pool.query("UPDATE specialist_jobs SET args=args-'target_hostname' WHERE id=$1", [altSpecialist.id]);
    assert.equal(await claimPendingSpecialistJob(project, 'daemon-a', hostA), null);
    assert.equal(await claimPendingSpecialistJob(project, 'daemon-b', hostB), null);

    await clearDaemonHeartbeat(project, hostB, 200);
    const vorOffline = await pool.query('SELECT count(*)::int AS anzahl FROM specialist_jobs WHERE project=$1', [project]);
    await assert.rejects(enqueueSpecialistJob({ project, action: 'status', args: {}, hostname: hostB }), {
      code: 'kein_pc_daemon', message: /test-host-b/,
    });
    const nachOffline = await pool.query('SELECT count(*)::int AS anzahl FROM specialist_jobs WHERE project=$1', [project]);
    assert.equal(nachOffline.rows[0].anzahl, vorOffline.rows[0].anzahl);
    await assert.rejects(enqueueShellJob({ project, command, hostname: hostB, heartbeatPruefen: true }), { code: 'kein_pc_daemon' });
    await upsertDaemonHeartbeat(project, hostB, 200);
    assert.equal(await isDaemonAliveForProject(project, hostA), true, 'Der Heartbeat von B überschreibt nicht den von A');
    assert.equal((await enqueueShellJob({ project, command, hostname: hostB, heartbeatPruefen: true, force: true })).hostname, hostB);
    await clearDaemonHeartbeat(project, hostB, 200);
    assert.equal(await isDaemonAliveForProject(project, hostA), true);
    assert.equal(await isDaemonAliveForProject(project, hostB), false);
    await upsertDaemonHeartbeat(project, hostB, 201);
    await pool.query(
      `INSERT INTO agent_identitaeten (id, project, agent_id, name, erstellt_von, rolle, status, start_ort, start_ziel, start_ort_quelle)
       VALUES ($1,$2,$3,$3,'test-fixture','subagent','aktiv','daemon',$4,'specialist_jobs:claim')`,
      [identitaet, project, 'test-agent', hostB],
    );
    const actor = { art: 'identity', identity_id: identitaet, project, agent_id: 'test-agent' };
    const bezug = { modus: 'beide', standard: 'beide', quelle: 'standard', bis: null, letzter_fehler: null };
    await mitAgentAufrufKontext({ principal: actor, bezug }, async () => {
      const eigenerHost = await enqueueShellJob({ project, command, agent_id: actor.agent_id, force: true });
      assert.equal(eigenerHost.hostname, hostB);
      assert.equal((await enqueueShellJob({ project, command, hostname: hostA, force: true })).hostname, hostA);
    });
    for (const action of ['stop', 'rotate', 'wake', 'zustellen', 'update_skill']) {
      const job = await enqueueSpecialistJob({ project, action, args: { name: actor.agent_id } });
      assert.equal(job.hostname, hostB);
      assert.equal(await claimPendingSpecialistJob(project, 'daemon-a', hostA), null);
      const geclaimt = await claimPendingSpecialistJob(project, 'daemon-b', hostB);
      assert.equal(geclaimt?.id, job.id);
      assert.equal(geclaimt?.args.project_path, pfadB);
    }
    await assert.rejects(enqueueSpecialistJob({
      project, action: 'stop', args: { name: actor.agent_id }, hostname: hostA,
    }), { code: 'zielhost_widerspruch' });
    await assert.rejects(enqueueSpecialistJob({ project, action: 'stop', args: { name: 'unbekannt' } }), { code: 'agent_zielhost_unbekannt' });
    const manuell = await enqueueSpecialistJob({ project, action: 'stop', args: { name: 'unbekannt' }, hostname: hostB });
    assert.equal(manuell.hostname, hostB);
    assert.equal(await claimPendingSpecialistJob(project, 'daemon-a', hostA), null);
    assert.equal((await claimPendingSpecialistJob(project, 'daemon-b', hostB))?.id, manuell.id);
    await assert.rejects(enqueueShellJob({ project, command, hostname: 'nicht-gebunden' }), { code: 'projekt_nicht_auf_diesem_host' });
    await assert.rejects(enqueueSpecialistJob({ project, action: 'status', args: { target_runtime: 'claude' }, hostname: hostA }), { code: 'zielhost_widerspruch' });

    process.env.SYNAPSE_ACCOUNTS_ENABLED = '1';
    await mitAccountZugang({ accountId: uuid, rolle: 'account_nutzer' }, async () => {
      await assert.rejects(enqueueShellJob({ project, command, hostname: hostA }), { code: 'fremd_shell_verboten' });
      await assert.rejects(enqueueSpecialistJob({ project, action: 'status', args: {}, hostname: hostA }), { code: 'fremd_shell_verboten' });
    });
  } finally {
    if (kontobetrieb === undefined) delete process.env.SYNAPSE_ACCOUNTS_ENABLED;
    else process.env.SYNAPSE_ACCOUNTS_ENABLED = kontobetrieb;
    try {
      await clearDaemonHeartbeat(project);
      await pool.query('DELETE FROM shell_jobs WHERE project=$1', [project]);
      await pool.query('DELETE FROM specialist_jobs WHERE project=$1', [project]);
      await pool.query('DELETE FROM agent_identitaeten WHERE project=$1 AND id=$2', [project, identitaet]);
      await pool.query('DELETE FROM projects WHERE name=$1', [project]);
    } finally {
      try {
        await cleanup.cleanup();
      } finally {
        cleanup.dispose();
        await closePool();
      }
    }
  }
});
