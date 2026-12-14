/** Blender-Bruecke Stufe 0, Teil 1: reine Regeln (Pfad, Auftrag, Limits, feste Kommandozeile). node packages/core/tests/blender-bruecke-p22-t348.test.mjs */
import assert from 'node:assert/strict';
import { test } from 'node:test';
const B = await import(new URL('../dist/services/blender-bruecke.js', import.meta.url).href);
const code = (f) => { try { f(); return null; } catch (e) { return e.code ?? e.message; } };
const JOB = '0a1b2c3d-4e5f-6789-abcd-ef0123456789';

test('Pfad: nur relative, saubere Pfade mit erlaubter Endung', () => {
  assert.deepEqual(B.pruefeBlenderPfad('modelle/held.blend'), { pfad: 'modelle/held.blend', endung: '.blend' });
  assert.equal(B.pruefeBlenderPfad('A/B.GLB').endung, '.glb');
  for (const schlecht of ['', '  ', '/etc/passwd', '../x.blend', 'a/../b.blend', 'a//b.blend', 'a\\b.blend', 'C:/x.blend', 'x\u0000.blend', './x.blend']) {
    assert.equal(code(() => B.pruefeBlenderPfad(schlecht)), schlecht.trim() === '' ? 'file_path_fehlt' : 'pfad_ungueltig', JSON.stringify(schlecht));
  }
  assert.equal(code(() => B.pruefeBlenderPfad(undefined)), 'file_path_fehlt');
  assert.equal(code(() => B.pruefeBlenderPfad('skript.py')), 'endung_nicht_erlaubt');
  assert.equal(code(() => B.pruefeBlenderPfad('ohne-endung')), 'endung_nicht_erlaubt');
});

test('Auftrag: Operationen, Standardwerte und Grenzen', () => {
  const a = B.baueBlenderAuftrag({ operation: 'vorschau', file_path: 'a/b.blend' }, JOB);
  assert.equal(a.breite, 960); assert.equal(a.hoehe, 540); assert.equal(a.samples, 16); assert.equal(a.engine, 'cycles_cpu'); assert.equal(a.sekunden, 300);
  assert.equal(B.baueBlenderAuftrag({ operation: 'info', file_path: 'a.fbx' }, JOB).sekunden, 60);
  const e = B.baueBlenderAuftrag({ operation: 'export', file_path: 'a.blend', format: 'glb', nur_auswahl: true }, JOB);
  assert.equal(e.format, 'glb'); assert.equal(e.nur_auswahl, true); assert.equal(e.sekunden, 180);
  assert.equal(code(() => B.baueBlenderAuftrag({ operation: 'skript', file_path: 'a.blend' }, JOB)), 'operation_unbekannt');
  assert.equal(code(() => B.baueBlenderAuftrag({ operation: 'export', file_path: 'a.blend' }, JOB)), 'format_unbekannt');
  assert.equal(code(() => B.baueBlenderAuftrag({ operation: 'export', file_path: 'a.blend', format: 'exe' }, JOB)), 'format_unbekannt');
  assert.equal(code(() => B.baueBlenderAuftrag({ operation: 'vorschau', file_path: 'a.blend', breite: 5000 }, JOB)), 'parameter_ungueltig');
  assert.equal(code(() => B.baueBlenderAuftrag({ operation: 'vorschau', file_path: 'a.blend', hoehe: 1 }, JOB)), 'parameter_ungueltig');
  assert.equal(code(() => B.baueBlenderAuftrag({ operation: 'vorschau', file_path: 'a.blend', samples: 1000 }, JOB)), 'parameter_ungueltig');
  assert.equal(code(() => B.baueBlenderAuftrag({ operation: 'vorschau', file_path: 'a.blend', frame: -1 }, JOB)), 'parameter_ungueltig');
  assert.equal(code(() => B.baueBlenderAuftrag({ operation: 'vorschau', file_path: 'a.blend', engine: 'luxcore' }, JOB)), 'parameter_ungueltig');
  assert.equal(code(() => B.baueBlenderAuftrag({ operation: 'vorschau', file_path: 'a.blend', kamera: 'x; rm -rf /' }, JOB)), 'parameter_ungueltig');
  assert.equal(B.baueBlenderAuftrag({ operation: 'vorschau', file_path: 'a.blend', kamera: 'Kamera Haupt.01' }, JOB).kamera, 'Kamera Haupt.01');
  assert.equal(code(() => B.baueBlenderAuftrag({ operation: 'info', file_path: 'a.blend' }, '../x')), 'job_id_ungueltig');
});

test('Befehl und Auftrags-JSON: fest, ohne Agententext', async () => {
  const befehl = B.blenderBefehl();
  // P32-T4: Der Befehl ist nur der Wrapper; die feste Blender-Kommandozeile steht in docker/synapse-blender/lauf.sh (hier gegengelesen).
  assert.deepEqual(befehl, ['/opt/synapse/lauf.sh']);
  const lauf = await (await import('node:fs/promises')).readFile(new URL('../../../docker/synapse-blender/lauf.sh', import.meta.url), 'utf8');
  assert.match(lauf, /blender -b --factory-startup --disable-autoexec --threads "\$THREADS" --python-exit-code 3 --python \/opt\/synapse\/blender_lauf\.py -- \/arbeit\/\.auftrag\.json/);
  assert.equal(B.blenderThreads(2), 2); assert.equal(B.blenderThreads(0.4), 1); assert.equal(B.blenderThreads(Number.NaN), 1); assert.equal(B.blenderThreads(1000), 64);
  assert.ok(!befehl.some((t) => /;|\||&|\$|`/.test(t)), 'keine Shell-Zeichen');
  const a = B.baueBlenderAuftrag({ operation: 'info', file_path: 'x/y z.blend' }, JOB);
  const j = JSON.parse(B.blenderAuftragJson(a));
  // C3: die Eingabe liegt unter ihrem geprueften Projektpfad (relative Verweise bleiben aufloesbar).
  assert.equal(j.eingabe, '/arbeit/x/y z.blend'); assert.equal(j.ausgabe, '/ausgabe');
  assert.equal(B.BLENDER_AUFTRAG_DATEI, '.auftrag.json');
  assert.ok(!JSON.stringify(befehl).includes('y z'), 'Dateiname des Agenten steht nicht in der Kommandozeile');
});

test('Ausgabepfad: _blender/<job>/<name>, bereinigt', () => {
  assert.equal(B.blenderAusgabePfad(JOB, 'vorschau.png'), 'assets/_blender/' + JOB + '/vorschau.png');
  assert.equal(B.blenderAusgabePfad(JOB, '../../etc/passwd'), 'assets/_blender/' + JOB + '/__.._etc_passwd');
  assert.equal(B.blenderAusgabePfad(JOB, '..'), 'assets/_blender/' + JOB + '/_');
  assert.equal(B.blenderAusgabePfad(JOB, ''), 'assets/_blender/' + JOB + '/ausgabe');
});

test('Limits sind sinnvoll', () => {
  assert.ok(B.BLENDER_LIMITS.sekunden.vorschau >= B.BLENDER_LIMITS.sekunden.export);
  assert.equal(B.BLENDER_FUNKTION_UNBEKANNT, undefined);
  assert.equal(B.BLENDER_BRUECKE_FUNKTION, 'blender_bruecke');
});
