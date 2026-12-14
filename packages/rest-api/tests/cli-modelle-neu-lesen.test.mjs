/**
 * P29-T14: cli-modelle.ts, CLI_MODELLE_SKRIPT und normalisiereClaudeModelle gegen isolierte cc-Kataloge.
 * Vorrang-Auftrag 11.12.2026 (Koordinator 44471): Codex-Modellliste nach CLI-Update neu lesen. Das Container-Skript verwirft die
 * models_cache.json der Codex-CLI nur bei Aufruf mit 'neu' und nur, wenn sie veraltet ist (aelter als 1 h oder andere CLI-Version).
 *   pnpm -C packages/rest-api build && node packages/rest-api/tests/cli-modelle-neu-lesen.test.mjs   (kein DB, kein Docker, kein Netz)
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLI_MODELLE_SKRIPT, normalisiereClaudeModelle } from '../dist/services/agent-runtime/cli-modelle.js';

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
  // P29-T14: Der Abgleich fragt mit neu an. Leere und defekte Einträge dürfen gültige IDs nicht verdrängen.
  const label = 'P29-T14 cli-modelle.ts CLI_MODELLE_SKRIPT/normalisiereClaudeModelle';
  const dir = join(home, 'cache', 'model-catalog');
  mkdirSync(dir, { recursive: true });
  const katalog = (datei, fetchedAt, models, surface = 'cc') => writeFileSync(join(dir, datei),
    JSON.stringify({ fetchedAt, catalog: { surface, config: { models } } }));
  const leseClaude = () => {
    const run = spawnSync(process.execPath, ['-e', CLI_MODELLE_SKRIPT, 'claude', 'neu'], {
      env: { CLAUDE_CONFIG_DIR: home, PATH: '/nonexistent' }, encoding: 'utf8', timeout: 30000,
    });
    assert.equal(run.status, 0, label + ' Exit ' + run.status + ' ' + run.stderr?.slice(0, 160));
    return normalisiereClaudeModelle(JSON.parse(run.stdout));
  };
  katalog('a-cc.json', 100, [{ id: 'alt' }]);
  katalog('b-cc.json', 200, [null, { id: 'nutzbar' }]);
  katalog('c-cc.json', 300, []);
  katalog('d-cc.json', 400, [{ id: ' ' }, { name: 'ohne ID' }]);
  katalog('e.json', 500, [{ id: 'fremd' }], 'other');
  katalog('published-f.json', 600, [{ id: 'publiziert' }]);
  const liste = leseClaude();
  assert.deepEqual(liste.modelle.map(m => m.id), ['nutzbar'], label + ' jüngster nutzbarer cc-Katalog');
  assert.equal(liste.quelle_detail, 'model-catalog/b-cc.json', label + ' tatsächliche Quelle');
  assert.ok(liste.hinweise.some(h => h.includes('ohne Modell-IDs')), label + ' Rückfall sichtbar');
  // Ein später wieder befüllter Cache gewinnt. Ohne gültige IDs bleibt die echte Fehlermeldung.
  katalog('d-cc.json', 700, [{ id: 'aktuell' }]);
  assert.deepEqual(leseClaude().modelle.map(m => m.id), ['aktuell'], label + ' erneuter Abgleich');
  for (const datei of ['a-cc.json', 'b-cc.json', 'd-cc.json']) katalog(datei, 800, []);
  assert.equal(leseClaude().grund, 'katalog_ohne_modelle', label + ' alle cc-Kataloge leer');
  console.log(label + ' OK');
  console.log('cli-modelle-neu-lesen: ' + checks + '/' + checks);
} finally { rmSync(home, { recursive: true, force: true }); }
