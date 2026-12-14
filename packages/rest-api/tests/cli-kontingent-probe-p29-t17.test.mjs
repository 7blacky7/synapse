/**
 * P29-T17 (Plan A): Kontingent-Probe mit Fake-execCapture - Schalter AUS, Zwischenspeicher, neu=live, gleichzeitige Aufrufe, Fehler. Ohne Docker, ohne
 * Datenbank (Schalter, Zugriff und Uhr werden uebergeben). Setzt gebaute dists voraus (mise run build:core, build:rest-api).
 *   node --test packages/rest-api/tests/cli-kontingent-probe-p29-t17.test.mjs
 * Herkunft: Muster cli-container-p29-t3.test.mjs (dist laden). Die Route selbst (Rechte, Docker) ist nicht Teil dieses Tests.
 */
import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const P = await import(pathToFileURL(join(repo, 'packages/rest-api/dist/services/agent-runtime/cli-kontingent-probe.js')).href);

const EIN = { aktiv: true, quelle: 'produkt-schalter' };
const AUS = { aktiv: false, quelle: 'standard' };
/** Frische Messung: 1 h alt, Reset in 3 Tagen (Woche 10080 Min), damit der Parser (Echtzeit) 'gemessen' sagt. */
const stdoutJetzt = () => JSON.stringify({
  timestamp: new Date(Date.now() - 3600_000).toISOString(),
  rate_limits: { limit_id: 'codex', plan_type: 'pro', rate_limit_reached_type: null, primary: { used_percent: 22, window_minutes: 10080, resets_at: Math.floor(Date.now() / 1000) + 3 * 86400 }, secondary: null },
});
const fake = (antwort, verzoegerungMs = 0) => {
  const aufrufe = [];
  return {
    aufrufe,
    async execCapture(name, command, env, timeoutMs) {
      aufrufe.push({ name, command, env, timeoutMs });
      if (verzoegerungMs) await new Promise((r) => setTimeout(r, verzoegerungMs));
      return typeof antwort === 'function' ? antwort() : antwort;
    },
  };
};
const lies = (z, extra = {}) => P.ermittleKontingent({ schalter: EIN, containerLaeuft: true, zugriff: z, ...extra });
// P29-T20 (Plan 39059): ein Klick (neu) fragt zusaetzlich Claude per 'claude -p /usage' ab (User-Vorgabe 'Klick immer'); daher getrennt zaehlen.
const codexAufrufe = (z) => z.aufrufe.filter((a) => a.command[0] === 'node').length;
const usageAufrufe = (z) => z.aufrufe.filter((a) => a.command[0] === 'sh' && String(a.command[2]).includes('claude -p /usage')).length;

test('Schalter AUS: keine Probe, nur der Schalterstand', async () => {
  P.leereKontingentCache();
  const z = fake({ exitCode: 0, stdout: stdoutJetzt() });
  const r = await lies(z, { schalter: AUS });
  assert.deepEqual(r, { schalter: { an: false, quelle: 'standard' }, status: 'funktion_aus' });
  assert.equal(z.aufrufe.length, 0, 'bei AUS wird nichts im Container ausgefuehrt');
});

test('EIN: genau ein exec mit fester Vorlage, Codex gemessen, Claude/agy nicht verfuegbar', async () => {
  P.leereKontingentCache();
  const z = fake({ exitCode: 0, stdout: stdoutJetzt() });
  const r = await lies(z);
  assert.equal(z.aufrufe.length, 1);
  const a = z.aufrufe[0];
  assert.equal(a.name, 'synapse-runtime-cli');
  assert.equal(a.command[0], 'node');
  assert.equal(a.command[1], '-e');
  assert.deepEqual(a.env, [], 'Container-Env, keine eigene Umgebung');
  assert.equal(a.timeoutMs, 15_000);
  assert.equal(r.status, 'aktiv');
  assert.equal(r.schalter.an, true);
  assert.equal(r.codex.status, 'gemessen');
  assert.equal(r.codex.fenster[0].label, 'Woche');
  assert.equal(r.codex.fenster[0].prozent, 22);
  assert.equal(r.codex.tag_geliefert, false);
  assert.equal(r.claude.status, 'nicht_verfuegbar');
  assert.equal(r.agy.status, 'nicht_verfuegbar');
  assert.equal(typeof r.geprueft_am, 'string');
  assert.ok(!JSON.stringify(r).includes('balance') && !JSON.stringify(r).includes('credits'));
});

test('Zwischenspeicher 60 s, neu=live', async () => {
  P.leereKontingentCache();
  const z = fake({ exitCode: 0, stdout: stdoutJetzt() });
  let t = 1_000_000;
  const uhr = () => t;
  await lies(z, { jetzt: uhr });
  assert.equal(z.aufrufe.length, 1);
  t += 59_000;
  const r2 = await lies(z, { jetzt: uhr });
  assert.equal(z.aufrufe.length, 1, 'innerhalb von 60 s aus dem Zwischenspeicher');
  assert.equal(r2.codex.status, 'gemessen');
  assert.equal(r2.geprueft_am, new Date(1_000_000).toISOString(), 'geprueft_am bleibt die Zeit der echten Probe');
  t += 2_000;
  await lies(z, { jetzt: uhr });
  assert.equal(z.aufrufe.length, 2, 'nach 60 s wieder lesen');
  t += 100;
  await lies(z, { jetzt: uhr, neu: true });
  assert.equal(codexAufrufe(z), 3, 'neu=1 liest immer live');
  assert.equal(usageAufrufe(z), 1, 'P29-T20: nur der Klick (neu) fragt Claude per /usage ab, die Aufrufe ohne Klick nicht');
});

test('gleichzeitige Aufrufe teilen EINE Probe', async () => {
  P.leereKontingentCache();
  const z = fake({ exitCode: 0, stdout: stdoutJetzt() }, 30);
  const [a, b] = await Promise.all([lies(z, { neu: true }), lies(z, { neu: true })]);
  assert.equal(codexAufrufe(z), 1);
  assert.equal(usageAufrufe(z), 1, 'P29-T20: auch die /usage-Abfrage wird geteilt');
  assert.equal(a.codex.status, 'gemessen');
  assert.equal(b.codex.status, 'gemessen');
});

test('Container laeuft nicht oder kein Zugriff (Knoten): keine Probe, Klartext-Grund', async () => {
  P.leereKontingentCache();
  const z = fake({ exitCode: 0, stdout: stdoutJetzt() });
  const gestoppt = await lies(z, { containerLaeuft: false });
  assert.equal(z.aufrufe.length, 0);
  assert.deepEqual([gestoppt.status, gestoppt.codex.status, gestoppt.codex.grund], ['aktiv', 'unbekannt', 'container_laeuft_nicht']);
  const knoten = await lies(null);
  assert.deepEqual([knoten.codex.status, knoten.codex.grund], ['unbekannt', 'nicht_gelesen']);
  assert.equal(knoten.geprueft_am, null);
});

test('Fehler im exec: unbekannt, ohne Fehlertext nach aussen, kein Wurf', async () => {
  P.leereKontingentCache();
  const kaputt = { aufrufe: [], async execCapture() { throw new Error('GEHEIME-DOCKER-MELDUNG'); } };
  const r = await lies(kaputt);
  assert.equal(r.codex.status, 'unbekannt');
  assert.equal(r.codex.grund, 'lesen_fehlgeschlagen');
  assert.ok(!JSON.stringify(r).includes('GEHEIME-DOCKER-MELDUNG'));
  assert.ok(r.codex.debug.fehler === 'exec_fehlgeschlagen');
});

test('Exit-Code ungleich 0 ohne Ausgabe und unbrauchbare Ausgabe', async () => {
  P.leereKontingentCache();
  const r1 = await lies(fake({ exitCode: 1, stdout: '' }));
  assert.equal(r1.codex.grund, 'lesen_fehlgeschlagen');
  P.leereKontingentCache();
  const r2 = await lies(fake({ exitCode: 0, stdout: '{}' }));
  assert.equal(r2.codex.grund, 'noch_kein_lauf');
  P.leereKontingentCache();
  const r3 = await lies(fake({ exitCode: 0, stdout: 'kein json' }));
  assert.equal(r3.codex.grund, 'ausgabe_ungueltig');
  P.leereKontingentCache();
  const r4 = await lies(fake({ exitCode: 0 }));
  assert.equal(r4.codex.grund, 'keine_ausgabe');
});
