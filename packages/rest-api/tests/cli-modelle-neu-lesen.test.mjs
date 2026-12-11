/**
 * Vorrang-Auftrag 11.12.2026 (Koordinator 44471): Codex-Modellliste nach CLI-Update neu lesen. Das Container-Skript verwirft die
 * models_cache.json der Codex-CLI nur bei Aufruf mit 'neu' und nur, wenn sie veraltet ist (aelter als 1 h oder andere CLI-Version).
 *   pnpm -C packages/rest-api build && node packages/rest-api/tests/cli-modelle-neu-lesen.test.mjs   (kein DB, kein Docker, kein Netz)
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLI_MODELLE_SKRIPT } from '../dist/services/agent-runtime/cli-modelle.js';

const home = mkdtempSync(join(tmpdir(), 'codex-neu-'));
const cache = join(home, 'models_cache.json');
const lauf = (...args) => spawnSync(process.execPath, ['-e', CLI_MODELLE_SKRIPT, 'codex', ...args], {
  env: { ...process.env, CODEX_HOME: home, PATH: '/nonexistent' }, encoding: 'utf8', timeout: 30000,
});
const schreibe = (fetched_at) => writeFileSync(cache, JSON.stringify({ fetched_at, client_version: '0.1.0', models: [{ slug: 'alt' }] }));
let checks = 0;
const check = (ok, label) => { checks++; assert.ok(ok, label); };
try {
  schreibe('2020-01-01T00:00:00Z');
  lauf();
  check(existsSync(cache), 'ohne neu bleibt die Cache-Datei (reines Lesen)');
  lauf('neu');
  check(!existsSync(cache), 'neu: veraltete Cache-Datei wird verworfen');
  schreibe(new Date().toISOString());
  lauf('neu');
  check(existsSync(cache), 'neu: frische Cache-Datei bleibt');
  const r = lauf('neu');
  check(r.status === 0 && r.stdout.trim().split('\n').at(-1).startsWith('{'), 'Skript liefert weiter genau eine JSON-Zeile');
  console.log('cli-modelle-neu-lesen: ' + checks + '/' + checks);
} finally { rmSync(home, { recursive: true, force: true }); }
