/** P35-T46: Übergabe-Reservierung derselben Identität, gebunden an Quelle/Ziel und Revision. */
import { getPool } from '../db/client.js';
import { aktiveApiLaeufe, mitApiWahlSperre } from './api-wahl-sperre.js';
import { pruefeRuntimeInstanz, RuntimeInstanzFehler } from './runtime-instanz.js';
import type { SpecialistZielRuntime } from './specialist-queue.js';

export interface RuntimeInstanzShareTransfer extends Record<string,unknown> {
  id:string; identity_id:string; konto_id:string; projekt:string; agent:string;
  quell_instanz_id:string; quell_generation:number; ziel_instanz_id:string; ziel_generation:number;
  runtime:SpecialistZielRuntime; cli:string; status:string;
}

const fehler = (code:string): never => { throw new RuntimeInstanzFehler(code); };

export async function reserviereRuntimeShare(e:{projekt:string; agent:string; konto:string; zielId:string; zielGeneration:number}): Promise<RuntimeInstanzShareTransfer> {
  const identity = (await getPool().query<{id:string}>(`SELECT id FROM agent_identitaeten
    WHERE project=$1 AND agent_id=$2 AND account_id=$3 AND status='aktiv'`,[e.projekt,e.agent,e.konto])).rows[0];
  if (!identity) return fehler('runtime_share_identitaet_unbekannt');
  return mitApiWahlSperre([identity.id],async db => {
    if ((await aktiveApiLaeufe(db,[identity.id])).length) fehler('api_lauf_aktiv');
    const ziel = await pruefeRuntimeInstanz(e.konto,'nutzen',{id:e.zielId,generation:e.zielGeneration},{db,sperren:true});
    if (ziel?.ort!=='knoten') return fehler('runtime_instanz_freigabe_fehlt');
    const quelle = (await db.query<{job_id:string;instanz_id:string|null;generation:number|null;runtime:SpecialistZielRuntime;cli:string}>(
      `SELECT j.id AS job_id,a.instanz_id,a.generation,j.args->>'target_runtime' AS runtime,a.cli
        FROM specialist_jobs j LEFT JOIN runtime_instanz_spezialistenjobs a ON a.job_id=j.id
        WHERE j.project=$1 AND j.target_identity_id=$2 AND j.action='spawn' AND j.status IN ('running','done')
        ORDER BY j.created_at DESC,j.id DESC LIMIT 1`,[e.projekt,identity.id])).rows[0];
    if (!quelle?.instanz_id || !quelle.generation) return fehler('runtime_share_quelle_nicht_gebunden');
    if (quelle.instanz_id===ziel.id && quelle.generation===ziel.generation) return fehler('runtime_share_ziel_ist_quelle');
    if (!await pruefeRuntimeInstanz(e.konto,'nutzen',{id:quelle.instanz_id,generation:quelle.generation},{db,sperren:true}))
      return fehler('runtime_share_quelle_verboten');
    await db.query(`UPDATE runtime_instanz_share_uebergaben SET status='fehlgeschlagen'
      WHERE identity_id=$1 AND gueltig_bis<=statement_timestamp() AND status IN ('vorbereitung','bereit','eingereiht')
        AND NOT EXISTS (SELECT 1 FROM specialist_jobs j WHERE j.id=start_job_id AND j.status='running')`,[identity.id]);
    const r = await db.query<RuntimeInstanzShareTransfer>(`INSERT INTO runtime_instanz_share_uebergaben
        (identity_id,konto_id,projekt,agent,quell_job_id,quell_instanz_id,quell_generation,ziel_instanz_id,ziel_generation)
      SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9
      WHERE NOT EXISTS (SELECT 1 FROM specialist_jobs j WHERE j.target_identity_id=$1 AND j.project=$3 AND j.action='spawn'
        AND j.status IN ('pending','running') AND j.created_at > statement_timestamp()-interval '2 minutes')
      ON CONFLICT (identity_id) WHERE status IN ('vorbereitung','bereit','eingereiht') DO NOTHING
      RETURNING *, $10::text AS runtime, $11::text AS cli`,
    [identity.id,e.konto,e.projekt,e.agent,quelle.job_id,quelle.instanz_id,quelle.generation,ziel.id,ziel.generation,quelle.runtime,quelle.cli]);
    return r.rows[0] ?? fehler('runtime_share_uebergabe_laeuft');
  });
}

export async function runtimeShareQuelleGestoppt(transfer:RuntimeInstanzShareTransfer): Promise<boolean> {
  const r = await getPool().query(`SELECT 1 FROM agent_identitaet_wrapper_status w
    WHERE w.identity_id=$1 AND w.project=$2 AND w.status IN ('stopped','crashed')`,[transfer.identity_id,transfer.projekt]);
  return r.rows.length===1;
}

export async function bestaetigeRuntimeShare(transfer:RuntimeInstanzShareTransfer, revision:string): Promise<void> {
  const r = await getPool().query(`UPDATE runtime_instanz_share_uebergaben SET status='bereit',revision=$2
    WHERE id=$1 AND status='vorbereitung' AND gueltig_bis>statement_timestamp()`,[transfer.id,revision]);
  if (r.rowCount!==1) fehler('runtime_share_uebergabe_verfallen');
}

export async function verwirfRuntimeShare(id:string): Promise<void> {
  await getPool().query(`UPDATE runtime_instanz_share_uebergaben SET status='fehlgeschlagen'
    WHERE id=$1 AND status='vorbereitung'`,[id]);
}
