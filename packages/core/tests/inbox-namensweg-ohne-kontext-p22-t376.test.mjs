/**
 * P22-T376 (Befund P22-T210, Thought a113f308): postToInbox mit NAMEN als Empfaenger OHNE Aufrufkontext gegen ein eigenes Wegwerf-Schema in synapse_test:5433.
 * Ein Agent MIT Ausweis liest bei aktivem Agentenbezug nur Zeilen mit to_identity_id; eine Namenszeile (to_identity_id NULL) bliebe unsichtbar. Der Bezugsmodus kommt aus SYNAPSE_AGENT_BEZUG_MODUS (wird je Fall gesetzt).
 *   A Modus beide, KEIN Kontext, Name einer aktiven Identitaet mit gueltigem Ausweis -> Zeile mit to_identity_id, Absender unveraendert, checkInbox im Ausweis-Kontext liefert sie
 *   B Modus alt -> Namenszeile wie bisher (to_identity_id NULL)
 *   C Modus beide, unbekannter Name -> weiter Namenszeile (Schalter inbox_empfaenger_pruefen bleibt Entscheidung des Users)
 *   D Modus beide MIT Aufrufkontext einer fremden Identitaet -> unveraendert zur Identitaet des Empfaengers; kein Endlosaufruf, genau EINE Zeile
 *   E Identitaetsziel (AgentZiel) ohne Kontext bleibt wie bisher abgewiesen (agent_bezug_nicht_freigegeben) ODER wird zugestellt, aber nie doppelt: genau eine Zeile oder ein Fehler
 * ACHTUNG: nur gegen synapse_test (pruefeTestDbUrl). Aufruf (Repo-Root, nach Build von core): DATABASE_URL=postgresql://...@<host>:5433/synapse_test node packages/core/tests/inbox-namensweg-ohne-kontext-p22-t376.test.mjs
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pruefeTestDbUrl } from '../../../scripts/lib/test-db-schutz.mjs';
pruefeTestDbUrl('P22-T376');
const url = new URL(process.env.DATABASE_URL);
assert.equal(url.pathname, '/synapse_test', 'P22-T376: nur gegen synapse_test');
const schema = 'p22t376_' + randomUUID().replaceAll('-', '');
const P = 'p22-t376-' + randomUUID().slice(0, 8);
url.searchParams.set('options', '-c search_path=' + schema + ',public');
Object.assign(process.env, { DATABASE_URL: url.toString(), SYNAPSE_DATABASE_URL: url.toString(), SYNAPSE_SCHEMA: 'aus', QDRANT_URL: 'http://127.0.0.1:9', OLLAMA_URL: 'http://127.0.0.1:9' });
delete process.env.SYNAPSE_INTERN_TOOL;

let pass = 0;
// Herkunft je Pruefung (regel-tests-mit-herkunft-kommentieren): Label = Task + Teil + Quelle; bei Fehlschlag Debugzeile.
const ok = (cond, label, detail) => {
  if (!cond) console.error('DEBUG ' + label + ' | tatsaechlich: ' + JSON.stringify(detail ?? null).slice(0, 1500));
  assert.ok(cond, label);
  pass++; console.log('PASS ' + label);
};

let pool;
try {
  const { getPool } = await import('../dist/db/client.js');
  const K = await import('../dist/services/agent-bezug.js');
  const I = await import('../dist/services/inbox.js');
  pool = getPool();
  await pool.query('CREATE SCHEMA "' + schema + '"');
  for (const t of ['specialist_inbox', 'agent_identitaeten', 'agent_identitaet_tokens', 'agent_sessions', 'agent_profil_schalter', 'intern_schalter', 'agent_identitaet_wrapper_status', 'wrapper_status']) {
    const ex = await pool.query("SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename=$1", [t]);
    if (ex.rows.length) await pool.query('CREATE TABLE "' + schema + '"."' + t + '" (LIKE public."' + t + '" INCLUDING ALL)');
  }
  const modus = (m) => { process.env.SYNAPSE_AGENT_BEZUG_MODUS = m; };
  const bezug = (m) => ({ modus: m, standard: m, quelle: 'standard', bis: null, letzter_fehler: null });
  const EMP = randomUUID(); const FREMD = randomUUID();
  const ident = (id, name) => pool.query('INSERT INTO agent_identitaeten (id, project, name, agent_id, rolle, erstellt_von, status) VALUES ($1,$2,$3,$3,$4,$5,$6)', [id, P, name, 'subagent', 'test', 'aktiv']);
  await ident(EMP, 'p376-empfaenger'); await ident(FREMD, 'p376-fremd');
  // gueltiger Ausweis: aktive, nicht widerrufene Tokenzeile mit token_offen (aufgeloestesSendeZiel, P22-T31)
  await pool.query('INSERT INTO agent_identitaet_tokens (id, identity_id, token_praefix, token_offen) VALUES ($1,$2,$3,$4)', [randomUUID(), EMP, 'sai_t', 'test-offen']);
  const principal = (id, name) => ({ art: 'identity', project: P, agent_id: name, identity_id: id, rolle: 'subagent', modell: null, context_epoch: 0, lauf_id: null });
  const zeilen = async (text) => (await pool.query('SELECT from_agent, to_agent, from_identity_id::text AS von_id, to_identity_id::text AS an_id FROM specialist_inbox WHERE project = $1 AND content = $2 ORDER BY id', [P, text])).rows;
  const lies = () => K.mitAgentAufrufKontext({ bezug: bezug('beide'), principal: principal(EMP, 'p376-empfaenger') }, () => I.checkInbox('p376-empfaenger', P));

  // A
  modus('beide');
  assert.equal(K.aktuellerAgentAufruf(), undefined);
  const tA = 'T376-A ' + randomUUID();
  await I.postToInbox('p376-absender', 'p376-empfaenger', tA, P);
  const zA = await zeilen(tA);
  ok(zA.length === 1 && zA[0].an_id === EMP && zA[0].from_agent === 'p376-absender' && zA[0].von_id === null, 'P22-T376 A inbox.ts: Modus beide, ohne Kontext -> Zeile mit to_identity_id, Absender unveraendert', zA);
  ok((await lies()).some((m) => m.content === tA), 'P22-T376 A der Ausweis-Agent sieht die Nachricht (checkInbox im Ausweis-Kontext)', null);

  // B
  modus('alt');
  const tB = 'T376-B ' + randomUUID();
  await I.postToInbox('p376-absender', 'p376-empfaenger', tB, P);
  const zB = await zeilen(tB);
  ok(zB.length === 1 && zB[0].an_id === null && zB[0].to_agent === 'p376-empfaenger', 'P22-T376 B Modus alt: Namenszeile wie bisher', zB);

  // C
  modus('beide');
  const tC = 'T376-C ' + randomUUID();
  await I.postToInbox('p376-absender', 'p376-gibt-es-nicht', tC, P);
  const zC = await zeilen(tC);
  ok(zC.length === 1 && zC[0].an_id === null && zC[0].to_agent === 'p376-gibt-es-nicht', 'P22-T376 C Modus beide, unbekannter Name: weiter Namenszeile (Pruefung bleibt Schalter inbox_empfaenger_pruefen)', zC);

  // D
  const tD = 'T376-D ' + randomUUID();
  await K.mitAgentAufrufKontext({ bezug: bezug('beide'), principal: principal(FREMD, 'p376-fremd') }, () => I.postToInbox('p376-fremd', 'p376-empfaenger', tD, P));
  const zD = await zeilen(tD);
  ok(zD.length === 1 && zD[0].an_id === EMP, 'P22-T376 D mit Aufrufkontext (fremde Identitaet): unveraendert, genau EINE Zeile an die Identitaet', zD);

  // E
  const tE = 'T376-E ' + randomUUID();
  let fehler = null;
  try { await I.postToInbox('p376-absender', { art: 'identity', project: P, agent_id: 'p376-empfaenger', identity_id: EMP }, tE, P); } catch (e) { fehler = String(e?.message ?? e); }
  const zE = await zeilen(tE);
  ok((fehler !== null && zE.length === 0) || (fehler === null && zE.length === 1), 'P22-T376 E Identitaetsziel ohne Kontext: Fehler ODER genau eine Zeile, nie doppelt (unveraendert, kein Namensweg)', { fehler, zE });

  console.log('P22-T376 Namensweg ohne Kontext: ' + pass + ' Pruefungen gruen');
} finally {
  delete process.env.SYNAPSE_AGENT_BEZUG_MODUS;
  if (pool) {
    await pool.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE').catch(() => undefined);
    await pool.end().catch(() => undefined);
  }
}
