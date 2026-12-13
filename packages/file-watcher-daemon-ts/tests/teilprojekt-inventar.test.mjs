/**
 * P22-T357 V1–V4 (d63bb859). teilprojekt-inventar.ts, Ablage, Inventar,
 * Wurzelprüfung und Entfernen. Nur temporäre Testordner, keine DB oder Browser.
 */
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {createHash} from 'node:crypto';
import {lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import {hostname, tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {entferneTeilprojektAuszug, legeTeilprojektAuszugAb, listeTeilprojektAuszuege, pruefeTeilprojektWurzel} from '../dist/teilprojekt-inventar.js';

const auswahl = {projekt: 'fixture-projekt', auszug_id: 'fa65baa6-84d2-48b0-9d0d-136b363c5494'};
const datei = (pfad, text) => ({
  pfad, groesse: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex'),
});

async function fixture(t) {
  const tmp = await mkdtemp(path.join(tmpdir(), 'teilprojekt-inventar-'));
  t.after(() => rm(tmp, {recursive: true, force: true}));
  const wurzel = path.join(tmp, 'synapse-teile');
  const dateien = [datei('compiler/check.ts', 'PG'), datei('lib/index.ts', 'PG')];
  const ablage = {wurzel, ...auswahl, ueberwachtePfade: [], dateien, liesBytes: async () => Buffer.from('PG')};
  return {tmp, wurzel, ablage};
}

test('Teilprojekt zieht Inhalte atomar ein, zeigt Änderungen und entfernt nur die gewählte Gruppe', async t => {
  const {wurzel, ablage} = await fixture(t);
  const {pfad} = await legeTeilprojektAuszugAb(ablage);
  assert.equal(await readFile(path.join(pfad, 'compiler/check.ts'), 'utf8'), 'PG');

  await writeFile(path.join(pfad, 'compiler/check.ts'), 'XX');
  await writeFile(path.join(pfad, 'compiler/artefakt'), 'bau');
  const inventar = await listeTeilprojektAuszuege(wurzel);
  assert.equal(inventar.auszuege.length, 1);
  assert.equal(inventar.auszuege[0].bytes, 7);
  assert.equal(inventar.auszuege[0].gruppen.compiler.bytes, 5);
  assert.equal(inventar.fehler.length, 0);

  const gruppe = {...auswahl, gruppe: 'compiler'};
  const vorschau = await entferneTeilprojektAuszug(wurzel, gruppe);
  assert.equal(vorschau.entfernt, false);
  assert.deepEqual(vorschau.veraenderte_dateien, [{pfad: 'compiler/check.ts', status: 'geaendert'}]);
  assert.deepEqual(vorschau.hinzugefuegte_dateien, ['compiler/artefakt']);
  await writeFile(path.join(pfad, 'compiler/neues-artefakt'), 'neu');
  await assert.rejects(entferneTeilprojektAuszug(wurzel, gruppe, vorschau.bestaetigung), /vorschau_veraltet/);
  const frisch = await entferneTeilprojektAuszug(wurzel, gruppe);
  assert.equal((await entferneTeilprojektAuszug(wurzel, gruppe, frisch.bestaetigung)).entfernt, true);
  await assert.rejects(lstat(path.join(pfad, 'compiler')), {code: 'ENOENT'});
  assert.equal(await readFile(path.join(pfad, 'lib/index.ts'), 'utf8'), 'PG');

  const ganz = await entferneTeilprojektAuszug(wurzel, auswahl);
  assert.equal((await entferneTeilprojektAuszug(wurzel, auswahl, ganz.bestaetigung)).entfernt, true);
  assert.equal((await listeTeilprojektAuszuege(wurzel)).auszuege.length, 0);
});

// 4b0d7498: Kein PG-Download, wenn die kleinen Dateien und das Inventar
// zusammen mehr Blöcke benötigen als dem lokalen Nutzer zur Verfügung stehen.
test('P22-T357 teilprojekt-inventar.ts Platz vor Abruf und Herkunft der Testkopie', async t => {
  const {wurzel, ablage} = await fixture(t);
  const label = 'P22-T357 teilprojekt-inventar.ts ' + auswahl.auszug_id;
  let abrufe = 0;
  const platz = t.mock.method(fs, 'statfs', async () => ({bavail: 2n, bsize: 4096n}));
  syncBuiltinESMExports();
  try {
    assert.equal((await listeTeilprojektAuszuege(wurzel)).freie_bytes, 8192, label + ' verfügbar');
    await assert.rejects(legeTeilprojektAuszugAb({...ablage, liesBytes: async () => {
      abrufe++; return Buffer.from('PG');
    }}), /teilprojekt_platz_fehlt: benoetigt=12288 frei=8192/, label);
    assert.equal(abrufe, 0, label + ' Abrufe bei Platzmangel');
    assert.deepEqual(await readdir(path.join(wurzel, auswahl.projekt)), [], label + ' keine Reste');
  } finally { platz.mock.restore(); syncBuiltinESMExports(); }
  const {pfad} = await legeTeilprojektAuszugAb(ablage);
  const [vorher] = (await listeTeilprojektAuszuege(wurzel)).auszuege;
  assert.equal(vorher.quellbytes, 4, label + ' Quellbytes');
  assert.equal(vorher.dateianzahl, 2, label + ' Dateizahl');
  assert.match(vorher.manifest_sha256, /^[0-9a-f]{64}$/, label + ' Manifest-Hash');
  await writeFile(path.join(pfad, 'compiler/check.ts'), 'lokal');
  const [nachher] = (await listeTeilprojektAuszuege(wurzel)).auszuege;
  assert.equal(nachher.manifest_sha256, vorher.manifest_sha256, label + ' Quellstand bleibt stabil');
  assert.equal(nachher.bytes, 7, label + ' aktueller lokaler Umfang');
});

// V1/V4: Der Lesecallback läuft bei bereits aktiver Ablage.
test('P22-T357 teilprojekt-inventar.ts sperrt aktive Ablage und schützt vorhandenen Auszug', async t => {
  const {wurzel, ablage} = await fixture(t);
  const {pfad} = await legeTeilprojektAuszugAb({...ablage, liesBytes: async () => {
    const {reste} = await listeTeilprojektAuszuege(wurzel);
    assert.deepEqual(reste.map(r => [r.auszug_id, r.status]), [[auswahl.auszug_id, 'belegt']]);
    await assert.rejects(entferneTeilprojektAuszug(wurzel, {...auswahl, rest: reste[0].name}), /auszug_belegt/);
    await assert.rejects(legeTeilprojektAuszugAb(ablage), /auszug_belegt/);
    return Buffer.from('PG');
  }});
  await assert.rejects(legeTeilprojektAuszugAb(ablage), /auszug_existiert/);
  assert.equal(await readFile(path.join(pfad, 'compiler/check.ts'), 'utf8'), 'PG');
  assert.match((await entferneTeilprojektAuszug(wurzel, auswahl)).hinweis, /Tests und Installationen/);
});

// V1: Abbruch vor dem Umbenennen bzw. mitten im Löschen mit Zuordnungsbeleg.
test('P22-T357 teilprojekt-inventar.ts bereinigt nur den bestätigten Rest, Altbestand bleibt', async t => {
  const {wurzel, ablage} = await fixture(t);
  const {pfad} = await legeTeilprojektAuszugAb(ablage);
  const projekt = path.join(wurzel, auswahl.projekt);
  const alt = '.auszug-Abc123';
  await mkdir(path.join(projekt, alt));
  await assert.rejects(entferneTeilprojektAuszug(wurzel, {...auswahl, rest: alt}), /ohne_zuordnung/);
  assert.equal((await listeTeilprojektAuszuege(wurzel)).fehler[0].name, alt);
  for (const art of ['auszug', 'entfernt']) {
    const rest = '.' + art + '-' + auswahl.auszug_id + '-Abc123';
    const ordner = path.join(projekt, rest);
    const beleg = createHash('sha256').update(JSON.stringify([hostname(), auswahl.projekt, rest])).digest('hex');
    await mkdir(ordner, {mode: 0o700});
    await mkdir(path.join(ordner, '.zuordnung-' + beleg), {mode: 0o700});
    await mkdir(path.join(ordner, 'daten'));
    const ziel = {...auswahl, rest};
    const inventar = await listeTeilprojektAuszuege(wurzel);
    assert.deepEqual(inventar.reste.map(r => [r.name, r.status]), [[rest, 'bereinigung_offen']]);
    const v = await entferneTeilprojektAuszug(wurzel, ziel);
    await writeFile(path.join(ordner, 'daten', 'nachtrag'), 'neu');
    await assert.rejects(entferneTeilprojektAuszug(wurzel, ziel, v.bestaetigung), /vorschau_veraltet/);
    const frisch = await entferneTeilprojektAuszug(wurzel, ziel);
    assert.equal(frisch.bytes, 3);
    await entferneTeilprojektAuszug(wurzel, ziel, frisch.bestaetigung);
    await assert.rejects(lstat(ordner), {code: 'ENOENT'});
  }
  assert.ok((await lstat(path.join(projekt, alt))).isDirectory());
  assert.equal(await readFile(path.join(pfad, 'lib/index.ts'), 'utf8'), 'PG');
});

test('Überwachte Wurzel, ungültiges Inventar, Traversal und defekte Bytes werden abgelehnt', async t => {
  const {tmp, wurzel, ablage} = await fixture(t);
  await assert.rejects(legeTeilprojektAuszugAb({...ablage, ueberwachtePfade: [tmp]}), /wurzel_ueberwacht/);
  await assert.rejects(pruefeTeilprojektWurzel(wurzel, [path.join(wurzel, 'eingetragen')]), /wurzel_ueberwacht/);
  await assert.rejects(legeTeilprojektAuszugAb({...ablage, dateien: [datei('../aussen', 'PG')]}), /inventar_ungueltig/);
  await assert.rejects(legeTeilprojektAuszugAb({...ablage, liesBytes: async p => Buffer.from(p.startsWith('lib') ? 'XX' : 'PG')}), /quellstand_veraltet/);
  assert.deepEqual(await readdir(path.join(wurzel, auswahl.projekt)), []);

  const ordner = path.join(wurzel, auswahl.projekt, auswahl.auszug_id);
  await mkdir(ordner);
  await writeFile(path.join(ordner, 'inventar.json'), JSON.stringify({...auswahl, version: 1, dateien: []}));
  await assert.rejects(entferneTeilprojektAuszug(wurzel, auswahl), /inventar_ungueltig/);
  assert.equal((await listeTeilprojektAuszuege(wurzel)).auszuege.length, 0);
});

test('P22-T357 teilprojekt-inventar.ts V2: defekter Projektlink und Workspace über Alias', {skip: process.platform === 'win32'}, async t => {
  const {tmp, wurzel, ablage} = await fixture(t);
  const defekt = path.join(tmp, 'defekt');
  await symlink(path.join(tmp, 'fehlt'), defekt);
  await assert.rejects(legeTeilprojektAuszugAb({...ablage, ueberwachtePfade: [defekt]}),
    {message: 'teilprojekt_wurzel_nicht_pruefbar: ' + defekt});
  const alias = path.join(tmp, 'alias');
  const workspace = path.join(tmp, 'workspace');
  await mkdir(workspace);
  await symlink(workspace, alias);
  await assert.rejects(pruefeTeilprojektWurzel(path.join(alias, 'teile'), [workspace]), /wurzel_ueberwacht/);
  await legeTeilprojektAuszugAb(ablage);
  assert.equal((await listeTeilprojektAuszuege(wurzel)).auszuege.length, 1);
});

test('P22-T357 teilprojekt-inventar.ts V3: Socket anzeigen und ohne Öffnen entfernen', {skip: process.platform === 'win32'}, async t => {
  const {wurzel, ablage} = await fixture(t);
  const {pfad} = await legeTeilprojektAuszugAb(ablage);
  // Kurzer Alias für die Unix-Socket-Pfadgrenze auf macOS.
  const alias = await mkdtemp('/tmp/synapse-sock-');
  t.after(() => rm(alias, {recursive: true, force: true}));
  await symlink(pfad, path.join(alias, 'd'));
  const server = createServer();
  try {
    await new Promise((ok, fehler) => server.once('error', fehler).listen(path.join(alias, 'd', 's'), ok));
    const erwartet = [{pfad: 's', typ: 'socket', status: 'hinzugefuegt'}];
    assert.deepEqual((await listeTeilprojektAuszuege(wurzel)).auszuege[0].sonderdateien, erwartet);
    const v = await entferneTeilprojektAuszug(wurzel, auswahl);
    assert.deepEqual(v.sonderdateien, erwartet);
    await entferneTeilprojektAuszug(wurzel, auswahl, v.bestaetigung);
    await assert.rejects(lstat(pfad), {code: 'ENOENT'});
  } finally { server.close(); }
});

test('Link im Auszug wird als lokaler Eintrag angezeigt, sein Ziel bleibt unangetastet', {skip: process.platform === 'win32'}, async t => {
  const {tmp, wurzel, ablage} = await fixture(t);
  const {pfad} = await legeTeilprojektAuszugAb(ablage);
  const aussen = path.join(tmp, 'aussen');
  await mkdir(aussen);
  await writeFile(path.join(aussen, 'bleibt'), 'bleibt');
  await symlink(aussen, path.join(pfad, 'link'));
  const vorschau = await entferneTeilprojektAuszug(wurzel, auswahl);
  assert.ok(vorschau.hinzugefuegte_dateien.includes('link'));
  await entferneTeilprojektAuszug(wurzel, auswahl, vorschau.bestaetigung);
  assert.equal(await readFile(path.join(aussen, 'bleibt'), 'utf8'), 'bleibt');

  await rm(wurzel, {recursive: true});
  await symlink(aussen, wurzel);
  await assert.rejects(listeTeilprojektAuszuege(wurzel), /verzeichnis_ungueltig/);
});
