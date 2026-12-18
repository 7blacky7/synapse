/** Spiegel von schema-sql/207_cli_sitzungen.sql (eingebunden t375). */
export const CLI_SITZUNGEN_SCHEMA_SQL = `
-- P30-T13: Vom kontogebundenen Host-Daemon bezeugte interaktive CLI-Sitzungen.
CREATE TABLE IF NOT EXISTS cli_sitzungen (
  sitzungs_id TEXT PRIMARY KEY CHECK (sitzungs_id ~ '^[0-9a-f]{64}$'),
  account_id UUID NOT NULL,
  host TEXT NOT NULL,
  pid INTEGER NOT NULL CHECK (pid > 1),
  boot UUID NOT NULL,
  prozess_start TEXT NOT NULL,
  bind_hash TEXT NOT NULL CHECK (bind_hash ~ '^[0-9a-f]{64}$'),
  gueltig_bis TIMESTAMPTZ NOT NULL,
  lauf_id TEXT UNIQUE REFERENCES agent_identitaet_laeufe(id) ON DELETE CASCADE
);

`;
