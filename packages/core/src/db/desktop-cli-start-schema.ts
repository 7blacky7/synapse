/** Spiegel von schema-sql/209_desktop_cli_start.sql (eingebunden t375). */
export const DESKTOP_CLI_START_SCHEMA_SQL = `
-- P30-T26: Desktop-Entscheidung je Konto, Projekt und Rechner.
CREATE TABLE IF NOT EXISTS desktop_cli_praeferenzen (
  konto TEXT NOT NULL, projekt TEXT NOT NULL, hostname TEXT NOT NULL,
  entscheidung TEXT NOT NULL CHECK (entscheidung IN ('lokal','plattform','spaeter')),
  geaendert_am TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (konto,projekt,hostname)
);

CREATE TABLE IF NOT EXISTS desktop_cli_angebote (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  konto TEXT NOT NULL, projekt TEXT NOT NULL, hostname TEXT NOT NULL,
  cli TEXT NOT NULL CHECK (cli IN ('claude','codex','agy','gemini')),
  name TEXT NOT NULL, pruefung JSONB NOT NULL, erstellt_am TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  verbraucht_am TIMESTAMPTZ, entscheidung TEXT, grund TEXT, kontext_aktiv BOOLEAN NOT NULL DEFAULT FALSE
);
ALTER TABLE desktop_cli_angebote ADD COLUMN IF NOT EXISTS kontext_aktiv BOOLEAN NOT NULL DEFAULT FALSE;
-- Alte Gemini-CLI-Angebote abschließen, damit sie im Verlauf erhalten bleiben.
UPDATE desktop_cli_angebote
   SET verbraucht_am=NOW(), entscheidung='verwerfen', grund='desktop_cli_entfernt'
 WHERE cli='gemini' AND verbraucht_am IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_desktop_cli_angebote_offen
  ON desktop_cli_angebote(konto,projekt,hostname,cli) WHERE verbraucht_am IS NULL;

CREATE TABLE IF NOT EXISTS desktop_cli_kontext (
  identity_id TEXT PRIMARY KEY REFERENCES agent_identitaeten(id) ON DELETE CASCADE,
  aktiv BOOLEAN NOT NULL, seit TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

`;
