/**
 * Test-Helfer (P22-T380): privates Schema auf synapse_test als LEERER Klon der public-Tabellen + Seed des Kontos 'Bestand'.
 * VORLAGE fuer kuenftige Tests, die ein privates Schema klonen UND Tokens/Identitaeten ausstellen oder pruefen.
 *
 * WARUM der Seed: seit P31 (193_auth_accounts.sql) tragen auth_tokens und agent_identitaeten eine account_id (FK auth_accounts) auf das Konto
 * 'Bestand' (BESTANDS_ACCOUNT_ID). LIKE public.* kopiert auth_accounts LEER. Ohne die Zeile 'Bestand' (und ohne die Spalte account_id, wenn agent_identitaeten
 * nicht geklont, sondern aus 111_agent_identitaet.sql angelegt wird) scheitern validateToken (401) und stelleAgentTokenAus / agent_vorbereiten
 * mit identitaet_speicher_fehler; die DB-Ursache gibt der Dienst absichtlich nicht aus. Die Seed-SQL ist AUTH_ACCOUNT_SCHEMA_SQL (core dist/db/auth-account-schema.js):
 * idempotent, legt 'Bestand' an und ergaenzt account_id nur, wenn sie fehlt.
 *
 * Verwendet von: packages/rest-api/tests/runtime-daemon-p22-t5.test.mjs (Klon + Seed, 39022) und packages/core/tests/agent-kommunikation-p22-t15-s4.test.mjs
 * (nur Seed: dort entsteht agent_identitaeten bewusst aus 111/112, nicht per Klon, 39043).
 * Nur gegen synapse_test (Port 5433) verwenden; der Aufrufer prueft die URL wie bisher.
 */

/** Konto der bisherigen Installation (auth-account.ts BESTANDS_ACCOUNT_ID). */
export const BESTANDS_ACCOUNT_ID = '00000000-0000-4000-8000-000000000001';

const anfuehrung = (s) => '"' + String(s).replaceAll('"', '""') + '"';

/**
 * Harte Sperre (Auflage ahorn A1): nur die Datenbank synapse_test. Jede schreibende Funktion dieses Helfers ruft sie zuerst auf und bricht sonst ab,
 * damit ein falsch konfigurierter Test nie in die Produktions-DB klont oder seedet (zusaetzlich zur URL-Pruefung des Aufrufers).
 */
export async function pruefeTestDb(db) {
  const r = await db.query('SELECT current_database() AS datenbank');
  const name = r.rows[0]?.datenbank;
  if (name !== 'synapse_test') throw new Error('test-schema-klon: Abbruch, die Datenbank ist ' + JSON.stringify(name) + ' statt synapse_test');
}

/**
 * Legt `schema` an und klont alle Tabellen aus public LEER (LIKE ... `like`), danach je serielle Spalte eine private Sequenz.
 * admin = pg-Pool/Client ohne search_path-Umbiegung; ohne = Tabellennamen, die nicht geklont werden.
 */
export async function klonePublicTabellen(admin, schema, { ohne = [], like = 'INCLUDING ALL' } = {}) {
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error('Schemaname ungueltig: ' + schema);
  await pruefeTestDb(admin);
  await admin.query('CREATE SCHEMA ' + schema);
  const tabellen = (await admin.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows;
  for (const { tablename } of tabellen) {
    if (ohne.includes(tablename)) continue;
    const q = anfuehrung(tablename);
    await admin.query('CREATE TABLE ' + schema + '.' + q + ' (LIKE public.' + q + ' ' + like + ')');
  }
  const serielle = await admin.query("SELECT table_name,column_name FROM information_schema.columns WHERE table_schema=$1 AND column_default LIKE 'nextval(%' ORDER BY table_name,column_name", [schema]);
  for (const [i, r] of serielle.rows.entries()) {
    const sequenz = schema + '.private_serial_' + i;
    await admin.query('CREATE SEQUENCE ' + sequenz);
    await admin.query('ALTER TABLE ' + schema + '.' + anfuehrung(r.table_name) + ' ALTER COLUMN ' + anfuehrung(r.column_name) + " SET DEFAULT nextval('" + sequenz + "'::regclass)");
  }
}

/** Setzt den search_path der Verbindungs-URL auf das private Schema (danach DATABASE_URL = url.href setzen, bevor core geladen wird). */
export function privaterSuchpfad(url, schema) {
  url.searchParams.set('options', '-c search_path=' + schema + ',public');
  return url;
}

/**
 * Wendet die Account-Seed-SQL im aktuellen Schema an und prueft, dass das Konto 'Bestand' da ist.
 * db = Objekt mit query(sql, params?) (pg-Pool, oder { query } um eine eigene Abfragefunktion); sql = AUTH_ACCOUNT_SCHEMA_SQL aus core dist.
 */
export async function seedeAuthAccounts(db, authAccountSchemaSql) {
  await pruefeTestDb(db);
  await db.query(authAccountSchemaSql);
  const r = await db.query('SELECT 1 FROM auth_accounts WHERE id=$1', [BESTANDS_ACCOUNT_ID]);
  if (!r.rows.length) throw new Error('seedeAuthAccounts: Konto Bestand fehlt nach dem Seed');
}
