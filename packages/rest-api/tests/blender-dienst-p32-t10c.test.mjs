/**
 * P32-T10 (c) Plan B (Pruefung ahorn 9b55a662 W4 / 733d4d46 B1-B4): Orchestrierung mit FAKE-Runner, FAKE-Pruefung, FAKE-Ablage, FAKE-Speicher und einer Fake-Datenbank (echter Index-Code, echte Auswahl/Vereinigung).
 * Kein Docker, kein Blender, keine echte Datenbank. Echter Blender-Lauf und Image-Bau bleiben aus (eigenes GO). Lauf erst in der Testphase (gebuendelt), Blender-Satz.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { baueBlenderAuftrag } from '@synapse/core';
import { fuehreBlenderDienstAus, fuehreBlenderPipelineAus, mappeBlenderLaufFehler } from '../dist/services/blender-dienst.js';

const H = (c) => c.repeat(64);
const KEY = 'geheimer-schluessel-';
const AID = randomUUID();
const signalNie = { aborted: false, addEventListener() {}, removeEventListener() {} };
const row = (pfad, c, teil = {}) => ({ file_path: pfad, sha256: H(c), revision: 2, file_size: 10, storage_key: KEY + pfad, storage_kind: 'projekt', ...teil });
const bild = (name) => ({ art: 'bild', name, pfad: '//' + name });
const lib = (name) => ({ art: 'bibliothek', name, pfad: '//' + name });
const auftrag = (operation = 'vorschau', haupt = 'assets/s.blend', teil = {}) => baueBlenderAuftrag({ operation, file_path: haupt, ...teil }, randomUUID());

function aufbau(opt = {}) {
  const tabelle = opt.tabelle ?? [];
  const verweise = opt.verweise ?? {};
  const calls = []; const herkunft = []; const ablagen = []; const speicherAufrufe = []; const z = { aufgeraeumt: 0 };
  const db = {
    query: async (sql, w) => {
      if (sql.includes('starts_with(file_path')) return { rows: tabelle.filter((r) => r.file_path.startsWith(w[1]) && r.file_path !== w[3]) };
      if (sql.startsWith('SELECT file_path')) return { rows: tabelle.filter((r) => w[1].includes(r.file_path.toLowerCase())) };
      if (sql.includes('UPDATE blender_auftraege')) { herkunft.push(w); return { rows: [{ id: 1 }], rowCount: opt.herkunftZeilen ?? 1 }; }
      throw new Error('unerwartete Abfrage: ' + sql.slice(0, 60));
    },
  };
  const standard = () => ({ ok: true, exitCode: 0, dauer_ms: 5, dateien: [], verzeichnis: '/nirgends', stderr: '', abbruch: null, fehler: null, aufraeumen: async () => { z.aufgeraeumt++; } });
  const arten = [];
  const dep = {
    db,
    register: { fuehreAus: async (id, art, fn) => { arten.push([id, art]); return { status: 'fertig', abschluss: await fn(opt.signal ?? signalNie) }; } },
    speicher: {
      readStorageStream: async (adresse, key, offset, groesse) => {
        speicherAufrufe.push({ adresse, key, offset, groesse });
        if (opt.speicherFehler) throw opt.speicherFehler;
        return Readable.from([Buffer.alloc(groesse ?? 0)]);
      },
    },
    fuehreAus: async (a, dateien, o) => {
      calls.push({ operation: a.operation, haupt: a.file_path, dateien: dateien.map((d) => d.pfad), image: o.image, signal: o.signal });
      const basis = standard();
      return opt.lauf ? { ...basis, ...(await opt.lauf(a, dateien, o, calls.length)) } : basis;
    },
    pruefeErgebnis: async (a) => {
      if (a.operation === 'abhaengigkeiten') { const v = verweise[a.file_path] ?? []; return { ok: true, asset: null, info: null, abhaengigkeiten: { verweise: v, gekappt: false, gesamt: v.length }, hinweise: [] }; }
      if (a.operation === 'vorschau') return { ok: true, asset: { name: 'vorschau.png', art: 'vorschau', groesse: 5, sha256: H('f'), mime: 'image/png', breite: 960, hoehe: 540 }, info: null, abhaengigkeiten: null, hinweise: [] };
      if (a.operation === 'export') return { ok: true, asset: { name: 'export.glb', art: 'export', groesse: 7, sha256: H('e'), mime: 'model/gltf-binary' }, info: null, abhaengigkeiten: null, hinweise: [] };
      return { ok: true, asset: null, info: { objekte: 3 }, abhaengigkeiten: null, hinweise: ['ok'] };
    },
    legeAb: async (e) => {
      ablagen.push(e);
      if (opt.ablageFehler) throw opt.ablageFehler;
      return { asset_id: '7', revision: '1', pfad: 'assets/_blender/' + e.auftrag_id + '/' + e.asset.name, ergebnis_id: 'e1', unveraendert: false, versuche: 1 };
    },
    ...(opt.jetzt ? { jetzt: opt.jetzt } : {}),
  };
  const lauf = (a = auftrag(), teil = {}) => fuehreBlenderPipelineAus(dep, { auftrag_id: AID, project: 'p', auftrag: a, version: '5.1.1', knoten: 'server', ...teil }, opt.signal ?? signalNie);
  return { dep, lauf, calls, herkunft, ablagen, speicherAufrufe, arten, z, tabelle };
}

test('Hauptdatei ohne Bibliothek: Teillauf auf der Hauptdatei allein, Hauptlauf mit vereinigter Eingabe, Herkunft, Ablage, schlanke Antwort ohne Storage-Keys', async () => {
  const t = aufbau({ tabelle: [row('assets/s.blend', 'a'), row('assets/t.png', 'b')], verweise: { 'assets/s.blend': [bild('t.png')] } });
  const r = await t.lauf();
  assert.equal(r.ok, true);
  assert.deepEqual(t.calls.map((c) => [c.operation, c.dateien]), [['abhaengigkeiten', ['assets/s.blend']], ['vorschau', ['assets/s.blend', 'assets/t.png']]]);
  assert.equal(t.calls[1].image, 'synapse-blender:5.1.1');
  assert.equal(t.herkunft.length, 1);
  assert.equal(t.herkunft[0][0], AID);
  assert.equal(t.herkunft[0][2], '5.1.1');
  assert.equal(t.herkunft[0][3], 'server');
  assert.deepEqual(JSON.parse(t.herkunft[0][4]), { 'assets/s.blend': 2, 'assets/t.png': 2 });
  assert.equal(t.ablagen.length, 1);
  assert.equal(t.ablagen[0].herkunft.quelle_manifest_hash, r.ergebnis.herkunft.manifest_hash);
  assert.equal(r.ergebnis.ergebnis.pfad, 'assets/_blender/' + AID + '/vorschau.png');
  assert.equal(r.ergebnis.eingabe.dateien, 2);
  assert.equal(r.ergebnis.eingabe.bibliotheken_gekappt, null);
  assert.equal(JSON.stringify(r).includes('geheimer'), false);
  assert.equal(t.z.aufgeraeumt, 2);
});

test('Platz: vorschau belegt render, alles andere bearbeitung', async () => {
  const t = aufbau({ tabelle: [row('assets/s.blend', 'a')] });
  await fuehreBlenderDienstAus(t.dep, { auftrag_id: AID, project: 'p', auftrag: auftrag('vorschau'), version: '5.1.1', knoten: 'server' });
  await fuehreBlenderDienstAus(t.dep, { auftrag_id: AID, project: 'p', auftrag: auftrag('info'), version: '5.1.1', knoten: 'server' });
  await fuehreBlenderDienstAus(t.dep, { auftrag_id: AID, project: 'p', auftrag: auftrag('export', 'assets/s.blend', { format: 'glb' }), version: '5.1.1', knoten: 'server' });
  assert.deepEqual(t.arten.map((x) => x[1]), ['render', 'bearbeitung', 'bearbeitung']);
});

test('Bibliothek in Bibliothek (Tiefe 2), Kreis und Duplikat: jede Datei einmal, ein Teillauf je Bibliothek', async () => {
  const t = aufbau({
    tabelle: [row('assets/s.blend', 'a'), row('assets/l1.blend', 'b'), row('assets/l2.blend', 'c'), row('assets/t.png', 'd')],
    verweise: { 'assets/s.blend': [lib('l1.blend'), bild('t.png')], 'assets/l1.blend': [lib('l2.blend'), bild('t.png')], 'assets/l2.blend': [lib('s.blend'), bild('t.png')] },
  });
  const r = await t.lauf();
  assert.equal(r.ok, true);
  assert.deepEqual(t.calls.map((c) => [c.operation, c.haupt]), [['abhaengigkeiten', 'assets/s.blend'], ['abhaengigkeiten', 'assets/l1.blend'], ['abhaengigkeiten', 'assets/l2.blend'], ['vorschau', 'assets/s.blend']]);
  for (const c of t.calls.slice(0, 3)) assert.equal(c.dateien.length, 1);
  assert.deepEqual([...t.calls[3].dateien].sort(), ['assets/l1.blend', 'assets/l2.blend', 'assets/s.blend', 'assets/t.png']);
  assert.equal(t.calls[3].dateien[0], 'assets/s.blend');
  assert.equal(r.ergebnis.eingabe.teillaeufe, 3);
  assert.equal(r.ergebnis.eingabe.bibliotheken_gekappt, null);
});

test('Widerspruch: gleicher Pfad, anderer Inhalt in zwei Teilen -> eingabe_widerspruch, kein Hauptlauf', async () => {
  const tabelle = [row('assets/s.blend', 'a'), row('assets/l.blend', 'b'), row('assets/t.png', 'c')];
  const t = aufbau({
    tabelle, verweise: { 'assets/s.blend': [lib('l.blend'), bild('t.png')], 'assets/l.blend': [bild('t.png')] },
    // D2 t333: der Widerspruch entsteht, wenn sich die Textur ZWISCHEN den Index-Lesungen der beiden Teile aendert: waehrend des Teillaufs der Bibliothek (ihr Index wird danach geladen).
    lauf: (a) => { if (a.file_path === 'assets/l.blend') tabelle.find((x) => x.file_path === 'assets/t.png').sha256 = H('d'); return {}; },
  });
  const r = await t.lauf();
  assert.equal(r.ok, false);
  assert.equal(r.fehler_code, 'eingabe_widerspruch');
  assert.equal(t.calls.some((c) => c.operation === 'vorschau'), false);
});

test('Obergrenzen: Laeufe (6), Tiefe (3), Zeit (150 s) werden sichtbar gekappt, die Eingabe ist dann unvollstaendig', async () => {
  const viele = Array.from({ length: 7 }, (_, i) => 'l' + String(i + 1) + '.blend');
  const f = aufbau({ tabelle: [row('assets/s.blend', 'a'), ...viele.map((n, i) => row('assets/' + n, String(i + 1)))], verweise: { 'assets/s.blend': viele.map(lib) } });
  const rf = await f.lauf();
  assert.equal(rf.ok, true);
  assert.equal(f.calls.filter((c) => c.operation === 'abhaengigkeiten').length, 6);
  assert.equal(rf.ergebnis.eingabe.bibliotheken_gekappt.grund, 'laeufe');
  assert.ok(rf.ergebnis.hinweise.some((h) => h.includes('unvollstaendig')));
  const kette = { 'assets/s.blend': [lib('k1.blend')], 'assets/k1.blend': [lib('k2.blend')], 'assets/k2.blend': [lib('k3.blend')], 'assets/k3.blend': [lib('k4.blend')] };
  const tab = [row('assets/s.blend', 'a'), row('assets/k1.blend', 'b'), row('assets/k2.blend', 'c'), row('assets/k3.blend', 'd'), row('assets/k4.blend', 'e')];
  const tf = aufbau({ tabelle: tab, verweise: kette });
  const rt = await tf.lauf();
  assert.equal(tf.calls.filter((c) => c.operation === 'abhaengigkeiten').length, 4);
  assert.equal(rt.ergebnis.eingabe.bibliotheken_gekappt.grund, 'tiefe');
  let zeit = 0;
  const z = aufbau({ tabelle: [row('assets/s.blend', 'a'), row('assets/l1.blend', 'b')], verweise: { 'assets/s.blend': [lib('l1.blend')] }, jetzt: () => { zeit += 100000; return zeit; } });
  const rz = await z.lauf();
  assert.equal(z.calls.filter((c) => c.operation === 'abhaengigkeiten').length, 1);
  assert.equal(rz.ergebnis.eingabe.bibliotheken_gekappt.grund, 'zeit');
});

test('Abbruch zwischen den Laeufen: kein weiterer Lauf, keine Herkunft, keine Ablage', async () => {
  const ac = new AbortController();
  const t = aufbau({
    tabelle: [row('assets/s.blend', 'a'), row('assets/l.blend', 'b')], verweise: { 'assets/s.blend': [lib('l.blend')] }, signal: ac.signal,
    lauf: (a, d, o, n) => { if (n === 1) ac.abort(); return {}; },
  });
  const r = await t.lauf();
  assert.equal(r.ok, false);
  assert.equal(r.fehler_code, 'abgebrochen');
  assert.equal(t.calls.length, 1);
  assert.equal(t.herkunft.length, 0);
  assert.equal(t.ablagen.length, 0);
});

test('Abbruch waehrend des Hauptlaufs: keine Ablage; das Signal geht an den Runner', async () => {
  const ac = new AbortController();
  const t = aufbau({ tabelle: [row('assets/s.blend', 'a')], signal: ac.signal, lauf: (a) => { if (a.operation === 'vorschau') ac.abort(); return {}; } });
  const r = await t.lauf();
  assert.equal(r.fehler_code, 'abgebrochen');
  assert.equal(t.ablagen.length, 0);
  assert.equal(t.calls.every((c) => c.signal === ac.signal), true);
});

test('Ablage-Fehler -> fehler_code ablage_<code>; info legt nichts ab und liefert die Info', async () => {
  const t = aufbau({ tabelle: [row('assets/s.blend', 'a')], ablageFehler: Object.assign(new Error('Datei liegt schon da'), { code: 'ergebnis_schon_vorhanden' }) });
  const r = await t.lauf();
  assert.equal(r.ok, false);
  assert.equal(r.fehler_code, 'ablage_ergebnis_schon_vorhanden');
  const i = aufbau({ tabelle: [row('assets/s.blend', 'a')] });
  const ri = await i.lauf(auftrag('info'));
  assert.equal(ri.ok, true);
  assert.equal(i.ablagen.length, 0);
  assert.deepEqual(ri.ergebnis.info, { objekte: 3 });
  assert.equal(ri.ergebnis.ergebnis, undefined);
});

test('B1: ohne internen Speicherzugriff scheitert der GANZE Auftrag (kein Hauptlauf), die Herkunft steht trotzdem', async () => {
  const t = aufbau({ tabelle: [row('assets/s.blend', 'a'), row('assets/t.png', 'b', { storage_key: null, storage_kind: null })], verweise: { 'assets/s.blend': [bild('t.png')] } });
  const r = await t.lauf();
  assert.equal(r.ok, false);
  assert.equal(r.fehler_code, 'speicher_fehlt');
  assert.equal(t.calls.some((c) => c.operation === 'vorschau'), false);
  assert.equal(t.herkunft.length, 1);
  const h = aufbau({ tabelle: [row('assets/s.blend', 'a', { storage_key: null })] });
  assert.equal((await h.lauf()).fehler_code, 'speicher_fehlt');
});

test('B2: sha256_abweichend/groesse_abweichend -> eingabe_veraltet; weitere Zuordnungen', async () => {
  const t = aufbau({
    tabelle: [row('assets/s.blend', 'a'), row('assets/t.png', 'b')], verweise: { 'assets/s.blend': [bild('t.png')] },
    lauf: (a) => (a.operation === 'vorschau' ? { ok: false, fehler: 'eingabe: sha256_abweichend: Datei weicht in der Pruefsumme vom Index ab: assets/t.png' } : {}),
  });
  const r = await t.lauf();
  assert.equal(r.fehler_code, 'eingabe_veraltet');
  assert.equal(t.herkunft.length, 1);
  assert.equal(JSON.parse(t.herkunft[0][4])['assets/t.png'], 2);
  assert.equal(mappeBlenderLaufFehler({ fehler: 'eingabe: groesse_abweichend: x', abbruch: null }).code, 'eingabe_veraltet');
  assert.equal(mappeBlenderLaufFehler({ fehler: 'eingabe: lesen_fehlgeschlagen: x', abbruch: null }).code, 'eingabe_nicht_lesbar');
  assert.equal(mappeBlenderLaufFehler({ fehler: 'abgebrochen: zeit', abbruch: 'zeit' }).code, 'zeitlimit');
  assert.equal(mappeBlenderLaufFehler({ fehler: 'abgebrochen: abbruch', abbruch: 'abbruch' }).code, 'abgebrochen');
  assert.equal(mappeBlenderLaufFehler({ fehler: 'blender_exit_2', abbruch: null }).code, 'blender_exit_2');
  assert.equal(mappeBlenderLaufFehler({ fehler: 'container: kaputt', abbruch: null }).code, 'lauf_fehler');
});

test('B3/F1: readStorageStream mit Index-Schluessel, Bereich 0..Groesse; Oeffnungsfehler nur mit Code; Fehlertexte ohne Storage-Key', async () => {
  let gefangen = null;
  const t = aufbau({
    tabelle: [row('assets/s.blend', 'a')], speicherFehler: Object.assign(new Error('ENOENT /srv/share/' + KEY + 'assets/s.blend'), { code: 'ENOENT' }),
    lauf: async (a, dateien) => {
      if (a.operation === 'abhaengigkeiten') return {};
      try { await dateien[0].oeffne(); } catch (e) { gefangen = e; }
      return { ok: false, fehler: 'container: boom ' + KEY + 'assets/s.blend', dateien: [] };
    },
  });
  const r = await t.lauf();
  assert.equal(gefangen.code, 'lesen_fehlgeschlagen');
  assert.equal(gefangen.message.includes('geheimer'), false);
  assert.equal(gefangen.message.includes('/srv'), false);
  assert.equal(r.fehler_code, 'lauf_fehler');
  assert.equal(JSON.stringify(r).includes('geheimer'), false);
  assert.deepEqual(t.speicherAufrufe[0], { adresse: { bereich: 'projekt', ziel_ref: 'p', storage_kind: 'projekt', logischer_pfad: 'assets/s.blend' }, key: KEY + 'assets/s.blend', offset: 0, groesse: 10 });
});

test('F3: ton/film/cache/volumen kommen nicht in die Eingabe und zaehlen als nicht_unterstuetzt', async () => {
  const t = aufbau({ tabelle: [row('assets/s.blend', 'a'), row('assets/t.png', 'b'), row('assets/a.wav', 'c')], verweise: { 'assets/s.blend': [bild('t.png'), { art: 'ton', name: 'a.wav', pfad: '//a.wav' }] } });
  const r = await t.lauf();
  assert.equal(r.ok, true);
  assert.deepEqual([...t.calls[1].dateien].sort(), ['assets/s.blend', 'assets/t.png']);
  assert.equal(r.ergebnis.eingabe.nicht_unterstuetzt_gesamt, 1);
});

test('Auftrag nicht mehr aktiv (Herkunft false) -> abgebrochen, kein Hauptlauf; Ordnerformat (.glb) ohne Teillauf', async () => {
  const n = aufbau({ tabelle: [row('assets/s.blend', 'a')], herkunftZeilen: 0 });
  const rn = await n.lauf();
  assert.equal(rn.fehler_code, 'abgebrochen');
  assert.equal(n.calls.some((c) => c.operation === 'vorschau'), false);
  const o = aufbau({ tabelle: [row('assets/m/modell.glb', 'a'), row('assets/m/tex.png', 'b')] });
  const ro = await o.lauf(auftrag('export', 'assets/m/modell.glb', { format: 'glb' }), {});
  assert.equal(ro.ok, true);
  assert.deepEqual(o.calls.map((c) => c.operation), ['export']);
  assert.deepEqual([...o.calls[0].dateien].sort(), ['assets/m/modell.glb', 'assets/m/tex.png']);
  assert.equal(o.calls[0].dateien[0], 'assets/m/modell.glb');
});

test('K1: kein Rohtext und kein Serverpfad in Fehlern; Fehler ausserhalb der Ablage heissen intern_<code>', async () => {
  const t = aufbau({
    tabelle: [row('assets/s.blend', 'a')],
    lauf: (a) => (a.operation === 'vorschau' ? { ok: false, fehler: 'container: ENOENT /var/tmp/blender-x/ausgabe/y.png C:\\Daten\\x' } : {}),
  });
  const r = await t.lauf();
  assert.equal(r.fehler_code, 'lauf_fehler');
  assert.equal(r.fehler_text, 'Der Lauf ist fehlgeschlagen (container).');
  assert.equal(mappeBlenderLaufFehler({ fehler: 'etwas /srv/geheim/x', abbruch: null }).text, 'Der Lauf ist fehlgeschlagen (unbekannt).');
  const i = aufbau({ tabelle: [row('assets/s.blend', 'a')] });
  i.dep.ladeIndex = async () => { throw Object.assign(new Error('read ECONNRESET /srv/db/socket'), { code: 'ECONNRESET' }); };
  const ri = await i.lauf();
  assert.equal(ri.fehler_code, 'intern_ECONNRESET');
  assert.equal(ri.fehler_text, 'Interner Fehler (ECONNRESET).');
  assert.equal(ri.fehler_text.includes('/srv'), false);
});
