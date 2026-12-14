/**
 * P29-T17 (Plan A, Empfehlung ahorn 47201): das Auszugsskript laeuft ECHT mit node gegen ein Temp-Verzeichnis mit erfundenen rollout-Dateien
 * (Pfad per Parameter statt /root/.codex), damit Fehler im Skript (Escapes, Auswahl, Grenzen) auffallen. Ohne Datenbank, ohne Docker.
 *   node --experimental-strip-types packages/core/tests/cli-kontingent-skript-p29-t17.test.mjs
 * Herkunft: Muster agy-status-p29-t15.test.mjs; Zeilenform = Fixture f02b0e51 (rate_limits-Objekt + timestamp), die Huelle der Zeile ist ERFUNDEN
 * (die echte Form ausser rate_limits ist nicht belegt): rate_limits entweder unter payload oder auf oberster Ebene.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const K = await import(pathToFileURL(join(repo, 'packages/core/src/services/cli-kontingent.ts')).href);

const TS_ISO = '2026-12-14T09:19:55.058Z';
const JETZT = Date.parse(TS_ISO) + 3 * 3600_000;
const RESET = 1797655487;
const wurzeln = [];
const neueWurzel = () => { const w = fs.mkdtempSync(join(os.tmpdir(), 'kontingent-t17-')); wurzeln.push(w); return w; };
const schreibe = (w, rel, zeilen, mtimeSek) => {
  const p = join(w, rel);
  fs.mkdirSync(dirname(p), { recursive: true });
  fs.writeFileSync(p, zeilen.join('\n') + '\n');
  if (mtimeSek) fs.utimesSync(p, mtimeSek, mtimeSek);
  return p;
};
const lauf = (w) => execFileSync(process.execPath, ['-e', K.baueCodexKontingentBefehl(w)[2]], { encoding: 'utf8', timeout: 20_000, env: { PATH: process.env.PATH ?? '' } });

const rl = (pct, extra = {}) => ({
  limit_id: 'codex', limit_name: null, primary: { used_percent: pct, window_minutes: 10080, resets_at: RESET }, secondary: null,
  credits: { has_credits: true, unlimited: false, balance: 'GEHEIM-BALANCE' }, individual_limit: null, spend_control_reached: null,
  plan_type: 'pro', rate_limit_reached_type: null, ...extra,
});
const zeile = (pct, ort = 'payload', extra = {}) => JSON.stringify(ort === 'payload'
  ? { timestamp: TS_ISO, type: 'event_msg', payload: { type: 'token_count', info: { total: 1 }, account: 'SECRET-ACCOUNT', rate_limits: rl(pct, extra) } }
  : { timestamp: TS_ISO, account: 'SECRET-ACCOUNT', rate_limits: rl(pct, extra) });
const gespraech = JSON.stringify({ timestamp: TS_ISO, type: 'response_item', payload: { text: 'GESPRAECHSINHALT' } });
const ERWARTET = (pct) => ({ timestamp: TS_ISO, rate_limits: { limit_id: 'codex', plan_type: 'pro', rate_limit_reached_type: null, primary: { used_percent: pct, window_minutes: 10080, resets_at: RESET }, secondary: null } });

try {
  // 1 Basis: die LETZTE passende Zeile der Datei gewinnt; nur Whitelist-Felder verlassen den Prozess
  const w1 = neueWurzel();
  schreibe(w1, '2026/12/14/rollout-a.jsonl', [gespraech, zeile(30), gespraech, zeile(22), gespraech]);
  const out1 = lauf(w1);
  assert.deepEqual(JSON.parse(out1), ERWARTET(22));
  for (const geheim of ['GEHEIM-BALANCE', 'SECRET-ACCOUNT', 'GESPRAECHSINHALT', 'credits', 'balance', 'individual_limit', 'spend_control']) {
    assert.ok(!out1.includes(geheim), 'verlaesst den Container nicht: ' + geheim);
  }
  assert.ok(out1.length < 1024, 'kleine Ausgabe');
  const geparst = K.parseCodexKontingent(out1, JETZT, { exitCode: 0 });
  assert.equal(geparst.status, 'gemessen');
  assert.equal(geparst.fenster[0].prozent, 22);
  assert.equal(geparst.plan, 'pro');

  // 2 rate_limits auch auf oberster Ebene der Zeile
  const w2 = neueWurzel();
  schreibe(w2, '2026/12/14/rollout-b.jsonl', [zeile(17, 'top')]);
  assert.deepEqual(JSON.parse(lauf(w2)), ERWARTET(17));

  // 3 juengste Datei (mtime) gewinnt
  const w3 = neueWurzel();
  schreibe(w3, '2026/12/14/rollout-alt.jsonl', [zeile(50)], 1_700_000_000);
  schreibe(w3, '2026/12/14/rollout-neu.jsonl', [zeile(22)], 1_800_000_000);
  assert.equal(JSON.parse(lauf(w3)).rate_limits.primary.used_percent, 22);

  // 4 Rueckfall: die juengste Datei hat noch keine rate_limits-Zeile -> naechstaeltere
  const w4 = neueWurzel();
  schreibe(w4, '2026/12/14/rollout-alt.jsonl', [zeile(50)], 1_700_000_000);
  schreibe(w4, '2026/12/14/rollout-neu.jsonl', [gespraech, gespraech], 1_800_000_000);
  assert.equal(JSON.parse(lauf(w4)).rate_limits.primary.used_percent, 50);

  // 5 nur rollout-*.jsonl zaehlt
  const w5 = neueWurzel();
  schreibe(w5, '2026/12/14/notizen.jsonl', [zeile(99)]);
  schreibe(w5, '2026/12/14/rollout-x.txt', [zeile(98)]);
  assert.equal(lauf(w5), '{}');

  // 6 keine Dateien / Verzeichnis fehlt -> '{}' -> 'noch_kein_lauf' (nie eine Zahl)
  assert.equal(lauf(join(neueWurzel(), 'gibt-es-nicht')), '{}');
  assert.equal(lauf(neueWurzel()), '{}');
  const leer = K.parseCodexKontingent('{}', JETZT, { exitCode: 0 });
  assert.deepEqual([leer.status, leer.grund, leer.fenster], ['unbekannt', 'noch_kein_lauf', []]);

  // 7 nur die letzten 256 KB werden gelesen
  const filler = Array.from({ length: 400 }, () => 'x'.repeat(1000));
  const w7 = neueWurzel();
  schreibe(w7, '2026/12/14/rollout-ende.jsonl', [...filler, zeile(22)]);
  assert.equal(JSON.parse(lauf(w7)).rate_limits.primary.used_percent, 22, 'Zeile am Ende einer grossen Datei wird gefunden');
  const w7b = neueWurzel();
  schreibe(w7b, '2026/12/14/rollout-anfang.jsonl', [zeile(22), ...filler]);
  assert.equal(lauf(w7b), '{}', 'Zeile vor den letzten 256 KB wird nicht gelesen');

  // 8 kaputte Zeile mit "rate_limits" wird uebersprungen, die davor gueltige gilt
  const w8 = neueWurzel();
  schreibe(w8, '2026/12/14/rollout-c.jsonl', [zeile(22), '{"rate_limits": kaputt']);
  assert.equal(JSON.parse(lauf(w8)).rate_limits.primary.used_percent, 22);

  // 9 lange Texte werden im Container auf 40 Zeichen gekappt; der Parser lehnt den Plan dann ab
  const w9 = neueWurzel();
  schreibe(w9, '2026/12/14/rollout-d.jsonl', [zeile(22, 'payload', { plan_type: 'p'.repeat(100) })]);
  const out9 = lauf(w9);
  assert.equal(JSON.parse(out9).rate_limits.plan_type.length, 40);
  assert.equal(K.parseCodexKontingent(out9, JETZT, { exitCode: 0 }).plan, null);

  // 10 zwei Tagesordner: die juengere Datei (mtime) gewinnt
  const w10 = neueWurzel();
  schreibe(w10, '2026/12/13/rollout-gestern.jsonl', [zeile(50)], 1_700_000_000);
  schreibe(w10, '2026/12/14/rollout-heute.jsonl', [zeile(22)], 1_800_000_000);
  assert.equal(JSON.parse(lauf(w10)).rate_limits.primary.used_percent, 22);

  // 11 Zeile ohne timestamp: der Auszug liefert timestamp null, der Parser zeigt keine Zahl
  const w11 = neueWurzel();
  schreibe(w11, '2026/12/14/rollout-e.jsonl', [JSON.stringify({ rate_limits: rl(22) })]);
  const out11 = lauf(w11);
  assert.equal(JSON.parse(out11).timestamp, null);
  const ohneZeit = K.parseCodexKontingent(out11, JETZT, { exitCode: 0 });
  assert.deepEqual([ohneZeit.status, ohneZeit.grund, ohneZeit.fenster], ['unbekannt', 'messzeit_fehlt', []]);
} finally {
  for (const w of wurzeln) fs.rmSync(w, { recursive: true, force: true });
}

console.log('cli-kontingent-skript-p29-t17: gruen.');
