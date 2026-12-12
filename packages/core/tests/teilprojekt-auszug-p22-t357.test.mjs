/** P22-T357: Teilprojekt-Auswahl ausschließlich gegen synapse_test auf Port 5433. */
import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {leseTeilprojektDatei, leseTeilprojektVorschau} from '../dist/services/teilprojekt-auszug.js';

const {Client} = createRequire(import.meta.url)('pg');
const url = new URL(process.env.DATABASE_URL || 'http://ungueltig');
assert.equal(url.port, '5433');
assert.equal(decodeURIComponent(url.pathname), '/synapse_test');

const db = new Client({connectionString: url.href});
const projekt = 'teilprojekt-fixture';
const quelltext = 'export const name = "Grüße";\n';
const hash = text => createHash('sha256').update(text).digest('hex');

before(async () => {
  await db.connect();
  assert.equal((await db.query('SELECT current_database() AS name')).rows[0].name, 'synapse_test');
  await db.query(`
    CREATE TEMP TABLE code_files (
      project text, file_path text, content text, deleted_at timestamptz, PRIMARY KEY (project, file_path)
    );
    CREATE TEMP TABLE asset_files (
      project text, file_path text, deleted_at timestamptz, PRIMARY KEY (project, file_path)
    );
  `);
  const dateien = [
    ['src_100%/main.ts', quelltext], ['src_100%/leer.ts', ''], ['src_100%/ohne-text', null],
    ['src_100%/.env.local', 'TOKEN=fixture'], ['src_100%/.mcp.json', '{"token":"fixture"}'],
    ['src_100%/.ssh/privat', 'fixture'], ['src_100%/credentials.json', '{"token":"fixture"}'],
    ['src_100%/.docker/config.json', 'fixture'], ['src_100%/.git-credentials', 'fixture'],
    ['src_100%/.keystore', 'fixture'], ['src_100%/schluessel.jks', 'fixture'], ['src_100%/schluessel.ppk', 'fixture'],
    ['src_100%/weg.ts', 'alt', new Date()], ['src_100%extra/falsch.ts', 'Nachbar'],
    ['srcX100Y/falsch.ts', 'Wildcard'], ['gleich.ts', 'außerhalb'],
  ];
  await db.query(`
    INSERT INTO code_files (project, file_path, content, deleted_at)
    SELECT $1, file_path, content, deleted_at
      FROM unnest($2::text[], $3::text[], $4::timestamptz[]) AS d(file_path, content, deleted_at)
  `, [projekt, dateien.map(d => d[0]), dateien.map(d => d[1]), dateien.map(d => d[2] ?? null)]);
  await db.query('INSERT INTO code_files VALUES ($1,$2,$3,NULL)', ['anderes-projekt', 'src_100%/fremd.ts', 'fremd']);
  await db.query('INSERT INTO asset_files VALUES ($1,$2,NULL),($1,$3,NULL),($1,$4,clock_timestamp())',
    [projekt, 'src_100%/modell.bin', 'src_100%/main.ts', 'src_100%/weg.bin']);
});

after(async () => db.end());

test('Vorschau dedupliziert und trennt genaue Treffer, geschützte Dateien und fehlende Bytes', async () => {
  const auswahl = {
    dateien: ['src_100%/main.ts', 'src_100%/weg.ts', 'src_100%/weg.bin', 'fehlt.ts'],
    ordner: ['src_100%', 'unbekannt'],
  };
  const vorschau = await leseTeilprojektVorschau(projekt, auswahl, db);
  const {eintraege, ausgeschlossen, nicht_in_pg, nicht_gefunden, gesamt_bytes} = vorschau;
  assert.equal(vorschau.quelle, 'pg_utf8');
  assert.match(vorschau.dateischutz, /Pfadnamen/);
  assert.deepEqual(eintraege, [
    {pfad: 'src_100%/leer.ts', sha256: hash(''), groesse: 0},
    {pfad: 'src_100%/main.ts', sha256: hash(quelltext), groesse: Buffer.byteLength(quelltext)},
  ]);
  assert.equal(gesamt_bytes, Buffer.byteLength(quelltext));
  assert.deepEqual(ausgeschlossen, [
    {pfad: 'src_100%/.docker/config.json', grund: 'geschuetzt'},
    {pfad: 'src_100%/.env.local', grund: 'geschuetzt'},
    {pfad: 'src_100%/.git-credentials', grund: 'geschuetzt'},
    {pfad: 'src_100%/.keystore', grund: 'geschuetzt'},
    {pfad: 'src_100%/.mcp.json', grund: 'geschuetzt'},
    {pfad: 'src_100%/.ssh/privat', grund: 'geschuetzt'},
    {pfad: 'src_100%/credentials.json', grund: 'geschuetzt'},
    {pfad: 'src_100%/schluessel.jks', grund: 'geschuetzt'},
    {pfad: 'src_100%/schluessel.ppk', grund: 'geschuetzt'},
  ]);
  assert.deepEqual(nicht_in_pg, ['src_100%/modell.bin', 'src_100%/ohne-text']);
  assert.deepEqual(nicht_gefunden, {dateien: ['src_100%/weg.ts', 'src_100%/weg.bin', 'fehlt.ts'], ordner: ['unbekannt']});
});

test('Pfadauswahl lehnt Traversal, absolute Pfade und einen zu großen Auszug ab', async () => {
  for (const pfad of ['../fremd.ts', 'src/%252e%252e/fremd.ts', '/absolut', 'C:/absolut', 'src//doppel']) {
    await assert.rejects(leseTeilprojektVorschau(projekt, {dateien: [pfad]}, db), {code: 'pfad_ungueltig'});
  }
  await assert.rejects(leseTeilprojektVorschau(projekt, {}, db), {code: 'auswahl_ungueltig'});
  await db.query(`
    INSERT INTO code_files (project, file_path, content)
    SELECT $1, 'viel/' || n || '.ts', 'x' FROM generate_series(1,1001) AS n
  `, [projekt]);
  await assert.rejects(leseTeilprojektVorschau(projekt, {ordner: ['viel']}, db), {code: 'auswahl_zu_gross'});
});

test('Byte-Grenze gilt für die Summe der lieferbaren PG-Dateien', async () => {
  await db.query(`
    INSERT INTO code_files (project, file_path, content)
    SELECT $1, 'groß/' || n || '.txt', repeat('x', 17 * 1024 * 1024)
      FROM generate_series(1,2) AS n
  `, [projekt]);
  const vorschau = await leseTeilprojektVorschau(projekt, {dateien: ['groß/1.txt']}, db);
  assert.equal(vorschau.gesamt_bytes, 17 * 1024 * 1024);
  await assert.rejects(leseTeilprojektVorschau(projekt, {ordner: ['groß']}, db), {code: 'auswahl_zu_gross'});
});

test('Abruf prüft denselben PG-Pfad und denselben Stand und sperrt geschützte Pfade', async () => {
  const pfad = 'src_100%/main.ts';
  const {eintraege: [eintrag]} = await leseTeilprojektVorschau(projekt, {dateien: [pfad]}, db);
  assert.deepEqual(await leseTeilprojektDatei(projekt, eintrag, db), Buffer.from(quelltext));
  await assert.rejects(leseTeilprojektDatei('anderes-projekt', eintrag, db), {code: 'quellstand_veraltet'});
  await assert.rejects(leseTeilprojektDatei(projekt, {...eintrag, pfad: 'src_100%/.env.local'}, db), {code: 'geschuetzt'});
  await assert.rejects(leseTeilprojektDatei(projekt, {...eintrag, pfad: 'src_100%/credentials.json'}, db), {code: 'geschuetzt'});
  await db.query('UPDATE code_files SET content = $3 WHERE project = $1 AND file_path = $2',
    [projekt, pfad, quelltext.replace('ü', 'ä')]);
  await assert.rejects(leseTeilprojektDatei(projekt, eintrag, db), {code: 'quellstand_veraltet'});
});
