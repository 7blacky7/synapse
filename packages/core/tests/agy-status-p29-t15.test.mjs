/**
 * P29-T15 (ahorn 39002, Frage 1): Die Statusprobe von Antigravity in der API nutzt DIESELBE Umgebung wie der Spawn-Check des Daemons.
 *   E1 Befehl: env -i, genau die sechs Schluessel, nur wenn gesetzt, Pfad und Argumente aus der gemeinsamen Quelle.
 *   E2 Beleg im Code: specialist-job-worker.ts nutzt dieselben Schluessel (gleiche Reihenfolge), denselben Pfad und dieselben Argumente.
 *   E3 Lauf: der Befehl reicht NUR die Whitelist weiter (Fremdvariablen fallen weg, ungesetzte erscheinen nicht).
 * Ohne Datenbank, ohne Docker. AUFRUF: node --experimental-strip-types packages/core/tests/agy-status-p29-t15.test.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const S = await import(pathToFileURL(join(repo, 'packages/core/src/services/agy-status.ts')).href);

// E1
const [sh, c, befehl] = S.baueAgyStatusBefehl();
assert.deepEqual([sh, c], ['/bin/sh', '-c']);
assert.match(befehl, /^exec \/usr\/bin\/env -i /);
assert.deepEqual([...S.AGY_STATUS_ENV], ['HOME', 'PATH', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']);
for (const k of S.AGY_STATUS_ENV) assert.ok(befehl.includes('${' + k + ':+"' + k + '=$' + k + '"}'), k);
assert.ok(befehl.endsWith(S.AGY_STATUS_PFAD + ' ' + S.AGY_STATUS_ARGS.join(' ')));
assert.equal(S.AGY_STATUS_PFAD, '/usr/local/bin/agy');
assert.deepEqual([...S.AGY_STATUS_ARGS], ['login', '--status']);

// E2: Beleg aus dem Worker-Quelltext (Spawn-Check)
const worker = fs.readFileSync(join(repo, 'packages/file-watcher-daemon-ts/src/specialist-job-worker.ts'), 'utf8');
assert.ok(worker.includes('const {' + S.AGY_STATUS_ENV.join(', ') + '} = workerEnv;'), 'gleiche Schluessel und Reihenfolge wie im Spawn-Check');
assert.ok(worker.includes("execFile('" + S.AGY_STATUS_PFAD + "', ['login', '--status']"), 'gleicher Pfad und gleiche Argumente');
assert.ok(worker.includes('env: {' + S.AGY_STATUS_ENV.join(', ') + '}'), 'der Spawn-Check reicht nur diese Schluessel weiter');

// E3: Lauf (statt agy wird env aufgerufen)
const probe = befehl.replace(S.AGY_STATUS_PFAD + ' ' + S.AGY_STATUS_ARGS.join(' '), '/usr/bin/env');
const ausgabe = execFileSync('/bin/sh', ['-c', probe], { env: { HOME: '/h', PATH: '/p', XDG_DATA_HOME: '/d', GEHEIM: 'x', ANTHROPIC_API_KEY: 'k' }, encoding: 'utf8' });
const schluessel = ausgabe.split('\n').filter(Boolean).map((z) => z.split('=')[0]).sort();
assert.deepEqual(schluessel, ['HOME', 'PATH', 'XDG_DATA_HOME'], 'nur gesetzte Whitelist-Schluessel, keine Fremdvariablen');
assert.ok(ausgabe.includes('HOME=/h') && ausgabe.includes('XDG_DATA_HOME=/d'));
console.log('agy-status-p29-t15: gruen.');
