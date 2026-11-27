// P24-T23 Schritt 2b Teil C: Terminal-Relais der API (runtime-knoten-vermittler.ts) und Driver-openTerminal fuer Knoten-Runtimes.
// Ohne Knoten, ohne Docker, ohne DB.
//   node --test packages/rest-api/tests/runtime-terminal-p24-t23.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { legeTerminalRelaisAn, terminalAusgabe, terminalEingabe } from '../dist/services/runtime-knoten-vermittler.js';
import { TerminalSessionRegistry } from '../dist/services/agent-runtime/terminal-sessions.js';
import { ClaudeRuntimeDriver } from '../dist/services/agent-runtime/claude-driver.js';
import { persistentRuntimeBinds } from '../dist/services/agent-runtime/codex-driver.js';

test('Relais: Eingabe/Groesse per Long-Poll, Ausgabe als Strom, Ende mit Exit-Code', async () => {
  const v = legeTerminalRelaisAn('job-t1');
  const leer = await terminalEingabe('job-t1', 10);
  assert.deepEqual(leer, { eingabe: [], groesse: null, schliessen: false });
  const warten = terminalEingabe('job-t1', 5000);
  v.stream.write('ls\n');
  const r = await warten;
  assert.deepEqual(r.eingabe.map((b) => Buffer.from(b, 'base64').toString()), ['ls\n']);
  await v.exec.resize({ h: 40, w: 100 });
  assert.deepEqual((await terminalEingabe('job-t1', 10)).groesse, { cols: 100, rows: 40 });
  let aus = '';
  const ende = new Promise((res) => v.stream.on('end', res));
  v.stream.on('data', (d) => { aus += d; });
  assert.equal(terminalAusgabe('job-t1', Buffer.from('hallo'), null), true);
  assert.equal(terminalAusgabe('job-t1', null, { exitCode: 0 }), true);
  await ende;
  assert.equal(aus, 'hallo');
  assert.equal((await v.exec.inspect()).ExitCode, 0);
  assert.equal(await terminalEingabe('job-t1', 10), null);
  assert.equal(terminalAusgabe('job-t1', Buffer.from('x'), null), false);
});

test('Relais: Schliessen aus der Web-UI-Registry erreicht den Knoten (schliessen:true)', async () => {
  const v = legeTerminalRelaisAn('job-t2');
  const reg = new TerminalSessionRegistry();
  reg.add({ id: 's2', runtime: 'claude', stream: v.stream, exec: v.exec, createdAt: new Date() });
  const warten = terminalEingabe('job-t2', 5000);
  reg.close('s2');
  assert.equal((await warten).schliessen, true);
});

test('Driver: openTerminal einer Knoten-Runtime laeuft ueber zugriff.terminal (kein lokaler Docker)', async () => {
  const root = '/mnt/z/dockdata/synapse-agent-runtime/claude';
  const config = { runtime: 'claude', rootPath: root, image: 'node:22-bookworm-slim', containerName: 'synapse-runtime-claude', model: null, assignedToMain: false };
  const repository = { async ensureClaude() { return config; }, async get() { return config; }, async updateObserved() {}, async clearContainer() {} };
  const info = { Id: 'x', State: { Running: true }, HostConfig: { Binds: persistentRuntimeBinds(root), PidsLimit: 256 },
    Config: { Image: config.image, Labels: { 'synapse.agent-runtime': 'true', 'synapse.runtime': 'claude', 'synapse.agent-role': 'main', 'synapse.runtime-root': root } } };
  const terminals = [];
  const relais = legeTerminalRelaisAn('job-t3');
  const zugriff = {
    art: 'knoten', lokalerDocker: () => null, async inspiziere() { return info; }, async starte() {},
    async execMitEingabe() { return { exitCode: 0 }; },
    async terminal(name, o) { terminals.push({ name, o }); return relais; },
  };
  const d = new ClaudeRuntimeDriver(repository, undefined, zugriff);
  const s = await d.openTerminal({ cols: 90, rows: 25, command: 'claude /login' });
  assert.equal(s.stream, relais.stream);
  assert.equal(terminals[0].name, 'synapse-runtime-claude');
  assert.deepEqual(terminals[0].o.cmd, ['/usr/bin/env', '-u', 'ANTHROPIC_API_KEY', '/bin/sh', '-c', 'claude /login']);
  assert.equal(terminals[0].o.cols, 90);
  terminalAusgabe('job-t3', null, { exitCode: 0 });
});
