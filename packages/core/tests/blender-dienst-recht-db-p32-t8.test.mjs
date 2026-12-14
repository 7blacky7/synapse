/**
 * P32-T8 (ahorn M1 zu 38997, Uebergabe 0f1482f2): Rechteweg der Admin-Aktionen blender_dienst_zuweisen/-entziehen gegen ein eigenes Wegwerf-Schema in synapse_test:5433.
 * Muster schalter-ziel-p22-t287.test.mjs (LIKE-Tabellen, search_path ueber die DATABASE_URL) und blender-dienst-admin-db-p32-t8.test.mjs (auth_accounts minimal, 200_blender_dienst.sql echt).
 *   A Zuweisen/Entziehen: User ja, aktiver Koordinator des Projekts ja (Audit-Akteur), Legacy-Koordinator (Projekt-Verwalter, keine globale Rolle) recht_fehlt, Subagent und Koordinator eines anderen Projekts recht_fehlt
 *   B Abgewiesene Aufrufe aendern weder Zuweisung noch Audit
 *   C darfBlenderDienstGlobalVerwalten direkt (User, Koordinator, Koordinator anderes Projekt, Subagent, Legacy)
 *   D Status: Legacy-Koordinator sieht global_verwalter=false und keine fremden Zuweisungen, User sieht alle
 * Aufruf (Repo-Root, nach Build von core): DATABASE_URL=postgresql://...@<host>:5433/synapse_test node packages/core/tests/blender-dienst-recht-db-p32-t8.test.mjs
 */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {pruefeTestDbUrl} from '../../../scripts/lib/test-db-schutz.mjs';
pruefeTestDbUrl('P32-T8');
const url = new URL(process.env.DATABASE_URL);
assert.equal(url.pathname, '/synapse_test', 'P32-T8: nur gegen synapse_test');
const schema = 'p32t8r_' + randomUUID().replaceAll('-', '');
const P = 'p32-t8-' + randomUUID().slice(0, 8);
const Q = P + '-fremd';
url.searchParams.set('options', '-c search_path=' + schema + ',public');
const repo = new URL('../../../', import.meta.url);
const load = p => import(new URL(p, repo).href);
Object.assign(process.env, {DATABASE_URL: url.toString(), SYNAPSE_DATABASE_URL: url.toString(), SYNAPSE_SCHEMA: 'aus', SYNAPSE_W1B_GATE_TTL_MS: '0',
  QDRANT_URL: 'http://127.0.0.1:9', OLLAMA_URL: 'http://127.0.0.1:9'});

let pass = 0;
// Herkunft je Pruefung (regel-tests-mit-herkunft-kommentieren): Label = Task + Teil + Quelle; bei Fehlschlag Debugzeile.
const ok = (cond, label, detail) => {
  if (!cond) console.error('DEBUG ' + label + ' | tatsaechlich: ' + JSON.stringify(detail ?? null).slice(0, 1500));
  assert.ok(cond, label);
  pass++; console.log('PASS ' + label);
};

let pool;
try {
  pool = (await load('packages/core/dist/db/client.js')).getPool();
  await pool.query('CREATE SCHEMA "' + schema + '"');
  for (const t of ['agent_profil_schalter', 'agent_identitaeten', 'agent_typen', 'agent_identitaet_audit', 'intern_schalter', 'memories']) {
    const ex = await pool.query("SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename=$1", [t]);
    if (ex.rows.length) await pool.query('CREATE TABLE "' + schema + '"."' + t + '" (LIKE public."' + t + '" INCLUDING ALL)');
  }
  const fs = await import('node:fs/promises');
  await pool.query('CREATE TABLE auth_accounts (id UUID PRIMARY KEY, name TEXT NOT NULL, rolle TEXT NOT NULL, gesperrt BOOLEAN NOT NULL DEFAULT FALSE)');
  await pool.query(await fs.readFile(new URL('packages/core/src/db/schema-sql/200_blender_dienst.sql', repo), 'utf8'));
  const V = await load('packages/core/dist/services/blender-dienst-verwaltung.js');

  const ZIEL = randomUUID();
  await pool.query("INSERT INTO auth_accounts(id, name, rolle) VALUES ($1, 'Ziel', 'account_nutzer')", [ZIEL]);
  const ident = (id, agent, rolle, project) => pool.query(
    'INSERT INTO agent_identitaeten (id, project, name, agent_id, rolle, erstellt_von) VALUES ($1,$2,$3,$4,$5,$6)', [id, project, agent, agent, rolle, 'test']);
  const KOORD = randomUUID(); const FREMD = randomUUID(); const SUB = randomUUID();
  await ident(KOORD, 'koord-t8', 'koordinator', P);
  await ident(FREMD, 'koord-fremd', 'koordinator', Q);
  await ident(SUB, 'sub-t8', 'subagent', P);
  const akt = (id, agent, rolle, project) => ({art: 'identitaet', principal: {art: 'identity', project, agent_id: agent, identity_id: id, rolle, modell: null, context_epoch: 0, lauf_id: null}});
  const USER = {art: 'user'};
  const aKoord = akt(KOORD, 'koord-t8', 'koordinator', P);
  const aFremd = akt(FREMD, 'koord-fremd', 'koordinator', Q);
  const aSub = akt(SUB, 'sub-t8', 'subagent', P);
  const aLegacy = {art: 'legacy_koordinator', agent_id: 'koordinator'};
  const args = (teil = {}) => ({project: P, blender_account_id: ZIEL, grund: 'P32-T8 Rechtetest', ...teil});
  const zuweisungen = async () => (await pool.query('SELECT account_id FROM blender_dienst_zuweisung')).rows.length;
  const audit = async () => (await pool.query('SELECT aktion, akteur FROM blender_dienst_audit ORDER BY id')).rows;

  // A Rechte ------------------------------------------------------------------------------------------------
  const abgewiesen = [['Legacy-Koordinator', aLegacy], ['Subagent', aSub], ['Koordinator eines anderen Projekts', aFremd], ['ohne Akteur', null]];
  for (const [name, a] of abgewiesen) {
    const z = await V.fuehreBlenderDienstAdminAus('blender_dienst_zuweisen', args(), a);
    ok(z.success === false && z.error === 'recht_fehlt', 'P32-T8 A blender-dienst-verwaltung.ts: zuweisen abgewiesen (recht_fehlt): ' + name, z);
  }
  ok(await zuweisungen() === 0 && (await audit()).length === 0, 'P32-T8 B abgewiesene Zuweisungen aendern weder Zuweisung noch Audit');

  const zK = await V.fuehreBlenderDienstAdminAus('blender_dienst_zuweisen', args(), aKoord);
  ok(zK.success === true && zK.geaendert === true, 'P32-T8 A aktiver Koordinator darf zuweisen', zK);
  ok(await zuweisungen() === 1, 'P32-T8 A Zuweisung gespeichert');

  for (const [name, a] of abgewiesen) {
    const e = await V.fuehreBlenderDienstAdminAus('blender_dienst_entziehen', args(), a);
    ok(e.success === false && e.error === 'recht_fehlt', 'P32-T8 A entziehen abgewiesen (recht_fehlt): ' + name, e);
  }
  ok(await zuweisungen() === 1 && (await audit()).length === 1, 'P32-T8 B abgewiesene Entzuege lassen Zuweisung und Audit unveraendert');

  const eU = await V.fuehreBlenderDienstAdminAus('blender_dienst_entziehen', args({grund: 'P32-T8 Entzug durch User'}), USER);
  ok(eU.success === true && eU.geaendert === true && await zuweisungen() === 0, 'P32-T8 A User darf entziehen', eU);
  const zU = await V.fuehreBlenderDienstAdminAus('blender_dienst_zuweisen', args(), USER);
  ok(zU.success === true && zU.geaendert === true, 'P32-T8 A User darf zuweisen', zU);
  const a = await audit();
  ok(a.map(x => x.aktion + ':' + x.akteur).join() === 'zuweisen:identitaet:koord-t8,entziehen:user,zuweisen:user', 'P32-T8 A Audit-Akteur nur aus dem authentifizierten Akteur', a);

  // C direkt ------------------------------------------------------------------------------------------------
  ok(await V.darfBlenderDienstGlobalVerwalten(USER, P, pool) === true, 'P32-T8 C User');
  ok(await V.darfBlenderDienstGlobalVerwalten(aKoord, P, pool) === true, 'P32-T8 C aktiver Koordinator des Projekts');
  ok(await V.darfBlenderDienstGlobalVerwalten(aFremd, P, pool) === false, 'P32-T8 C Koordinator eines anderen Projekts');
  ok(await V.darfBlenderDienstGlobalVerwalten(aSub, P, pool) === false, 'P32-T8 C Subagent');
  ok(await V.darfBlenderDienstGlobalVerwalten(aLegacy, P, pool) === false, 'P32-T8 C Legacy-Koordinator');

  // D Status ------------------------------------------------------------------------------------------------
  const sL = await V.fuehreBlenderDienstAdminAus('blender_dienst_status', {project: P}, aLegacy);
  ok(sL.success === true && sL.global_verwalter === false && Array.isArray(sL.zuweisungen) && sL.zuweisungen.length === 0, 'P32-T8 D Legacy-Koordinator sieht keine fremden Zuweisungen', sL);
  const sU = await V.fuehreBlenderDienstAdminAus('blender_dienst_status', {project: P}, USER);
  ok(sU.success === true && sU.global_verwalter === true && sU.zuweisungen.length === 1 && sU.zuweisungen[0].account_id === ZIEL, 'P32-T8 D User sieht alle Zuweisungen', sU);

  console.log('P32-T8 Rechteweg: ' + pass + ' Pruefungen gruen');
} finally {
  if (pool) {
    await pool.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE').catch(() => undefined);
    await pool.end().catch(() => undefined);
  }
}
