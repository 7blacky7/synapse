/**
 * P32-T10 (c) Schritt A (Pruefung ahorn 9b55a662 F1a/F2/F3/W4): reine Bausteine der Orchestrierung. Kein Docker, kein Blender, keine Datenbank (der Index laeuft gegen eine Fake-Abfrage).
 * Lauf erst in der Testphase (gebuendelt), node packages/core/tests/blender-eingabe-orchestrierung-p32-t10c.test.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';

const E = await import(new URL('../dist/services/blender-eingabe.js', import.meta.url).href);
const I = await import(new URL('../dist/services/blender-eingabe-index.js', import.meta.url).href);

const H = (c) => c.repeat(64);
const ein = (pfad, c, groesse = 10) => ({ pfad, sha256: H(c), groesse });
const index = (...l) => new Map(l.map((e) => [e.pfad, e]));
const wahl = (haupt, verweise, ...eintraege) => { const w = E.waehleBlenderEingabe({ haupt, verweise, index: index(...eintraege) }); assert.equal(w.ok, true); return w; };

test('Grenzen der Orchestrierung: 6 Laeufe, 150 s, Tiefe 3', () => {
  assert.deepEqual({ ...E.BLENDER_ORCHESTRIERUNG_GRENZEN }, { laeufeMax: 6, vorlaufMs: 150000, tiefeMax: 3 });
  assert.deepEqual([...E.BLENDER_EINGABE_ARTEN], ['bild', 'bibliothek', 'schrift']);
});

test('F3: ton/film/cache/volumen werden nicht_unterstuetzt, bild/bibliothek/schrift bleiben', () => {
  const roh = [
    { art: 'bild', pfad: '//t.png' }, { art: 'bibliothek', pfad: '//l.blend' }, { art: 'schrift', pfad: '//f.ttf' },
    { art: 'ton', pfad: '//a.wav' }, { art: 'film', pfad: '//m.mp4' }, { art: 'cache', pfad: '//c.abc' }, { art: 'volumen', pfad: '//v.vdb' },
    { art: 'bild', pfad: '//s.png', nicht_unterstuetzt: 'udim' }, '//roh.png',
  ];
  const g = E.filtereBlenderVerweisArten(roh);
  assert.deepEqual(g.slice(0, 3), roh.slice(0, 3));
  assert.deepEqual(g[3], { pfad: '//a.wav', nicht_unterstuetzt: 'art_ton' });
  assert.equal(g[7], roh[7]);
  assert.equal(g[8], roh[8]);
  const w = wahl('assets/s.blend', g, ein('assets/s.blend', 'a'), ein('assets/t.png', 'b'), ein('assets/l.blend', 'c'), ein('assets/f.ttf', 'd'), ein('assets/a.wav', 'e'), ein('assets/m.mp4', 'f'));
  assert.equal(w.nicht_unterstuetzt_gesamt, 5);
  assert.deepEqual(w.nicht_unterstuetzt.map((x) => x.grund).sort(), ['art_cache', 'art_film', 'art_ton', 'art_volumen', 'udim']);
  assert.deepEqual(w.eingabe.map((x) => x.pfad).sort(), ['assets/f.ttf', 'assets/l.blend', 'assets/s.blend', 'assets/t.png']);
});

test('Bibliotheken: relativ aufgeloest, ohne Absolutes/URL/Doppelte/nicht_unterstuetzt', () => {
  const p = E.blenderBibliotheksPfade('assets/a/szene.blend', [
    { art: 'bibliothek', pfad: '//../lib/b.blend' }, { art: 'bild', pfad: '//t.png' }, { art: 'bibliothek', pfad: 'C:/x.blend' },
    { art: 'bibliothek', pfad: '//../lib/b.blend' }, { art: 'bibliothek', pfad: '//l2.blend', nicht_unterstuetzt: 'folge' }, { art: 'bibliothek', pfad: '//../../../aussen.blend' }, 42,
  ]);
  assert.deepEqual(p, ['assets/lib/b.blend']);
});

test('S2: Vereinigung: einmal je Datei, Hauptdatei vorn, Hash ueber die vereinigte Liste, fehlend vereinigt', () => {
  const w0 = wahl('assets/s.blend', [{ art: 'bibliothek', pfad: '//l.blend' }, { art: 'bild', pfad: '//t.png' }], ein('assets/s.blend', 'a'), ein('assets/l.blend', 'b'), ein('assets/t.png', 'c'));
  const w1 = wahl('assets/l.blend', [{ art: 'bild', pfad: '//t.png' }, { art: 'bild', pfad: '//x.png' }], ein('assets/l.blend', 'b'), ein('assets/t.png', 'c'));
  const m = E.vereinigeBlenderEingaben('assets/s.blend', [w0, w1]);
  assert.equal(m.ok, true);
  assert.deepEqual(m.eingabe.map((x) => x.pfad), ['assets/s.blend', 'assets/l.blend', 'assets/t.png']);
  assert.equal(m.manifest_hash, E.blenderManifestHash(m.eingabe.map((x) => ({ pfad: x.pfad, sha256: x.sha256, groesse: x.groesse }))));
  assert.equal(m.summe_bytes, 30);
  assert.deepEqual(m.fehlend, [{ pfad: 'assets/x.png', grund: 'nicht_im_index' }]);
  assert.equal(m.fehlend_gesamt, 1);
  assert.equal(m.verweise_gekappt, false);
  // die Eintraege bleiben dieselben Objekte (interner Speicherzugriff haengt daran)
  assert.equal(m.eingabe[0], w0.eingabe[0]);
});

test('S2: eine Datei, die im Hauptteil fehlt, aber ein anderer Teil liefert, gilt nicht mehr als fehlend', () => {
  const w0 = wahl('assets/s.blend', [{ art: 'bild', pfad: '//t.png' }, { art: 'bibliothek', pfad: '//l.blend' }], ein('assets/s.blend', 'a'), ein('assets/l.blend', 'b'));
  const w1 = { ...wahl('assets/l.blend', [], ein('assets/l.blend', 'b')), eingabe: [ein('assets/l.blend', 'b'), ein('assets/t.png', 'c')] };
  const m = E.vereinigeBlenderEingaben('assets/s.blend', [w0, w1]);
  assert.equal(m.ok, true);
  assert.equal(m.fehlend_gesamt, 0);
  assert.deepEqual(m.fehlend, []);
});

test('S2: gleicher Pfad, andere sha256 -> eingabe_widerspruch; andere Groesse ebenso', () => {
  const w0 = wahl('assets/s.blend', [{ art: 'bild', pfad: '//t.png' }], ein('assets/s.blend', 'a'), ein('assets/t.png', 'c'));
  const w1 = wahl('assets/l.blend', [{ art: 'bild', pfad: '//t.png' }], ein('assets/l.blend', 'b'), ein('assets/t.png', 'd'));
  const r = E.vereinigeBlenderEingaben('assets/s.blend', [w0, w1]);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'eingabe_widerspruch');
  const w2 = wahl('assets/l.blend', [{ art: 'bild', pfad: '//t.png' }], ein('assets/l.blend', 'b'), ein('assets/t.png', 'c', 11));
  assert.equal(E.vereinigeBlenderEingaben('assets/s.blend', [w0, w2]).code, 'eingabe_widerspruch');
});

test('S2: Hauptdatei muss vorn in der ersten Eingabe stehen; leere Liste -> hauptdatei_fehlt', () => {
  const w0 = wahl('assets/s.blend', [], ein('assets/s.blend', 'a'));
  assert.equal(E.vereinigeBlenderEingaben('assets/s.blend', []).code, 'hauptdatei_fehlt');
  assert.equal(E.vereinigeBlenderEingaben('assets/andere.blend', [w0]).code, 'hauptdatei_fehlt');
  assert.equal(E.vereinigeBlenderEingaben('../x.blend', [w0]).code, 'hauptdatei_fehlt');
});

test('S2: Grenzen gelten fuer die GESAMTE Eingabe (Bytes und Dateizahl)', () => {
  const MIB = 1024 * 1024;
  const w0 = wahl('assets/s.blend', [{ art: 'bild', pfad: '//g1.png' }], ein('assets/s.blend', 'a'), ein('assets/g1.png', 'b', 300 * MIB));
  const w1 = wahl('assets/l.blend', [{ art: 'bild', pfad: '//g2.png' }], ein('assets/l.blend', 'c'), ein('assets/g2.png', 'd', 300 * MIB));
  assert.equal(E.vereinigeBlenderEingaben('assets/s.blend', [w0, w1]).code, 'eingabe_zu_gross');
  const viele = (pre) => Array.from({ length: 300 }, (_, i) => ein('assets/' + pre + String(i) + '.png', 'e'));
  const v0 = wahl('assets/s.blend', viele('a').map((e) => ({ art: 'bild', pfad: '//' + e.pfad.slice(7) })), ein('assets/s.blend', 'a'), ...viele('a'));
  const v1 = wahl('assets/l.blend', viele('b').map((e) => ({ art: 'bild', pfad: '//' + e.pfad.slice(7) })), ein('assets/l.blend', 'c'), ...viele('b'));
  assert.equal(E.vereinigeBlenderEingaben('assets/s.blend', [v0, v1]).code, 'zu_viele_dateien');
});

test('S2: Listen werden gekuerzt, die Gesamtzahl bleibt eine obere Schranke; verweise_gekappt ist ein ODER', () => {
  const viele = Array.from({ length: 25 }, (_, i) => ({ art: 'bild', pfad: '//fehlt' + String(i) + '.png' }));
  const w0 = wahl('assets/s.blend', viele, ein('assets/s.blend', 'a'));
  const w1 = { ...wahl('assets/l.blend', [], ein('assets/l.blend', 'b')), verweise_gekappt: true };
  const m = E.vereinigeBlenderEingaben('assets/s.blend', [w0, w1]);
  assert.equal(m.ok, true);
  assert.equal(m.fehlend.length, 20);
  assert.equal(m.fehlend_gesamt, 25);
  assert.equal(m.verweise_gekappt, true);
});

test('F1a: der Index liest storage_key/storage_kind nur intern und nur fertige, nicht vorbereitete Dateien; nichts davon im JSON', async () => {
  const sqls = [];
  const db = { query: async (sql, werte) => { sqls.push(sql); void werte; return { rows: [{ file_path: 'assets/s.blend', sha256: H('a'), revision: 3, file_size: 10, storage_key: 'schluessel-1', storage_kind: 'projekt' }, { file_path: 'assets/t.png', sha256: H('b'), revision: 1, file_size: 5, storage_key: null, storage_kind: null }] }; } };
  const m = await I.ladeBlenderIndex(db, 'p', ['assets/s.blend', 'assets/t.png']);
  const s = m.get('assets/s.blend');
  assert.deepEqual(I.speicherVon(s), { storage_key: 'schluessel-1', storage_kind: 'projekt' });
  assert.equal(I.speicherVon(m.get('assets/t.png')), null);
  assert.equal(JSON.stringify([...m.values()]).includes('schluessel'), false);
  assert.equal(JSON.stringify([...m.values()]).includes('storage'), false);
  assert.deepEqual({ ...s }, { pfad: 'assets/s.blend', sha256: H('a'), groesse: 10, revision: 3 });
  const o = await I.ladeBlenderOrdner(db, 'p', 'assets/s.blend');
  assert.ok(o.length >= 1);
  assert.equal(sqls.length, 3);
  for (const q of sqls) {
    assert.match(q, /storage_key, storage_kind/);
    assert.match(q, /prepared_upload_id IS NULL/);
    assert.match(q, /storage_status = 'ready'/);
    assert.match(q, /deleted_at IS NULL/);
  }
});
