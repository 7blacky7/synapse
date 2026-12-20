/** P29-T5: Spiegel 219_google_ollama_api.sql. Nach den vorhandenen API-Lauf-Schemata anwenden. */
export const GOOGLE_OLLAMA_API_SCHEMA_SQL = `
-- P29-T5: Google und Ollama laufen im vorhandenen API-Prozess.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = 'api_agent_laeufe'::regclass
      AND conname = 'api_agent_laeufe_anbieter_check'
      AND pg_get_constraintdef(oid) LIKE '%google-api%'
      AND pg_get_constraintdef(oid) LIKE '%ollama-api%'
  ) THEN
    ALTER TABLE api_agent_laeufe DROP CONSTRAINT IF EXISTS api_agent_laeufe_anbieter_check;
    ALTER TABLE api_agent_laeufe ADD CONSTRAINT api_agent_laeufe_anbieter_check CHECK (
      anbieter IN ('anthropic-api','openrouter-api','deepseek-api','venice-api','endpunkt-api','free-pool','google-api','ollama-api')
    );
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS api_google_schluessel (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  chiffre TEXT NOT NULL,
  schluessel_id TEXT NOT NULL,
  letzte4 TEXT NOT NULL,
  grund TEXT NOT NULL,
  gesetzt_am TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;
