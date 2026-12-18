import { getPool } from '../db/client.js';
import { desktopKontoAusAufruf } from './desktop-konto.js';
import { aktuellerW1bAkteur, pruefeProfilVerwalter } from './agent-profil-verwalter.js';
import type { CliSitzung } from './cli-sitzungsregister.js';
import { parseNamen } from './spezialisten-status-filter.js';
import { waitForSpecialistJob } from './specialist-queue.js';

type Eingabe = Record<string, unknown>;
type DesktopStart = {
  identity_id: string; name: string; account_id: string | null;
  start_id: string; hostname: string; status: string; model: string | null; sitzung: CliSitzung | null;
};

async function desktopStartZuName(project: string, name: string): Promise<DesktopStart | null> {
  const identityId = name.startsWith('identity:') ? name.slice(9) : null;
  const r = await getPool().query<DesktopStart>(
    `WITH letzter AS (
       SELECT j.*, i.id AS identity_id, i.agent_id AS name, i.account_id
       FROM agent_identitaeten i JOIN specialist_jobs j ON j.project=i.project AND j.target_identity_id=i.id
       WHERE i.project=$1 AND i.status='aktiv' AND i.agent_id=COALESCE($2,i.agent_id) AND i.id=COALESCE($3,i.id)
         AND j.action IN ('spawn','spawn_batch')
         AND (j.status='running' OR (j.status='done' AND j.result->>'success' IS DISTINCT FROM 'false'))
       ORDER BY j.created_at DESC,j.id DESC LIMIT 1
     )
     SELECT j.identity_id,j.name,j.account_id,j.id AS start_id,j.args->>'target_hostname' AS hostname,
       j.status,j.args->>'model' AS model,COALESCE(j.result->'desktop_sitzung', (
         SELECT jsonb_build_object('sitzungs_id',s.sitzungs_id,'pid',s.pid,'boot',s.boot,'prozess_start',s.prozess_start)
         FROM cli_sitzungen s JOIN agent_identitaet_laeufe l ON l.id=s.lauf_id AND l.identity_id=j.identity_id
         WHERE s.account_id=j.account_id AND s.host=j.args->>'target_hostname'
           AND s.pid::text=j.result->>'pid' AND s.gueltig_bis>NOW() AND l.status='aktiv'
         ORDER BY s.gueltig_bis DESC LIMIT 1
       )) AS sitzung
     FROM letzter j WHERE j.args->>'startart'='desktop_cli' AND j.args->>'desktop_launcher'='native-v1'
       AND (j.result->>'launcher'='native-v1' OR (j.status='running' AND j.desktop_konto_id IS NOT NULL))`,
    [project,identityId === null ? name : null,identityId]);
  return r.rows[0] ?? null;
}

async function steuereDesktopStart(project: string, action: 'stop' | 'status', args: Eingabe, ziel: DesktopStart) {
  const akteur = aktuellerW1bAkteur();
  const konto = desktopKontoAusAufruf();
  if (!akteur || !konto || ziel.account_id !== konto) return { success:false,error:'recht_fehlt' };
  if (action === 'stop') {
    try {
      await pruefeProfilVerwalter(akteur,project);
    } catch {
      return { success:false,error:'recht_fehlt' };
    }
  }
  const { hostname, identity_id, name, sitzung } = ziel;
  if (args.hostname !== undefined && args.hostname !== hostname) {
    return { success:false,error:'zielhost_widerspruch' };
  }
  if (!hostname || !sitzung) {
    return { success:false,error:ziel.status === 'running' ? 'desktop_start_laeuft' : 'desktop_sitzung_unbestaetigt',
      hostname,identity_id };
  }
  const { rows } = await getPool().query<{id:string}>(
    `INSERT INTO specialist_jobs(project,action,args,target_identity_id,desktop_konto_id)
     SELECT $1,$2,$3::jsonb,i.id,i.account_id FROM agent_identitaeten i
     WHERE i.id=$4 AND i.project=$1 AND i.account_id=$5 AND i.status='aktiv'
     RETURNING id`,
    [project,action,JSON.stringify({ project,name,identity_id,target_hostname:hostname,
      desktop_ohne_projekt:true, desktop_steuerung:true, desktop_start_job_id:ziel.start_id, desktop_sitzung:sitzung }),
    identity_id,konto]);
  if (!rows[0]) return { success:false,error:'desktop_sitzung_unbestaetigt',hostname,identity_id };
  const jobId = rows[0].id;
  const r = await waitForSpecialistJob(jobId,20_000);
  if (r.status !== 'done') {
    const abgebrochen = r.status === 'pending' && (await getPool().query(
      `UPDATE specialist_jobs SET status='rejected',error='desktop_ziel_pc_nicht_erreichbar',completed_at=NOW(),updated_at=NOW()
       WHERE id=$1 AND status='pending'`,[jobId])).rowCount === 1;
    return { success:false,status:abgebrochen ? 'rejected' : r.status,
      error:r.error ?? (abgebrochen ? 'desktop_ziel_pc_nicht_erreichbar' : 'desktop_steuerung_unbestaetigt'),
      hostname,identity_id,job_id:jobId };
  }
  if (r.result?.success !== true || typeof r.result.aktiv !== 'boolean' || (action === 'stop' && r.result.aktiv)) return { success:false,error:r.result?.error ?? 'desktop_sitzung_unbestaetigt',
    hostname,identity_id,job_id:jobId };
  const aktiv = r.result.aktiv === true;
  if (action === 'status') {
    return { success:true, hostname,identity_id,connected:aktiv,
      specialist:{ name,model:ziel.model,identityId:identity_id,wrapperPid:aktiv ? sitzung.pid : 0,
        status:aktiv ? 'running' : 'stopped' },
      wrapperStatus:{ via:'desktop_daemon' } };
  }
  return { success:true, hostname,identity_id, status:'stopped', bereits_beendet:r.result.bereits_beendet === true };
}

/** REST und stdio nutzen dieselbe gerätegebundene Steuerung; null lässt die bestehende Steuerung übernehmen. */
export async function fuehreDesktopSpecialistAktion(
  args: Eingabe,
  sonst: (eingabe: Eingabe) => Promise<unknown>,
): Promise<Record<string, unknown> | null> {
  const { action, project } = args;
  if ((action !== 'stop' && action !== 'status') || typeof project !== 'string' || !project) return null;
  const namen = parseNamen(args.name);
  if (!namen.length) return null;
  if (namen.length === 1) {
    const ziel = await desktopStartZuName(project,namen[0]);
    return ziel ? steuereDesktopStart(project,action,args,ziel) : null;
  }
  const ziele = await Promise.all(namen.map(name => desktopStartZuName(project,name)));
  if (!ziele.some(Boolean)) return null;
  const results = await Promise.all(ziele.map((ziel: DesktopStart | null, i: number) => ziel
    ? steuereDesktopStart(project,action,args,ziel) : sonst({ ...args,name:namen[i] })));
  return { results,count:results.length,errors:[] };
}
