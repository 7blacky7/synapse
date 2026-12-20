import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { leseHauptagentStand } from './api-welle-p29-browser-helfer.mjs';

const identity_id = 'main-fixture';
const jetzt = Date.now();
const iso = alter => new Date(jetzt - alter).toISOString();
const wrapper = {
  identity_id, ort: 'container', runtime: 'claude', status: 'idle', wrapper_pid: 123,
  letzte_aktivitaet: iso(1000), heartbeat: { an: true }, warnungen: [],
};

function fixture(agenten) {
  const antworten = {
    '/api/main-agent/status': { project: 'synapse-hauptagent', schalter: { aktiv: true }, identitaet: { identity_id, ausweis_zustand: 'aktiv' } },
    '/api/main-agent/runtime': {
      runtime: 'claude',
      status: {
        installed: true, assignedToMain: true, authentication: { status: 'authenticated' },
        container: { status: 'running', id: 'container-fixture', gestartetAm: iso(30000) },
      },
    },
    '/api/agent-runtimes/claude/daemon-zugang': { zugang: { zugang: 'aktiv', zuletzt_genutzt: iso(1000) } },
    '/api/agent-runtimes/runtime-agenten?project=synapse-hauptagent': { aktiv: true, orte: { 'container:claude': agenten } },
  };
  return pfad => {
    assert.ok(Object.hasOwn(antworten, pfad), pfad);
    return antworten[pfad];
  };
}

test('Review P2-b: alte laufende Zeilen gelten nicht als aktiver Hauptagent', async () => {
  for (const zeile of [
    { ...wrapper, warnungen: ['laeuft_veraltet'] },
    { ...wrapper, status: 'running', warnungen: ['busy_veraltet'] },
    { ...wrapper, letzte_aktivitaet: iso(45000) },
  ]) {
    assert.equal((await leseHauptagentStand(fixture([zeile]), 'claude')).wrapper, null);
  }
  const stand = await leseHauptagentStand(fixture([
    wrapper, { ...wrapper, wrapper_pid: 456, warnungen: ['laeuft_veraltet'] },
  ]), 'claude');
  assert.equal(stand.wrapper.wrapper_pid, wrapper.wrapper_pid);
});

test('Review P3: --check-config verlangt einen exakten Modellalias ohne Rand-Leerraum', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'synapse-p22-t6-manifest-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pfad = join(dir, 'manifest.json');
  const helfer = fileURLToPath(new URL('./api-welle-p29-browser-helfer.mjs', import.meta.url));
  const manifest = { modus: 'hauptagent', url: 'https://synapse.example/', bereitstellungsbeleg: 't405 fixture', runtime: 'claude' };
  const pruefe = async modell => {
    await writeFile(pfad, JSON.stringify({ ...manifest, modell }));
    const r = spawnSync(process.execPath, [helfer, '--check-config', pfad], { encoding: 'utf8' });
    assert.ifError(r.error);
    return r;
  };
  const gut = await pruefe('opus');
  assert.equal(gut.status, 0, gut.stderr);
  assert.match(gut.stdout, /Manifest gültig: claude/);
  const schlecht = await pruefe(' opus ');
  assert.equal(schlecht.status, 1, schlecht.stdout);
  assert.match(schlecht.stderr, /modell/);
});
