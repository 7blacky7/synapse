/**
 * MODUL: Shell-Queue (PostgreSQL-backed)
 * ZWECK: Queue-Service fuer REST-API ↔ FileWatcher-Daemon Shell-Exec.
 *        Jobs werden in `shell_jobs` eingereiht; PG LISTEN/NOTIFY pusht neue Jobs
 *        an den Daemon. Der Daemon claimt per SELECT FOR UPDATE SKIP LOCKED und
 *        schreibt das Ergebnis zurueck, begleitet von pg_notify('shell_job_done_<id>').
 *
 * API:
 *   - enqueueShellJob(args)       → { id, stream_id }
 *   - claimPendingShellJob(...)   → ShellJobRow | null
 *   - completeShellJob(id, res)   → void (inkl. Notify)
 *   - waitForShellJob(id, ms)     → ShellJobResult (blockiert bis done/timeout)
 *
 * NEBENEFFEKTE:
 *   - PostgreSQL: INSERT/UPDATE auf shell_jobs
 *   - PG NOTIFY: Channels `shell_job_created` (statisch) und `shell_job_done_<id>`
 *     (id mit `-` → `_` fuer LISTEN-Identifier-Kompatibilitaet)
 */

import { aktuelleAgentIdentityId, loeseAgentZiel, aktuellerAgentAufruf } from './agent-bezug.js';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { bindeTeilprojektFreigabeAnJob, pruefeTeilprojektVertrag, TeilprojektFreigabeFehler, type TeilprojektAkteur } from './teilprojekt-freigabe.js';
import { leseProfilProduktSchalter } from './agent-profil-schalter.js';
import { shellJobAnzeige, shellHistoryAnzeige, type ShellJobAnzeige } from './shell-job-anzeige.js';
import {pruefeShellEinreihung,type ShellJobSicherung}from'./shell-einreihung-sicherung.js';
import {aktuelleShellDemaskierung,type ShellBestaetigungEingabe,type ShellDemaskierung}from'./shell-rueckfrage.js';
import {trageShellDemaskierungEin}from'./shell-demaskierung.js';
import type{ShellBestaetigung,ShellSicherungsAntwort}from'./shell-start-sicherung.js';
import type{SicherungsShell}from'./shell-sicherung-parser.js';
import {maskiereShellAntwort,maskiereShellVorSpeichern} from './shell-maske.js';
import { getPool } from '../db/index.js';
import { istTeilbar, execKeyFuer } from './shell-teilbar.js';
import { daemonProjektZiel } from './daemon-zielhost.js';
import { accountsErzwungen } from './auth-account.js';
import {
  CHANNEL_NOTIFY_KANAL, pruefeUnterbrechung, unterbrechungsMeldung,
  type ChannelUnterbrechung,
} from './shell-channel-unterbrechung.js';

import {logStromSchalter,pruefeLogStromName,gleicheLogStromAbschlussAn} from './shell-log-strom.js';
// P22-T243 (+P22-T208): volle Ausgabe in Teilen, gedeckelte Abrufe (Schalter shell_ausgabe_voll).
import {shellAusgabeSchalter,speichereShellAusgabeText,schliesseShellAusgabeAb,istShellAusgabeMeta,leseShellAusgabeBereich,sucheShellAusgabe,shellAusgabeAnzeige,type ShellAusgabeAbschlussMeta,type ShellLogBereich,type ShellLogSuche,type ShellLogSucheOptionen} from './shell-ausgabe.js';

export const TEILPROJEKT_JOB_BEFEHL = 'synapse-teilprojekt holen';

export interface EnqueueArgs {
  log_strom?: string;
  /** Nur aus geprüftem Serverkontext, nie aus ungeprüften Tool-Argumenten. */
  teilprojekt?: { freigabeId: string; akteur: TeilprojektAkteur };
  bestaetigt?:ShellBestaetigung|null;
  /** P10-T73: Rueckfrage-Bestaetigung des aufrufenden Agenten (Pruefung beim Daemon). */
  bestaetigung?:ShellBestaetigungEingabe;
  shell?:SicherungsShell;
  project: string;
  command: string;
  cwd_relative?: string;
  hostname?: string;
  heartbeatPruefen?: boolean;
  timeout_ms?: number;
  tail_lines?: number;
  /** Echte Attribution: welcher Agent den Job abgesetzt hat (NULL = unbekannt). */
  agent_id?: string | null;
  /** SH-4: Ziel des Laufs — gehoert in den Schluessel, Container != Daemon. */
  target?: string | null;
  workspace?: string | null;
  /** SH-4: erzwingt einen eigenen Lauf, auch wenn derselbe Befehl schon laeuft. */
  force?: boolean;
}

export interface ShellJobRow {
  log_strom?: string | null;
  sicherung?:ShellJobSicherung|null;
  id: string;
  project: string;
  target_hostname?: string | null;
  teilprojekt_freigabe_id?: string | null;
  agent_id: string | null;
  owner_identity_id?: string | null;
  cancelled_by_identity_id?: string | null;
  command: string;
  cwd_relative: string | null;
  timeout_ms: number;
  tail_lines: number;
  status: 'pending' | 'running' | 'done' | 'failed' | 'rejected' | 'timeout';
  exit_code: number | null;
  tail: string[] | null;
  output: string | null;
  output_truncated: boolean | null;
  error: string | null;
  message: string | null;
  stream_id: string | null;
  claimed_by: string | null;
  claimed_at: Date | null;
  completed_at: Date | null;
  /** SH-2: wer den Job abgebrochen hat (NULL = nicht abgebrochen). */
  cancelled_by: string | null;
  cancelled_at: Date | null;
  /** P22-T243: Summen der Teile in shell_stream_chunks (NULL = keine Teile; BIGINT kommt als Text). */
  ausgabe_teile?: number | null;
  ausgabe_bytes?: string | null;
  ausgabe_zeilen?: string | null;
  ausgabe_offen?: boolean | null;
  ausgabe_ausgelassen_bytes?: string | null;
  ausgabe_stand?: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface ShellJobCompletion {
  maskiert?: number;
  status: 'done' | 'failed' | 'rejected' | 'timeout';
  exit_code?: number;
  tail?: string[];
  /** Maschinen-Code: project_inactive, unknown_project, cwd_outside_project, ... */
  error?: string;
  /** Human-lesbare Erklaerung mit Handlungs-Anweisung — fuer Web-KI-Connectors. */
  message?: string;
  /** Voller stdout+stderr-Output. Wird gecappt auf MAX_OUTPUT_BYTES. */
  output?: string;
  /** P9-T33: Ausgabe lokal/bei Uebertragung unvollstaendig, auch unterhalb des Groessencaps. */
  output_truncated?: boolean;
  /** P22-T243: der Daemon hat die volle Ausgabe schon in Teilen abgelegt (output fehlt dann oder ist nur die Rohausgabe). */
  ausgabe?: ShellAusgabeAbschlussMeta;
  /** Nur Recovery: spaetes Nachtragen darf bereits terminale Ergebnisse nie ueberschreiben. */
  nur_laufend?: boolean;
  /** P10-T73: bestaetigt demaskiert -> output/tail unmaskiert speichern und in shell_demaskierungen vormerken. */
  demaskierung?: ShellDemaskierung;
}

export interface ShellJobResult extends Partial<ShellSicherungsAntwort> {
  maskiert?: number;
  id: string;
  /**
   * 'running_background' ist KEIN gespeicherter Job-Status, sondern eine reine
   * Antwort an den Aufrufer: der Job laeuft weiter, in der DB steht 'running'.
   * Bewusst kein DB-Enum-Wert — das spart eine Migration und haelt den
   * Lebenszyklus in der Tabelle unveraendert.
   */
  status: ShellJobRow['status'] | 'running_background';
  exit_code?: number;
  tail?: string[];
  error?: string;
  message?: string;
  stream_id?: string;
  /**
   * Gesetzt, wenn eine neue Channel-Nachricht das Warten beendet hat (Task b5b5304a).
   * status ist dann 'running': der Job laeuft weiter, nur die Antwort kam frueher.
   */
  unterbrochen_durch?: ChannelUnterbrechung;
}

/**
 * Wartefrist der REST-Seite = Abloesegrenze. Laeuft der Job laenger, kehrt der
 * Tool-Call mit 'running_background' zurueck; der Prozess laeuft unbeirrt weiter.
 */
export const DETACH_AFTER_MS = 20_000;

/** Harte Obergrenze je Job (User-Entscheidung 08.08.2026). */
export const HARD_LIMIT_MS = 3 * 60 * 60 * 1000;

/** Max bytes die wir in shell_jobs.output speichern. Groesseres wird truncated. */
export const MAX_OUTPUT_BYTES = 1_000_000;

/**
 * Mapped eine Job-UUID auf einen LISTEN-kompatiblen Channel-Namen.
 * PG-Channel-Identifier duerfen keine Bindestriche enthalten.
 */
function doneChannelForJob(id: string): string {
  return `shell_job_done_${id.replace(/-/g, '_')}`;
}

async function formatResult(row: ShellJobRow): Promise<ShellJobResult> {
  return maskiereShellAntwort(row.project,{
    id: row.id,
    ...(row.sicherung?.antwort??{}),
    status: row.status,
    exit_code: row.exit_code ?? undefined,
    tail: row.tail ?? undefined,
    error: row.error ?? undefined,
    message: row.message ?? undefined,
    stream_id: row.stream_id ?? undefined,
    ...(row.message?.match(/maskiert:\s*(\d+) Werte/)?{maskiert:Number(row.message.match(/maskiert:\s*(\d+) Werte/)![1])}:{}),
  });
}

const TERMINAL_STATUSES: ShellJobRow['status'][] = ['done', 'failed', 'rejected', 'timeout'];

/**
 * SH-5: Wie lange ein gruenes Ergebnis hoechstens wiederverwendet wird.
 *
 * Die Aenderungspruefung allein wuerde reichen — aber der indexierte Dateistand
 * hinkt dem Dateisystem um Sekunden hinterher, und je aelter ein Ergebnis ist,
 * desto mehr Gelegenheit gab es fuer etwas, das der Index nicht sieht
 * (Netzlaufwerk, Nebenprozess, externes Werkzeug). Die Frist deckelt den Schaden.
 */
const WIEDERVERWENDUNG_MAX_MIN = 30;

/**
 * Stand des zuletzt indexierten Dateiinhalts eines Projekts.
 *
 * BEWUSST code_files UND NICHT tool_calls: Der Aktivitaets-Store sieht nur
 * Synapse-Tools. Speichert der User im Editor, oder schreibt ein Agent per shell
 * (sed -i, git checkout), steht davon nichts drin — ein Ergebnis waere dann
 * faelschlich "noch gueltig", waehrend der Build laengst veraltet ist. Der
 * FileWatcher dagegen sieht jede Schreiboperation im Projektbaum.
 */
// ⚠️ NUR ZUM PRUEFEN, OB ES UEBERHAUPT EINEN STAND GIBT — der Rueckgabewert taugt
// NICHT zum Speichern oder Vergleichen: ein JS-Date verliert die Mikrosekunden der
// Spalte. Wer den Stand braucht, vergleicht ihn in SQL gegen code_files.
export async function aktuellerDateistand(project: string): Promise<Date | null> {
  const { rows } = await getPool().query<{ stand: Date | null }>(
    `SELECT MAX(updated_at) AS stand FROM code_files
     WHERE project = $1 AND deleted_at IS NULL`,
    [project],
  );
  return rows[0]?.stand ?? null;
}

/**
 * Reiht einen Shell-Job ein. Der NOTIFY auf `shell_job_created` passiert
 * automatisch via Trigger `trg_shell_jobs_notify`.
 */
export async function enqueueShellJob(
  args: EnqueueArgs,
): Promise<{ id: string; stream_id: string; attached?: boolean; attached_to?: string | null; reused?: boolean; message?: string; hostname?: string }> {
  const pool = getPool();
  const teilprojekt = args.teilprojekt;
  if (teilprojekt && (args.target !== 'local' || !args.hostname || args.workspace != null || args.command !== TEILPROJEKT_JOB_BEFEHL)) {
    throw new TeilprojektFreigabeFehler('freigabe_verboten', 403, 'Der Teilprojekt-Auftrag braucht einen expliziten lokalen Zielhost.');
  }
  const ziel = await daemonProjektZiel(args.project, {
    hostname: args.hostname,
    heartbeatPruefen: teilprojekt ? true : args.heartbeatPruefen,
    actorIdentityId: aktuelleAgentIdentityId(args.project, args.agent_id),
  });
  const zielAntwort = ziel ? { hostname: ziel.hostname } : {};
  const streamId = randomUUID().replace(/-/g, '').slice(0, 16);
  const logStrom=args.log_strom === undefined ? null : pruefeLogStromName(args.log_strom);
  if(logStrom && !(await logStromSchalter(args.project)).aktiv) throw new Error('log_strom_funktion_aus');

  // SH-4: Laeuft derselbe Befehl schon, haengen wir uns an statt ihn ein zweites
  // Mal zu starten. Der Grund ist NICHT Sparsamkeit, sondern Selbstzerstoerung:
  // zwei parallele `pnpm -r build` schreiben in dasselbe dist/ und denselben
  // pnpm-Store, zwei git-Befehle kollidieren auf .git/index.lock.
  //
  // exec_key wird NUR bei nebenwirkungsfreien Befehlen gesetzt (Positivliste in
  // shell-teilbar.ts). Alles andere bekommt NULL und laeuft ungehindert doppelt —
  // ein zweites `git commit` MUSS ein zweites Mal laufen.
  // P10-T73: bestaetigte Demaskierung (Anzeige-Kontext) reist mit dem Job zum Daemon.
  const demaskRoh=aktuelleShellDemaskierung();
  const demaskierung=demaskRoh ? {...demaskRoh,...(aktuelleAgentIdentityId(args.project,args.agent_id) ? {actor_identity_id:aktuelleAgentIdentityId(args.project,args.agent_id)} : {})} : undefined;
  const sicherung=await pruefeShellEinreihung({...args,...(demaskierung?{demaskierung}:{})});
  const anfrage=sicherung.sicherung?await maskiereShellVorSpeichern(args.project,sicherung.sicherung):null;
  const teilbar = !teilprojekt && !logStrom && sicherung.wiederverwendbar && args.force !== true && istTeilbar(args.command);
  const execKey = teilbar
    ? execKeyFuer({
        project: args.project,
        command: args.command,
        cwd_relative: args.cwd_relative ?? null,
        target: args.target ?? null,
        workspace: args.workspace ?? null,
        hostname: ziel?.hostname,
      })
    : null;

  // SH-5: Bevor wir ueberhaupt etwas starten — gibt es ein GRUENES Ergebnis
  // desselben Laufs, und hat sich seitdem nichts geaendert? Dann ist ein neuer
  // Lauf reine Zeitverschwendung.
  //
  // NUR GRUEN. Ein roter Lauf darf NIE ersetzen: nach einem Fehlschlag aendert
  // praktisch immer gerade jemand etwas (deshalb war er ja rot), und der
  // indexierte Stand hinkt Sekunden hinterher. Der Reparierende bekaeme seinen
  // eigenen alten Fehler zurueck, hielte die Reparatur fuer wirkungslos und
  // drehte im Kreis. Rot wird gemeldet (SH-3) und laeuft trotzdem neu.
  const dateistand = execKey ? await aktuellerDateistand(args.project) : null;
  if (execKey && dateistand) {
    const frueher = await pool.query<{
      id: string; stream_id: string | null; exit_code: number | null; completed_at: Date;
    }>(
      `SELECT id, stream_id, exit_code, completed_at
       FROM shell_jobs
       WHERE exec_key = $1
         AND status = 'done'
         AND project_state_at IS NOT NULL
         AND project_state_at >= (SELECT MAX(updated_at) FROM code_files
                                   WHERE project = $2 AND deleted_at IS NULL)
         AND completed_at > NOW() - ($3::integer * interval '1 minute')
       ORDER BY completed_at DESC
       LIMIT 1`,
      [execKey, args.project, WIEDERVERWENDUNG_MAX_MIN],
    );
    if (frueher.rows.length > 0) {
      const alt = frueher.rows[0];
      const identityId=aktuelleAgentIdentityId(args.project,args.agent_id);
      if(identityId) await pool.query(
        "INSERT INTO shell_job_agent_bezuege(job_id,role,identity_id,project,agent_id) VALUES($1,'attached',$2,$3,$4) ON CONFLICT DO NOTHING",
        [alt.id,identityId,args.project,args.agent_id]);
      return {
        id: alt.id,
        stream_id: alt.stream_id ?? streamId,
        ...zielAntwort,
        reused: true,
        message:
          `Nicht erneut ausgefuehrt: derselbe Befehl lief bereits erfolgreich ` +
          `(Job ${alt.id}, exit ${alt.exit_code ?? 0}), und am Projekt hat sich seitdem ` +
          `nichts geaendert. Das Ergebnis steht unveraendert bereit — bei Bedarf ` +
          `shell(get, id). Einen frischen Lauf erzwingst du mit force:true.`,
      };
    }
  }

  if (execKey) {
    // ON CONFLICT statt vorheriger Abfrage: zwei gleichzeitige Aufrufe wuerden
    // sonst beide "laeuft noch nicht" sehen und beide starten. Der UNIQUE-Teil-
    // index entscheidet das Rennen; der Verlierer haengt sich unten an.
    const eingereiht = await pool.query<{ id: string }>(
      `INSERT INTO shell_jobs (project, command, cwd_relative, timeout_ms, tail_lines, stream_id, agent_id, exec_key, project_state_at, owner_identity_id, target_hostname)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8,
               -- ⚠️ DEN STAND IN SQL SETZEN, NICHT ALS JS-DATE DURCHREICHEN. Ein Date
               -- kann nur Millisekunden, PostgreSQL speichert Mikrosekunden: der Wert
               -- kam um bis zu 999 Mikrosekunden ZU KLEIN zurueck und war damit immer
               -- "aelter" als der Stand, aus dem er stammte. GEMESSEN am 08.08.2026:
               -- .944000 gespeichert gegen .944031 im Index, 31 Mikrosekunden Abstand.
               -- Oben im SELECT kuerzte sich das weg, weil BEIDE Seiten durch dieselbe
               -- Rundung liefen — ein Fehler, der sich selbst versteckte, solange ihn
               -- niemand von aussen gegen den echten Wert hielt.
               (SELECT MAX(updated_at) FROM code_files
                WHERE project = $1 AND deleted_at IS NULL), $9, $10)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [
        args.project,
        args.command,
        args.cwd_relative ?? null,
        args.timeout_ms ?? HARD_LIMIT_MS,
        args.tail_lines ?? 5,
        streamId,
        args.agent_id ?? null,
        execKey, aktuelleAgentIdentityId(args.project, args.agent_id), ziel?.hostname ?? null,
      ],
    );
    if (eingereiht.rows.length > 0) {
      return { id: eingereiht.rows[0].id, stream_id: streamId, ...zielAntwort };
    }

    // Konflikt: derselbe Lauf ist schon unterwegs. Anhaengen und dessen ID melden.
    const laufend = await pool.query<{ id: string; stream_id: string | null; agent_id: string | null }>(
      `WITH job AS (UPDATE shell_jobs
       SET attached_agents = CASE
             WHEN $2::text IS NULL THEN attached_agents
             WHEN attached_agents IS NULL THEN ARRAY[$2::text]
             WHEN $2::text = ANY(attached_agents) THEN attached_agents
             ELSE array_append(attached_agents, $2::text)
           END,
           updated_at = NOW()
       WHERE exec_key = $1 AND status IN ('pending', 'running')
       RETURNING id, stream_id, agent_id),
       bezug AS (INSERT INTO shell_job_agent_bezuege(job_id,role,identity_id,project,agent_id)
         SELECT id,'attached',$3,$4,$5 FROM job WHERE $3::text IS NOT NULL ON CONFLICT DO NOTHING)
       SELECT id,stream_id,agent_id FROM job`,
      [execKey, aktuelleAgentIdentityId(args.project, args.agent_id) ? null : args.agent_id ?? null,
       aktuelleAgentIdentityId(args.project,args.agent_id),args.project,args.agent_id??null],
    );
    if (laufend.rows.length > 0) {
      const job = laufend.rows[0];
      return {
        id: job.id,
        stream_id: job.stream_id ?? streamId,
        ...zielAntwort,
        attached: true,
        attached_to: job.agent_id,
        message:
          `Derselbe Befehl laeuft bereits als Job ${job.id}` +
          (job.agent_id ? ` (gestartet von "${job.agent_id}")` : '') +
          '. Du bist angehaengt und bekommst dasselbe Ergebnis — ein zweiter Lauf wuerde ' +
          'sich mit dem ersten ins Gehege kommen. Einen eigenen Lauf erzwingst du mit force:true.',
      };
    }
    // Der laufende Job ist zwischen Konflikt und Nachschlagen fertig geworden.
    // Dann gibt es nichts mehr anzuhaengen: normal einreihen (unten, ohne Key).
  }

  const eintragen = (db: Pick<PoolClient, 'query'>) => db.query<{ id: string }>(
    `INSERT INTO shell_jobs (project, command, cwd_relative, timeout_ms, tail_lines, stream_id, agent_id, sicherung, owner_identity_id, log_strom, target_hostname, teilprojekt_freigabe_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12)
     RETURNING id`,
    [
      args.project,
      args.command,
      args.cwd_relative ?? null,
      // timeout_ms ist seit SH-1 die HARTE OBERGRENZE des Jobs.
      args.timeout_ms ?? HARD_LIMIT_MS,
      args.tail_lines ?? 5,
      streamId,
      args.agent_id ?? null,
      anfrage ? JSON.stringify(anfrage) : null,
      aktuelleAgentIdentityId(args.project, args.agent_id),
      logStrom,
      ziel?.hostname ?? null,
      teilprojekt?.freigabeId ?? null,
    ],
  );
  if (!teilprojekt) {
    const res = await eintragen(pool);
    return { id: res.rows[0].id, stream_id: streamId, ...zielAntwort };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await pruefeTeilprojektVertrag(client, teilprojekt.freigabeId, teilprojekt.akteur);
    const res = await eintragen(client);
    const id = res.rows[0].id;
    await bindeTeilprojektFreigabeAnJob(client, { ...teilprojekt, jobId: id });
    await client.query('COMMIT');
    return { id, stream_id: streamId, ...zielAntwort };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Daemon-Seite: claimt den aeltesten pending Job fuer ein Projekt atomar
 * via SELECT FOR UPDATE SKIP LOCKED. Setzt Status auf `running` und schreibt
 * `claimed_by` / `claimed_at`. Gibt die Job-Row zurueck oder `null` wenn keine
 * pending Jobs mehr existieren.
 */
export async function claimPendingShellJob(
  project: string,
  daemonId: string,
  hostname?: string,
  teilprojektTokenHash?: string,
): Promise<ShellJobRow | null> {
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // SH-2: Die frueher hier stehende Bedingung
    //   AND created_at > NOW() - interval '30 seconds'
    // ist ERSATZLOS entfallen. Sie war doppelt gemoppelt — expirePendingShellJobs
    // raeumt alte pending Jobs ohnehin weg — und sie wurde zur Falle, sobald Jobs
    // wegen belegter Slots in der Warteschlange stehen duerfen: ein Job, der laenger
    // als 30 s auf einen freien Slot wartet, waere hier nie wieder geclaimt worden
    // und stillschweigend verschwunden. Die Altersgrenze gehoert an genau eine
    // Stelle, und das ist expirePendingShellJobs.
    const res = await client.query<ShellJobRow>(
      `WITH lokale_hosts AS (
         SELECT hostname FROM projects WHERE name=$1 AND enabled AND path NOT LIKE '/virtual/%'
       ), einziger_host AS (
         SELECT CASE WHEN count(*)=1 THEN min(hostname) END AS hostname FROM lokale_hosts
       ), ausfuehrer AS (
         SELECT COALESCE($2::text, (SELECT hostname FROM einziger_host)) AS hostname
       )
       SELECT j.* FROM shell_jobs j CROSS JOIN ausfuehrer a
       WHERE j.project = $1 AND j.status = 'pending'
         AND (j.teilprojekt_freigabe_id IS NULL OR ($4::text IS NOT NULL AND j.cancelled_at IS NULL AND EXISTS (
           SELECT 1 FROM teilprojekt_freigaben f
            WHERE f.id = j.teilprojekt_freigabe_id AND f.shell_job_id = j.id
              AND f.zielhost = a.hostname AND f.daemon_token_hash = $4
              AND f.gueltig_bis > statement_timestamp())))
         AND ((j.target_hostname = a.hostname AND EXISTS (SELECT 1 FROM lokale_hosts WHERE hostname=a.hostname))
           OR (j.target_hostname IS NULL AND NOT $3::boolean
             AND (($2::text IS NULL AND NOT EXISTS (SELECT 1 FROM lokale_hosts)) OR a.hostname=(SELECT hostname FROM einziger_host))))
       ORDER BY j.created_at ASC
       LIMIT 1
       FOR UPDATE OF j SKIP LOCKED`,
      [project, hostname ?? null, accountsErzwungen(), teilprojektTokenHash ?? null],
    );
    if (res.rows.length === 0) {
      await client.query('ROLLBACK');
      return null;
    }
    const job = res.rows[0];
    const upd = await client.query<ShellJobRow>(
      `UPDATE shell_jobs
       SET status = 'running', claimed_by = $1, claimed_at = NOW(), updated_at = NOW()
       WHERE id = $2
       RETURNING *`,
      [daemonId, job.id],
    );
    await client.query('COMMIT');
    return upd.rows[0];
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* ignore rollback failure */
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Schreibt Ergebnis eines Jobs und feuert pg_notify('shell_job_done_<id>').
 * Der Channel-Name wird auf LISTEN-kompatibles Format gemappt (`-` → `_`).
 */
export async function completeShellJob(
  id: string,
  result: ShellJobCompletion,
): Promise<void> {
  const pool = getPool();
  const logJob=(await pool.query<{project:string;log_strom:string|null}>('SELECT project,log_strom FROM shell_jobs WHERE id=$1',[id])).rows[0];
  const project=logJob?.project;
  // P10-T73: bestaetigt demaskierte Ausgabe bleibt bis zur Frist unmaskiert (Liste + Worker maskieren nach).
  const roh=result.demaskierung&&project?{output:result.output,tail:result.tail,demaskierung:result.demaskierung}:undefined;
  result=await maskiereShellVorSpeichern(project,result);
  const sichereStromAusgabe=result.output;
  if(roh){result.output=roh.output;result.tail=roh.tail;delete result.demaskierung;}
  if(result.maskiert)result.message=[result.message,`maskiert: ${result.maskiert} Werte`].filter(Boolean).join('; ');
  // Output cappen — sehr grosse Logs sprengen die JSON-Response der KI-Tools.
  // Bei Bedarf kann der File-Fallback die volle Groesse liefern.
  let output = result.output ?? null;
  let truncated = result.output_truncated === true;
  // P22-T243 (Schalter shell_ausgabe_voll): die volle Ausgabe liegt in Teilen (Daemon live/Abschluss oder hier aus output);
  // shell_jobs.output behaelt nur den Kopf fuer Altleser. Meldet der Daemon Teile, wird immer abgeschlossen (sie liegen schon da).
  let stromKopf: string | undefined;
  const ausgabeMeta = istShellAusgabeMeta(result.ausgabe) ? result.ausgabe : undefined;
  const vollAblegen = ausgabeMeta !== undefined
    || (!!project && output !== null && output.length > MAX_OUTPUT_BYTES && (await shellAusgabeSchalter(project)).aktiv);
  if (project && vollAblegen) {
    try {
      if (!ausgabeMeta && output !== null) await speichereShellAusgabeText(id, project, output);
      const ab = await schliesseShellAusgabeAb(id, ausgabeMeta);
      if (ab.teile > 0 && (output === null || output.length > MAX_OUTPUT_BYTES)) output = ab.kopf;
      if (ab.teile > 0) stromKopf = ab.kopf;
      if (ab.stand === 'luecke' || ab.stand === 'unvollstaendig') truncated = true;
      if (ab.meldung) result.message = [result.message, ab.meldung].filter(Boolean).join('; ');
    } catch (error) {
      const code = (error as { code?: unknown })?.code;
      console.error('[shell-queue] volle Ausgabe nicht abgelegt:', id, typeof code === 'string' && /^[a-z0-9_]+$/i.test(code) ? code : 'unknown');
      result.message = [result.message, 'Volle Ausgabe konnte nicht in Teilen abgelegt werden; gespeichert ist nur der Anfang (1 MB).'].filter(Boolean).join('; ');
      if (output === null) truncated = true;
    }
  }
  if (output !== null && output.length > MAX_OUTPUT_BYTES) {
    output =
      output.slice(0, MAX_OUTPUT_BYTES) +
      `\n\n[... output truncated at ${MAX_OUTPUT_BYTES} bytes — full log via stream_id ...]`;
    truncated = true;
  }
  if(project && logJob?.log_strom){
    const stromQuelle=sichereStromAusgabe??stromKopf;
    const text=stromQuelle===undefined?undefined:stromQuelle.slice(0,MAX_OUTPUT_BYTES);
    await gleicheLogStromAbschlussAn(project,logJob.log_strom,id,text,truncated);
  }
  // SH-2: Ein abgebrochener Job darf NIE als 'done' enden. Der Kill kann daneben
  // gehen — ein Prozess, der SIGTERM ignoriert und vor dem SIGKILL fertig wird,
  // oder ein Daemon mit aelterem Build, der das Abbruch-Signal gar nicht kennt.
  // Dann meldete der Worker brav 'done', waehrend cancelled_by gesetzt ist: zwei
  // Angaben in derselben Zeile, die sich widersprechen. Die Entscheidung faellt
  // deshalb hier in der Datenbank, wo beide Angaben vorliegen, und nicht im
  // Worker, der vom Abbruch nichts mitbekommen haben muss.
  const geschrieben=await pool.query<{status:string}>(
    `UPDATE shell_jobs
     SET status = CASE WHEN cancelled_at IS NOT NULL
                       THEN 'failed'::shell_job_status ELSE $2::shell_job_status END,
         exit_code = $3,
         tail = $4::jsonb,
         error = CASE WHEN cancelled_at IS NOT NULL
                      THEN COALESCE($5, 'cancelled') ELSE $5 END,
         message = CASE WHEN cancelled_at IS NOT NULL
                        THEN COALESCE($6, 'Job wurde abgebrochen.') ELSE $6 END,
         output = $7,
         output_truncated = $8,
         completed_at = NOW(),
         updated_at = NOW()
     WHERE id = $1
       AND ($5::text IS DISTINCT FROM 'completion_persistence_failed' OR status IN ('pending','running'))
       AND ($9::boolean IS NOT TRUE OR status IN ('pending','running'))
     RETURNING status`,
    [
      id,
      result.status,
      result.exit_code ?? null,
      result.tail ? JSON.stringify(result.tail) : null,
      result.error ?? null,
      result.message ?? null,
      output,
      truncated,
      result.nur_laufend === true,
    ],
  );
  if(roh&&project)await trageShellDemaskierungEin(id,project,roh.demaskierung);
  const channel = doneChannelForJob(id);
  const gespeichert=geschrieben.rows[0]?.status??(await pool.query<{status:string}>('SELECT status FROM shell_jobs WHERE id=$1',[id])).rows[0]?.status??result.status;
  // Ein Notificationfehler nach erfolgreicher Speicherung verliert das Ergebnis nicht.
  // Wartende lesen den terminalen DB-Stand auch über ihren bestehenden Timeout-/Pollpfad.
  try{await pool.query(`SELECT pg_notify($1, $2)`, [channel, gespeichert]);}
  catch(error){
    const code=(error as {code?:unknown})?.code;
    console.error('[shell-queue] Abschluss gespeichert; Benachrichtigung fehlgeschlagen:',id,
      typeof code==='string'&&/^[A-Z0-9_]+$/.test(code)?code:'unknown');
  }
}

/**
 * SCHUTZFRIST FUER DEN ABBRUCH (E6, User-Entscheidung 08.08.2026).
 * In den ersten 10 Minuten darf nur der startende Agent abbrechen — er arbeitet
 * in dieser Phase am Ergebnis, ein Fremdabbruch waere reiner Schaden. Danach ist
 * der Job eine Gemeinschaftsressource und jeder darf ihn beenden.
 *
 * Ohne diese Oeffnung waere ein Job unantastbar, dessen Starter nicht mehr
 * existiert: Subagenten enden mit ihrer Task und haben keinen Wrapper. Sein Job
 * liefe dann bis zu 3 h weiter, ohne dass irgendjemand ihn stoppen darf.
 */
export const CANCEL_PROTECTED_MS = 10 * 60 * 1000;

/**
 * Wie lange nach dem ABSCHLUSS eines Jobs nur sein Starter die Hinweise dazu
 * ausblenden lassen darf. Danach darf es jeder.
 *
 * Ab dem Abschluss und nicht ab dem Start: vorher gibt es nichts auszublenden,
 * was jemanden stoeren koennte — die Fertigmeldung ist ja der Punkt.
 */
export const HINWEIS_SCHUTZ_MS = 3 * 60 * 1000;

export interface HideResult {
  ok: boolean;
  /** Maschinen-Code: unknown_job | not_finished | not_allowed_yet */
  error?: string;
  message: string;
  job_id: string;
  /** Wer den Hinweis danach noch bekommt (leer = niemand). */
  hint_agents: string[];
  /**
   * Projekt des Jobs — damit der Aufruf im Activity-Store auffindbar bleibt.
   * hide arbeitet auf einer Job-ID und bekommt kein project mitgeliefert; ohne
   * diese Rueckgabe landete der Eintrag mit project=NULL und tauchte in
   * activity(project:"...") nicht auf. Ausgerechnet die Aktion, die Hinweise
   * fuer andere unterdrueckt, waere dann die am schlechtesten auffindbare.
   */
  project?: string | null;
}

/**
 * Blendet die Hinweise zu einem Job aus — ganz oder fuer alle ausser einigen.
 *
 * forAgents leer/weggelassen: niemand bekommt ihn mehr.
 * forAgents mit Namen: nur diese bekommen ihn noch.
 *
 * DER STARTER BLEIBT IMMER DABEI, wenn jemand ANDERES ausblendet. Sonst koennte
 * ein Dritter dafuer sorgen, dass der Verursacher nie erfaehrt, dass sein Build
 * fehlgeschlagen ist. Nur der Starter selbst darf sich herausnehmen.
 */
export async function hideShellJobHints(
  id: string,
  agentId: string | null,
  forAgents?: string[] | null,
): Promise<HideResult> {
  const pool = getPool();
  const r = await pool.query<ShellJobRow>(`SELECT * FROM shell_jobs WHERE id = $1`, [id]);
  if (r.rows.length === 0) {
    return { ok: false, error: 'unknown_job', message: `Job ${id} nicht gefunden.`, job_id: id, hint_agents: [] };
  }
  const job = r.rows[0];
  if(job.owner_identity_id && (!aktuellerAgentAufruf() || aktuellerAgentAufruf()?.bezug.modus==='alt')) return {
    ok:false,error:'agent_bezug_nicht_freigegeben',message:'Token-Job bleibt im Altmodus erhalten.',job_id:id,hint_agents:[] };
  const identityId = aktuelleAgentIdentityId(job.project, agentId);
  const istStarter = agentId !== null && (identityId ? identityId === job.owner_identity_id : !job.owner_identity_id && agentId === job.agent_id);

  const fertigSeit = job.completed_at ? Date.now() - new Date(job.completed_at).getTime() : null;
  if (!istStarter) {
    if (fertigSeit === null) {
      return {
        ok: false,
        error: 'not_finished',
        message:
          `Job ${id} laeuft noch. Solange darf nur "${job.agent_id ?? 'unbekannt'}" seine Hinweise ausblenden.`,
        job_id: id,
        hint_agents: [],
      };
    }
    if (fertigSeit <= HINWEIS_SCHUTZ_MS) {
      const restSek = Math.ceil((HINWEIS_SCHUTZ_MS - fertigSeit) / 1000);
      return {
        ok: false,
        error: 'not_allowed_yet',
        message:
          `Nur "${job.agent_id ?? 'unbekannt'}" darf diesen Hinweis gerade ausblenden. ` +
          `Fuer alle anderen ist er in ${restSek} s frei.`,
        job_id: id,
        hint_agents: [],
      };
    }
  }

  const gewuenscht = (forAgents ?? []).filter((a) => typeof a === 'string' && a.length > 0);
  // Der Starter wird nur dann NICHT ergaenzt, wenn er selbst ausblendet.
  const typed = identityId !== null || !!job.owner_identity_id || (!!aktuellerAgentAufruf() && aktuellerAgentAufruf()?.bezug.modus!=='alt' && gewuenscht.some(x => x.startsWith('identity:')))
    || (await pool.query("SELECT 1 FROM shell_job_agent_bezuege WHERE job_id=$1 AND role='hint' AND identity_id IS NOT NULL LIMIT 1",[id])).rows.length>0;
  const empfaenger = istStarter || !job.agent_id
    ? gewuenscht
    : Array.from(new Set([...gewuenscht, job.owner_identity_id ? 'identity:' + job.owner_identity_id : job.agent_id]));
  if (typed) {
    const ziele = await Promise.all(empfaenger.map(x => loeseAgentZiel(job.project,
      x.startsWith('identity:') ? { identity_id: x.slice(9) } : { agent_id: x })));
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT id FROM shell_jobs WHERE id=$1 FOR UPDATE', [id]);
      await client.query("DELETE FROM shell_job_agent_bezuege WHERE job_id=$1 AND role='hint'", [id]);
      for (const z of ziele) if (z.art === 'identity') await client.query(
        "INSERT INTO shell_job_agent_bezuege(job_id,role,identity_id,project,agent_id) VALUES($1,'hint',$2,$3,$4) ON CONFLICT DO NOTHING",
        [id, z.identity_id, job.project, z.agent_id]);
      await client.query('UPDATE shell_jobs SET hint_agents=$2,updated_at=NOW() WHERE id=$1',
        [id, ziele.filter(z => z.art === 'legacy').map(z => z.agent_id)]);
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK'); throw e; }
    finally { client.release(); }
    return { ok: true, job_id: id, project: job.project, hint_agents: empfaenger, message: 'Hinweisempfänger identitätsgebunden aktualisiert.' };
  }

  await pool.query(
    `UPDATE shell_jobs SET hint_agents = $2, updated_at = NOW() WHERE id = $1`,
    [id, empfaenger],
  );

  const wer = empfaenger.length === 0
    ? 'niemand bekommt ihn mehr'
    : `nur noch ${empfaenger.map((a) => `"${a}"`).join(', ')}`;
  return {
    ok: true,
    message: `Hinweise zu Job ${id} ausgeblendet — ${wer}.`
      + (!istStarter && job.agent_id ? ` "${job.agent_id}" bleibt als Starter dabei.` : ''),
    job_id: id,
    hint_agents: empfaenger,
    project: job.project,
  };
}

export interface CancelResult {
  ok: boolean;
  /** Maschinen-Code: unknown_job | already_finished | not_allowed_yet */
  error?: string;
  message: string;
  job_id: string;
  status?: ShellJobRow['status'];
  /** Projekt des Jobs — siehe HideResult.project, gleicher Grund. */
  project?: string | null;
}

/**
 * Bricht einen laufenden oder wartenden Job ab. Die Berechtigung ist zeitgestaffelt
 * (siehe CANCEL_PROTECTED_MS). Der eigentliche Prozess-Kill passiert im Daemon —
 * hier wird der Wunsch vermerkt und per NOTIFY zugestellt; nur der Daemon kennt
 * den Kindprozess.
 *
 * Die Frist laeuft ab claimed_at, NICHT ab created_at: sonst liefe die Schutzfrist
 * bereits, waehrend der Job noch in der Warteschlange steht und gar nichts tut.
 */
export async function cancelShellJob(
  id: string,
  agentId: string | null,
): Promise<CancelResult> {
  const pool = getPool();
  const r = await pool.query<ShellJobRow>(`SELECT * FROM shell_jobs WHERE id = $1`, [id]);
  if (r.rows.length === 0) {
    return { ok: false, error: 'unknown_job', message: `Job ${id} nicht gefunden.`, job_id: id };
  }
  const job = r.rows[0];
  if(job.owner_identity_id && (!aktuellerAgentAufruf() || aktuellerAgentAufruf()?.bezug.modus==='alt')) return {
    ok:false,error:'agent_bezug_nicht_freigegeben',message:'Token-Job bleibt im Altmodus erhalten.',job_id:id };
  if (TERMINAL_STATUSES.includes(job.status)) {
    return {
      ok: false,
      error: 'already_finished',
      message: `Job ist bereits beendet (status ${job.status}) — nichts abzubrechen.`,
      job_id: id,
      status: job.status,
    };
  }

  const startedAt = job.claimed_at ? new Date(job.claimed_at).getTime() : null;
  const laeuftSeit = startedAt === null ? 0 : Date.now() - startedAt;
  const identityId = aktuelleAgentIdentityId(job.project, agentId);
  const istStarter = agentId !== null && (identityId ? identityId === job.owner_identity_id : !job.owner_identity_id && agentId === job.agent_id);
  const schutzVorbei = startedAt !== null && laeuftSeit > CANCEL_PROTECTED_MS;

  if (!istStarter && !schutzVorbei) {
    const restSek = Math.ceil((CANCEL_PROTECTED_MS - laeuftSeit) / 1000);
    return {
      ok: false,
      error: 'not_allowed_yet',
      message:
        `Nur "${job.agent_id ?? 'unbekannt'}" darf diesen Job gerade abbrechen. ` +
        `Fuer alle anderen ist er in ${restSek} s frei.`,
      job_id: id,
      status: job.status,
    };
  }

  await pool.query(
    `UPDATE shell_jobs
     SET cancelled_by = $2, cancelled_by_identity_id = $3, cancelled_at = NOW(), updated_at = NOW()
     WHERE id = $1`,
    [id, agentId, identityId],
  );

  // Der Daemon lauscht auf diesen Kanal und beendet den Kindprozess. Ist der Job
  // noch 'pending' (kein Prozess), wird er hier direkt terminal geschrieben —
  // sonst bliebe er ewig in der Warteschlange stehen.
  if (job.status === 'pending') {
    await completeShellJob(id, {
      status: 'failed',
      error: 'cancelled',
      message: `Job wurde von "${agentId ?? 'unbekannt'}" abgebrochen, bevor er startete.`,
    });
  } else {
    await pool.query(`SELECT pg_notify('shell_job_cancel', $1)`, [id]);
  }

  return {
    ok: true,
    message: istStarter
      ? `Job ${id} abgebrochen.`
      : `Job ${id} abgebrochen (Schutzfrist von ${Math.round(CANCEL_PROTECTED_MS / 60000)} min war abgelaufen).`,
    job_id: id,
    status: job.status,
    project: job.project,
  };
}

/**
 * REST-API-Seite: blockiert bis der Job einen terminalen Status erreicht oder
 * der Timeout ablaeuft. Nutzt PostgreSQL LISTEN/NOTIFY; initial wird der DB-
 * Zustand abgefragt (falls der Job bereits fertig ist bevor wir lauschen).
 *
 * Mit optionen.agentId (Task b5b5304a) lauscht derselbe Client zusaetzlich auf
 * synapse_channel: eine fremde Nachricht in einem Channel, in dem der Agent Mitglied
 * ist, beendet das WARTEN sofort mit status 'running' und unterbrochen_durch. Der Job
 * selbst bleibt unberuehrt. Ohne agentId: Verhalten wie bisher.
 */
export async function waitForShellJob(
  id: string,
  timeoutMs: number = DETACH_AFTER_MS,
  optionen: { agentId?: string | null } = {},
): Promise<ShellJobResult> {
  const pool = getPool();
  const client = await pool.connect();
  const channel = doneChannelForJob(id);
  const agentId = optionen.agentId || null;
  let notificationHandler: ((msg: { channel: string; payload?: string }) => void) | null = null;
  let timer: NodeJS.Timeout | null = null;
  let job: ShellJobRow;
  let ausgang: { art: 'fertig' | 'hintergrund' } | { art: 'unterbrochen'; hinweis: ChannelUnterbrechung };

  try {
    await client.query(`LISTEN "${channel}"`);
    if (agentId) await client.query(`LISTEN ${CHANNEL_NOTIFY_KANAL}`);

    // Der Job kann schon fertig sein, bevor LISTEN aktiv wurde.
    const initial = await client.query<ShellJobRow>('SELECT * FROM shell_jobs WHERE id = $1', [id]);
    if (initial.rows.length === 0) throw new Error(`Shell-Job ${id} nicht gefunden`);
    job = initial.rows[0];
    if (TERMINAL_STATUSES.includes(job.status)) return formatResult(job);

    ausgang = await new Promise<typeof ausgang>((resolve) => {
      timer = setTimeout(() => resolve({ art: 'hintergrund' }), timeoutMs);
      notificationHandler = (msg) => {
        if (msg.channel === channel) {
          resolve({ art: 'fertig' });
        } else if (agentId && msg.channel === CHANNEL_NOTIFY_KANAL) {
          void pruefeUnterbrechung(msg.payload, agentId).then((hinweis) => {
            if (hinweis) resolve({ art: 'unterbrochen', hinweis });
          });
        }
      };
      client.on('notification', notificationHandler);
    });
  } finally {
    if (timer) clearTimeout(timer);
    if (notificationHandler) client.removeListener('notification', notificationHandler);
    try {
      await client.query(`UNLISTEN "${channel}"`);
      if (agentId) await client.query(`UNLISTEN ${CHANNEL_NOTIFY_KANAL}`);
    } catch {
      /* best effort */
    }
    client.release();
  }

  let vorgemerkt: ShellJobRow | undefined;
  const eigentuemer = aktuelleAgentIdentityId(job.project, optionen.agentId ?? undefined);
  if (ausgang.art !== 'fertig' && eigentuemer && eigentuemer === job.owner_identity_id
      && (await leseProfilProduktSchalter('shell_abschlussmeldung', job.project)).aktiv) {
    // Die Vormerkung und der konkurrierende Abschluss sperren dieselbe Jobzeile.
    // War der Job zuerst fertig, liefert die Statusabfrage das Endergebnis direkt.
    const r = await pool.query<ShellJobRow>(
      `UPDATE shell_jobs SET abschluss_melden = true
       WHERE id = $1 AND owner_identity_id = $2 AND status IN ('pending', 'running')
       RETURNING *`,
      [id, eigentuemer],
    );
    vorgemerkt = r.rows[0];
  }
  const stand = vorgemerkt ?? (await pool.query<ShellJobRow>('SELECT * FROM shell_jobs WHERE id = $1', [id])).rows[0];
  if (!stand) throw new Error(`Shell-Job ${id} nicht gefunden`);
  const ergebnis = await formatResult(stand);
  if (ausgang.art === 'fertig' || TERMINAL_STATUSES.includes(stand.status)) return ergebnis;

  const abruf = `Ergebnis per shell(get, id) oder shell(log, id).`;
  const modBereit = vorgemerkt && eigentuemer && (await import('./mod-inbox.js')).modInboxEmpfangBereit(eigentuemer);
  const meldung = modBereit ? ' Fertigmeldung für deine registrierte Mod-Inbox vorgemerkt.' : '';
  if (ausgang.art === 'unterbrochen') {
    return {
      ...ergebnis,
      status: 'running',
      unterbrochen_durch: ausgang.hinweis,
      message: unterbrechungsMeldung(ausgang.hinweis, abruf + meldung),
    };
  }
  return {
    ...ergebnis,
    status: 'running_background',
    message: `Läuft im Hintergrund weiter (Job ${id}). ${abruf}${meldung}`,
  };
}

/**
 * Setzt alle pending Jobs die aelter als `maxAgeSec` Sekunden sind auf
 * `rejected` (Default: 30s). NOTIFY wird fuer jeden Job gefeuert damit
 * wartende `waitForShellJob`-Calls aufwachen.
 *
 * Sicherheit: Verhindert dass Jobs die eingereiht wurden als das Projekt
 * inaktiv war, spaeter automatisch ausgefuehrt werden wenn das Projekt
 * wieder aktiv wird.
 */
/**
 * Schreibt einen bereits abgeschlossenen Job direkt als Row — ohne Queue-Detour.
 * Wird vom lokalen MCP-Server genutzt (der execShellInProject synchron ruft)
 * damit dessen Aufrufe in der gleichen History landen wie REST/Queue-Jobs.
 *
 * KEIN NOTIFY (kein Worker erwartet das), KEIN pending-Status (Job ist done).
 */
export async function insertCompletedShellJob(args: {
  project: string;
  command: string;
  cwd_relative?: string;
  timeout_ms?: number;
  tail_lines?: number;
  status: 'done' | 'failed' | 'rejected' | 'timeout';
  exit_code?: number;
  tail?: string[];
  error?: string;
  message?: string;
  output?: string;
  stream_id?: string;
  source: 'mcp_local' | 'rest_queue';
  /** Attribution: welcher Agent den Job abgesetzt hat (NULL = unbekannt). */
  agent_id?: string | null;
  /** P10-T73: bestaetigt demaskiert -> output/tail unmaskiert speichern und vormerken. */
  demaskierung?: ShellDemaskierung;
}): Promise<{ id: string }> {
  const pool = getPool();
  const command=args.command;
  const roh=args.demaskierung?{output:args.output,tail:args.tail,demaskierung:args.demaskierung}:undefined;
  const safe=await maskiereShellVorSpeichern(args.project,args) as typeof args & {maskiert?:number};
  if(roh){safe.output=roh.output;safe.tail=roh.tail;delete safe.demaskierung;}
  if(safe.maskiert)safe.message=[safe.message,`maskiert: ${safe.maskiert} Werte`].filter(Boolean).join('; ');
  args=safe;
  args.command=command; // Ausfuehrungs-/Audit-Kommando bleibt in der Job-Steuerung, Ausgaben sind geschwaerzt.
  let output = args.output ?? null;
  let truncated = false;
  // P22-T243: vor dem Kappen merken; mit Schalter shell_ausgabe_voll wird der volle Text nach dem INSERT in Teilen abgelegt.
  const vollText = output !== null && output.length > MAX_OUTPUT_BYTES ? output : null;
  if (output !== null && output.length > MAX_OUTPUT_BYTES) {
    output = output.slice(0, MAX_OUTPUT_BYTES) + `\n\n[... output truncated at ${MAX_OUTPUT_BYTES} bytes ...]`;
    truncated = true;
  }
  const res = await pool.query<{ id: string }>(
    `INSERT INTO shell_jobs (
       project, command, cwd_relative, timeout_ms, tail_lines,
       status, exit_code, tail, error, message, output, output_truncated,
       stream_id, claimed_by, agent_id, claimed_at, completed_at, owner_identity_id
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,NOW(),NOW(),$16)
     RETURNING id`,
    [
      args.project,
      args.command,
      args.cwd_relative ?? null,
      args.timeout_ms ?? 30_000,
      args.tail_lines ?? 5,
      args.status,
      args.exit_code ?? null,
      args.tail ? JSON.stringify(args.tail) : null,
      args.error ?? null,
      args.message ?? null,
      output,
      truncated,
      args.stream_id ?? null,
      args.source,
      args.agent_id ?? null, aktuelleAgentIdentityId(args.project, args.agent_id),
    ],
  );
  if(roh)await trageShellDemaskierungEin(res.rows[0].id,args.project,roh.demaskierung);
  // P22-T243: grosse stdio-Ausgabe vollstaendig in Teilen ablegen (Schalter shell_ausgabe_voll), output wird der Kopf.
  if (vollText !== null) {
    try {
      if (await speichereShellAusgabeText(res.rows[0].id, args.project, vollText)) {
        const ab = await schliesseShellAusgabeAb(res.rows[0].id);
        await pool.query('UPDATE shell_jobs SET output=$2,output_truncated=$3 WHERE id=$1', [res.rows[0].id, ab.kopf, ab.stand !== 'vollstaendig']);
      }
    } catch (error) {
      const code = (error as { code?: unknown })?.code;
      console.error('[shell-queue] volle Ausgabe (stdio) nicht abgelegt:', res.rows[0].id, typeof code === 'string' && /^[a-z0-9_]+$/i.test(code) ? code : 'unknown');
    }
  }
  return { id: res.rows[0].id };
}

/** Zaehlt Newlines im Output — billig (eine Iteration). */
function countLines(s: string | null | undefined): number {
  if (!s) return 0;
  // Kein newline am Ende? trotzdem 1 Zeile.
  let n = 1;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) === 10) n++;
  // Trailing newline → letzte "leere" Zeile nicht zaehlen.
  if (s.charCodeAt(s.length - 1) === 10) n--;
  return Math.max(0, n);
}

export interface ShellJobSummary {
  id: string;
  project: string;
  agent_id: string | null;
  owner_identity_id?: string | null;
  cancelled_by_identity_id?: string | null;
  command: string;
  cwd_relative: string | null;
  status: ShellJobRow['status'];
  exit_code: number | null;
  tail: string[] | null;
  error: string | null;
  message: string | null;
  output_truncated: boolean | null;
  output_line_count: number;
  stream_id: string | null;
  /** "mcp_local" | "daemon-<hostname>-<pid>" — woher kam der Job. */
  source: string | null;
  created_at: Date;
  completed_at: Date | null;
}

/**
 * History-Lookup: liefert die letzten N Jobs eines Projekts (oder ueber alle
 * Projekte falls project=undefined). Sortiert nach created_at DESC.
 *
 * Returnt KEIN output-Feld — die Liste soll klein bleiben. output_line_count
 * gibt der KI aber an wie gross der jeweilige Log ist und ob ein detail-
 * Lookup mit `get` oder `log` lohnt.
 */
export async function getShellJobs(opts: {
  /** Nur MCP: begrenzte Vorschau; interne/HTTP-Leser behalten die vollständige Summary. */
  anzeige?: 'kompakt';
  project?: string;
  limit?: number;
  offset?: number;
  status?: ShellJobRow['status'];
}): Promise<ShellJobSummary[]> {
  const pool = getPool();
  const limit = Math.max(1, Math.min(opts.limit ?? 20, 200));
  const offset = Math.max(0, opts.offset ?? 0);

  const conditions: string[] = [];
  const params: unknown[] = [];
  if (opts.project) { params.push(opts.project); conditions.push(`project = $${params.length}`); }
  if (opts.status)  { params.push(opts.status);  conditions.push(`status = $${params.length}`); }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(limit, offset);

  // length(output) - length(replace(output, E'\n', '')) zaehlt Newlines in PG
  // direkt — billig + spart Datenuebertragung des output-TEXT-Felds.
  const { rows } = await pool.query(
    `SELECT id, project, agent_id, owner_identity_id, cancelled_by_identity_id, command, cwd_relative, status, exit_code, tail, error,
            message, output_truncated, stream_id, claimed_by AS source,
            created_at, completed_at,
            CASE WHEN sicherung->'audit'->>'entscheidung'='bestaetigt' THEN sicherung->'audit'->>'grund' END AS bestaetigt_grund,
            sicherung->'demaskierung'->>'grund' AS demaskiert_grund,
            CASE
              WHEN COALESCE(ausgabe_teile, 0) > 0 THEN (ausgabe_zeilen + CASE WHEN ausgabe_offen THEN 1 ELSE 0 END)::int
              WHEN output IS NULL OR output = '' THEN 0
              WHEN substring(output FROM length(output) FOR 1) = E'\n'
                THEN length(output) - length(replace(output, E'\n', ''))
              ELSE length(output) - length(replace(output, E'\n', '')) + 1
            END AS output_line_count
     FROM shell_jobs
     ${where}
     ORDER BY created_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  // P10-T73: Gruende bestaetigter Ausfuehrung/Demaskierung nur zeigen, wenn vorhanden (sonst unveraenderte Form).
  for(const row of rows)for(const k of ['bestaetigt_grund','demaskiert_grund','owner_identity_id','cancelled_by_identity_id'])if(row[k]===null||row[k]===undefined)delete row[k];
  const jobs = await Promise.all(rows.map(row=>maskiereShellAntwort(row.project,row))) as ShellJobSummary[];
  return opts.anzeige === 'kompakt' ? jobs.map(shellHistoryAnzeige) : jobs;
}

/** Laufende Claims genau dieser Daemon-Instanz; Recovery beurteilt den lokalen Prozesszustand. */
export async function listeEigeneLaufendeShellJobs(claimedBy: string): Promise<ShellJobRow[]> {
  return (await getPool().query<ShellJobRow>(
    "SELECT * FROM shell_jobs WHERE status='running' AND claimed_by=$1", [claimedBy],
  )).rows;
}

export interface ShellJobDetail extends ShellJobRow {
  output_line_count: number;
}

/**
 * Holt einen einzelnen Job inklusive vollem Output (falls vorhanden).
 * Fuer das Detail-Lookup einer KI nach `history`.
 */
/**
 * Raeumt Jobs auf, die beim letzten Daemon-Lauf dieses Hosts noch 'running' waren.
 *
 * WARUM: Der Kindprozess haengt am Daemon. Startet der Daemon neu, verliert der
 * Job seinen exit-Handler — niemand schreibt je ein Ergebnis, und er steht bis in
 * alle Ewigkeit auf 'running'. Real beobachtet am 08.08.2026: ein Testjob blieb
 * nach einem Tray-Neustart dauerhaft haengen, waehrend sein Prozess als Waise
 * weiterlief. JEDER Daemon-Neustart erzeugt solche Leichen.
 *
 * Der Filter geht ueber den HOSTNAMEN, nicht die volle Daemon-ID: die enthaelt
 * die PID und ist nach dem Neustart eine andere. Zwei Daemons auf demselben Host
 * gibt es nicht — main.ts erzwingt Single-Instance ueber daemon.pid.
 *
 * Der Prozess selbst wird NICHT angefasst: er ist verwaist, seine Prozessgruppe
 * kennen wir nach dem Neustart nicht mehr. Hier wird nur der Datenbankstand
 * ehrlich gemacht.
 */
export async function reapOrphanedRunningJobs(hostname: string): Promise<number> {
  const pool = getPool();
  const res = await pool.query<{ id: string }>(
    `UPDATE shell_jobs
     SET status = 'failed',
         error = COALESCE(error, 'daemon_restart'),
         message = COALESCE(message,
           'Der Daemon wurde neu gestartet, waehrend dieser Job lief. Sein Ergebnis ist verloren — '
           || 'der Prozess kann als Waise weitergelaufen sein. Bitte das Kommando erneut schicken.'),
         completed_at = NOW(),
         updated_at = NOW()
     WHERE status = 'running'
       AND claimed_by LIKE $1
     RETURNING id`,
    [`daemon-${hostname}-%`],
  );
  for (const row of res.rows) {
    // Wartende aufwecken, sonst haengen sie an einem Job der nie fertig wird.
    await pool.query(`SELECT pg_notify($1, $2)`, [doneChannelForJob(row.id), 'failed']);
  }
  return res.rowCount ?? 0;
}

export function getShellJobById(id: string): Promise<ShellJobDetail | null>;
export function getShellJobById(id: string, optionen: { anzeige: 'kompakt' | 'full'; betrachter?: string | null }): Promise<ShellJobAnzeige | null>;
export async function getShellJobById(id: string, optionen?: { anzeige: 'kompakt' | 'full'; betrachter?: string | null }): Promise<ShellJobDetail | ShellJobAnzeige | null> {
  const pool = getPool();
  const { rows } = await pool.query<ShellJobRow>(
    `SELECT * FROM shell_jobs WHERE id = $1`,
    [id],
  );
  if (rows.length === 0) return null;
  const row = rows[0];
  if(!row.owner_identity_id) delete row.owner_identity_id;
  if(!row.cancelled_by_identity_id) delete row.cancelled_by_identity_id;
  // E5: Die Bindung gehört zum Claim, nie zur Jobanzeige (auch nicht "full").
  const {sicherung:gespeichert,teilprojekt_freigabe_id:_intern,...normal}=row;
  // P10-T73 H3: eine offene Rueckfrage-ID sieht nur der Agent, der sie ausgeloest hat (Bindung bleibt agent_id).
  const sicherung=gespeichert&&!(optionen?.betrachter && (aktuelleAgentIdentityId(row.project,optionen.betrachter) ? aktuelleAgentIdentityId(row.project,optionen.betrachter)===row.owner_identity_id : !row.owner_identity_id && optionen.betrachter===row.agent_id))?ohneRueckfrageId(gespeichert):gespeichert;
  const sichtbar=sicherung?.antwort||sicherung?.anfrage?.bestaetigt||sicherung?.anfrage?.shell||(sicherung as {demaskierung?:unknown}|null|undefined)?.demaskierung;
  const zeilen = row.ausgabe_teile ? Number(row.ausgabe_zeilen ?? 0) + (row.ausgabe_offen ? 1 : 0) : countLines(row.output);
  const job = await maskiereShellAntwort(row.project,{ ...normal,...(sichtbar?{sicherung}:{}), output_line_count: zeilen });
  if (optionen) {
    // P22-T243: MCP-Anzeige nie mit der ganzen Ausgabe (Schalter shell_ausgabe_voll): Kopf + Ende + Verweis auf log.
    try {
      const anzeige = await shellAusgabeAnzeige(job);
      if (anzeige) { (job as ShellJobDetail & { ausgabe?: unknown }).ausgabe = anzeige; job.output = null; }
    } catch (error) {
      console.error('[shell-queue] Ausgabe-Anzeige fehlgeschlagen:', id, error instanceof Error ? error.message.slice(0, 120) : 'unknown');
    }
  }
  return optionen ? shellJobAnzeige(job, optionen.anzeige) : job;
}

/** P10-T73 H3: bestaetigung_id/gueltig_bis und mitgeschickte Bestaetigungs-IDs aus der Anzeige entfernen. */
function ohneRueckfrageId(s: ShellJobSicherung): ShellJobSicherung {
  const kopie = JSON.parse(JSON.stringify(s)) as ShellJobSicherung & { antwort?: Record<string, unknown>; anfrage?: Record<string, unknown> };
  if (kopie.antwort) { delete (kopie.antwort as Record<string, unknown>).bestaetigung_id; delete (kopie.antwort as Record<string, unknown>).gueltig_bis; }
  const anfrage = kopie.anfrage as Record<string, Record<string, unknown> | undefined> | undefined;
  if (anfrage?.bestaetigung) delete anfrage.bestaetigung.id;
  return kopie;
}

/**
 * Liefert eine Zeilen-Range aus dem Output eines Jobs.
 * fromLine/toLine sind 1-basiert, beide inklusiv. Default: erste 100 Zeilen.
 */
export async function getShellJobLogLines(
  id: string,
  fromLine?: number,
  toLine?: number,
): Promise<ShellLogBereich | null> {
  // P22-T243: mit Schalter shell_ausgabe_voll ueber den vollen Bestand, gedeckelt und mit Hinweis; sonst Altweg.
  const voll = await leseShellAusgabeBereich(id, fromLine, toLine);
  if (voll !== undefined) return voll;
  const job = await getShellJobById(id);
  if (!job) return null;
  const all = (job.output ?? '').split('\n');
  // Trailing leere Zeile durch \n am Ende entfernen
  if (all.length > 0 && all[all.length - 1] === '') all.pop();
  const total = all.length;
  const from = Math.max(1, fromLine ?? 1);
  const to = Math.min(total, toLine ?? from + 99);
  const lines = total === 0 ? [] : all.slice(from - 1, to);
  return { found: true, total_lines: total, from_line: from, to_line: to, lines,...(job.message?.match(/maskiert:\s*(\d+) Werte/)?{maskiert:Number(job.message.match(/maskiert:\s*(\d+) Werte/)![1])}:{}) };
}

/**
 * Sucht im Output eines Jobs. Modi:
 *   - regex=true: Pattern als RegExp interpretiert
 *   - sonst: Substring-Match (case-insensitive default).
 *
 * Zahlen-Suche: einfach query="42" mit substring → findet alle Zeilen mit "42".
 */
export async function searchShellJobLog(
  id: string,
  query: string,
  opts: ShellLogSucheOptionen = {},
): Promise<ShellLogSuche | null> {
  // P22-T243: mit Schalter shell_ausgabe_voll Suche ueber den VOLLEN Bestand (kontext_zeilen, filter, Bereich, Hinweis).
  const voll = await sucheShellAusgabe(id, query || undefined, opts);
  if (voll !== undefined) return voll;
  const job = await getShellJobById(id);
  if (!job) return null;
  const all = (job.output ?? '').split('\n');
  if (all.length > 0 && all[all.length - 1] === '') all.pop();
  const total = all.length;
  if (!query) {
    return { found: true, total_lines: total, total_matches: 0, matches: [], truncated: false, error: 'query_fehlt',
      message: 'log-Suche braucht query; filter (fehler|warnungen) gibt es erst mit dem Produkt-Schalter shell_ausgabe_voll.' };
  }

  const max = Math.max(1, Math.min(opts.max_matches ?? 200, 2000));
  const matches: Array<{ line_number: number; content: string }> = [];
  let totalMatches = 0;

  let test: (s: string) => boolean;
  if (opts.regex) {
    const re = new RegExp(query, opts.case_sensitive ? '' : 'i');
    test = (s) => re.test(s);
  } else if (opts.case_sensitive) {
    test = (s) => s.includes(query);
  } else {
    const q = query.toLowerCase();
    test = (s) => s.toLowerCase().includes(q);
  }

  for (let i = 0; i < total; i++) {
    if (test(all[i])) {
      totalMatches++;
      if (matches.length < max) matches.push({ line_number: i + 1, content: all[i] });
    }
  }

  return {
    found: true,
    total_lines: total,
    total_matches: totalMatches,
    matches,
    truncated: totalMatches > matches.length,
    ...(job.message?.match(/maskiert:\s*(\d+) Werte/)?{maskiert:Number(job.message.match(/maskiert:\s*(\d+) Werte/)![1])}:{}),
  };
}

/**
 * SH-2: Die Frist lag frueher bei 30 Sekunden. Das passte, solange ein Job
 * entweder sofort geclaimt wurde oder gar nicht. Seit es eine Slot-Warteschlange
 * gibt, darf ein Job legitim warten — und 30 s haetten genau diese wartenden
 * Auftraege stillschweigend als 'rejected' weggeraeumt.
 *
 * Die Frist liegt jetzt ueber der harten Obergrenze eines Jobs (3 h), damit auch
 * der ungluecklichste Wartefall durchkommt: alle Slots belegt, jeder Vorlaeufer
 * laeuft bis zum Anschlag.
 *
 * Der urspruengliche Zweck bleibt erhalten — Jobs, die fuer ein inaktives Projekt
 * eingereiht wurden, sollen nicht Stunden spaeter losfahren. Die eigentliche
 * Absicherung dafuer ist aber ohnehin das Aktivitaets-Gate in execShellInProject,
 * das beim Ausfuehren prueft und den Job sonst als 'rejected' beendet.
 */
export const EXPIRE_PENDING_AFTER_SEC = 4 * 60 * 60;

export async function expirePendingShellJobs(maxAgeSec: number = EXPIRE_PENDING_AFTER_SEC): Promise<number> {
  const pool = getPool();
  const res = await pool.query<{ id: string }>(
    `UPDATE shell_jobs
     SET status = 'rejected',
         error = CASE WHEN teilprojekt_freigabe_id IS NOT NULL THEN 'freigabe_abgelaufen' ELSE 'expired' END,
         message = CASE WHEN teilprojekt_freigabe_id IS NOT NULL THEN
           'Freigabe des Teilprojekts abgelaufen oder entzogen. Bitte eine neue Vorschau erstellen.'
         ELSE 'Job wurde nie ausgefuehrt und ist nach ' || ROUND($1::numeric / 3600, 1)::text || ' h verfallen. Haeufigste Ursache: das Projekt war auf dem Ziel-PC nicht aktiv (im Tray aktivieren). Kommando danach erneut schicken.' END,
         completed_at = NOW(),
         updated_at = NOW()
     WHERE status = 'pending'
       AND ((teilprojekt_freigabe_id IS NULL AND created_at < NOW() - ($1::integer * interval '1 second'))
         OR (teilprojekt_freigabe_id IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM teilprojekt_freigaben f
            WHERE f.id = shell_jobs.teilprojekt_freigabe_id AND f.shell_job_id = shell_jobs.id
              AND f.gueltig_bis > statement_timestamp()
         )))
     RETURNING id`,
    [maxAgeSec],
  );
  for (const row of res.rows) {
    await pool.query(`SELECT pg_notify($1, $2)`, [doneChannelForJob(row.id), 'rejected']);
  }
  return res.rows.length;
}

