/**
 * MODUL: specialist-job-worker.ts
 * ZWECK: PostgreSQL LISTEN-basierter Worker fuer Specialist-Jobs.
 *        Lauscht auf 'specialist_job_created', claimed Jobs fuer aktive Projekte
 *        und ruft die entsprechenden Specialist-Tools (spawn, stop, purge, ...)
 *        lokal auf — wo Claude-CLI + Projekt-FS verfuegbar sind.
 *
 * INTEGRATION: Wird von main.ts nach startAllEnabled() gestartet.
 *
 * SPEZIALISTEN-TOOLS sind in @synapse/mcp-server, NICHT in @synapse/core.
 * Wir importieren via dynamic import um Circular-Dep zu vermeiden.
 */

import type { ExecFileException } from 'node:child_process'
import { installiereAgentStartQuelle } from './agent-start-api.js'
import { istRuntimeForkFehler, leseRuntimePids, mitRuntimePidReserve, runtimePidsErschoepft } from './runtime-pids.js'
import os from 'node:os'
import { env as workerEnv } from 'node:process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  getPool,
  verbindeListenClient,
  lokalerProjektpfad,
  reapLokaleWrapper,
  claimPendingSpecialistJob,
  completeSpecialistJob,
  expirePendingSpecialistJobs,
  registriereWorker,
  workerPausiert,
  meldeWorkerArbeit,
  pruefeWrapperProzess,
  CLI_CONTAINER_STANDARD,
  pruefeProjektShareMount,
  runtimeProjektPfad,
  leseHeartbeatBeimSpawn,
  type SpecialistJobRow,
  type SpecialistJobCompletion,
} from '@synapse/core'
// P9-T27: optionaler API-Weg (daemon_jobs_weg=api) statt PG LISTEN/SQL
import {
  daemonJobsWeg,
  pruefeApiWeg,
  holeSpecialistJobsApi,
  meldeSpecialistAbschlussApi,
  specialistExpireApi,
  wrapperKandidatenApi,
  wrapperAbgestuerztApi,
  schlafe,
  DAEMON_JOBS_POLL_S,
  DAEMON_API_ID,
  type SpecialistApiJob,
} from './daemon-jobs-api.js'
// P9-T27 Welle 2: PG-Schritte der Spezialisten-Tools ueber die API
import { installiereSpezialistenApiWeg } from './spezialisten-datenweg-api.js'

// P22-T6: dieselbe ID wie der API-Weg (DAEMON_API_ID); am PC identisch mit daemon-<os.hostname>-<pid>, im Runtime-Profil
// daemon-<container_name>-<pid> (Bindung des Runtime-Zugangs, w2 28066).
const DAEMON_ID = DAEMON_API_ID

/**
 * Schreibt den Rotations-Marker, den der Wrapper im Heartbeat prueft
 * (agents/src/wrapper.ts RESPAWN_MARKER_PATH). Gebraucht fuer den REST-Weg von
 * trigger_respawn: dort laeuft core im API-Container, und nur der Daemon sitzt
 * auf dem Rechner des Wrappers. Liefert den geschriebenen Pfad.
 */
export function schreibeRotationsMarker(name: string, verzeichnis = '/tmp', identityId?: string): string {
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(name) || name.includes('..')) {
    throw new Error(`Ungueltiger Spezialisten-Name fuer den Rotations-Marker: "${name}"`)
  }
  if (identityId !== undefined && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(identityId)) {
    throw new Error('Ungueltige Identitaet fuer den Rotations-Marker')
  }
  const pfad = join(verzeichnis, identityId ? `.specialist-rotate-identity-${identityId}` : `.specialist-rotate-pending-${name}`)
  writeFileSync(pfad, `${new Date().toISOString()}\n`, 'utf8')
  return pfad
}

export interface SpecialistJobWorkerHandle {
  stop: () => Promise<void>
}

/**
 * Startet LISTEN-Loop fuer Specialist-Jobs.
 *
 * @param getActiveProjects  Liefert aktuelle Liste aktiver Projektnamen.
 */
export async function startSpecialistJobWorker(
  getActiveProjects: () => string[],
): Promise<SpecialistJobWorkerHandle> {
  await installiereAgentStartQuelle()
  // P9-T27: Schalter daemon_jobs_weg — 'api' holt/meldet Jobs ueber die Synapse-API statt PG LISTEN/SQL.
  if (daemonJobsWeg() === 'api') return startSpecialistJobWorkerApi(getActiveProjects)
  const pool = getPool()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let listenClient: any = null
  let safetyInterval: ReturnType<typeof setInterval> | null = null
  let stopped = false
  let reaperLaeuft = false

  listenClient = await verbindeListenClient()
  spezialistGestoppt = false
  await listenClient.query('LISTEN specialist_job_created')

  listenClient.on('notification', (msg: { channel: string; payload?: string }) => {
    if (msg.channel !== 'specialist_job_created' || !msg.payload) return
    const colonIdx = msg.payload.indexOf(':')
    if (colonIdx === -1) return
    const project = msg.payload.slice(0, colonIdx)

    if (!getActiveProjects().includes(project)) return

    void processJob(project).catch((err: unknown) => {
      console.error(`[specialist-worker] processJob(${project}) Fehler:`, (err as Error).message)
    })
  })

  listenClient.on('error', (err: Error) => {
    if (!stopped) console.error('[specialist-worker] LISTEN-Client Fehler:', err.message)
  })

  // Safety-Net alle 10s
  // P15-T12: pausierbar ueber intern(worker_pausieren, worker specialist_jobs, prozess daemon)
  registriereWorker({
    name: 'specialist_jobs',
    beschreibung: 'Specialist-Jobs aus der Queue claimen und ausfuehren',
    durchlauf: async () => {
      const projekte = getActiveProjects()
      for (const project of projekte) await processJob(project)
      return { projekte: projekte.length }
    },
  })

  safetyInterval = setInterval(() => {
    if (stopped) return
    if (!reaperLaeuft && !workerPausiert('specialist_jobs')) {
      reaperLaeuft = true
      void reapLokaleWrapper(getActiveProjects()).catch(err => {
        console.error('[specialist-worker] Reaper:', err.message)
      }).finally(() => { reaperLaeuft = false })
    }
    // P15-T12: waehrend einer Pause nichts verfallen lassen — die Jobs warten nur.
    if (!workerPausiert('specialist_jobs')) {
      void expirePendingSpecialistJobs(30).catch((err: unknown) => {
        console.error(`[specialist-worker] expirePendingSpecialistJobs Fehler:`, (err as Error).message)
      })
    }
    for (const project of getActiveProjects()) {
      void processJob(project).catch((err: unknown) => {
        console.error(`[specialist-worker] safety-net processJob(${project}) Fehler:`, (err as Error).message)
      })
    }
  }, 10_000)

  // Startup-Catchup
  for (const project of getActiveProjects()) {
    void processJob(project).catch((err: unknown) => {
      console.error(`[specialist-worker] startup catchup processJob(${project}) Fehler:`, (err as Error).message)
    })
  }

  console.error(`[specialist-worker] gestartet als ${DAEMON_ID}`)

  const stop = async (): Promise<void> => {
    stopped = true
    spezialistGestoppt = true
    if (safetyInterval !== null) {
      clearInterval(safetyInterval)
      safetyInterval = null
    }
    if (listenClient !== null) {
      try { await listenClient.query('UNLISTEN *') } catch { /* ignore */ }
      try { await listenClient.end() } catch { /* ignore */ }
      listenClient = null
    }
    console.error('[specialist-worker] gestoppt.')
  }

  return { stop }
}

// ── Job-Verarbeitung ──────────────────────────────────────────────────────────

/** V1 (codex 0284cf42 F1): PG-Weg der Spezialisten. Ab dem Stopp kein Claim und kein Dispatch; ein spaet vergebener Job wird ehrlich als daemon_stopp abgeschlossen. */
let spezialistGestoppt = false

type SpecialistRuntimeJob = SpecialistJobRow & { runtime_pids_hierarchie?: true };

function specialistAbschluss(job: SpecialistRuntimeJob, result: Record<string, unknown>): SpecialistJobCompletion {
  if (job.runtime_pids_hierarchie === true && job.action === 'spawn' && result.success === false
    && (result.error === 'runtime_pids_erschoepft' || result.error === 'runtime_pid_reserve_fehlt' || result.error === 'runtime_pid_status_unbekannt')) {
    return { status: 'failed', error: result.error, message: typeof result.message === 'string' ? result.message : result.error, result };
  }
  return { status: 'done', result };
}

async function processJob(project: string): Promise<void> {
  // P15-T12: pausiert -> nicht claimen, der Job bleibt pending.
  if (workerPausiert('specialist_jobs')) return
  if (spezialistGestoppt) return // V1: nach dem Stopp nichts mehr holen (auch nicht ueber den manuellen Durchlauf oder das Safety-Net)
  const job = await claimPendingSpecialistJob(project, DAEMON_ID, os.hostname())
  if (!job) return
  const meldeStopp = () => completeSpecialistJob(job.id, { status: 'failed', error: 'daemon_stopp', message: 'nicht gestartet: Der Daemon wird beendet, bitte das Kommando erneut schicken' })
  if (spezialistGestoppt) {
    await meldeStopp()
    return
  }
  meldeWorkerArbeit('specialist_jobs')

  console.error(`[specialist-worker] Job ${job.id} (${project}) gestartet: action=${job.action}`)

  try {
    const runtimeJob: SpecialistRuntimeJob = job
    if (workerEnv.SYNAPSE_RUNTIME_NAME) {
      const { leseRuntimeUeberwachungWerte } = await import('@synapse/core');
      const hierarchie = await leseRuntimeUeberwachungWerte().then((w: { runtime_pids_hierarchie: boolean }) => w.runtime_pids_hierarchie === true, () => false);
      if (hierarchie) runtimeJob.runtime_pids_hierarchie = true;
    }
    // Die Laufzeitoptionen werden asynchron gelesen. Den Stopp direkt vor
    // der Übergabe erneut prüfen, auch wenn der Claim schon bestätigt ist.
    if (spezialistGestoppt) {
      await meldeStopp()
      return
    }
    const result = await dispatchSpecialistAction(runtimeJob)
    const abschluss = specialistAbschluss(runtimeJob, result)
    if (await completeSpecialistJob(job.id, abschluss, DAEMON_ID)) {
      console.error(`[specialist-worker] Job ${job.id} ${abschluss.status}${abschluss.error ? `: ${abschluss.error}` : ''}`)
    }
  } catch (err: unknown) {
    const m = (err as Error).message ?? String(err)
    await completeSpecialistJob(job.id, {
      status: 'failed',
      error: 'specialist_exception',
      message: m,
    })
    console.error(`[specialist-worker] Job ${job.id} failed: ${m}`)
  }
}

/**
 * Ruft die jeweilige Specialist-Tool-Funktion auf basis von job.action.
 * Tools liegen in @synapse/mcp-server — dynamic import damit der Daemon
 * nicht zwingend mcp-server im Build braucht.
 */
import { mitDaemonAuftrag } from './daemon-auftrag.js';
import { holeAgentStartApi } from './agent-start-api.js';
export async function dispatchSpecialistAction(
  job: SpecialistRuntimeJob,
  optionen: { lokalerProjektpfad?: string | null } = {},
): Promise<Record<string, unknown>> {
  // ID-Aufträge überschreiben nur ihren eigenen Datenweg, nie parallele Legacy-Jobs.
  return mitDaemonAuftrag(job, async () => {
    if (!job.target_identity_id) return dispatchSpecialistActionGebunden(job, optionen);
    if (job.action === 'stop' && job.args.runtime_instanz_widerruf === true) {
      if (typeof job.args.name !== 'string' || typeof job.args.runtime_instanz_id !== 'string') {
        throw new Error('runtime_instanz_kontrollstopp_ungueltig');
      }
      const { mitAgentLaufUmgebung } = await import('@synapse/agents');
      const { mitSpezialistenDatenweg } = await import('@synapse/mcp-server/tools');
      const { apiSpezialistenDatenweg } = await import('./spezialisten-datenweg-api.js');
      return mitAgentLaufUmgebung(String(job.args.name), job.project, { SYNAPSE_AGENT_IDENTITY_ID: job.target_identity_id }, () =>
        mitSpezialistenDatenweg(apiSpezialistenDatenweg, () => dispatchSpecialistActionGebunden(job, optionen)));
    }
    // P22-T134: Zustellung an eine interaktive Sitzung mit Mod-Inbox braucht keine Wrapper-Startumgebung (die Pruefung
    // unten gilt gestarteten Agenten; fuer Koordinator-CLI liefert sie eine andere Identitaet).
    if (job.action === 'zustellen') {
      // User 14.12.2026: Sitzung mit cc-send-PID braucht weder Mod noch Wrapper-Startumgebung.
      if (Number.isSafeInteger(Number((job.args as Record<string, unknown>).cc_send_pid))) return dispatchSpecialistActionGebunden(job, optionen);
      const { hatModSitzung } = await import('./mod-inbox.js');
      if (hatModSitzung(job.target_identity_id)) return dispatchSpecialistActionGebunden(job, optionen);
    }
    const agents = await import('@synapse/agents');
    const env = await holeAgentStartApi(String(job.args.name), job.project);
    if (env.SYNAPSE_AGENT_IDENTITY_ID !== job.target_identity_id) throw new Error('daemon_auftrag_startidentitaet_falsch');
    const tools = await import('@synapse/mcp-server/tools');
    const { apiSpezialistenDatenweg, holeModelleApi } = await import('./spezialisten-datenweg-api.js');
    return agents.mitAgentLaufUmgebung(String(job.args.name), job.project, env, () =>
      tools.mitSpezialistenDatenweg(apiSpezialistenDatenweg, () =>
        agents.mitModellQuelle(holeModelleApi, () => dispatchSpecialistActionGebunden(job, optionen))));
  });
}
async function dispatchSpecialistActionGebunden(
  job: SpecialistRuntimeJob,
  /** P9-T27: im API-Weg liefert die API den Projektpfad dieses Hosts mit (sonst PG-Lookup wie bisher). */
  optionen: { lokalerProjektpfad?: string | null } = {},
): Promise<Record<string, unknown>> {
  const args = job.args as Record<string, unknown>
  const tools = await import('@synapse/mcp-server/tools')
  const runtime = !!workerEnv.SYNAPSE_RUNTIME_NAME;
  const pidHierarchie = runtime && job.runtime_pids_hierarchie === true;
  const lesePids = () => leseRuntimePids(undefined, undefined, pidHierarchie);
  const starte = (lauf: () => Promise<Record<string, unknown>>) => runtime ? mitRuntimePidReserve(lauf, lesePids) : lauf()

  switch (job.action) {
    case 'spawn': return starte(async () => {
      // P29-T3: Ein gemeinsamer Job darf nach einer Migration weder auf
      // einem Einzel-Daemon noch über einen PC-Login laufen.
      // P29-T28 C4: neben dem Sammel-Alias 'antigravity' auch je Modell 'agy/<id>' (gleiche Bindungspruefung).
      const agyModell = args.model === 'antigravity' || (typeof args.model === 'string' && /^agy\/[a-z0-9._-]{1,80}$/.test(args.model));
      if (args.cli_id === 'agy' || (agyModell && args.target_runtime)) {
        const {DAEMON_HOST} = await import('./daemon-jobs-api.js');
        if (args.cli_id !== 'agy' || !agyModell || !job.target_identity_id ||
            !args.target_runtime || workerEnv.SYNAPSE_RUNTIME_NAME !== args.target_runtime ||
            DAEMON_HOST !== CLI_CONTAINER_STANDARD || workerEnv.SYNAPSE_RUNTIME_HOST !== CLI_CONTAINER_STANDARD) {
          throw new Error('agy_container_bindung_fehlt');
        }
        // Keine Ausgabe, Profile oder API-Schlüssel an den Diagnoseweg weitergeben.
        const {execFile} = await import('node:child_process');
        const {HOME, PATH, XDG_CONFIG_HOME, XDG_DATA_HOME, XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS} = workerEnv;
        try {
          // C1 (45339): reine Statusprobe, keine Eingabe und keine Diagnoseausgabe im Job.
          await new Promise<void>((ok, fehler) => {
            const probe = execFile('/usr/local/bin/agy', ['login', '--status'], {
              env: {HOME, PATH, XDG_CONFIG_HOME, XDG_DATA_HOME, XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS},
              timeout: 10_000, killSignal: 'SIGKILL', maxBuffer: 16 * 1024, encoding: 'utf8',
            }, (error: ExecFileException | null, _stdout: string, stderr: string) => {
              if (!error) { ok(); return; }
              fehler({ code: error.code, killed: error.killed, pidLimit: istRuntimeForkFehler(error, stderr) });
            });
            probe.stdin?.end();
          });
        } catch (e) {
          const probe = e as {code?: unknown; killed?: boolean; pidLimit?: boolean};
          if (probe.pidLimit || probe.code === 'EAGAIN') return runtimePidsErschoepft(await lesePids());
          if (probe.code === 'ENOENT') throw new Error('agy_binary_fehlt');
          // P35-T28: login --status kann scheitern, waehrend ACP den vorhandenen Login nutzt.
          // Nur die Antwort auf den ACP-Start belegt, ob die Anmeldung fehlt.
          console.warn('[specialist-worker] agy-Statusprobe ohne Ergebnis; ACP-Start entscheidet');
        }
      }
      return (await tools.spawnSpecialistTool(
        String(args.name),
        String(args.model),
        String(args.expertise),
        String(args.task),
        String(args.project),
        String(args.project_path),
        args.cwd ? String(args.cwd) : undefined,
        args.channel ? String(args.channel) : undefined,
        Array.isArray(args.allowed_tools) ? (args.allowed_tools as string[]) : undefined,
        typeof args.keep_alive === 'boolean' ? args.keep_alive : undefined,
        args.effort != null ? String(args.effort) : undefined,
        {
          heartbeat: leseHeartbeatBeimSpawn(args),
          ...(args.cli_id === 'agy' && Array.isArray(args.agy_effort_gesperrte_modelle)
            ? { agyGesperrteModelle: args.agy_effort_gesperrte_modelle.filter((z): z is string => typeof z === 'string') } : {}),
        },
      )) as Record<string, unknown>
    })

    case 'spawn_batch': {
      const specs = Array.isArray(args.specialists) ? (args.specialists as Array<Record<string, unknown>>) : []
      const project = String(args.project)
      const projectPath = String(args.project_path)
      const results: Array<Record<string, unknown>> = []
      const errors: string[] = []
      for (const s of specs) {
        try {
          const r = await starte(async () => (await tools.spawnSpecialistTool(
            String(s.name),
            String(s.model),
            String(s.expertise),
            String(s.task),
            project,
            projectPath,
            s.cwd ? String(s.cwd) : undefined,
            s.channel ? String(s.channel) : undefined,
            Array.isArray(s.allowed_tools) ? (s.allowed_tools as string[]) : undefined,
            typeof s.keep_alive === 'boolean' ? s.keep_alive : undefined,
            s.effort != null ? String(s.effort) : undefined,
            { heartbeat: leseHeartbeatBeimSpawn(s) },
          )) as Record<string, unknown>)
          if (r.success === false && typeof r.error === 'string' && (r.error.startsWith('runtime_pid_') || r.error === 'runtime_pids_erschoepft')) {
            errors.push(`${s.name}: ${String(r.message)}`)
          }
          results.push(r)
        } catch (err) {
          errors.push(`${s.name}: ${err}`)
        }
      }
      return {
        success: errors.length === 0,
        count: results.length,
        results,
        errors: errors.length > 0 ? errors : undefined,
        message: `${results.length}/${specs.length} Spezialisten gestartet`,
      }
    }

    case 'stop': {
      const path = optionen.lokalerProjektpfad !== undefined ? optionen.lokalerProjektpfad : await lokalerProjektpfad(job.project)
      if (!path) throw new Error('Stop: Projektpfad dieses Hosts nicht eindeutig registriert')
      const names = Array.isArray(args.name) ? (args.name as unknown[]).map(String) : [String(args.name)]
      const projectPath = path
      // P22-T71: Runtime-Wechsel des Main stoppt ohne Speicher-Runde (SIGUSR2), mit Frist und nur die erwartete Wrapper-PID.
      const stopOpt = {
        ...(args.ohne_sicherung === true ? { signal: 'SIGUSR2' as const } : {}),
        ...(Number.isSafeInteger(args.frist_ms) ? { frist_ms: Number(args.frist_ms) } : {}),
        ...(Number.isSafeInteger(args.wrapper_pid) ? { erwartete_pid: Number(args.wrapper_pid) } : {}),
      }
      if (names.length === 1) {
        const ergebnis = (await tools.stopSpecialistTool(names[0], projectPath, job.project, stopOpt)) as Record<string, unknown>
        // P22-T71: Stop-Ergebnis im Daemon-Log sichtbar (success + message, z. B. 'Prozesstod UNGEPRUEFT: ... (cwd)').
        const text = (ergebnis as { content?: Array<{ text?: string }> }).content?.[0]?.text ?? ''
        let kurz = text.slice(0, 300)
        try { const v = JSON.parse(text) as { success?: unknown; message?: unknown }; kurz = 'success=' + String(v.success) + ' ' + String(v.message ?? '') } catch { /* Rohtext */ }
        console.error('[specialist-worker] stop ' + names[0] + ' (' + job.project + ', Job ' + job.id + '): ' + kurz)
        if (job.target_identity_id && args.runtime_instanz_widerruf === true) {
          const nachweis = JSON.parse(text) as { success?: boolean; steps?: { prozess_beendet?: boolean } };
          if (nachweis.success !== true || nachweis.steps?.prozess_beendet !== true) {
            throw new Error('runtime_instanz_kontrollstopp_unbestaetigt');
          }
        }
        return ergebnis
      }
      const results: Array<Record<string, unknown>> = []
      const errors: string[] = []
      for (const n of names) {
        try { results.push((await tools.stopSpecialistTool(n, projectPath, job.project)) as Record<string, unknown>) }
        catch (e) { errors.push(`${n}: ${e}`) }
      }
      return { results, count: results.length, errors }
    }

    case 'purge': {
      const names = Array.isArray(args.name) ? (args.name as unknown[]).map(String) : [String(args.name)]
      const projektShare = typeof args.target_runtime === 'string'
      if (projektShare && args.target_runtime !== workerEnv.SYNAPSE_RUNTIME_NAME) throw new Error('purge_runtime_ziel_falsch')
      const projectPath = projektShare ? runtimeProjektPfad(job.project) : String(args.project_path)
      if (projektShare) await pruefeProjektShareMount()
      if (names.length === 1) {
        return (await tools.purgeSpecialistTool(names[0], projectPath, job.project, projektShare)) as Record<string, unknown>
      }
      const results: Array<Record<string, unknown>> = []
      const errors: string[] = []
      for (const n of names) {
        try { results.push((await tools.purgeSpecialistTool(n, projectPath, job.project, projektShare)) as Record<string, unknown>) }
        catch (e) { errors.push(`${n}: ${e}`) }
      }
      return { results, count: results.length, errors }
    }

    case 'wake': {
      const names = Array.isArray(args.name) ? (args.name as unknown[]).map(String) : [String(args.name)]
      const message = String(args.message)
      if (names.length === 1) {
        // P22-T73: Absender fuer den Inbox-Rueckfall (Main-Chat: 'user').
        const absender = typeof args.absender === 'string' && args.absender ? args.absender : undefined
        // P22-T114: Wake-Frist des Aufrufers (Main-Turn bei Schalter main_turn_wake_frist, immer < API-Turnfrist); ungueltig -> 30 s wie bisher.
        const frist = Number(args.wake_frist_ms)
        const wakeFrist = Number.isSafeInteger(frist) && frist >= 1_000 ? Math.min(frist, 60 * 60_000) : undefined
        return (await tools.wakeSpecialistTool(names[0], message, job.project, absender, wakeFrist)) as Record<string, unknown>
      }
      const results: Array<Record<string, unknown>> = []
      const errors: string[] = []
      for (const n of names) {
        try { results.push((await tools.wakeSpecialistTool(n, message, job.project)) as Record<string, unknown>) }
        catch (e) { errors.push(`${n}: ${e}`) }
      }
      return { results, count: results.length, errors }
    }

    case 'update_skill': {
      return (await tools.updateSpecialistSkillTool(
        args.name,
        String(args.project_path),
        args.section as 'regeln' | 'fehler' | 'patterns' | undefined,
        args.skill_action as 'add' | 'remove',
        String(args.content),
        args.file as 'rules' | 'errors' | 'patterns' | 'context' | undefined,
        job.project,
      )) as Record<string, unknown>
    }

    case 'status': {
      // Iter 3: REST-API status verfuegbar machen. Bei name=Array → batch-status
      const names = Array.isArray(args.name) ? (args.name as string[]) : (args.name ? [String(args.name)] : [])
      if (names.length === 0) {
        // Alle Spezialisten
        return (await tools.specialistStatusTool(String(args.project_path))) as Record<string, unknown>
      }
      if (names.length === 1) {
        return (await tools.specialistStatusTool(String(args.project_path), names[0])) as Record<string, unknown>
      }
      const results: Array<Record<string, unknown>> = []
      for (const n of names) {
        results.push((await tools.specialistStatusTool(String(args.project_path), n)) as Record<string, unknown>)
      }
      return { results, count: results.length }
    }

    case 'rotate': {
      // Neustart-Aufforderung aus maybeTriggerRespawn (REST-Weg). Der Korridor-
      // Check ist dort schon bestanden; hier nur noch der Marker.
      const name = String(args.name)
      const identityId = args.target_runtime && typeof args.identity_id === 'string' ? args.identity_id : undefined
      const marker = schreibeRotationsMarker(name, undefined, identityId)
      return { success: true, name, marker, message: `Rotations-Marker fuer "${name}" geschrieben` }
    }

    case 'zustellen': {
      // P22-T6: Nachricht direkt ueber den Wrapper ans Modell (auch bei Heartbeat AUS). Kein Inbox-Rueckfall wie bei wake:
      // die API stellt beschaeftigt/nicht verbunden spaeter erneut zu (Ledger agent_zustellungen).
      const { baueZustellText, zustellSchluessel } = await import('./zustell-text.js')
      const { heartbeatController } = await import('@synapse/agents')
      const name = String(args.name)
      // User 14.12.2026: Wecken per cc-send statt Mod (geht auf allen Systemen). Die Nachricht steht ohnehin als PN in Synapse.
      const ccPid = Number(args.cc_send_pid)
      if (Number.isSafeInteger(ccPid) && ccPid > 1) {
        // Thought 920bf1b2 (User 12.12.): direkt in den Socket der cc-wrap-Sitzung (Vertrag {"text","submit"}), nur Rueckfall das Programm cc-send.
        // User 14.12.2026: kurzer Einzeiler statt des langen Mod-Kopfs.
        const { injiziereCcWrap, kurzText } = await import('./cc-wrap-injektion.js')
        const text = kurzText(args.zustellung as Parameters<typeof kurzText>[0])
        let r = await injiziereCcWrap(ccPid, text)
        if (!r.ok && r.grund === 'socket_fehlt') {
          const { execFile } = await import('node:child_process')
          r = await new Promise<{ ok: boolean; grund: string; meldung: string }>((resolve) => {
            execFile('cc-send', [String(ccPid), text], { timeout: 15_000, env: { ...process.env, CC_SEND_VON: 'synapse' } },
              (err, stdout, stderr) => resolve({ ok: !err, grund: err ? 'cc_send_programm_fehler' : 'cc_send_programm', meldung: String(err ? (stderr || err.message) : stdout).trim().slice(0, 300) }))
          })
        }
        if (r.ok) return { success: true, zugestellt: true, weg: 'cc_send', meldung: r.meldung }
        console.error(`[specialist-worker] cc-send ${ccPid} fehlgeschlagen: ${r.meldung}`)
        if (!heartbeatController.isConnected(name)) return { success: true, zugestellt: false, grund: 'cc_send_fehlgeschlagen', message: r.meldung }
      }
      if (!heartbeatController.isConnected(name)) {
        // P22-T134: interaktive Sitzung ohne Wrapper (Koordinator-CLI, Subagent mit Ausweis) ueber die Mod-Inbox, sonst wie bisher.
        const { zustelleAnMod } = await import('./mod-inbox.js')
        const z = args.zustellung as Parameters<typeof baueZustellText>[0]
        // P22-T144: Erinnerungen der API tragen einen eigenen Schluessel (keine Message-ID).
        const r = await zustelleAnMod(String(args.identity_id ?? ''), zustellSchluessel(z), baueZustellText(z))
        return r ?? { success: true, zugestellt: false, grund: 'nicht_verbunden' }
      }
      try {
        const r = await heartbeatController.sendWake(name, baueZustellText(args.zustellung as Parameters<typeof baueZustellText>[0]))
        // P22-T63: Antwort des Main mitgeben, damit der Verlauf auch Zustell-Zuege vollstaendig fuehrt.
        return { success: true, zugestellt: true, tokens: { input: r.inputTokens, output: r.outputTokens, ...(r.kontextTokens ? { kontext: r.kontextTokens } : {}) }, response: typeof r.content === 'string' ? r.content : null }
      } catch (err) {
        const m = err instanceof Error ? err.message : String(err)
        if (m.includes('Agent is busy')) return { success: true, zugestellt: false, grund: 'beschaeftigt' }
        return { success: false, zugestellt: false, grund: 'fehler', message: m.slice(0, 300) }
      }
    }

    // P22-T116: Debug/Steuerung der Runtime-Agenten (core runtime-agenten-steuerung.ts). Lesend begrenzt, Signal nur nach Bestaetigung.
    case 'log_lesen': {
      const { leseLaufLogs } = await import('./runtime-agenten-debug.js')
      return await leseLaufLogs(String(args.lauf_identity ?? ''), Number(args.max_bytes))
    }
    case 'prozesse': {
      const { leseProzessliste } = await import('./runtime-agenten-debug.js')
      return await leseProzessliste(Number(args.ab_pid ?? 0), Number(args.max ?? 0), pidHierarchie)
    }
    case 'prozess_signal': {
      const { sendeProzessSignal } = await import('./runtime-agenten-debug.js')
      return await sendeProzessSignal(Number(args.pid), String(args.signal ?? 'SIGTERM'),
        args.erwartet_start_ticks !== undefined ? { start_ticks: args.erwartet_start_ticks, kommando: args.erwartet_kommando } : undefined)
    }

    default:
      throw new Error(`Unbekannte Specialist-Action: ${job.action}`)
  }
}

// ── P9-T27: API-Weg ───────────────────────────────────────────────────────────

/**
 * Spezialisten-Worker ueber die Synapse-API (daemon_jobs_weg=api). Gleiches Verhalten wie der PG-Weg:
 * Claim nur fuer aktive Projekte und diesen Host (target_hostname), Jobs juenger als 30 s, Verfall
 * nach 30 s, Wrapper-Reaper (Datenteil ueber die API, Prozesspruefung /proc lokal), Pause ueber
 * intern(worker_pausieren, worker specialist_jobs). dispatchSpecialistAction bleibt unveraendert;
 * den Projektpfad fuer stop liefert die API mit.
 * Welle 2: die PG-Schritte der Spezialisten-Tools (spawn/stop/purge/wake in @synapse/mcp-server) und die
 * Modell-Registry laufen ueber die API (spezialisten-datenweg-api.ts); neu gestartete Wrapper bekommen
 * SYNAPSE_WRAPPER_TRANSPORT=api + API-Zugang.
 */
async function startSpecialistJobWorkerApi(getActiveProjects: () => string[]): Promise<SpecialistJobWorkerHandle> {
  pruefeApiWeg()
  await installiereSpezialistenApiWeg()
  let stopped = false
  let laufend: AbortController | null = null
  let reaperLaeuft = false

  const bearbeite = async (job: SpecialistApiJob): Promise<void> => {
    meldeWorkerArbeit('specialist_jobs')
    console.error(`[specialist-worker] Job ${job.id} (${job.project}) gestartet: action=${job.action}`)
    let abschluss: SpecialistJobCompletion
    try {
      const result = await dispatchSpecialistAction(job, { lokalerProjektpfad: job.lokaler_projektpfad ?? null })
      abschluss = { status: 'done', result }
    } catch (err: unknown) {
      const m = (err as Error).message ?? String(err)
      abschluss = { status: 'failed', error: 'specialist_exception', message: m }
    }
    for (let versuch = 1; versuch <= 3; versuch++) {
      try {
        await meldeSpecialistAbschlussApi(job.id, DAEMON_ID, abschluss)
        console.error(`[specialist-worker] Job ${job.id} ${abschluss.status}${abschluss.message ? `: ${abschluss.message}` : ''}`)
        return
      } catch (err) {
        console.error(`[specialist-worker] Abschluss ${job.id}, Versuch ${versuch} fehlgeschlagen:`, (err as Error).message)
        if (versuch < 3) await schlafe(1_000 * versuch)
      }
    }
  }

  // V1 (ahorn 38865): nach dem Stopp keinen Job holen und eine spaet ankommende Antwort nicht starten, sondern sofort ehrlich als nicht gestartet abschliessen (Grund daemon_stopp).
  const meldeNichtGestartet = async (job: SpecialistApiJob): Promise<void> => {
    console.error(`[specialist-worker] Job ${job.id} nicht gestartet: der Daemon wird beendet`)
    try {
      await meldeSpecialistAbschlussApi(job.id, DAEMON_ID, { status: 'failed', error: 'daemon_stopp', message: 'nicht gestartet: Der Daemon wird beendet, bitte das Kommando erneut schicken' })
    } catch (err) {
      console.error(`[specialist-worker] Abschluss ${job.id} (nicht gestartet) fehlgeschlagen:`, (err as Error).message)
    }
  }

  const abruf = async (warteS: number, signal?: AbortSignal): Promise<number> => {
    if (stopped) return 0
    if (workerPausiert('specialist_jobs')) return 0
    const projekte = getActiveProjects()
    if (projekte.length === 0) return 0
    const jobs = await holeSpecialistJobsApi({ daemonId: DAEMON_ID, projekte, warteS, signal })
    if (stopped) {
      for (const job of jobs) void meldeNichtGestartet(job)
      return 0
    }
    for (const job of jobs) {
      void bearbeite(job).catch((err: unknown) => {
        console.error(`[specialist-worker] Job ${job.id} Fehler:`, (err as Error).message)
      })
    }
    return jobs.length
  }

  registriereWorker({
    name: 'specialist_jobs',
    beschreibung: 'Specialist-Jobs ueber die Synapse-API holen und ausfuehren',
    durchlauf: async () => ({ projekte: getActiveProjects().length, jobs: await abruf(0), weg: 'api' }),
  })

  /** reapLokaleWrapper im API-Weg: Kandidaten von der API, Prozesspruefung lokal, CAS-Update per API. */
  const reaper = async (): Promise<number> => {
    let anzahl = 0
    for (const k of await wrapperKandidatenApi(DAEMON_ID, getActiveProjects())) {
      if ((await pruefeWrapperProzess(Number(k.wrapper_pid), k.agent_name, k.project, k.path, k.identity_id)).zustand !== 'tot') continue
      anzahl += await wrapperAbgestuerztApi(DAEMON_ID, k)
    }
    return anzahl
  }

  const safetyInterval = setInterval(() => {
    if (stopped) return
    if (!reaperLaeuft && !workerPausiert('specialist_jobs')) {
      reaperLaeuft = true
      void reaper().catch((err: unknown) => {
        console.error('[specialist-worker] Reaper (API):', (err as Error).message)
      }).finally(() => { reaperLaeuft = false })
    }
    // P15-T12: waehrend einer Pause nichts verfallen lassen — die Jobs warten nur.
    if (!workerPausiert('specialist_jobs')) {
      void specialistExpireApi(DAEMON_ID, 30).catch((err: unknown) => {
        console.error('[specialist-worker] expire (API) Fehler:', (err as Error).message)
      })
    }
  }, 10_000)

  void (async () => {
    let fehlerZyklen = 0
    let fehlerGemeldet = false
    while (!stopped) {
      try {
        if (workerPausiert('specialist_jobs') || getActiveProjects().length === 0) { await schlafe(2_000); continue }
        laufend = new AbortController()
        await abruf(DAEMON_JOBS_POLL_S, laufend.signal)
        laufend = null
        if (fehlerGemeldet) { console.error('[specialist-worker] API wieder erreichbar'); fehlerGemeldet = false }
        fehlerZyklen = 0
      } catch (err) {
        laufend = null
        if (stopped) break
        fehlerZyklen = Math.min(fehlerZyklen + 1, 30)
        if (!fehlerGemeldet) {
          console.error(`[specialist-worker] API nicht erreichbar (${(err as Error).message}) — neuer Versuch mit Backoff bis 30 s`)
          fehlerGemeldet = true
        }
        await schlafe(1_000 * fehlerZyklen)
      }
    }
  })()

  console.error(`[specialist-worker] gestartet als ${DAEMON_ID} (Weg: API)`)

  return {
    stop: async (): Promise<void> => {
      stopped = true
      clearInterval(safetyInterval)
      laufend?.abort()
      console.error('[specialist-worker] gestoppt.')
    },
  }
}
