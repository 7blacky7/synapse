/**
 * P29-T3: zwei echte Runtime-Daemons ueber den Launcher (runtime-multi.js) gegen eine Fake-API; Aufruf ueber einen SYMLINK-Pfad wie im Image
 * (/opt/synapse/current -> Revisionsverzeichnis). Integrationstest mit echten Prozessen (~10-40 s), nur Loopback.
 *   node --test packages/file-watcher-daemon-ts/tests/zweidaemon-p29-t3.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const wurzel = new URL('../../../', import.meta.url).pathname;
const Z = await import(pathToFileURL(path.join(wurzel, 'docker/synapse-agent-runtime/zweidaemon-test.mjs')).href);

test('Argumente', () => {
  assert.deepEqual(Z.leseArgumente([]), { multi: '/opt/synapse/current/dist/runtime-multi.js', sekunden: 60 });
  assert.deepEqual(Z.leseArgumente(['--multi', '/x/y.js', '--sekunden', '30']), { multi: '/x/y.js', sekunden: 30 });
  assert.throws(() => Z.leseArgumente(['--sekunden', '1']), /5\.\.600/);
  assert.throws(() => Z.leseArgumente(['--foo']), /Unbekanntes/);
});

test('Zwei echte Daemons ueber Symlink-Pfad: beide melden sich mit EIGENEM Token, keine fremden Token', { timeout: 120_000 }, async () => {
  const dist = path.join(wurzel, 'packages/file-watcher-daemon-ts/dist');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p29t3-zd-'));
  const link = path.join(dir, 'current');
  fs.symlinkSync(dist, link);
  try {
    const b = await Z.zweiDaemonTest({ multi: path.join(link, 'runtime-multi.js'), sekunden: 60 });
    assert.equal(b.ok, true, JSON.stringify({ gesehen: b.gesehen, frueh: b.launcher_beendet_frueh, zeilen: b.launcher_zeilen, log: b.log_ende }));
    assert.ok(b.gesehen.claude.anfragen > 0 && b.gesehen.codex.anfragen > 0);
    assert.equal(b.fremde_token_anfragen, 0);
    assert.equal(b.launcher_beendet_frueh, null);
    assert.ok(b.launcher_zeilen.some((z) => z.includes('claude gestartet')) && b.launcher_zeilen.some((z) => z.includes('codex gestartet')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
