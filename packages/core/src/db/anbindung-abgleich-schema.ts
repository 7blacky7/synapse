/** P30-T4: Spiegel schema-sql/186_anbindung_abgleich.sql. Additiv und idempotent. */
export const ANBINDUNG_ABGLEICH_SCHEMA_SQL = `
-- P30-T4 / 186. Je Abgleich eine Zeile mit Ergebnis je Anbieter, dazu die API-Preise dieses Zeitpunkts (Verlauf fuer "seit letztem Abgleich").
CREATE TABLE IF NOT EXISTS anbindung_abgleiche (
  id BIGSERIAL PRIMARY KEY,
  zeitpunkt TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ausloeser TEXT NOT NULL,
  ergebnis JSONB NOT NULL
);
CREATE TABLE IF NOT EXISTS anbindung_preis_verlauf (
  abgleich_id BIGINT NOT NULL REFERENCES anbindung_abgleiche(id) ON DELETE CASCADE,
  anbieter TEXT NOT NULL,
  modell TEXT NOT NULL,
  eingabe_usd_mtok NUMERIC(12,6),
  ausgabe_usd_mtok NUMERIC(12,6),
  context_window INTEGER,
  PRIMARY KEY (abgleich_id, anbieter, modell)
);
ALTER TABLE model_registry ADD COLUMN IF NOT EXISTS anbieter_fehlt_seit TIMESTAMPTZ;
ALTER TABLE model_registry ALTER COLUMN context_window DROP NOT NULL;
UPDATE model_registry SET context_window = NULL WHERE context_window = 0 AND provider IN ('anthropic-api','openrouter-api','deepseek-api','venice-api');
`;
