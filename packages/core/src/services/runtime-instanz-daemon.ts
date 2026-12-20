/** P35-T46: zusätzliche Container verwenden dieselbe Queue mit nachgewiesener Instanz. */
import { getPool } from '../db/client.js';
import { pruefeRuntimeInstanz, runtimeInstanzenAktiv, RuntimeInstanzFehler, widerrufeRuntimeInstanzFreigabe } from './runtime-instanz.js';
import type { RuntimeDaemonBindung } from './runtime-daemon-zugang.js';
import type { SpecialistJobRow, SpecialistZielRuntime } from './specialist-queue.js';

export const RUNTIME_INSTANZ_KONTROLLSTOPP_SEKUNDEN = 600;
export const RUNTIME_INSTANZ_DAEMON_FRISCHE_SEKUNDEN = 120;

export interface RuntimeInstanzDaemonBeleg {
  id: string;
  generation: number;
  knotenId: string;
  tokenHash: string;
}
export interface RuntimeInstanzSpezialistZiel {
  id: string;
  generation: number;
  konto: string;
  cli: string;
  shareId?: string;
}

export async function findeRuntimeInstanzDaemon(tokenHash: string, scope: string): Promise<RuntimeDaemonBindung | null> {
  const r = await getPool().query<{id:string; generation:number; knoten_id:string; container_name:string; runtime:string}>(
    `SELECT i.id, i.generation, i.knoten_id, i.container_name, z.runtime
      FROM runtime_instanz_daemon_zugaenge z
      JOIN runtime_container_instanzen i ON i.id=z.instanz_id AND i.generation=z.generation
      JOIN auth_accounts a ON a.id=i.besitzer AND NOT a.gesperrt
      JOIN auth_tokens t ON t.token_hash=z.token_hash AND t.account_id=a.id
      JOIN embedding_knoten n ON n.node_id=i.knoten_id AND NOT n.gesperrt_vom_user
      JOIN auth_tokens nt ON nt.token_hash=n.service_token_hash AND nt.account_id=a.id
      WHERE z.token_hash=$1 AND t.kind='service' AND t.scope=$2
        AND $2='runtime-daemon:'||z.runtime||':instanz:'||z.instanz_id||':'||z.generation||':'||i.knoten_id
        AND (t.expires_at IS NULL OR t.expires_at>statement_timestamp())
        AND nt.kind='service' AND nt.scope='compute-node:'||i.knoten_id
        AND (nt.expires_at IS NULL OR nt.expires_at>statement_timestamp())`,[tokenHash,scope]);
  const z = r.rows[0];
  return z ? { runtime:z.runtime, host:z.container_name, container_name:z.container_name, assigned_to_main:false,
    instanz:{ id:z.id, generation:z.generation, knotenId:z.knoten_id, tokenHash } } : null;
}

export async function meldeRuntimeInstanzDaemon(b: RuntimeInstanzDaemonBeleg, daemonId: string): Promise<void> {
  await getPool().query(`UPDATE runtime_instanz_daemon_zugaenge SET zuletzt_gesehen=clock_timestamp(), daemon_id=$4
    WHERE instanz_id=$1 AND generation=$2 AND token_hash=$3`,[b.id,b.generation,b.tokenHash,daemonId]);
}

export async function runtimeInstanzDaemonErreichbar(id: string, generation: number, runtime: SpecialistZielRuntime): Promise<boolean> {
  const r = await getPool().query(`SELECT 1 FROM runtime_instanz_daemon_zugaenge z
    JOIN auth_tokens t ON t.token_hash=z.token_hash
    WHERE z.instanz_id=$1 AND z.generation=$2 AND z.runtime=$3
      AND z.zuletzt_gesehen>statement_timestamp()-make_interval(secs=>$4)
      AND (t.expires_at IS NULL OR t.expires_at>statement_timestamp())`,[id,generation,runtime,RUNTIME_INSTANZ_DAEMON_FRISCHE_SEKUNDEN]);
  return r.rows.length === 1;
}

export async function runtimeInstanzDaemonProjekte(b: RuntimeInstanzDaemonBeleg): Promise<string[]> {
  const r = await getPool().query<{project:string}>(`SELECT DISTINCT j.project
    FROM runtime_instanz_spezialistenjobs a JOIN specialist_jobs j ON j.id=a.job_id
    JOIN projects p ON p.name=j.project AND p.enabled
    WHERE a.instanz_id=$1 AND a.generation=$2
      AND (j.status IN ('pending','running') OR (j.action='spawn' AND j.status='done'))`,[b.id,b.generation]);
  return r.rows.map(row => row.project);
}

export async function reiheInstanzSpezialistenjobEin(e: {
  project:string; action:string; args:Record<string, unknown>; actor:string|null; identityId:string; ziel:RuntimeInstanzSpezialistZiel;
}): Promise<{id:string}> {
  const db = await getPool().connect();
  try {
    await db.query('BEGIN');
    const instanz = await pruefeRuntimeInstanz(e.ziel.konto,'nutzen',e.ziel,{db,sperren:true});
    if (instanz?.ort !== 'knoten') throw new RuntimeInstanzFehler('runtime_instanz_freigabe_fehlt');
    let jobArgs=e.args;
    if (e.action === 'spawn') {
      const transfer = (await db.query<{id:string;status:string;revision:string|null}>(`SELECT id,status,revision FROM runtime_instanz_share_uebergaben
        WHERE identity_id=$1 AND status IN ('vorbereitung','bereit','eingereiht')
          AND (gueltig_bis>statement_timestamp() OR status='eingereiht') FOR UPDATE`,[e.identityId])).rows[0];
      if (transfer || e.ziel.shareId) {
        const nachweis = (await db.query<{revision:string}>(`SELECT revision FROM runtime_instanz_share_uebergaben t
          WHERE t.id=$1 AND t.identity_id=$2 AND t.konto_id=$3 AND t.projekt=$4
            AND t.ziel_instanz_id=$5 AND t.ziel_generation=$6 AND t.status='bereit' AND t.gueltig_bis>statement_timestamp()
            AND t.revision IS NOT NULL AND EXISTS (SELECT 1 FROM agent_identitaet_wrapper_status w
              WHERE w.identity_id=t.identity_id AND w.project=t.projekt AND w.status IN ('stopped','crashed'))
          FOR UPDATE OF t`,[e.ziel.shareId ?? null,e.identityId,e.ziel.konto,e.project,instanz.id,instanz.generation])).rows[0];
        if (!nachweis) throw new RuntimeInstanzFehler('runtime_share_uebergabe_erforderlich');
        jobArgs={...jobArgs,runtime_share_uebergabe_id:e.ziel.shareId,runtime_share_revision:nachweis.revision};
      }
    }
    const j = await db.query<{id:string}>(`INSERT INTO specialist_jobs(project,action,args,actor_identity_id,target_identity_id)
      SELECT $1,$2,$3::jsonb,$4,i.id FROM agent_identitaeten i
      WHERE i.id=$5 AND i.project=$1 AND i.account_id=$6 AND i.status='aktiv'
      RETURNING id`,[e.project,e.action,JSON.stringify(jobArgs),e.actor,e.identityId,e.ziel.konto]);
    const id = j.rows[0]?.id;
    if (!id) throw new RuntimeInstanzFehler('runtime_instanz_startidentitaet_falsch');
    await db.query(`INSERT INTO runtime_instanz_spezialistenjobs (job_id,instanz_id,generation,konto_id,cli)
      VALUES ($1,$2,$3,$4,$5)`,[id,instanz.id,instanz.generation,e.ziel.konto,e.ziel.cli]);
    if (e.action==='spawn' && e.ziel.shareId) await db.query(`UPDATE runtime_instanz_share_uebergaben
      SET status='eingereiht',start_job_id=$2 WHERE id=$1 AND status='bereit'`,[e.ziel.shareId,id]);
    await db.query('COMMIT');
    return {id};
  } catch (e) {
    await db.query('ROLLBACK').catch(()=>undefined);
    throw e;
  } finally { db.release(); }
}

/** Die bestehende Stop-Aktion wird beim Widerruf in derselben Transaktion eingereiht. */
export async function widerrufeRuntimeInstanzMitStopp(id:string,besitzer:string,empfaenger:string): Promise<{widerrufen:boolean;stop_auftraege:number}> {
  const db=await getPool().connect();
  try {
    await db.query('BEGIN');
    // Dieselbe Freigabe serialisiert Erstwiderruf, Wiederholung und erneute Freigabe.
    const freigabe = await db.query(`SELECT 1 FROM konto_ressource_freigaben f
      JOIN auth_accounts a ON a.id=f.besitzer AND NOT a.gesperrt
      WHERE f.ressource_art='container' AND f.ressource_id=$1 AND f.besitzer=$2 AND f.freigegeben_an=$3
      FOR UPDATE OF f`,[id,besitzer,empfaenger]);
    const widerrufen=await widerrufeRuntimeInstanzFreigabe(id,besitzer,empfaenger,{db});
    const result=freigabe.rows.length ? await db.query(`WITH ziel AS (
      SELECT i.generation FROM runtime_container_instanzen i WHERE i.id=$1 AND i.besitzer=$2 FOR SHARE
    ), laeufe AS (
      SELECT a.project,a.id AS identity_id,a.agent_id, z.generation,j.id AS spawn_id,j.args->>'target_runtime' AS runtime,b.cli
      FROM agent_identitaeten a LEFT JOIN agent_identitaet_wrapper_status w ON w.identity_id=a.id AND w.project=a.project
      CROSS JOIN ziel z
      JOIN LATERAL (
        SELECT id,args,status FROM specialist_jobs
        WHERE target_identity_id=a.id AND project=a.project AND action='spawn' AND status IN ('running','done')
        ORDER BY created_at DESC,id DESC LIMIT 1
      ) j ON true
      JOIN runtime_instanz_spezialistenjobs b ON b.job_id=j.id AND b.instanz_id=$1 AND b.generation=z.generation
      WHERE a.account_id=$3 AND (w.status IN ('running','idle') OR j.status='running')
        AND NOT EXISTS (SELECT 1 FROM specialist_jobs stop JOIN runtime_instanz_spezialistenjobs sb ON sb.job_id=stop.id
          WHERE stop.target_identity_id=a.id AND stop.project=a.project AND stop.action='stop'
            AND stop.args @> '{"runtime_instanz_widerruf":true}'
            AND (stop.status='running' OR (stop.status='pending'
              AND stop.created_at>statement_timestamp()-make_interval(secs=>$4)))
            AND sb.instanz_id=$1 AND sb.generation=z.generation)
    ), stopp AS (
      INSERT INTO specialist_jobs(project,action,args,target_identity_id)
      SELECT project,'stop',jsonb_build_object('name',agent_id,'identity_id',identity_id,
        'target_runtime',runtime,'runtime_instanz_id',$1::uuid,'runtime_instanz_generation',generation,
        'runtime_instanz_widerruf',true,'runtime_instanz_spawn_id',spawn_id),
        identity_id FROM laeufe RETURNING id,target_identity_id
    ) INSERT INTO runtime_instanz_spezialistenjobs (job_id,instanz_id,generation,konto_id,cli)
      SELECT s.id,$1,l.generation,$3,l.cli FROM stopp s JOIN laeufe l ON l.identity_id=s.target_identity_id`,
    [id,besitzer,empfaenger,RUNTIME_INSTANZ_KONTROLLSTOPP_SEKUNDEN]) : null;
    await db.query('COMMIT');
    return {widerrufen,stop_auftraege:result?.rowCount ?? 0};
  } catch(e) { await db.query('ROLLBACK').catch(()=>undefined); throw e; }
  finally { db.release(); }
}

/** Die Standardqueue übersieht diese Aufträge auch bei ausgeschaltetem Register. */
export async function claimeRuntimeInstanzSpecialistJob(
  project:string, daemonId:string, runtime:SpecialistZielRuntime, b:RuntimeInstanzDaemonBeleg,
): Promise<SpecialistJobRow|null> {
  if (!await runtimeInstanzenAktiv()) return null;
  const db = await getPool().connect();
  try {
    await db.query('BEGIN');
    const jobs = await db.query<SpecialistJobRow & Record<string,unknown> & { konto_id:string; cli:string; instanz_besitzer:string }>(
      `SELECT j.*, a.konto_id, a.cli, r.besitzer AS instanz_besitzer
      FROM specialist_jobs j JOIN runtime_instanz_spezialistenjobs a ON a.job_id=j.id
      JOIN runtime_container_instanzen r ON r.id=a.instanz_id AND r.generation=a.generation
      JOIN runtime_instanz_daemon_zugaenge d ON d.instanz_id=a.instanz_id AND d.generation=a.generation
      JOIN auth_tokens t ON t.token_hash=d.token_hash AND t.kind='service' AND t.scope='runtime-daemon:'||d.runtime||':instanz:'||d.instanz_id||':'||d.generation||':'||r.knoten_id
      JOIN agent_identitaeten i ON i.id=j.target_identity_id AND i.project=j.project AND i.account_id=a.konto_id AND i.status='aktiv'
      WHERE j.project=$1 AND j.args->>'target_runtime'=$2 AND j.status='pending'
        AND a.instanz_id=$3 AND a.generation=$4 AND d.runtime=$2 AND d.token_hash=$5
        AND (t.expires_at IS NULL OR t.expires_at>statement_timestamp())
        AND j.created_at > statement_timestamp()-CASE
          WHEN j.action='stop' AND j.args @> '{"runtime_instanz_widerruf":true}'
            THEN make_interval(secs=>$6) ELSE interval '30 seconds' END
        AND NOT EXISTS (SELECT 1 FROM specialist_jobs start
          WHERE j.action='stop' AND j.args @> '{"runtime_instanz_widerruf":true}'
            AND start.id::text=j.args->>'runtime_instanz_spawn_id' AND start.status='running')
      ORDER BY (j.action='stop' AND j.args @> '{"runtime_instanz_widerruf":true}') DESC,j.created_at,j.id
      LIMIT 16 FOR UPDATE OF j SKIP LOCKED FOR SHARE OF d,t`,
    [project,runtime,b.id,b.generation,b.tokenHash,RUNTIME_INSTANZ_KONTROLLSTOPP_SEKUNDEN]);
    for (const j of jobs.rows) {
      const widerrufStop = j.action === 'stop' && j.args.runtime_instanz_widerruf === true;
      const i = await pruefeRuntimeInstanz(widerrufStop ? j.instanz_besitzer : j.konto_id,
        widerrufStop ? 'steuern' : 'nutzen',{...b,cli:j.cli},{db,sperren:true});
      if (i?.knoten_id !== b.knotenId) continue;
      if (j.args.runtime_share_uebergabe_id) {
        const proof = await db.query(`SELECT 1 FROM runtime_instanz_share_uebergaben WHERE id=$1 AND start_job_id=$2
          AND revision=$3 AND status='eingereiht' AND gueltig_bis>statement_timestamp() FOR SHARE`,
        [j.args.runtime_share_uebergabe_id,j.id,j.args.runtime_share_revision]);
        if (!proof.rows.length) continue;
      }
      await db.query(`UPDATE runtime_instanz_spezialistenjobs SET claim_token_hash=$2 WHERE job_id=$1`,[j.id,b.tokenHash]);
      const r = await db.query<SpecialistJobRow & Record<string,unknown>>(`UPDATE specialist_jobs SET status='running',claimed_by=$2,
        claimed_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=$1 RETURNING *`,[j.id,daemonId]);
      await db.query('COMMIT');
      return r.rows[0] ?? null;
    }
    await db.query('ROLLBACK');
    return null;
  } catch (e) {
    await db.query('ROLLBACK').catch(()=>undefined);
    if (e instanceof RuntimeInstanzFehler && e.code === 'funktion_aus') return null;
    throw e;
  } finally { db.release(); }
}

export async function runtimeInstanzJobGehoertZuDaemon(jobId:string, daemonId:string, b?:RuntimeInstanzDaemonBeleg,
  erfordereFreigabe=false, nurSpawn=false, datenAktion?:string): Promise<boolean> {
  const r = await getPool().query<{id:string;generation:number;konto_id:string;cli:string;claim_token_hash:string;aktion:string;widerruf:boolean;besitzer:string}>(
    `SELECT a.instanz_id AS id,a.generation,a.konto_id,a.cli,a.claim_token_hash,j.action AS aktion,
        j.args->'runtime_instanz_widerruf'='true'::jsonb AS widerruf,i.besitzer
      FROM runtime_instanz_spezialistenjobs a JOIN specialist_jobs j ON j.id=a.job_id
      JOIN runtime_container_instanzen i ON i.id=a.instanz_id AND i.generation=a.generation
      WHERE j.id=$1 AND j.claimed_by=$2 AND j.status='running'`,[jobId,daemonId]);
  const a = r.rows[0];
  if (!a || !b) return !a && !b;
  if (a.id!==b.id || a.generation!==b.generation || a.claim_token_hash!==b.tokenHash || (nurSpawn && a.aktion!=='spawn')) return false;
  if (!erfordereFreigabe) return true;
  const widerrufStop=a.aktion==='stop' && a.widerruf;
  if (widerrufStop && datenAktion && datenAktion!=='wrapper_pid' && datenAktion!=='wrapper_gestoppt') return false;
  if (!await pruefeRuntimeInstanz(widerrufStop ? a.besitzer : a.konto_id,widerrufStop ? 'steuern' : 'nutzen',a)) {
    // Ein bereits gestarteter Prozess muss seine PID auch nach Widerruf für den Kontrollstopp hinterlegen können.
    if (datenAktion!=='wrapper_status' || a.aktion!=='spawn' || !await pruefeRuntimeInstanz(a.besitzer,'steuern',a)) return false;
    const stopp = await getPool().query(`SELECT 1 FROM specialist_jobs j JOIN runtime_instanz_spezialistenjobs s ON s.job_id=j.id
      WHERE s.instanz_id=$2 AND s.generation=$3 AND j.action='stop'
        AND j.args @> '{"runtime_instanz_widerruf":true}' AND j.args->>'runtime_instanz_spawn_id'=$1`,
    [jobId,a.id,a.generation]);
    if (!stopp.rows.length) return false;
  }
  const r2 = await getPool().query(`SELECT 1 FROM specialist_jobs j
    WHERE j.id=$1 AND (NOT (j.args ? 'runtime_share_uebergabe_id') OR EXISTS (
      SELECT 1 FROM runtime_instanz_share_uebergaben t WHERE t.start_job_id=j.id AND t.status='eingereiht'
        AND t.id::text=j.args->>'runtime_share_uebergabe_id' AND t.revision=j.args->>'runtime_share_revision'
        AND t.gueltig_bis>statement_timestamp()
    ))`,[jobId]);
  return r2.rows.length===1;
}
