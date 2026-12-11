/** P30-T9: Spiegel schema-sql/189_agent_meldungen.sql. Additiv und idempotent. */
export const AGENT_MELDUNGEN_SCHEMA_SQL = `
-- P30-T9 / 189. Meldungen zu Ablehnungen, Stillstand und Warteschlangen-Stau (je Anlass genau eine Zeile) und die Waechter-Schwelle.
CREATE TABLE IF NOT EXISTS agent_meldungen (
  id BIGSERIAL PRIMARY KEY,
  art TEXT NOT NULL CHECK (art IN ('ablehnung','stillstand','stau')),
  schluessel TEXT NOT NULL UNIQUE,
  identity_id TEXT,
  project TEXT NOT NULL,
  agent_name TEXT,
  task_id TEXT,
  task_blockiert BOOLEAN NOT NULL DEFAULT FALSE,
  anfrage TEXT,
  grund TEXT NOT NULL,
  quelle TEXT NOT NULL,
  erstellt_am TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  erledigt_am TIMESTAMPTZ,
  erledigt_von TEXT
);
CREATE INDEX IF NOT EXISTS idx_agent_meldungen_offen ON agent_meldungen (identity_id) WHERE erledigt_am IS NULL;
CREATE TABLE IF NOT EXISTS anbindung_waechter_einstellung (
  name TEXT PRIMARY KEY,
  wert INTEGER NOT NULL
);
`;
