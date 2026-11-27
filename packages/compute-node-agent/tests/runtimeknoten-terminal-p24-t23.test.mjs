// P24-T23 Schritt 2b Teil C: Terminal am Runtime-Knoten (compute-node-agent runtimeknoten.ts fuehreTerminalAus/terminalArgs).
// Fake-Prozess und Fake-API, kein Docker. Aufruf nach dem Build des compute-node-agent:
//   node --test packages/compute-node-agent/tests/runtimeknoten-terminal-p24-t23.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

delete process.env.SYNAPSE_RUNTIME_KNOTEN;
const K = await import('../dist/runtimeknoten.js');

const eigen = { code: 0, stdout: JSON.stringify([{ Config: { Labels: { 'synapse.runtime-knoten': '1', 'synapse.agent-runtime': 'true' } } }]), stderr: '' };

test('terminalArgs: PTY ueber script, Startgroesse per stty, Befehl sicher gequotet', () => {
  const a = K.terminalArgs('synapse-runtime-claude', { cmd: ['/bin/sh', '-c', "echo 'hi'"], env: ['HOME=/root', 'boese'], workingDir: '/projects', cols: 100, rows: 40 });
  assert.deepEqual(a.slice(0, 4), ['exec', '-i', '-e', 'TERM=xterm-256color']);
  assert.ok(a.includes('HOME=/root') && !a.includes('boese'));
  assert.equal(a[a.indexOf('-w') + 1], '/projects');
  assert.match(a.at(-3), /script -qfec/);
  assert.equal(a.at(-1), "stty cols 100 rows 40 2>/dev/null; exec '/bin/sh' '-c' 'echo '\\''hi'\\'''");
  assert.equal(K.shellQuote("a'b"), "'a'\\''b'");
});

test('fuehreTerminalAus: Eingabe aus dem Long-Poll an stdin, Ausgabe und Ende an die API', async () => {
  const p = new EventEmitter();
  p.stdin = new PassThrough(); p.stdout = new PassThrough(); p.stderr = new PassThrough();
  p.kill = () => true;
  let empfangen = '';
  p.stdin.on('data', (d) => { empfangen += d; });
  p.stdin.on('finish', () => { p.stdout.write('ausgabe-ok'); setTimeout(() => p.emit('close', 0), 120); });
  const aufrufe = [];
  let poll = 0;
  const api = async (pfad, body) => {
    aufrufe.push({ pfad, body });
    if (pfad.endsWith('/eingabe')) {
      poll++;
      return poll === 1 ? { eingabe: [Buffer.from('ls\n').toString('base64')] } : { schliessen: true };
    }
    return { success: true };
  };
  const docker = async () => eigen;
  const r = await K.fuehreTerminalAus(api, '/api/embedding-nodes/k/runtime-terminal/j', { bootGeneration: 'b', claimToken: 'c' },
    { name: 'synapse-runtime-claude', cmd: ['/bin/sh'] }, docker, () => p);
  assert.deepEqual(r, { ok: true, exitCode: 0 });
  assert.equal(empfangen, 'ls\n');
  const ausgaben = aufrufe.filter((x) => x.pfad.endsWith('/ausgabe'));
  assert.ok(ausgaben.some((x) => x.body.daten_b64 && Buffer.from(x.body.daten_b64, 'base64').toString() === 'ausgabe-ok'));
  assert.deepEqual(ausgaben.at(-1).body.ende, { exitCode: 0 });
  assert.ok(aufrufe.every((x) => x.body.claimToken === 'c'));
});

test('fuehreTerminalAus: nur am eigenen Container', async () => {
  const r = await K.fuehreTerminalAus(async () => ({}), '/x', {}, { name: 'synapse-runtime-claude' },
    async () => ({ code: 0, stdout: JSON.stringify([{ Config: { Labels: {} } }]), stderr: '' }), () => { throw new Error('darf nicht starten'); });
  assert.equal(r.ok, false);
});
