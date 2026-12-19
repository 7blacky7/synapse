-- P35-T31: Einmalige Inbox-Aufbereitung je logischem Lauf, Alttexte bleiben lesbar.
ALTER TABLE agent_identitaet_laeufe ADD COLUMN IF NOT EXISTS inbox_neustart_geprueft_am TIMESTAMPTZ;
ALTER TABLE specialist_inbox ADD COLUMN IF NOT EXISTS neustart_veraltet_lauf_id TEXT;
ALTER TABLE specialist_inbox ADD COLUMN IF NOT EXISTS neustart_hinweis_lauf_id TEXT;
CREATE INDEX IF NOT EXISTS idx_specialist_inbox_neustart_veraltet
  ON specialist_inbox(to_identity_id,id DESC) WHERE neustart_veraltet_lauf_id IS NOT NULL AND neustart_hinweis_lauf_id IS NULL;
