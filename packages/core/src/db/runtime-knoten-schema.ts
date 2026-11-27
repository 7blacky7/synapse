/** P24-T23: Spiegel 184_runtime_knoten.sql. Additiv/idempotent; nach agent_runtime_instances ausfuehren. */
export const RUNTIME_KNOTEN_SCHEMA_SQL = `
-- P24-T23 / 184. Ort einer Agenten-Runtime: 'server' (lokaler Docker der API, Bestand) oder 'knoten' (Tray-Knoten knoten_id,
-- gesteuert ueber work_jobs runtime_auftrag). Setzen nur ausdruecklich (User), nie automatisch. Additiv und idempotent.
ALTER TABLE agent_runtime_instances ADD COLUMN IF NOT EXISTS ort TEXT NOT NULL DEFAULT 'server';
ALTER TABLE agent_runtime_instances ADD COLUMN IF NOT EXISTS knoten_id TEXT;
`;
