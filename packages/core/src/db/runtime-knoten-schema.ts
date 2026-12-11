/** P24-T23: Spiegel 184_runtime_knoten.sql. Additiv/idempotent; nach agent_runtime_instances ausfuehren. */
export const RUNTIME_KNOTEN_SCHEMA_SQL = `
-- P24-T23 / 184. Ort einer Agenten-Runtime: 'server' (lokaler Docker der API, Bestand) oder 'knoten' (Tray-Knoten knoten_id,
-- gesteuert ueber work_jobs runtime_auftrag). Setzen nur ausdruecklich (User), nie automatisch. Additiv und idempotent.
ALTER TABLE agent_runtime_instances ADD COLUMN IF NOT EXISTS ort TEXT NOT NULL DEFAULT 'server';
ALTER TABLE agent_runtime_instances ADD COLUMN IF NOT EXISTS knoten_id TEXT;
-- P29-T3 (Variante A, gemeinsamer CLI-Container): mehrere Runtime-Zeilen (claude, codex) duerfen denselben container_name
-- 'synapse-runtime-cli' tragen. UNIQUE(container_name) wird durch einen normalen Index ersetzt. Alle Lookups laufen ueber den
-- Primaerschluessel runtime bzw. Join i.runtime = $2 (runtime-daemon-zugang.ts); daemon_restore_host_bindings ist je token_hash eindeutig.
-- Rueckweg (nur wenn alle container_name wieder verschieden sind): DROP INDEX IF EXISTS idx_agent_runtime_instances_container_name;
--   ALTER TABLE agent_runtime_instances ADD CONSTRAINT agent_runtime_instances_container_name_key UNIQUE (container_name);
ALTER TABLE agent_runtime_instances DROP CONSTRAINT IF EXISTS agent_runtime_instances_container_name_key;
CREATE INDEX IF NOT EXISTS idx_agent_runtime_instances_container_name ON agent_runtime_instances (container_name);
`;
