/**
 * P22-T338 (2): unveraenderte Assets werden nicht neu eingereiht, Backoff bleibt stehen.
 *  S1 bekanntes Asset mit gleicher Signatur -> unveraendert=true, ereignis legt KEINEN Auftrag an.
 *  S2 Datei geaendert -> unveraendert=false, ereignis legt Upload-Auftrag an.
 *  S3 offener Upload mit gleicher Signatur, versuche=5/naechster in Zukunft -> ereignis laesst beides stehen.
 *  S4 Schalter SYNAPSE_ASSET_SIGNATUR_SKIP=0 -> Altverhalten (Backoff wird zurueckgesetzt).
 * Herkunft: GC-Messung 10.12.2026 (940 GCs/min), jeder Abgleich hashte alle Assets neu.
 * AUFRUF: pnpm --filter @synapse/file-watcher-daemon-ts build && node --test packages/file-watcher-daemon-ts/tests/asset-signatur-skip-p22-t338.test.mjs
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const hier = dirname(fileURLToPath(import.meta.url));
const mod = await import(pathToFileURL(join(hier, '..', 'dist', 'asset-transfer-queue.js')).href);
const basis = fs.mkdtempSync(join(os.tmpdir(), 'p22-t338-sig-'));
after(() => fs.rmSync(basis, { recursive: true, force: true }));
const root = join(basis, 'root');
fs.mkdirSync(root);
const opt = { richtung: 'both', chunkBytes: 65536, retryMs: 1000, timeoutMs: 30000, maxDateiBytes: 1000, erlaubteTypen: ['gif'] };
const q = new mod.AssetTransferQueue({ bereich: 'projekt', ziel_ref: 'sigtest', host: 'testhost', root, zustandsDir: join(basis, 'zustand') }, opt);
await q.ready;
const sig = (p) => { const s = fs.lstatSync(join(root, p), { bigint: true }); return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':'); };
const auftrag = (p) => q.state.auftraege.find((j) => j.pfad === p);

test('S1/S2 bekanntes Asset', async () => {
  fs.writeFileSync(join(root, 'a.gif'), 'GIF89a-eins');
  q.state.bekannt['a.gif'] = { asset_id: 'x', pfad: 'a.gif', revision: '1', sha256: 'f'.repeat(64), groesse: 11, storage_kind: 'assets', deleted_at: null, signatur: sig('a.gif') };
  assert.equal(await q.unveraendert('a.gif'), true);
  await q.ereignis('a.gif', 'change');
  assert.equal(auftrag('a.gif'), undefined);
  fs.writeFileSync(join(root, 'a.gif'), 'GIF89a-zwei-anders');
  assert.equal(await q.unveraendert('a.gif'), false);
  await q.ereignis('a.gif', 'change');
  assert.ok(auftrag('a.gif'));
});

test('S3/S4 Backoff bleibt bei unveraenderter Datei', async () => {
  fs.writeFileSync(join(root, 'b.gif'), 'GIF89a-b');
  const spaeter = Date.now() + 600_000;
  q.state.auftraege.push({ id: '00000000-0000-4000-8000-0000000000b1', art: 'upload', pfad: 'b.gif', signatur: sig('b.gif'), versuche: 5, naechster: spaeter });
  await q.ereignis('b.gif', 'change');
  assert.equal(auftrag('b.gif').versuche, 5);
  assert.equal(auftrag('b.gif').naechster, spaeter);
  process.env.SYNAPSE_ASSET_SIGNATUR_SKIP = '0';
  try {
    await q.ereignis('b.gif', 'change');
    assert.equal(auftrag('b.gif').versuche, 0);
  } finally { delete process.env.SYNAPSE_ASSET_SIGNATUR_SKIP; }
  await q.stop();
});
