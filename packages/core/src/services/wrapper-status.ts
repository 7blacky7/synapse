/**
 * MODUL: wrapper-status Service
 * ZWECK: Source-of-Truth fuer laufende Wrapper/Spezialisten in PostgreSQL.
 *
 * Ersetzt .synapse/agents/status.json als primaere Datenquelle.
 * Beide Eingangs-Pfade (stdio-MCP + REST) nutzen diese Funktionen.
 * status.json bleibt als optionaler Cache fuer Backward-Compat.
 *
 * PARTIAL-UPDATE-SEMANTIK:
 *   Felder die nicht uebergeben werden (undefined → null) werden auf
 *   bestehende DB-Werte gefallen. Nur explizit gesetzte Felder aendern sich.
 *   Ausnahme: last_activity wird immer auf NOW() gesetzt.
 */

import { getPool } from '../db/client.js'
import type { PoolClient } from 'pg'
import { ohneEntfernte } from './agent-entfernung.js'
import { agentBezugFuer, aktuellerAgentAufruf, leseAgentBezugModus, loeseAgentZiel, type AgentZiel } from './agent-bezug.js'

function wrapperZiel(agent: string | AgentZiel, project: string): AgentZiel {
  const z = typeof agent === 'string' ? agentBezugFuer(project, agent) : agent
  if (z.project !== project) throw new Error('wrapper_ziel_projekt_falsch')
  if (z.art === 'identity' && aktuellerAgentAufruf()?.bezug.modus === 'alt') throw new Error('wrapper_identity_im_altmodus')
  return z
}

export interface WrapperStatusRow {
  identityId?: string | null
  aboLimitBis?: Date | null
  agentName: string
  project: string
  wrapperPid: number | null
  innerPid: number | null
  socketPath: string | null
  model: string | null
  modelFullId: string | null
  provider: string | null
  status: 'running' | 'idle' | 'crashed' | 'stopped' | 'entfernt'
  busy: boolean
  currentTask: string | null
  contextCeiling: number | null
  tokensInput: number | null
  tokensOutput: number | null
  tokensPercent: number | null
  channels: string[]
  connectedMcp: boolean
  lastActivity: Date
  /** P22-T125 R2c: unverkuerzter PG-Text fuer die Laufbindung; niemals aus Date rekonstruieren. */
  lastActivityExakt?: string | null
  /** false = der Wrapper schlaegt nicht mehr von selbst. wake/NOTIFY wirken weiter. */
  heartbeatEnabled: boolean
  /** null = adaptive Ladder (10s..60min). Zahl = fester Takt in Millisekunden. */
  heartbeatIntervalMs: number | null
  /**
   * Effort-Stufe (claude --effort), mit der der Spezialist gestartet wurde. Nur Anzeige:
   * Rotation und keep_alive holen sie aus SYNAPSE_AGENT_EFFORT des Wrappers.
   * null = kein Flag (haiku, Gemini) oder Wrapper von vor dem Feld.
   */
  effort?: string | null
  /** P22-T118/T125: letzter Ende-Befund (Schema 150). Nur gueltig bei status 'crashed' und gleicher wrapper_pid (wrapperEndeAnzeige). */
  beendetUrsache?: string | null
  beendetErkanntAm?: Date | null
  beendetDetails?: Record<string, unknown> | null
}

/** Datenbank-Row (snake_case) → WrapperStatusRow (camelCase) */
function mapRow(row: Record<string, unknown>): WrapperStatusRow {
  return {
    ...(row.identity_id ? { identityId: row.identity_id as string } : {}),
    ...(row.abo_limit_ms ? { aboLimitBis: new Date(Number(row.abo_limit_ms)) } : {}),
    agentName: row.agent_name as string,
    project: row.project as string,
    wrapperPid: row.wrapper_pid as number | null,
    innerPid: row.inner_pid as number | null,
    socketPath: row.socket_path as string | null,
    model: row.model as string | null,
    modelFullId: row.model_full_id as string | null,
    provider: row.provider as string | null,
    status: (row.status as string) as WrapperStatusRow['status'],
    busy: row.busy as boolean,
    currentTask: row.current_task as string | null,
    contextCeiling: row.context_ceiling as number | null,
    tokensInput: row.tokens_input as number | null,
    tokensOutput: row.tokens_output as number | null,
    tokensPercent: row.tokens_percent != null ? Number(row.tokens_percent) : null,
    channels: (row.channels as string[]) ?? [],
    connectedMcp: row.connected_mcp as boolean,
    lastActivity: new Date(row.last_activity as string),
    lastActivityExakt: typeof row.last_activity_exakt === 'string' ? row.last_activity_exakt : null,
    heartbeatEnabled: (row.heartbeat_enabled as boolean) ?? true,
    heartbeatIntervalMs: row.heartbeat_interval_ms != null ? Number(row.heartbeat_interval_ms) : null,
    effort: (row.effort as string | null | undefined) ?? null,
    beendetUrsache: (row.beendet_ursache as string | null | undefined) ?? null,
    beendetErkanntAm: row.beendet_erkannt_am ? new Date(row.beendet_erkannt_am as string) : null,
    beendetDetails: (row.beendet_details as Record<string, unknown> | null | undefined) ?? null,
  }
}

/**
 * Upsert: Schreibt oder aktualisiert einen Wrapper-Status-Eintrag.
 * Wird bei jedem Heartbeat-Tick aufgerufen.
 *
 * PARTIAL-UPDATE-SAFE: Felder die nicht uebergeben werden bleiben unveraendert.
 * Fuer den INSERT-Fall (neue Row) gelten Schema-Defaults (idle/false/{}/false).
 *
 * Empfehlung fuer Caller:
 *   - Heartbeat-Tick (Token-Update): nur tokensInput/Output/Percent uebergeben
 *   - Status-Aenderung: status + busy + currentTask uebergeben
 *   - wrapperStatusFlush (90s-Tick): ALLE Felder uebergeben fuer konsistenten State
 */
export type WrapperStatusEingabe = Partial<WrapperStatusRow> & {
  agentName: string
  project: string
  /**
   * P7-T32: true = inner_pid wird ausdruecklich auf den uebergebenen Wert gesetzt, auch auf NULL (SQL: CASE WHEN $19 THEN $4 ...).
   * Ohne das behaelt COALESCE die PID der ALTEN Session (tot) bis zum naechsten Write mit PID.
   * NIE 0 als Ersatz: process.kill(0, ..) signalisiert die ganze Prozessgruppe.
   */
  innerPidZuruecksetzen?: boolean
}

/** Baut Statement + Parameter des Upserts (rein, ohne DB — testbar). */
export function baueWrapperStatusUpsert(row: WrapperStatusEingabe, ziel?: AgentZiel): { text: string; values: unknown[] } {
  // Konvertiere undefined → null fuer alle optionalen Felder.
  // Im INSERT-Pfad: COALESCE($N, <default>) setzt den richtigen Default.
  // Im UPDATE-Pfad: COALESCE($N, wrapper_status.field) preserviert bestehende Werte.
  // So ist jedes Feld single-source: nur explizit gesetzte Werte aendern die DB.
  const text = `INSERT INTO wrapper_status (
        agent_name, project, wrapper_pid, inner_pid, socket_path,
        model, model_full_id, provider,
        status, busy, current_task,
        context_ceiling, tokens_input, tokens_output, tokens_percent,
        channels, connected_mcp, last_activity, effort
      ) VALUES (
        $1, $2, $3, $4, $5,
        $6, $7, $8,
        COALESCE($9,        'idle'),
        COALESCE($10::BOOLEAN, false),
        $11,
        $12, $13, $14, $15,
        COALESCE($16::TEXT[], '{}'),
        COALESCE($17::BOOLEAN, false),
        NOW(),
        $18
      )
      ON CONFLICT (agent_name, project) DO UPDATE SET
        wrapper_pid     = COALESCE($3,            wrapper_status.wrapper_pid),
        inner_pid       = CASE WHEN $19::BOOLEAN THEN $4 ELSE COALESCE($4, wrapper_status.inner_pid) END,
        socket_path     = COALESCE($5,            wrapper_status.socket_path),
        model           = COALESCE($6,            wrapper_status.model),
        model_full_id   = COALESCE($7,            wrapper_status.model_full_id),
        provider        = COALESCE($8,            wrapper_status.provider),
        status          = COALESCE($9,            wrapper_status.status),
        busy            = COALESCE($10::BOOLEAN,  wrapper_status.busy),
        current_task    = COALESCE($11,           wrapper_status.current_task),
        context_ceiling = COALESCE($12,           wrapper_status.context_ceiling),
        tokens_input    = COALESCE($13,           wrapper_status.tokens_input),
        tokens_output   = COALESCE($14,           wrapper_status.tokens_output),
        tokens_percent  = COALESCE($15,           wrapper_status.tokens_percent),
        channels        = COALESCE($16::TEXT[],   wrapper_status.channels),
        connected_mcp   = COALESCE($17::BOOLEAN,  wrapper_status.connected_mcp),
        effort          = COALESCE($18,           wrapper_status.effort),
        last_activity   = NOW()
      WHERE wrapper_status.status <> 'entfernt'
         OR ($9 IN ('running','idle') AND $19::boolean AND $3 > 1)`
  // $19 = true: inner_pid wird auf $4 gesetzt, auch auf NULL (Reset); sonst bleibt COALESCE.
  const values = [
      row.agentName,
      row.project,
      row.wrapperPid ?? null,
      row.innerPid ?? null,
      row.socketPath ?? null,
      row.model ?? null,
      row.modelFullId ?? null,
      row.provider ?? null,
      row.status ?? null,        // null → INSERT: 'idle', UPDATE: preserve existing
      row.busy ?? null,          // null → INSERT: false, UPDATE: preserve existing
      row.currentTask ?? null,
      row.contextCeiling ?? null,
      row.tokensInput ?? null,
      row.tokensOutput ?? null,
      row.tokensPercent ?? null,
      row.channels ?? null,      // null → INSERT: '{}', UPDATE: preserve existing
      row.connectedMcp ?? null,  // null → INSERT: false, UPDATE: preserve existing
      row.effort ?? null,        // null → preserve existing (Heartbeats schicken kein effort)
      row.innerPidZuruecksetzen === true,
  ]
  const z = wrapperZiel(ziel ?? row.agentName, row.project)
  if (z.art === 'identity') {
    return {
      text: text.replace(/\bwrapper_status\b/g, 'agent_identitaet_wrapper_status')
        .replace('agent_name, project,', 'identity_id, agent_name, project,')
        .replace('        $1, $2, $3,', '        $20, $1, $2, $3,')
        .replace('ON CONFLICT (agent_name, project)', 'ON CONFLICT (identity_id, project)'),
      values: [...values, z.identity_id],
    }
  }
  return { text, values }
}

export async function upsertWrapperStatus(row: WrapperStatusEingabe, ziel?: AgentZiel): Promise<void> {
  const { text, values } = baueWrapperStatusUpsert(row, ziel)
  await getPool().query(text, values)
  // P22-T332 (Schalter lauf_ende_bei_wrapper_ende, Std AUS): Endstatus eines Identitaets-Wrappers (stop/deregister) beendet seinen Lauf.
  if (row.status === 'stopped' || row.status === 'crashed') {
    try {
      const z = wrapperZiel(ziel ?? row.agentName, row.project)
      if (z.art === 'identity') await (await import('./lauf-ende.js')).beendeLaeufeNachWrapperEnde({ project: row.project, identity_id: z.identity_id, quelle: 'wrapper_status_' + row.status })
    } catch (err) { console.error('[lauf-ende] Hook upsertWrapperStatus:', (err as Error)?.message ?? err) }
  }
}

/**
 * Liest den Status eines einzelnen Spezialisten.
 * Gibt null zurueck wenn kein Eintrag vorhanden.
 */
export async function getWrapperStatus(
  agentName: string | AgentZiel,
  project: string,
  alle = false,
): Promise<WrapperStatusRow | null> {
  if (typeof agentName === 'string' && agentName.startsWith('identity:') && (aktuellerAgentAufruf()?.bezug ?? await leseAgentBezugModus()).modus === 'alt') throw new Error('wrapper_identity_im_altmodus')
  const eingabe = typeof agentName === 'string' && agentName.startsWith('identity:')
    ? await loeseAgentZiel(project, { identity_id: agentName.slice(9) }) : agentName
  const z = wrapperZiel(eingabe, project)
  const pool = getPool()
  const { rows } = await pool.query(z.art === 'identity'
    ? `SELECT w.*, w.last_activity::text AS last_activity_exakt, i.startrezept->'abo_limit'->>'reset_ms' AS abo_limit_ms
         FROM agent_identitaet_wrapper_status w JOIN agent_identitaeten i ON i.id=w.identity_id WHERE w.identity_id=$1 AND w.project=$2`
    : 'SELECT *, last_activity::text AS last_activity_exakt FROM wrapper_status WHERE agent_name=$1 AND project=$2',
    [z.art === 'identity' ? z.identity_id : z.agent_id, project],
  )
  return rows.length > 0 && (alle || rows[0].status !== 'entfernt') ? mapRow(rows[0]) : null
}

/**
 * Alle Eintraege eines Spezialisten-Namens ueber alle Projekte (Selbstauskunft ohne project).
 * Sortiert nach last_activity DESC.
 */
export async function listWrapperStatusFuerAgent(agentName: string): Promise<WrapperStatusRow[]> {
  const k = aktuellerAgentAufruf()
  if (k?.bezug.modus !== 'alt' && k?.principal?.art === 'identity') {
    const zeile = await getWrapperStatus(k.principal, k.principal.project)
    return zeile ? [zeile] : []
  }
  const pool = getPool()
  const { rows } = await pool.query(
    `SELECT *, last_activity::text AS last_activity_exakt FROM wrapper_status WHERE agent_name = $1 ORDER BY last_activity DESC`,
    [agentName],
  )
  return rows.filter((row: Record<string, unknown>) => row.status !== 'entfernt').map(mapRow)
}

/**
 * Listet alle Spezialisten eines Projekts.
 * Sortiert nach last_activity DESC (aktive zuerst).
 */
export async function listWrapperStatus(project: string, mitEntfernten = false): Promise<WrapperStatusRow[]> {
  const pool = getPool()
  const { rows } = await pool.query(
    `SELECT *, last_activity::text AS last_activity_exakt FROM wrapper_status WHERE project = $1 ORDER BY last_activity DESC`,
    [project],
  )
  if ((aktuellerAgentAufruf()?.bezug ?? await leseAgentBezugModus()).modus !== 'alt') {
    const identities = await pool.query(`SELECT w.*, w.last_activity::text AS last_activity_exakt,
      i.startrezept->'abo_limit'->>'reset_ms' AS abo_limit_ms
      FROM agent_identitaet_wrapper_status w JOIN agent_identitaeten i ON i.id=w.identity_id
      WHERE w.project=$1 ORDER BY w.last_activity DESC`, [project])
    const alle = [...rows, ...identities.rows].map(mapRow).sort((a,b) => b.lastActivity.getTime() - a.lastActivity.getTime())
    return ohneEntfernte(project, alle.filter(z => mitEntfernten || z.status !== 'entfernt'), (z) => ({ agent: z.agentName, identity: z.identityId }))
  }
  const sichtbar = rows.filter((row: Record<string, unknown>) => mitEntfernten || row.status !== 'entfernt').map(mapRow)
  return ohneEntfernte(project, sichtbar, (z) => ({ agent: z.agentName }))
}

/** Was an der Heartbeat-Konfiguration geaendert werden soll. */
export interface HeartbeatKonfiguration {
  /** false = schlaegt nicht mehr von selbst. Weglassen = unveraendert. */
  enabled?: boolean
  /**
   * Fester Takt in Millisekunden, oder null fuer die adaptive Ladder.
   * WEGLASSEN und NULL sind hier NICHT dasselbe: weglassen heisst "nicht anfassen",
   * null heisst ausdruecklich "zurueck auf adaptiv".
   */
  intervalMs?: number | null
}

/**
 * Setzt die Heartbeat-Konfiguration fuer einen, mehrere oder alle Spezialisten
 * eines Projekts. Rueckgabe: die betroffenen Zeilen NACH der Aenderung.
 *
 * BEWUSST NICHT ueber upsertWrapperStatus: dessen Partial-Semantik arbeitet mit
 * COALESCE($n, alter_wert). Damit laesst sich ein Feld nie auf NULL zuruecksetzen —
 * ein uebergebenes null waere von "nicht uebergeben" nicht zu unterscheiden. Genau das
 * braucht heartbeat_interval_ms aber, denn NULL ist hier ein echter Wert (= adaptiv).
 * Deshalb wird das UPDATE aus den tatsaechlich uebergebenen Feldern gebaut.
 *
 * agentNames = null oder leer → alle Spezialisten des Projekts.
 *
 * Die Zustellung passiert von selbst: trg_notify_wrapper_status_change feuert bei
 * jedem UPDATE, der Wrapper hoert darauf und uebernimmt den neuen Takt sofort.
 */
export async function setzeHeartbeatKonfiguration(
  project: string,
  agentNames: Array<string | AgentZiel> | null,
  konfiguration: HeartbeatKonfiguration,
  dauerhaft = false,
): Promise<WrapperStatusRow[]> {
  const setzt: string[] = []
  const werte: unknown[] = [project]

  if (konfiguration.enabled !== undefined) {
    werte.push(konfiguration.enabled)
    setzt.push(`heartbeat_enabled = $${werte.length}::BOOLEAN`)
  }
  // 'in' statt !== undefined: ein ausdruecklich uebergebenes null muss durchkommen.
  if ('intervalMs' in konfiguration) {
    werte.push(konfiguration.intervalMs ?? null)
    setzt.push(`heartbeat_interval_ms = $${werte.length}::INTEGER`)
  }

  if (setzt.length === 0) {
    throw new Error('setzeHeartbeatKonfiguration: weder enabled noch intervalMs uebergeben — nichts zu tun')
  }

  const identitaeten = agentNames?.filter((a): a is Extract<AgentZiel, { art: 'identity' }> => typeof a !== 'string' && a.art === 'identity') ?? []
  const legacyNamen = agentNames?.flatMap(a => typeof a === 'string' ? [a] : a.art === 'legacy' ? [a.agent_id] : [])
  let namensFilter = ''
  if (agentNames && agentNames.length > 0) {
    werte.push(legacyNamen)
    namensFilter = ` AND agent_name = ANY($${werte.length}::TEXT[])`
  }

  const pool = getPool()
  const { rows } = await pool.query(
    `UPDATE wrapper_status SET ${setzt.join(', ')}
      WHERE project = $1${namensFilter}
      RETURNING *, last_activity::text AS last_activity_exakt`,
    werte,
  )
  if ((aktuellerAgentAufruf()?.bezug ?? await leseAgentBezugModus()).modus !== 'alt' && (identitaeten.length || !agentNames?.length)) {
    for (const ziel of identitaeten) wrapperZiel(ziel, project)
    const idWerte = agentNames?.length ? [...werte.slice(0, -1), identitaeten.map(z => z.identity_id)] : werte
    const idFilter = agentNames?.length ? ` AND identity_id = ANY($${idWerte.length}::TEXT[])` : ''
    const update = `UPDATE agent_identitaet_wrapper_status SET ${setzt.join(', ')} WHERE project=$1${idFilter}
      RETURNING *, last_activity::text AS last_activity_exakt`
    const ids = await pool.query(dauerhaft ? `WITH geaendert AS (${update}), gespeichert AS (
      UPDATE agent_identitaeten i SET startrezept = COALESCE(i.startrezept, '{}'::jsonb) ||
        jsonb_build_object('specialist_heartbeat', jsonb_build_object(
          'enabled', w.heartbeat_enabled, 'intervalMs', w.heartbeat_interval_ms))
      FROM geaendert w WHERE i.id = w.identity_id AND i.project = w.project
    ) SELECT * FROM geaendert` : update, idWerte)
    return [...rows, ...ids.rows].map(mapRow)
  }
  return rows.map(mapRow)
}

/**
 * Neu-Spawn: Heartbeat wieder auf Standard (an, adaptive Ladder) — P7-T25, 29.09.2026.
 * Die wrapper_status-Zeile ueberlebt einen Neustart, und upsertWrapperStatus fasst die
 * heartbeat_*-Spalten nicht an. Ein vorher abgeschalteter Heartbeat wurde so beim
 * Neu-Spawn geerbt. Wer den Heartbeat bewusst aus haben will, schaltet ihn nach dem
 * Spawn mit specialist(heartbeat) ab. Nur fuer EINEN Spezialisten dieses Projekts.
 */
export async function setzeHeartbeatBeimSpawn(project: string, agentName: string): Promise<void> {
  await setzeHeartbeatKonfiguration(project, [agentName], { enabled: true, intervalMs: null })
}

/** Ergebnis von steuereHeartbeat — fuer Anzeige wie fuer Aenderung dieselbe Form. */
export interface HeartbeatUebersicht {
  project: string
  geaendert: boolean
  agenten: Array<{
    name: string
    status: string
    heartbeat: 'an' | 'aus'
    takt: string
    taktMs: number | null
    letzteAktivitaet: Date
  }>
}

/** Millisekunden menschenlesbar. Gleiche Sprache wie describeInterval im Wrapper. */
function beschreibeTakt(ms: number | null): string {
  if (ms === null) return 'adaptiv (10s..60min)'
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`
  if (ms < 60 * 60_000) return `${Math.round(ms / 60_000)}min`
  return `${Math.round(ms / 3_600_000)}h`
}

/**
 * Heartbeat eines Projekts anzeigen oder umstellen — der EINE Weg fuer stdio und REST.
 *
 * Ohne konfiguration: reine Anzeige aller Spezialisten des Projekts.
 * Mit konfiguration: setzt und zeigt anschliessend den neuen Stand.
 * agentNames = null → alle Spezialisten des Projekts.
 *
 * Untergrenze 5000 ms: darunter weckt der Takt den Agenten schneller, als ein Turn
 * typischerweise dauert — das erzeugt Ueberlappung und kostet Tokens ohne Nutzen.
 */
export async function steuereHeartbeat(
  project: string,
  agentNames: Array<string | AgentZiel> | null,
  konfiguration?: HeartbeatKonfiguration,
): Promise<HeartbeatUebersicht> {
  const aendert = konfiguration !== undefined
    && (konfiguration.enabled !== undefined || 'intervalMs' in konfiguration)

  if (aendert && konfiguration) {
    const takt = konfiguration.intervalMs
    if (takt !== undefined && takt !== null) {
      if (!Number.isFinite(takt) || takt < 5_000) {
        throw new Error(`Heartbeat-Takt muss mindestens 5000 ms betragen (bekommen: ${takt}). Darunter ueberholt der Takt den Agenten.`)
      }
    }
  }

  const zeilen = aendert && konfiguration
    ? await setzeHeartbeatKonfiguration(project, agentNames, konfiguration, true)
    : (await listWrapperStatus(project)).filter(
        z => !agentNames || agentNames.length === 0 || agentNames.some(a => typeof a === 'string' ? !z.identityId && a === z.agentName : a.art === 'identity' ? a.identity_id === z.identityId : !z.identityId && a.agent_id === z.agentName),
      )

  return {
    project,
    geaendert: aendert && zeilen.length > 0,
    agenten: zeilen.map(z => ({
      ...(z.identityId ? { identityId: z.identityId } : {}),
      name: z.agentName,
      status: z.status,
      heartbeat: z.heartbeatEnabled ? 'an' : 'aus',
      takt: beschreibeTakt(z.heartbeatIntervalMs),
      taktMs: z.heartbeatIntervalMs,
      letzteAktivitaet: z.lastActivity,
    })),
  }
}

/** Markiert nur beendete Wrapper. Identität und Verlauf behalten ihre bisherigen Referenzen. */
export async function markiereWrapperPurge(agentName: string | AgentZiel, project: string,
  db: Pick<PoolClient, 'query'> = getPool()): Promise<'ok' | 'uebersprungen'> {
  const z = wrapperZiel(agentName, project)
  const zielId = z.art === 'identity' ? z.identity_id : null
  const markierung = `status='entfernt', busy=false, connected_mcp=false, current_task=NULL,
       wrapper_pid=NULL, inner_pid=NULL, socket_path=NULL, last_activity=NOW(),
       beendet_ursache='specialist_purge', beendet_erkannt_am=NOW(), beendet_details=NULL`
  const { rows } = await db.query<{ markiert: boolean; aktiv: boolean }>(
    `WITH aktive_wrapper AS (
         SELECT 1 FROM agent_identitaet_wrapper_status
         WHERE project=$1 AND (($3::text IS NULL AND agent_name=$2) OR identity_id=$3) AND status IN ('running','idle')
         UNION ALL SELECT 1 FROM wrapper_status
         WHERE project=$1 AND $3::text IS NULL AND agent_name=$2 AND status IN ('running','idle')
       ), identitaet AS (
         UPDATE agent_identitaet_wrapper_status SET ${markierung}
         WHERE project=$1 AND (($3::text IS NULL AND agent_name=$2) OR identity_id=$3)
           AND status IN ('stopped','crashed') AND NOT EXISTS (SELECT 1 FROM aktive_wrapper) RETURNING 1
       ), legacy AS (
         UPDATE wrapper_status SET ${markierung}
         WHERE project=$1 AND agent_name=$2 AND status IN ('stopped','crashed') AND NOT EXISTS (SELECT 1 FROM aktive_wrapper) RETURNING 1
       )
       SELECT EXISTS(SELECT 1 FROM identitaet UNION ALL SELECT 1 FROM legacy
         UNION ALL SELECT 1 FROM agent_identitaet_wrapper_status
           WHERE project=$1 AND (($3::text IS NULL AND agent_name=$2) OR identity_id=$3) AND status='entfernt'
         UNION ALL SELECT 1 FROM wrapper_status WHERE project=$1 AND agent_name=$2 AND status='entfernt'
       ) AS markiert,
       EXISTS(SELECT 1 FROM aktive_wrapper) AS aktiv`,
    [project, z.agent_id, zielId],
  )
  if (rows[0]?.aktiv) throw new Error('purge_wrapper_noch_aktiv')
  return rows[0]?.markiert ? 'ok' : 'uebersprungen'
}

/** Loescht einen Status-Eintrag für bestehende technische Aufräumaufrufe. */
export async function removeWrapperStatus(agentName: string | AgentZiel, project: string): Promise<void> {
  if (typeof agentName === 'string' && agentName.startsWith('identity:') && (aktuellerAgentAufruf()?.bezug ?? await leseAgentBezugModus()).modus === 'alt') throw new Error('wrapper_identity_im_altmodus')
  const eingabe = typeof agentName === 'string' && agentName.startsWith('identity:')
    ? await loeseAgentZiel(project, { identity_id: agentName.slice(9) }) : agentName
  const z = wrapperZiel(eingabe, project)
  const pool = getPool()
  await pool.query(
    `DELETE FROM ${z.art === 'identity' ? 'agent_identitaet_wrapper_status' : 'wrapper_status'} WHERE ${z.art === 'identity' ? 'identity_id' : 'agent_name'} = $1 AND project = $2`,
    [z.art === 'identity' ? z.identity_id : z.agent_id, project],
  )
}
