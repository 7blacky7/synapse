/**
 * P33 (User 16.12.2026, Bauplan thought cbde2d51): eigene Endpunkte als Werkzeug fuer Projekte.
 * Nur synapse_test:5433, eigenes privates Schema; Gegenseite = Fake-OpenAI auf 127.0.0.1; Durchleitung = echte Fastify-Route (rest-api dist).
 *   pnpm -C packages/core build && pnpm -C packages/rest-api build && node packages/core/tests/modell-endpunkt-zugriff-p33.test.mjs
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
const requireApi = createRequire(join(repo, 'packages/rest-api/package.json'));
const url = new URL(process.env.SYNAPSE_DATABASE_URL || process.env.DATABASE_URL || 'http://invalid');
assert.equal(url.port, '5433'); assert.equal(url.pathname, '/synapse_test');
delete process.env.SYNAPSE_DATABASE_URL;
Object.assign(process.env, {SYNAPSE_SKIP_EMBEDDINGS: '1', PARSER_LOOP_DISABLED: '1', SYNAPSE_INTERN_TOOL: '0',
  QDRANT_URL: 'http://127.0.0.1:1', OLLAMA_URL: 'http://127.0.0.1:1', SYNAPSE_AGENT_TOKEN_SCHLUESSEL: randomBytes(32).toString('hex')});
const {Pool} = require('pg'), admin = new Pool({connectionString: url.href});
const schema = 'p33_zg_' + process.pid + '_' + randomUUID().slice(0, 8);
const KEY = 'sk-echt-' + randomUUID();
const BESTAND = '00000000-0000-4000-8000-000000000001', FREMD = randomUUID();
const P = 'p33-projekt', Q = 'p33-anderes';
const id = {koordP: randomUUID(), subP: randomUUID(), koordQ: randomUUID(), koordFremd: randomUUID(), mainP: randomUUID()};

const anfragen = [];
const server = createServer((req, res) => {
  let body = ''; req.on('data', (c) => { body += c; });
  req.on('end', () => {
    anfragen.push({pfad: req.url, auth: req.headers.authorization ?? null, body});
    res.setHeader('Content-Type', 'application/json');
    if (req.headers.authorization !== 'Bearer ' + KEY) { res.statusCode = 401; return res.end('{"error":"nope ' + (req.headers.authorization ?? '') + '"}'); }
    if (req.url === '/v1/models') return res.end(JSON.stringify({data: [{id: 'emb-a'}, {id: 'emb-b'}]}));
    if (req.url === '/v1/embeddings') return res.end(JSON.stringify({data: [{embedding: [0.1, 0.2]}], usage: {prompt_tokens: 7, completion_tokens: 0}}));
    res.statusCode = 404; res.end('{}');
  });
});

let core, pool, app;
const fc = async (p) => { try { await p; } catch (e) { return e.code; } return null; };
try {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const basis = 'http://127.0.0.1:' + server.address().port + '/v1';
  await admin.query('CREATE SCHEMA ' + schema);
  for (const t of ['agent_profil_schalter', 'model_registry', 'auth_accounts', 'agent_identitaeten']) await admin.query('CREATE TABLE ' + schema + '.' + t + ' (LIKE public.' + t + ' INCLUDING ALL)');
  const serials = await admin.query("SELECT table_name,column_name FROM information_schema.columns WHERE table_schema=$1 AND column_default LIKE 'nextval(%'", [schema]);
  for (const [i, r] of serials.rows.entries()) {
    await admin.query('CREATE SEQUENCE ' + schema + '.s' + i);
    await admin.query('ALTER TABLE ' + schema + '.' + r.table_name + ' ALTER COLUMN ' + r.column_name + " SET DEFAULT nextval('" + schema + '.s' + i + "'::regclass)");
  }
  const c = await admin.connect();
  try {
    await c.query('SET search_path=' + schema + ',public');
    for (const f of ['201_modell_endpunkte.sql', '202_modell_endpunkt_freigaben.sql', '204_modell_endpunkt_freigabekette.sql']) {
      const ddl = readFileSync(join(repo, 'packages/core/src/db/schema-sql', f), 'utf8');
      if (f.startsWith('204_')) {
        const spiegel = readFileSync(join(repo, 'packages/core/src/db/modell-endpunkt-freigabekette-schema.ts'), 'utf8');
        assert.equal(spiegel.split(String.fromCharCode(96))[1].trim(), ddl.trim(), '204 entspricht dem TS-Spiegel');
      }
      await c.query(ddl); await c.query(ddl);
    }
    await c.query("INSERT INTO auth_accounts (id, name, rolle) VALUES ($1,'Bestand','instanz_admin'), ($2,'Freund','account_nutzer')", [BESTAND, FREMD]);
    const ident = (i, project, rolle, konto) => c.query("INSERT INTO agent_identitaeten (id, project, name, agent_id, rolle, erstellt_von, account_id) VALUES ($1,$2,$3,$3,$4,'test',$5)", [i, project, 'n-' + i.slice(0, 8), rolle, konto]);
    await ident(id.koordP, P, 'koordinator', BESTAND); await ident(id.subP, P, 'subagent', BESTAND);
    await ident(id.koordQ, Q, 'koordinator', BESTAND); await ident(id.koordFremd, 'fremd-projekt', 'koordinator', FREMD);
    await ident(id.mainP, P, 'main', BESTAND);
    await c.query("INSERT INTO agent_profil_schalter(ebene,project,funktion,aktiv,grund,gesetzt_von) VALUES('global',NULL,'modell_endpunkte',true,'Test P33','user')");
  } finally { c.release(); }
  url.searchParams.set('options', '-c search_path=' + schema + ',public'); process.env.DATABASE_URL = url.href;
  core = await import(pathToFileURL(join(repo, 'packages/core/dist/index.js')).href);
  pool = core.getPool();

  // Rein
  assert.deepEqual(core.endpunktVariablen('ollama-lan'), {url: 'SYNAPSE_EP_OLLAMA_LAN_URL', key: 'SYNAPSE_EP_OLLAMA_LAN_KEY', modelle: 'SYNAPSE_EP_OLLAMA_LAN_MODELLE'}, 'Z1 Variablennamen');

  // Anlegen (Besitzer Bestand), testen, Modelle uebernehmen, Regel: emb-a nur einmal
  const e = await core.speichereEndpunkt({name: 'emb-lan', basis_url: basis, typ: 'embedding', schluessel: KEY, parameter: {modell_regeln: {'emb-a': {max_parallel: 1}}}}, 'user', BESTAND);
  assert.equal((await pool.query('SELECT account_id::text a FROM modell_endpunkte WHERE id=$1', [e.id])).rows[0].a, BESTAND, 'Z2 Besitzer gesetzt');
  assert.equal((await core.testeEndpunkt(e.id)).ok, true, 'Z3 Test ok (embedding ohne Chat)');
  await core.importiereModelle(e.id);

  // Sichten
  const sk = await core.koordinatorSicht({art: 'identity', identity_id: id.koordP});
  assert.equal(sk.endpunkte.length, 1, 'Z4 Koordinator sieht eigenen Endpunkt');
  assert.deepEqual(sk.endpunkte[0].modelle, ['emb-a', 'emb-b'], 'Z5 mit Modellen');
  assert.equal(sk.endpunkte[0].im_projekt, false, 'Z6 noch nicht im Projekt');
  assert.equal(JSON.stringify(sk).includes(basis), false, 'Z7 keine echte Adresse in der Sicht');
  assert.equal(JSON.stringify(sk).includes(KEY), false, 'Z8 kein Schluessel in der Sicht');
  assert.equal((await core.koordinatorSicht({art: 'identity', identity_id: id.koordFremd})).endpunkte.length, 0, 'Z9 fremdes Konto sieht nichts');
  assert.equal(await fc(core.koordinatorSicht({art: 'identity', identity_id: id.subP})), 'recht_fehlt', 'Z10 Subagent bekommt keine Details');
  assert.deepEqual(await core.agentenSicht(P), [], 'Z11 Projekt sieht noch nichts');

  // Freigabe
  assert.equal(await fc(core.gibProjektFrei({art: 'identity', identity_id: id.koordP}, {name: 'emb-lan'})), 'user_zustimmung_fehlt', 'Z12 ohne User-Zustimmung nicht');
  assert.equal(await fc(core.gibProjektFrei({art: 'identity', identity_id: id.subP}, {name: 'emb-lan', user_zustimmung: 'ja'})), 'recht_fehlt', 'Z13 Subagent darf nicht');
  assert.equal(await fc(core.gibProjektFrei({art: 'identity', identity_id: id.koordP}, {name: 'emb-lan', project: Q, user_zustimmung: 'ja'})), 'recht_fehlt', 'Z14 nur eigenes Projekt');
  assert.equal(await fc(core.gibProjektFrei({art: 'identity', identity_id: id.koordFremd}, {name: 'emb-lan', user_zustimmung: 'ja'})), 'endpunkt_unbekannt', 'Z15 fremdes Konto kennt ihn nicht');
  const fr = await core.gibProjektFrei({art: 'identity', identity_id: id.koordP}, {name: 'emb-lan', user_zustimmung: 'ja, okay'});
  assert.deepEqual([fr.freigegeben, fr.project], [true, P], 'Z16 freigegeben');
  assert.equal((await core.gibProjektFrei({art: 'identity', identity_id: id.koordP}, {name: 'emb-lan', user_zustimmung: 'ja'})).schon_frei, true, 'Z17 Wiederholung No-op');
  assert.equal((await pool.query("SELECT user_zustimmung FROM modell_endpunkt_projektfreigaben WHERE project=$1", [P])).rows[0].user_zustimmung, 'ja, okay', 'Z18 Wortlaut im Audit');
  const as = await core.agentenSicht(P);
  assert.deepEqual(as.map((x) => [x.name, x.typ, x.modelle.length]), [['emb-lan', 'embedding', 2]], 'Z19 Projekt sieht Endpunkt');
  assert.equal(JSON.stringify(as).includes('127.0.0.1') || 'regeln' in as[0] || 'last' in as[0], false, 'Z20 Agenten-Sicht ohne Adresse/Details');
  assert.deepEqual(await core.agentenSicht(Q), [], 'Z21 anderes Projekt sieht nichts');

  // Variablen + echte Durchleitungsroute
  const v = await core.variablenWerte(id.subP, 'https://synapse.test');
  assert.equal(v.SYNAPSE_EP_EMB_LAN_URL, 'https://synapse.test/api/endpunkte/emb-lan/v1', 'Z22 URL-Variable zeigt auf Synapse');
  assert.match(v.SYNAPSE_EP_EMB_LAN_KEY, /^sep_[0-9a-f]{64}$/, 'Z23 KEY-Variable ist Synapse-Token');
  assert.equal(v.SYNAPSE_EP_EMB_LAN_MODELLE, 'emb-a,emb-b', 'Z24 Modelle-Variable');
  assert.equal(JSON.stringify(v).includes(KEY), false, 'Z25 echter Schluessel nie in Variablen');
  assert.equal((await pool.query('SELECT count(*)::int n FROM modell_endpunkt_token WHERE hash=$1', [core.tokenHash(v.SYNAPSE_EP_EMB_LAN_KEY)])).rows[0].n, 1, 'Z26 nur Hash gespeichert');
  assert.equal(await fc(core.pruefeDurchleitung('anderer', v.SYNAPSE_EP_EMB_LAN_KEY)), 'token_ungueltig', 'Z27 Token gilt nur fuer seinen Endpunkt');

  const Fastify = requireApi('fastify');
  const {endpunktDurchleitungRoutes, sichererRestPfad} = await import(pathToFileURL(join(repo, 'packages/rest-api/dist/routes/endpunkt-durchleitung.js')).href);
  assert.equal(sichererRestPfad('../admin'), null, 'Z28 kein ..'); assert.equal(sichererRestPfad('embeddings'), 'embeddings', 'Z29 normaler Pfad');
  app = Fastify(); await app.register(endpunktDurchleitungRoutes); await app.ready();
  const ruf = (token, body = {model: 'emb-a', input: 'hallo'}) => app.inject({method: 'POST', url: '/api/endpunkte/emb-lan/v1/embeddings', headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json'}, payload: JSON.stringify(body)});
  const r1 = await ruf(v.SYNAPSE_EP_EMB_LAN_KEY);
  assert.equal(r1.statusCode, 200, 'Z30 Durchleitung ok: ' + r1.body);
  assert.deepEqual(JSON.parse(r1.body).data[0].embedding, [0.1, 0.2], 'Z31 Antwort des Dienstes');
  assert.equal(anfragen.at(-1).auth, 'Bearer ' + KEY, 'Z32 Synapse setzt echten Schluessel beim Dienst');
  assert.equal((await ruf('sep_' + '0'.repeat(64))).statusCode, 401, 'Z33 falsches Token 401');
  assert.equal((await app.inject({method: 'GET', url: '/api/endpunkte/emb-lan/v1/models'})).statusCode, 401, 'Z34 ohne Token 401');

  // Regeln je Modell: emb-a nur einmal gleichzeitig
  const b1 = await core.belegeModell(e.id, 'emb-a', P, id.subP);
  assert.equal(await fc(core.belegeModell(e.id, 'emb-a', P, id.subP)), 'modell_voll', 'Z35 nur einmal');
  const r2 = await ruf(v.SYNAPSE_EP_EMB_LAN_KEY);
  assert.deepEqual([r2.statusCode, JSON.parse(r2.body).error.code], [409, 'modell_voll'], 'Z36 Route meldet 409 modell_voll');
  await core.gibModellFrei(b1);
  assert.equal((await ruf(v.SYNAPSE_EP_EMB_LAN_KEY)).statusCode, 200, 'Z37 nach Freigabe wieder frei');
  const rest = (await pool.query('SELECT id::text, modell, seit, bis FROM modell_endpunkt_belegung WHERE bis > NOW()')).rows;
  assert.equal(rest.length, 0, 'Z38 Route gibt Belegung frei: ' + JSON.stringify(rest) + ' b1=' + b1);

  // Last
  const sk2 = await core.koordinatorSicht({art: 'identity', identity_id: id.koordP});
  const last = sk2.endpunkte[0].last.find((x) => x.project === P);
  assert.equal(last.aufrufe, 3, 'Z39 drei Aufrufe gezaehlt (2 ok, 1 Regel-409) – vor den Variablen-Aufrufen');
  assert.equal(last.fehler, 1, 'Z40 ein Fehler (409)');
  assert.equal(last.tokens_ein, 14, 'Z41 Tokens aus usage');
  assert.ok(sk2.endpunkte[0].letzte_nutzung, 'Z42 letzte Nutzung gesetzt');
  assert.deepEqual(sk2.endpunkte[0].projekte.map((x) => x.project), [P], 'Z43 Verteilung: Projekt P');
  assert.equal(sk2.endpunkte[0].im_projekt, true, 'Z44 im eigenen Projekt');

  // Job-Variablen (Schritt 3): Quelle fuer shell-Jobs
  assert.equal(core.darfSetzen('SYNAPSE_EP_X_KEY'), true, 'V1 EP erlaubt');
  assert.equal(core.darfSetzen('SYNAPSE_SEC_UNRAID_SSH_PASSWORT'), true, 'V2 SEC erlaubt');
  // LAN-Regel: eigene API-Adresse des Rechners einsetzen, oeffentliche als _INTERNET
  const pu = core.passeUrlVariablenAn({SYNAPSE_EP_A_URL: 'https://syn.example/api/endpunkte/a/v1', SYNAPSE_EP_A_KEY: 'sep_x', SYNAPSE_EP_A_MODELLE: 'm'}, 'http://192.168.50.65:3456/');
  assert.deepEqual(pu, {SYNAPSE_EP_A_URL: 'http://192.168.50.65:3456/api/endpunkte/a/v1', SYNAPSE_EP_A_URL_INTERNET: 'https://syn.example/api/endpunkte/a/v1', SYNAPSE_EP_A_KEY: 'sep_x', SYNAPSE_EP_A_MODELLE: 'm'}, 'V0a LAN-Adresse + Internet-Rueckfall');
  assert.deepEqual(core.passeUrlVariablenAn({SYNAPSE_EP_A_URL: 'https://syn.example/api/endpunkte/a/v1'}, 'https://syn.example'), {SYNAPSE_EP_A_URL: 'https://syn.example/api/endpunkte/a/v1'}, 'V0b gleiche Adresse: kein Rueckfall noetig');
  assert.deepEqual(core.passeUrlVariablenAn({SYNAPSE_EP_A_URL: 'https://syn.example/api/endpunkte/a/v1'}, null), {SYNAPSE_EP_A_URL: 'https://syn.example/api/endpunkte/a/v1'}, 'V0c ohne eigene Adresse unveraendert');
  assert.deepEqual(core.passeUrlVariablenAn({SYNAPSE_EP_A_URL: 'https://fremd/x'}, 'http://lan:1'), {SYNAPSE_EP_A_URL: 'https://fremd/x'}, 'V0d nur Durchleitungspfad');
  assert.equal(core.darfSetzen('SYNAPSE_EP_A_URL_INTERNET'), true, 'V0e Rueckfallname erlaubt');
  assert.equal(core.darfSetzen('PATH'), false, 'V3 PATH nie'); assert.equal(core.darfSetzen('DATABASE_URL'), false, 'V4 DATABASE_URL nie');
  process.env.SYNAPSE_PUBLIC_URL = 'https://synapse.test/';
  const jv = await core.ladeJobVariablen({project: P, identity_id: id.subP});
  assert.deepEqual(Object.keys(jv.werte).sort(), ['SYNAPSE_EP_EMB_LAN_KEY', 'SYNAPSE_EP_EMB_LAN_MODELLE', 'SYNAPSE_EP_EMB_LAN_URL'], 'V5 drei Variablen');
  assert.equal(jv.werte.SYNAPSE_EP_EMB_LAN_URL, 'https://synapse.test/api/endpunkte/emb-lan/v1', 'V6 URL ueber oeffentliche Basis');
  assert.deepEqual(jv.quellen, [{quelle: 'endpunkte', namen: Object.keys(jv.werte)}], 'V7 Quelle mit Namen');
  assert.deepEqual((await core.ladeJobVariablen({project: Q, identity_id: id.koordQ})).werte, {}, 'V8 anderes Projekt ohne Freigabe: nichts');
  assert.deepEqual((await core.ladeJobVariablen({project: P, identity_id: null})).werte, {}, 'V9 ohne Kennung: nichts');
  assert.deepEqual((await core.ladeJobVariablen({project: Q, identity_id: id.subP, identity_project: P})).werte, {}, 'V10 Visum-Job: nichts');
  delete process.env.SYNAPSE_PUBLIC_URL;
  const ohne = await core.ladeJobVariablen({project: P, identity_id: id.subP});
  assert.deepEqual([Object.keys(ohne.werte).length, ohne.quellen[0].fehler], [0, 'SYNAPSE_PUBLIC_URL fehlt oder ungueltig'], 'V11 ohne Basis: klarer Fehler, keine Werte');
  const r3 = await ruf(jv.werte.SYNAPSE_EP_EMB_LAN_KEY);
  assert.equal(r3.statusCode, 200, 'V12 Variablen-Token traegt durch die Route');

  // Werkzeug-Aktionen (Schritt 4): Identitaet NUR aus dem Principal des Aufrufs
  const als = (identity_id, project, fn) => core.mitAgentAufrufKontext({principal: {art: 'identity', identity_id, project, agent_id: 'n-' + identity_id.slice(0, 8)}, bezug: {modus: 'neu'}}, fn);
  const w = (identity_id, project, action, args = {}) => als(identity_id, project, () => core.endpunktWerkzeug(action, args));
  assert.equal((await core.endpunktWerkzeug('endpunkte', {})).error.code, 'kennung_fehlt', 'W1 ohne Principal: nichts');
  const wk = await w(id.koordP, P, 'endpunkte');
  assert.deepEqual([wk.success, wk.sicht, wk.endpunkte[0].name, wk.endpunkte[0].im_projekt], [true, 'koordinator', 'emb-lan', true], 'W2 Koordinator-Sicht');
  assert.ok(Array.isArray(wk.endpunkte[0].last), 'W3 Koordinator sieht Last');
  const ws = await w(id.subP, P, 'endpunkte');
  assert.deepEqual([ws.sicht, ws.endpunkte[0].name], ['agent', 'emb-lan'], 'W4 Agent-Sicht');
  assert.equal('last' in ws.endpunkte[0] || 'regeln' in ws.endpunkte[0] || 'parameter' in ws.endpunkte[0], false, 'W5 Agent ohne Details');
  assert.equal((await w(id.subP, P, 'endpunkt_freigeben', {name: 'emb-lan', user_zustimmung: 'ja'})).error.code, 'recht_fehlt', 'W6 Agent gibt nicht frei');
  assert.equal((await w(id.koordQ, Q, 'endpunkt_freigeben', {name: 'emb-lan'})).error.code, 'user_zustimmung_fehlt', 'W7 Koordinator ohne Zustimmung');
  const wq = await w(id.koordQ, Q, 'endpunkt_freigeben', {name: 'emb-lan', user_zustimmung: 'okay'});
  assert.deepEqual([wq.success, wq.project], [true, Q], 'W8 Koordinator Q gibt fuer Q frei');
  assert.equal((await w(id.koordQ, Q, 'endpunkt_entziehen', {name: 'emb-lan'})).entzogen, 1, 'W9 und entzieht wieder');
  assert.equal((await w(id.subP, P, 'endpunkt_einrichten', {name: 'x', basis_url: 'http://a/v1'})).error.code, 'recht_fehlt', 'W10 Einrichten nur Hauptagent');
  assert.equal((await w(id.koordP, P, 'endpunkt_einrichten', {name: 'x', basis_url: 'http://a/v1'})).error.code, 'recht_fehlt', 'W11 auch Koordinator nicht');
  const neu = await w(id.mainP, P, 'endpunkt_einrichten', {schritt: 'anlegen', name: 'main-lan', basis_url: basis.replace('127.0.0.1', 'localhost'), typ: 'embedding', schluessel: KEY});
  assert.deepEqual([neu.success, neu.endpunkt.name, neu.endpunkt.hat_schluessel], [true, 'main-lan', true], 'W12 Hauptagent legt an');
  assert.equal(JSON.stringify(neu).includes(KEY), false, 'W13 Schluessel geht nicht zurueck');
  assert.equal((await pool.query('SELECT account_id::text a FROM modell_endpunkte WHERE name=$1', ['main-lan'])).rows[0].a, BESTAND, 'W14 gehoert dem Konto des Users');
  assert.equal((await w(id.mainP, P, 'endpunkt_einrichten', {schritt: 'testen', id: neu.endpunkt.id})).test.ok, true, 'W15 Hauptagent testet');
  assert.deepEqual((await w(id.mainP, P, 'endpunkt_einrichten', {schritt: 'importieren', id: neu.endpunkt.id, modelle: ['emb-b']})).importiert, ['ep-main-lan-emb-b'], 'W16 Hauptagent uebernimmt Modell');
  assert.equal((await w(id.mainP, P, 'endpunkt_einrichten', {schritt: 'testen'})).error.code, 'id_fehlt', 'W17 ohne id');
  assert.equal((await w(id.mainP, P, 'endpunkt_einrichten', {schritt: 'loeschen', id: neu.endpunkt.id})).error.code, 'schritt_ungueltig', 'W18 kein Loeschen per Werkzeug');
  await core.loescheEndpunkt(neu.endpunkt.id);

  // Entzug wirkt sofort
  assert.equal(await fc(core.entzieheProjekt({art: 'identity', identity_id: id.koordQ}, {name: 'emb-lan', project: P})), 'recht_fehlt', 'Z45 fremder Koordinator entzieht nicht');
  assert.equal((await core.entzieheProjekt({art: 'identity', identity_id: id.koordP}, {name: 'emb-lan'})).entzogen, 1, 'Z46 entzogen');
  assert.equal((await ruf(v.SYNAPSE_EP_EMB_LAN_KEY)).statusCode, 401, 'Z47 Token nach Entzug ungueltig');
  assert.deepEqual(await core.agentenSicht(P), [], 'Z48 Projekt sieht nichts mehr');

  // Teilen mit anderem Konto
  assert.equal(await fc(core.teileMitKonto({art: 'identity', identity_id: id.koordP}, {name: 'emb-lan', account_id: FREMD})), 'recht_fehlt', 'Z49 nur User teilt');
  assert.equal((await core.teileMitKonto({art: 'user', account_id: BESTAND}, {name: 'emb-lan', account_id: FREMD})).geaendert, true, 'Z50 geteilt');
  const sf = await core.koordinatorSicht({art: 'identity', identity_id: id.koordFremd});
  assert.deepEqual(sf.endpunkte.map((x) => [x.name, x.eigen]), [['emb-lan', false]], 'Z51 Freund sieht geteilten Endpunkt (nicht eigen)');
  assert.deepEqual((await core.listeEndpunkte(FREMD)).map((x) => x.name), ['emb-lan'], 'Z52 Web-Liste des Freundes');
  assert.equal(await fc(core.pruefeEndpunktKonto(e.id, FREMD, true)), 'recht_fehlt', 'Z53 Freund aendert nicht');
  assert.equal(await fc(core.pruefeEndpunktKonto(e.id, FREMD, false)), null, 'Z54 Freund darf testen');
  assert.equal(await fc(core.pruefeEndpunktKonto(e.id, randomUUID(), false)), 'endpunkt_unbekannt', 'Z55 Unbeteiligte sehen ihn nicht');
  const fremdProjekt = 'fremd-projekt';
  const empfaenger = {art: 'identity', identity_id: id.koordFremd};
  const besitzer = {art: 'user', account_id: BESTAND};
  const ziel = {name: 'emb-lan', account_id: FREMD};
  assert.equal((await core.gibProjektFrei(empfaenger, {name: 'emb-lan', user_zustimmung: 'ja'})).freigegeben, true);
  const grant = (await pool.query('SELECT konto_freigabe_id FROM modell_endpunkt_projektfreigaben WHERE project=$1', [fremdProjekt])).rows[0];
  assert.ok(grant.konto_freigabe_id);
  assert.deepEqual(await core.agentenSicht(fremdProjekt, BESTAND), []);
  const delegiert = (await core.variablenWerte(id.koordFremd, 'https://synapse.test')).SYNAPSE_EP_EMB_LAN_KEY;
  assert.equal((await ruf(delegiert)).statusCode, 200);
  assert.equal((await core.teileMitKonto(besitzer, {...ziel, entziehen: true})).geaendert, true);
  assert.equal((await ruf(delegiert)).statusCode, 401);
  assert.deepEqual(await core.variablenWerte(id.koordFremd, 'https://synapse.test'), {});
  assert.deepEqual(await core.listeEndpunkte(FREMD), [], 'Z57 Freund sieht nichts mehr');

  await core.teileMitKonto(besitzer, ziel);
  assert.deepEqual(await core.variablenWerte(id.koordFremd, 'https://synapse.test'), {}, 'Neues Teilen belebt keine alte Projektfreigabe wieder');
  await core.gibProjektFrei(empfaenger, {name: 'emb-lan', user_zustimmung: 'ja'});
  const delegiertNeu = (await core.variablenWerte(id.koordFremd, 'https://synapse.test')).SYNAPSE_EP_EMB_LAN_KEY;
  assert.equal((await ruf(delegiertNeu)).statusCode, 200);
  assert.equal((await core.gibProjektFrei(besitzer, {name: 'emb-lan', project: fremdProjekt})).freigegeben, true);
  const direkt = (await core.variablenWerte(id.koordFremd, 'https://synapse.test')).SYNAPSE_EP_EMB_LAN_KEY;
  await core.teileMitKonto(besitzer, {...ziel, entziehen: true});
  assert.equal((await ruf(delegiertNeu)).statusCode, 401);
  assert.equal((await ruf(direkt)).statusCode, 200, 'Unabhängige direkte Freigabe bleibt gültig');
  assert.equal((await ruf(delegiert)).statusCode, 401);
  console.log('OK modell-endpunkt-zugriff-p33');
} finally {
  await app?.close().catch(() => {});
  server.close();
  await pool?.end().catch(() => {});
  await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE').catch(() => {});
  await admin.end();
}
