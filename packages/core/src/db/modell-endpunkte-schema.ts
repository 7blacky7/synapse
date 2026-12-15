/** P33: Spiegel schema-sql/201_modell_endpunkte.sql. Additiv und idempotent (nach model_registry ausfuehren). */
export const MODELL_ENDPUNKTE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS modell_endpunkte (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE CHECK (name ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  anzeige_name TEXT,
  basis_url TEXT NOT NULL CHECK (basis_url ~ '^https?://'),
  art TEXT NOT NULL DEFAULT 'lan' CHECK (art IN ('lan','extern')),
  typ TEXT NOT NULL DEFAULT 'llm' CHECK (typ ~ '^[a-z0-9_-]{1,32}$'),
  herkunft TEXT NOT NULL DEFAULT 'manuell' CHECK (herkunft IN ('manuell','tray')),
  rechner TEXT,
  chiffre TEXT,
  schluessel_id TEXT,
  parameter JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(parameter) = 'object'),
  aktiv BOOLEAN NOT NULL DEFAULT true,
  letzter_test JSONB,
  erstellt_von TEXT NOT NULL DEFAULT 'user',
  erstellt_am TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  geaendert_am TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_modell_endpunkte_url ON modell_endpunkte (lower(basis_url));
ALTER TABLE model_registry ADD COLUMN IF NOT EXISTS endpunkt_id UUID REFERENCES modell_endpunkte(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_model_registry_endpunkt ON model_registry (endpunkt_id) WHERE endpunkt_id IS NOT NULL;
`;
