/**
 * MODUL: Specialist-Queue (PostgreSQL-backed)
 * ZWECK: Queue-Service fuer REST-API ↔ FileWatcher-Daemon Specialist-Calls.
 *        Web-KIs (REST) koennen Spezialisten auf dem User-Host spawnen wo
 *        Claude-CLI + Projekt-FS liegen — nicht im Docker-Container der REST.
 *
 * API:
 *   - enqueueSpecialistJob(args)          → { id }
 *   - claimPendingSpecialistJob(...)      → SpecialistJobRow | null
 *   - completeSpecialistJob(id, res, daemonId?) → boolean (inkl. NOTIFY)
 *   - waitForSpecialistJob(id, ms)        → SpecialistJobResult
 *   - expirePendingSpecialistJobs(maxSec) → number
 *   - gibVerwaisteZustellJobsFrei(identity, host, daemonId) → string[] (P22-T144)
 *
 * NEBENEFFEKTE:
 *   - PostgreSQL: INSERT/UPDATE auf specialist_jobs
 *   - PG NOTIFY: 'specialist_job_created' (Trigger) + 'specialist_job_done_<id>'
 */

import { error as logReaperFehler } from 'node:console';
import { stripVTControlCharacters } from 'node:util';
import { getPool } from '../db/index.js';
import { RUNTIME_INSTANZ_DAEMON_FRISCHE_SEKUNDEN, RUNTIME_INSTANZ_KONTROLLSTOPP_SEKUNDEN, reiheInstanzSpezialistenjobEin, type RuntimeInstanzSpezialistZiel } from './runtime-instanz-daemon.js';
import { runtimeInstanzenAktiv } from './runtime-instanz.js';
import { aktuelleAgentIdentityId, aktuellerAgentAufruf, leseAgentBezugModus, loeseAgentZiel } from './agent-bezug.js';
import { WRAPPER_ZIEL_SQL, runtimeProjektPfad } from './runtime-daemon-zugang.js';
import { daemonProjektZiel, DaemonZielhostFehler } from './daemon-zielhost.js';
import { accountsErzwungen } from './auth-account.js';
import { HAUPTAGENT_PROJEKT } from './virtuelle-projekte.js';

export type SpecialistAction =
  | 'spawn'
  | 'spawn_batch'
  | 'desktop_cli_pruefen'
  | 'desktop_cli_installieren'
  | 'desktop_debug'
  | 'stop'
  | 'purge'
  | 'wake'
  | 'update_skill'
  | 'status'
  // Neustart-Aufforderung aus maybeTriggerRespawn (REST-Weg): der Daemon schreibt
  // den Rotations-Marker auf dem Rechner, auf dem der Wrapper laeuft.
  | 'rotate'
  // P22-T6: Nachricht an einen Agenten im Runtime-Container zustellen (Container-Daemon -> Wrapper -> Modell).
  | 'zustellen'
  // P22-T116: Debug/Steuerung der Runtime-Agenten (runtime-agenten-steuerung.ts): Log lesen, Prozessliste, Signal an PID.
  | 'log_lesen'
  | 'prozesse'
  | 'prozess_signal';

export interface SpecialistJobRow {
  desktop_konto_id?: string | null;
  desktop_claim_token?: string | null;
  actor_identity_id?: string | null;
  target_identity_id?: string | null;
  id: string;
  project: string;
  action: SpecialistAction;
  args: Record<string, unknown>;
  status: 'pending' | 'running' | 'done' | 'failed' | 'rejected' | 'timeout';
  result: Record<string, unknown> | null;
  error: string | null;
  message: string | null;
  claimed_by: string | null;
  claimed_at: Date | null;
  completed_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface SpecialistJobCompletion {
  status: 'done' | 'failed' | 'rejected' | 'timeout';
  result?: Record<string, unknown>;
  error?: string;
  message?: string;
}

export interface SpecialistJobResult {
  id: string;
  status: SpecialistJobRow['status'];
  result?: Record<string, unknown>;
  error?: string;
  message?: string;
}

const TERMINAL_STATUSES: SpecialistJobRow['status'][] = ['done', 'failed', 'rejected', 'timeout'];

function doneChannelForJob(id: string): string {
  return `specialist_job_done_${id.replace(/-/g, '_')}`;
}

export const DAEMON_STARTIDENTITAET_FALSCH = 'daemon_auftrag_startidentitaet_falsch';

export function istDaemonStartidentitaetFehler(...texte: unknown[]): boolean {
  return texte.some((text) => typeof text === 'string' && text.includes(DAEMON_STARTIDENTITAET_FALSCH));
}

export function desktopStartFehler(job: Pick<SpecialistJobRow, 'action' | 'args' | 'result' | 'error' | 'message'>) {
  if (job.action !== 'spawn' || job.args.startart !== 'desktop_cli'
      || !istDaemonStartidentitaetFehler(job.error, job.message, job.result?.error, job.result?.grund, job.result?.message)) return null;
  const host = job.args.target_hostname;
  const ziel = typeof host === 'string' && /^[a-zA-Z0-9._-]{1,100}$/.test(host) ? ` auf ${host}` : '';
  return { error: DAEMON_STARTIDENTITAET_FALSCH,
    message: 'Der PC-Daemon hat den Auftrag für diese Identität abgelehnt.',
    naechster_schritt: `Daemon-Stand${ziel} prüfen.` };
}

function formatResult(row: SpecialistJobRow): SpecialistJobResult {
  const fehler = row.status === 'failed' || (row.status === 'done' && row.result?.success === false)
    ? desktopStartFehler(row) : null;
  return {
    id: row.id,
    status: row.status,
    result: fehler ? { ...row.result, success: false, ...fehler } : row.result ?? undefined,
    error: fehler?.error ?? row.error ?? undefined,
    message: fehler?.message ?? row.message ?? undefined,
  };
}

/**
 * Reiht einen Specialist-Job ein. NOTIFY auf 'specialist_job_created' kommt
 * automatisch via Trigger.
 */
// P22-T202: serialisiert gegen die explizite API-Wahl; Stop/Zustellung bleiben unveraendert.
export async function enqueueSpecialistJob(args: { project: string; action: SpecialistAction; args: Record<string, unknown>; hostname?: unknown; startActorIdentityId?: string | null; instanz?: RuntimeInstanzSpezialistZiel }): Promise<{ id: string; hostname?: string }> {
  const { mitCliStartSperre } = await import('./api-agent-auswahl.js');
  return mitCliStartSperre(args.project, args.action, args.args, () => reiheSpecialistJobEin(args));
}

async function reiheSpecialistJobEin(args: {
  project: string;
  action: SpecialistAction;
  args: Record<string, unknown>;
  hostname?: unknown;
  startActorIdentityId?: string | null;
  instanz?: RuntimeInstanzSpezialistZiel;
}): Promise<{ id: string; hostname?: string }> {
  const pool = getPool();
  // Die Widerruf-Bindung entsteht ausschließlich beim Widerruf einer Konto-Freigabe.
  const { runtime_instanz_widerruf: _widerruf, runtime_instanz_spawn_id: _spawn, ...oeffentlicheArgs } = args.args;
  let jobArgs = args.action === 'purge' ? { ...oeffentlicheArgs, project: args.project } : oeffentlicheArgs;
  const bezug = aktuellerAgentAufruf()?.bezug ?? await leseAgentBezugModus();
  // P22-T82: stop eines Spezialisten im Runtime-Container per Name: Ziel ist sein Container (letzter Spawn-Job), nicht ein PC.
  const purgeOhneZiel = args.action === 'purge' && args.hostname === undefined && jobArgs.target_hostname === undefined;
  const updateSkillOhneZiel = args.action === 'update_skill' && args.hostname === undefined && jobArgs.target_hostname === undefined;
  if ((args.action === 'stop' || purgeOhneZiel || updateSkillOhneZiel) && jobArgs.target_runtime === undefined && typeof jobArgs.name === 'string' && bezug.modus !== 'alt') {
    const perId = typeof jobArgs.identity_id === 'string' ? jobArgs.identity_id : jobArgs.name.startsWith('identity:') ? jobArgs.name.slice(9) : null;
    const c = await pool.query<{ identity_id: string; ziel: string | null }>(
      `SELECT w.identity_id, ${WRAPPER_ZIEL_SQL} AS ziel FROM agent_identitaet_wrapper_status w JOIN agent_identitaeten i ON i.id = w.identity_id
        WHERE w.project = $1 AND i.project = $1 AND (CASE WHEN $3::text IS NULL THEN i.agent_id = $2 ELSE i.id = $3 END)
          AND (w.status IN ('running','idle') OR $4 IN ('purge','update_skill')) LIMIT 1`, [args.project, jobArgs.name, perId, args.action]);
    const z = c.rows[0];
    if (z?.ziel && (SPECIALIST_ZIEL_RUNTIMES as readonly string[]).includes(z.ziel)) {
      jobArgs = { ...jobArgs, identity_id: z.identity_id, target_runtime: z.ziel, project_path: runtimeProjektPfad(args.project) };
    }
  }
  const identityId = typeof jobArgs.identity_id === 'string' ? jobArgs.identity_id
    : typeof jobArgs.name === 'string' && jobArgs.name.startsWith('identity:') ? jobArgs.name.slice(9) : undefined;
  let targetIdentity: string | null = null;
  if (identityId) {
    if (bezug.modus === 'alt') throw new Error('specialist_identity_im_altmodus');
    const ziel = await loeseAgentZiel(args.project, { identity_id: identityId });
    if (ziel.art !== 'identity') throw new Error('specialist_ziel_ungueltig');
    if (typeof jobArgs.name === 'string' && !jobArgs.name.startsWith('identity:') && jobArgs.name !== ziel.agent_id)
      throw new Error('specialist_ziel_name_falsch');
    targetIdentity = ziel.identity_id;
    jobArgs = { ...jobArgs, name: ziel.agent_id, identity_id: ziel.identity_id };
  }
  if (jobArgs.target_runtime !== undefined
    && (typeof jobArgs.target_runtime !== 'string' || !(SPECIALIST_ZIEL_RUNTIMES as readonly string[]).includes(jobArgs.target_runtime))) {
    throw new Error('specialist_ziel_runtime_ungueltig');
  }
  if (args.hostname !== undefined && jobArgs.target_runtime !== undefined) {
    throw new DaemonZielhostFehler('zielhost_widerspruch', 400);
  }
  if (args.hostname !== undefined && jobArgs.target_hostname !== undefined && args.hostname !== jobArgs.target_hostname) {
    throw new DaemonZielhostFehler('zielhost_widerspruch', 400);
  }
  // P22-T367 (A3): rotate/wake OHNE Ziel fuer eine Identitaet mit Startort container laufen am Container-Daemon (target_runtime = start_ziel),
  // nicht am PC-Daemon (Befund 45c236de). Ausdrueckliche Ziele (target_runtime/target_hostname/hostname) bleiben unangetastet.
  if ((args.action === 'rotate' || args.action === 'wake' || updateSkillOhneZiel) && jobArgs.target_runtime === undefined && jobArgs.target_hostname === undefined
    && args.hostname === undefined && bezug.modus !== 'alt') {
    const { leseContainerLenkung } = await import('./agent-start-ort.js');
    const lenkung = await leseContainerLenkung(args.project, targetIdentity, typeof jobArgs.name === 'string' && !jobArgs.name.startsWith('identity:') ? jobArgs.name : null);
    if (lenkung) {
      if (updateSkillOhneZiel && !targetIdentity) {
        const identitaet = await pool.query<{ id: string }>(
          "SELECT id FROM agent_identitaeten WHERE project=$1 AND agent_id=$2 AND status='aktiv'",
          [args.project, jobArgs.name]);
        if (identitaet.rows.length !== 1) throw new Error('specialist_update_skill_identitaet_ungueltig');
        targetIdentity = identitaet.rows[0].id;
        jobArgs = { ...jobArgs, identity_id: targetIdentity };
      }
      jobArgs = { ...jobArgs, target_runtime: lenkung, project_path: runtimeProjektPfad(args.project) };
    }
  }
  const steuerung = ['stop', 'rotate', 'wake', 'zustellen', 'update_skill', 'purge'].includes(args.action);
  const zielAgent = steuerung ? { identityId: targetIdentity,
    name: typeof jobArgs.name === 'string' ? jobArgs.name : undefined } : undefined;
  if (!args.instanz && (targetIdentity || (steuerung && typeof jobArgs.name==='string')) && await runtimeInstanzenAktiv()) {
    const vorher = (await pool.query<{identity_id:string;id:string|null;generation:number;cli:string;konto:string;runtime:string}>(
      `SELECT j.target_identity_id AS identity_id,a.instanz_id AS id,a.generation,a.cli,a.konto_id AS konto,j.args->>'target_runtime' AS runtime
      FROM specialist_jobs j JOIN agent_identitaeten i ON i.id=j.target_identity_id AND i.project=j.project
      LEFT JOIN runtime_instanz_spezialistenjobs a ON a.job_id=j.id
      WHERE j.project=$1 AND (($2::text IS NOT NULL AND i.id=$2) OR ($2::text IS NULL AND i.agent_id=$3))
        AND j.action='spawn' AND j.status IN ('running','done')
      ORDER BY j.created_at DESC,j.id DESC LIMIT 1`,[args.project,targetIdentity,jobArgs.name ?? null])).rows[0];
    if (vorher?.id && args.action === 'spawn') throw new Error('runtime_instanz_ziel_erforderlich');
    if (vorher?.id && steuerung) {
      if (args.hostname !== undefined || jobArgs.target_hostname !== undefined ||
          (jobArgs.target_runtime !== undefined && jobArgs.target_runtime !== vorher.runtime))
        throw new DaemonZielhostFehler('zielhost_widerspruch',400);
      args = { ...args, instanz:{...vorher,id:vorher.id} };
      targetIdentity = vorher.identity_id;
      jobArgs = { ...jobArgs, identity_id:targetIdentity, target_runtime:vorher.runtime, project_path:runtimeProjektPfad(args.project) };
    }
  }
  const desktopCliAuftrag = args.action === 'desktop_cli_pruefen' || args.action === 'desktop_cli_installieren';
  const desktopHost = args.hostname ?? jobArgs.target_hostname;
  if (desktopCliAuftrag && (jobArgs.target_runtime !== undefined || typeof desktopHost !== 'string' || !desktopHost.trim())) {
    throw new DaemonZielhostFehler('zielhost_widerspruch', 400);
  }
  const ziel = jobArgs.target_runtime === undefined ? await daemonProjektZiel(args.project, {
    hostname: args.hostname === undefined ? jobArgs.target_hostname : args.hostname,
    actorIdentityId: aktuelleAgentIdentityId(args.project),
    zielAgent,
    heartbeatPruefen: true,
  }) : null;
  if (ziel) {
    jobArgs = { ...jobArgs, project: args.project, project_path: ziel.path, target_hostname: ziel.hostname };
  } else if (desktopCliAuftrag || ((args.action === 'stop' || args.action === 'purge') && jobArgs.target_runtime === undefined)) {
    throw new DaemonZielhostFehler('projekt_nicht_auf_diesem_host', 409);
  }
  const zielAntwort = ziel ? { hostname: ziel.hostname } : {};
  if (args.instanz) {
    if (!targetIdentity || typeof jobArgs.target_runtime !== 'string') throw new Error('runtime_instanz_startziel_ungueltig');
    const instanz = args.instanz;
    const boundArgs = { ...jobArgs, runtime_instanz_id:instanz.id, runtime_instanz_generation:instanz.generation };
    const j = await reiheInstanzSpezialistenjobEin({project:args.project,action:args.action,args:boundArgs,
      actor:args.startActorIdentityId === undefined ? aktuelleAgentIdentityId(args.project) : args.startActorIdentityId,
      identityId:targetIdentity,ziel:instanz});
    await merkeStartOrtAusJobSicher(args.project,args.action,boundArgs,null,'specialist_jobs:instanz');
    return j;
  }
  if (bezug.modus !== 'alt') {
    const res = await pool.query<{ id: string }>(
      'INSERT INTO specialist_jobs(project,action,args,actor_identity_id,target_identity_id) VALUES($1,$2,$3::jsonb,$4,$5) RETURNING id',
      [args.project,args.action,JSON.stringify(jobArgs),args.startActorIdentityId === undefined ? aktuelleAgentIdentityId(args.project) : args.startActorIdentityId,targetIdentity]);
    await merkeStartOrtAusJobSicher(args.project, args.action, jobArgs, null, 'specialist_jobs:auftrag');
    return { id: res.rows[0].id, ...zielAntwort };
  }
  const res = await pool.query<{ id: string }>(
    `INSERT INTO specialist_jobs (project, action, args)
     VALUES ($1, $2, $3::jsonb)
     RETURNING id`,
    [args.project, args.action, JSON.stringify(jobArgs)],
  );
  await merkeStartOrtAusJobSicher(args.project, args.action, jobArgs, null, 'specialist_jobs:auftrag');
  return { id: res.rows[0].id, ...zielAntwort };
}

/** P22-T113: Startort aus dem Job merken (Schalter agent_start_ort; lazy gegen Importzyklen, wirft nie). */
async function merkeStartOrtAusJobSicher(project: string, action: string, jobArgs: Record<string, unknown>, hostname: string | null, quelle: string): Promise<void> {
  try {
    const { merkeStartOrtAusJob } = await import('./agent-start-ort.js');
    await merkeStartOrtAusJob({ project, action, args: jobArgs, hostname, quelle });
    // P22-T117 (R4): beim Enqueue NUR die Startabsicht (plattform_modell_absicht); das Laufmodell schreibt completeSpecialistJob
    // erst nach bestaetigtem Start. Schalter plattform_agent_modellwechsel; wirft nie.
    await (await import('./plattform-agent-modellwechsel.js')).merkeModellAbsicht({ project, action, args: jobArgs });
  } catch { /* Zusatzinformation, nie ein Startfehler */ }
}

/** P22-T6: Runtimes, deren Container-Daemon Spezialisten-Jobs ausfuehrt (args.target_runtime). */
export const SPECIALIST_ZIEL_RUNTIMES = ['claude', 'codex'] as const;
export type SpecialistZielRuntime = typeof SPECIALIST_ZIEL_RUNTIMES[number];

/**
 * Daemon-Seite: claimt aeltesten pending Job atomar via SELECT FOR UPDATE
 * SKIP LOCKED. Nur Jobs juenger als 30s — sonst expired.
 * P22-T6: ohne runtime (PC-Daemon) nie Jobs mit args.target_runtime; mit runtime (Container-Daemon)
 * NUR Jobs mit args.target_runtime = runtime (target_hostname spielt dort keine Rolle).
 */
// Bestätigte Installationen warten auch über das kurze Zeitfenster normaler Daemon-Aufträge hinaus.
const dauerhaftWartendeDesktopInstallation = `(action='desktop_cli_installieren'
  AND args->>'desktop_angebot_bis_abschluss' IS NOT DISTINCT FROM 'true')`;

const chatFolgeAuftrag = `(action='zustellen' AND args->>'cc_send_chat_folge' IS NOT DISTINCT FROM 'true')`;
const chatFolgeWartezeit = "interval '15 minutes'";

function bucheChatFolgeAbschluss(auftraege: string) {
  return `UPDATE agent_zustellungen z
    SET status=CASE WHEN b.bestaetigt THEN 'zugestellt' ELSE 'fehler' END,
      zugestellt_am=CASE WHEN b.bestaetigt THEN j.completed_at ELSE NULL END,
      letzter_grund=CASE
        WHEN b.bestaetigt THEN 'cc_send'
        WHEN j.status='rejected' THEN 'folge_nicht_geclaimt'
        WHEN j.result->>'error' ~ '^[a-z0-9_]{1,80}$' THEN j.result->>'error'
        ELSE 'folge_unbestaetigt'
      END
    FROM ${auftraege} j
    CROSS JOIN LATERAL (
      SELECT CASE
        WHEN j.result->>'weg'='cc_send' AND j.result->>'gesendet' ~ '^[0-5]$'
          AND (j.result->>'zustell_beleg'='pty' OR (j.status='failed' AND j.result @> '{"success":false}'))
        THEN (j.result->>'gesendet')::int ELSE 0
      END AS anzahl
    ) q
    CROSS JOIN LATERAL (
      SELECT p.position <= q.anzahl AS bestaetigt,p.position
      FROM generate_series(1,5) AS p(position)
    ) b(bestaetigt, position)
    WHERE j.action='zustellen' AND j.args->>'cc_send_chat_folge'='true'
      AND z.identity_id=j.target_identity_id AND z.weg='chat' AND z.job_id=j.id::text
      AND z.status='pending' AND z.zustellung->>'folgen_index'=b.position::text`;
}

// Historische Gemini-CLI-Jobs aus beiden Desktop-Warteschlangen aussondern.
const entfernteDesktopCli = `((action IN ('desktop_cli_pruefen','desktop_cli_installieren') AND args->>'cli' IS NOT DISTINCT FROM 'gemini')
  OR (args->>'startart' IS NOT DISTINCT FROM 'desktop_cli' AND args->>'desktop_cli' IS NOT DISTINCT FROM 'gemini'))`;

function keineAndereDesktopInstallation(hostSql: string) {
  return `(j.action<>'desktop_cli_installieren' OR NOT EXISTS (
    SELECT 1 FROM specialist_jobs in_arbeit WHERE in_arbeit.action='desktop_cli_installieren'
      AND in_arbeit.status='running' AND in_arbeit.args->>'target_hostname'=${hostSql}
  ))`;
}

/** Ein Startauftrag kann nach bestätigtem Wrapperstart an der ersten Zustellung scheitern. */
export function desktopFehlstartMitSitzungSql(alias: 'j' | 'start'): string {
  return `(${alias}.status='failed' AND ${alias}.args->>'startart'='desktop_cli'
    AND ${alias}.args->>'desktop_launcher'='native-v1' AND ${alias}.result->>'launcher'='native-v1'
    AND ${alias}.desktop_claim_token IS NOT NULL
    AND jsonb_typeof(${alias}.result->'desktop_sitzung')='object'
    AND (${alias}.result->'desktop_sitzung') ?& ARRAY['sitzungs_id','pid','boot','prozess_start'])`;
}

/** Authentifizierter Konto-PC ruft nur seine neue, projektunabhängige Desktop-Queue ab. */
export async function claimDesktopKontoJob(accountId:string, host:string, daemonId:string, tokenHash:string) {
  const client = await getPool().connect();
  let job: SpecialistJobRow | undefined;
  try {
    await client.query('BEGIN');
    // Separater Schritt, damit der Claim den neuesten Snapshot nach Freigabe der Sperre liest.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('desktop_cli_installieren'),hashtext($1))", [host]);
    const r = await client.query<SpecialistJobRow>(
      `WITH next AS (
         SELECT j.id FROM specialist_jobs j
         JOIN daemon_restore_host_bindings b ON b.hostname=$2 AND b.token_hash=$4
         JOIN auth_tokens t ON t.token_hash=b.token_hash AND t.account_id=$1
         JOIN auth_accounts a ON a.id=t.account_id AND NOT a.gesperrt
         WHERE j.desktop_konto_id=$1 AND j.args->>'target_hostname'=$2 AND j.status='pending'
           AND NOT ${entfernteDesktopCli}
           AND (t.expires_at IS NULL OR t.expires_at>NOW())
           AND (j.args->>'desktop_steuerung' IS DISTINCT FROM 'true' OR EXISTS (
             SELECT 1 FROM specialist_jobs start WHERE start.id=(j.args->>'desktop_start_job_id')::uuid
               AND (start.action='spawn' OR (j.action='desktop_debug' AND start.action='spawn_batch'))
               AND (start.status='done' OR (
                 ${desktopFehlstartMitSitzungSql('start')} AND start.desktop_konto_id=$1 AND start.desktop_claim_token=$4
                 AND (start.result->'desktop_sitzung') @> (j.args->'desktop_sitzung')
               )) AND start.project=j.project
               AND start.target_identity_id=j.target_identity_id AND start.args->>'target_hostname'=$2
               AND (start.desktop_konto_id IS NULL OR (start.desktop_konto_id=$1 AND start.desktop_claim_token=$4))
               AND (j.action<>'desktop_debug' OR (
                 start.desktop_claim_token=$4
                 AND (start.result->'desktop_sitzung' IS NULL OR (start.result->'desktop_sitzung') @> (j.args->'desktop_sitzung'))
               ))
           ))
           AND (NOT (j.args ? 'cc_send_folge') OR (j.action='zustellen' AND EXISTS (
             SELECT 1 FROM cli_sitzungen s JOIN agent_identitaet_laeufe l ON l.id=s.lauf_id AND l.status='aktiv'
             JOIN agent_identitaeten i ON i.id=l.identity_id AND i.status='aktiv' AND i.account_id=s.account_id
             WHERE i.id=j.target_identity_id AND i.project=j.project AND s.account_id=$1 AND s.host=$2
               AND s.gueltig_bis>NOW() AND s.lauf_id::text=j.args->>'cc_send_lauf_id'
               AND s.sitzungs_id=j.args->'cc_send_sitzung'->>'sitzungs_id'
               AND s.pid::text=j.args->'cc_send_sitzung'->>'pid' AND s.boot::text=j.args->'cc_send_sitzung'->>'boot'
               AND s.prozess_start=j.args->'cc_send_sitzung'->>'prozess_start'
           ) OR (j.action='zustellen' AND j.args->>'cc_send_chat_folge'='true'
             AND NOT (j.args ? 'cc_send_sitzung') AND EXISTS (
               SELECT 1 FROM agent_identitaeten i
               JOIN agent_identitaet_laeufe l ON l.identity_id=i.id AND l.status='aktiv'
               WHERE i.id=j.target_identity_id AND i.project=j.project AND i.account_id=$1 AND i.status='aktiv'
                 AND l.id=j.args->>'cc_send_lauf_id' AND l.id=i.startrezept->'cc_send'->>'lauf_id'
                 AND i.startrezept->'cc_send'->>'host'=$2
                 AND i.startrezept->'cc_send'->'pid'=j.args->'cc_send_pid'
                 AND i.startrezept->'cc_send'->>'am'=j.args->>'cc_send_registriert_am'
             ))))
           AND (j.created_at>NOW()-interval '30 seconds' OR ${dauerhaftWartendeDesktopInstallation}
             OR (j.args->>'cc_send_chat_folge'='true' AND j.created_at>NOW()-${chatFolgeWartezeit}))
           AND (j.args->>'cc_send_chat_folge' IS DISTINCT FROM 'true' OR NOT EXISTS (
             SELECT 1 FROM specialist_jobs vorgaenger
             WHERE vorgaenger.target_identity_id=j.target_identity_id AND vorgaenger.action='zustellen'
               AND vorgaenger.args->>'cc_send_chat_folge'='true'
               AND (vorgaenger.status='running' OR (vorgaenger.status='pending'
                 AND vorgaenger.created_at>NOW()-${chatFolgeWartezeit}
                 AND (vorgaenger.created_at,vorgaenger.id)<(j.created_at,j.id)))
           ))
           AND (j.action<>'desktop_debug' OR j.created_at>NOW()-interval '20 seconds')
           AND ${keineAndereDesktopInstallation('$2')}
         ORDER BY j.created_at, j.id LIMIT 1 FOR UPDATE OF j SKIP LOCKED
       ) UPDATE specialist_jobs j SET status='running', claimed_by=$3, desktop_claim_token=$4, claimed_at=NOW(),updated_at=NOW()
         FROM next WHERE j.id=next.id RETURNING j.*`, [accountId,host,daemonId,tokenHash]);
    job = r.rows[0];
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  if (job) await merkeStartOrtAusJobSicher(job.project,job.action,job.args,host,'specialist_jobs:claim');
  return job ?? null;
}

/** Bestehende native Bindung dient als Zustellweg für den projektlosen Desktop-Start. */
export async function enqueueDesktopKontoZustellung(project:string,identityId:string,sessionId:string,args:Record<string,unknown>) {
  const r = await getPool().query<{id:string}>(
    `INSERT INTO specialist_jobs(project,action,args,target_identity_id,desktop_konto_id)
     SELECT i.project,'zustellen',$4::jsonb||jsonb_build_object('target_hostname',s.host),i.id,s.account_id
     FROM cli_sitzungen s JOIN agent_identitaet_laeufe l ON l.id=s.lauf_id AND l.status='aktiv'
     JOIN agent_identitaeten i ON i.id=l.identity_id AND i.account_id=s.account_id AND i.status='aktiv'
     WHERE i.project=$1 AND i.id=$2 AND s.sitzungs_id=$3 AND s.gueltig_bis>NOW()
       AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.name=i.project AND p.hostname=s.host AND p.enabled AND p.path NOT LIKE '/virtual/%')
       AND EXISTS (SELECT 1 FROM specialist_jobs j WHERE j.project=i.project AND j.target_identity_id=i.id
         AND j.desktop_konto_id=s.account_id AND j.action='spawn' AND j.status='done'
         AND j.args->>'target_hostname'=s.host AND j.result->>'pid'=s.pid::text AND j.result->>'success'='true')
     RETURNING id`,[project,identityId,sessionId,JSON.stringify(args)]);
  return r.rows[0] ?? null;
}

export async function enqueueDesktopKontoJob(e: {accountId:string;host:string;project:string;
  action:'spawn'|'desktop_cli_pruefen'; args:Record<string,unknown>; identityId?:string; startActorIdentityId?:string|null}) {
  const payload = {...e.args,project:e.project,target_hostname:e.host,desktop_ohne_projekt:true};
  const { mitCliStartSperre } = await import('./api-agent-auswahl.js');
  return mitCliStartSperre(e.project,e.action,payload,async () => {
    const r = await getPool().query<{id:string}>(
      `INSERT INTO specialist_jobs(project,action,args,target_identity_id,actor_identity_id,desktop_konto_id)
       SELECT $1,$2,$3::jsonb,$4,$5,$6 WHERE $2<>'spawn' OR EXISTS (
         SELECT 1 FROM agent_identitaeten i WHERE i.id=$4 AND i.project=$1 AND i.account_id=$6 AND i.status='aktiv')
       RETURNING id`,[e.project,e.action,JSON.stringify(payload),e.identityId ?? null,e.startActorIdentityId === undefined ? aktuelleAgentIdentityId(e.project) : e.startActorIdentityId,e.accountId]);
    if (!r.rows[0]) throw new Error('desktop_start_identitaet_nicht_im_konto');
    return r.rows[0];
  });
}

export async function claimPendingSpecialistJob(
  project: string,
  daemonId: string,
  hostname?: string,
  runtime?: SpecialistZielRuntime,
  desktopToken?: string,
): Promise<SpecialistJobRow | null> {
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let mainStartErlaubt = true;
    if (project === HAUPTAGENT_PROJEKT) {
      const { HAUPTAGENT_LAUF_SPERRE, leseHauptagentSchalter } = await import('./hauptagent-dienst.js');
      const sperre = await client.query<{ frei: boolean }>('SELECT pg_try_advisory_xact_lock(hashtext($1)) AS frei', [HAUPTAGENT_LAUF_SPERRE]);
      mainStartErlaubt = sperre.rows[0].frei && (await leseHauptagentSchalter(client)).aktiv;
    }
    if (hostname && !runtime) {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('desktop_cli_installieren'),hashtext($1))", [hostname]);
    }
    const res = await client.query<SpecialistJobRow>(
      `WITH lokale_hosts AS (
         SELECT hostname FROM projects WHERE name=$1 AND enabled AND path NOT LIKE '/virtual/%'
       ), einziger_host AS (
         SELECT CASE WHEN count(*)=1 THEN min(hostname) END AS hostname FROM lokale_hosts
       ), ausfuehrer AS (
         SELECT COALESCE($2::text, (SELECT hostname FROM einziger_host)) AS hostname
       )
       SELECT j.* FROM specialist_jobs j CROSS JOIN ausfuehrer a
       WHERE j.project = $1 AND j.status = 'pending' AND j.desktop_konto_id IS NULL
         AND ($5::boolean OR j.action NOT IN ('spawn','spawn_batch'))
         AND NOT (j.args ? 'runtime_instanz_id')
         AND NOT ${entfernteDesktopCli}
         AND (($3::text IS NULL AND j.args->>'target_runtime' IS NULL
               AND ((j.args->>'target_hostname'=a.hostname AND EXISTS (SELECT 1 FROM lokale_hosts WHERE hostname=a.hostname))
                 OR (j.args->>'target_hostname' IS NULL AND NOT $4::boolean
                   AND (($2::text IS NULL AND NOT EXISTS (SELECT 1 FROM lokale_hosts)) OR a.hostname=(SELECT hostname FROM einziger_host)))))
           OR ($3::text IS NOT NULL AND j.args->>'target_runtime'=$3::text))
         AND (j.created_at>NOW()-interval '30 seconds' OR ${dauerhaftWartendeDesktopInstallation})
         AND ${keineAndereDesktopInstallation('a.hostname')}
       ORDER BY j.created_at ASC, j.id
       LIMIT 1
       FOR UPDATE OF j SKIP LOCKED`,
      [project, hostname ?? null, runtime ?? null, accountsErzwungen(), mainStartErlaubt],
    );
    if (res.rows.length === 0) {
      await client.query('ROLLBACK');
      return null;
    }
    const job = res.rows[0];
    const upd = await client.query<SpecialistJobRow>(
      `UPDATE specialist_jobs
       SET status = 'running', claimed_by = $1, claimed_at = NOW(), updated_at = NOW(),
           desktop_claim_token = CASE WHEN action='spawn' AND args->>'startart'='desktop_cli'
             AND args->>'desktop_launcher'='native-v1' THEN $3::text ELSE desktop_claim_token END
       WHERE id = $2
       RETURNING *`,
      [daemonId, job.id, desktopToken ?? null],
    );
    await client.query('COMMIT');
    // P22-T113: PC-Daemon claimt -> Hostname als Startziel (Container-Jobs tragen ihre Runtime schon seit dem Auftrag).
    if (!runtime && hostname) await merkeStartOrtAusJobSicher(project, job.action, (job.args ?? {}) as Record<string, unknown>, hostname, 'specialist_jobs:claim');
    return upd.rows[0];
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Schreibt Ergebnis und feuert pg_notify('specialist_job_done_<id>').
 */
async function maskiereDesktopDebugAbschluss(
  job: { project: string; args: Record<string, unknown> },
  abschluss: SpecialistJobCompletion,
): Promise<SpecialistJobCompletion> {
  const fehler = (error: string) => ({ status: 'done' as const, result: { success: false, error } });
  if (abschluss.status !== 'done') return { status: abschluss.status, error: 'desktop_debug_daemon_fehler' };
  if (abschluss.result?.success !== true) {
    const code = abschluss.result?.error;
    const bekannt = ['desktop_sitzung_unbestaetigt', 'desktop_debug_nicht_verfuegbar',
      'submit_nicht_freigegeben', 'submit_taste_unbekannt', 'pty_unbestaetigt'];
    return fehler(typeof code === 'string' && bekannt.includes(code) ? code : 'desktop_debug_daemon_fehler');
  }
  if (job.args.desktop_debug_aktion === 'taste') return { status: 'done', result: { success: true } };
  const text = abschluss.result.text;
  const zeilen = job.args.desktop_zeilen;
  if (job.args.desktop_debug_aktion !== 'snapshot' || typeof text !== 'string' ||
      typeof zeilen !== 'number' || !Number.isInteger(zeilen) || zeilen < 1 || zeilen > 200 ||
      Buffer.byteLength(text, 'utf8') > 64 * 1024) return fehler('desktop_snapshot_ungueltig');
  try {
    const { ladeShellWerte, maskiereShellText } = await import('./shell-maske.js');
    const werte = await ladeShellWerte(job.project, { projektFs: false });
    const bereinigt = stripVTControlCharacters(text).replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
    const maskiert = maskiereShellText(bereinigt, werte).text
      .replace(/\bBearer[ \t]+[^\s"',;]+/gi, 'Bearer [WERT]')
      .replace(/\b[a-f0-9]{32,}\b/gi, '[WERT]')
      .split('\n').slice(-zeilen).join('\n');
    return { status: 'done', result: { success: true, text: maskiert } };
  } catch {
    return fehler('desktop_snapshot_maskierung_fehlgeschlagen');
  }
}

export async function completeSpecialistJob(
  id: string,
  completion: SpecialistJobCompletion,
  daemonId?: string,
  desktopClaimToken?: string,
  runtimeInstanzToken?: string,
): Promise<boolean> {
  const pool = getPool();
  if (desktopClaimToken) {
    const { rows } = await pool.query<{ project: string; args: Record<string, unknown> }>(
      `SELECT project,args FROM specialist_jobs WHERE id=$1 AND action='desktop_debug'
        AND status='running' AND claimed_by=$2 AND desktop_claim_token=$3`,
      [id, daemonId ?? null, desktopClaimToken],
    );
    if (rows[0]) completion = await maskiereDesktopDebugAbschluss(rows[0], completion);
  }
  const upd = await pool.query(
    `WITH job AS (
       UPDATE specialist_jobs SET status=$2,
         result=CASE WHEN action='desktop_debug' AND created_at<=NOW()-interval '20 seconds'
                     THEN $3::jsonb-'text' ELSE $3::jsonb END,
         error=$4, message=$5, completed_at=NOW(), updated_at=NOW()
       WHERE id=$1 AND status='running' AND ($6::text IS NULL OR claimed_by=$6)
         AND ((desktop_konto_id IS NULL AND desktop_claim_token IS NULL) OR desktop_claim_token=$7)
         AND (action<>'desktop_debug' OR $6::text IS NOT NULL)
         AND ${runtimeInstanzToken ? `EXISTS (SELECT 1 FROM runtime_instanz_spezialistenjobs a
           JOIN runtime_instanz_daemon_zugaenge d ON d.instanz_id=a.instanz_id AND d.generation=a.generation AND d.token_hash=a.claim_token_hash
           JOIN runtime_container_instanzen i ON i.id=d.instanz_id AND i.generation=d.generation
           WHERE a.job_id=specialist_jobs.id AND a.claim_token_hash=$8)` : `NOT (args ? 'runtime_instanz_id')`}
       RETURNING id,project,action,args,target_identity_id,created_at,status,result,completed_at
     ), chat_folge AS (
       ${bucheChatFolgeAbschluss('job')}
     ), wahl AS (
       UPDATE desktop_cli_angebote a SET verbraucht_am=NOW(), entscheidung='lokal'
       FROM job
       WHERE job.action='desktop_cli_installieren' AND job.args->>'desktop_angebot_bis_abschluss'='true'
         AND $2='done' AND $3::jsonb @> '{"success":true}'::jsonb
         AND a.id::text=job.args->>'angebot_id' AND a.projekt=job.project AND a.hostname=job.args->>'target_hostname'
         AND a.cli=job.args->>'cli' AND a.cli<>'gemini' AND a.verbraucht_am IS NULL
       RETURNING a.projekt,a.konto,a.hostname,a.name,a.kontext_aktiv,job.created_at
     ), praef AS (
       INSERT INTO desktop_cli_praeferenzen(konto,projekt,hostname,entscheidung,geaendert_am)
        SELECT konto,projekt,hostname,'lokal',created_at FROM wahl
       ON CONFLICT(konto,projekt,hostname) DO UPDATE SET entscheidung=EXCLUDED.entscheidung,geaendert_am=EXCLUDED.geaendert_am
        WHERE desktop_cli_praeferenzen.geaendert_am <= EXCLUDED.geaendert_am
       RETURNING konto,projekt,hostname
     ), kontext AS (
       INSERT INTO desktop_cli_kontext(identity_id,aktiv)
        SELECT i.id,w.kontext_aktiv FROM wahl w
         JOIN praef p USING (konto,projekt,hostname)
         JOIN agent_identitaeten i ON i.project=w.projekt AND i.agent_id=w.name AND COALESCE(i.account_id::text,'legacy')=w.konto
         WHERE i.start_ort='daemon' AND i.start_ziel=w.hostname AND i.status='aktiv'
       ON CONFLICT(identity_id) DO UPDATE SET aktiv=EXCLUDED.aktiv,
         seit=CASE WHEN desktop_cli_kontext.aktiv=EXCLUDED.aktiv THEN desktop_cli_kontext.seit ELSE NOW() END
     )
     SELECT project,action,args,target_identity_id FROM job`,
    [
      id,
      completion.status,
      completion.result ? JSON.stringify(completion.result) : null,
      completion.error ?? null,
      completion.message ?? null,
      daemonId ?? null,
      desktopClaimToken ?? null,
      ...(runtimeInstanzToken ? [runtimeInstanzToken] : []),
    ],
  );
  // P22-T117 (R4): Modell erst nach bestaetigtem Start an die Laufgeneration binden (spawn/spawn_batch, auch Namensstarts). Wirft nie.
  const row = (upd.rows[0] ?? null) as { project: string; action: string; args: Record<string, unknown>; target_identity_id: string | null } | null;
  if (row && completion.status === 'done' && (row.action === 'spawn' || row.action === 'spawn_batch')) {
    try {
      await (await import('./plattform-agent-modellwechsel.js')).merkeAusweisModellNachStart({ id, project: row.project, action: row.action,
        args: row.args ?? {}, target_identity_id: row.target_identity_id ?? null, result: completion.result ?? null });
    } catch { /* Zusatzinformation, nie ein Abschlussfehler */ }
  }
  if (!row) return false;
  if (row.action==='spawn' && typeof row.args.runtime_share_uebergabe_id==='string') {
    await pool.query(`UPDATE runtime_instanz_share_uebergaben SET status=$2
      WHERE start_job_id=$1 AND status='eingereiht'`,[id,completion.status==='done' && completion.result?.success!==false ? 'fertig' : 'fehlgeschlagen']);
  }
  if (row.action==='spawn' && completion.status==='done' && completion.result?.success!==false &&
      row.target_identity_id && typeof row.args.runtime_instanz_id==='string') {
    await pool.query(`UPDATE agent_identitaeten SET startrezept=jsonb_set(COALESCE(startrezept,'{}'::jsonb),
      '{runtime_instanz}',$2::jsonb,true) WHERE id=$1`,[row.target_identity_id,JSON.stringify({
      id:row.args.runtime_instanz_id,generation:row.args.runtime_instanz_generation,runtime:row.args.target_runtime,
      share_revision:row.args.runtime_share_revision ?? null,
    })]);
  }
  await pool.query(`SELECT pg_notify($1, $2)`, [doneChannelForJob(id), completion.status]);
  return true;
}

/**
 * REST-API-Seite: blockiert bis terminal status oder timeout.
 */
export async function waitForSpecialistJob(
  id: string,
  timeoutMs: number = 60_000,
): Promise<SpecialistJobResult> {
  const pool = getPool();
  const client = await pool.connect();
  const channel = doneChannelForJob(id);
  let notificationHandler: ((msg: { channel: string; payload?: string }) => void) | null = null;
  let timer: NodeJS.Timeout | null = null;

  const fetchFinal = async (): Promise<SpecialistJobResult> => {
    const r = await pool.query<SpecialistJobRow>(`SELECT * FROM specialist_jobs WHERE id = $1`, [id]);
    if (r.rows.length === 0) throw new Error(`Specialist-Job ${id} nicht gefunden`);
    return formatResult(r.rows[0]);
  };

  try {
    await client.query(`LISTEN "${channel}"`);

    const initial = await client.query<SpecialistJobRow>(
      `SELECT * FROM specialist_jobs WHERE id = $1`,
      [id],
    );
    if (initial.rows.length === 0) throw new Error(`Specialist-Job ${id} nicht gefunden`);
    if (TERMINAL_STATUSES.includes(initial.rows[0].status)) {
      return formatResult(initial.rows[0]);
    }

    return await new Promise<SpecialistJobResult>((resolve, reject) => {
      timer = setTimeout(() => {
        if (notificationHandler) {
          client.removeListener('notification', notificationHandler);
          notificationHandler = null;
        }
        fetchFinal().then(resolve).catch(reject);
      }, timeoutMs);

      notificationHandler = (msg) => {
        if (msg.channel !== channel) return;
        if (timer) { clearTimeout(timer); timer = null; }
        if (notificationHandler) {
          client.removeListener('notification', notificationHandler);
          notificationHandler = null;
        }
        fetchFinal().then(resolve).catch(reject);
      };
      client.on('notification', notificationHandler);
    });
  } finally {
    if (timer) clearTimeout(timer);
    if (notificationHandler) client.removeListener('notification', notificationHandler);
    try { await client.query(`UNLISTEN "${channel}"`); } catch { /* best effort */ }
    client.release();
  }
}

/**
 * Setzt alte pending Jobs auf 'rejected' (Default 30s).
 * Verhindert dass Jobs aus inaktiven Projekten spaeter ausgefuehrt werden.
 */
export async function expirePendingSpecialistJobs(maxAgeSec: number = 30): Promise<number> {
  const pool = getPool();
  const res = await pool.query<{ id: string }>(
    `WITH verfallen AS (
       UPDATE specialist_jobs
       SET status='rejected',error=CASE WHEN ${entfernteDesktopCli} THEN 'desktop_cli_entfernt' ELSE 'expired' END,
         message=CASE WHEN ${entfernteDesktopCli} THEN 'Die Gemini CLI wird nicht mehr unterstützt.'
           WHEN ${chatFolgeAuftrag} THEN 'Nachrichtenfolge wurde nicht rechtzeitig abgeholt.'
           ELSE 'Job verworfen — Projekt war laenger als ' || $1::text || 's nicht aktiv. Aktiviere im Tray und sende erneut.' END,
         completed_at=NOW(),updated_at=NOW()
       WHERE status='pending' AND (${entfernteDesktopCli} OR (
         NOT ${dauerhaftWartendeDesktopInstallation}
         AND created_at < NOW() - (CASE
           WHEN action='stop' AND args @> '{"runtime_instanz_widerruf":true}' AND EXISTS (
             SELECT 1 FROM runtime_instanz_spezialistenjobs r WHERE r.job_id=specialist_jobs.id)
             THEN make_interval(secs=>$2)
           WHEN ${chatFolgeAuftrag} THEN ${chatFolgeWartezeit} ELSE $1::integer * interval '1 second' END)))
       RETURNING id,action,args,target_identity_id,status,result,completed_at
     ), chat_folge AS (
       ${bucheChatFolgeAbschluss('verfallen')}
     ) SELECT id FROM verfallen`,
    [maxAgeSec,RUNTIME_INSTANZ_KONTROLLSTOPP_SEKUNDEN],
  );
  for (const row of res.rows) {
    await pool.query(`SELECT pg_notify($1, $2)`, [doneChannelForJob(row.id), 'rejected']);
  }
  return res.rows.length;
}

/** P30-T13: geclaimte Jobs toter Daemons bezogen auf die tatsächliche Claim-ID abschließen. */
export async function findeVerwaisteSpezialistenJobs(): Promise<number> {
  const r = await getPool().query(
    `WITH lebend AS (
       SELECT hostname, daemon_pid
       FROM daemon_host_heartbeats WHERE last_seen > NOW() - interval '30 seconds'
       UNION SELECT hostname, daemon_pid
       FROM daemon_heartbeats WHERE last_seen > NOW() - interval '30 seconds'
     ), verwaist AS (
       SELECT j.id FROM specialist_jobs j
       LEFT JOIN runtime_instanz_spezialistenjobs a ON a.job_id=j.id
       WHERE j.status='running' AND COALESCE(j.claimed_at,j.updated_at) <
         NOW() - (CASE WHEN ${dauerhaftWartendeDesktopInstallation} THEN interval '4 minutes' ELSE interval '2 minutes' END)
         AND (j.claimed_by IS NULL OR j.claimed_by ~ '^daemon-.+-[0-9]+$')
         AND CASE WHEN a.job_id IS NULL THEN NOT EXISTS (SELECT 1 FROM lebend l
           WHERE 'daemon-' || l.hostname = regexp_replace(j.claimed_by,'-[0-9]+$','')
             AND (l.daemon_pid IS NULL OR 'daemon-' || l.hostname || '-' || l.daemon_pid = j.claimed_by))
         ELSE NOT EXISTS (
           SELECT 1 FROM runtime_instanz_daemon_zugaenge z
           JOIN runtime_container_instanzen i ON i.id=z.instanz_id AND i.generation=z.generation
           JOIN auth_tokens t ON t.token_hash=z.token_hash AND t.kind='service' AND t.account_id=i.besitzer
             AND t.scope='runtime-daemon:'||z.runtime||':instanz:'||z.instanz_id||':'||z.generation||':'||i.knoten_id
           WHERE z.instanz_id=a.instanz_id AND z.generation=a.generation AND z.token_hash=a.claim_token_hash
             AND z.runtime=j.args->>'target_runtime' AND z.daemon_id=j.claimed_by
             AND z.zuletzt_gesehen>statement_timestamp()-make_interval(secs=>$1)
             AND (t.expires_at IS NULL OR t.expires_at>statement_timestamp())
         ) END
       ORDER BY j.claimed_at NULLS FIRST, j.id
       LIMIT 100 FOR UPDATE OF j SKIP LOCKED
     ), fehlgeschlagen AS (
       UPDATE specialist_jobs j SET status='failed', error='daemon_nicht_mehr_aktiv',
         message='Der claimende Daemon meldet sich nicht mehr; die letzte Ausführung ist unbestätigt.',
         completed_at=NOW(), updated_at=NOW()
       FROM verwaist v WHERE j.id=v.id AND j.status='running'
       RETURNING j.id,j.action,j.args,j.target_identity_id,j.status,j.result,j.completed_at
     ), chat_folge AS (
       ${bucheChatFolgeAbschluss('fehlgeschlagen')}
     )
     SELECT pg_notify('specialist_job_done_' || replace(id::text,'-','_'),'failed') FROM fehlgeschlagen`,
    [RUNTIME_INSTANZ_DAEMON_FRISCHE_SEKUNDEN],
  );
  return r.rowCount ?? 0;
}

let letzterSpezialistenReap = 0;
export async function pruefeVerwaisteSpezialistenJobs(): Promise<void> {
  const jetzt = Date.now();
  if (jetzt - letzterSpezialistenReap < 30_000) return;
  letzterSpezialistenReap = jetzt;
  try { await findeVerwaisteSpezialistenJobs(); }
  catch (err) { logReaperFehler('[specialist-queue] Reaper:', (err as Error).message); }
}

/**
 * P22-T144 (Befund thought 8ec16245): Zustell-Jobs einer Identitaet, die ein abgeloester Daemon desselben Hosts geclaimt hat und
 * nie abschliessen wird (Daemon-Neustart waehrend der Uebergabe), auf failed 'daemon_neugestartet' setzen und den Wartenden
 * wecken. Sonst haelt waitForSpecialistJob die Identitaet bis zur Turnfrist fest (Vorfall: 10 min). Rueckgabe: Job-IDs.
 */
export async function gibVerwaisteZustellJobsFrei(identityId: string, host: string, daemonId: string): Promise<string[]> {
  const pool = getPool();
  const res = await pool.query<{ id: string }>(
    `WITH fehlgeschlagen AS (
       UPDATE specialist_jobs
       SET status='failed',error='daemon_neugestartet',
         message='Zustell-Job eines abgeloesten Daemons freigegeben (P22-T144)',
         completed_at=NOW(),updated_at=NOW()
       WHERE action='zustellen' AND status='running'
         AND args->>'identity_id'=$1 AND args->>'target_hostname'=$2 AND claimed_by IS DISTINCT FROM $3
       RETURNING id,action,args,target_identity_id,status,result,completed_at
     ), chat_folge AS (
       ${bucheChatFolgeAbschluss('fehlgeschlagen')}
     ) SELECT id FROM fehlgeschlagen`,
    [identityId, host, daemonId],
  );
  for (const row of res.rows) {
    await pool.query(`SELECT pg_notify($1, $2)`, [doneChannelForJob(row.id), 'failed']);
  }
  return res.rows.map((r) => r.id);
}
