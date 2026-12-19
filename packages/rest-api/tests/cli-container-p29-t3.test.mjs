/**
 * P29-T3 (Variante A, gemeinsamer CLI-Container): reine Funktionstests ohne DB/Docker.
 *   node --test packages/rest-api/tests/cli-container-p29-t3.test.mjs
 * Herkunft: Muster runtime-container-p22-t58.test.mjs (Spez-Golden), runtime-startprofil-p22-t4 (daemonHost).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const wurzel = new URL('../../../', import.meta.url).pathname;
const lade = (rel) => import(pathToFileURL(join(wurzel, rel)).href);
const S = await lade('packages/rest-api/dist/services/agent-runtime/runtime-container-spez.js');
const M = await lade('packages/file-watcher-daemon-ts/dist/runtime-multi.js');
const H = await lade('packages/file-watcher-daemon-ts/dist/daemon-jobs-api.js');

const ROOT = '/mnt/z/dockdata/synapse-agent-runtime/cli';
const BINDS = [ROOT + '/home:/root', ROOT + '/projects:/projects', ROOT + '/state:/state', ROOT + '/attachments:/attachments'];
const G = { container_memory_mb: 2048, container_pids_limit: 256, container_tmpfs_mb: 256, cli_behalten: 4, container_memory_mb_cli: 4096 };
const c = { containerName: 'synapse-runtime-cli', image: 'synapse-agent-runtime:t1', root: ROOT, binds: BINDS };

test('Spez cli: ein Container, beide CLIs, gemeinsames Limit, Host-Override', () => {
  const s = S.runtimeContainerSpez('cli', c, G);
  assert.equal(s.name, 'synapse-runtime-cli');
  assert.equal(s.Labels['synapse.runtime'], 'cli');
  assert.deepEqual(s.Cmd, ['node', '/opt/synapse/current/dist/runtime-multi.js']);
  assert.equal(s.Labels['synapse.runtime-root'], ROOT);
  const env = s.Env;
  for (const e of ['CLAUDE_CONFIG_DIR=/root/.claude', 'CODEX_HOME=/root/.codex', 'SYNAPSE_RUNTIME_NAMES=claude,codex', 'SYNAPSE_RUNTIME_HOST=synapse-runtime-cli', 'SYNAPSE_DAEMON_PROFIL=runtime', 'SYNAPSE_RUNTIME_CLI_AUTOUPDATE=0']) assert.ok(env.includes(e), e);
  assert.ok(!env.some((e) => e.startsWith('SYNAPSE_RUNTIME_NAME=')), 'NAME setzt der Launcher je Prozess');
  assert.equal(s.HostConfig.Memory, 4096 * 1024 * 1024);
  assert.equal(s.HostConfig.MemorySwap, 4096 * 1024 * 1024);
  assert.deepEqual(s.HostConfig.Binds, BINDS);
});

test('P35-T33 (User-Vorgabe): frische Runtime-CLI ohne RAM-Limit, PIDs weiter begrenzt', () => {
  const spez = S.runtimeContainerSpez('cli', c, { ...G, container_memory_mb: 0, container_memory_mb_cli: 0, container_pids_limit: 1024 });
  assert.equal(spez.HostConfig.Memory ?? 0, 0);
  assert.equal(spez.HostConfig.MemorySwap ?? 0, 0);
  assert.equal(spez.HostConfig.PidsLimit, 1024);
});

test('Spez cli: memoryMb der Anlage schlaegt Einstellwert, Rueckfall auf container_memory_mb', () => {
  assert.equal(S.runtimeContainerSpez('cli', { ...c, memoryMb: 3000 }, G).HostConfig.Memory, 3000 * 1024 * 1024);
  const ohne = { ...G }; delete ohne.container_memory_mb_cli;
  assert.equal(S.runtimeContainerSpez('cli', c, ohne).HostConfig.Memory, 2048 * 1024 * 1024);
});

test('Spez claude/codex unveraendert (Name gesetzt, Limit je Container)', () => {
  const cl = S.runtimeContainerSpez('claude', { ...c, containerName: 'synapse-runtime-claude' }, G);
  assert.ok(cl.Env.includes('SYNAPSE_RUNTIME_NAME=claude'));
  assert.equal(cl.Cmd, undefined, 'claude/codex: kein Cmd (Image-CMD runtime-main)');
  assert.ok(!cl.Env.some((e) => e.startsWith('SYNAPSE_RUNTIME_HOST') || e.startsWith('SYNAPSE_RUNTIME_NAMES')));
  assert.equal(cl.HostConfig.Memory, 2048 * 1024 * 1024);
  const cx = S.runtimeContainerSpez('codex', { ...c, containerName: 'synapse-runtime-codex' }, G);
  assert.ok(cx.Env.includes('CODEX_HOME=/root/.codex') && !cx.Env.includes('CLAUDE_CONFIG_DIR=/root/.claude'));
});

test('Daemon-Zugang: config.json je Runtime nur im gemeinsamen CLI-Container, sonst unveraendert', async () => {
  const Z = await lade('packages/rest-api/dist/services/agent-runtime/daemon-zugang.js');
  assert.equal(Z.runtimeDaemonConfigPfad('synapse-runtime-cli', 'claude'), '/root/.synapse/file-watcher/claude/config.json');
  assert.equal(Z.runtimeDaemonConfigPfad('synapse-runtime-cli', 'codex'), '/root/.synapse/file-watcher/codex/config.json');
  assert.equal(Z.runtimeDaemonConfigPfad('synapse-runtime-claude', 'claude'), Z.RUNTIME_DAEMON_CONFIG_PFAD);
  assert.equal(Z.runtimeDaemonConfigPfad('synapse-runtime-cli'), Z.RUNTIME_DAEMON_CONFIG_PFAD);
  assert.equal(Z.runtimeDaemonConfigPfad('synapse-runtime-cli', '../x'), Z.RUNTIME_DAEMON_CONFIG_PFAD, 'ungueltiger Runtime-Name faellt auf den Standardpfad (kein Pfadsprung)');
});

test('Launcher: Namenliste, Fehler, Backoff', () => {
  assert.deepEqual(M.runtimeNamenAusEnv({ SYNAPSE_RUNTIME_NAMES: 'claude, codex ,claude' }), ['claude', 'codex']);
  assert.deepEqual(M.runtimeNamenAusEnv({ SYNAPSE_RUNTIME_NAME: 'codex' }), ['codex']);
  assert.deepEqual(M.runtimeNamenAusEnv({}), []);
  assert.throws(() => M.runtimeNamenAusEnv({ SYNAPSE_RUNTIME_NAMES: 'claude,grok' }), /Unbekanntes/);
  assert.deepEqual([1, 2, 3, 6, 10].map(M.neustartWartezeitMs), [2000, 4000, 8000, 60000, 60000]);
});

test('Launcher: eigene Umgebung je Kind (state, run, clis) nur bei mehreren Namen', () => {
  const basis = { SYNAPSE_RUNTIME_NAMES: 'claude,codex', SYNAPSE_RUNTIME_HOST: 'synapse-runtime-cli' };
  const c = M.kindEnv(basis, 'claude', true);
  const x = M.kindEnv(basis, 'codex', true);
  assert.equal(c.SYNAPSE_RUNTIME_NAME, 'claude');
  assert.equal(c.SYNAPSE_RUNTIME_STATE_DIR, '/state/executor/claude');
  assert.equal(x.SYNAPSE_RUNTIME_STATE_DIR, '/state/executor/codex');
  assert.equal(c.SYNAPSE_RUNTIME_RUN_DIR, '/tmp/synapse-runtime/claude');
  assert.equal(x.SYNAPSE_RUNTIME_RUN_DIR, '/tmp/synapse-runtime/codex');
  assert.notEqual(c.SYNAPSE_RUNTIME_RUN_DIR, x.SYNAPSE_RUNTIME_RUN_DIR, 'getrennte daemon.pid');
  assert.equal(c.SYNAPSE_RUNTIME_CLIS, 'claude');
  assert.equal(c.SYNAPSE_DAEMON_CONFIG_DIR, '/root/.synapse/file-watcher/claude', 'eigenes config.json je Daemon');
  assert.equal(x.SYNAPSE_DAEMON_CONFIG_DIR, '/root/.synapse/file-watcher/codex');
  assert.equal(x.SYNAPSE_RUNTIME_CLIS, 'codex');
  assert.equal(c.SYNAPSE_RUNTIME_HOST, 'synapse-runtime-cli');
  const einzel = M.kindEnv({}, 'codex', false);
  assert.equal(einzel.SYNAPSE_RUNTIME_STATE_DIR, undefined, 'Einzelbetrieb unveraendert');
  assert.equal(einzel.SYNAPSE_RUNTIME_RUN_DIR, undefined);
  assert.equal(einzel.SYNAPSE_RUNTIME_CLIS, undefined);
  const eigenBasis = M.kindEnv({ SYNAPSE_RUNTIME_STATE_DIR: '/s', SYNAPSE_RUNTIME_RUN_DIR: '/r' }, 'claude', true);
  assert.equal(eigenBasis.SYNAPSE_RUNTIME_STATE_DIR, '/s/claude');
  assert.equal(eigenBasis.SYNAPSE_RUNTIME_RUN_DIR, '/r/claude');
});

test('synapse-runtime status --runtime liest je Runtime die eigene status.json; ohne --runtime im Multi-Container beide', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { spawnSync } = await import('node:child_process');
  const wurzelTmp = mkdtempSync(join(tmpdir(), 'p29t3-'));
  for (const rt of ['claude', 'codex']) { mkdirSync(join(wurzelTmp, rt), { recursive: true }); writeFileSync(join(wurzelTmp, rt, 'status.json'), JSON.stringify({ schema: 1, erzeugt_am: '2026-12-11T00:00:00Z', marke: rt })); }
  const cli = join(wurzel, 'packages/file-watcher-daemon-ts/dist/runtime-cli.js');
  const lauf = (args, extra = {}) => JSON.parse(spawnSync(process.execPath, [cli, 'status', ...args], { env: { ...process.env, SYNAPSE_RUNTIME_STATE_DIR: wurzelTmp, ...extra }, encoding: 'utf8' }).stdout);
  assert.equal(lauf(['--runtime', 'claude']).ergebnis.marke, 'claude');
  assert.equal(lauf(['--runtime', 'codex']).ergebnis.marke, 'codex');
  const beide = lauf([], { SYNAPSE_RUNTIME_NAMES: 'claude,codex' }).ergebnis;
  assert.equal(beide.quelle, 'multi');
  assert.equal(beide.runtimes.claude.marke, 'claude');
  assert.equal(beide.runtimes.codex.marke, 'codex');
  assert.equal(lauf(['--runtime', '../x']).success, false);
});

test('daemonHost im gemeinsamen Container: beide Runtimes melden sich als synapse-runtime-cli', () => {
  const host = 'synapse-runtime-cli';
  assert.equal(H.daemonHost({ SYNAPSE_RUNTIME_NAME: 'claude', SYNAPSE_RUNTIME_HOST: host }), host);
  assert.equal(H.daemonHost({ SYNAPSE_RUNTIME_NAME: 'codex', SYNAPSE_RUNTIME_HOST: host }), host);
  assert.throws(() => H.daemonHost({ SYNAPSE_RUNTIME_NAME: 'codex', SYNAPSE_RUNTIME_HOST: 'x' }), /ungueltig/);
});

test('Schema: UNIQUE(container_name) wird durch normalen Index ersetzt (beide Runtime-Zeilen auf synapse-runtime-cli)', async () => {
  const { RUNTIME_KNOTEN_SCHEMA_SQL: sql } = await lade('packages/core/dist/db/runtime-knoten-schema.js');
  assert.match(sql, /DROP CONSTRAINT IF EXISTS agent_runtime_instances_container_name_key/);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_agent_runtime_instances_container_name ON agent_runtime_instances \(container_name\)/);
  assert.ok(!/CREATE UNIQUE INDEX[^;]*container_name/.test(sql), 'kein neuer Unique-Index auf container_name');
});

test('Testdatenbank: beide Runtime-Zeilen duerfen synapse-runtime-cli tragen (Schema idempotent, danach ROLLBACK)', { skip: !/synapse_test/.test(process.env.DATABASE_URL ?? '') && 'keine Testdatenbank' }, async () => {
  const core = await lade('packages/core/dist/index.js');
  const pool = core.getPool();
  const client = await pool.connect();
  try {
    await client.query(core.RUNTIME_KNOTEN_SCHEMA_SQL);
    await client.query(core.RUNTIME_KNOTEN_SCHEMA_SQL);
    await client.query('BEGIN');
    for (const rt of ['claude', 'codex']) {
      await client.query(
        "INSERT INTO agent_runtime_instances (runtime, driver, role, root_path, image, container_name) VALUES ($1,$1,'main','/r/cli','synapse-agent-runtime:t','synapse-runtime-cli') ON CONFLICT (runtime) DO UPDATE SET container_name='synapse-runtime-cli'", [rt]);
    }
    const n = await client.query("SELECT count(*)::int AS n FROM agent_runtime_instances WHERE container_name='synapse-runtime-cli'");
    assert.equal(n.rows[0].n, 2);
    const idx = await client.query("SELECT indexdef FROM pg_indexes WHERE schemaname=current_schema() AND tablename='agent_runtime_instances' AND indexdef ILIKE '%(container_name)%'");
    assert.ok(idx.rows.length >= 1 && idx.rows.every((r) => !/UNIQUE/i.test(r.indexdef)), 'container_name nur noch normaler Index');
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
    await pool.end().catch(() => {});
  }
});

test('Schalter: Env-Notbremse und Katalog', async () => {
  const C = await lade('packages/core/dist/index.js');
  process.env.SYNAPSE_CLI_CONTAINER_GEMEINSAM = '0';
  const r = await C.leseCliContainerSchalter(null);
  assert.deepEqual(r, { aktiv: false, quelle: 'env' });
  delete process.env.SYNAPSE_CLI_CONTAINER_GEMEINSAM;
  assert.equal(C.CLI_CONTAINER_FUNKTION, 'cli_container_gemeinsam');
  assert.ok(C.PROFIL_PRODUKT_FUNKTIONEN.includes('cli_container_gemeinsam'));
  assert.ok(C.NUR_AUSDRUECKLICH.includes('cli_container_gemeinsam'));
  assert.equal(C.RUNTIME_UEBERWACHUNG_EINSTELLUNGEN.container_memory_mb_cli.standard, 0, 'P35-T33 (User-Vorgabe): Standard ohne RAM-Limit');
});
