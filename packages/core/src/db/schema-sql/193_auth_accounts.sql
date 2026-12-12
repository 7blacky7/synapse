-- P31-T1: angewandt nach 70_auth und 111_agent_identitaet.
CREATE TABLE IF NOT EXISTS auth_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  rolle TEXT NOT NULL CHECK (rolle IN ('instanz_admin', 'account_nutzer')),
  gesperrt BOOLEAN NOT NULL DEFAULT FALSE,
  erstellt_am TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT auth_accounts_admin_aktiv CHECK (rolle <> 'instanz_admin' OR NOT gesperrt)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_auth_accounts_ein_admin ON auth_accounts(rolle) WHERE rolle = 'instanz_admin';

INSERT INTO auth_accounts (id, name, rolle)
VALUES ('00000000-0000-4000-8000-000000000001', 'Bestand', 'instanz_admin')
ON CONFLICT (id) DO NOTHING;

-- Einmaliger Backfill der bisherigen Installation. Spätere Zeilen ohne Account
-- werden im Kontobetrieb abgewiesen, auch wenn dieser Startblock erneut läuft.
DO $p31$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute WHERE attrelid = 'auth_tokens'::regclass
      AND attname = 'account_id' AND NOT attisdropped
  ) THEN
    ALTER TABLE auth_tokens ADD COLUMN account_id UUID REFERENCES auth_accounts(id);
    UPDATE auth_tokens SET account_id = '00000000-0000-4000-8000-000000000001';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute WHERE attrelid = 'agent_identitaeten'::regclass
      AND attname = 'account_id' AND NOT attisdropped
  ) THEN
    ALTER TABLE agent_identitaeten ADD COLUMN account_id UUID REFERENCES auth_accounts(id);
    UPDATE agent_identitaeten SET account_id = '00000000-0000-4000-8000-000000000001';
  END IF;
END;
$p31$;
CREATE INDEX IF NOT EXISTS idx_auth_tokens_account_id ON auth_tokens(account_id);
