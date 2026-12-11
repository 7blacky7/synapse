/** P30-T8: Spiegel schema-sql/188_anbindung_router.sql. Additiv und idempotent. */
export const ANBINDUNG_ROUTER_SCHEMA_SQL = `
-- P30-T8 / 188. Auto-Router je Agent: Einstellung (Ausweich-Reihenfolge, Regeln) und Protokoll der Wechsel.
CREATE TABLE IF NOT EXISTS anbindung_router (
  identity_id UUID PRIMARY KEY,
  aktiv BOOLEAN NOT NULL DEFAULT FALSE,
  kette JSONB NOT NULL DEFAULT '[]'::jsonb,
  regeln JSONB NOT NULL DEFAULT '{}'::jsonb,
  akteur JSONB NOT NULL,
  gesetzt_von TEXT NOT NULL,
  gesetzt_am TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS anbindung_router_protokoll (
  id BIGSERIAL PRIMARY KEY,
  identity_id UUID NOT NULL,
  von TEXT,
  nach TEXT NOT NULL,
  anlass TEXT NOT NULL,
  erfolg BOOLEAN NOT NULL,
  fehler TEXT,
  erstellt_am TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_anbindung_router_protokoll ON anbindung_router_protokoll (identity_id, id DESC);
`;
