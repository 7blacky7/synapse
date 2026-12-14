// P32-T2: Verweise aufloesen, Manifest, Eingabe-Auswahl. Rein, ohne Datenbank/Docker. Lauf in der Testphase (T13).
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  loeseBlenderVerweis, blenderManifestHash, waehleBlenderEingabe, waehleBlenderOrdnerEingabe, istSauberBlenderPfad, BLENDER_EINGABE_GRENZEN,
} from '../dist/services/blender-eingabe.js';
import { baueBlenderAuftrag } from '../dist/services/blender-bruecke.js';

const H = 'a'.repeat(64);
const h2 = (c) => c.repeat(64);
const e = (pfad, sha = H, groesse = 10) => ({ pfad, sha256: sha, groesse });
const index = (...eintraege) => new Map(eintraege.map((x) => [x.pfad, x]));
const HAUPT = 'assets/szene/held.blend';

test('Verweis: // ist relativ zur .blend, .. bis zur Projektwurzel, Backslashes werden zu /', () => {
  assert.deepEqual(loeseBlenderVerweis(HAUPT, '//../texturen/holz.png'), { ok: true, pfad: 'assets/texturen/holz.png' });
  assert.deepEqual(loeseBlenderVerweis(HAUPT, '//tex\\holz.png'), { ok: true, pfad: 'assets/szene/tex/holz.png' });
  assert.deepEqual(loeseBlenderVerweis('held.blend', '//x/./y.png'), { ok: true, pfad: 'x/y.png' });
  assert.deepEqual(loeseBlenderVerweis(HAUPT, '//../../../x.png'), { ok: false, grund: 'ausserhalb' });
});

test('Verweis: absolute Pfade, Laufwerke, UNC, URLs, leer und mehrdeutige werden nie gefolgt', () => {
  const g = (v) => loeseBlenderVerweis(HAUPT, v).grund;
  assert.equal(g('/etc/passwd'), 'absolut');
  assert.equal(g('D:\\modelle\\x.png'), 'absolut');
  assert.equal(g('C:/x.png'), 'absolut');
  assert.equal(g('\\\\server\\share\\x.png'), 'absolut');
  assert.equal(g('https://x.example/a.png'), 'url');
  assert.equal(g('   '), 'leer');
  assert.equal(g('texturen/x.png'), 'ungueltig');
  assert.equal(g('//a\u0000b.png'), 'ungueltig');
  assert.equal(g(42), 'ungueltig');
});

test('Pfadpruefung des Index', () => {
  assert.equal(istSauberBlenderPfad('a/b.png'), true);
  for (const s of ['', '/a', 'a//b', 'a/../b', './a', 'a\\b', 'C:/a', 'a/\u0001']) assert.equal(istSauberBlenderPfad(s), false, JSON.stringify(s));
});

test('Manifest-Hash: Reihenfolge egal, Textur geaendert -> neuer Hash', () => {
  const a = [e('b.png', h2('1')), e(HAUPT, h2('2'))];
  const b = [e(HAUPT, h2('2')), e('b.png', h2('1'))];
  assert.equal(blenderManifestHash(a), blenderManifestHash(b));
  assert.notEqual(blenderManifestHash(a), blenderManifestHash([e('b.png', h2('3')), e(HAUPT, h2('2'))]));
  assert.notEqual(blenderManifestHash(a), blenderManifestHash([e('b.png', h2('1'), 11), e(HAUPT, h2('2'))]));
});

test('Auswahl: Hauptdatei + vorhandene Verweise; fehlende werden benannt, Gross/Klein-Abweichung mit Hinweis, Doppelte nur einmal', () => {
  const idx = index(e(HAUPT), e('assets/texturen/holz.png', h2('1')), e('assets/texturen/Stein.png', h2('2')));
  const r = waehleBlenderEingabe({ haupt: HAUPT, verweise: ['//../texturen/holz.png', '//../texturen/holz.png', '//../texturen/stein.png', '//../texturen/fehlt.png', '/abs/x.png', '//../../../x.png'], index: idx });
  assert.equal(r.ok, true);
  assert.deepEqual(r.eingabe.map((x) => x.pfad), [HAUPT, 'assets/texturen/holz.png']);
  assert.deepEqual(r.fehlend.map((x) => [x.pfad, x.grund]), [['assets/texturen/stein.png', 'gross_klein_abweichend'], ['assets/texturen/fehlt.png', 'nicht_im_index']]);
  assert.match(r.fehlend[0].hinweis, /Stein\.png/);
  assert.deepEqual(r.abgelehnt.map((x) => x.grund), ['absolut', 'ausserhalb']);
  const r2 = waehleBlenderEingabe({ haupt: HAUPT, verweise: ['//../texturen/holz.png'], index: index(e(HAUPT), e('assets/texturen/holz.png', h2('9'))) });
  assert.notEqual(r.manifest_hash, r2.manifest_hash);
});

test('Auswahl: Eintrag ohne Pruefsumme zaehlt als fehlend; Hauptdatei fehlt/ohne Pruefsumme -> Fehler', () => {
  const r = waehleBlenderEingabe({ haupt: HAUPT, verweise: ['//x.png'], index: index(e(HAUPT), { pfad: 'assets/szene/x.png', sha256: null, groesse: 1 }) });
  assert.equal(r.fehlend[0].grund, 'ohne_pruefsumme');
  assert.equal(waehleBlenderEingabe({ haupt: HAUPT, verweise: [], index: index() }).code, 'hauptdatei_fehlt');
  assert.equal(waehleBlenderEingabe({ haupt: HAUPT, verweise: [], index: index({ pfad: HAUPT, sha256: null, groesse: 1 }) }).code, 'hauptdatei_ohne_pruefsumme');
});

test('Auswahl: fehlend/abgelehnt werden gekuerzt (erste N + Gesamtzahl); zu viele Dateien und zu grosse Eingabe -> Fehler', () => {
  const viele = Array.from({ length: 50 }, (_, i) => '//f' + i + '.png');
  const r = waehleBlenderEingabe({ haupt: HAUPT, verweise: viele, index: index(e(HAUPT)) });
  assert.equal(r.fehlend.length, BLENDER_EINGABE_GRENZEN.fehlendZeigen);
  assert.equal(r.fehlend_gesamt, 50);
  const dateien = Array.from({ length: BLENDER_EINGABE_GRENZEN.dateienMax + 5 }, (_, i) => e('assets/szene/d' + i + '.png', H, 1));
  assert.equal(waehleBlenderEingabe({ haupt: HAUPT, verweise: dateien.map((d) => '//' + d.pfad.slice('assets/szene/'.length)), index: index(e(HAUPT), ...dateien) }).code, 'zu_viele_dateien');
  assert.equal(waehleBlenderEingabe({ haupt: HAUPT, verweise: ['//gross.bin'], index: index(e(HAUPT), e('assets/szene/gross.bin', H, 600 * 1024 * 1024)) }).code, 'eingabe_zu_gross');
});

test('Ordner-Eingabe (gltf/obj/usd): Dateien im Ordner und darunter, nicht daneben; zu viele -> ordner_zu_gross', () => {
  const haupt = 'modelle/auto/auto.gltf';
  const k = [e(haupt), e('modelle/auto/auto.bin', h2('1')), e('modelle/auto/tex/lack.png', h2('2')), e('modelle/anderes/x.png', h2('3')), e('modelle/auto/a/b/c/d/zu_tief.png', h2('4'))];
  const r = waehleBlenderOrdnerEingabe({ haupt, kandidaten: k });
  assert.deepEqual(r.eingabe.map((x) => x.pfad), [haupt, 'modelle/auto/auto.bin', 'modelle/auto/tex/lack.png']);
  const viele = Array.from({ length: BLENDER_EINGABE_GRENZEN.ordnerDateienMax + 5 }, (_, i) => e('modelle/auto/d' + i + '.png', H, 1));
  assert.equal(waehleBlenderOrdnerEingabe({ haupt, kandidaten: [e(haupt), ...viele] }).code, 'ordner_zu_gross');
});

test('M2: Ergebnisse (assets/_blender/) werden nie Eingabe der Ordner-Auswahl', () => {
  const haupt = 'assets/auto/auto.gltf';
  const r = waehleBlenderOrdnerEingabe({ haupt, kandidaten: [e(haupt), e('assets/auto/auto.bin', h2('1')), e('assets/_blender/a1b2c3d4-0000-4000-8000-000000000001/vorschau.png', h2('2'))] });
  assert.deepEqual(r.eingabe.map((x) => x.pfad), [haupt, 'assets/auto/auto.bin']);
  const wurzel = waehleBlenderOrdnerEingabe({ haupt: 'auto.gltf', kandidaten: [e('auto.gltf'), e('assets/_blender/x/y.png', h2('2'))] });
  assert.deepEqual(wurzel.eingabe.map((x) => x.pfad), ['auto.gltf']);
});

test('M3: Bildfolgen und UDIM werden gemeldet, nicht mitgegeben', () => {
  const r = waehleBlenderEingabe({ haupt: HAUPT, verweise: [{ pfad: '//tex/ziegel.<UDIM>.png', nicht_unterstuetzt: 'udim' }, { pfad: '//anim/f_0001.png', nicht_unterstuetzt: 'bildfolge' }, '//../texturen/holz.png'], index: index(e(HAUPT), e('assets/texturen/holz.png', h2('1'))) });
  assert.deepEqual(r.nicht_unterstuetzt.map((x) => x.grund), ['udim', 'bildfolge']);
  assert.equal(r.nicht_unterstuetzt_gesamt, 2);
  assert.deepEqual(r.eingabe.map((x) => x.pfad), [HAUPT, 'assets/texturen/holz.png']);
});

test('M4: mehr als verweisMax Verweise -> verweise_gekappt; Hinweis aus Blender (gekappt) wird durchgereicht', () => {
  const viele = Array.from({ length: BLENDER_EINGABE_GRENZEN.verweisMax + 1 }, () => '//x.png');
  assert.equal(waehleBlenderEingabe({ haupt: HAUPT, verweise: viele, index: index(e(HAUPT)) }).verweise_gekappt, true);
  assert.equal(waehleBlenderEingabe({ haupt: HAUPT, verweise: ['//x.png'], index: index(e(HAUPT)) }).verweise_gekappt, false);
  assert.equal(waehleBlenderEingabe({ haupt: HAUPT, verweise: ['//x.png'], index: index(e(HAUPT)), gekappt: true }).verweise_gekappt, true);
});

test('R4: Ordnergrenze gilt fuer die abgefragte Liste, auch wenn Eintraege ohne Pruefsumme aussortiert wuerden', () => {
  const haupt = 'modelle/auto/auto.gltf';
  const k = [e(haupt), ...Array.from({ length: BLENDER_EINGABE_GRENZEN.ordnerDateienMax + 2 }, (_, i) => (i < 5 ? { pfad: 'modelle/auto/o' + i + '.png', sha256: null, groesse: 1 } : e('modelle/auto/d' + i + '.png', H, 1)))];
  assert.equal(waehleBlenderOrdnerEingabe({ haupt, kandidaten: k }).code, 'ordner_zu_gross');
});

test('R1: Revision wird durchgereicht und aendert den Manifest-Hash nicht', () => {
  const mit = waehleBlenderEingabe({ haupt: HAUPT, verweise: ['//x.png'], index: index({ ...e(HAUPT), revision: 7 }, { ...e('assets/szene/x.png', h2('1')), revision: 3 }) });
  const ohne = waehleBlenderEingabe({ haupt: HAUPT, verweise: ['//x.png'], index: index(e(HAUPT), e('assets/szene/x.png', h2('1'))) });
  assert.deepEqual(mit.eingabe.map((x) => x.revision), [7, 3]);
  assert.equal(mit.manifest_hash, ohne.manifest_hash);
});

test('Hauptdatei bleibt vorn auch bei .blend, wenn ein Verweis alphabetisch davor liegt; Manifest-Hash unabhaengig von der Reihenfolge', () => {
  const idx = index(e(HAUPT), e('assets/anim/a.png', h2('1')), e('assets/texturen/holz.png', h2('2')), e('assets/_alt/z.png', h2('3')));
  const r = waehleBlenderEingabe({ haupt: HAUPT, verweise: ['//../texturen/holz.png', '//../anim/a.png', '//../_alt/z.png'], index: idx });
  assert.equal(r.ok, true);
  assert.deepEqual(r.eingabe.map((x) => x.pfad), [HAUPT, 'assets/_alt/z.png', 'assets/anim/a.png', 'assets/texturen/holz.png']);
  const r2 = waehleBlenderEingabe({ haupt: HAUPT, verweise: ['//../anim/a.png', '//../_alt/z.png', '//../texturen/holz.png'], index: idx });
  assert.deepEqual(r2.eingabe.map((x) => x.pfad), r.eingabe.map((x) => x.pfad));
  assert.equal(r2.manifest_hash, r.manifest_hash);
  assert.equal(r.manifest_hash, blenderManifestHash([...r.eingabe].reverse().map((x) => ({ pfad: x.pfad, sha256: x.sha256, groesse: x.groesse }))));
});

test('Operation abhaengigkeiten: nur fuer .blend, 60 s', () => {
  const a = baueBlenderAuftrag({ operation: 'abhaengigkeiten', file_path: 'assets/szene/held.blend' }, 'a1b2c3d4-0000-4000-8000-000000000001');
  assert.equal(a.operation, 'abhaengigkeiten');
  assert.equal(a.sekunden, 60);
  assert.throws(() => baueBlenderAuftrag({ operation: 'abhaengigkeiten', file_path: 'assets/auto.glb' }, 'a1b2c3d4-0000-4000-8000-000000000001'), (x) => x.code === 'abhaengigkeiten_nur_blend');
});
