/** P33: Spiegel schema-sql/202_modell_endpunkt_freigaben.sql. Additiv und idempotent (NACH auth_accounts und modell_endpunkte ausfuehren). */
export const MODELL_ENDPUNKT_FREIGABEN_SCHEMA_SQL = `
ALTER TABLE modell_endpunkte ADD COLUMN IF NOT EXISTS account_id UUID REFERENCES auth_accounts(id);
UPDATE modell_endpunkte SET account_id = '00000000-0000-4000-8000-000000000001' WHERE account_id IS NULL;
CREATE TABLE IF NOT EXISTS modell_endpunkt_freigaben (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  endpunkt_id UUID NOT NULL REFERENCES modell_endpunkte(id) ON DELETE CASCADE,
  art TEXT NOT NULL CHECK (art IN ('konto','projekt')),
  account_id UUID REFERENCES auth_accounts(id),
  project TEXT,
  gesetzt_von TEXT NOT NULL,
  user_zustimmung TEXT,
  grund TEXT,
  am TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  entzogen_am TIMESTAMPTZ,
  entzogen_von TEXT,
  CHECK ((art = 'konto' AND account_id IS NOT NULL AND project IS NULL) OR (art = 'projekt' AND project IS NOT NULL AND account_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_modell_endpunkt_freigabe_aktiv ON modell_endpunkt_freigaben
  (endpunkt_id, art, COALESCE(account_id::text, ''), COALESCE(project, '')) WHERE entzogen_am IS NULL;
CREATE INDEX IF NOT EXISTS idx_modell_endpunkt_freigabe_projekt ON modell_endpunkt_freigaben (project) WHERE entzogen_am IS NULL AND art = 'projekt';
CREATE TABLE IF NOT EXISTS modell_endpunkt_nutzung (
  endpunkt_id UUID NOT NULL REFERENCES modell_endpunkte(id) ON DELETE CASCADE,
  modell TEXT NOT NULL,
  project TEXT NOT NULL,
  tag DATE NOT NULL,
  aufrufe INTEGER NOT NULL DEFAULT 0,
  fehler INTEGER NOT NULL DEFAULT 0,
  tokens_ein BIGINT NOT NULL DEFAULT 0,
  tokens_aus BIGINT NOT NULL DEFAULT 0,
  dauer_ms BIGINT NOT NULL DEFAULT 0,
  letzte_am TIMESTAMPTZ,
  PRIMARY KEY (endpunkt_id, modell, project, tag)
);
CREATE TABLE IF NOT EXISTS modell_endpunkt_belegung (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  endpunkt_id UUID NOT NULL REFERENCES modell_endpunkte(id) ON DELETE CASCADE,
  modell TEXT NOT NULL,
  project TEXT NOT NULL,
  identity_id UUID,
  seit TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  bis TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_modell_endpunkt_belegung ON modell_endpunkt_belegung (endpunkt_id, bis);
CREATE TABLE IF NOT EXISTS modell_endpunkt_token (
  hash TEXT PRIMARY KEY CHECK (hash ~ '^[0-9a-f]{64}$'),
  endpunkt_id UUID NOT NULL REFERENCES modell_endpunkte(id) ON DELETE CASCADE,
  project TEXT NOT NULL,
  identity_id UUID,
  erstellt_am TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ablauf TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_modell_endpunkt_token_ablauf ON modell_endpunkt_token (ablauf);
`;
