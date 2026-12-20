import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { shellStartArgumente, waehleShellStart } from '../dist/services/shell-start.js';

test('cmd erhält die Quotes des geprüften Shell-Kommandos', () => {
  const cmd = waehleShellStart(undefined, 'win32');
  assert.deepEqual(shellStartArgumente(cmd, 'type "Datei mit Platz.txt"'), {
    argumente: ['/d', '/s', '/c', '"type "Datei mit Platz.txt""'],
    windowsVerbatimArguments: true,
  });
  const pwsh = waehleShellStart('pwsh', 'win32');
  assert.deepEqual(shellStartArgumente(pwsh, 'Get-Location'), {
    argumente: [...pwsh.prefix, 'Get-Location'],
    windowsVerbatimArguments: false,
  });
});

test('Windows-Shell liest eine Datei mit Unicode und Leerzeichen im Projektpfad', {
  skip: process.platform !== 'win32',
}, async t => {
  const base = await fs.mkdtemp(join(process.cwd(), '.shell-p30-t21-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const cwd = join(base, 'Synapse Größe Żółć 漢字');
  await fs.mkdir(cwd);
  await fs.writeFile(join(cwd, 'Datei mit Platz 漢字.txt'), 'P30-T21 erfolgreich');
  const start = waehleShellStart(undefined, 'win32');
  const { argumente, windowsVerbatimArguments } = shellStartArgumente(start, 'type "Datei mit Platz 漢字.txt"');
  const ausgabe = execFileSync(start.programm, argumente, { cwd, windowsVerbatimArguments, encoding: 'utf8' });
  assert.equal(ausgabe.trim(), 'P30-T21 erfolgreich');
});
