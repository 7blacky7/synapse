/**
 * P22-T287 Wiederaufnahme 26.11.2026 (Plan 38335, User-Grundsatz 07e01c38: jede Kennung einzeln, ohne eingebaute Ausnahmen).
 * Je umgestellter Lesestelle: Kennung A AUS / Kennung B EIN im SELBEN Projekt, dritte Kennung C ohne Regel = Bestand,
 * Mechanik schalter_identitaet AUS = Bestand (Regeln wirkungslos).
 *   A ziel-aufrufer-regel.ts zielRegelFuer: warteschlangen_stau, aufruf_hilfen, agentenverwaltung_stand, reverse_leser_hinweise,
 *     chat_get_eigene (ausdrueckliches Ziel und Aufrufkontext)
 *   B T1 tool-liste-verbindung.ts leseToolListeSchalter(project, identity_id), agent-kennung-texte.ts leseAgentKennungWerbung,
 *     fall-skills.ts leseFallSkillSchalter('kurz', project, ziel) / wendeKurzeBeschreibungenAn
 *   C T2 artefakt-katalog.ts artefaktDateiSchalter(funktion, project, ziel)
 *   D B2 agent-zuschnitt-kontext.ts hinweisAktiv: eigener Aufrufer auch per identity_id/abweichender Schreibweise
 *   E B3 hinweis-katalog.ts: schalter_quelle und index_folgt katalogisiert und abschaltbar
 *   F Mechanik AUS: alle Lesestellen wieder Bestand
 * Geschrieben, NICHT ausgefuehrt (Build-/Pruefbetrieb aus, Koordinator 26.11.2026).
 * Aufruf (Repo-Root, nach Build von core):
 *   DATABASE_URL=postgresql://...@<host>:5433/synapse_test node packages/core/tests/ziel-kennung-p22-t287.test.mjs
 */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {pruefeTestDbUrl} from '../../../scripts/lib/test-db-schutz.mjs';
pruefeTestDbUrl('P22-T287');
const url = new URL(process.env.DATABASE_URL);
assert.equal(url.pathname, '/synapse_test', 'P22-T287: nur gegen synapse_test');
const schema = 'p22t287k_' + randomUUID().replaceAll('-', '');
const P = 'p22-t287k-' + randomUUID().slice(0, 8);
url.searchParams.set('options', '-c search_path=' + schema + ',public');
const repo = new URL('../../../', import.meta.url);
const load = p => import(new URL(p, repo).href);
Object.assign(process.env, {DATABASE_URL: url.toString(), SYNAPSE_DATABASE_URL: url.toString(), SYNAPSE_SCHEMA: 'aus', SYNAPSE_W1B_GATE_TTL_MS: '0',
  QDRANT_URL: 'http://127.0.0.1:9', OLLAMA_URL: 'http://127.0.0.1:9'});

let pass = 0;
const ok = (cond, label, detail) => {
  if (!cond) console.error('DEBUG ' + label + ' | tatsaechlich: ' + JSON.stringify(detail ?? null).slice(0, 1500));
  assert.ok(cond, label);
  pass++; console.log('PASS ' + label);
};

let pool;
try {
  const core = await load('packages/core/dist/index.js');
  pool = (await load('packages/core/dist/db/client.js')).getPool();
  await pool.query('CREATE SCHEMA "' + schema + '"');
  for (const t of ['agent_profil_schalter', 'agent_identitaeten', 'agent_typen', 'agent_identitaet_audit', 'agent_sessions',
    'agent_typ_revisionen', 'agent_profil_revisionen', 'intern_schalter']) {
    const ex = await pool.query("SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename=$1", [t]);
    if (ex.rows.length) await pool.query('CREATE TABLE "' + schema + '"."' + t + '" (LIKE public."' + t + '" INCLUDING ALL)');
  }
  await pool.query(core.AGENT_PROFIL_SCHALTER_ZIEL_SCHEMA_SQL);
  const S = await load('packages/core/dist/services/agent-profil-schalter.js');
  const Z = await load('packages/core/dist/services/agent-profil-schalter-ziel.js');
  const R = await load('packages/core/dist/services/ziel-aufrufer-regel.js');
  const TL = await load('packages/core/dist/services/tool-liste-verbindung.js');
  const KT = await load('packages/core/dist/services/agent-kennung-texte.js');
  const FS = await load('packages/core/dist/services/fall-skills.js');
  const AK = await load('packages/core/dist/services/artefakt-katalog.js');
  const ZK = await load('packages/core/dist/services/agent-zuschnitt-kontext.js');
  const HK = await load('packages/core/dist/services/hinweis-katalog.js');
  const USER = {art: 'user'};
  const ident = (id, agent) => pool.query(
    'INSERT INTO agent_identitaeten (id, project, name, agent_id, rolle, erstellt_von) VALUES ($1,$2,$3,$4,$5,$6)', [id, P, agent, agent, 'subagent', 'test']);
  const projektSchalter = (funktion, aktiv) => S.setzeProfilProduktSchalter({ebene: 'projekt', project: P, funktion, aktiv, grund: 'P22-T287 Testlauf'}, {system: 'user'});
  const regel = (funktion, id, aktiv) => Z.setzeZielSchalter({project: P, funktion, ebene: 'identitaet', ziel: id, aktiv, grund: 'P22-T287 Testlauf Kennung'}, USER);
  const BEZUG = {modus: 'beide', standard: 'alt', quelle: 'standard', bis: null, letzter_fehler: null};
  const principal = (id, agent) => ({art: 'identity', project: P, agent_id: agent, identity_id: id, rolle: 'subagent', modell: null, context_epoch: 0, lauf_id: null});
  const imKontext = (p, fn) => core.mitAgentAufrufKontext({bezug: BEZUG, principal: p}, fn);
  const leerePuffer = () => { TL.leereToolListeSchalterPuffer(); FS.leereFallSkillSchalterPuffer(); };

  const A = 'id-kennung-a', B = 'id-kennung-b', C = 'id-kennung-c';
  await ident(A, 'code-a'); await ident(B, 'code-b'); await ident(C, 'code-c');
  await projektSchalter('schalter_identitaet', true);

  const FUNKTIONEN = ['warteschlangen_stau', 'aufruf_hilfen', 'agentenverwaltung_stand', 'reverse_leser_hinweise', 'chat_get_eigene',
    'tool_liste_je_verbindung', 'agent_kennung_werbung', 'tool_beschreibungen_kurz', 'tool_antwort_ueberlauf', 'artefakt_dateien'];
  for (const f of FUNKTIONEN) { await regel(f, A, false); await regel(f, B, true); }
  leerePuffer();

  // A zielRegelFuer -------------------------------------------------------------------------------------------
  for (const f of FUNKTIONEN.slice(0, 5)) {
    ok(await R.zielRegelFuer(f, P, {identity_id: A}) === false && await R.zielRegelFuer(f, P, {identity_id: B}) === true
      && await R.zielRegelFuer(f, P, {identity_id: C}) === null, 'P22-T287 A ziel-aufrufer-regel.ts ' + f + ': A AUS, B EIN, C Bestand (null)');
  }
  ok(await imKontext(principal(A, 'code-a'), () => R.zielRegelFuer('warteschlangen_stau', P)) === false
    && await imKontext(principal(B, 'code-b'), () => R.zielRegelFuer('warteschlangen_stau', P)) === true,
    'P22-T287 A zielRegelFuer ohne Ziel = Aufrufer aus dem Kontext (tool-antwort.ts Stau-Hinweis)');
  ok(await R.zielRegelFuer('warteschlangen_stau', null, {identity_id: A}) === null, 'P22-T287 A ohne Projekt = Bestand');

  // B T1 tools/list je Verbindung ------------------------------------------------------------------------------
  await projektSchalter('tool_liste_je_verbindung', true);
  leerePuffer();
  const tlA = await TL.leseToolListeSchalter(P, A), tlB = await TL.leseToolListeSchalter(P, B), tlC = await TL.leseToolListeSchalter(P, C), tlP = await TL.leseToolListeSchalter(P);
  ok(tlA.aktiv === false && tlA.ziel_ebene === 'identitaet' && tlB.aktiv === true && tlC.aktiv === true && tlP.aktiv === true,
    'P22-T287 B tool-liste-verbindung.ts: Projekt EIN, Kennung A AUS, B EIN, C/ohne Kennung = Projekt', {tlA, tlB, tlC, tlP});
  ok(await KT.leseAgentKennungWerbung(P, A) === false && await KT.leseAgentKennungWerbung(P, B) === true && await KT.leseAgentKennungWerbung(P) === false,
    'P22-T287 B agent-kennung-texte.ts: A AUS, B EIN, ohne Kennung Projektsicht (Standard AUS)');
  const kA = await FS.leseFallSkillSchalter('kurz', P, {identity_id: A}), kB = await FS.leseFallSkillSchalter('kurz', P, {identity_id: B});
  const kOhne = await imKontext(principal(B, 'code-b'), () => FS.leseFallSkillSchalter('kurz', P));
  ok(kA.aktiv === false && kB.aktiv === true && kOhne.aktiv === false,
    'P22-T287 B fall-skills.ts kurz: nur ausdrueckliches Ziel (A AUS, B EIN); Aufrufkontext ohne Ziel bleibt Projektsicht', {kA, kB, kOhne});
  const defs = [{name: 't', description: 'Langer Text. Zweiter Satz mit mehr Inhalt.', inputSchema: {properties: {}}}];
  ok(JSON.stringify(await FS.wendeKurzeBeschreibungenAn(defs, P, {identity_id: A})) === JSON.stringify(defs),
    'P22-T287 B wendeKurzeBeschreibungenAn: Kennung A (AUS) bekommt die unveraenderten Definitionen');

  // C T2 Ueberlauf/Artefakt-Dateien je Aufrufer -------------------------------------------------------------------
  await projektSchalter('tool_antwort_ueberlauf', true);
  const uA = await AK.artefaktDateiSchalter('tool_antwort_ueberlauf', P, {identity_id: A}), uB = await AK.artefaktDateiSchalter('tool_antwort_ueberlauf', P, {identity_id: B});
  const uStatus = await AK.artefaktDateiSchalter('tool_antwort_ueberlauf', P);
  ok(uA.aktiv === false && uB.aktiv === true && uStatus.aktiv === true, 'P22-T287 C artefakt-katalog.ts: Ueberlauf A AUS, B EIN, Status ohne Ziel = Projekt', {uA, uB, uStatus});
  const dA = await AK.artefaktDateiSchalter('artefakt_dateien', P, {identity_id: A}), dB = await AK.artefaktDateiSchalter('artefakt_dateien', P, {identity_id: B});
  ok(dA.aktiv === false && dB.aktiv === true, 'P22-T287 C artefakt_dateien je Kennung (Projekt Standard AUS, B per Regel EIN)', {dA, dB});

  // D B2 hinweisAktiv eigener Aufrufer -----------------------------------------------------------------------------
  const snap = {identity_id: A, agent_id: 'code-a', project: P, revision: 'r', anpassung: true, hinweise: {shell_activity: false}, stufe: null, limits: {},
    kontext_budget: null, herkunft: {}, zuschnitt: null, zeiten: {start: 0, revision_ms: 0, erster_hinweis: null}, entscheidungen: {}, limit_anpassungen: []};
  const d = await imKontext(principal(A, 'code-a'), async () => {
    ZK.setzeZuschnittSnapshot({...snap});
    return {name: ZK.hinweisAktiv('shell_activity', 'code-a'), gross: ZK.hinweisAktiv('shell_activity', ' CODE-A '), id: ZK.hinweisAktiv('shell_activity', A),
      fremd: ZK.hinweisAktiv('shell_activity', 'code-b'), andere: ZK.hinweisAktiv('unread_chat', 'code-a')};
  });
  ok(d.name === false && d.gross === false && d.id === false && d.fremd === true && d.andere === true,
    'P22-T287 D agent-zuschnitt-kontext.ts: Kennung A blendet shell_activity aus (Name, Schreibweise, identity_id); fremder Empfaenger und andere Art unberuehrt', d);

  // E B3 Katalog ---------------------------------------------------------------------------------------------------
  ok(HK.hinweisAbschaltbar('schalter_quelle') && HK.hinweisAbschaltbar('index_folgt')
    && HK.HINWEIS_PRODUZENTEN.some(p => p.feld === 'schalter_quelle') && HK.HINWEIS_PRODUZENTEN.some(p => p.feld === 'index_folgt'),
    'P22-T287 E hinweis-katalog.ts: schalter_quelle und index_folgt katalogisiert und je Profil abschaltbar');

  // F Mechanik AUS = Bestand -----------------------------------------------------------------------------------------
  await projektSchalter('schalter_identitaet', false);
  leerePuffer();
  ok(await R.zielRegelFuer('warteschlangen_stau', P, {identity_id: A}) === null
    && (await TL.leseToolListeSchalter(P, A)).aktiv === true
    && (await AK.artefaktDateiSchalter('tool_antwort_ueberlauf', P, {identity_id: A})).aktiv === true
    && await KT.leseAgentKennungWerbung(P, B) === false,
    'P22-T287 F schalter_identitaet AUS: Regeln je Kennung wirkungslos, alle Lesestellen = Projektsicht');

  console.log('ziel-kennung-p22-t287: ' + pass + ' PASS');
} finally {
  if (pool) {
    await pool.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE').catch(() => {});
    await pool.end().catch(() => {});
  }
}
