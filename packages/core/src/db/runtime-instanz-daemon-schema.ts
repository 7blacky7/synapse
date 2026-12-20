export const RUNTIME_INSTANZ_DAEMON_SCHEMA_SQL = `
-- P35-T46: Container-Daemon und Spezialistenjob sind an dieselbe physische Generation gebunden.
CREATE TABLE IF NOT EXISTS runtime_instanz_daemon_zugaenge (
  instanz_id UUID NOT NULL REFERENCES runtime_container_instanzen(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL CHECK (generation > 0),
  runtime TEXT NOT NULL CHECK (runtime IN ('claude','codex')),
  token_hash TEXT NOT NULL UNIQUE REFERENCES auth_tokens(token_hash) ON DELETE CASCADE,
  zuletzt_gesehen TIMESTAMPTZ,
  PRIMARY KEY (instanz_id,runtime)
);
CREATE TABLE IF NOT EXISTS runtime_instanz_spezialistenjobs (
  job_id UUID PRIMARY KEY REFERENCES specialist_jobs(id) ON DELETE CASCADE,
  instanz_id UUID NOT NULL REFERENCES runtime_container_instanzen(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL CHECK (generation > 0),
  konto_id UUID NOT NULL REFERENCES auth_accounts(id),
  cli TEXT NOT NULL CHECK (cli IN ('claude','codex','agy')),
  claim_token_hash TEXT
);
CREATE INDEX IF NOT EXISTS idx_runtime_instanz_spezialistenjobs_ziel
  ON runtime_instanz_spezialistenjobs (instanz_id,generation);
`;

export const RUNTIME_INSTANZ_DAEMON_HEARTBEAT_SCHEMA_SQL = `
-- P35-T46: Lebenszeichen gehören zum konkreten geclaimten Runtime-Daemon.
ALTER TABLE runtime_instanz_daemon_zugaenge
  ADD COLUMN IF NOT EXISTS daemon_id TEXT;
`;
