// P32-T10 (a): Ergebnispruefung, rein, ohne Datenbank/Docker. Lauf in der Testphase (T13).
import assert from 'node:assert/strict';
import test from 'node:test';
import { Buffer } from 'node:buffer';
import { pruefeBlenderErgebnis, BLENDER_ERGEBNIS_GRENZEN } from '../dist/services/blender-ergebnis-pruefung.js';

const SHA = 'a'.repeat(64);
const MIB = 1024 * 1024;
const png = (w, h, extra = 100) => { const b = Buffer.alloc(24 + extra); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b); b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'latin1'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; };
const glb = (laenge, kopfLaenge = laenge) => { const b = Buffer.alloc(laenge); b.write('glTF', 0, 'latin1'); b.writeUInt32LE(2, 4); b.writeUInt32LE(kopfLaenge, 8); return b; };
const fbx = () => Buffer.concat([Buffer.from('Kaydara FBX Binary  ', 'latin1'), Buffer.from([0]), Buffer.alloc(50, 7)]);
const usdc = () => Buffer.concat([Buffer.from('PXR-USDC', 'latin1'), Buffer.alloc(50, 7)]);
const ej = (o) => Buffer.from(JSON.stringify({ ok: true, ...o }));
const quelle = (m) => ({ liesBereich: async (p, o, l) => { const b = m.get(p); if (!b) throw new Error('keine Datei ' + p); return b.subarray(o, o + l); } });
const liste = (m, ueberschreibe = {}) => [...m].map(([pfad, b]) => ({ pfad, groesse: ueberschreibe[pfad] ?? b.length, sha256: SHA }));
const lauf = (a, m, ue) => pruefeBlenderErgebnis(a, liste(m, ue), quelle(m));
const A = { vorschau: { operation: 'vorschau', breite: 960, hoehe: 540, format: null }, info: { operation: 'info', breite: 960, hoehe: 540, format: null }, abh: { operation: 'abhaengigkeiten', breite: 960, hoehe: 540, format: null } };
const X = (format) => ({ operation: 'export', breite: 960, hoehe: 540, format });

test('vorschau: gueltiges PNG mit bestellten Massen -> genau ein Asset, JSON nie Asset', async () => {
  const r = await lauf(A.vorschau, new Map([['ergebnis.json', ej({ operation: 'vorschau' })], ['vorschau.png', png(960, 540)]]));
  assert.equal(r.ok, true);
  assert.deepEqual([r.asset.name, r.asset.art, r.asset.mime, r.asset.breite, r.asset.hoehe, r.asset.sha256], ['vorschau.png', 'vorschau', 'image/png', 960, 540, SHA]);
  assert.equal(r.info, null);
});

test('vorschau: falsche Masse, kein PNG, fehlend, leer, zu gross', async () => {
  const e = ej({ operation: 'vorschau' });
  assert.equal((await lauf(A.vorschau, new Map([['ergebnis.json', e], ['vorschau.png', png(100, 100)]]))).code, 'masse_stimmen_nicht');
  assert.equal((await lauf(A.vorschau, new Map([['ergebnis.json', e], ['vorschau.png', Buffer.alloc(100, 1)]]))).code, 'format_ungueltig');
  assert.equal((await lauf(A.vorschau, new Map([['ergebnis.json', e]]))).code, 'asset_fehlt');
  assert.equal((await lauf(A.vorschau, new Map([['ergebnis.json', e], ['vorschau.png', Buffer.alloc(0)]]))).code, 'datei_leer');
  assert.equal((await lauf(A.vorschau, new Map([['ergebnis.json', e], ['vorschau.png', png(960, 540)]]), { 'vorschau.png': 17 * MIB })).code, 'datei_zu_gross');
});

test('ergebnis.json: fehlt, zu gross, kein JSON, kein Objekt, ok:false, falsche Operation', async () => {
  const p = ['vorschau.png', png(960, 540)];
  assert.equal((await lauf(A.vorschau, new Map([p]))).code, 'ergebnis_json_fehlt');
  assert.equal((await lauf(A.vorschau, new Map([['ergebnis.json', Buffer.alloc(10)], p]), { 'ergebnis.json': BLENDER_ERGEBNIS_GRENZEN.ergebnisJsonMaxBytes + 1 })).code, 'ergebnis_json_zu_gross');
  assert.equal((await lauf(A.vorschau, new Map([['ergebnis.json', Buffer.from('{kaputt')], p]))).code, 'ergebnis_json_ungueltig');
  assert.equal((await lauf(A.vorschau, new Map([['ergebnis.json', Buffer.from('[1,2]')], p]))).code, 'ergebnis_json_ungueltig');
  const f = await lauf(A.vorschau, new Map([['ergebnis.json', Buffer.from(JSON.stringify({ ok: false, fehler: 'Kamera nicht gefunden' }))], p]));
  assert.equal(f.code, 'blender_meldet_fehler');
  assert.match(f.meldung, /Kamera nicht gefunden/);
  assert.equal((await lauf(A.vorschau, new Map([['ergebnis.json', ej({ operation: 'export' })], p]))).code, 'operation_stimmt_nicht');
});

test('Unerlaubte Dateien lehnen den ganzen Lauf ab (.mtl, Textur, Unterordner, Skript, fremde Operation)', async () => {
  const basis = [['ergebnis.json', ej({ operation: 'vorschau' })], ['vorschau.png', png(960, 540)]];
  for (const name of ['export.mtl', 'textur.png', 'tex/a.png', '../x', 'skript.py', 'info.json', 'export.glb']) {
    assert.equal((await lauf(A.vorschau, new Map([...basis, [name, Buffer.alloc(5, 1)]]))).code, 'unerlaubte_datei', name);
  }
});

test('info: Info steht in ergebnis.json (kein Asset); info.json optional bis 1 MB; ohne Info Fehler', async () => {
  const r = await lauf(A.info, new Map([['ergebnis.json', ej({ operation: 'info', info: { szene: 'S', objekte_gesamt: 3 } })], ['info.json', Buffer.from('{}')]]));
  assert.equal(r.ok, true);
  assert.equal(r.asset, null);
  assert.equal(r.info.szene, 'S');
  assert.equal((await lauf(A.info, new Map([['ergebnis.json', ej({ operation: 'info' })]]))).code, 'info_fehlt');
  assert.equal((await lauf(A.info, new Map([['ergebnis.json', ej({ operation: 'info', info: {} })], ['info.json', Buffer.from('{}')]]), { 'info.json': 2 * MIB })).code, 'datei_zu_gross');
  assert.equal((await lauf(A.info, new Map([['ergebnis.json', ej({ operation: 'info', info: {} })], ['vorschau.png', png(960, 540)]]))).code, 'unerlaubte_datei');
});

test('abhaengigkeiten: gueltige Verweisliste (auch nicht_unterstuetzt, gekappt), ungueltige Eintraege und Dateien abgelehnt', async () => {
  const ok = await lauf(A.abh, new Map([['ergebnis.json', ej({ operation: 'abhaengigkeiten', abhaengigkeiten: { verweise: [{ art: 'bild', name: 'a', pfad: '//t/a.png' }, { art: 'bild', name: 'u', pfad: '//t/u.<UDIM>.png', nicht_unterstuetzt: 'udim' }], gesamt: 2500, gekappt: true } })]]));
  assert.equal(ok.ok, true);
  assert.equal(ok.abhaengigkeiten.verweise.length, 2);
  assert.equal(ok.abhaengigkeiten.verweise[1].nicht_unterstuetzt, 'udim');
  assert.deepEqual([ok.abhaengigkeiten.gekappt, ok.abhaengigkeiten.gesamt], [true, 2500]);
  const schlecht = (v) => lauf(A.abh, new Map([['ergebnis.json', ej({ operation: 'abhaengigkeiten', abhaengigkeiten: v })]]));
  assert.equal((await schlecht({ verweise: [{ art: 1, name: 'a', pfad: 'x' }] })).code, 'abhaengigkeiten_ungueltig');
  assert.equal((await schlecht({ verweise: 'x' })).code, 'abhaengigkeiten_ungueltig');
  assert.equal((await schlecht({ verweise: Array.from({ length: BLENDER_ERGEBNIS_GRENZEN.verweiseMax + 1 }, () => ({ art: 'bild', name: 'a', pfad: 'x' })) })).code, 'abhaengigkeiten_ungueltig');
  assert.equal((await lauf(A.abh, new Map([['ergebnis.json', ej({ operation: 'abhaengigkeiten', abhaengigkeiten: { verweise: [] } })], ['vorschau.png', png(960, 540)]]))).code, 'unerlaubte_datei');
});

test('export glb: Kennung und Laenge = Dateigroesse; falsche Laenge/Kennung abgelehnt', async () => {
  const e = ej({ operation: 'export' });
  const r = await lauf(X('glb'), new Map([['ergebnis.json', e], ['export.glb', glb(200)]]));
  assert.equal(r.ok, true);
  assert.deepEqual([r.asset.name, r.asset.art, r.asset.mime], ['export.glb', 'export', 'model/gltf-binary']);
  assert.equal((await lauf(X('glb'), new Map([['ergebnis.json', e], ['export.glb', glb(200, 199)]]))).code, 'format_ungueltig');
  assert.equal((await lauf(X('glb'), new Map([['ergebnis.json', e], ['export.glb', Buffer.alloc(200)]]))).code, 'format_ungueltig');
  assert.equal((await lauf(X('glb'), new Map([['ergebnis.json', e], ['export.fbx', fbx()]]))).code, 'unerlaubte_datei');
});

test('export fbx und usd (export.usdc): Kennung; falsche Kennung abgelehnt', async () => {
  const e = ej({ operation: 'export' });
  assert.equal((await lauf(X('fbx'), new Map([['ergebnis.json', e], ['export.fbx', fbx()]]))).ok, true);
  assert.equal((await lauf(X('fbx'), new Map([['ergebnis.json', e], ['export.fbx', Buffer.alloc(80, 3)]]))).code, 'format_ungueltig');
  const u = await lauf(X('usd'), new Map([['ergebnis.json', e], ['export.usdc', usdc()]]));
  assert.equal(u.ok, true);
  assert.equal(u.asset.name, 'export.usdc');
  assert.equal((await lauf(X('usd'), new Map([['ergebnis.json', e], ['export.usdc', Buffer.alloc(80, 3)]]))).code, 'format_ungueltig');
  assert.equal((await lauf(X('usd'), new Map([['ergebnis.json', e], ['export.usd', usdc()]]))).code, 'unerlaubte_datei');
});

test('export obj: ohne NUL-Bytes (auch hinter dem ersten Stueck) ok mit Hinweis; NUL oder .mtl abgelehnt', async () => {
  const e = ej({ operation: 'export' });
  const text = Buffer.from('v 0 0 0\n'.repeat(10));
  const r = await lauf(X('obj'), new Map([['ergebnis.json', e], ['export.obj', text]]));
  assert.equal(r.ok, true);
  assert.match(r.hinweise[0], /ohne Material/);
  const gross = Buffer.alloc(BLENDER_ERGEBNIS_GRENZEN.nulPruefStueck + 10, 0x61);
  assert.equal((await lauf(X('obj'), new Map([['ergebnis.json', e], ['export.obj', gross]]))).ok, true);
  gross[gross.length - 3] = 0;
  assert.equal((await lauf(X('obj'), new Map([['ergebnis.json', e], ['export.obj', gross]]))).code, 'format_ungueltig');
  assert.equal((await lauf(X('obj'), new Map([['ergebnis.json', e], ['export.obj', text], ['export.mtl', Buffer.from('newmtl x')]]))).code, 'unerlaubte_datei');
});

test('export: zu gross nach Metadaten, ohne die Datei zu lesen', async () => {
  const e = ej({ operation: 'export' });
  assert.equal((await lauf(X('glb'), new Map([['ergebnis.json', e], ['export.glb', glb(100)]]), { 'export.glb': 257 * MIB })).code, 'datei_zu_gross');
});
