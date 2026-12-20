export const RUNTIME_INSTANZ_SHARE_SCHEMA_SQL = `
-- P35-T46 Share: genau eine vorbereitete Übergabe je Agenten-Identität.
CREATE TABLE IF NOT EXISTS runtime_instanz_share_uebergaben (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  identity_id TEXT NOT NULL REFERENCES agent_identitaeten(id) ON DELETE CASCADE,
  konto_id UUID NOT NULL REFERENCES auth_accounts(id),
  projekt TEXT NOT NULL,
  agent TEXT NOT NULL,
  quell_job_id UUID NOT NULL REFERENCES specialist_jobs(id),
  quell_instanz_id UUID NOT NULL REFERENCES runtime_container_instanzen(id),
  quell_generation INTEGER NOT NULL CHECK (quell_generation > 0),
  ziel_instanz_id UUID NOT NULL REFERENCES runtime_container_instanzen(id),
  ziel_generation INTEGER NOT NULL CHECK (ziel_generation > 0),
  status TEXT NOT NULL DEFAULT 'vorbereitung' CHECK (status IN ('vorbereitung','bereit','eingereiht','fertig','fehlgeschlagen')),
  revision TEXT CHECK (revision ~ '^[0-9a-f]{64}$'),
  start_job_id UUID REFERENCES specialist_jobs(id),
  gueltig_bis TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()+interval '10 minutes',
  erstellt_am TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CHECK (quell_instanz_id <> ziel_instanz_id OR quell_generation <> ziel_generation)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_runtime_instanz_share_offen
  ON runtime_instanz_share_uebergaben (identity_id) WHERE status IN ('vorbereitung','bereit','eingereiht');
`;
