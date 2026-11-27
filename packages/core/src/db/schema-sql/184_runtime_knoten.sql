-- P24-T23 / 184. Ort einer Agenten-Runtime: 'server' (lokaler Docker der API, Bestand) oder 'knoten' (Tray-Knoten knoten_id,
-- gesteuert ueber work_jobs runtime_auftrag; rest-api agent-runtime/knoten-zugriff.ts). Setzen nur ausdruecklich (User), nie automatisch.
-- Additiv und idempotent. Laufzeit-Spiegel: packages/core/src/db/runtime-knoten-schema.ts (RUNTIME_KNOTEN_SCHEMA_SQL).
ALTER TABLE agent_runtime_instances ADD COLUMN IF NOT EXISTS ort TEXT NOT NULL DEFAULT 'server';
ALTER TABLE agent_runtime_instances ADD COLUMN IF NOT EXISTS knoten_id TEXT;
