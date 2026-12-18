/** Spiegel von schema-sql/208_agenten_start.sql (eingebunden t375). */
export const AGENTEN_START_SCHEMA_SQL = `
-- P30-T25: einmalig bestätigter Agentenstart mit Audit ohne Startprompt.
CREATE TABLE IF NOT EXISTS agenten_start_bestaetigungen (
  id UUID PRIMARY KEY,
  projekt TEXT NOT NULL,
  aufrufer TEXT NOT NULL,
  agents JSONB,
  gueltig_bis TIMESTAMPTZ NOT NULL,
  bestaetigt_am TIMESTAMPTZ,
  grund TEXT,
  CHECK ((bestaetigt_am IS NULL) = (grund IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_agenten_start_offen ON agenten_start_bestaetigungen(gueltig_bis) WHERE agents IS NOT NULL;
ALTER TABLE agent_identitaeten ADD COLUMN IF NOT EXISTS agent_startart TEXT
  CHECK (agent_startart IN ('desktop_cli','container_cli','api_agent'));

`;
