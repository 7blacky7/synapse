/**
 * P22-T347: loadGitignore ist die gemeinsame Quelle und laedt NICHT pro Pfad neu.
 *  C1 10.000 Aufrufe fuer viele Pfade -> genau 1 Ladevorgang, gleiche Instanz.
 *  C2 Aenderung an .gitignore -> genau 1 weiterer Ladevorgang, neue Regel wirkt.
 *  C3 Anderes Projektverzeichnis -> eigene Instanz.
 * Herkunft: Befund 10.12.2026, 62 GB daemon.log durch '.gitignore geladen' je Asset-Pfad.
 * AUFRUF: pnpm --filter @synapse/core build && node --test packages/core/tests/ignore-cache-p22-t347.test.mjs
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

process.env.DATABASE_URL = 'postgresql://niemand:nichts@127.0.0.1:9/keine';
const hier = dirname(fileURLToPath(import.meta.url));
const ign = await import(pathToFileURL(join(hier, '..', 'dist', 'watcher', 'ignore.js')).href);

const a = fs.mkdtempSync(join(os.tmpdir(), 'p22-t347-a-'));
const b = fs.mkdtempSync(join(os.tmpdir(), 'p22-t347-b-'));
after(() => { fs.rmSync(a, { recursive: true, force: true }); fs.rmSync(b, { recursive: true, force: true }); });
fs.writeFileSync(join(a, '.gitignore'), 'geheim/\n');

test('C1 viele Pfade, ein Ladevorgang', () => {
  ign.verwirfIgnoreCache();
  const vorher = ign.ignoreLadevorgaenge();
  const erste = ign.loadGitignore(a, 'p22t347');
  for (let i = 0; i < 10000; i++) {
    const ig = ign.loadGitignore(a, 'p22t347');
    assert.equal(ig, erste);
    ign.shouldIgnore(ig, `assets/bild-${i}.png`);
  }
  assert.equal(ign.ignoreLadevorgaenge() - vorher, 1);
  assert.equal(ign.shouldIgnore(erste, 'geheim/x.txt'), true);
});

test('C2 Aenderung an .gitignore laedt genau einmal neu', () => {
  const vorher = ign.ignoreLadevorgaenge();
  fs.writeFileSync(join(a, '.gitignore'), 'geheim/\nauch-weg/\n');
  const t = new Date(Date.now() + 5000);
  fs.utimesSync(join(a, '.gitignore'), t, t);
  const ig = ign.loadGitignore(a, 'p22t347');
  for (let i = 0; i < 100; i++) ign.loadGitignore(a, 'p22t347');
  assert.equal(ign.ignoreLadevorgaenge() - vorher, 1);
  assert.equal(ign.shouldIgnore(ig, 'auch-weg/y.txt'), true);
});

test('C3 anderes Projekt, eigene Instanz', () => {
  const igA = ign.loadGitignore(a, 'p22t347');
  const igB = ign.loadGitignore(b, 'p22t347');
  assert.notEqual(igA, igB);
  assert.equal(ign.shouldIgnore(igB, 'geheim/x.txt'), false);
});
