-- P30-T26: Windows-PC-Auftragsabruf ohne lokal registriertes Projekt.
CREATE TABLE IF NOT EXISTS desktop_konto_abrufe (
  account_id UUID NOT NULL,
  hostname TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  zuletzt TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (account_id, hostname, token_hash)
);
ALTER TABLE specialist_jobs ADD COLUMN IF NOT EXISTS desktop_konto_id UUID;
ALTER TABLE specialist_jobs ADD COLUMN IF NOT EXISTS desktop_claim_token TEXT;
CREATE INDEX IF NOT EXISTS idx_specialist_desktop_konto_pending
  ON specialist_jobs(desktop_konto_id, (args->>'target_hostname'), created_at)
  WHERE desktop_konto_id IS NOT NULL AND status='pending';
