/**
 * P22-T338: leseApiZugang liest config.json nur bei Aenderung (mtime/Groesse) neu.
 *  Z1 1000 Aufrufe -> 1 Lesevorgang, Token korrekt.
 *  Z2 neuer Token in config.json -> sofort sichtbar, genau 1 weiterer Lesevorgang.
 *  Z3 Schalter SYNAPSE_API_ZUGANG_CACHE=0 -> jeder Aufruf liest.
 * Herkunft: CPU-Profil 10.12.2026 (thought 3f57068c), Config-Lesen je API-Anfrage ~8 %.
 * AUFRUF: pnpm --filter @synapse/file-watcher-daemon-ts build && node --test packages/file-watcher-daemon-ts/tests/api-zugang-cache-p22-t338.test.mjs
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const home = fs.mkdtempSync(join(os.tmpdir(), 'p22-t338-home-'));
process.env.HOME = home;
after(() => fs.rmSync(home, { recursive: true, force: true }));
const cfgDir = join(home, '.synapse', 'file-watcher');
fs.mkdirSync(cfgDir, { recursive: true });
const cfgDatei = join(cfgDir, 'config.json');
const schreibe = (token, t) => {
  fs.writeFileSync(cfgDatei, JSON.stringify({ port: 7878, synapse_api_url: 'https://beispiel.invalid/', synapse_api_token: token, projekte: [] }));
  if (t) fs.utimesSync(cfgDatei, t, t);
};
schreibe('tok-eins');
const hier = dirname(fileURLToPath(import.meta.url));
const sp = await import(pathToFileURL(join(hier, '..', 'dist', 'skills-proxy.js')).href);

test('Z1 viele Aufrufe, ein Lesevorgang', () => {
  const vorher = sp.apiZugangLadevorgaenge();
  for (let i = 0; i < 1000; i++) {
    const z = sp.leseApiZugang();
    assert.equal(z.token, 'tok-eins');
    assert.equal(z.url, 'https://beispiel.invalid');
  }
  assert.equal(sp.apiZugangLadevorgaenge() - vorher, 1);
});

test('Z2 neuer Token wirkt sofort', () => {
  const vorher = sp.apiZugangLadevorgaenge();
  schreibe('tok-zwei-laenger', new Date(Date.now() + 5000));
  for (let i = 0; i < 50; i++) assert.equal(sp.leseApiZugang().token, 'tok-zwei-laenger');
  assert.equal(sp.apiZugangLadevorgaenge() - vorher, 1);
});

test('Z3 Schalter 0 liest jedes Mal', () => {
  process.env.SYNAPSE_API_ZUGANG_CACHE = '0';
  try {
    const vorher = sp.apiZugangLadevorgaenge();
    for (let i = 0; i < 5; i++) sp.leseApiZugang();
    assert.equal(sp.apiZugangLadevorgaenge() - vorher, 5);
  } finally { delete process.env.SYNAPSE_API_ZUGANG_CACHE; }
});
