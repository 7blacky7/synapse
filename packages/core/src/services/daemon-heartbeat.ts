/**
 * MODUL: daemon-heartbeat
 * ZWECK: Track ob fuer ein Projekt aktuell ein lokaler FileWatcher-Daemon laeuft.
 *        Genutzt vom shell-Tool fuer Auto-Routing zwischen lokaler Queue
 *        (Daemon-FS) und Workspace-Container (synapse-api Docker).
 */

import { getPool } from '../db/client.js';

/** P22-T237: dasselbe Fenster nutzt die Asset-Zustellung (asset-pc-zustellung.ts) - eine Lesestelle. */
export const DAEMON_HEARTBEAT_ALIVE_SEC = 30;
const ALIVE_WINDOW_SEC = DAEMON_HEARTBEAT_ALIVE_SEC;

export interface DaemonHeartbeatRow {
  project: string;
  hostname: string;
  daemon_pid: number | null;
  last_seen: Date;
}

/** Daemon UPSERTed pro aktivem Projekt — last_seen=NOW(). */
export async function upsertDaemonHeartbeat(
  project: string,
  hostname: string,
  daemonPid: number | null,
): Promise<void> {
  const pool = getPool();
  await pool.query(
    `WITH host_signal AS (
       INSERT INTO daemon_host_heartbeats (project, hostname, daemon_pid, last_seen)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (project, hostname) DO UPDATE
         SET daemon_pid=EXCLUDED.daemon_pid, last_seen=EXCLUDED.last_seen
     )
     INSERT INTO daemon_heartbeats (project, hostname, daemon_pid, last_seen)
       VALUES ($1, $2, $3, NOW())
     ON CONFLICT (project) DO UPDATE
       SET hostname=EXCLUDED.hostname, daemon_pid=EXCLUDED.daemon_pid, last_seen=EXCLUDED.last_seen`,
    [project, hostname, daemonPid],
  );
}

/** Prueft: ist Heartbeat fuer Projekt frischer als ALIVE_WINDOW_SEC? */
export async function isDaemonAliveForProject(project: string, hostname?: string): Promise<boolean> {
  const pool = getPool();
  const r = await pool.query<{ alive: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM daemon_host_heartbeats WHERE project=$1 AND ($3::text IS NULL OR hostname=$3)
         AND last_seen > NOW() - ($2 || ' seconds')::interval
       UNION ALL
       SELECT 1 FROM daemon_heartbeats WHERE project=$1 AND ($3::text IS NULL OR hostname=$3)
         AND last_seen > NOW() - ($2 || ' seconds')::interval
     ) AS alive`,
    [project, ALIVE_WINDOW_SEC, hostname ?? null],
  );
  return r.rows[0]?.alive ?? false;
}

/** Liefert Heartbeat-Row (oder null) — fuer Debug/Status. */
export async function getDaemonHeartbeat(project: string): Promise<DaemonHeartbeatRow | null> {
  const pool = getPool();
  const r = await pool.query<DaemonHeartbeatRow>(
    `SELECT project, hostname, daemon_pid, last_seen
       FROM daemon_heartbeats WHERE project = $1`,
    [project],
  );
  return r.rows[0] ?? null;
}

/** Heartbeat-Eintrag entfernen — bei graceful shutdown des Daemons. */
export async function clearDaemonHeartbeat(project: string, hostname?: string, daemonPid?: number): Promise<void> {
  const pool = getPool();
  await pool.query(
    `WITH host_signal AS (
       DELETE FROM daemon_host_heartbeats WHERE project=$1 AND ($2::text IS NULL OR hostname=$2)
         AND ($3::integer IS NULL OR daemon_pid=$3)
     )
     DELETE FROM daemon_heartbeats WHERE project=$1 AND ($2::text IS NULL OR hostname=$2)
       AND ($3::integer IS NULL OR daemon_pid=$3)`,
    [project, hostname ?? null, daemonPid ?? null],
  );
}
