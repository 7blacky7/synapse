/** P33-T8: Spiegel von schema-sql/206_modell_endpunkt_tray.sql. */
export const MODELL_ENDPUNKT_TRAY_SCHEMA_SQL = `
-- P33-T8: Tray-Ziel getrennt von der direkten P33-Adresse halten.
-- basis_url bleibt für manuelle Endpunkte unverändert eindeutig. Tray-Zeilen
-- behalten dort eine reservierte .invalid-Adresse, die nie benutzt wird.
-- Erstbindung aus einem gültigen Konto-Credential am registrierten Knoten.
-- Ein späterer Tokenwechsel kann die Node-ID keinem anderen Konto zuordnen.
CREATE TABLE IF NOT EXISTS modell_endpunkt_tray_knoten (
  node_id TEXT PRIMARY KEY,
  account_id UUID NOT NULL REFERENCES auth_accounts(id),
  angemeldet_am TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE modell_endpunkte ADD COLUMN IF NOT EXISTS tray_node_id TEXT;
ALTER TABLE modell_endpunkte ADD COLUMN IF NOT EXISTS tray_basis_url TEXT
  CHECK (tray_basis_url IS NULL OR tray_basis_url ~ '^https?://');
CREATE UNIQUE INDEX IF NOT EXISTS uq_modell_endpunkte_tray_ziel
  ON modell_endpunkte(tray_node_id, lower(tray_basis_url)) WHERE tray_node_id IS NOT NULL;
`;
