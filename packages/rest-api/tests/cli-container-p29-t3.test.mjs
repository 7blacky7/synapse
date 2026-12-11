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

test('Launcher: Namenliste, Fehler, Backoff', () => {
  assert.deepEqual(M.runtimeNamenAusEnv({ SYNAPSE_RUNTIME_NAMES: 'claude, codex ,claude' }), ['claude', 'codex']);
  assert.deepEqual(M.runtimeNamenAusEnv({ SYNAPSE_RUNTIME_NAME: 'codex' }), ['codex']);
  assert.deepEqual(M.runtimeNamenAusEnv({}), []);
  assert.throws(() => M.runtimeNamenAusEnv({ SYNAPSE_RUNTIME_NAMES: 'claude,grok' }), /Unbekanntes/);
  assert.deepEqual([1, 2, 3, 6, 10].map(M.neustartWartezeitMs), [2000, 4000, 8000, 60000, 60000]);
});

test('daemonHost im gemeinsamen Container: beide Runtimes melden sich als synapse-runtime-cli', () => {
  const host = 'synapse-runtime-cli';
  assert.equal(H.daemonHost({ SYNAPSE_RUNTIME_NAME: 'claude', SYNAPSE_RUNTIME_HOST: host }), host);
  assert.equal(H.daemonHost({ SYNAPSE_RUNTIME_NAME: 'codex', SYNAPSE_RUNTIME_HOST: host }), host);
  assert.throws(() => H.daemonHost({ SYNAPSE_RUNTIME_NAME: 'codex', SYNAPSE_RUNTIME_HOST: 'x' }), /ungueltig/);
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
  assert.equal(C.RUNTIME_UEBERWACHUNG_EINSTELLUNGEN.container_memory_mb_cli.standard, 4096);
});
