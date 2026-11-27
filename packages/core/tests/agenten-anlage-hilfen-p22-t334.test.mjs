/**
 * P22-T334 (Befund 383be560, Freigabe Koordinator 09.11.2026): Hilfen beim Anlegen/Starten von Agenten aus Chats.
 * Prueft packages/core/src/services/agenten-anlage-hilfen.ts und die Katalogeintraege in agent-profil-schalter.ts:
 *   A Katalog: drei neue Schalter nicht freigegeben/nur ausdruecklich; das Agentenverwaltungs-Paket ist Standard EIN in aktiven
 *     Projekten (P22-T311, keine Ausnahme) - Regressionsschutz fuer K6
 *   B K4 Schalter AUS = Bestand (null)
 *   C K4 Ableitung: Aufrufer-Startort container, Ziel-Startort daemon/container, Modell ohne Container-Runtime, spawn_batch, Standard
 *   D K4 PC-Daemon: ohne Lebenszeichen Abweisung pc_daemon_nicht_verbunden mit Beispiel/Debug, mit frischem Lebenszeichen null
 *   E K4 mitSpawnOrt packt die MCP-Huelle aus und nennt ort/ort_quelle
 *   F K6 agentenverwaltungStand: alle sechs, fehlende auf einmal; ergaenzeFehlerHilfen nur bei Fehlschlag und Schalter EIN
 *   G K10 Projektname ohne Gross-/Kleinschreibung (nur mit Schalter, genau ein Treffer, exakt/unbekannt/'*' unveraendert), Beispielaufruf
 *   H K5 Container-Kontingent: ohne Zeile Standard 0, mit kontingent_unbegrenzt + aktivem Projekt unbegrenzt, gesetzte Zeile gewinnt,
 *     inaktives Projekt bleibt 0 (User-Entscheidung 09.11.2026)
 *   I K7 API-Modelle fuer Koordinatoren: Schalter AUS/andere Rolle = null (Bestand), EIN + Koordinator = api_lauf_ueber_laufwahl mit Blockern
 * Aufruf (Repo-Root, nach Build von core):
 *   DATABASE_URL=postgresql://...@<host>:5433/synapse_test node packages/core/tests/agenten-anlage-hilfen-p22-t334.test.mjs
 */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {pruefeTestDbUrl} from '../../../scripts/lib/test-db-schutz.mjs';
pruefeTestDbUrl('P22-T334');
const url = new URL(process.env.DATABASE_URL);
assert.equal(url.pathname, '/synapse_test', 'P22-T334: nur gegen synapse_test');
const schema = 'p22t334_' + randomUUID().replaceAll('-', '');
const P = 'p22-t334-' + randomUUID().slice(0, 8);
url.searchParams.set('options', '-c search_path=' + schema + ',public');
const repo = new URL('../../../', import.meta.url);
const load = p => import(new URL(p, repo).href);
Object.assign(process.env, {DATABASE_URL: url.toString(), SYNAPSE_DATABASE_URL: url.toString(), SYNAPSE_SCHEMA: 'aus', SYNAPSE_W1B_GATE_TTL_MS: '0',
  QDRANT_URL: 'http://127.0.0.1:9', OLLAMA_URL: 'http://127.0.0.1:9'});

let pass = 0;
// Herkunft je Pruefung (regel-tests-mit-herkunft-kommentieren): Label = Task + Teil; bei Fehlschlag Debugzeile.
const ok = (cond, label, detail) => {
  if (!cond) console.error('DEBUG ' + label + ' | tatsaechlich: ' + JSON.stringify(detail ?? null).slice(0, 1500));
  assert.ok(cond, label);
  pass++; console.log('PASS ' + label);
};

let pool;
try {
  pool = (await load('packages/core/dist/db/client.js')).getPool();
  await pool.query('CREATE SCHEMA "' + schema + '"');
  for (const t of ['agent_profil_schalter', 'agent_identitaeten', 'agent_profil_schalter_ziel', 'agent_profil_schalter_ziel_verlauf', 'projects',
    'intern_schalter', 'agent_namens_aliase', 'daemon_heartbeats', 'projekt_agenten_kontingent']) {
    const ex = await pool.query("SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename=$1", [t]);
    if (ex.rows.length) await pool.query('CREATE TABLE "' + schema + '"."' + t + '" (LIKE public."' + t + '" INCLUDING ALL)');
  }
  const S = await load('packages/core/dist/services/agent-profil-schalter.js');
  const H = await load('packages/core/dist/services/agenten-anlage-hilfen.js');
  const B = await load('packages/core/dist/services/agent-bezug.js');
  const USER = {system: 'user'};
  const setze = (e) => S.setzeProfilProduktSchalter({grund: 'P22-T334 Testlauf', ...e}, USER);
  await pool.query("INSERT INTO projects (name, hostname, path, created_at, last_access, enabled) VALUES ($1,'t334-host','/tmp/'||$1,NOW(),NOW(),true)", [P]);
  S.leereProjektAktivPuffer();
  const ident = async (name, startOrt) => {
    const id = randomUUID();
    await pool.query("INSERT INTO agent_identitaeten (id, project, name, agent_id, rolle, erstellt_von, start_ort) VALUES ($1,$2,$3,$3,'koordinator','t334',$4)",
      [id, P, name, startOrt]);
    return id;
  };
  const BEZUG = {modus: 'beide', standard: 'alt', quelle: 'standard', bis: null, letzter_fehler: null};
  const als = (identityId, fn) => B.mitAgentAufrufKontext({principal: identityId ? {art: 'identity', project: P, agent_id: 'koord', identity_id: identityId,
    rolle: 'koordinator', modell: null, context_epoch: 0, lauf_id: null} : null, bezug: BEZUG}, fn);

  // A Katalog (K6 Regressionsschutz, neue Schalter Std AUS)
  const NEU = [H.SPAWN_ORT_ABLEITEN_FUNKTION, H.AGENTENVERWALTUNG_STAND_FUNKTION, H.AUFRUF_HILFEN_FUNKTION];
  ok(NEU.every(f => S.PROFIL_PRODUKT_FUNKTIONEN.includes(f) && S.NICHT_FREIGEGEBEN.includes(f) && S.NUR_AUSDRUECKLICH.includes(f)
    && !S.schalterKatalogEintrag(f).standard_aktive_projekte), 'P22-T334 A neue Schalter im Katalog, nicht freigegeben, nur ausdruecklich', NEU.map(S.schalterKatalogEintrag));
  ok(H.AGENTENVERWALTUNG_PAKET.length === 6 && H.AGENTENVERWALTUNG_PAKET.every(f => S.schalterKatalogEintrag(f).standard_aktive_projekte
    && S.schalterKatalogEintrag(f).ausnahme_grund === null), 'P22-T334 A Agentenverwaltungs-Paket Standard EIN in aktiven Projekten (P22-T311)',
    H.AGENTENVERWALTUNG_PAKET.map(S.schalterKatalogEintrag));

  // B K4 AUS = Bestand
  const KOORD = await ident('koord', 'container');
  ok(await als(KOORD, () => H.waehleSpawnOrt({project: P, action: 'spawn', name: 'neu-1', model: 'sonnet'})) === null, 'P22-T334 B K4 Schalter AUS: null (Bestand)');

  // C K4 Ableitung
  await setze({ebene: 'projekt', project: P, funktion: H.SPAWN_ORT_ABLEITEN_FUNKTION, aktiv: true});
  let w = await als(KOORD, () => H.waehleSpawnOrt({project: P, action: 'spawn', name: 'neu-1', model: 'sonnet'}));
  ok(w?.ort === 'container' && w.quelle === 'aufrufer_startort' && w.debug.aufrufer_startort === 'container',
    'P22-T334 C K4 Aufrufer im Container -> container (Befund lb-feldart-datei 16:50)', w);
  w = await als(KOORD, () => H.waehleSpawnOrt({project: P, action: 'spawn', name: 'neu-2', model: 'gemini-zzz-t334'}));
  ok(w?.ort === 'pc' && w.quelle === 'standard' && w.debug.container_verworfen?.grund === 'modell_ohne_container_runtime',
    'P22-T334 C K4 Modell ohne Container-Runtime -> pc mit Debug', w);
  await ident('pc-agent', 'daemon');
  w = await als(KOORD, () => H.waehleSpawnOrt({project: P, action: 'spawn', name: 'pc-agent', model: 'sonnet'}));
  ok(w?.ort === 'pc' && w.quelle === 'ziel_startort', 'P22-T334 C K4 Ziel-Startort daemon gewinnt vor Aufrufer', w);
  await ident('ct-agent', 'container');
  w = await als(null, () => H.waehleSpawnOrt({project: P, action: 'spawn', name: 'ct-agent', model: 'haiku'}));
  ok(w?.ort === 'container' && w.quelle === 'ziel_startort', 'P22-T334 C K4 Ziel-Startort container ohne Aufrufer', w);
  w = await als(null, () => H.waehleSpawnOrt({project: P, action: 'spawn', name: 'neu-3', model: 'sonnet'}));
  ok(w?.ort === 'pc' && w.quelle === 'standard', 'P22-T334 C K4 ohne Hinweis Standard pc', w);
  w = await als(KOORD, () => H.waehleSpawnOrt({project: P, action: 'spawn_batch', specialists: [{name: 'b1', model: 'sonnet'}, {name: 'b2', model: 'haiku'}]}));
  ok(w?.ort === 'container' && w.quelle === 'aufrufer_startort', 'P22-T334 C K4 spawn_batch mit Container-Modellen -> container', w);

  // D K4 PC-Daemon
  const wahlPc = {ort: 'pc', quelle: 'standard', debug: {schalter: H.SPAWN_ORT_ABLEITEN_FUNKTION}};
  let ab = await H.pcDaemonAbweisung(P, wahlPc, 'spawn');
  ok(ab?.success === false && ab.error === 'pc_daemon_nicht_verbunden' && ab.ort === 'pc' && ab.ort_debug?.pc_daemon?.verbunden === false
    && String(ab.beispiel).includes('ort:"container"'), 'P22-T334 D K4 ohne PC-Daemon sofort abweisen (statt 30 s expired)', ab);
  await pool.query("INSERT INTO daemon_heartbeats (project, hostname, daemon_pid, last_seen) VALUES ($1,'t334-pc',1,NOW())", [P]);
  ab = await H.pcDaemonAbweisung(P, wahlPc, 'spawn');
  ok(ab === null, 'P22-T334 D K4 mit frischem Lebenszeichen keine Abweisung', ab);

  // E K4 mitSpawnOrt
  const huelle = {content: [{type: 'text', text: JSON.stringify({success: true, specialist: {name: 'x'}})}]};
  const m = await H.mitSpawnOrt(huelle, {ort: 'pc', quelle: 'ziel_startort', debug: {a: 1}});
  ok(m.success === true && m.specialist?.name === 'x' && m.ort === 'pc' && m.ort_quelle === 'ziel_startort' && m.ort_debug?.a === 1,
    'P22-T334 E K4 Antwort nennt ort/ort_quelle (Huelle ausgepackt)', m);

  // F K6 Stand Agentenverwaltung
  const fehl = {success: false, error: 'kontingent_erreicht'};
  let f = await H.ergaenzeFehlerHilfen(fehl, {tool: 'specialist', action: 'spawn', project: P});
  ok(f.agentenverwaltung === undefined && f.beispiel === undefined, 'P22-T334 F K6/K10 Schalter AUS: Fehlantwort unveraendert', f);
  await setze({ebene: 'projekt', project: P, funktion: H.AGENTENVERWALTUNG_STAND_FUNKTION, aktiv: true});
  await setze({ebene: 'projekt', project: P, funktion: 'spezialisten_container', aktiv: true});
  f = await H.ergaenzeFehlerHilfen(fehl, {tool: 'specialist', action: 'spawn', project: P});
  const st = f.agentenverwaltung;
  ok(st?.schalter?.length === 6 && !st.fehlend.includes('spezialisten_container') && st.fehlend.includes('profilverwaltung')
    && st.vollstaendig === false && String(st.hinweis).includes('profil_schalter_setzen'),
    'P22-T334 F K6 alle sechs Schalter, die fehlenden auf einmal', st);
  const erfolg = {success: true, x: 1};
  ok(await H.ergaenzeFehlerHilfen(erfolg, {tool: 'specialist', action: 'spawn', project: P}) === erfolg, 'P22-T334 F K6 Erfolg unveraendert');
  ok((await H.ergaenzeFehlerHilfen(fehl, {tool: 'plan', action: 'get', project: P})).agentenverwaltung === undefined,
    'P22-T334 F K6 nur fuer spawn/spawn_batch/agent_vorbereiten');

  // G K10 Projektname + Beispiel
  ok(await H.loeseProjektnameAuf(P.toUpperCase()) === null, 'P22-T334 G K10 Schalter AUS: keine Aufloesung');
  await setze({ebene: 'global', funktion: H.AUFRUF_HILFEN_FUNKTION, aktiv: true});
  const a = await H.loeseProjektnameAuf(P.toUpperCase());
  ok(a?.project === P && a.eingabe === P.toUpperCase() && a.hinweis.includes(P), 'P22-T334 G K10 Gross-/Kleinschreibung aufgeloest (Befund siedler-realoadet)', a);
  ok(await H.loeseProjektnameAuf(P) === null && await H.loeseProjektnameAuf(P + '-gibts-nicht') === null && await H.loeseProjektnameAuf('*') === null
    && await H.loeseProjektnameAuf(undefined) === null, 'P22-T334 G K10 exakt/unbekannt/*/ohne Projekt unveraendert');
  f = await H.ergaenzeFehlerHilfen({success: false, error: 'invalid_spawn_args'}, {tool: 'specialist', action: 'spawn', project: P});
  ok(String(f.beispiel).startsWith('specialist(action:"spawn"'), 'P22-T334 G K10 Beispielaufruf in der Fehlantwort', f);
  f = await H.ergaenzeFehlerHilfen({success: false, error: 'grund_fehlt'}, {tool: 'admin', action: 'agent_vorbereiten', project: P});
  ok(String(f.beispiel).includes('grund:'), 'P22-T334 G K10 Beispiel agent_vorbereiten nennt grund', f);

  // H K5 Container-Kontingent (User: unbegrenzt in aktiven Projekten ohne Zeile)
  const AC = await load('packages/core/dist/services/agent-container.js');
  const INAKTIV = P + '-aus';
  await pool.query("INSERT INTO projects (name, hostname, path, created_at, last_access, enabled) VALUES ($1,'t334-host','/tmp/'||$1,NOW(),NOW(),false)", [INAKTIV]);
  S.leereProjektAktivPuffer();
  let kt = await AC.leseContainerKontingent(P);
  ok(kt.container_agenten_max === 0 && kt.quelle === 'standard' && !kt.unbegrenzt, 'P22-T334 H K5 Schalter AUS: Standard 0 (Bestand)', kt);
  await setze({ebene: 'global', funktion: H.KONTINGENT_UNBEGRENZT_FUNKTION, aktiv: true});
  kt = await AC.leseContainerKontingent(P);
  ok(kt.unbegrenzt === true && kt.quelle === 'unbegrenzt_aktives_projekt' && kt.container_agenten_max === H.KONTINGENT_UNBEGRENZT_WERT
    && kt.debug?.projekt_aktiv === true, 'P22-T334 H K5 aktives Projekt ohne Zeile: unbegrenzt', kt);
  kt = await AC.leseContainerKontingent(INAKTIV);
  ok(kt.container_agenten_max === 0 && !kt.unbegrenzt && kt.debug?.projekt_aktiv === false, 'P22-T334 H K5 inaktives Projekt bleibt 0', kt);
  await pool.query("INSERT INTO projekt_agenten_kontingent (project, container_agenten_max, gesetzt_von, grund) VALUES ($1, 2, 'user', 'P22-T334 Test')", [P]);
  kt = await AC.leseContainerKontingent(P);
  ok(kt.container_agenten_max === 2 && kt.quelle === 'gesetzt' && !kt.unbegrenzt, 'P22-T334 H K5 gesetzte Zeile gilt weiter', kt);

  // I K7 API-Modelle fuer Koordinatoren
  const zKoord = {identity_id: KOORD, project: P, rolle: 'koordinator', agent_id: 'koord'};
  ok(await H.apiKoordinatorWeg(zKoord, 'x', 'openrouter') === null, 'P22-T334 I K7 Schalter AUS: null (Bestand api_runtime_nicht_verfuegbar)');
  await setze({ebene: 'projekt', project: P, funktion: H.API_RUNTIME_KOORDINATOREN_FUNKTION, aktiv: true});
  ok(await H.apiKoordinatorWeg({...zKoord, rolle: 'subagent'}, 'x', 'openrouter') === null, 'P22-T334 I K7 nur Koordinatoren');
  const weg = await H.apiKoordinatorWeg(zKoord, 'x', 'openrouter');
  ok(weg?.success === false && weg.error === 'api_lauf_ueber_laufwahl' && Array.isArray(weg.blocker) && weg.laufwahl?.route === H.API_LAUFWAHL_ROUTE
    && weg.laufwahl.felder.identity_id === KOORD && weg.debug?.schalter === H.API_RUNTIME_KOORDINATOREN_FUNKTION,
    'P22-T334 I K7 Koordinator: Weg ueber die Laufwahl samt Blockern statt pauschalem Nein', weg);
  ok(weg.blocker.includes('api_freigabe_fehlt') || typeof weg.debug?.stand_fehler === 'string', 'P22-T334 I K7 ohne Freigabe als Blocker genannt (Freigabe je Projekt bleibt)', weg);

  console.log(`P22-T334: ${pass} Pruefungen bestanden`);
} finally {
  if (pool) {
    await pool.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE').catch(() => {});
    await pool.end().catch(() => {});
  }
}
