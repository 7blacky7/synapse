/**
 * P6-T54: Regex-Ersetzung in files (regex-ersetzung.ts, code-write.ts, regex-glob.ts).
 *   A regexErsetzen rein: Gruppen $1/$<name>, Eindeutigkeit (multiple_matches ohne replace_all), no_match, Flags, ungueltig,
 *     leerer Treffer, Zeitlimit (katastrophale Rueckverfolgung), Obergrenze, Zeilen/vorschau
 *   B woertlicher Weg unveraendert: searchReplaceEindeutig ohne regex expandiert $1 NICHT (P2-T265)
 *   C searchReplaceBatch: Regex-Edit atomar mit woertlichen Edits; Fehlschlag = nichts angewendet
 *   D regex-glob.ts: globZuRegex (**, *, ?), istGlob
 *   E expandiereMusterOps gegen code_files im Testschema: Ops je Datei mit Treffer, kein Treffer -> Fehler, Obergrenze -> Fehler,
 *     bestaetigt:true -> Ops, Nicht-Glob-Ops unveraendert
 * Geschrieben, NICHT ausgefuehrt (Build-/Pruefbetrieb aus, Koordinator 26.11.2026).
 * Aufruf (Repo-Root, nach Build von core): DATABASE_URL=postgresql://...@<host>:5433/synapse_test node packages/core/tests/regex-ersetzung-p6-t54.test.mjs
 */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {pruefeTestDbUrl} from '../../../scripts/lib/test-db-schutz.mjs';
pruefeTestDbUrl('P6-T54');
const url = new URL(process.env.DATABASE_URL);
assert.equal(url.pathname, '/synapse_test', 'P6-T54: nur gegen synapse_test');
const schema = 'p6t54_' + randomUUID().replaceAll('-', '');
const P = 'p6-t54-' + randomUUID().slice(0, 8);
url.searchParams.set('options', '-c search_path=' + schema + ',public');
const repo = new URL('../../../', import.meta.url);
const load = p => import(new URL(p, repo).href);
Object.assign(process.env, {DATABASE_URL: url.toString(), SYNAPSE_DATABASE_URL: url.toString(), SYNAPSE_SCHEMA: 'aus',
  QDRANT_URL: 'http://127.0.0.1:9', OLLAMA_URL: 'http://127.0.0.1:9'});

let pass = 0;
const ok = (cond, label, detail) => {
  if (!cond) console.error('DEBUG ' + label + ' | tatsaechlich: ' + JSON.stringify(detail ?? null).slice(0, 1500));
  assert.ok(cond, label);
  pass++; console.log('PASS ' + label);
};

const R = await load('packages/core/dist/services/regex-ersetzung.js');
const CW = await load('packages/core/dist/services/code-write.js');
const G = await load('packages/core/dist/services/regex-glob.js');

// A regexErsetzen ---------------------------------------------------------------------------------------------
const text = '<b>Ausweis</b>\nconst ausweisKern = 1;\n"Ausweis anlegen"\n';
let r = R.regexErsetzen(text, '(?<=>|")Ausweis(?=[ <:"])', 'Kennung', {replaceAll: true});
ok(r.ok && r.count === 2 && r.content === '<b>Kennung</b>\nconst ausweisKern = 1;\n"Kennung anlegen"\n' && r.lines.join() === '1,3',
  'P6-T54 A User-Beispiel: nur sichtbare Texte, Bezeichner bleibt', r);
r = R.regexErsetzen(text, '(?<=>|")Ausweis(?=[ <:"])', 'Kennung');
ok(!r.ok && r.code === 'multiple_matches' && r.content === text && r.lines.join() === '1,3', 'P6-T54 A ohne replace_all mehrdeutig -> nichts ersetzt', r);
r = R.regexErsetzen('a=1; b=2;', '(?<k>\\w)=(\\d)', '$2:$<k>', {replaceAll: true});
ok(r.ok && r.content === '1:a; 2:b;', 'P6-T54 A Gruppen $1/$<name> im Ersatz', r);
ok(R.regexErsetzen('abc', 'x', 'y').code === 'no_match', 'P6-T54 A 0 Treffer -> no_match');
ok(R.regexErsetzen('ABC', 'b', 'x', {flags: 'i'}).content === 'AxC', 'P6-T54 A Flag i');
ok(R.regexErsetzen('abc', 'b', 'x', {flags: 'gx'}).code === 'regex_flags_ungueltig', 'P6-T54 A unbekanntes Flag abgewiesen (g wird ignoriert, x nicht erlaubt)');
ok(R.regexErsetzen('abc', '(', 'x').code === 'regex_ungueltig', 'P6-T54 A ungueltiger Regex');
ok(R.regexErsetzen('abc', 'x*', 'y', {replaceAll: true}).code === 'regex_leerer_treffer', 'P6-T54 A leerer Treffer abgewiesen');
const t0 = Date.now();
r = R.regexErsetzen('a'.repeat(40) + '!', '^(a+)+$', 'x', {zeitlimitMs: 200});
ok(r.code === 'regex_zeitlimit' && Date.now() - t0 < 5000, 'P6-T54 A katastrophale Rueckverfolgung bricht per Zeitlimit ab', {code: r.code, ms: Date.now() - t0});
ok(R.regexErsetzen('aaaa', 'a', 'b', {replaceAll: true, maxTreffer: 3}).code === 'regex_zu_viele_treffer', 'P6-T54 A Obergrenze Treffer');
r = R.regexErsetzen('x\ny\nzz\n', 'z+', 'Z');
ok(r.ok && r.vorschau?.[0]?.line === 3 && r.vorschau[0].vorher === 'zz', 'P6-T54 A vorschau mit Zeile und Text vorher', r.vorschau);

// B woertlicher Weg unveraendert ------------------------------------------------------------------------------
r = CW.searchReplaceEindeutig('foo', 'foo', '$1bar');
ok(r.ok && r.content === '$1bar', 'P6-T54 B ohne regex bleibt $1 woertlich (P2-T265)', r);
r = CW.searchReplaceEindeutig('foo1', '(foo)(\\d)', '$2$1', false, {regex: true});
ok(r.ok && r.content === '1foo', 'P6-T54 B searchReplaceEindeutig mit regex', r);

// C Batch ------------------------------------------------------------------------------------------------------
let b = CW.searchReplaceBatch('alpha beta 12', [{search: 'alpha', replace: 'A'}, {search: '\\d+', replace: '<$&>', regex: true}]);
ok(b.result.failed.length === 0 && b.content === 'A beta <12>', 'P6-T54 C Batch mit Regex- und woertlichem Edit', b);
b = CW.searchReplaceBatch('alpha 1 2', [{search: 'alpha', replace: 'A'}, {search: '\\d', replace: 'n', regex: true}]);
ok(b.result.failed.length === 1 && b.result.failed[0].reason === 'multiple_matches' && b.content === 'alpha 1 2', 'P6-T54 C Regex-Edit mehrdeutig -> ganzer Batch nichts', b.result);

// D Glob -------------------------------------------------------------------------------------------------------
const g = G.globZuRegex('packages/web-ui/src/**/*.tsx');
ok(g.test('packages/web-ui/src/a.tsx') && g.test('packages/web-ui/src/x/y/b.tsx') && !g.test('packages/web-ui/src/a.ts') && !g.test('packages/core/src/a.tsx'),
  'P6-T54 D globZuRegex ** und *');
ok(G.globZuRegex('a/?.ts').test('a/b.ts') && !G.globZuRegex('a/?.ts').test('a/bc.ts') && G.istGlob('a/*.ts') && !G.istGlob('a/b.ts'), 'P6-T54 D ? und istGlob');

// E expandiereMusterOps ----------------------------------------------------------------------------------------
let pool;
try {
  pool = (await load('packages/core/dist/db/client.js')).getPool();
  await pool.query('CREATE SCHEMA "' + schema + '"');
  await pool.query('CREATE TABLE "' + schema + '".code_files (LIKE public.code_files INCLUDING DEFAULTS)');
  const datei = (file_path, content) => pool.query('INSERT INTO code_files (id, project, file_path, file_name, file_type, content) VALUES ($1,$2,$3,$4,$5,$6)',
    [randomUUID(), P, file_path, file_path.split('/').pop(), 'tsx', content]);
  await datei('web/a.tsx', '<p>Ausweis</p>\n<p>"Ausweis anlegen"</p>');
  await datei('web/sub/b.tsx', 'const ausweis = 1;');
  await datei('web/c.ts', '<p>Ausweis</p>');
  const op = {file_path: 'web/**/*.tsx', action: 'search_replace', regex: true, search: '(?<=>|")Ausweis(?=[ <:"])', replace: 'Kennung', task_id: 'P6-T54', reason: 'Test'};
  const fester = {file_path: 'web/c.ts', action: 'update', content: 'x'};
  const aus = await G.expandiereMusterOps(P, [op, fester]);
  ok(aus.length === 2 && aus[0].file_path === 'web/a.tsx' && aus[0].replace_all === true && aus[0].regex === true && /2 Treffer/.test(aus[0].reason) && aus[1] === fester,
    'P6-T54 E Glob -> eine Op je Datei MIT Treffer (b.tsx ohne Treffer, c.ts ausserhalb des Globs), feste Op unveraendert', aus);
  let code = null;
  try { await G.expandiereMusterOps(P, [{...op, search: 'gibtsnicht'}]); } catch (e) { code = e.code; }
  ok(code === 'regex_glob_kein_treffer', 'P6-T54 E kein Treffer -> regex_glob_kein_treffer');
  for (let i = 0; i < 3; i++) await datei('viel/d' + i + '.tsx', '>Ausweis<\n'.repeat(200));
  code = null; let details = null;
  try { await G.expandiereMusterOps(P, [{...op, file_path: 'viel/*.tsx'}]); } catch (e) { code = e.code; details = e.details; }
  ok(code === 'regex_glob_obergrenze' && details?.gesamt === 600 && details?.treffer?.length === 3, 'P6-T54 E ueber 500 Treffer -> Obergrenze mit Trefferliste', details);
  const best = await G.expandiereMusterOps(P, [{...op, file_path: 'viel/*.tsx', bestaetigt: true}]);
  ok(best.length === 3 && best.every(o => o.bestaetigt === undefined), 'P6-T54 E bestaetigt:true -> Ops trotz Obergrenze, bestaetigt nicht in den Ops', best.map(o => o.file_path));
  console.log('regex-ersetzung-p6-t54: ' + pass + ' PASS');
} finally {
  if (pool) {
    await pool.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE').catch(() => {});
    await pool.end().catch(() => {});
  }
}
