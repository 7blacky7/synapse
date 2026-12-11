/**
 * P22-T338: AssetTransferQueue schreibt den Zustand gebuendelt.
 *  B1 1000 haeufige Schritte (wie Chunk-Offsets) -> hoechstens 2 Schreibvorgaenge (= je 2 fsync), nicht 1000.
 *  B2 speichernFalls() schreibt den offenen Stand sofort; Datei enthaelt den letzten Wert.
 *  B3 Schalter 0 -> jeder Schritt schreibt sofort (Altverhalten).
 * Herkunft: CPU-Profil 10.12.2026 (thought f5900f2f): save() 51 % CPU.
 * AUFRUF: pnpm --filter @synapse/file-watcher-daemon-ts build && node --test packages/file-watcher-daemon-ts/tests/asset-zustand-buendeln-p22-t338.test.mjs
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const hier = dirname(fileURLToPath(import.meta.url));
const mod = await import(pathToFileURL(join(hier, '..', 'dist', 'asset-transfer-queue.js')).href);
const basis = fs.mkdtempSync(join(os.tmpdir(), 'p22-t338-'));
after(() => fs.rmSync(basis, { recursive: true, force: true }));
const opt = { richtung: 'both', chunkBytes: 65536, retryMs: 1000, timeoutMs: 30000, maxDateiBytes: 1000, erlaubteTypen: ['gif'] };

function queue(name) {
  const root = join(basis, name);
  fs.mkdirSync(root);
  return new mod.AssetTransferQueue({ bereich: 'projekt', ziel_ref: name, host: 'testhost', root, zustandsDir: join(basis, name + '-zustand') }, opt);
}

test('B1/B2 viele Schritte, wenige Schreibvorgaenge', async () => {
  const q = queue('buendeln');
  await q.ready;
  const vorher = q.speicherVorgaenge;
  q.state.auftraege.push({ id: '00000000-0000-4000-8000-000000000001', art: 'upload', pfad: 'a.gif', versuche: 0, naechster: 0 });
  for (let i = 1; i <= 1000; i++) { q.state.auftraege[0].bytes_erledigt = i; await q.saveBald(); }
  assert.ok(q.speicherVorgaenge - vorher <= 1, `zu viele Schreibvorgaenge: ${q.speicherVorgaenge - vorher}`);
  await q.speichernFalls();
  assert.ok(q.speicherVorgaenge - vorher <= 2);
  const datei = fs.readdirSync(q.dir).find((n) => n.endsWith('.json'));
  const stand = JSON.parse(fs.readFileSync(join(q.dir, datei), 'utf8'));
  assert.equal(stand.auftraege[0].bytes_erledigt, 1000);
  await q.stop();
});

test('B3 Schalter 0 = jeder Schritt sofort', async () => {
  process.env.SYNAPSE_ASSET_ZUSTAND_SPEICHER_MS = '0';
  try {
    const q = queue('sofort');
    await q.ready;
    const vorher = q.speicherVorgaenge;
    for (let i = 0; i < 5; i++) await q.saveBald();
    assert.equal(q.speicherVorgaenge - vorher, 5);
    await q.stop();
  } finally { delete process.env.SYNAPSE_ASSET_ZUSTAND_SPEICHER_MS; }
});
