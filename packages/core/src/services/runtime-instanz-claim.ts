/** P35-T46: Persistente Autorisierung für konkrete Tray-Instanzen. */
import { getPool } from '../db/client.js';
import { normalisiereInstanz } from './cli-katalog-dienst.js';
import {
  runtimeInstanzenAktiv, pruefeRuntimeInstanz, RUNTIME_KNOTEN_CAPABILITY, RUNTIME_KNOTEN_POLICY_SQL,
  RuntimeInstanzFehler, type RuntimeInstanz,
} from './runtime-instanz.js';
import type { WorkJobClient } from './work-jobs.js';

export const RUNTIME_INSTANZ_JOB_KIND = 'runtime_instanz_auftrag';
export type RuntimeInstanzWorkDb = Pick<WorkJobClient, 'query'>;
export interface RuntimeInstanzWorkZiel extends Record<string, unknown> {
  id: string;
  generation: number;
  konto: string;
  recht: 'nutzen' | 'steuern';
  cli?: string;
}
export interface RuntimeInstanzWorkBindung extends RuntimeInstanzWorkZiel {
  knoten_id: string;
  docker_id: string;
  container_name: string;
}

const DockerId = /^[a-f0-9]{64}$/;
export function runtimeInstanzWorkScope(b: Pick<RuntimeInstanzWorkBindung, 'knoten_id' | 'id' | 'generation'>): string {
  return `knoten:${b.knoten_id}:runtime-instanz:${b.id}:${b.generation}`;
}

export async function pruefeRuntimeInstanzWorkZiel(ziel: RuntimeInstanzWorkZiel, db: RuntimeInstanzWorkDb,
  sperren = false): Promise<RuntimeInstanzWorkBindung | null> {
  const instanz = await pruefeRuntimeInstanz(ziel.konto, ziel.recht, ziel, { db, sperren });
  if (instanz?.ort !== 'knoten') return null;
  const r = await db.query<{ docker_id: string | null }>(`SELECT docker_id
    FROM runtime_container_instanzen WHERE id=$1 AND generation=$2${sperren ? ' FOR SHARE' : ''}`, [instanz.id, instanz.generation]);
  const docker_id = r.rows[0]?.docker_id;
  if (!docker_id || !DockerId.test(docker_id)) return null;
  return { ...ziel, id: instanz.id, knoten_id: instanz.knoten_id, container_name: instanz.container_name, docker_id };
}

/** Nur der Server kann diese Bindung beim Enqueue in derselben Transaktion hinterlegen. */
export async function bindeRuntimeInstanzWorkJob(jobId: string, b: RuntimeInstanzWorkBindung, db: RuntimeInstanzWorkDb): Promise<void> {
  await db.query(`INSERT INTO runtime_instanz_work_auftraege
    (job_id,instanz_id,generation,konto_id,knoten_id,docker_id,recht,cli) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
  [jobId,b.id,b.generation,b.konto,b.knoten_id,b.docker_id,b.recht,b.cli ?? null]);
}

export async function runtimeInstanzWorkJobErlaubt(jobId: string, nodeId: string, scope: string,
  db: RuntimeInstanzWorkDb = getPool(), sperren = false): Promise<boolean> {
  if (!await runtimeInstanzenAktiv()) return false;
  const r = await db.query<RuntimeInstanzWorkZiel & { knoten_id: string; docker_id: string }>(
    `SELECT instanz_id AS id,generation,konto_id AS konto,recht,cli,knoten_id,docker_id
      FROM runtime_instanz_work_auftraege WHERE job_id=$1 AND knoten_id=$2`, [jobId,nodeId]);
  const b = r.rows[0];
  if (!b || scope !== runtimeInstanzWorkScope(b)) return false;
  try {
    const aktuell = await pruefeRuntimeInstanzWorkZiel({ ...b, cli: b.cli ?? undefined }, db, sperren);
    return aktuell?.knoten_id === nodeId && aktuell.docker_id === b.docker_id;
  } catch (e) {
    if (e instanceof RuntimeInstanzFehler && e.code === 'funktion_aus') return false;
    throw e;
  }
}

/** Übernahme eines nachgewiesenen Tray-Containers durch sein eigenes Konto.
 * Vorhandene Installationsprofile sind kein Nachweis. Das hier verwendete
 * Docker-Objekt stammt aus dem authentifizierten Heartbeat des Knotens.
 */
export async function uebernehmeTrayRuntimeInstanz(konto: string, nodeId: string, name: string,
  db: RuntimeInstanzWorkDb = getPool()): Promise<RuntimeInstanz> {
  if (!await runtimeInstanzenAktiv('runtime_knoten') || !await runtimeInstanzenAktiv()) throw new RuntimeInstanzFehler('funktion_aus');
  const i = normalisiereInstanz({ ort:'knoten', knoten_id:nodeId, container:name });
  const r = await db.query<RuntimeInstanz>(`WITH beobachtung AS (
      SELECT n.node_id, c->'parameters'->'container' AS container FROM embedding_knoten n
      JOIN auth_tokens t ON t.token_hash=n.service_token_hash
      JOIN auth_accounts a ON a.id=t.account_id AND NOT a.gesperrt
      JOIN compute_node_policy p ON p.node_id=n.node_id
      CROSS JOIN LATERAL jsonb_array_elements(n.capabilities::jsonb) c
      WHERE n.node_id=$2 AND a.id=$1 AND t.kind='service' AND t.scope='compute-node:'||n.node_id
        AND (t.expires_at IS NULL OR t.expires_at > statement_timestamp())
        AND NOT n.gesperrt_vom_user AND n.status IN ('ready','busy')
        AND n.letzter_kontakt > statement_timestamp()-interval '120 seconds'
        AND c->>'id'='${RUNTIME_KNOTEN_CAPABILITY}' AND (${RUNTIME_KNOTEN_POLICY_SQL})
    )
    INSERT INTO runtime_container_instanzen AS i (ort,knoten_id,container_name,besitzer,zustand,clis,docker_id)
    SELECT 'knoten', node_id, $3, $1,
      CASE WHEN container->'running'='true'::jsonb THEN 'bereit' ELSE 'angehalten' END,
      '{}'::jsonb, container->>'id' FROM beobachtung
    WHERE container->>'name'=$3 AND container->'vorhanden'='true'::jsonb
      AND container->>'id' ~ '^[0-9a-f]{64}$' AND container->>'runtime' IN ('claude','codex','cli')
    ON CONFLICT (ort,knoten_id,container_name) DO UPDATE SET
      docker_id=EXCLUDED.docker_id,
      generation=CASE WHEN i.docker_id IS NOT NULL AND i.docker_id<>EXCLUDED.docker_id THEN i.generation+1 ELSE i.generation END,
      zustand=EXCLUDED.zustand,
      clis=CASE WHEN i.docker_id=EXCLUDED.docker_id THEN i.clis ELSE '{}'::jsonb END,
      geaendert_am=clock_timestamp()
    WHERE i.besitzer=EXCLUDED.besitzer
    RETURNING id,ort,knoten_id,container_name,besitzer,generation,zustand,clis`, [konto,i.knoten_id,i.container]);
  if (!r.rows[0]) throw new RuntimeInstanzFehler('registrierung_abgelehnt');
  return r.rows[0];
}

export const RUNTIME_INSTANZ_PROVISION_KIND = 'runtime_instanz_provision';
export function runtimeInstanzProvisionScope(knotenId:string): string {
  return `knoten:${knotenId}:runtime-provision`;
}

export async function pruefeRuntimeInstanzProvision(konto:string,nodeId:string,db:RuntimeInstanzWorkDb,
  sperren=false): Promise<boolean> {
  if (!await runtimeInstanzenAktiv() || !await runtimeInstanzenAktiv('runtime_knoten')) return false;
  const r = await db.query(`SELECT 1 FROM embedding_knoten n
    JOIN auth_tokens t ON t.token_hash=n.service_token_hash
    JOIN auth_accounts a ON a.id=t.account_id AND NOT a.gesperrt
    JOIN compute_node_policy p ON p.node_id=n.node_id
    WHERE n.node_id=$2 AND a.id=$1 AND t.kind='service' AND t.scope='compute-node:'||n.node_id
      AND (t.expires_at IS NULL OR t.expires_at>statement_timestamp())
      AND NOT n.gesperrt_vom_user AND n.status IN ('ready','busy')
      AND n.letzter_kontakt>statement_timestamp()-interval '120 seconds'
      AND n.capabilities::jsonb @> '[{"id":"${RUNTIME_KNOTEN_CAPABILITY}"}]'::jsonb
      AND (${RUNTIME_KNOTEN_POLICY_SQL})
      AND NOT EXISTS (SELECT 1 FROM agent_runtime_instances r WHERE r.ort='knoten' AND r.knoten_id=n.node_id)
      ${sperren ? 'FOR SHARE OF n,t,a,p' : ''}`,[konto,nodeId]);
  return r.rows.length===1;
}

export async function runtimeInstanzProvisionJobErlaubt(jobId:string,nodeId:string,scope:string,
  db:RuntimeInstanzWorkDb=getPool(),sperren=false): Promise<boolean> {
  if (scope!==runtimeInstanzProvisionScope(nodeId) || !await runtimeInstanzenAktiv()) return false;
  const r = await db.query<{konto_id:string}>(`SELECT konto_id FROM runtime_instanz_provision_auftraege
    WHERE job_id=$1 AND knoten_id=$2`,[jobId,nodeId]);
  return !!r.rows[0] && await pruefeRuntimeInstanzProvision(r.rows[0].konto_id,nodeId,db,sperren);
}

export async function registriereProvisionierteRuntimeInstanz(konto:string,nodeId:string,dockerId:string): Promise<RuntimeInstanz> {
  const i=normalisiereInstanz({ort:'knoten',knoten_id:nodeId,container:'synapse-runtime-cli'});
  if (!DockerId.test(dockerId)) throw new RuntimeInstanzFehler('runtime_instanz_docker_id_ungueltig');
  const db=await getPool().connect();
  try {
    await db.query('BEGIN');
    if (!await pruefeRuntimeInstanzProvision(konto,nodeId,db,true)) throw new RuntimeInstanzFehler('registrierung_abgelehnt');
    const r=await db.query<RuntimeInstanz>(`INSERT INTO runtime_container_instanzen AS i
      (ort,knoten_id,container_name,besitzer,generation,zustand,clis,docker_id)
      VALUES ('knoten',$1,$2,$3,1,'bereit','{}'::jsonb,$4)
      ON CONFLICT (ort,knoten_id,container_name) DO UPDATE SET
        generation=CASE WHEN i.docker_id IS NOT NULL AND i.docker_id<>EXCLUDED.docker_id THEN i.generation+1 ELSE i.generation END,
        zustand='bereit',clis=CASE WHEN i.docker_id=EXCLUDED.docker_id THEN i.clis ELSE '{}'::jsonb END,
        docker_id=EXCLUDED.docker_id, geaendert_am=clock_timestamp()
      WHERE i.besitzer=EXCLUDED.besitzer
      RETURNING id,ort,knoten_id,container_name,besitzer,generation,zustand,clis`,[i.knoten_id,i.container,konto,dockerId]);
    if (!r.rows[0]) throw new RuntimeInstanzFehler('registrierung_abgelehnt');
    await db.query('COMMIT');
    return r.rows[0];
  } catch(e) {
    await db.query('ROLLBACK').catch(()=>undefined);
    throw e;
  } finally { db.release(); }
}
