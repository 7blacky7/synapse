/**
 * P29-T3 S1: CLI-Katalog - Allow-List-Installer im Daemon (cli-versionen.ts, cli-katalog-allowlist.ts).
 *   node --test packages/file-watcher-daemon-ts/tests/cli-katalog-p29-t3.test.mjs
 * Ohne Netz: ein Fake-`pnpm` im PATH legt das Paketverzeichnis an (Muster runtime-startprofil-p22-t4 fuer den Installer).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const wurzel = new URL('../../../', import.meta.url).pathname;
const CV = await import(pathToFileURL(path.join(wurzel, 'packages/file-watcher-daemon-ts/dist/cli-versionen.js')).href);
const AL = await import(pathToFileURL(path.join(wurzel, 'packages/file-watcher-daemon-ts/dist/cli-katalog-allowlist.js')).href);

test('Allow-List: nur feste Namen sind CLI-Namen; Standard-CLIs unveraendert claude,codex', () => {
  assert.deepEqual([...CV.CLI_NAMEN], ['claude', 'codex']);
  for (const n of ['claude', 'codex', 'qwen', 'opencode', 'kimi', 'crush', 'copilot', 'amp', 'agy', 'goose']) assert.ok(CV.istCliName(n), n);
  for (const n of ['rm', '../x', 'claude/../x', '', 'GEMINI', 'gemini', 'gemini ', 'qwen ']) assert.ok(!CV.istCliName(n), JSON.stringify(n));
  assert.equal(CV.CLI_PAKET.claude, '@anthropic-ai/claude-code');
  assert.equal(CV.CLI_PAKET.codex, '@openai/codex');
  assert.equal(CV.CLI_PAKET.qwen, '@qwen-code/qwen-code');
  assert.equal(CV.CLI_PAKET.gemini, undefined, 'P29-T19: Gemini CLI entfernt');
  assert.equal(CV.CLI_PAKET.agy, undefined, 'agy hat (noch) keinen npm-Installer');
});

test('configDir: Override SYNAPSE_DAEMON_CONFIG_DIR hat Vorrang, sonst HOME', async () => {
  const K = await import(pathToFileURL(path.join(wurzel, 'packages/file-watcher-daemon-ts/dist/config.js')).href);
  const alt = { HOME: process.env.HOME, D: process.env.SYNAPSE_DAEMON_CONFIG_DIR };
  try {
    delete process.env.SYNAPSE_DAEMON_CONFIG_DIR;
    process.env.HOME = '/tmp/p29t3-home';
    assert.equal(K.configDir(), '/tmp/p29t3-home/.synapse/file-watcher');
    process.env.SYNAPSE_DAEMON_CONFIG_DIR = '/tmp/p29t3-home/.synapse/file-watcher/claude';
    assert.equal(K.configDir(), '/tmp/p29t3-home/.synapse/file-watcher/claude');
    process.env.SYNAPSE_DAEMON_CONFIG_DIR = '   ';
    assert.equal(K.configDir(), '/tmp/p29t3-home/.synapse/file-watcher');
  } finally {
    process.env.HOME = alt.HOME;
    if (alt.D === undefined) delete process.env.SYNAPSE_DAEMON_CONFIG_DIR; else process.env.SYNAPSE_DAEMON_CONFIG_DIR = alt.D;
  }
});

test('Launcher-Start ueber einen Symlink-Pfad (Pilot-Befund): istHauptmodul vergleicht per realpath', async () => {
  const M = await import(pathToFileURL(path.join(wurzel, 'packages/file-watcher-daemon-ts/dist/runtime-multi.js')).href);
  const echt = path.join(wurzel, 'packages/file-watcher-daemon-ts/dist/runtime-multi.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p29t3-sym-'));
  const link = path.join(dir, 'current');
  fs.symlinkSync(path.dirname(echt), link);
  assert.equal(M.istHauptmodul(path.join(link, 'runtime-multi.js'), pathToFileURL(echt).href), true, 'Symlinkpfad = gleiches Modul');
  assert.equal(M.istHauptmodul(echt, pathToFileURL(echt).href), true);
  assert.equal(M.istHauptmodul(path.join(link, 'runtime-main.js'), pathToFileURL(echt).href), false, 'anderes Modul');
  assert.equal(M.istHauptmodul(undefined, pathToFileURL(echt).href), false);
  assert.equal(M.istHauptmodul('/gibt/es/nicht.js', pathToFileURL(echt).href), false);
});

test('Allow-List: Eintraege sind vollstaendig, Schluessel = Binaername, Pakete nur art npm', () => {
  for (const [name, s] of Object.entries(AL.KATALOG_ALLOWLIST)) {
    assert.match(name, /^[a-z][a-z0-9-]{1,20}$/, name);
    assert.ok(s.bin && typeof s.bin === 'string', name);
    if (s.art === 'npm') assert.match(s.paket, /^(@[a-z0-9-]+\/)?[a-z0-9._-]+$/, name);
    else assert.equal(s.paket, undefined, name);
  }
});

test('Installer: Katalog-CLI ohne freigegebenen Installer wird abgelehnt (agy, claude-Fremdname)', async () => {
  const ziel = fs.mkdtempSync(path.join(os.tmpdir(), 'p29t3-agy-'));
  const layout = { basis: ziel, launcherDir: path.join(ziel, 'bin') };
  await assert.rejects(CV.standardInstaller.installiere('agy', '1.0.0', ziel, layout), (e) => e.code === 'installer_unbekannt');
});

test('Installer: npm-Allow-List installiert ueber pnpm in ein Versionsverzeichnis (Fake-pnpm)', async () => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'p29t3-bin-'));
  const fake = path.join(bin, 'pnpm');
  fs.writeFileSync(fake, [
    '#!/bin/bash',
    'set -e',
    'ZIEL="$3"; SPEC="${@: -1}"; PKG="${SPEC%@*}"',
    'mkdir -p "$ZIEL/node_modules/$PKG/bin"',
    'echo "{\\"name\\":\\"x\\",\\"bin\\":{\\"qwen\\":\\"bin/qwen.js\\"}}" > "$ZIEL/node_modules/$PKG/package.json"',
    'printf "#!/usr/bin/env node\\nconsole.log(\\"0.9.9\\")\\n" > "$ZIEL/node_modules/$PKG/bin/qwen.js"',
    'chmod +x "$ZIEL/node_modules/$PKG/bin/qwen.js"',
    '',
  ].join('\n'), { mode: 0o755 });
  const altPath = process.env.PATH;
  process.env.PATH = bin + path.delimiter + altPath;
  try {
    const ziel = fs.mkdtempSync(path.join(os.tmpdir(), 'p29t3-gem-'));
    const layout = { basis: ziel, launcherDir: path.join(ziel, 'bin') };
    const r = await CV.standardInstaller.installiere('qwen', '0.9.9', ziel, layout);
    assert.equal(r.einstieg, path.join('node_modules', '@qwen-code', 'qwen-code', 'bin', 'qwen.js'));
    assert.ok(fs.existsSync(path.join(ziel, r.einstieg)));
    assert.equal(JSON.parse(fs.readFileSync(path.join(ziel, 'package.json'), 'utf8')).name, 'synapse-cli-qwen-0.9.9');
  } finally {
    process.env.PATH = altPath;
  }
});
