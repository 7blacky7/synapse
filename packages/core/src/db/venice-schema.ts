/** P29-T10: Spiegel schema-sql/190_venice.sql. Additiv und idempotent; nach api-agent-lauf-schema (164) ausfuehren. */
export const VENICE_SCHEMA_SQL = `
-- P29-T10 / 190. Venice.ai als vierter API-Anbieter (venice-api, OpenAI-Format). Additiv und idempotent.
-- Anbieter-CHECK der Laeufe um venice-api erweitern (nur ersetzen, solange er venice-api nicht kennt).
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'api_agent_laeufe'::regclass AND conname = 'api_agent_laeufe_anbieter_check'
               AND pg_get_constraintdef(oid) NOT LIKE '%venice-api%') THEN
    ALTER TABLE api_agent_laeufe DROP CONSTRAINT api_agent_laeufe_anbieter_check;
    ALTER TABLE api_agent_laeufe ADD CONSTRAINT api_agent_laeufe_anbieter_check CHECK (anbieter IN ('anthropic-api','openrouter-api','deepseek-api','venice-api'));
  END IF;
END $$;
-- Startmodelle OHNE Preis: erst der Abgleich (core aktualisiereVenicePreise, GET /models, model_spec.pricing) traegt Preis und Kontext ein;
-- ohne Preis kein Aufruf (preis_unbekannt). Weitere Text-Modelle meldet der Abgleich als neu beim Anbieter, angelegt werden sie nie still.
INSERT INTO model_registry
  (alias, full_id, provider, context_window, env_required, runtime_binary, runtime_path, corridor_min, corridor_max, pricing_input_usd_per_mtok, pricing_output_usd_per_mtok, pricing_cache_usd_per_mtok, cutoff_date, output_limit)
VALUES
  ('vn-uncensored', 'venice-uncensored-1-2', 'venice-api', 32000, ARRAY[]::TEXT[], 'node', '@synapse/agents/api-worker', 73, 88, NULL, NULL, NULL, NULL, NULL),
  ('vn-glm-5',      'zai-org-glm-5',         'venice-api', 128000, ARRAY[]::TEXT[], 'node', '@synapse/agents/api-worker', 73, 88, NULL, NULL, NULL, NULL, NULL)
ON CONFLICT (alias) DO NOTHING;
-- Venice-Schluessel aus der Web-UI (Chiffre im Server-Tresor, genau eine Zeile; core api-venice-schluessel.ts).
CREATE TABLE IF NOT EXISTS api_venice_schluessel (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  chiffre TEXT NOT NULL,
  schluessel_id TEXT NOT NULL,
  letzte4 TEXT NOT NULL,
  grund TEXT NOT NULL,
  gesetzt_von TEXT NOT NULL,
  gesetzt_am TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;
