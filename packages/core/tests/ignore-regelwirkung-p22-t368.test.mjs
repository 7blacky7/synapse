/**
 * P22-T368 (Entwurf a762d1fc, GO ahorn f8331430): Verankerung eines fuehrenden '/' und Regelwirkung einer Regelaenderung.
 *
 *  A1 .gitignore der llama.cpp ('/models/*', Ausnahmen): nur models/ oberster Ebene, NICHT src/models und tools/mtmd/models.
 *  A2 dieselbe Regel ueber die Datei .synapseignore (Notnagel ohne DB-Regeln).
 *  B1 unverankert 'models/' -> verankert '/models/*': models, src/models, tools/mtmd/models werden freigegeben.
 *  B2 Gegenrichtung: neu ausgeblendet.
 *  B3 Ordner in BEIDEN Staenden ausgeblendet (Standard-Ignores, node_modules) werden nie betreten/gemeldet.
 *  B4 Negation: 'src/*' -> 'src/*' + '!src/models' gibt nur src/models frei.
 *  B5 Grenzen: maxVerzeichnisse/maxTreffer -> abgebrochen=true, Datei mit gleichem Namen wie ein Ordner zaehlt nicht.
 *  B6 gleiche Instanz: keine Wirkung. Pfade posix.
 *
 * Keine Datenbank: DATABASE_URL zeigt auf 127.0.0.1:9. Herkunft: ignore-cache-p22-t347.test.mjs, synapse-ordner-ignore.test.mjs.
 * AUFRUF: pnpm --filter @synapse/core build && node --test packages/core/tests/ignore-regelwirkung-p22-t368.test.mjs
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

process.env.DATABASE_URL = 'postgresql://niemand:nichts@127.0.0.1:9/keine';
process.env.SYNAPSE_SKIP_EMBEDDINGS = '1';

const hier = dirname(fileURLToPath(import.meta.url));
const ign = await import(pathToFileURL(join(hier, '..', 'dist', 'watcher', 'ignore.js')).href);

const aufraeumen = [];
after(() => { for (const d of aufraeumen) fs.rmSync(d, { recursive: true, force: true }); });
function temp(name) { const d = fs.mkdtempSync(join(os.tmpdir(), 't368-' + name + '-')); aufraeumen.push(d); return d; }
function datei(wurzel, rel, inhalt = 'x\n') { const p = join(wurzel, ...rel.split('/')); fs.mkdirSync(dirname(p), { recursive: true }); fs.writeFileSync(p, inhalt); }
/** Ignore-Instanz aus einer .gitignore-Zeile(n) (eigenes Temp-Verzeichnis je Instanz, ohne Projektnamen = keine DB-Regeln). */
function regeln(zeilen, datei_ = '.gitignore') { const d = temp('regeln'); fs.writeFileSync(join(d, datei_), zeilen + '\n'); return ign.loadGitignore(d); }

const LLAMA = '/models/*\n!/models/.editorconfig\n!/models/ggml-vocab-*.gguf*';

test('A1 fuehrender Schraegstrich verankert an der Projektwurzel (llama.cpp-.gitignore)', () => {
  const ig = regeln(LLAMA);
  assert.equal(ign.shouldIgnore(ig, 'models/a.gguf'), true);
  assert.equal(ign.shouldIgnore(ig, 'src/models/gemma4.cpp'), false);
  assert.equal(ign.shouldIgnore(ig, 'src/models'), false);
  assert.equal(ign.shouldIgnore(ig, 'tools/mtmd/models'), false);
  assert.equal(ign.shouldIgnore(ig, 'tools/mtmd/models/x.cpp'), false);
  assert.equal(ign.shouldIgnore(ig, 'models/.editorconfig'), false, 'Ausnahme gilt');
  assert.equal(ign.shouldIgnore(ig, 'models/ggml-vocab-bert.gguf'), false, 'Ausnahme mit Glob gilt');
});

test('A2 dieselbe Regel ueber .synapseignore (Notnagel)', () => {
  const ig = regeln('/models/*', '.synapseignore');
  assert.equal(ign.shouldIgnore(ig, 'models/a.gguf'), true);
  assert.equal(ign.shouldIgnore(ig, 'src/models/gemma4.cpp'), false);
});

const baum = temp('baum');
for (const p of ['models/a.gguf', 'src/models/x.cpp', 'src/ok/z.txt', 'tools/mtmd/models/y.cpp', 'node_modules/deep/models/n.js', 'docs/readme.md']) datei(baum, p);
datei(baum, 'tools/models', 'ich bin eine Datei, kein Ordner\n');

test('B1 unverankert -> verankert: models, src/models und tools/mtmd/models werden freigegeben', () => {
  const w = ign.ermittleRegelwirkung(regeln('models/'), regeln(LLAMA), baum);
  assert.deepEqual(w.freigegeben, ['models', 'src/models', 'tools/mtmd/models']);
  assert.deepEqual(w.neuAusgeblendet, []);
  assert.equal(w.abgebrochen, false);
  assert.ok(w.verzeichnisse > 0);
});

test('B2 Gegenrichtung: verankert -> unverankert blendet neu aus', () => {
  const w = ign.ermittleRegelwirkung(regeln(LLAMA), regeln('models/'), baum);
  assert.deepEqual(w.neuAusgeblendet, ['models', 'src/models', 'tools/mtmd/models']);
  assert.deepEqual(w.freigegeben, []);
});

test('B3 in beiden Staenden ausgeblendete Ordner werden nie betreten (node_modules/deep/models)', () => {
  const w = ign.ermittleRegelwirkung(regeln('models/'), regeln(LLAMA), baum);
  assert.equal([...w.freigegeben, ...w.neuAusgeblendet].some((p) => p.startsWith('node_modules')), false);
});

test('B4 Negation gibt nur den genannten Ordner frei', () => {
  const w = ign.ermittleRegelwirkung(regeln('src/*'), regeln('src/*\n!src/models'), baum);
  assert.deepEqual(w.freigegeben, ['src/models']);
  assert.deepEqual(w.neuAusgeblendet, []);
});

test('B5 Grenzen und Dateien', () => {
  const alt = regeln('models/'), neu = regeln(LLAMA);
  assert.equal(ign.ermittleRegelwirkung(alt, neu, baum, { maxVerzeichnisse: 1 }).abgebrochen, true);
  const wenige = ign.ermittleRegelwirkung(alt, neu, baum, { maxTreffer: 2 });
  assert.equal(wenige.abgebrochen, true);
  assert.ok(wenige.freigegeben.length <= 3);
  assert.equal(ign.ermittleRegelwirkung(alt, neu, baum, { maxTiefe: 0 }).abgebrochen, true, 'Tiefe 0: unterhalb der Wurzel nichts mehr');
  const w = ign.ermittleRegelwirkung(regeln('tools/models'), regeln(''), baum);
  assert.deepEqual(w.freigegeben, [], 'die Datei tools/models ist kein Ordner');
});

test('B6 gleiche Instanz: keine Wirkung; Pfade sind posix', () => {
  const ig = regeln(LLAMA);
  const w = ign.ermittleRegelwirkung(ig, ig, baum);
  assert.deepEqual([w.freigegeben, w.neuAusgeblendet], [[], []]);
  const echt = ign.ermittleRegelwirkung(regeln('models/'), regeln(LLAMA), baum);
  for (const p of [...echt.freigegeben, ...echt.neuAusgeblendet]) assert.equal(p.includes('\\'), false, p);
});
