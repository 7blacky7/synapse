/**
 * P29-T3 S1-Rest: Probelauf-Skript fuer Katalog-CLIs (docker/synapse-agent-runtime/probelauf-cli.mjs). Ohne Netz: Fake-pnpm im PATH.
 *   node --test packages/file-watcher-daemon-ts/tests/probelauf-cli-p29-t3.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const wurzel = new URL('../../../', import.meta.url).pathname;
const SKRIPT = path.join(wurzel, 'docker/synapse-agent-runtime/probelauf-cli.mjs');
const P = await import(pathToFileURL(SKRIPT).href);

test('Argumente: Standardwerte, --nur, --ziel, Fehler bei Unbekanntem/ungueltigem Ziel', () => {
  assert.deepEqual(P.leseArgumente([]), { nur: null, ziel: 'latest', timeoutMin: 15, behalten: false });
  assert.deepEqual(P.leseArgumente(['--nur', 'gemini, qwen', '--ziel', '1.2.3', '--timeout-min', '5', '--behalten']), { nur: ['gemini', 'qwen'], ziel: '1.2.3', timeoutMin: 5, behalten: true });
  assert.throws(() => P.leseArgumente(['--foo']), /Unbekanntes Argument/);
  assert.throws(() => P.leseArgumente(['--ziel', '$(rm -rf /)']), /exakte Version/);
  assert.throws(() => P.leseArgumente(['--timeout-min', '0']), /1\.\.120/);
});

test('Headless-Hinweise aus dem Hilfetext', () => {
  const h = P.headlessHinweise('Usage: x\n  -p, --print  one shot\n  --output-format  json\nCommands:\n  exec  run once\n  login  sign in\n  acp  server');
  for (const n of ['-p', '--print', '--output-format', 'exec', 'login', 'acp']) assert.ok(h.includes(n), n);
  assert.deepEqual(P.headlessHinweise('nur interaktiv'), []);
});

test('Probelauf: Fake-pnpm -> ok mit Version, Groesse, Launcher; agy/aider uebersprungen; unbekannt uebersprungen', () => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'p29t3-pl-bin-'));
  fs.writeFileSync(path.join(bin, 'pnpm'), [
    '#!/bin/bash', 'set -e',
    'ZIEL="$3"; SPEC="${@: -1}"; PKG="${SPEC%@*}"',
    'mkdir -p "$ZIEL/node_modules/$PKG/bin"',
    "cat > \"$ZIEL/node_modules/$PKG/package.json\" <<'EOF'",
    '{"name":"x","bin":{"gemini":"bin/gemini.js"}}',
    'EOF',
    "cat > \"$ZIEL/node_modules/$PKG/bin/gemini.js\" <<'EOF'",
    '#!/usr/bin/env node',
    'if (process.argv.includes("--help")) console.log("Usage: gemini [options]\\n  -p, --prompt  one shot"); else console.log("0.9.9");',
    'EOF',

    'chmod +x "$ZIEL/node_modules/$PKG/bin/gemini.js"', '',
  ].join('\n'), { mode: 0o755 });
  const r = spawnSync(process.execPath, [SKRIPT, '--nur', 'gemini,agy,aider,gibtsnicht', '--ziel', '0.9.9', '--timeout-min', '2'], {
    env: {
      ...process.env, PATH: bin + path.delimiter + process.env.PATH,
      SYNAPSE_RUNTIME_CLI_JS: path.join(wurzel, 'packages/file-watcher-daemon-ts/dist/runtime-cli.js'),
      SYNAPSE_KATALOG_ALLOWLIST_JS: path.join(wurzel, 'packages/file-watcher-daemon-ts/dist/cli-katalog-allowlist.js'),
    }, encoding: 'utf8',
  });
  const b = JSON.parse(r.stdout);
  assert.equal(b.schema, 1);
  const je = Object.fromEntries(b.ergebnisse.map((e) => [e.cli, e]));
  assert.equal(je.gemini.status, 'ok', JSON.stringify(je.gemini));
  assert.equal(je.gemini.version, '0.9.9');
  assert.equal(je.gemini.versionsausgabe, '0.9.9');
  assert.equal(je.gemini.launcher_vorhanden, true);
  assert.ok(je.gemini.groesse_bytes > 0);
  assert.ok(je.gemini.headless_hinweise.includes('-p'));
  assert.equal(je.agy.status, 'uebersprungen');
  assert.equal(je.agy.grund, 'installer_art_keiner');
  assert.equal(je.aider.status, 'uebersprungen');
  assert.equal(je.gibtsnicht.grund, 'nicht_in_allowlist');
  assert.deepEqual(b.zusammenfassung, { ok: 1, fehler: 0, uebersprungen: 3 });
});
