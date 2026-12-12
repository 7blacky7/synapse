export const TEILPROJEKT_FREIGABE_SCHEMA_SQL = `
-- P22-T357: befristete Teilprojekt-Freigaben. Nur Metadaten und Server-Identitäten.
CREATE TABLE IF NOT EXISTS teilprojekt_freigaben (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  identity_id TEXT NOT NULL REFERENCES agent_identitaeten(id) ON DELETE CASCADE,
  context_epoch INTEGER NOT NULL,
  account_id UUID NOT NULL REFERENCES auth_accounts(id) ON DELETE CASCADE,
  quellprojekt TEXT NOT NULL,
  ausfuehrungsprojekt TEXT NOT NULL,
  zielhost TEXT NOT NULL,
  daemon_token_hash TEXT NOT NULL REFERENCES auth_tokens(token_hash) ON DELETE CASCADE,
  shell_job_id UUID UNIQUE REFERENCES shell_jobs(id) ON DELETE CASCADE,
  eintraege JSONB NOT NULL CHECK (jsonb_typeof(eintraege) = 'array'),
  gueltig_bis TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_teilprojekt_freigaben_ablauf ON teilprojekt_freigaben(gueltig_bis);
CREATE INDEX IF NOT EXISTS idx_teilprojekt_freigaben_token ON teilprojekt_freigaben(daemon_token_hash);
-- Die Kennzeichnung bleibt nach Ablauf oder Entzug bestehen. Der Job fällt nie in die normale Shell zurück.
ALTER TABLE shell_jobs ADD COLUMN IF NOT EXISTS teilprojekt_freigabe_id UUID;
`;
