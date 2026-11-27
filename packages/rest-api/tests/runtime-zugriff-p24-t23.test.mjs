// P24-T23 Schritt 2a (Entwurf thought 8620f3ee): RuntimeContainerZugriff / LokalDockerZugriff und Schalter runtime_knoten.
// Fake-Docker, kein Docker-Socket; der letzte Test nur mit Testdatenbank synapse_test (DATABASE_URL aus der Synapse-Shell).
//   node --test packages/rest-api/tests/runtime-zugriff-p24-t23.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import * as core from '@synapse/core';
import { LokalDockerZugriff, NurLokalError, nurLokal, leseRuntimeKnotenSchalter, runtimeKnotenZustand }
  from '../dist/services/agent-runtime/container-zugriff.js';
import { CodexRuntimeDriver, persistentRuntimeBinds } from '../dist/services/agent-runtime/codex-driver.js';
import { ClaudeRuntimeDriver } from '../dist/services/agent-runtime/claude-driver.js';

function fakeDocker() {
  const log = [];
  const execs = [];
  const container = {
    async inspect() { log.push('inspect'); return { Id: 'echt-id', State: { Running: false } }; },
    async start() { log.push('start'); },
    async stop(o) { log.push('stop:' + o.t); },
    async restart(o) { log.push('restart:' + o.t); },
    async remove(o) { log.push('remove:' + o.force); },
    async exec(o) {
      execs.push(o);
      let stream;
      return {
        start: async () => { stream = new PassThrough(); stream.on('finish', () => { stream.eingabe = true; stream.push(null); }); stream.resume(); return stream; },
        inspect: async () => ({ ExitCode: 3 }),
      };
    },
  };
  const docker = {
    async ping() { log.push('ping'); },
    getContainer: (name) => { log.push('get:' + name); return container; },
    async createContainer(spez) { log.push('create:' + spez.name); return { id: 'neu-id' }; },
    modem: { demuxStream(stream, out, err) { log.push('demux'); } },
  };
  return { docker, log, execs };
}

test('LokalDockerZugriff reicht Operationen 1:1 an Docker weiter', async () => {
  const f = fakeDocker();
  const z = new LokalDockerZugriff(f.docker);
  assert.equal(z.art, 'lokal');
  await z.ping();
  assert.equal((await z.inspiziere('c1')).Id, 'echt-id');
  await z.starte('c1'); await z.stoppe('c1', 10); await z.neustart('c1', 20); await z.entferne('c1');
  assert.deepEqual(await z.legeAn({ name: 'c2' }), { id: 'neu-id' });
  assert.deepEqual(f.log, ['ping', 'get:c1', 'inspect', 'get:c1', 'start', 'get:c1', 'stop:10', 'get:c1', 'restart:20', 'get:c1', 'remove:true', 'create:c2']);
  assert.equal(z.lokalerDocker(), f.docker);
});

test('execMitEingabe: Inhalt nur ueber stdin, Env/WorkingDir nur wenn angegeben, demux nur auf Wunsch', async () => {
  const f = fakeDocker();
  const z = new LokalDockerZugriff(f.docker);
  const r1 = await z.execMitEingabe('c1', { cmd: ['node', '-e', 'x'], eingabe: Buffer.from('geheim'), demux: true });
  assert.equal(r1.exitCode, 3);
  assert.deepEqual(f.execs[0], { Cmd: ['node', '-e', 'x'], AttachStdin: true, AttachStdout: true, AttachStderr: true, Tty: false });
  assert.ok(!JSON.stringify(f.execs[0]).includes('geheim'));
  assert.ok(f.log.includes('demux'));
  f.log.length = 0;
  await z.execMitEingabe('c1', { cmd: ['sh'], env: ['A=1'], workingDir: '/projects', eingabe: Buffer.from('x') });
  assert.deepEqual(f.execs[1], { Cmd: ['sh'], AttachStdin: true, AttachStdout: true, AttachStderr: true, Tty: false, Env: ['A=1'], WorkingDir: '/projects' });
  assert.ok(!f.log.includes('demux'));
});

test('nurLokal: lokaler Zugriff liefert Docker, anderer Zugriff lehnt klar ab', () => {
  const f = fakeDocker();
  assert.equal(nurLokal(new LokalDockerZugriff(f.docker), 'claude', 'terminal'), f.docker);
  const knoten = { art: 'knoten', lokalerDocker: () => null };
  assert.throws(() => nurLokal(knoten, 'codex', 'terminal'), (e) => e instanceof NurLokalError && e.code === 'runtime_nur_lokal' && /codex/.test(e.message));
});

for (const [runtime, Driver] of [['codex', CodexRuntimeDriver], ['claude', ClaudeRuntimeDriver]]) {
  test(`${runtime}: Driver mit eingespieltem Zugriff nutzt nur diesen (start ueber den Zugriff, Debug zeigt die Art)`, async () => {
    const root = `/mnt/z/dockdata/synapse-agent-runtime/${runtime}`;
    const config = { runtime, rootPath: root, image: 'node:22-bookworm-slim', containerName: `synapse-runtime-${runtime}`, model: null, assignedToMain: false };
    const repository = { async ensureCodex() { return config; }, async ensureClaude() { return config; }, async get() { return config; },
      async updateObserved() {}, async clearContainer() {} };
    const ops = [];
    const info = { Id: 'x', State: { Running: false }, HostConfig: { Binds: persistentRuntimeBinds(root), PidsLimit: 256 },
      Config: { Image: config.image, Labels: { 'synapse.agent-runtime': 'true', 'synapse.runtime': runtime, 'synapse.agent-role': 'main', 'synapse.runtime-root': root } } };
    const zugriff = {
      art: 'knoten', lokalerDocker: () => null,
      async ping() { ops.push('ping'); }, async inspiziere(n) { ops.push('inspiziere:' + n); return info; },
      async starte(n) { ops.push('starte:' + n); info.State.Running = true; }, async stoppe(n, t) { ops.push('stoppe:' + n + ':' + t); info.State.Running = false; },
      async pruefePidKapazitaet() {}, async execCapture() { return { stdout: '', stderr: '', exitCode: 1 }; },
      async execMitEingabe(n, o) { ops.push('eingabe:' + n + ':' + o.cmd[0]); return { exitCode: 0 }; },
    };
    const d = new Driver(repository, undefined, zugriff);
    await d.start();
    assert.ok(ops.includes(`starte:synapse-runtime-${runtime}`));
    await d.stop();
    assert.ok(ops.includes(`stoppe:synapse-runtime-${runtime}:10`));
    // Terminal: Container/Trust-Store laufen ueber den Zugriff, das TTY selbst nur lokal -> klare Ablehnung.
    info.State.Running = true;
    await assert.rejects(d.openTerminal(), (e) => e.code === 'runtime_nur_lokal');
    assert.equal(runtimeKnotenZustand().zugriff[runtime], 'knoten');
  });
}

test('Schalter runtime_knoten: Katalog nur ausdruecklich, Lesefehler -> AUS, Debug zeigt den Stand', async () => {
  assert.ok(core.NUR_AUSDRUECKLICH.includes('runtime_knoten'));
  assert.equal(await leseRuntimeKnotenSchalter(async () => { throw new Error('kaputt'); }), false);
  assert.equal(runtimeKnotenZustand().schalter_runtime_knoten.an, false);
  assert.equal(await leseRuntimeKnotenSchalter(async () => true), true);
  assert.equal(runtimeKnotenZustand().schalter_runtime_knoten.an, true);
});

test('Testdatenbank: runtime_knoten Standard AUS ueber den echten Lesepfad', { skip: !/synapse_test/.test(process.env.DATABASE_URL ?? '') && 'keine Testdatenbank' }, async () => {
  const pool = core.getPool();
  try {
    assert.equal(await core.knotenAuftragSchalter('runtime_knoten'), false);
    assert.equal(await leseRuntimeKnotenSchalter(), false);
  } finally {
    await pool.end().catch(() => {});
  }
});
