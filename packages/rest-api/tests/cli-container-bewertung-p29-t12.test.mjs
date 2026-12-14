/**
 * P29-T12 (ahorn 63f57e86, astra 47122): Bewertung des gemeinsamen CLI-Containers, rein (kein Docker, keine DB).
 *   B1 Schalter AUS: Zeile bleibt, keine Hauptaktion, erneut_pruefen erlaubt.
 *   B2 not_created + Image vorhanden: genau 'anlegen'.
 *   B3 not_created + Image bestaetigt fehlend: 'image_fehlt', KEIN anlegen (kein Build/Pull).
 *   B4 not_created + Image unbekannt (Docker/Knoten): 'status_unbekannt', KEIN 'Image fehlt'.
 *   B5 created/stopped: genau 'starten'. running: bereit nur bei allen CLIs angemeldet, sonst laeuft. error: fehler.
 *   B6 nie anlegen UND starten zugleich.
 * AUFRUF: node --experimental-strip-types packages/rest-api/tests/cli-container-bewertung-p29-t12.test.mjs
 */
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const hier = dirname(fileURLToPath(import.meta.url));
const B = await import(pathToFileURL(join(hier, '..', 'src', 'services', 'agent-runtime', 'cli-container-bewertung.ts')).href);

const basis = (teil = {}) => ({
  schalter: { an: true, quelle: 'global' },
  container: { status: 'not_created', grund: null },
  image: { name: 'synapse-agent-runtime:t1', zustand: 'vorhanden', grund: null },
  clis: [],
  ...teil,
});
const a = (e) => B.bewerteCliContainer(e);

// B1
let r = a(basis({ schalter: { an: false, quelle: 'standard' } }));
assert.equal(r.zustand, 'schalter_aus');
assert.deepEqual(r.aktionen, { anlegen: false, starten: false, erneut_pruefen: true });
assert.equal(r.hinweis, 'cli_container_gemeinsam_aus');
assert.equal(a(basis({ schalter: { an: false, quelle: null }, container: { status: 'stopped', grund: null } })).aktionen.starten, false, 'AUS sperrt auch Starten');

// B2
r = a(basis());
assert.equal(r.zustand, 'nicht_angelegt');
assert.deepEqual(r.aktionen, { anlegen: true, starten: false, erneut_pruefen: true });

// B3
r = a(basis({ image: { name: 'x:1', zustand: 'fehlt', grund: null } }));
assert.equal(r.zustand, 'image_fehlt');
assert.equal(r.aktionen.anlegen, false);
assert.equal(r.hinweis, 'image_wird_beim_deploy_gebaut');

// B4
for (const grund of ['docker_nicht_erreichbar', 'zielhost_knoten', 'runtime_nur_lokal', 'image_unbekannt']) {
  r = a(basis({ image: { name: 'x:1', zustand: 'unbekannt', grund } }));
  assert.equal(r.zustand, 'status_unbekannt', grund);
  assert.equal(r.aktionen.anlegen, false, grund);
  assert.equal(r.hinweis, grund);
}
r = a(basis({ container: { status: 'unbekannt', grund: 'docker_nicht_erreichbar' } }));
assert.equal(r.zustand, 'status_unbekannt');
assert.equal(r.aktionen.anlegen || r.aktionen.starten, false);

// B5
assert.deepEqual([a(basis({ container: { status: 'created', grund: null } })).zustand, a(basis({ container: { status: 'created', grund: null } })).aktionen.starten], ['angelegt', true]);
assert.deepEqual([a(basis({ container: { status: 'stopped', grund: null } })).zustand, a(basis({ container: { status: 'stopped', grund: null } })).aktionen.starten], ['gestoppt', true]);
const laeuft = { status: 'running', grund: null };
assert.equal(a(basis({ container: laeuft, clis: [] })).zustand, 'laeuft', 'ohne bekannte CLIs nicht bereit');
assert.equal(a(basis({ container: laeuft, clis: [{ runtime: 'claude', installiert: true, angemeldet: 'ja' }, { runtime: 'codex', installiert: true, angemeldet: 'nein' }] })).zustand, 'laeuft');
assert.equal(a(basis({ container: laeuft, clis: [{ runtime: 'claude', installiert: true, angemeldet: 'ja' }, { runtime: 'codex', installiert: false, angemeldet: 'ja' }] })).zustand, 'laeuft');
assert.equal(a(basis({ container: laeuft, clis: [{ runtime: 'claude', installiert: true, angemeldet: 'ja' }, { runtime: 'codex', installiert: true, angemeldet: 'ja' }] })).zustand, 'bereit');
assert.equal(a(basis({ container: laeuft, clis: [{ runtime: 'claude', installiert: true, angemeldet: 'unbekannt' }] })).zustand, 'laeuft', 'unbekannte Anmeldung ist nicht bereit');
r = a(basis({ container: { status: 'error', grund: 'kaputt' } }));
assert.equal(r.zustand, 'fehler');
assert.equal(r.hinweis, 'kaputt');

// B6
for (const status of ['not_created', 'created', 'running', 'stopped', 'error', 'unbekannt']) {
  for (const zustand of ['vorhanden', 'fehlt', 'unbekannt']) {
    for (const an of [true, false]) {
      const x = a(basis({ schalter: { an, quelle: null }, container: { status, grund: null }, image: { name: 'x', zustand, grund: null } }));
      assert.equal(x.aktionen.anlegen && x.aktionen.starten, false, 'nie beides');
      assert.equal(x.aktionen.erneut_pruefen, true);
      if (!an) assert.equal(x.aktionen.anlegen || x.aktionen.starten, false, 'AUS: nichts');
    }
  }
}
// M2: Image nur aus dem konfigurierten CLI-Container, nie aus dem Status eines Einzelcontainers
const CLI = 'synapse-runtime-cli';
const st = (name, image) => ({ container: { name }, image });
assert.equal(B.waehleCliImageName([st('synapse-runtime-claude', 'synapse-agent-runtime:einzel')], CLI), null, 'nur Einzelcontainer: unbekannt, nicht deren Image');
assert.equal(B.waehleCliImageName([st('synapse-runtime-claude', 'synapse-agent-runtime:einzel'), st(CLI, 'synapse-agent-runtime:p29t13')], CLI), 'synapse-agent-runtime:p29t13', 'das CLI-Image gewinnt, auch wenn ein Einzelcontainer davor steht');
assert.equal(B.waehleCliImageName([st(CLI, null), st(CLI, ''), st(CLI, 'x:2')], CLI), 'x:2', 'leere Images werden uebersprungen');
assert.equal(B.waehleCliImageName([], CLI), null);
assert.equal(B.waehleCliImageName([{ image: 'x:1' }, { container: null, image: 'y:1' }], CLI), null, 'Stand ohne Containernamen zaehlt nicht');
// P29-T15: Anmeldestatus von Antigravity aus `agy login --status` (nur Exitcode, nie Ausgabe)
assert.equal(B.bewerteAgyAnmeldung({ exitCode: 0 }, true), 'ja');
assert.equal(B.bewerteAgyAnmeldung({ exitCode: 1 }, true), 'nein');
assert.equal(B.bewerteAgyAnmeldung({ exitCode: 2, stderr: 'not logged in' }, true), 'nein');
assert.equal(B.bewerteAgyAnmeldung({ exitCode: 127 }, true), 'binary_fehlt');
assert.equal(B.bewerteAgyAnmeldung({ exitCode: 1, stderr: 'sh: agy: not found' }, true), 'binary_fehlt');
assert.equal(B.bewerteAgyAnmeldung({ exitCode: null }, true), 'unbekannt', 'Zeitlimit/Abbruch');
assert.equal(B.bewerteAgyAnmeldung(null, true), 'unbekannt');
assert.equal(B.bewerteAgyAnmeldung({ exitCode: 0 }, false), 'unbekannt', 'Container laeuft nicht: nie angemeldet melden');
// P29-T15 Nachtrag: Anmeldestatus zwischengespeichert, 'Erneut pruefen' liest live (mit Mindestabstand)
const T0 = 1_000_000;
assert.equal(B.agyCacheNutzen(null, T0, false), false, 'noch keine Probe');
assert.equal(B.agyCacheNutzen(T0, T0 + 60_000, false), true, 'normales Lesen nutzt den Zwischenspeicher');
assert.equal(B.agyCacheNutzen(T0, T0 + B.AGY_CACHE_MS - 1, false), true);
assert.equal(B.agyCacheNutzen(T0, T0 + B.AGY_CACHE_MS, false), false, 'abgelaufen -> live');
assert.equal(B.agyCacheNutzen(T0, T0 + 60_000, true), false, 'Erneut pruefen liest live');
assert.equal(B.agyCacheNutzen(T0, T0 + 1_000, true), true, 'Dauerklicken: Mindestabstand');
assert.equal(B.agyCacheNutzen(T0, T0 - 1, false), false, 'Uhr zurueck: nicht nutzen');
assert.equal(B.AGY_CACHE_MS, 600_000);
// A2 (ahorn): 'unbekannt' nicht 10 Minuten cachen (hoechstens ca. 30 s), ja/nein/binary_fehlt lange
assert.equal(B.AGY_UNBEKANNT_CACHE_MS, 30_000);
assert.equal(B.agyCacheNutzen(T0, T0 + 20_000, false, 'unbekannt'), true);
assert.equal(B.agyCacheNutzen(T0, T0 + 40_000, false, 'unbekannt'), false, 'unbekannt nach 30 s neu lesen');
for (const wert of ['ja', 'nein', 'binary_fehlt']) assert.equal(B.agyCacheNutzen(T0, T0 + 120_000, false, wert), true, wert + ' lange gueltig');
assert.equal(B.agyCacheNutzen(T0, T0 + 120_000, false), true, 'ohne Wert: normale Dauer');
console.log('cli-container-bewertung-p29-t12: gruen.');
