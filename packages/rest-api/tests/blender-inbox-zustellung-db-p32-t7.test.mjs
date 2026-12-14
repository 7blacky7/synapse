/**
 * P32-T7 / P22-T210 (Koordinator 14.12.2026): Zustellung der Blender-Fertigmeldung gegen ein eigenes Wegwerf-Schema in synapse_test:5433. Echter Code: sendeBlenderInbox (rest-api) mit core postToInbox/checkInbox.
 * Befund: ein Agent MIT Ausweis liest nur Zeilen mit to_identity_id; eine Namenszeile (to_identity_id NULL) sieht er nicht. postToInbox mit Namen loest die Identitaet nur im Aufrufkontext mit Agentenbezug auf.
 *   1 Absender bleibt blender-dienst (from_identity_id NULL), auch wenn der Aufrufkontext eine FREMDE Identitaet traegt
 *   2 Empfaenger-Identitaet: to_identity_id gesetzt, checkInbox im Ausweis-Kontext liefert die Zeile
 *   3 Aufruf OHNE Aufrufkontext (Neustart-Pfad) kommt trotzdem bei der Identitaet an; Gegenprobe: direkter postToInbox mit Namen ohne Kontext ist fuer die Identitaet unsichtbar (Ursache des Befunds)
 *   4 unbekannter und deaktivierter Empfaenger: keine Zeile, Fehler empfaenger_unbekannt
 *   5 Bezugsmodus alt: bisheriger Namensweg (Legacy-Zeile)
 * ACHTUNG: nur gegen synapse_test (pruefeTestDbUrl), Blender-Suiten STRENG NACHEINANDER. Aufruf (Repo-Root, nach Build von core und rest-api): DATABASE_URL=postgresql://...@<host>:5433/synapse_test node packages/rest-api/tests/blender-inbox-zustellung-db-p32-t7.test.mjs
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pruefeTestDbUrl } from '../../../scripts/lib/test-db-schutz.mjs';
pruefeTestDbUrl('P32-T7');
const url = new URL(process.env.DATABASE_URL);
assert.equal(url.pathname, '/synapse_test', 'P32-T7: nur gegen synapse_test');
const schema = 'p32t7i_' + randomUUID().replaceAll('-', '');
const P = 'p32-t7i-' + randomUUID().slice(0, 8);
url.searchParams.set('options', '-c search_path=' + schema + ',public');
Object.assign(process.env, { DATABASE_URL: url.toString(), SYNAPSE_DATABASE_URL: url.toString(), SYNAPSE_SCHEMA: 'aus', QDRANT_URL: 'http://127.0.0.1:9', OLLAMA_URL: 'http://127.0.0.1:9' });

let pass = 0;
// Herkunft je Pruefung (regel-tests-mit-herkunft-kommentieren): Label = Task + Teil + Quelle; bei Fehlschlag Debugzeile.
const ok = (cond, label, detail) => {
  if (!cond) console.error('DEBUG ' + label + ' | tatsaechlich: ' + JSON.stringify(detail ?? null).slice(0, 1500));
  assert.ok(cond, label);
  pass++; console.log('PASS ' + label);
};

let pool;
try {
  const core = await import('@synapse/core');
  pool = core.getPool();
  await pool.query('CREATE SCHEMA "' + schema + '"');
  for (const t of ['specialist_inbox', 'agent_identitaeten', 'agent_identitaet_tokens', 'agent_sessions', 'agent_profil_schalter', 'intern_schalter', 'agent_identitaet_wrapper_status', 'wrapper_status']) {
    const ex = await pool.query("SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename=$1", [t]);
    if (ex.rows.length) await pool.query('CREATE TABLE "' + schema + '"."' + t + '" (LIKE public."' + t + '" INCLUDING ALL)');
  }
  const { sendeBlenderInbox, BLENDER_ABSENDER } = await import('../dist/services/blender-dienst-betrieb.js');
  assert.equal(BLENDER_ABSENDER, 'blender-dienst');

  const bezug = (modus) => ({ modus, standard: modus, quelle: 'standard', bis: null, letzter_fehler: null });
  const BEIDE = bezug('beide');
  const abh = (modus = 'beide') => ({ db: pool, leseBezug: async () => bezug(modus) });
  const ident = async (name, status = 'aktiv') => {
    const id = randomUUID();
    await pool.query('INSERT INTO agent_identitaeten (id, project, name, agent_id, rolle, erstellt_von, status) VALUES ($1,$2,$3,$3,$4,$5,$6)', [id, P, name, 'subagent', 'test', status]);
    return id;
  };
  const principal = (id, name) => ({ art: 'identity', project: P, agent_id: name, identity_id: id, rolle: 'subagent', modell: null, context_epoch: 0, lauf_id: null });
  const zeilen = async (text) => (await pool.query('SELECT from_agent, to_agent, from_identity_id::text AS von_id, to_identity_id::text AS an_id, content FROM specialist_inbox WHERE project = $1 AND content = $2 ORDER BY id', [P, text])).rows;
  /** Posteingang der Identitaet im Ausweis-Kontext lesen (wie ein Agent mit Kennung). */
  const lies = (id, name) => core.mitAgentAufrufKontext({ bezug: BEIDE, principal: principal(id, name) }, () => core.checkInbox(name, P));

  const EMP = await ident('t7i-empfaenger');
  const FREMD = await ident('t7i-fremd');
  const AUS = await ident('t7i-deaktiviert', 'deaktiviert');

  // 1 Absender unabhaengig vom Aufrufkontext
  const t1 = 'T7I-1 ' + randomUUID();
  await core.mitAgentAufrufKontext({ bezug: BEIDE, principal: principal(FREMD, 't7i-fremd') }, () => sendeBlenderInbox(P, BLENDER_ABSENDER, t1, 't7i-empfaenger', abh()));
  const z1 = await zeilen(t1);
  ok(z1.length === 1 && z1[0].from_agent === 'blender-dienst' && z1[0].von_id === null, 'P32-T7 1 blender-dienst-betrieb.ts: Absender blender-dienst, from_identity_id NULL, trotz fremder Identitaet im Aufrufkontext', z1);
  ok(z1[0].an_id === EMP, 'P32-T7 1 Zeile geht an die Identitaet des Empfaengers', z1);

  // 2 Zustellung an die Identitaet
  const t2 = 'T7I-2 ' + randomUUID();
  await sendeBlenderInbox(P, BLENDER_ABSENDER, t2, 't7i-empfaenger', abh());
  const z2 = await zeilen(t2);
  ok(z2.length === 1 && z2[0].an_id === EMP, 'P32-T7 2 to_identity_id gesetzt', z2);
  const gelesen = await lies(EMP, 't7i-empfaenger');
  ok(gelesen.some((m) => m.content === t2 && m.fromAgent === 'blender-dienst'), 'P32-T7 2 checkInbox im Ausweis-Kontext liefert die Fertigmeldung von blender-dienst', gelesen);

  // 3 ohne Aufrufkontext (Neustart-Pfad); Gegenprobe zeigt die Ursache des Befunds
  const t3 = 'T7I-3 ' + randomUUID();
  assert.equal(core.aktuellerAgentAufruf(), undefined);
  await sendeBlenderInbox(P, BLENDER_ABSENDER, t3, 't7i-empfaenger', abh());
  const z3 = await zeilen(t3);
  ok(z3.length === 1 && z3[0].an_id === EMP, 'P32-T7 3 ohne Aufrufkontext trotzdem an die Identitaet adressiert', z3);
  ok((await lies(EMP, 't7i-empfaenger')).some((m) => m.content === t3), 'P32-T7 3 und fuer den Ausweis-Agenten sichtbar');
  const alt = 'T7I-3-alt ' + randomUUID();
  await core.postToInbox(BLENDER_ABSENDER, 't7i-empfaenger', alt, P);
  const zAlt = await zeilen(alt);
  ok(zAlt.length === 1 && zAlt[0].an_id === null, 'P32-T7 3 Gegenprobe: postToInbox mit NAMEN ohne Kontext schreibt eine Zeile ohne to_identity_id (Ursache, P22-T210)', zAlt);
  ok(!(await lies(EMP, 't7i-empfaenger')).some((m) => m.content === alt), 'P32-T7 3 Gegenprobe: diese Namenszeile ist fuer den Ausweis-Agenten unsichtbar', null);

  // 4 unbekannt / deaktiviert
  for (const [name, label] of [['t7i-gibt-es-nicht', 'unbekannter'], ['t7i-deaktiviert', 'deaktivierter'], ['  ', 'leerer']]) {
    const t = 'T7I-4 ' + label + ' ' + randomUUID();
    let code = null;
    try { await sendeBlenderInbox(P, BLENDER_ABSENDER, t, name, abh()); } catch (e) { code = e?.code ?? String(e?.message); }
    ok(code === 'empfaenger_unbekannt' && (await zeilen(t)).length === 0, 'P32-T7 4 ' + label + ' Empfaenger: Fehler empfaenger_unbekannt, keine Zeile', code);
  }

  // 5 Modus alt: bisheriger Namensweg
  const t5 = 'T7I-5 ' + randomUUID();
  await sendeBlenderInbox(P, BLENDER_ABSENDER, t5, 't7i-empfaenger', abh('alt'));
  const z5 = await zeilen(t5);
  ok(z5.length === 1 && z5[0].from_agent === 'blender-dienst' && z5[0].to_agent === 't7i-empfaenger' && z5[0].an_id === null, 'P32-T7 5 Modus alt: Namenszeile wie bisher', z5);

  // 6-9 ausloeser_identity_id (ahorn): Auftrag in P, Ausloeser mit Heimat in Q (Zugang aus einem fremden Projekt)
  const Q = P + '-heim';
  const heim = randomUUID();
  await pool.query('INSERT INTO agent_identitaeten (id, project, name, agent_id, rolle, erstellt_von, status) VALUES ($1,$2,$3,$3,$4,$5,$6)', [heim, Q, 't7i-heimagent', 'subagent', 'test', 'aktiv']);
  const liesQ = () => core.mitAgentAufrufKontext({ bezug: BEIDE, principal: { art: 'identity', project: Q, agent_id: 't7i-heimagent', identity_id: heim, rolle: 'subagent', modell: null, context_epoch: 0, lauf_id: null } }, () => core.checkInbox('t7i-heimagent', Q));
  const t6 = 'T7I-6 ' + randomUUID();
  const t6txt = t6 + ' (Auftragsprojekt: ' + P + ')';
  await sendeBlenderInbox(P, BLENDER_ABSENDER, t6, 't7i-heimagent', abh(), heim);
  const z6 = (await pool.query('SELECT project, from_agent, from_identity_id::text AS von_id, to_identity_id::text AS an_id, content FROM specialist_inbox WHERE content LIKE $1', [t6 + '%'])).rows;
  ok(z6.length === 1 && z6[0].project === Q && z6[0].an_id === heim && z6[0].from_agent === 'blender-dienst' && z6[0].von_id === null, 'P32-T7 6 Auftrag in P, Ausloeser-Identitaet mit Heimat Q: Zeile im Heimatprojekt mit to_identity_id, Absender blender-dienst', z6);
  ok(z6[0].content === t6txt, 'P32-T7 6 Auflage ahorn: der Meldungstext nennt das Auftragsprojekt, wenn es vom Heimatprojekt abweicht', z6);
  ok((await liesQ()).some((m) => m.content === t6txt), 'P32-T7 6 der Ausweis-Agent sieht die Fertigmeldung', null);
  const t6b = 'T7I-6b ' + randomUUID();
  let c6 = null; try { await sendeBlenderInbox(P, BLENDER_ABSENDER, t6b, 't7i-heimagent', abh()); } catch (e) { c6 = e?.code ?? String(e?.message); }
  ok(c6 === 'empfaenger_unbekannt', 'P32-T7 6 Gegenprobe: ohne Identitaet geht der Namensweg im Auftragsprojekt ins Leere (empfaenger_unbekannt)', c6);
  const t7 = 'T7I-7 ' + randomUUID();
  for (const [id, label] of [[AUS, 'deaktivierte'], [randomUUID(), 'unbekannte'], ['keine-uuid', 'ungueltige']]) {
    let c = null; try { await sendeBlenderInbox(P, BLENDER_ABSENDER, t7, 't7i-empfaenger', abh(), id); } catch (e) { c = e?.code ?? String(e?.message); }
    ok(c === 'empfaenger_unbekannt' && (await pool.query('SELECT 1 FROM specialist_inbox WHERE content LIKE $1', [t7 + '%'])).rows.length === 0, 'P32-T7 7 ' + label + ' Identitaet: kein Namensfallback, keine Zeile', c);
  }
  const t8 = 'T7I-8 ' + randomUUID();
  await sendeBlenderInbox(P, BLENDER_ABSENDER, t8, '', abh(), EMP);
  const z8 = await zeilen(t8);
  ok(z8.length === 1 && z8[0].an_id === EMP, 'P32-T7 8 Identitaet ohne Agentenname genuegt; gleiches Projekt: Text unveraendert (ohne Projektzusatz)', z8);
  const t9 = 'T7I-9 ' + randomUUID();
  await sendeBlenderInbox(P, BLENDER_ABSENDER, t9, 't7i-empfaenger', abh('alt'), heim);
  const z9 = await zeilen(t9);
  ok(z9.length === 1 && z9[0].an_id === null && z9[0].to_agent === 't7i-empfaenger', 'P32-T7 9 Modus alt: Identitaet wird nicht benutzt, Namensweg', z9);

  console.log('P32-T7 Zustellung: ' + pass + ' Pruefungen gruen');
} finally {
  if (pool) {
    await pool.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE').catch(() => undefined);
    await pool.end().catch(() => undefined);
  }
}
