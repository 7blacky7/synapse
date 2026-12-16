/**
 * P33-T2: eigene Modell-Endpunkte (core services/modell-endpunkte.ts).
 * Nur synapse_test:5433, eigenes privates Schema; Gegenseite ist ein Fake-OpenAI-Server auf 127.0.0.1 (Zufallsport).
 *   pnpm -C packages/core build && node packages/core/tests/modell-endpunkte-p33-t2.test.mjs
 * Teil A (rein): normalisiereParameter, wirksameParameter, modelleAusAntwort, endpunktAlias.
 * Teil B (DB): Schalter AUS -> funktion_aus; anlegen (mit Schluessel im Tresor), doppelt -> endpunkt_doppelt,
 *   testeEndpunkt (Bearer-Kopf, /models + Mini-Chat, ausgelesener Kontext), importiereModelle, Registry-Nachzug
 *   (Kontext/Korridor/Preise LAN 0), endpunktZugang, Parameter aendern zieht nach, loeschen entfernt Modelle.
 */
import assert from 'node:assert/strict';
import {randomUUID, randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname, resolve, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(join(repo, 'packages/core/package.json'));
const url = new URL(process.env.SYNAPSE_DATABASE_URL || process.env.DATABASE_URL || 'http://invalid');
assert.equal(url.port, '5433'); assert.equal(url.pathname, '/synapse_test');
delete process.env.SYNAPSE_DATABASE_URL;
Object.assign(process.env, {SYNAPSE_SKIP_EMBEDDINGS: '1', PARSER_LOOP_DISABLED: '1', SYNAPSE_INTERN_TOOL: '0',
  QDRANT_URL: 'http://127.0.0.1:1', OLLAMA_URL: 'http://127.0.0.1:1', SYNAPSE_AGENT_TOKEN_SCHLUESSEL: randomBytes(32).toString('hex')});
const {Pool} = require('pg'), admin = new Pool({connectionString: url.href});
const schema = 'p33_t2_' + process.pid + '_' + randomUUID().slice(0, 8);
const KEY = 'sk-test-' + randomUUID();

// Fake-OpenAI-Gegenseite: /v1/models (llama.cpp-artig mit meta.n_ctx) und /v1/chat/completions; merkt sich die Koepfe.
const anfragen = [];
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    anfragen.push({pfad: req.url, auth: req.headers.authorization ?? null, body});
    res.setHeader('Content-Type', 'application/json');
    if (req.headers.authorization !== 'Bearer ' + KEY) { res.statusCode = 401; return res.end('{"error":"nope"}'); }
    if (req.url === '/v1/models') return res.end(JSON.stringify({object: 'list', data: [{id: 'Qwen/Qwen4-32B', meta: {n_ctx: 65536}, supported_parameters: ['temperature', 'reasoning_effort']}, {id: 'mini-embed'}]}));
    if (req.url === '/v1/chat/completions') return res.end(JSON.stringify({choices: [{message: {role: 'assistant', content: 'OK'}}]}));
    res.statusCode = 404; res.end('{}');
  });
});

let core, pool;
try {
  // ---------------- Teil A: reine Funktionen ----------------
  core = await import(pathToFileURL(join(repo, 'packages/core/dist/index.js')).href);
  const fehlerCode = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

  assert.deepEqual(core.normalisiereParameter(undefined), {}, 'A1 leer');
  assert.deepEqual(core.normalisiereParameter({kontext_tokens: '32768', werkzeuge: false, temperatur: 0.7, vergabe: 'exklusiv', max_ausgabe: null}),
    {kontext_tokens: 32768, werkzeuge: false, temperatur: 0.7, vergabe: 'exklusiv'}, 'A2 Zahl aus Text, null entfernt');
  assert.equal(fehlerCode(() => core.normalisiereParameter({gibts_nicht: 1})), 'parameter_unbekannt', 'A3 unbekannt');
  assert.equal(fehlerCode(() => core.normalisiereParameter({kontext_tokens: 1.5})), 'parameter_ungueltig', 'A4 Ganzzahl');
  assert.equal(fehlerCode(() => core.normalisiereParameter({vergabe: 'alle'})), 'parameter_ungueltig', 'A5 Textwerte');
  assert.equal(fehlerCode(() => core.normalisiereParameter({werkzeuge: 'ja'})), 'parameter_ungueltig', 'A6 bool');
  assert.equal(fehlerCode(() => core.normalisiereParameter({handoff_prozent: 90})), 'parameter_ungueltig', 'A7 Schwellen steigen (90 > 88)');
  assert.equal(fehlerCode(() => core.normalisiereParameter([])), 'parameter_ungueltig', 'A8 Array');

  const w = core.wirksameParameter({max_parallel: 3}, {kontext_tokens: 8192, vision: null}, 'lan');
  assert.deepEqual(w.max_parallel, {wert: 3, quelle: 'gesetzt'}, 'A9 gesetzt');
  assert.deepEqual(w.kontext_tokens, {wert: 8192, quelle: 'ausgelesen'}, 'A10 ausgelesen');
  assert.deepEqual(w.vision, {wert: false, quelle: 'standard'}, 'A11 null ausgelesen -> Standard');
  assert.deepEqual(w.preis_ein, {wert: 0, quelle: 'standard'}, 'A12 LAN kostet 0');
  assert.equal(core.wirksameParameter({}, null, 'extern').preis_aus.wert, null, 'A13 extern: Preis unbekannt');
  assert.deepEqual(core.wirksameParameter({kontext_tokens: 4096}, {kontext_tokens: 8192}, 'lan').kontext_tokens.quelle, 'gesetzt', 'A14 gesetzt vor ausgelesen');

  assert.deepEqual(core.modelleAusAntwort({data: [{id: 'a', context_length: 4096}, {id: 'b', max_model_len: 8192}, {id: 'c', meta: {n_ctx_train: 100}}, {id: ''}]}),
    [{id: 'a', kontext: 4096, parameter: null}, {id: 'b', kontext: 8192, parameter: null}, {id: 'c', kontext: 100, parameter: null}], 'A15 OpenAI/vLLM/llama.cpp');
  assert.deepEqual(core.modelleAusAntwort({models: [{name: 'llama3:8b'}]}), [{id: 'llama3:8b', kontext: null, parameter: null}], 'A16 Ollama-artig');
  assert.deepEqual(core.modelleAusAntwort({data: [{id: 'm', supported_parameters: ['temperature', 'reasoning_effort', 'temperature', 'x y', 3]}]})[0].parameter,
    ['temperature', 'reasoning_effort'], 'A16b supported_parameters: doppelt/ungueltig raus');
  assert.deepEqual(core.modelleAusAntwort(null), [], 'A17 Unsinn');
  assert.equal(core.endpunktAlias('mac', 'Qwen/Qwen4-32B'), 'ep-mac-qwen4-32b', 'A18 Alias');
  assert.equal(core.endpunktAlias('mac', '///'), 'ep-mac-modell', 'A19 Alias leer');
  // Neue Parameter (User 16.12.)
  assert.deepEqual(core.normalisiereParameter({stop: 'ENDE\n\n###', aufwand: 'high', top_p: '0.9'}), {stop: ['ENDE', '###'], aufwand: 'high', top_p: 0.9}, 'A20 Liste aus Zeilen, Aufwand, top_p');
  assert.equal(fehlerCode(() => core.normalisiereParameter({stop: Array(9).fill('x')})), 'parameter_ungueltig', 'A21 hoechstens 8 Stop-Folgen');
  assert.equal(fehlerCode(() => core.normalisiereParameter({aufwand: 'extrem'})), 'parameter_ungueltig', 'A22 Aufwand nur low|medium|high');
  assert.deepEqual(core.normalisiereParameter({anfrage_felder: '{"moo_modus":"kreativ","n":2}'}).anfrage_felder, {moo_modus: 'kreativ', n: 2}, 'A23 freie Felder aus JSON-Text');
  assert.equal(fehlerCode(() => core.normalisiereParameter({anfrage_felder: '{"model":"x"}'})), 'parameter_ungueltig', 'A24 model gesperrt');
  assert.equal(fehlerCode(() => core.normalisiereParameter({anfrage_felder: '[1]'})), 'parameter_ungueltig', 'A25 kein Array');
  assert.equal(fehlerCode(() => core.normalisiereParameter({kopfzeilen: {Authorization: 'x'}})), 'parameter_ungueltig', 'A26 Authorization gesperrt');
  assert.equal(fehlerCode(() => core.normalisiereParameter({kopfzeilen: {'X-A': 'a\nb'}})), 'parameter_ungueltig', 'A27 kein Zeilenumbruch im Kopf');
  assert.deepEqual(core.normalisiereParameter({modell_regeln: {a: {max_parallel: '1', sperrt: ['b', 'a', 'b']}, c: {}}}).modell_regeln,
    {a: {max_parallel: 1, sperrt: ['b']}}, 'A28 Regeln: Zahl, keine Selbstsperre, Dubletten und leere Regeln weg');
  assert.equal(fehlerCode(() => core.normalisiereParameter({modell_regeln: {a: {max_parallel: 99}}})), 'parameter_ungueltig', 'A29 max_parallel 0..64');
  assert.equal(fehlerCode(() => core.normalisiereParameter({modell_regeln: {a: {gibts: 1}}})), 'parameter_ungueltig', 'A30 unbekanntes Regelfeld');

  const P = core.wirksameParameter({temperatur: 0.5, aufwand: 'low', stop: ['X'], anfrage_felder: {moo_modus: 'k', model: 'boese'}, kopfzeilen: {'X-Moo': '1', authorization: 'boese'}}, null, 'lan');
  const z1 = core.anfrageZusatz(P);
  assert.deepEqual(z1.body, {temperature: 0.5, reasoning_effort: 'low', stop: ['X'], moo_modus: 'k'}, 'A31 Body: Sampling + freie Felder, model gefiltert');
  assert.deepEqual(z1.kopf, {'X-Moo': '1'}, 'A32 Kopf ohne authorization');
  const z2 = core.anfrageZusatz(P, ['temperature', 'stop']);
  assert.deepEqual(z2.body, {temperature: 0.5, stop: ['X'], moo_modus: 'k'}, 'A33 nur gemeldete Sampling-Felder, freie Felder immer');
  assert.deepEqual(z2.weggelassen, ['reasoning_effort'], 'A34 weggelassen benannt');

  const R = {gross: {max_parallel: 1, sperrt: ['klein']}, aus: {max_parallel: 0}, zwei: {max_parallel: 2}};
  assert.deepEqual(core.modellStartErlaubt(R, 'gross', []), {erlaubt: true}, 'A35 frei');
  assert.equal(core.modellStartErlaubt(R, 'gross', ['gross']).grund, 'modell_voll', 'A36 nur einmal');
  assert.equal(core.modellStartErlaubt(R, 'aus', []).grund, 'modell_nie', 'A37 0 = nie');
  assert.equal(core.modellStartErlaubt(R, 'zwei', ['zwei']).erlaubt, true, 'A38 zweimal erlaubt');
  assert.equal(core.modellStartErlaubt(R, 'zwei', ['zwei', 'zwei']).grund, 'modell_voll', 'A39 drittes Mal nicht');
  assert.deepEqual(core.modellStartErlaubt(R, 'klein', ['gross']), {erlaubt: false, grund: 'modell_gesperrt', durch: 'gross'}, 'A40 gesperrt durch laufendes');
  assert.equal(core.modellStartErlaubt(R, 'gross', ['klein']).grund, 'modell_gesperrt', 'A41 Sperre gilt in beide Richtungen');
  assert.equal(core.modellStartErlaubt(null, 'x', ['x', 'x']).erlaubt, true, 'A42 ohne Regeln alles frei');
  console.log('OK Teil A (rein)');

  // ---------------- Teil B: DB + Fake-Gegenseite ----------------
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const basis = 'http://127.0.0.1:' + server.address().port + '/v1';
  await admin.query('CREATE SCHEMA ' + schema);
  for (const t of ['agent_profil_schalter', 'model_registry', 'auth_accounts']) await admin.query('CREATE TABLE ' + schema + '.' + t + ' (LIKE public.' + t + ' INCLUDING ALL)');
  const serials = await admin.query("SELECT table_name,column_name FROM information_schema.columns WHERE table_schema=$1 AND column_default LIKE 'nextval(%'", [schema]);
  for (const [i, r] of serials.rows.entries()) {
    await admin.query('CREATE SEQUENCE ' + schema + '.s' + i);
    await admin.query('ALTER TABLE ' + schema + '.' + r.table_name + ' ALTER COLUMN ' + r.column_name + " SET DEFAULT nextval('" + schema + '.s' + i + "'::regclass)");
  }
  // Das neue Schema-Stueck selbst (wie beim Deploy) im privaten Schema ausfuehren.
  const c = await admin.connect();
  try {
    await c.query('SET search_path=' + schema + ',public');
    await c.query("INSERT INTO auth_accounts (id, name, rolle) VALUES ('00000000-0000-4000-8000-000000000001','Bestand','instanz_admin')");
    for (const f of ['201_modell_endpunkte.sql', '202_modell_endpunkt_freigaben.sql']) {
      const ddl = readFileSync(join(repo, 'packages/core/src/db/schema-sql', f), 'utf8');
      await c.query(ddl); await c.query(ddl);
    }
  } finally { c.release(); }
  url.searchParams.set('options', '-c search_path=' + schema + ',public'); process.env.DATABASE_URL = url.href;
  pool = core.getPool(); // Pool entsteht erst hier (lazy), also mit dem privaten search_path
  assert.match(String((await pool.query('SHOW search_path')).rows[0].search_path), new RegExp(schema), 'B0 privates Schema');
  const fehlerAsync = async (p) => { try { await p; } catch (e) { return e.code; } return null; };

  assert.equal((await core.leseEndpunkteSchalter()).aktiv, false, 'B1 Schalter Standard AUS');
  assert.equal(await fehlerAsync(core.listeEndpunkte()), 'funktion_aus', 'B2 AUS -> funktion_aus');
  await pool.query("INSERT INTO agent_profil_schalter(ebene,project,funktion,aktiv,grund,gesetzt_von) VALUES('global',NULL,'modell_endpunkte',true,'Test P33-T2','user')");
  assert.equal((await core.leseEndpunkteSchalter()).aktiv, true, 'B3 Schalter EIN');

  assert.equal(await fehlerAsync(core.speichereEndpunkt({name: 'Mac PC', basis_url: basis})), 'name_ungueltig', 'B4 Name');
  assert.equal(await fehlerAsync(core.speichereEndpunkt({name: 'mac', basis_url: 'ftp://x'})), 'url_ungueltig', 'B5 URL');
  const e = await core.speichereEndpunkt({name: 'mac', basis_url: basis + '/', schluessel: KEY, parameter: {max_parallel: 2}});
  assert.equal(e.basis_url, basis, 'B6 Basis ohne Schraegstrich');
  assert.equal(e.hat_schluessel, true, 'B7 Schluessel gespeichert');
  assert.equal(JSON.stringify(e).includes(KEY), false, 'B8 Schluessel nie in der Sicht');
  const roh = await pool.query('SELECT chiffre FROM modell_endpunkte WHERE id=$1', [e.id]);
  assert.equal(roh.rows[0].chiffre.includes(KEY), false, 'B9 Schluessel verschluesselt');
  assert.equal(await fehlerAsync(core.speichereEndpunkt({name: 'mac2', basis_url: basis})), 'endpunkt_doppelt', 'B10 gleiche Adresse doppelt');
  assert.equal(await fehlerAsync(core.importiereModelle(e.id)), 'keine_modelle', 'B11 Import vor Test');

  const t = await core.testeEndpunkt(e.id);
  assert.equal(t.ok, true, 'B12 Test ok: ' + JSON.stringify(t));
  assert.equal(t.chat_antwort, 'OK', 'B13 Mini-Chat');
  assert.deepEqual(t.ausgelesen, {kontext_tokens: 65536}, 'B14 Kontext ausgelesen');
  assert.ok(anfragen.every((a) => a.auth === 'Bearer ' + KEY), 'B15 Bearer an jede Anfrage');
  assert.equal(JSON.parse(anfragen.find((a) => a.pfad === '/v1/chat/completions').body).model, 'Qwen/Qwen4-32B', 'B16 erstes Modell');

  const imp = await core.importiereModelle(e.id, ['Qwen/Qwen4-32B']);
  assert.deepEqual(imp, {importiert: ['ep-mac-qwen4-32b'], aktualisiert: []}, 'B17 Import nur gewaehlt');
  assert.deepEqual((await core.importiereModelle(e.id, ['Qwen/Qwen4-32B'])).aktualisiert, ['ep-mac-qwen4-32b'], 'B18 zweiter Import aktualisiert');
  let reg = (await pool.query("SELECT * FROM model_registry WHERE alias='ep-mac-qwen4-32b'")).rows[0];
  assert.equal(reg.provider, 'endpunkt-api', 'B19 Anbieter');
  assert.equal(reg.context_window, 65536, 'B20 Kontext aus Test');
  assert.equal(Number(reg.pricing_input_usd_per_mtok), 0, 'B21 LAN Preis 0');
  assert.equal(reg.corridor_min, 73, 'B22 Korridor Standard');

  const z = await core.endpunktZugang('ep-mac-qwen4-32b');
  assert.equal(z.basis, basis, 'B23 Zugang Basis');
  assert.equal(z.key, KEY, 'B24 Zugang Schluessel entschluesselt');
  assert.deepEqual(z.parameter.max_parallel, {wert: 2, quelle: 'gesetzt'}, 'B25 Zugang Parameter');
  assert.equal(z.modell, 'Qwen/Qwen4-32B', 'B25b Zugang kennt das Modell');
  assert.deepEqual(z.unterstuetzt, ['temperature', 'reasoning_effort'], 'B25c gemeldete Parameter aus dem Test');

  await core.speichereEndpunkt({id: e.id, parameter: {kontext_tokens: 32768, handoff_prozent: 60, rotation_prozent: 80}});
  reg = (await pool.query("SELECT * FROM model_registry WHERE alias='ep-mac-qwen4-32b'")).rows[0];
  assert.equal(reg.context_window, 32768, 'B26 gesetzter Kontext zieht nach');
  assert.deepEqual([reg.corridor_min, reg.corridor_max], [60, 80], 'B27 Korridor zieht nach');
  await core.speichereEndpunkt({id: e.id, aktiv: false});
  assert.equal(await fehlerAsync(core.endpunktZugang('ep-mac-qwen4-32b')), 'endpunkt_aus', 'B28 aus -> kein Zugang');
  assert.equal((await pool.query("SELECT enabled FROM model_registry WHERE alias='ep-mac-qwen4-32b'")).rows[0].enabled, false, 'B29 Registry aus');

  assert.equal(await fehlerAsync(core.testeEndpunkt(randomUUID())), 'endpunkt_unbekannt', 'B30 unbekannt');
  const del = await core.loescheEndpunkt(e.id);
  assert.deepEqual(del, {geloescht: true, modelle_entfernt: 1}, 'B31 Loeschen');
  assert.equal((await pool.query('SELECT count(*)::int n FROM model_registry WHERE endpunkt_id IS NOT NULL')).rows[0].n, 0, 'B32 Registry leer');
  console.log('OK Teil B (DB + Fake-Gegenseite)');
  console.log('OK modell-endpunkte-p33-t2');
} finally {
  server.close();
  await pool?.end().catch(() => {});
  await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE').catch(() => {});
  await admin.end();
}
