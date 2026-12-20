/**
 * P29-T27: Lesung der Antigravity-Modelle im Container (rest-api cli-agy-modelle.ts) mit Fake-Zugriff, ohne Docker und Datenbank.
 *   A Schalter AUS = keine Probe; Container laeuft nicht = unbekannt ohne Probe
 *   B Klick (neu): startet die Lesung nur bei leerem Cache oder ab 24 h Alter, im Hintergrund (die Antwort wartet NIE), eine Probe zugleich, Pause 5 min nach einem Versuch
 *   C Takt: nur wenn die usage-Regel es erlaubt (aktiver Agent, Bedingung aus), Abstand 24 h
 *   D Fehler, leere Ausgabe, veraltet, Altstand bleibt bei Fehlschlag
 * Herkunft: cli-kontingent-agy-usage-p29-t24.test.mjs (Fake-Zugriff). Aufruf nach Build: node --test packages/rest-api/tests/cli-agy-modelle-p29-t27.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';

const repo = new URL('../../../', import.meta.url);
const M = await import(new URL('packages/rest-api/dist/services/agent-runtime/cli-agy-modelle.js', repo).href);
const AUSGABE = 'Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\nclaude-opus-5-5-low\tClaude Opus 5.5 (Low)\n';
const warte = (ms = 80) => new Promise((r) => setTimeout(r, ms));
const zugriff = (stdout = AUSGABE, exitCode = 0, fehler = false, verzug = 0) => ({
  aufrufe: [],
  async execCapture(name, befehl, env, ms) { this.aufrufe.push({ name, befehl, env, ms }); if (verzug) await warte(verzug); if (fehler) throw new Error('docker weg'); return { exitCode, stdout }; },
});
const an = { aktiv: true, quelle: 'test' };
const HEUTE = Date.parse('2026-12-14T15:00:00Z');
const STUNDE = 3_600_000;
const basis = (z, extra = {}) => ({ schalter: an, containerLaeuft: true, zugriff: z, jetzt: () => HEUTE, einstellung: async () => ({ bedingung: 'aktiver_agent', aktivMin: 30 }), lage: async () => HEUTE - 5 * 60_000, ...extra });

test('A Schalter AUS: keine Probe; Container laeuft nicht: unbekannt ohne Probe', async () => {
  M.leereAgyModelleStand();
  const z = zugriff();
  const aus = await M.ermittleAgyModelle(basis(z, { schalter: { aktiv: false, quelle: 'test' }, neu: true }));
  assert.equal(aus.status, 'funktion_aus'); assert.deepEqual(aus.modelle, []); assert.equal(z.aufrufe.length, 0);
  const zu = await M.ermittleAgyModelle(basis(z, { containerLaeuft: false, neu: true }));
  assert.equal(zu.status, 'unbekannt'); assert.equal(zu.grund, 'container_laeuft_nicht'); assert.equal(z.aufrufe.length, 0);
});

test('B Klick: Hintergrundlesung bei leerem Cache, die Antwort wartet nie, eine Probe fuer gleichzeitige Klicks', async () => {
  M.leereAgyModelleStand();
  const z = zugriff(AUSGABE, 0, false, 40);
  const [a, b] = await Promise.all([M.ermittleAgyModelle(basis(z, { neu: true })), M.ermittleAgyModelle(basis(z, { neu: true }))]);
  assert.equal(a.status, 'nicht_gelesen'); assert.equal(a.grund, 'wird_gelesen'); assert.equal(b.status, 'nicht_gelesen');
  assert.equal(z.aufrufe.length, 1, 'genau eine Probe, nicht abgewartet (die Probe braucht 40 ms, die Antwort war schon da)');
  const auf = z.aufrufe[0];
  assert.equal(auf.name, 'synapse-runtime-cli'); assert.deepEqual(auf.env, []); assert.equal(auf.ms, M.AGY_MODELLE_ZEITLIMIT_MS); assert.ok(auf.befehl[2].includes('agy models'));
  await warte();
  const danach = await M.ermittleAgyModelle(basis(z));
  assert.equal(danach.status, 'gelesen');
  assert.deepEqual(danach.modelle.map((m) => m.id), ['gemini-4-neon-high', 'claude-opus-5-5-low']);
  assert.ok(danach.gelesen_am && danach.debug && danach.debug.fehler === null);
  // frischer Cache: ein weiterer Klick liest NICHT noch einmal
  await M.ermittleAgyModelle(basis(z, { neu: true })); await warte();
  assert.equal(z.aufrufe.length, 1, 'Klick bei frischem Cache fragt die Modellliste nicht ab');
});

test('B Klick: nach 24 h wieder faellig, nach einem Fehlversuch 5 min Pause', async () => {
  M.leereAgyModelleStand();
  const gut = zugriff();
  await M.ermittleAgyModelle(basis(gut, { neu: true })); await warte();
  await M.ermittleAgyModelle(basis(gut, { neu: true, jetzt: () => HEUTE + 23 * STUNDE })); await warte();
  assert.equal(gut.aufrufe.length, 1, 'nach 23 h noch nicht');
  const spaeter = basis(gut, { neu: true, jetzt: () => HEUTE + 25 * STUNDE });
  const waehrenddessen = await M.ermittleAgyModelle(spaeter);
  assert.equal(waehrenddessen.grund, 'wird_gelesen');
  assert.equal(waehrenddessen.gelesen_am, new Date(HEUTE).toISOString());
  assert.equal(waehrenddessen.modelle.length, 2);
  await warte();
  const aktualisiert = await M.ermittleAgyModelle(spaeter);
  assert.equal(aktualisiert.grund, null);
  assert.equal(aktualisiert.gelesen_am, new Date(HEUTE + 25 * STUNDE).toISOString());
  assert.equal(gut.aufrufe.length, 2, 'nach 25 h ja');
  M.leereAgyModelleStand();
  const kaputt = zugriff('', 0, true);
  await M.ermittleAgyModelle(basis(kaputt, { neu: true })); await warte();
  await M.ermittleAgyModelle(basis(kaputt, { neu: true })); await warte();
  assert.equal(kaputt.aufrufe.length, 1, 'innerhalb von 5 min kein zweiter Versuch');
  await M.ermittleAgyModelle(basis(kaputt, { neu: true, jetzt: () => HEUTE + 6 * 60_000 })); await warte();
  assert.equal(kaputt.aufrufe.length, 2, 'nach 6 min wieder');
});

test('C Takt: nur mit aktivem Agent, im Hintergrund, Abstand 24 h', async () => {
  M.leereAgyModelleStand();
  const z = zugriff();
  const still = await M.ermittleAgyModelle(basis(z, { lage: async () => null }));
  assert.equal(still.status, 'nicht_gelesen'); assert.equal(z.aufrufe.length, 0, 'kein aktiver Agent: keine Lesung');
  const erste = await M.ermittleAgyModelle(basis(z));
  assert.equal(erste.grund, 'wird_gelesen'); assert.equal(z.aufrufe.length, 1);
  await warte();
  assert.equal((await M.ermittleAgyModelle(basis(z))).status, 'gelesen'); assert.equal(z.aufrufe.length, 1);
  await M.ermittleAgyModelle(basis(z, { jetzt: () => HEUTE + 3 * STUNDE, lage: async () => HEUTE + 3 * STUNDE - 60_000 })); await warte();
  assert.equal(z.aufrufe.length, 1, 'nach 3 h nicht faellig');
  await M.ermittleAgyModelle(basis(z, { jetzt: () => HEUTE + 25 * STUNDE, lage: async () => HEUTE + 25 * STUNDE - 60_000 })); await warte();
  assert.equal(z.aufrufe.length, 2, 'nach 25 h mit aktivem Agent faellig');
});

test('C Bedingung aus: nie automatisch, der Klick startet bei leerem Cache', async () => {
  M.leereAgyModelleStand();
  const z = zugriff();
  const e = { einstellung: async () => ({ bedingung: 'aus', aktivMin: 30 }) };
  await M.ermittleAgyModelle(basis(z, e)); await warte();
  assert.equal(z.aufrufe.length, 0);
  await M.ermittleAgyModelle(basis(z, { ...e, neu: true })); await warte();
  assert.equal(z.aufrufe.length, 1);
});

test('C Runtime-Takt: Schalter und Aktivität abfragen, dann nur im laufenden lokalen Container lesen', async () => {
  M.leereAgyModelleStand();
  const z = zugriff(AUSGABE, 0, false, 40);
  let containerLaeuft = false;
  let ort = 'lokal';
  let inspections = 0;
  Object.assign(z, {
    art: 'lokal',
    aufloesen: async () => ort,
    async inspiziere(name) {
      inspections++;
      assert.equal(name, 'synapse-runtime-cli');
      return { State: { Running: containerLaeuft } };
    },
  });
  const e = { ...basis(z), leseSchalter: async () => an };
  await M.fuehreAgyModelleTaktAus(z, { ...e, leseSchalter: async () => ({ aktiv: false }) });
  await M.fuehreAgyModelleTaktAus(z, { ...e, lage: async () => null });
  assert.equal(inspections, 0);
  ort = 'knoten';
  await M.fuehreAgyModelleTaktAus(z, e);
  assert.equal(inspections, 0);
  ort = 'lokal';
  await M.fuehreAgyModelleTaktAus(z, e);
  assert.equal(inspections, 1);
  assert.equal(z.aufrufe.length, 0);
  containerLaeuft = true;
  await Promise.all([M.fuehreAgyModelleTaktAus(z, e), M.ermittleAgyModelle(basis(z, { neu: true }))]);
  assert.equal(z.aufrufe.length, 1);
  assert.deepEqual(M.leseAgyModelleStand().modelle, []);
  await warte();
  assert.equal(M.leseAgyModelleStand().modelle.length, 2);
});

test('D CLI-Fehler und fehlender Exitcode werden auch mit parsebarer Ausgabe verworfen', async () => {
  for (const exitCode of [7, null]) {
    M.leereAgyModelleStand();
    const stdout = 'ein-modell\tGröße';
    const z = zugriff(stdout, exitCode);
    await M.ermittleAgyModelle(basis(z, { neu: true }));
    await warte();
    const ergebnis = await M.ermittleAgyModelle(basis(z));
    assert.deepEqual(ergebnis.modelle, []);
    assert.deepEqual(M.leseAgyModelleStand().modelle, []);
    assert.equal(ergebnis.grund, 'agy_models_exit_fehler');
    assert.equal(ergebnis.debug.exit_code, exitCode);
    assert.equal(ergebnis.debug.ausgabe_bytes, Buffer.byteLength(stdout));
    assert.equal(ergebnis.debug.fehler, 'agy_models_exit_fehler');
  }
});

test('D Fehler, leere Ausgabe, veraltet, Altstand bleibt bei Fehlschlag', async () => {
  M.leereAgyModelleStand();
  await M.ermittleAgyModelle(basis(zugriff('', 0, true), { neu: true })); await warte();
  const f = await M.ermittleAgyModelle(basis(zugriff(), { lage: async () => null }));
  assert.equal(f.status, 'nicht_gelesen'); assert.equal(f.grund, 'exec_fehlgeschlagen'); assert.deepEqual(f.modelle, []);
  M.leereAgyModelleStand();
  await M.ermittleAgyModelle(basis(zugriff('', 0), { neu: true })); await warte();
  const l = await M.ermittleAgyModelle(basis(zugriff(), { lage: async () => null }));
  assert.equal(l.status, 'nicht_gelesen'); assert.equal(l.grund, 'keine_ausgabe');
  M.leereAgyModelleStand();
  await M.ermittleAgyModelle(basis(zugriff(), { neu: true })); await warte();
  // 25 h spaeter: veraltet; ein fehlschlagender Klick laesst den Altstand stehen
  await M.ermittleAgyModelle(basis(zugriff('', 0, true), { neu: true, jetzt: () => HEUTE + 25 * STUNDE })); await warte();
  const alt = await M.ermittleAgyModelle(basis(zugriff(), { jetzt: () => HEUTE + 25 * STUNDE, lage: async () => null }));
  assert.equal(alt.status, 'veraltet'); assert.equal(alt.modelle.length, 2);
});
