import { getPool } from '../db/client.js';
import { desktopKontoAusAufruf } from './desktop-konto.js';
import { aktuellerW1bAkteur, pruefeProfilVerwalter } from './agent-profil-verwalter.js';
import type { W1bAkteur } from './agent-profil-vertrag.js';
import { leseProfilProduktSchalter } from './agent-profil-schalter.js';
import type { CliSitzung } from './cli-sitzungsregister.js';
import { parseNamen } from './spezialisten-status-filter.js';
import { desktopFehlstartMitSitzungSql, waitForSpecialistJob } from './specialist-queue.js';

type Eingabe = Record<string, unknown>;
type DesktopStart = {
  identity_id: string; name: string; account_id: string | null;
  start_id: string; hostname: string; status: string; model: string | null; sitzung: CliSitzung | null;
};

async function desktopStartZuName(project: string, name: string, konto?: string): Promise<DesktopStart | null> {
  const identityId = name.startsWith('identity:') ? name.slice(9) : null;
  const r = await getPool().query<DesktopStart>(
    `WITH letzter AS (
       SELECT j.*, i.id AS identity_id, i.agent_id AS name, i.account_id
       FROM agent_identitaeten i JOIN specialist_jobs j ON j.project=i.project AND j.target_identity_id=i.id
       WHERE i.project=$1 AND i.status='aktiv' AND i.agent_id=COALESCE($2,i.agent_id) AND i.id=COALESCE($3,i.id)
         AND ($4::uuid IS NULL OR i.account_id=$4)
         AND j.action IN ('spawn','spawn_batch')
         AND (j.status='running' OR (j.status='done' AND j.result->>'success' IS DISTINCT FROM 'false')
           OR ${desktopFehlstartMitSitzungSql('j')})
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
    [project,identityId === null ? name : null,identityId,konto ?? null]);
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

const DEBUG_TASTEN = ['enter', 'hoch', 'runter', 'tab', 'esc', 'strg_c', 'clear',
  '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
const DEBUG_ZEILEN_MIN = 1;
const DEBUG_ZEILEN_MAX = 200;
const DEBUG_ZEILEN_STANDARD = 40;

export const DESKTOP_DEBUG_PROPERTIES = {
  desktop_debug_aktion: { type: 'string', enum: ['snapshot', 'taste'], description: 'Desktop-Sitzung lesen oder eine erlaubte Taste senden. Nur User und Koordinator.' },
  desktop_taste: { type: 'string', enum: DEBUG_TASTEN, description: 'Einzeltaste für desktop_debug/taste. clear sendet den CLI-Befehl /clear.' },
  desktop_zeilen: { type: 'integer', minimum: DEBUG_ZEILEN_MIN, maximum: DEBUG_ZEILEN_MAX,
    description: `Nur für desktop_debug/snapshot. Ganze Zahl von ${DEBUG_ZEILEN_MIN} bis ${DEBUG_ZEILEN_MAX}, Standard ${DEBUG_ZEILEN_STANDARD}.` },
};

export async function fuehreDesktopDebugAus(args: Eingabe, akteur: W1bAkteur | null = aktuellerW1bAkteur()) {
  const { project, name, desktop_debug_aktion: aktion, desktop_taste: taste, desktop_zeilen: rohZeilen } = args;
  const konto = desktopKontoAusAufruf();
  if (!konto || !akteur || (akteur.art !== 'user' && !(akteur.art === 'identitaet' && akteur.principal.rolle === 'koordinator'))) {
    return { success: false, error: 'recht_fehlt' };
  }
  if (typeof project !== 'string' || !project || typeof name !== 'string' ||
      !name.trim() || name.trimStart().startsWith('[') || name.includes(',') ||
      (name.trim().startsWith('identity:') && !/^identity:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(name.trim())) ||
      args.hostname !== undefined) {
    return { success: false, error: 'desktop_debug_ziel_ungueltig' };
  }
  const audit = await pruefeProfilVerwalter(akteur, project).catch(() => null);
  if (!audit) return { success: false, error: 'recht_fehlt' };
  if (!(await leseProfilProduktSchalter('desktop_debug', project)).aktiv) return { success: false, error: 'funktion_aus' };
  if (aktion !== 'snapshot' && aktion !== 'taste') return { success: false, error: 'desktop_debug_aktion_ungueltig' };
  if (aktion === 'taste' && (typeof taste !== 'string' || !DEBUG_TASTEN.includes(taste))) {
    return { success: false, error: 'desktop_debug_taste_ungueltig', feld: 'desktop_taste',
      erlaubt: DEBUG_TASTEN,
      message: `desktop_taste erlaubt ${DEBUG_TASTEN.join(', ')}.` };
  }
  if (aktion === 'snapshot' && taste !== undefined) {
    return { success: false, error: 'desktop_debug_taste_ungueltig', feld: 'desktop_taste',
      grund: 'nur_taste', message: 'desktop_taste ist nur für taste erlaubt.' };
  }

  let zeilen = DEBUG_ZEILEN_STANDARD;
  if (rohZeilen !== undefined) {
    // MCP-Connectoren serialisieren numerische Felder teilweise als Strings.
    const wert = typeof rohZeilen === 'string' && /^[+-]?\d+(?:\.\d+)?$/.test(rohZeilen.trim())
      ? Number(rohZeilen) : rohZeilen;
    let grund: string | undefined;
    if (aktion === 'taste') grund = 'nur_snapshot';
    else if (typeof wert !== 'number') grund = typeof rohZeilen === 'string' ? 'zahlenformat' : 'typ';
    else if (!Number.isInteger(wert)) grund = 'keine_ganzzahl';
    else if (wert < DEBUG_ZEILEN_MIN || wert > DEBUG_ZEILEN_MAX) grund = 'bereich';
    if (grund) {
      const erhalten_typ = rohZeilen === null ? 'null' : Array.isArray(rohZeilen) ? 'array' : typeof rohZeilen;
      return { success: false, error: 'desktop_debug_zeilen_ungueltig', feld: 'desktop_zeilen', grund, erhalten_typ,
        minimum: DEBUG_ZEILEN_MIN, maximum: DEBUG_ZEILEN_MAX,
        message: grund === 'nur_snapshot' ? 'desktop_zeilen ist nur für snapshot erlaubt.'
          : `desktop_zeilen erwartet eine Ganzzahl von ${DEBUG_ZEILEN_MIN} bis ${DEBUG_ZEILEN_MAX}. Erhaltener Typ ist ${erhalten_typ}.` };
    }
    zeilen = Number(wert);
  }
  const ziel = await desktopStartZuName(project, name.trim(), konto);
  if (!ziel?.hostname || !ziel.sitzung || (ziel.status !== 'done' && ziel.status !== 'failed')) {
    return { success: false, error: 'desktop_sitzung_unbestaetigt' };
  }
  const { hostname, identity_id, sitzung, start_id } = ziel;
  const debug = aktion === 'snapshot' ? { desktop_debug_aktion: aktion, desktop_zeilen: zeilen }
    : { desktop_debug_aktion: aktion, desktop_taste: taste };
  const job = {
    project, name: ziel.name, identity_id, target_hostname: hostname,
    desktop_ohne_projekt: true, desktop_steuerung: true, desktop_start_job_id: start_id,
    desktop_sitzung: { sitzungs_id: sitzung.sitzungs_id, pid: sitzung.pid, boot: sitzung.boot, prozess_start: sitzung.prozess_start },
    ...debug,
  };
  const pool = getPool();
  const { rows } = await pool.query<{ id: string }>(
    `WITH job AS (
       INSERT INTO specialist_jobs(project,action,args,target_identity_id,desktop_konto_id,actor_identity_id)
       SELECT $1,'desktop_debug',$2::jsonb,i.id,i.account_id,$5
       FROM agent_identitaeten i JOIN specialist_jobs start ON start.target_identity_id=i.id
       WHERE i.id=$3 AND i.account_id=$4 AND i.project=$1 AND i.status='aktiv'
         AND start.id=$6 AND start.desktop_claim_token IS NOT NULL
         AND (start.status='done' OR (
           ${desktopFehlstartMitSitzungSql('start')} AND start.desktop_konto_id=$4
           AND (start.result->'desktop_sitzung') @> ($2::jsonb->'desktop_sitzung')
         ))
       RETURNING id,target_identity_id
     ), audit AS (
       INSERT INTO agent_identitaet_audit(identity_id,wer,aktion,neu,grund,actor_identity_id)
       SELECT target_identity_id,$7,'desktop_debug',$8::jsonb || jsonb_build_object('job_id',id),'P30-T31 Desktop-Sitzungsdiagnose',$5
       FROM job
     ) SELECT id FROM job`,
    [project, JSON.stringify(job), identity_id, konto, audit.actor_identity_id, start_id,
      audit.wer, JSON.stringify({ hostname, start_job_id: start_id, ...debug })],
  );
  const id = rows[0]?.id;
  if (!id) return { success: false, error: 'desktop_sitzung_unbestaetigt' };
  const r = await waitForSpecialistJob(id, 20_000);
  if (r.status !== 'done') {
    await pool.query(`UPDATE specialist_jobs SET status='rejected',error='desktop_ziel_pc_nicht_erreichbar',
      completed_at=NOW(),updated_at=NOW() WHERE id=$1 AND status='pending'`, [id]);
    return { success: false, error: r.error ?? 'desktop_debug_unbestaetigt', job_id: id };
  }
  if (r.result?.success !== true) return { success: false, error: r.result?.error ?? 'desktop_debug_unbestaetigt', job_id: id };
  if (aktion === 'taste') return { success: true, job_id: id };
  if (typeof r.result.text !== 'string') return { success: false, error: 'desktop_snapshot_ungueltig', job_id: id };
  await pool.query("UPDATE specialist_jobs SET result=result-'text' WHERE id=$1 AND action='desktop_debug'", [id]);
  return { success: true, job_id: id, text: r.result.text };
}

/** REST und stdio nutzen dieselbe gerätegebundene Steuerung; null lässt die bestehende Steuerung übernehmen. */
export async function fuehreDesktopSpecialistAktion(
  args: Eingabe,
  sonst: (eingabe: Eingabe) => Promise<unknown>,
): Promise<Record<string, unknown> | null> {
  const { action, project } = args;
  if (action === 'desktop_debug') return fuehreDesktopDebugAus(args);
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
