-- P22-T341 / 183. Embedding-Auftragsweg (work_jobs kind 'embedding'): Einstellwerte (Regel 7; Code-Standard
-- EMBEDDING_AUFTRAG_EINSTELLUNGEN in services/embedding-auftrag-einstellungen.ts, keine Zeile = Standard). Additiv und idempotent.
-- Laufzeit-Spiegel: packages/core/src/db/embedding-auftrag-einstellungen-schema.ts (EMBEDDING_AUFTRAG_EINSTELLUNGEN_SCHEMA_SQL).
CREATE TABLE IF NOT EXISTS embedding_auftrag_einstellungen (
 name TEXT PRIMARY KEY, wert JSONB NOT NULL, grund TEXT NOT NULL,
 gesetzt_von TEXT NOT NULL, gesetzt_am TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
