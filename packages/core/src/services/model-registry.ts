/**
 * Model-Registry Service: zentraler DB-Loader fuer Spezialisten-Modelle.
 *
 * Architektur (DB-1 Bootstrap):
 * - In-Memory-Cache wird beim ersten Lookup populiert.
 * - Cache lebt fuer Prozess-Lebensdauer (Wrapper, MCP-Server, REST-API).
 * - Bei DB-Down → klare Error-Message (KEIN silent fallback, sonst falsche
 *   Schwellen).
 * - Multi-Daemon: kein Cache-Drift weil agent_sessions.id PK ist und
 *   Modell pro Spawn fixiert wird (siehe DB-2-Begruendung).
 *
 * KEIN PostgreSQL LISTEN/NOTIFY. Wenn Modell-Daten geaendert werden:
 * MCP-Server / Wrapper neustarten (Maintenance-Event).
 */

import { getPool } from '../db/index.js';

export type Provider = 'anthropic' | 'google' | string;

export interface ModelEntry {
  alias: string;
  fullId: string;
  provider: Provider;
  contextWindow: number | null;
  outputLimit?: number | null;
  envRequired: string[];
  binary: 'claude' | 'node';
  runtimePath?: string | null;
  corridorMin: number;
  corridorMax: number;
  pricingInputUsdPerMtok?: number | null;
  pricingOutputUsdPerMtok?: number | null;
  pricingCacheUsdPerMtok?: number | null;
  cutoffDate?: string | null;
  enabled: boolean;
  /** Stufe fuer claude --effort, wenn der Spawn keine nennt (NULL = kein Flag) */
  defaultEffort?: string | null;
  /** Stufen fuer claude --effort; leer = kein Flag (haiku 4.5, node-Runtimes) */
  effortStufen?: string[];
}

let cache: Map<string, ModelEntry> | null = null;

interface DbRow {
  alias: string;
  full_id: string;
  provider: string;
  context_window: number | null;
  output_limit: number | null;
  env_required: string[] | null;
  runtime_binary: string;
  runtime_path: string | null;
  corridor_min: number;
  corridor_max: number;
  pricing_input_usd_per_mtok: string | null;
  pricing_output_usd_per_mtok: string | null;
  pricing_cache_usd_per_mtok: string | null;
  /** als ::text gelesen — ein DATE-Objekt waere lokale Mitternacht, toISOString() gaebe oestlich von UTC den Vortag */
  cutoff_date: string | null;
  enabled: boolean;
  default_effort?: string | null;
  effort_stufen?: string[] | null;
}

function rowToEntry(row: DbRow): ModelEntry {
  return {
    alias: row.alias,
    fullId: row.full_id,
    provider: row.provider,
    contextWindow: row.context_window,
    outputLimit: row.output_limit,
    envRequired: row.env_required ?? [],
    binary: (row.runtime_binary === 'node' ? 'node' : 'claude'),
    runtimePath: row.runtime_path,
    corridorMin: row.corridor_min,
    corridorMax: row.corridor_max,
    pricingInputUsdPerMtok: row.pricing_input_usd_per_mtok ? Number(row.pricing_input_usd_per_mtok) : null,
    pricingOutputUsdPerMtok: row.pricing_output_usd_per_mtok ? Number(row.pricing_output_usd_per_mtok) : null,
    pricingCacheUsdPerMtok: row.pricing_cache_usd_per_mtok ? Number(row.pricing_cache_usd_per_mtok) : null,
    cutoffDate: row.cutoff_date ? String(row.cutoff_date).slice(0, 10) : null,
    enabled: row.enabled,
    defaultEffort: row.default_effort ?? null,
    effortStufen: row.effort_stufen ?? [],
  };
}

async function loadCache(): Promise<Map<string, ModelEntry>> {
  if (cache) return cache;
  const pool = getPool();
  const result = await pool.query<DbRow>(
    `SELECT alias, full_id, provider, context_window, output_limit, env_required, runtime_binary, runtime_path,
            corridor_min, corridor_max, pricing_input_usd_per_mtok, pricing_output_usd_per_mtok,
            pricing_cache_usd_per_mtok, cutoff_date::text AS cutoff_date, enabled,
            default_effort, effort_stufen
     FROM model_registry WHERE enabled = true`,
  );
  cache = new Map(result.rows.map(r => [r.alias, rowToEntry(r)]));
  return cache;
}

/**
 * Loest einen Alias auf einen ModelEntry auf.
 * Returns null wenn unbekannt — Caller MUSS auf null checken und klare Error
 * mit listAliases() zurueckgeben (DB-4).
 */
export async function getModel(alias: string, anbieter?: Provider): Promise<ModelEntry | null> {
  const map = await loadCache();
  const exakt = map.get(alias);
  if (exakt && (!anbieter || exakt.provider === anbieter)) return exakt;
  // Kanonische CLI-IDs bleiben ohne Provider bei der CLI, selbst wenn eine API dieselbe ID meldet.
  return [...map.values()].filter(m => m.fullId === alias && (!anbieter || m.provider === anbieter))
    .sort((a, b) => Number(a.provider.endsWith('-api')) - Number(b.provider.endsWith('-api')) ||
      a.provider.localeCompare(b.provider) || a.alias.length - b.alias.length || a.alias.localeCompare(b.alias))[0] ?? null;
}

/** Vergleicht Selbstauskünfte anhand registrierter Alias- und Voll-IDs, einschließlich Kontextvariante. */
export async function gleichesRegistriertesModell(links: unknown, rechts: unknown): Promise<boolean> {
  if (links === rechts) return true;
  if (typeof links !== 'string' || typeof rechts !== 'string') return false;
  const katalog = await loadCache().catch(() => null);
  const a = katalog?.get(links);
  const b = katalog?.get(rechts);
  if (!a && !b) return false;

  const vollId = (m: ModelEntry) => m.alias.endsWith('[1m]') && !m.fullId.endsWith('[1m]')
    ? m.fullId + '[1m]' : m.fullId;
  if (a && b) return a.provider === b.provider && vollId(a) === vollId(b);
  return a ? vollId(a) === rechts : !!b && links === vollId(b);
}

/** Explizite Freigabe des Codex-Abo-Modells. Vorhandene fremde Aliase bleiben unangetastet. */
export async function aktiviereCodexDesktopModell(): Promise<ModelEntry | null> {
  const r = await getPool().query<DbRow>(
    `INSERT INTO model_registry(alias,full_id,provider,context_window,runtime_binary,runtime_path,corridor_min,corridor_max,enabled)
      VALUES('gpt-6.2-sol-codex','gpt-6.2-sol','openai',NULL,'node','@synapse/agents/codex-runtime',80,90,true)
      ON CONFLICT(alias) DO UPDATE SET enabled=true,updated_at=NOW()
      WHERE model_registry.provider=EXCLUDED.provider AND model_registry.full_id=EXCLUDED.full_id
        AND model_registry.runtime_binary=EXCLUDED.runtime_binary AND model_registry.runtime_path=EXCLUDED.runtime_path
      RETURNING *, cutoff_date::text AS cutoff_date`);
  if (!r.rows[0]) return null;
  invalidateCache();
  return rowToEntry(r.rows[0]);
}

/** Liste aller aktiven Modell-Aliases. Nuetzlich fuer Error-Messages und MCP-Tool-Schemas. */
export async function listAliases(): Promise<string[]> {
  const map = await loadCache();
  return Array.from(map.keys());
}

export async function listModels(): Promise<ModelEntry[]> {
  const map = await loadCache();
  return Array.from(map.values());
}

export async function listProviders(): Promise<Provider[]> {
  const map = await loadCache();
  return Array.from(new Set(Array.from(map.values()).map(e => e.provider)));
}

/** Cache zuruecksetzen (z.B. nach Modell-Update via Web-UI). Nicht thread-safe — nur fuer Tests + Maintenance. */
export function invalidateCache(): void {
  cache = null;
}

// ---------------------------------------------------------------------------
// Provider-Credentials (PL #7667 Punkt 2)
// ---------------------------------------------------------------------------

/**
 * Liefert den API-Key fuer einen Provider aus der provider_credentials-Tabelle.
 * Nur relevant wenn SYNAPSE_GEMINI_USE_EMBEDDING_KEY=false. Sonst wird die ENV
 * direkt benutzt.
 */
export async function getProviderCredential(provider: string): Promise<string | null> {
  const pool = getPool();
  const result = await pool.query<{ api_key: string }>(
    `SELECT api_key FROM provider_credentials WHERE provider = $1`,
    [provider],
  );
  return result.rows[0]?.api_key ?? null;
}

export async function setProviderCredential(provider: string, apiKey: string): Promise<void> {
  const pool = getPool();
  await pool.query(
    `INSERT INTO provider_credentials (provider, api_key, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (provider) DO UPDATE SET api_key = EXCLUDED.api_key, updated_at = NOW()`,
    [provider, apiKey],
  );
}
