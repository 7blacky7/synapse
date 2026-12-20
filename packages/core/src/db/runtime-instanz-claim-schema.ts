export const RUNTIME_INSTANZ_CLAIM_SCHEMA_SQL = `
-- P35-T46 Stufe 2a: geprüfte physische Tray-Instanz und autoritative Bindung eines Work-Jobs.
ALTER TABLE runtime_container_instanzen ADD COLUMN IF NOT EXISTS docker_id TEXT
  CHECK (docker_id ~ '^[0-9a-f]{64}$');

CREATE TABLE IF NOT EXISTS runtime_instanz_work_auftraege (
  job_id UUID PRIMARY KEY REFERENCES work_jobs(id) ON DELETE CASCADE,
  instanz_id UUID NOT NULL REFERENCES runtime_container_instanzen(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL CHECK (generation > 0),
  konto_id UUID NOT NULL REFERENCES auth_accounts(id),
  knoten_id TEXT NOT NULL,
  docker_id TEXT NOT NULL CHECK (docker_id ~ '^[0-9a-f]{64}$'),
  recht TEXT NOT NULL CHECK (recht IN ('nutzen', 'steuern')),
  cli TEXT CHECK (cli IS NULL OR cli ~ '^[a-z][a-z0-9-]{1,20}$')
);
`;
