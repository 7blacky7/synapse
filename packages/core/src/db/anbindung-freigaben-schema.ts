/** P30-T2: Spiegel schema-sql/185_anbindung_freigaben.sql. Additiv und idempotent. */
export const ANBINDUNG_FREIGABEN_SCHEMA_SQL = `
-- P30-T2 / 185. Account-weite Freigaben je Anbieter und Modell (CLI und API), ohne Projektspalte.
-- modell '*' = ganzer Anbieter. Ohne Zeile gilt das bisherige Verhalten. Wirkt nur mit Produkt-Schalter anbindungen_freigaben.
CREATE TABLE IF NOT EXISTS anbindung_freigaben (
  anbieter TEXT NOT NULL,
  modell TEXT NOT NULL,
  frei BOOLEAN NOT NULL,
  grund TEXT NOT NULL,
  gesetzt_von TEXT NOT NULL,
  gesetzt_am TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (anbieter, modell)
);
`;
