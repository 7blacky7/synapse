// P24-T23 Schritt 2b Teil B (Entwurf thought 8620f3ee): Runtime-Knoten am Tray-Rechner (compute-node-agent runtimeknoten.ts).
// Nur Fake-docker (kein Docker, keine API, keine DB). Aufruf nach dem Build des compute-node-agent:
//   node --test packages/compute-node-agent/tests/runtimeknoten-p24-t23.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SYNAPSE_RUNTIME_KNOTEN_ROOT = mkdtempSync(join(tmpdir(), 'rk-'));
process.env.SYNAPSE_RUNTIME_KNOTEN_MAX_MB = '1536';
process.env.SYNAPSE_RUNTIME_KNOTEN_MAX_CPU = '4';
delete process.env.SYNAPSE_RUNTIME_KNOTEN;
const K = await import('../dist/runtimeknoten.js');
const ROOT = process.env.SYNAPSE_RUNTIME_KNOTEN_ROOT;

function fakeDocker(antwort = {}) {
  const aufrufe = [];
  const docker = async (args, o = {}) => {
    aufrufe.push({ args, eingabe: o.eingabe?.toString() });
    const f = antwort[args[0]];
    const r = typeof f === 'function' ? f(args, o) : f;
    return r ?? { code: 0, stdout: '', stderr: '' };
  };
  return { docker, aufrufe };
}
const kontext = (docker, geheimnis = 'x') => ({ docker, apiBasis: () => 'https://lan.example:3456/', geheimnis: async () => Buffer.from(geheimnis) });
const eigeneInfo = (extra = {}) => ({ Id: 'cid', Name: '/synapse-runtime-claude', State: { Running: true },
  Config: { Labels: { 'synapse.runtime-knoten': '1', 'synapse.agent-runtime': 'true', 'synapse.runtime': 'claude', 'synapse.runtime-root': '/mnt/z/logisch/claude' } },
  HostConfig: { Binds: K.lokaleBinds('claude') }, ...extra });

test('anlegeArgs: Grenzen hart gedeckelt, nur lokale Binds, Sicherheitsoptionen, Label des Knotens', () => {
  const a = K.anlegeArgs({ runtime: 'claude', name: 'synapse-runtime-claude', image: 'synapse-agent-runtime:t1', logische_root: '/mnt/z/x/claude',
    memory_mb: 99999, cpu: 64, pids: 99999, tmpfs_mb: 99999, cli_behalten: 4 });
  const wert = (flag) => a[a.indexOf(flag) + 1];
  assert.equal(wert('--memory'), '1536m');
  assert.equal(wert('--memory-swap'), '1536m');
  assert.equal(wert('--cpus'), '4');
  assert.equal(wert('--pids-limit'), '512');
  assert.ok(a.includes('--read-only') && a.includes('--init'));
  assert.equal(wert('--cap-drop'), 'ALL');
  assert.equal(wert('--restart'), 'no');
  assert.ok(!a.includes('--rm'));
  const binds = a.flatMap((x, i) => (x === '-v' ? [a[i + 1]] : []));
  assert.deepEqual(binds, K.lokaleBinds('claude'));
  assert.ok(binds.every((b) => b.startsWith(ROOT + '/claude/')));
  assert.ok(a.includes('synapse.runtime-knoten=1'));
  assert.ok(a.includes('synapse.runtime-root=/mnt/z/x/claude'));
  assert.equal(a.at(-1), 'synapse-agent-runtime:t1');
});

test('Image/Name: nur synapse-agent-runtime und synapse-runtime-*', () => {
  assert.ok(K.imageErlaubt('synapse-agent-runtime:t262'));
  assert.ok(K.imageErlaubt('registry.local:5000/synapse-agent-runtime@sha256:' + 'a'.repeat(64)));
  assert.ok(!K.imageErlaubt('node:22-bookworm-slim'));
  assert.ok(!K.imageErlaubt('synapse-agent-runtime-boese:1'));
  assert.ok(K.nameErlaubt('synapse-runtime-claude'));
  assert.ok(!K.nameErlaubt('postgres'));
});

test('zustand: Binds auf die logische Root zurueck, fehlender Container wie Docker', async () => {
  const { docker } = fakeDocker({ inspect: { code: 0, stdout: JSON.stringify([eigeneInfo()]), stderr: '' } });
  const r = await K.fuehreOpAus({ op: 'zustand', name: 'synapse-runtime-claude' }, kontext(docker));
  assert.equal(r.ok, true);
  assert.deepEqual(r.info.HostConfig.Binds, ['/mnt/z/logisch/claude/home:/root', '/mnt/z/logisch/claude/projects:/projects',
    '/mnt/z/logisch/claude/state:/state', '/mnt/z/logisch/claude/attachments:/attachments']);
  const f = await K.fuehreOpAus({ op: 'zustand', name: 'synapse-runtime-weg' }, kontext(fakeDocker({ inspect: { code: 1, stdout: '', stderr: 'Error: No such object' } }).docker));
  assert.equal(f.fehlt, true);
});

test('anlegen: nur ein Runtime-Container je Knoten, fremdes Image abgelehnt', async () => {
  const p = { runtime: 'claude', name: 'synapse-runtime-claude', image: 'synapse-agent-runtime:t1', logische_root: '/mnt/z/x/claude', memory_mb: 1536, cpu: 4, pids: 256, tmpfs_mb: 256, cli_behalten: 4 };
  const besetzt = fakeDocker({ ps: { code: 0, stdout: 'synapse-runtime-codex\n', stderr: '' } });
  const r1 = await K.fuehreOpAus({ op: 'anlegen', name: p.name, parameter: p }, kontext(besetzt.docker));
  assert.equal(r1.ok, false);
  assert.match(r1.fehler, /nur einer je Knoten/);
  const frei = fakeDocker({ ps: { code: 0, stdout: '', stderr: '' }, create: { code: 0, stdout: 'neue-id\n', stderr: '' } });
  const r2 = await K.fuehreOpAus({ op: 'anlegen', name: p.name, parameter: p }, kontext(frei.docker));
  assert.deepEqual(r2, { ok: true, id: 'neue-id' });
  const r3 = await K.fuehreOpAus({ op: 'anlegen', name: p.name, parameter: { ...p, image: 'node:22' } }, kontext(frei.docker));
  assert.equal(r3.ok, false);
});

test('Operationen nur am eigenen Container (Label des Knotens)', async () => {
  const fremd = fakeDocker({ inspect: { code: 0, stdout: JSON.stringify([{ Config: { Labels: {} } }]), stderr: '' } });
  const r = await K.fuehreOpAus({ op: 'stoppen', name: 'synapse-runtime-claude' }, kontext(fremd.docker));
  assert.equal(r.ok, false);
  assert.match(r.fehler, /gehoert nicht/);
  assert.ok(!fremd.aufrufe.some((a) => a.args[0] === 'stop'));
});

test('exec_eingabe: Inhalt nur aus dem Geheimnis ueber stdin, Platzhalter -> API-Adresse des Knotens, keine Ausgabe zurueck', async () => {
  const f = fakeDocker({ inspect: { code: 0, stdout: JSON.stringify([eigeneInfo()]), stderr: '' }, exec: { code: 0, stdout: 'GEHEIM-ECHO', stderr: '' } });
  const r = await K.fuehreOpAus({ op: 'exec_eingabe', name: 'synapse-runtime-claude', cmd: ['node', '-e', 'x'], api_basis_ersetzen: true },
    kontext(f.docker, '{"synapse_api_url":"${SYNAPSE_KNOTEN_API_BASIS}","synapse_api_token":"T"}'));
  assert.deepEqual(r, { ok: true, exitCode: 0 });
  const exec = f.aufrufe.find((a) => a.args[0] === 'exec');
  assert.deepEqual(exec.args, ['exec', '-i', 'synapse-runtime-claude', 'node', '-e', 'x']);
  assert.equal(exec.eingabe, '{"synapse_api_url":"https://lan.example:3456","synapse_api_token":"T"}');
});

test('exec: Env nur KEY=WERT, Ausgabe und Exit-Code zurueck', async () => {
  const f = fakeDocker({ inspect: { code: 0, stdout: JSON.stringify([eigeneInfo()]), stderr: '' }, exec: { code: 3, stdout: 'aus', stderr: 'err' } });
  const r = await K.fuehreOpAus({ op: 'exec', name: 'synapse-runtime-claude', cmd: ['claude', '--version'], env: ['HOME=/root', 'kaputt', '-x'], workingDir: '/projects' }, kontext(f.docker));
  assert.deepEqual(r, { ok: true, exitCode: 3, stdout: 'aus', stderr: 'err' });
  const exec = f.aufrufe.find((a) => a.args[0] === 'exec');
  assert.deepEqual(exec.args, ['exec', '-i', '-e', 'HOME=/root', '-w', '/projects', 'synapse-runtime-claude', 'claude', '--version']);
});

test('Haken AUS: eigene laufende Container werden gestoppt; Faehigkeit nur mit Haken', async () => {
  const f = fakeDocker({ ps: { code: 0, stdout: 'id1\n', stderr: '' } });
  assert.equal(await K.stoppeEigeneContainer(f.docker), 1);
  assert.ok(f.aufrufe.some((a) => a.args[0] === 'stop' && a.args.includes('id1')));
  assert.equal(K.RUNTIME_KNOTEN_AN, false);
  assert.deepEqual(K.mitRuntimeFaehigkeit({ capabilities: [] }), { capabilities: [] });
  assert.equal(K.runtimeFaehigkeit().id, 'agent_runtime');
  let geschlafen = 0;
  await K.runtimeknotenLoop({ api: async () => { throw new Error('kein API-Aufruf ohne Haken'); }, nodeId: 'k', bootId: 'b', stopped: () => false,
    sleep: async () => { geschlafen++; }, apiBasis: () => '', docker: f.docker });
  assert.equal(geschlafen, 0, 'ohne Haken endet die Schleife sofort');
});

test('Heartbeat-Stand: erster eigener Container', async () => {
  const f = fakeDocker({ ps: { code: 0, stdout: 'cid\n', stderr: '' }, inspect: { code: 0, stdout: JSON.stringify([eigeneInfo()]), stderr: '' } });
  const s = await K.beobachte(f.docker);
  assert.equal(s.vorhanden, true);
  assert.equal(s.name, 'synapse-runtime-claude');
  assert.equal(s.running, true);
  assert.equal(K.runtimeFaehigkeit().parameters.container.name, 'synapse-runtime-claude');
});
