/**
 * P32-T7 (Koordinator 14.12.2026): Rechtetest der V1-Projektmitgliedschaft istBlenderProjektMitglied (rest-api blender-dienst-start.ts) gegen ein eigenes Wegwerf-Schema in synapse_test:5433.
 * Die echte P31-Mitgliedschaft existiert noch nicht (P31-T2/T3 todo); istBlenderProjektMitglied ist die EINE Naht, die P31 spaeter austauscht (Verdrahtung: erzeugeBlenderDienstStart -> istProjektMitglied). Dieser Test haelt das V1-Verhalten fest und dient dann als Vorlage fuer das P31-Modell.
 * V1: Mitglied = der Account hat eine AKTIVE Identitaet im Projekt, ODER die Identitaet des Aufrufers (agentId) gehoert aktiv zum Account (das Ausweis-Gate hat das Projekt schon zugelassen).
 *   A aktive Identitaet des Accounts im Projekt -> ja (auch ohne agentId)
 *   B nur Identitaet in einem anderen Projekt, ohne agentId -> nein
 *   C deaktivierte Identitaet im Projekt -> nein
 *   D agentId des Aufrufers gehoert aktiv zum Account -> ja, auch wenn das Projekt eine andere Identitaet nicht kennt (Ausweis-Gate)
 *   E agentId deaktiviert oder zu einem ANDEREN Account -> nein
 *   F fremder Account ohne jede Identitaet -> nein; ungueltige Account-ID ergibt nie ein Ja
 * ACHTUNG: nur gegen synapse_test (pruefeTestDbUrl), Blender-Suiten STRENG NACHEINANDER. Aufruf (Repo-Root, nach Build von core und rest-api): DATABASE_URL=postgresql://...@<host>:5433/synapse_test node packages/rest-api/tests/blender-mitglied-db-p32-t7.test.mjs
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pruefeTestDbUrl } from '../../../scripts/lib/test-db-schutz.mjs';
pruefeTestDbUrl('P32-T7');
const url = new URL(process.env.DATABASE_URL);
assert.equal(url.pathname, '/synapse_test', 'P32-T7: nur gegen synapse_test');
const schema = 'p32t7m_' + randomUUID().replaceAll('-', '');
const P = 'p32-t7-' + randomUUID().slice(0, 8);
const Q = P + '-anders';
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
  const ex = await pool.query("SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename='agent_identitaeten'");
  assert.equal(ex.rows.length, 1, 'agent_identitaeten fehlt in public');
  await pool.query('CREATE TABLE "' + schema + '"."agent_identitaeten" (LIKE public."agent_identitaeten" INCLUDING ALL)');
  const { istBlenderProjektMitglied } = await import('../dist/services/blender-dienst-start.js');

  const ACC = randomUUID(); const ANDERER = randomUUID(); const FREMD = randomUUID(); const LEER = randomUUID();
  const ident = (project, name, account, status = 'aktiv') => pool.query(
    'INSERT INTO agent_identitaeten (id, project, name, agent_id, rolle, erstellt_von, status, account_id) VALUES ($1,$2,$3,$3,$4,$5,$6,$7)',
    [randomUUID(), project, name, 'subagent', 'test', status, account]);
  await ident(P, 'mit-t7-aktiv', ACC);
  await ident(Q, 'mit-t7-anderes-projekt', ANDERER);
  await ident(P, 'mit-t7-deaktiviert', FREMD, 'deaktiviert');
  await ident(Q, 'mit-t7-nur-q', ACC);
  await ident(Q, 'mit-t7-q-deaktiviert', ANDERER, 'deaktiviert');
  const ja = (o) => istBlenderProjektMitglied(pool, o);

  // A
  ok(await ja({ account_id: ACC, project: P }) === true, 'P32-T7 A blender-dienst-start.ts: aktive Identitaet im Projekt, ohne agentId -> Mitglied');
  // B
  ok(await ja({ account_id: ANDERER, project: P }) === false, 'P32-T7 B Identitaet nur in einem anderen Projekt, ohne agentId -> kein Mitglied');
  // C
  ok(await ja({ account_id: FREMD, project: P }) === false, 'P32-T7 C deaktivierte Identitaet im Projekt -> kein Mitglied');
  // D
  ok(await ja({ account_id: ACC, project: 'p32-t7-unbekannt-' + randomUUID().slice(0, 6), agentId: 'mit-t7-aktiv' }) === true, 'P32-T7 D agentId des Aufrufers gehoert aktiv zum Account -> Mitglied (Ausweis-Gate)');
  // E
  ok(await ja({ account_id: ACC, project: 'p32-t7-unbekannt-' + randomUUID().slice(0, 6), agentId: 'mit-t7-anderes-projekt' }) === false, 'P32-T7 E agentId gehoert zu einem ANDEREN Account -> kein Mitglied');
  ok(await ja({ account_id: FREMD, project: 'p32-t7-unbekannt-' + randomUUID().slice(0, 6), agentId: 'mit-t7-deaktiviert' }) === false, 'P32-T7 E deaktivierte agentId -> kein Mitglied');
  ok(await ja({ account_id: ANDERER, project: 'p32-t7-unbekannt-' + randomUUID().slice(0, 6), agentId: 'mit-t7-q-deaktiviert' }) === false, 'P32-T7 E deaktivierte agentId (anderes Projekt) -> kein Mitglied');
  // F
  ok(await ja({ account_id: LEER, project: P }) === false, 'P32-T7 F Account ohne jede Identitaet -> kein Mitglied');
  ok(await ja({ account_id: LEER, project: P, agentId: 'mit-t7-aktiv' }) === false, 'P32-T7 F fremder Account mit fremder agentId -> kein Mitglied');
  let erg = null; try { erg = await ja({ account_id: 'keine-uuid', project: P }); } catch { erg = 'fehler'; }
  ok(erg !== true, 'P32-T7 F ungueltige Account-ID ergibt nie ein Ja', erg);

  console.log('P32-T7 Mitgliedschaft V1: ' + pass + ' Pruefungen gruen');
} finally {
  if (pool) {
    await pool.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE').catch(() => undefined);
    await pool.end().catch(() => undefined);
  }
}
