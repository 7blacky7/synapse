/** P30-T5: Spiegel schema-sql/187_anbindung_budget.sql. Additiv und idempotent. */
export const ANBINDUNG_BUDGET_SCHEMA_SQL = `
-- P30-T5 / 187. Zusaetzliches Budget je API-Anbieter (nur enger als das globale API-Budget) und je Warnung genau eine Zeile.
CREATE TABLE IF NOT EXISTS anbindung_budgets (
  anbieter TEXT PRIMARY KEY,
  grenze_usd NUMERIC(12,4) NOT NULL CHECK (grenze_usd > 0),
  zeitraum TEXT NOT NULL CHECK (zeitraum IN ('tag','woche','monat')),
  grund TEXT NOT NULL,
  gesetzt_von TEXT NOT NULL,
  gesetzt_am TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS anbindung_warnungen (
  schluessel TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  am TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;
