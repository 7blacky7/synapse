/**
 * P22-T368 (V1, V3, V5): echter Watcher gegen ein Temp-Projekt, Datenweg als Attrappe (keine DB, kein Netz).
 *
 *  W1 Schalter AN: Ordner sub/ per .gitignore ausgeblendet -> kein Ereignis; Regel entfernt -> ADD sub/a.txt mit scan_phase 'initial'
 *     (Erstscan-Weg); Regel wieder gesetzt -> neue Datei sub/b.txt meldet sich NICHT mehr.
 *  W2 Schalter AUS (Standard): Regel entfernt -> sub/a.txt bleibt ungelesen, Debug-Ereignis IGNORE_REGELWIRKUNG_AUS wird protokolliert.
 *  W3 Datenweg ohne nachlesenSchalter (Altstand): wie AUS.
 *
 * Herkunft: synapse-ordner-ignore.test.mjs (S4). DATABASE_URL zeigt auf 127.0.0.1:9; DB-Regeln fehlen also (Notnagel .synapseignore/.gitignore).
 * AUFRUF: pnpm --filter @synapse/core build && node --test packages/core/tests/ignore-nachlesen-watcher-p22-t368.test.mjs
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

process.env.DATABASE_URL = 'postgresql://niemand:nichts@127.0.0.1:9/keine';
process.env.SYNAPSE_SKIP_EMBEDDINGS = '1';
process.env.DEBOUNCE_MS = '200';

const hier = dirname(fileURLToPath(import.meta.url));
const lade = (...teile) => import(pathToFileURL(join(...teile)).href);
const ign = await lade(hier, '..', 'dist', 'watcher', 'ignore.js');
const watcherMod = await lade(hier, '..', 'dist', 'watcher', 'index.js');
// Ohne DB keine Regelquelle: leere Liste statt Verbindungsversuch.
ign.setzeIgnoreRegelQuelle(async () => []);

const offen = [];
after(async () => {
  for (const w of offen) { try { await w.stop(); } catch { /* egal */ } }
  for (const d of verz) fs.rmSync(d, { recursive: true, force: true });
});
const verz = [];
const warte = (ms) => new Promise((r) => setTimeout(r, ms));
async function bis(f, ms = 15000) { const ende = Date.now() + ms; while (Date.now() < ende) { if (f()) return true; await warte(100); } return f(); }

function datenwegAttrappe(schalter, protokoll) {
  const d = {
    art: 'pg',
    ereignisseAufraeumen: async () => {},
    ereignisProtokollieren: (_p, kind, pfad, details) => { protokoll.push({ kind, pfad, details }); },
    codeZeileVorhanden: async () => false,
    geaenderte: async () => ({ delta: [], voll: [] }),
    geloeschte: async () => ({ delta: [], voll: [] }),
    hashBekannt: async () => false,
    inhalt: async () => null,
    geloeschtAbschliessen: async () => false,
  };
  if (schalter !== undefined) d.nachlesenSchalter = async () => ({ aktiv: schalter, quelle: schalter ? 'test' : null });
  return d;
}

async function starte(schalter) {
  const dir = fs.mkdtempSync(join(os.tmpdir(), 't368-w-')); verz.push(dir);
  fs.writeFileSync(join(dir, '.gitignore'), 'sub/\n');
  fs.mkdirSync(join(dir, 'sub'));
  fs.writeFileSync(join(dir, 'sub', 'a.txt'), 'a\n');
  fs.writeFileSync(join(dir, 'keep.txt'), 'k\n');
  const ereignisse = [], protokoll = [];
  let bereit; const fertig = new Promise((r) => (bereit = r));
  const w = watcherMod.startFileWatcher({
    projectPath: dir, projectName: 't368-test-' + Math.random().toString(36).slice(2, 8),
    datenweg: datenwegAttrappe(schalter, protokoll),
    onFileChange: async (ev) => { ereignisse.push(ev); },
    onError: () => {}, onReady: () => bereit(),
  });
  offen.push(w);
  await fertig;
  assert.ok(await bis(() => ereignisse.some((e) => e.path === 'keep.txt')), 'Positivkontrolle: keep.txt meldet sich');
  await warte(600);
  assert.equal(ereignisse.some((e) => e.path.startsWith('sub/')), false, 'sub/ ist ausgeblendet');
  return { dir, ereignisse, protokoll };
}

test('W1 Schalter AN: Freigabe wird nachgelesen wie der Erstscan, erneute Ausblendung wird abgemeldet', async () => {
  const { dir, ereignisse, protokoll } = await starte(true);
  fs.writeFileSync(join(dir, '.gitignore'), '\n');
  assert.ok(await bis(() => ereignisse.some((e) => e.path === 'sub/a.txt' && e.type === 'add')), `sub/a.txt wird nachgelesen: ${JSON.stringify(ereignisse.map((e) => e.path))}`);
  assert.equal(ereignisse.find((e) => e.path === 'sub/a.txt').scan_phase, 'initial', 'Erstscan-Weg');
  assert.ok(protokoll.some((p) => p.kind === 'IGNORE_REGELWIRKUNG' && p.details.anzahl_freigegeben >= 1), 'Debug-Ereignis mit Anzahl');
  fs.writeFileSync(join(dir, '.gitignore'), 'sub/\n');
  assert.ok(await bis(() => protokoll.some((p) => p.kind === 'IGNORE_REGELWIRKUNG' && p.details.anzahl_ausgeblendet >= 1)), 'Ausblendung erkannt');
  const vorher = ereignisse.length;
  fs.writeFileSync(join(dir, 'sub', 'b.txt'), 'b\n');
  await warte(1500);
  assert.equal(ereignisse.slice(vorher).some((e) => e.path === 'sub/b.txt'), false, 'abgemeldeter Teilbaum meldet sich nicht mehr');
});

test('W2 Schalter AUS (Standard): kein Nachlesen, Debug-Ereignis nennt es', async () => {
  const { dir, ereignisse, protokoll } = await starte(false);
  fs.writeFileSync(join(dir, '.gitignore'), '\n');
  assert.ok(await bis(() => protokoll.some((p) => p.kind === 'IGNORE_REGELWIRKUNG_AUS')), 'Debug-Ereignis AUS');
  await warte(1500);
  assert.equal(ereignisse.some((e) => e.path === 'sub/a.txt'), false, 'bisheriges Verhalten: sub/a.txt bleibt ungelesen');
});

test('W3 Datenweg ohne nachlesenSchalter verhaelt sich wie AUS', async () => {
  const { dir, ereignisse, protokoll } = await starte(undefined);
  fs.writeFileSync(join(dir, '.gitignore'), '\n');
  assert.ok(await bis(() => protokoll.some((p) => p.kind === 'IGNORE_REGELWIRKUNG_AUS')), 'Debug-Ereignis AUS');
  await warte(1000);
  assert.equal(ereignisse.some((e) => e.path === 'sub/a.txt'), false);
});
