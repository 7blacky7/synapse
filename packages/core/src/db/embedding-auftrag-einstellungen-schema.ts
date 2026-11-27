/** P22-T341: Spiegel 183_embedding_auftrag_einstellungen.sql. Additiv/idempotent. */
export const EMBEDDING_AUFTRAG_EINSTELLUNGEN_SCHEMA_SQL = `
-- P22-T341 / 183. Embedding-Auftragsweg: Einstellwerte (Regel 7; Code-Standard EMBEDDING_AUFTRAG_EINSTELLUNGEN
-- in services/embedding-auftrag-einstellungen.ts, keine Zeile = Standard). Additiv und idempotent.
CREATE TABLE IF NOT EXISTS embedding_auftrag_einstellungen (
 name TEXT PRIMARY KEY, wert JSONB NOT NULL, grund TEXT NOT NULL,
 gesetzt_von TEXT NOT NULL, gesetzt_am TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;
