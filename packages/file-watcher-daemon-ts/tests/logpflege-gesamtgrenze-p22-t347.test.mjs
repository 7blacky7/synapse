/**
 * P22-T347: Logpflege-Gesamtgrenze hat Vorrang vor 30 Tagen Aufbewahrung.
 * Herkunft: 10.12.2026, 477 Rotationen = 62 GB, Systemplatte voll.
 * AUFRUF: pnpm --filter file-watcher-daemon-ts build && node --test packages/file-watcher-daemon-ts/tests/logpflege-gesamtgrenze-p22-t347.test.mjs
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const hier = dirname(fileURLToPath(import.meta.url));
const lp = await import(pathToFileURL(join(hier, '..', 'dist', 'logpflege.js')).href);
const wurzel = fs.mkdtempSync(join(os.tmpdir(), 'p22-t347-log-'));
after(() => fs.rmSync(wurzel, { recursive: true, force: true }));
const fw = join(wurzel, 'file-watcher');
fs.mkdirSync(fw);
const log = join(fw, 'daemon.log');
fs.writeFileSync(log, Buffer.alloc(100 * 1024));
const jetzt = Date.now();
const rot = [];
for (let i = 0; i < 10; i++) {
  const n = join(fw, `daemon.log.2026-12-0${i}_000000`);
  fs.writeFileSync(n, Buffer.alloc(100 * 1024));
  const t = new Date(jetzt - (10 - i) * 3600_000);
  fs.utimesSync(n, t, t);
  rot.push(n);
}

test('G1 aelteste Rotationen weg, bis Summe <= Grenze; laufendes Log bleibt', () => {
  const e = lp.logpflegeLauf({ wurzel, dateien: [log], maxBytes: 1 << 30, maxGesamtBytes: 500 * 1024 });
  const weg = e.geloescht.filter((g) => g.grund === 'gesamtgrenze').map((g) => g.datei);
  assert.deepEqual(weg, rot.slice(0, 6));
  assert.ok(fs.existsSync(log));
  for (const r of rot.slice(6)) assert.ok(fs.existsSync(r));
});

test('G2 Grenze 0 = aus', () => {
  const e = lp.logpflegeLauf({ wurzel, dateien: [log], maxBytes: 1 << 30, maxGesamtBytes: 0 });
  assert.equal(e.geloescht.length, 0);
});
