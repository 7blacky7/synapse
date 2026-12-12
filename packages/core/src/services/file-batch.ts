/**
 * MODUL: Multi-File Edit-Plans (Plan/Commit-Phase)
 *
 * ZWECK: Eine KI/Agent reicht eine Liste von Edit-Operationen ueber mehrere
 *        Dateien ein (`planBatch`). Der Server liest alle betroffenen Dateien,
 *        wendet die Ops in einem Trockenlauf an, erfasst Hashes + Previews und
 *        speichert das Ganze als Plan. Mit `commitBatch(plan_id)` werden die
 *        Aenderungen atomar (PG-TX) angewendet — vorher wird per Hash-Check
 *        gegen den aktuellen Stand verifiziert. Bei Mismatch -> STALE-Antwort.
 *
 * VERSIONIERUNG: Beim Commit wird in `updateFileInPg` der `batch_id`-Parameter
 *        gesetzt. Damit tragen alle erzeugten file_versions-Snapshots
 *        dieselbe `batch_id` und koennen via `restoreBatch` gemeinsam
 *        zurueckgerollt werden.
 *
 * SCOPE: Hash-basierter Konflikt-Check, CE-2-Reservations-Split und
 *        persistentes CE-5-PLAN_READY-Inbox-Event. Kein Auto-Rebase.
 */

import type { PoolClient } from 'pg';
import { CoeditRegionSpur } from './file-coedit-regionen.js';
import {pruefeFsDrift,FsDriftFehler,fsDriftAntwort,fsPruefungNachCommit,fsPruefungFuerAntwort,type FsPruefung} from './file-fs-drift.js';
// P6-T53: ausgelagerte Ops (Co-Edit-Waits des Plans) in plan_status und commit, aus PG.
import { ausgelagertFeld } from './file-plan-ausgelagert.js';
// P6-T55: Doppel-Waits (Retry nach Timeout) erkennen, coedit_ready nie daran haengen lassen.
import { doppelWaitTokens } from './file-coedit-doppel.js';
import { EventEmitter } from 'node:events';
import { dbIdleTransaktionTimeoutMs, getPool } from '../db/client.js';
import { daemonUebersicht, sendeAnDaemon } from './daemon-bruecke.js';
import { aktuellerAgentPrincipal, aktuellerAgentAufruf, leseAgentBezugModus, mitAgentAufrufKontext } from './agent-bezug.js';
import { dateiAgentIdentityId as aktuelleAgentIdentityId, dateiAgentName, mitFileAgentBezug, fileAgentKey, fileCallerKey, fileIdentitySql, fileAgentSql, fileCallerSql, reservierungsQuelle } from './file-agent-bezug.js';
import { resolveAgentId as resolveActorName } from './agent-id-resolver.js';
function resolveAgentId(name?:string|null):string|null { return dateiAgentName() ?? resolveActorName(name); }
import { resolveProjectTaskId } from './task-id-resolver.js';
import { darfKoordinatorOderUser } from './rollen-pruefung.js';
import { aktuelleUserHerkunft } from './user-herkunft.js';
import { merkeFileTaskVersion } from './file-task-zuordnung.js';
import { pruefeUpdateAnker } from './update-anker.js';
import { emitEventOnce } from './events.js';
import {
  contentHash,
  searchReplace,
  searchReplaceBatch,
  searchReplaceEindeutig,
  findeTreffer,
  trefferFehlerMeldung,
  replaceLines,
  insertAfterLine,
  deleteLines,
  updateFileInPg,
  createFileInPg,
  softDeleteFile,
  getFileContentFromPg,
} from './code-write.js';
import type { BatchEdit, DateiSchreibTransaktion } from './code-write.js';
import { enqueueParseAndEmbed } from './code.js';
import { entmaskiereSensibleDatei, envHinweiseFuerBatch, istMaskierteDatei, maskiereDatei, maskiereEnvDiff, maskiereEnvOp, schwaerzeEnvWerteInAntwort } from './env-maske.js';
import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import {
  pruefePlanDateien,
  speicherePlanBefunde,
  ladePlanBefunde,
  commitSperre,
  opGateBefunde,
  quittiereBefunde,
  befundUebersicht,
  type PlanBefund,
  type PlanPruefung,
  type PruefDatei,
} from './plan-befunde.js';
import { aenderungsBereiche, dateiDiff, diffMaxZeichen, diffMaxZeilen, diffText, zeilenZuordnung, type Bereich, type DateiDiff } from './file-diff.js';
import { normalisiereOps } from './projekt-pfad.js';
import { meldeFehlerfall } from './erklaerungen.js';
import { registriereBuildCommitAusfuehrer, reiheCommitEin, buildWarteschlangeLaenge, laeuftAusBuildWarteschlange, merkeBuildNachlaufVor, type BuildPlanErgebnis } from './build-pruefung.js';
import {
  findForeignActiveReservationPrimaries,
  getReservationTtlConfig,
  refreshReservationTtlsForFiles,
  type ForeignActiveReservationPrimary,
} from './file-reservations.js';
import { lesePlanloseReservierungen, type PlanloseReservierung } from './file-reservation-intents.js';
// P22-T199: Co-Edit ohne Gate (Schalter, Op-Zustaende), Gate-Frist und Pruefwerte als PG-Einstellung.
import { coeditOhneGate } from './coedit-methode.js';
import { bewerteOps, kommitKandidaten, leseOpZustaende, type CoeditZustandWerkzeuge, type OpZustand, type OpZustandArt } from './file-coedit-zustand.js';
import { coeditAktivFrist } from './agent-ausweis-fristen.js';
import { lesePlanPruefEinstellungen } from './plan-pruef-einstellungen.js';
// P22-T201: Schattenstand-Puffer je Plan und Datei (Co-Edit ohne Gate).
import { holePuffer, legePufferAb, verwerfeSchattenPuffer, zaehleSchattenPuffer, schattenPufferStatus, type SchattenPufferArt } from './coedit-schatten-puffer.js';
// P22-T217: veraltete Zeilen-Ops mit eindeutigem Anker umrechnen (Schalter anker_umrechnung, Standard AUS).
import { ankerUmrechnungAn, ankerUmrechnungVorbereiten, ankerUmrechnungImPlan, ankerFundstellenText, ergaenzeAnkerVorschau, type AnkerUmrechnung } from './anker-umrechnung.js';

/**
 * Keine Beschraenkung beim Aendern (User-Vorgabe 29.09.2026): so viele Ops je plan/coedit_add,
 * dass die Grenze praktisch nie greift (vorher 100). Sie faengt nur noch versehentliche
 * Endlos-Erzeugung ab. Gemessen: 2.000 Ops in einem Plan (siehe file-batch-grenzen.test.mjs).
 */
export const MAX_OPS_JE_AUFRUF = 10_000;

/** Hash eines leeren Strings — Marker fuer "Datei existiert (noch) nicht". */
const EMPTY_CONTENT_HASH = contentHash('');

/** P6-T33: maximale Commit-Wartezeit fuer den Daemon-Hashvergleich (0..30 s, Default 5 s). */
function commitSyncWartezeitMs(): number {
  const sekunden = Number(process.env.SYNAPSE_COMMIT_WAIT_SYNC_MAX_SECONDS ?? 5);
  return Number.isFinite(sekunden) ? Math.max(0, Math.min(30, sekunden)) * 1000 : 5_000;
}

type CommitSyncStatus = 'ja' | 'nein' | 'unbekannt';
type CommitSyncDatei = Extract<CommitBatchResult, { success: true }>['files'][number];

async function commitDateiAufPlatteWarten(
  project: string,
  datei: CommitSyncDatei,
  host: string,
  deadline: number,
): Promise<CommitSyncStatus> {
  let lesbarerStand = false;
  while (Date.now() < deadline) {
    try {
      const rest = Math.max(1, deadline - Date.now());
      const { ergebnis } = await sendeAnDaemon('sync_datei', { project, file_path: datei.file_path }, host, Math.min(750, rest));
      const platte = ergebnis.platte as Record<string, unknown> | undefined;
      if (ergebnis.success !== true || !platte || typeof platte.existiert !== 'boolean') return 'unbekannt';
      if (datei.deleted) {
        lesbarerStand = true;
        if (platte.existiert === false) return 'ja';
      } else if (platte.existiert === false) {
        // Ein bestaetigt fehlender Pfad ist ein lesbarer, noch nicht synchroner Stand.
        // Bis zur Frist weiter warten: der Poller kann die Datei noch nachholen.
        lesbarerStand = true;
      } else if (typeof platte.sha256 === 'string') {
        lesbarerStand = true;
        if (platte.sha256 === datei.hash) return 'ja';
      } else {
        return 'unbekannt';
      }
    } catch {
      return 'unbekannt';
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(200, Math.max(1, deadline - Date.now()))));
  }
  return lesbarerStand ? 'nein' : 'unbekannt';
}

async function commitDateienAufPlatteWarten(
  project: string,
  dateien: CommitSyncDatei[],
  maxMs: number,
): Promise<Map<string, CommitSyncStatus>> {
  const daemons = daemonUebersicht().filter((daemon) => daemon.verbunden);
  const ergebnis = new Map<string, CommitSyncStatus>(dateien.map((datei) => [datei.file_path, 'unbekannt']));
  if (daemons.length !== 1 || maxMs <= 0) return ergebnis;
  const deadline = Date.now() + maxMs;
  let index = 0;
  const worker = async () => {
    while (index < dateien.length) {
      const datei = dateien[index++];
      ergebnis.set(datei.file_path, await commitDateiAufPlatteWarten(project, datei, daemons[0].host, deadline));
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, dateien.length) }, () => worker()));
  return ergebnis;
}

export type FileBatchStatus = 'open' | 'committed' | 'cancelled' | 'expired' | 'stale' | 'conflict';

export type FileBatchOpAction =
  | 'create'
  | 'update'
  | 'search_replace'
  | 'search_replace_batch'
  | 'replace_lines'
  | 'insert_after'
  | 'delete_lines'
  | 'delete'
  | 'move'
  | 'copy';

/** Eingabe-Format einer Op im Plan. */
export interface FileBatchOp {
  file_path: string;
  action: FileBatchOpAction;
  /** Serverseitig gesetzte Herkunft im gemeinsamen Plan; Input-Werte werden nie vertraut. */
  agent_id?: string;
  author_identity_id?: string;
  /** Stabile CE-2-Quellidentitaet fuer Cross-Wait-Dedup (nur intern gespeichert). */
  coedit_source_plan_id?: string;
  coedit_source_op_index?: number;
  /** Optionale Per-Op-Begruendung; ueberschreibt Plan-Top-Level-reason fuer diese Datei. */
  reason?: string;
  /** P6-T24: validierte Task-UUID am Plan oder pro Op. */
  task_id?: string;
  /** update */
  content?: string;
  /** search_replace */
  search?: string;
  replace?: string;
  replace_all?: boolean;
  /** P6-T54: search ist ein regulaerer Ausdruck (regex-ersetzung.ts), Ersatz mit $1 usw.; flags i/m/s/u/y. */
  regex?: boolean;
  flags?: string;
  /** P6-T54: Glob-Op ueber der Treffer-Obergrenze trotzdem planen (regex-glob.ts). */
  bestaetigt?: boolean;
  /** search_replace_batch */
  edits?: BatchEdit[];
  /** replace_lines, delete_lines */
  line_start?: number;
  line_end?: number;
  /** insert_after — after_line=0 = am Anfang */
  after_line?: number;
  /** move + copy — Ziel-Pfad. Muss bei move noch nicht existieren; bei copy darf
      der Zielpfad noch nicht existieren (sonst Konflikt im plan-Trockenlauf). */
  new_path?: string;
  /**
   * Steuert wie line-basierte Ops (replace_lines, insert_after, delete_lines)
   * appliziert werden, wenn mehrere Ops auf derselben Datei sitzen.
   *
   * - 'auto' (Default): line-Ops auf einer Datei werden intern in absteigender
   *   Reihenfolge nach line_start angewendet, sodass User absolute Zeilen aus
   *   dem Snapshot VOR dem Plan angeben kann (kein manuelles Shift-Tracking).
   * - 'absolute': Op wird in der vom Plan angegebenen Reihenfolge appliziert
   *   und Zeilen-Argumente werden auf den AKTUELLEN Buffer-Stand bezogen
   *   (klassisches sequentielles Verhalten — fuer Edge-Cases wo User bewusst
   *   nach einem vorausgehenden Edit weitere Ops feintunen will).
   *
   * Hinweis: Single-Op-Plaene verhalten sich identisch in beiden Modi.
   */
  shift_mode?: 'auto' | 'absolute';
  /**
   * IDEA-4: Optional Anchor-Verifikation vor Op-Anwendung.
   * Pre-flight Check: pruefe dass die Ziel-Zeile (line_start fuer replace/delete,
   * after_line fuer insert) den angegebenen Text enthaelt. Mismatch -> harter
   * Error mit Zeilen-Info, KEINE Mutation.
   *
   * - anchor_text: exakter String-Match (target.trim() === anchor.trim())
   * - anchor_contains: Substring-Match (target.includes(anchor))
   *
   * KEIN MUSS — wenn beide undefined: kein Check, Verhalten wie zuvor.
   * Schuetzt vor Drift zwischen plan() und commit() wenn Datei extern geaendert.
   */
  anchor_text?: string;
  anchor_contains?: string;
  /**
   * P22-T199 (SOLL 5, nur Schalter coedit_ohne_gate EIN): optionale Gruppe zusammengehoeriger Ops desselben Autors.
   * Eine Gruppe wird nur vollstaendig und gueltig committet und haelt nur sich selbst zurueck; ohne gruppe ist jede
   * Op eigenstaendig. Bei Schalter AUS gespeichert, aber ohne Wirkung.
   */
  gruppe?: string;
  /**
   * Nur fuer action='create': wenn true und die Datei existiert bereits,
   * wird die Op als 'update' (Komplett-Ersetzung) behandelt statt zu failen.
   * Default false — sicheres Default-Verhalten (Schutz vor versehentlichem
   * Ueberschreiben). KI soll upsert:true nur setzen wenn sie wirklich
   * "create oder ueberschreiben" meint.
   */
  upsert?: boolean;
}

/**
 * Helper: liefert das Start-Linien-Argument fuer eine Op (fuer Reverse-Order
 * Sortierung und Overlap-Check). Liefert undefined fuer Ops ohne Line-Bezug.
 */
function lineStartOf(op: FileBatchOp): number | undefined {
  switch (op.action) {
    case 'replace_lines':
    case 'delete_lines':
      return op.line_start;
    case 'insert_after':
      return op.after_line;
    default:
      return undefined;
  }
}

/**
 * Helper: liefert den End-Linien-Wert fuer Range-Vergleich. insert_after wird
 * als punktuelle Operation an der Zeile after_line behandelt (range = [n,n]).
 */
function lineEndOf(op: FileBatchOp): number | undefined {
  switch (op.action) {
    case 'replace_lines':
    case 'delete_lines':
      return op.line_end;
    case 'insert_after':
      return op.after_line;
    default:
      return undefined;
  }
}

/**
 * Pre-flight Check + Reorder fuer Multi-Op-Plaene.
 *
 * Schritt 1: Per file_path werden alle line-Ops gesammelt. Liegen zwei Ranges
 *            ueberlappend (gilt nicht fuer 'absolute'-Mode-Ops, weil der User
 *            dort bewusst auf den shifted-Stand zielt) → harter Error VOR der
 *            ersten Mutation.
 * Schritt 2: 'auto' line-Ops werden in absteigender Reihenfolge nach
 *            line_start sortiert (stable: Original-Index-Tiebreaker). Non-line
 *            Ops und 'absolute'-Ops behalten ihre Reihenfolge — sie werden an
 *            den Stellen eingesetzt an denen sie urspruenglich standen.
 *
 * Ergebnis: Array von Ops in Apply-Reihenfolge inkl. originalIndex (fuer
 *           Preview-Mapping). Fuer Single-Op-Plaene oder Plaene ohne Multi-Op
 *           pro Datei ist die Reihenfolge identisch zur Eingabe.
 */
export function prepareOpsForApply(ops: FileBatchOp[]): Array<{ op: FileBatchOp; originalIndex: number }> {
  const indexed = ops.map((op, originalIndex) => ({ op, originalIndex }));

  // 1. Overlap-Pre-Flight pro Datei. Nur 'auto' line-Ops zaehlen — 'absolute'
  //    Ops sind explizit User-gesteuert (= legitim auf shifted-Stand zielend).
  const byFileAuto = new Map<string, Array<{ op: FileBatchOp; originalIndex: number; start: number; end: number }>>();
  for (const entry of indexed) {
    const mode = entry.op.shift_mode ?? 'auto';
    if (mode !== 'auto') continue;
    const start = lineStartOf(entry.op);
    const end = lineEndOf(entry.op);
    if (start === undefined || end === undefined) continue;
    const list = byFileAuto.get(entry.op.file_path) ?? [];
    list.push({ ...entry, start, end });
    byFileAuto.set(entry.op.file_path, list);
  }
  for (const [filePath, list] of byFileAuto) {
    if (list.length < 2) continue;
    // Sortieren nach start, dann paarweise vergleichen.
    const sorted = [...list].sort((a, b) => a.start - b.start || a.originalIndex - b.originalIndex);
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      const curr = sorted[i];
      // Bei insert_after sind start==end (Punkt); bei replace_lines/delete_lines start..end
      // Ueberlappung wenn curr.start <= prev.end. Gleiche Punkt-Inserts auf derselben Zeile sind erlaubt
      // (insert_after(50) + insert_after(50)) — zwei reine Inserts in absteigender Reihenfolge geben
      // sauberes Ergebnis. Daher: gleicher start ist nur dann Overlap, wenn mind. eine Op ein Range ist.
      const prevIsPoint = prev.op.action === 'insert_after';
      const currIsPoint = curr.op.action === 'insert_after';
      const overlap = prevIsPoint && currIsPoint
        ? false // zwei Inserts auf identischer Zeile sind ok
        : curr.start <= prev.end;
      if (overlap) {
        throw new Error(
          `overlapping ranges in batch fuer "${filePath}": ` +
          `Op #${prev.originalIndex} (${prev.op.action} ${prev.start}-${prev.end}) und ` +
          `Op #${curr.originalIndex} (${curr.op.action} ${curr.start}-${curr.end}). ` +
          `Setze shift_mode='absolute' auf einer der Ops wenn das gewollt ist, oder verschmelze sie.`,
        );
      }
    }
  }

  // 2. Reorder: alle 'auto' line-Ops auf einer Datei in absteigender start-Reihenfolge
  //    an den Positionen platzieren, an denen vorher die line-Ops dieser Datei standen.
  //    Non-line Ops und 'absolute'-Ops bleiben an ihrer Original-Position.
  const result: Array<{ op: FileBatchOp; originalIndex: number }> = [...indexed];
  // Pro Datei: Indizes der 'auto' line-Ops einsammeln, in der Reihenfolge in der sie auftreten.
  const autoLineSlotsByFile = new Map<string, number[]>();
  for (let i = 0; i < indexed.length; i++) {
    const entry = indexed[i];
    const mode = entry.op.shift_mode ?? 'auto';
    if (mode !== 'auto') continue;
    if (lineStartOf(entry.op) === undefined) continue;
    const slots = autoLineSlotsByFile.get(entry.op.file_path) ?? [];
    slots.push(i);
    autoLineSlotsByFile.set(entry.op.file_path, slots);
  }
  for (const [, slots] of autoLineSlotsByFile) {
    if (slots.length < 2) continue;
    // Hole die zugehoerigen Ops, sortiere absteigend, schreibe sie in dieselben Slots zurueck.
    const opsAtSlots = slots.map((slotIdx) => indexed[slotIdx]);
    const sortedDesc = [...opsAtSlots].sort((a, b) => {
      const sa = lineStartOf(a.op) ?? 0;
      const sb = lineStartOf(b.op) ?? 0;
      if (sb !== sa) return sb - sa;
      return a.originalIndex - b.originalIndex;
    });
    for (let k = 0; k < slots.length; k++) {
      result[slots[k]] = sortedDesc[k];
    }
  }
  return result;
}

/** Pro Op gespeicherte Preview-Info — was wuerde sich aendern. */
export interface OpPreview {
  index: number;
  file_path: string;
  action: FileBatchOpAction;
  ok: boolean;
  /** UTF-8-Bytes vorher / nachher der einzelnen Op (im Plan-Trockenlauf) — beide
      Werte in DERSELBEN Einheit, siehe utf8Bytes(). */
  size_before?: number;
  size_after?: number;
  /** Erste 200 Zeichen des Diff-Kontexts (best effort) */
  context?: string;
  error?: string;
  /** P22-T198: Vorschau nennt die Op, die einen Ganzdateibereich erzeugt. */
  coedit_ganzdatei?: { op_index: number; file_path: string; grund: string };
  /** Nur im Rueckzugsprotokoll: der Plan, aus dem diese Op zurueckgezogen wurde. */
  withdrawn_from?: string;
  /** Nur an committeten Plaenen (V2 ohne Grenze): was diese Op auf ihrer Datei ersetzt hat. */
  zeilen?: ZeilenSplice;
  /** P22-T217 (Schalter anker_umrechnung): Op wurde per eindeutigem Anker von line_start von nach verschoben. */
  umgerechnet?: AnkerUmrechnung;
}

/**
 * V2 ohne Grenze (29.09.2026): exakter Zeilen-Spleiss einer Op beim commit. Die Op hat im Puffer
 * ihrer Datei (in Anwende-Reihenfolge seq) ab Zeile start (0-basiert) weg Zeilen durch neu Zeilen
 * ersetzt; vorher = Zeilenzahl davor, nach = content_hash der Datei nach dem ganzen commit. Aus
 * diesen Spleissen rechnet ein spaeter Beitrag seine Zeilen um — O(Ops), ohne Obergrenze.
 */
export interface ZeilenSplice {
  seq: number;
  start: number;
  weg: number;
  neu: number;
  vorher: number;
  nach?: string;
}

/** Rueckzug eigener Ops aus einem gemeinsamen Plan — nichts wird geloescht, nur markiert. */
export interface WithdrawalRecord {
  /** Eigener, verworfener Eintrag in file_batch_plans, der die Ops samt Begruendung haelt. */
  record_plan_id: string;
  by: string | null;
  at: string;
  reason: string | null;
  ops: Array<{
    agent_id: string | null;
    file_path: string;
    action: FileBatchOpAction;
    line_start?: number;
    line_end?: number;
    after_line?: number;
    reason?: string;
  }>;
}

export interface FileBatchPlanRow {
  id: string;
  project: string;
  owner_agent_id: string | null;
  owner_identity_id?: string | null;
  committed_by_identity_id?:string|null;
  cancelled_by_identity_id?:string|null;
  ops: FileBatchOp[];
  expected_hashes: Record<string, string>;
  previews: OpPreview[];
  status: FileBatchStatus;
  open_for_coedit: boolean;
  notify_channel: string | null;
  expires_at: string;
  created_at: string;
  committed_at: string | null;
  reason: string | null;
  /** P22-T199 (Schema 168): Zustand je Op bei Schalter coedit_ohne_gate EIN (file-coedit-zustand.ts); sonst NULL. */
  op_zustaende?: unknown;
  /** P22-T199: Teilcommit-Zeile - der offen gebliebene Plan, aus dem sie abgespalten wurde (id = batch_id). */
  aus_plan_id?: string | null;
  /** Nur von getBatchPlan gefuellt (P22-T199, Schalter coedit_ohne_gate EIN): Methode und Zustand je Op. */
  coedit_methode?: 'ohne_gate';
  offen?: OffeneOp[];
  /** Nur von getBatchPlan gefuellt (P22-T199): Teilcommits dieses Plans, je mit eigener batch_id. */
  teilcommits?: Array<{ batch_id: string; committed_at: string; ops: number; committed_by: string | null }>;
  /** Nur von getBatchPlan gefuellt: zurueckgezogene Ops (Rueckzugsprotokolle). */
  withdrawn?: WithdrawalRecord[];
  /** Nur von getBatchPlan gefuellt: Wait-/Ready-Status je Beitragendem (Befund 693bbf48 a). */
  contributions?: Array<{
    agent_id: string | null;
    wait_status: string;
    contributed_files: string[];
    no_change_files: string[];
    ready_at: string | null;
  }>;
  /** Nur von getBatchPlan gefuellt: aktuelle Cross-Agent-Ueberlappungen (nicht blockierend). */
  overlap_warnings?: CoeditConflictDetail[];
  /** Nur von getBatchPlan gefuellt (E1): auf wen ein commit gerade warten wuerde. */
  commit_wartet_auf?: CommitWaitingFor[];
  /** Nur von getBatchPlan gefuellt (Runde 3): reine Einfuegungen an derselben Stelle (INFO, kein Konflikt). */
  insert_notes?: CoeditInsertNote[];
  /** Nur von getBatchPlan gefuellt (Runde 3): die eigenen Waits dieses Plans (Traeger) mit Ziel. */
  coedit_waits?: Array<{
    wait_token: string;
    primary_agent: string;
    primary_identity_id?:string|null;
    target_plan_id: string | null;
    wait_status: string;
    shared_files: string[];
    contributed_files: string[];
    no_change_files: string[];
    coedit_source_op_indexes: number[];
    ausserhalb_zielplan?: string[];
    deferred_op_zuordnung?: Array<{ deferred_op_index: number; task_id: string | null; file_path: string; action: string }>;
  }>;
}

export interface CoeditWaitGroup {
  primary_agent: string;
  primary_identity_id?:string;
  shared_files: string[];
  wait_token: string;
  retry_after_seconds: number;
  expires_at: string;
  /** P6-T31: konkrete Recovery, wenn die Primaerreservierung noch keinen Zielplan hat. */
  handlungsanweisung?: string;
  /** Gesetzt, wenn der Wait in einen schon offenen gemeinsamen Plan fuehrt: Ziel fuer coedit_add. */
  target_plan_id?: string;
  /** P6-T55: inhaltsgleicher offener Wait desselben Wartenden auf dasselbe Ziel wurde wiederverwendet (kein zweiter angelegt). */
  vorhandener_wait?: { wait_token: string; source_plan_id: string; hinweis: string };
}

export interface PlanBatchResult {
  fs_pruefung?: FsPruefung;
  /** P6-T48: planlose fremde Reservierung ist ein Hinweis, kein Wait. */
  reservation_hint?: { files: PlanloseReservierung[]; message: string };
  plan_id: string;
  total_ops: number;
  files_touched: string[];
  expected_hashes: Record<string, string>;
  previews: OpPreview[];
  /** Nur bei Reservations-Ueberlappung vorhanden; ohne Overlap bleibt der Response unveraendert. */
  requested_total_ops?: number;
  deferred_ops?: number;
  coedit_waits?: CoeditWaitGroup[];
  /** V4: Ops, die in einen schon offenen eigenen Plan auf denselben Dateien angehaengt wurden. */
  merged_into?: Array<{ plan_id: string; ops: number; files: string[] }>;
  /** V4: Ueberlappung angehaengter Ops mit Ops anderer Agenten (nicht blockierend). */
  overlap_warnings?: CoeditConflictDetail[];
  /** Runde 3: statt eines zweiten leeren Traegers wurde der vorhandene wiederverwendet. */
  reused_carrier?: { plan_id: string; hinweis: string };
  /** P15-T22: Unified-Diff aus dem Plan-Schatten (je Datei ueber alle Ops dieses Plans). */
  diff?: PlanDiff;
  /** P15-T17 E3: Pruefbefunde je Op (befundUebersicht); severity error sperrt den commit. */
  pruefung?: Record<string, unknown> | null;
}

/** Eine im Trockenlauf gescheiterte Op eines Plans. */
export interface FailedPlanOp {
  index: number;
  file_path: string;
  action: FileBatchOpAction;
  error: string;
}

export function failedOpsOf(previews: OpPreview[] | null | undefined): FailedPlanOp[] {
  return (Array.isArray(previews) ? previews : [])
    .filter((preview) => preview && preview.ok === false)
    .map((preview) => ({
      index: preview.index,
      file_path: preview.file_path,
      action: preview.action,
      error: preview.error ?? 'unbekannter Fehler',
    }));
}

/**
 * Plaene ohne Ablauf (28.09.2026): Scheitert im Trockenlauf mindestens eine Op,
 * wird der komplette Batch trotzdem als NEUER offener Plan mit eigener ID
 * gespeichert — gescheiterte Ops stehen in previews mit ok:false + error. Der
 * Agent korrigiert per plan_update, statt alles neu zu schicken. Ein vorhandener
 * Plan wird dabei nie ueberschrieben. Committbar ist so ein Plan erst, wenn keine
 * Op mehr scheitert (also nach plan_update).
 */
export class PlanBatchOpsFailedError extends Error {
  readonly plan_id: string;
  readonly failed_ops: FailedPlanOp[];
  readonly previews: OpPreview[];
  readonly total_ops: number;
  readonly files_touched: string[];
  /** Nur bei plan_update: der korrigierte (jetzt verworfene) Vorgaengerplan. */
  superseded_plan_id?: string;
  /** Offene gemeinsame Plaene anderer Agenten auf denselben Pfaden (Ziel nach plan_update). */
  readonly shared_plans: SharedPlanRef[];
  /** P6-T21: eigene offene Plaene auf denselben Pfaden — gegen deren Stand wurde schon geprueft. */
  readonly eigene_plaene: SharedPlanRef[];
  /** P15-T22: Diff der anwendbaren Ops aus dem Plan-Schatten, nicht anwendbare unter nicht_anwendbar. */
  diff?: PlanDiff;

  constructor(args: {
    plan_id: string;
    failed_ops: FailedPlanOp[];
    previews: OpPreview[];
    total_ops: number;
    files_touched: string[];
    shared_plans?: SharedPlanRef[];
    eigene_plaene?: SharedPlanRef[];
    diff?: PlanDiff;
  }) {
    const first = args.failed_ops[0];
    super(
      `Op ${first.index} (${first.action} auf "${first.file_path}") fehlgeschlagen: ${first.error} — ` +
      `${args.failed_ops.length} von ${args.total_ops} Op(s) im Trockenlauf gescheitert, nichts geschrieben. ` +
      `Die Ops liegen als NEUER offener Plan ${args.plan_id} bereit (gescheiterte Ops in failed_ops). ` +
      `Zum Reparieren plan_update mit op_index statt cancel + neu planen: ` +
      `files(action:"plan_update", plan_id:"${args.plan_id}", op_index:${first.index}, ops:[<korrigierte Op>]) — ` +
      `ersetzt die Op im selben Plan. Ganz verwerfen: files(action:"cancel", plan_id:"${args.plan_id}").` +
      ((args.shared_plans ?? []).length > 0
        ? ` GEMEINSAMER PLAN: ${(args.shared_plans ?? []).map((p) => `Plan ${p.plan_id} von ${p.owner} (${p.files.join(', ')})`).join('; ')} ` +
          'ist auf diesen Pfaden offen. Dieser Entwurf konkurriert nicht (weder committbar noch beitretbar); ' +
          'nach plan_update landen die Ops fuer diese Pfade dort als Beitrag (coedit_waits -> coedit_add).'
        : '') +
      ((args.eigene_plaene ?? []).length > 0
        ? ` EIGENER OFFENER PLAN ${(args.eigene_plaene ?? []).map((p) => `${p.plan_id} (${p.files.join(', ')})`).join('; ')}: ` +
          'die Ops wurden auch zusammen mit ihm geprueft und passen nicht. Statt diesem Entwurf den eigenen Plan aendern: ' +
          `files(action:"plan_update", plan_id:"${(args.eigene_plaene ?? [])[0]?.plan_id}", op_index, ops) — und diesen Entwurf verwerfen (cancel).`
        : ''),
    );
    this.name = 'PlanBatchOpsFailedError';
    this.plan_id = args.plan_id;
    this.failed_ops = args.failed_ops;
    this.previews = args.previews;
    this.total_ops = args.total_ops;
    this.files_touched = args.files_touched;
    this.shared_plans = args.shared_plans ?? [];
    this.eigene_plaene = args.eigene_plaene ?? [];
    if (args.diff) this.diff = args.diff;
  }
}

/**
 * Einheitliche Tool-Antwort fuer einen gescheiterten plan/plan_update (REST und
 * MCP-stdio). PlanBatchOpsFailedError traegt plan_id + failed_ops; alles andere
 * (Pre-Flight-Fehler wie fehlender file_path oder ueberlappende Zeilen) bleibt
 * ein Fehler OHNE Plan. Name-Vergleich statt instanceof, damit es auch bei doppelt
 * geladenem Modul haelt.
 */
export function planFailureResponse(err: unknown, error = 'plan_failed'): Record<string, unknown> {
  if(err instanceof FsDriftFehler)return fsDriftAntwort(err);
  const failed = err as Partial<PlanBatchOpsFailedError> | null;
  if (failed && failed.name === 'PlanBatchOpsFailedError' && typeof failed.plan_id === 'string') {
    return {
      success: false,
      error,
      plan_id: failed.plan_id,
      status: 'open',
      total_ops: failed.total_ops,
      failed_ops: failed.failed_ops,
      files_touched: failed.files_touched,
      previews: failed.previews,
      ...(failed.superseded_plan_id ? { superseded_plan_id: failed.superseded_plan_id } : {}),
      ...(failed.shared_plans && failed.shared_plans.length > 0 ? { shared_plans: failed.shared_plans } : {}),
      ...(failed.eigene_plaene && failed.eigene_plaene.length > 0 ? { eigene_plaene: failed.eigene_plaene } : {}),
      ...(failed.diff ? { diff: failed.diff } : {}),
      message: failed.message,
      hinweis_plan_update: `Zum Reparieren plan_update mit op_index statt cancel + neu planen: files(action:"plan_update", plan_id:"${failed.plan_id}", op_index:${failed.failed_ops?.[0]?.index ?? 0}, ops:[<korrigierte Op>]).`,
    };
  }
  return { success: false, error, message: err instanceof Error ? err.message : String(err) };
}

/** closed = Wait ohne Zweck (eigener Rueckzug oder Ziel-Plan verworfen); terminal, blockiert nichts. */
export type CoeditWaitStatus = 'waiting' | 'linked' | 'ready' | 'no_changes' | 'conflict' | 'closed';

export interface CoeditAddResult extends Record<string, unknown> {
  success: boolean;
  plan_id: string;
  appended_ops: number;
  already_consumed_ops: number;
  total_plan_ops?: number;
  contributions?: FileBatchOp[];
  error?: string;
  conflict_files?: string[];
  /** Nicht blockierender Hinweis: angehaengte Ops ueberlappen mit Ops eines anderen Agenten. */
  overlap_warnings?: CoeditConflictDetail[];
  message: string;
}

export interface CoeditLifecycleResult extends Record<string, unknown> {
  success: boolean;
  plan_id: string;
  status: CoeditWaitStatus;
  completed_files: string[];
  remaining_files: string[];
  no_change_files?: string[];
  error?: string;
  message: string;
}

export interface SharedPlanStatusResult extends Record<string, unknown> {
  success: true;
  wait_token: string;
  source_plan_id: string;
  primary_plan_id: string | null;
  waiting_agent: string | null;
  waiting_identity_id?: string | null;
  primary_identity_id?: string | null;
  primary_agent: string;
  status: CoeditWaitStatus | 'expired';
  shared_files: string[];
  completed_files: string[];
  remaining_files: string[];
  contributed_files: string[];
  no_change_files: string[];
  contributions: FileBatchOp[];
  expires_at: string;
  ready_at: string | null;
}

export interface CommitConflictDetail {
  file_path: string;
  expected_hash: string;
  actual_hash: string;
  reason: 'modified_outside_plan' | 'file_missing';
}

export interface CoeditConflictDetail {
  file_path: string;
  left_op_index: number;
  right_op_index: number;
  left_agent_id: string;
  right_agent_id: string;
  left_identity_id?:string;
  right_identity_id?:string;
  reason: 'same_anchor' | 'overlapping_range' | 'file_level_overlap' | 'composite_reapply_failed';
  message: string;
  /** P22-T198: konkrete Ganzdatei-Verursacher; auch bei konservativem Fallback sichtbar. */
  ganzdatei_ops?: Array<{ op_index: number; agent_id: string; file_path: string; grund: string }>;
  /** Plan, in dem die beiden Ops liegen (gesetzt, wo der Plan bekannt ist). */
  plan_id?: string;
  /** Fertige Aufrufe, die beide Ops VOLLSTAENDIG liefern (op_index-Abruf von plan_status). */
  ansehen?: string[];
}

/**
 * Fremde Op vollstaendig sehen (User-Vorgabe 29.09.2026): jede Warnung/Ablehnung, die auf eine Op
 * verweist, nennt den fertigen Aufruf, der sie ungekuerzt liefert (getPlanOpsVollstaendig).
 */
function opAnsehen(planId: string, opIndex: number): string {
  return `files(action:'plan_status', plan_id:'${planId}', op_index:${opIndex})`;
}

function mitVerweis<T extends { left_op_index: number; right_op_index: number }>(conflicts: T[], planId: string): Array<T & { plan_id: string; ansehen: string[] }> {
  return conflicts.map((conflict) => ({
    ...conflict,
    plan_id: planId,
    ansehen: uniqueStrings([opAnsehen(planId, conflict.left_op_index), opAnsehen(planId, conflict.right_op_index)]),
  }));
}

/** P22-T199: eine im offenen Plan verbliebene Op mit ihrem Zustand (Antwort des commits ohne Gate). */
export interface OffeneOp {
  op_index: number;
  /** Index vor dem Teilcommit (die verbleibenden Ops werden neu durchnummeriert). */
  alter_op_index?: number;
  agent_id: string | null;
  file_path: string;
  action: FileBatchOpAction;
  zustand: OpZustandArt | 'unbewertet';
  grund?: string;
  befund_ids?: string[];
  mit?: OpZustand['mit'];
  gruppe?: string;
}

/** P22-T199: Zusatzfelder des commits ohne Gate (Schalter coedit_ohne_gate EIN); bei AUS nie gesetzt. */
export type CommitOhneGateFelder = {
  coedit_methode?: 'ohne_gate';
  /** true: der Plan bleibt mit derselben plan_id offen (es gibt noch Ops). */
  plan_offen?: boolean;
  /** Op-Indizes (vor dem Teilcommit), die geschrieben wurden. */
  geschriebene_op_indices?: number[];
  offen?: OffeneOp[];
  zurueckgehalten?: Array<{ op_index: number; grund: string }>;
  /** SOLL 7: ein gleichzeitiger commit hat schon geschrieben; dieser Aufruf hat nichts erneut geschrieben. */
  bereits_committet?: { batch_id: string; committed_at: string; grund: string | null };
  message?: string;
};

export type CommitBatchResult = {fs_pruefung?:FsPruefung; /** P16-T23: Plan zur grossen Pruefung vorgemerkt, fertiger Aufruf build_pruefen (Nachlauf). */ build_pruefen?: Record<string, unknown>} & CommitOhneGateFelder & (
  | {
      success: true;
      plan_id: string;
      batch_id: string;
      committed: number;
      files: Array<{ file_path: string; size: number; hash: string; created: boolean; deleted?: boolean; auf_platte?: 'ja' | 'nein' | 'unbekannt' }>;
      /** P6-T30: Lokaler Dateistand ist ohne Daemon-Bestaetigung unbekannt; der PG->FS-Sync laeuft asynchron. */
      sync_hinweis?: string;
      embeddings_pending?: boolean;
      embeddings_hint?: string;
      /** Gemeinsamer Plan: Hinweis auf Waits, die beim commit noch nicht ready waren (kein Blocker). */
      coedit_note?: string;
      /** committed zaehlt DATEIEN; committed_ops die geschriebenen Ops (Befund acc82f49 5). */
      committed_ops?: number;
      /** Vom commit freigegebene Reservierungen (Befund 693bbf48 c). */
      released_reservations?: Array<{ agent_id: string; file_path: string }>;
      /** P15-T36 Teil 2: .env-Variablen mit vorhandenem Wert, die der commit ueberschrieben/entfernt hat (nur Namen). */
      env_hinweise?: string[];
    }
  | {
      success: false;
      plan_id: string;
      status: 'open' | 'stale' | 'cancelled' | 'expired' | 'committed' | 'conflict' | 'waiting_for_contributors';
      error: string;
      conflicts?: CommitConflictDetail[] | CoeditConflictDetail[];
      failed_ops?: FailedPlanOp[];
      /** E1: aktive Beitragende/Wartende, die noch nicht ready sind (der Plan bleibt offen). */
      waiting_for?: CommitWaitingFor[];
      /** commit mit wait_seconds: so lange hat der Server gewartet. */
      waited_seconds?: number;
      /** P15-T31: der Plan hatte keine Op — es wurde NICHTS geschrieben (error nothing_written). */
      nichts_geschrieben?: true;
      /** P15-T31: wartet (Wait lebt), abgelaufen (Wait tot), leer (keine Op, kein Wait). */
      grund?: NichtsGeschriebenGrund;
      /** P15-T31: die offenen Waits der betroffenen Traeger. */
      waits?: NichtsGeschriebenWait[];
      /** P15-T31 (grund abgelaufen): die Ops aus den toten Waits, fertig fuer files(action:"plan"). */
      ops_zum_neu_planen?: FileBatchOp[];
      /** P15-T31: was der Agent jetzt tun soll. */
      was_tun?: string;
      /** P15-T17 E3 (error pruef_befunde): offene error-Befunde an Ops, nichts geschrieben. */
      geschrieben?: false;
      blockierende?: Array<Record<string, unknown>>;
      abruf?: string;
      korrektur?: string;
      quittieren?: string;
      pruefung?: Record<string, unknown> | null;
      quittierung_abgelehnt?: Array<{ id: string; grund: string }>;
      committed?: 0;
      owner_agent_id?: string | null;
      caller_agent_id?: string | null;
      eigene_offene_plaene?: Array<{ plan_id: string; project: string }>;
      message: string;
    });

/** P15-T31: warum ein commit nichts geschrieben hat. */
export type NichtsGeschriebenGrund = 'wartet' | 'abgelaufen' | 'leer';

/** P15-T31: ein offener Wait eines leeren Traegers in der nothing_written-Antwort. */
export interface NichtsGeschriebenWait {
  plan_id: string;
  wait_token: string;
  /** Auf wen der Wait wartet (Primaeragent mit der Reservierung). */
  primary_agent: string;
  shared_files: string[];
  /** waiting | linked | ready | no_changes | expired (tot: Ziel entsteht nie mehr). */
  wait_status: string;
  target_plan_id: string | null;
  /** So viele Ops liegen im Wait und sind NICHT geschrieben. */
  ops: number;
}

/** E1: ein aktiver, noch nicht bereiter Beitragender/Wartender, auf den ein commit wartet. */
export interface CommitWaitingFor {
  agent_id: string;
  wait_status: string;
  /** Letzte echte Tool-Aktivitaet (tool_calls), ISO-UTC. */
  letzte_aktivitaet: string;
  /** Ab dann gilt er ohne neue Aktivitaet als inaktiv und blockiert nicht mehr. */
  inaktiv_ab: string;
  /** Gemeinsame Dateien, fuer die sein Beitrag bzw. no_changes noch fehlt (sonst seine beigetragenen). */
  dateien: string[];
}

/**
 * Datei-Puffer fuer Trockenlauf und commit (28.09.2026, Lasttest-Befund): Zeilen-Ops
 * arbeiten auf einem Zeilen-Array, Inhalt und Hash entstehen erst, wenn sie gebraucht
 * werden (einmal je Datei statt je Op), die Byte-Groesse wird inkrementell gefuehrt.
 * Vorher zerlegte jede Zeilen-Op die ganze Datei neu, setzte sie wieder zusammen und
 * hashte sie: bei 5 MB rund 25 ms je Op, 500 Ops = 12 s im commit, waehrend code_files
 * gesperrt ist. finalContent/finalHash bleiben als Accessoren nach aussen gleich.
 */
class PreparedFile {
  private content: string | null;
  private lines: string[] | null = null;
  private hash: string | null;
  private bytes: number | null = null;
  /** true wenn diese Datei am Ende der Plan-Sequenz nicht mehr existieren soll
      (delete, move-source). commitBatch ruft dann softDeleteFile. */
  deleted?: boolean;
  /** true wenn die Datei VOR dem Plan nicht existierte und durch eine Op
      angelegt wurde (create, move-target, copy-target). */
  wasNewlyCreated?: boolean;

  constructor(content: string, hash?: string) {
    this.content = content;
    this.hash = hash ?? null;
  }

  get finalContent(): string {
    if (this.content === null) this.content = (this.lines ?? []).join('\n');
    return this.content;
  }

  set finalContent(value: string) {
    this.content = value;
    this.lines = null;
    this.hash = null;
    this.bytes = null;
  }

  get finalHash(): string {
    if (this.hash === null) this.hash = contentHash(this.finalContent);
    return this.hash;
  }

  set finalHash(value: string) {
    this.hash = value;
  }

  byteSize(): number {
    if (this.bytes === null) this.bytes = utf8Bytes(this.finalContent);
    return this.bytes;
  }

  getLines(): string[] {
    if (this.lines === null) this.lines = this.finalContent.split('\n');
    return this.lines;
  }

  /** Ersetzt deleteCount Zeilen ab start (0-basiert) durch insert — wie replace/insert/delete_lines. */
  spliceLines(start: number, deleteCount: number, insert: string[]): void {
    const lines = this.getLines();
    const bytesBefore = this.byteSize();
    const removedCount = Math.min(deleteCount, Math.max(0, lines.length - start));
    let removedBytes = 0;
    for (let i = start; i < start + removedCount; i++) removedBytes += utf8Bytes(lines[i]);
    let insertedBytes = 0;
    for (const line of insert) insertedBytes += utf8Bytes(line);
    let next = lines;
    if (insert.length > 10000) {
      next = [...lines.slice(0, start), ...insert, ...lines.slice(start + deleteCount)];
      this.lines = next;
    } else {
      lines.splice(start, deleteCount, ...insert);
    }
    // Leere Datei ist EINE leere Zeile, wie ''.split('\n') = [''] in replaceLines & Co.
    const emptied = next.length === 0;
    if (emptied) next.push('');
    // join('\n'): Bytes = Summe der Zeilen + (Anzahl - 1) Zeilenumbrueche.
    this.bytes = emptied
      ? 0
      : bytesBefore - removedBytes - removedCount + insertedBytes + insert.length;
    this.content = null;
    this.hash = null;
  }
}

/** Dieselben Bereichspruefungen und Meldungen wie replaceLines/deleteLines (code-write.ts). */
function checkLineRange(totalLines: number, lineStart: number, lineEnd: number): void {
  if (lineStart < 1 || lineStart > totalLines) {
    throw new Error(`lineStart ${lineStart} ausserhalb des gueltigen Bereichs (1-${totalLines})`);
  }
  if (lineEnd < lineStart || lineEnd > totalLines) {
    throw new Error(`lineEnd ${lineEnd} ausserhalb des gueltigen Bereichs (${lineStart}-${totalLines})`);
  }
}


/**
 * IDEA-4: Pre-flight Anchor-Verifikation. Wirft mit klarem Error bei Mismatch.
 * Anker auf 1-basierte Zielzeile (line_start fuer replace/delete, after_line fuer insert).
 * after_line=0 (insert am Anfang) → kein Check moeglich, Anker ignoriert.
 */
function verifyAnchor(
  lines: string[],
  targetLine: number,
  op: FileBatchOp,
): void {
  if (op.anchor_text === undefined && op.anchor_contains === undefined) return;
  if (targetLine < 1) return; // insert_after=0 → no anchor check
  if (targetLine > lines.length) {
    throw new Error(
      `anchor mismatch: Zielzeile ${targetLine} ausserhalb der Datei (nur ${lines.length} Zeilen)`,
    );
  }
  const actual = lines[targetLine - 1];
  if (op.anchor_text !== undefined) {
    if (actual.trim() !== op.anchor_text.trim()) {
      throw new Error(
        `anchor mismatch at line ${targetLine}: expected ${JSON.stringify(op.anchor_text)}, got ${JSON.stringify(actual.slice(0, 120))}`,
      );
    }
  }
  if (op.anchor_contains !== undefined) {
    if (!actual.includes(op.anchor_contains)) {
      throw new Error(
        `anchor_contains mismatch at line ${targetLine}: expected substring ${JSON.stringify(op.anchor_contains)}, got ${JSON.stringify(actual.slice(0, 120))}`,
      );
    }
  }
}

/**
 * UTF-8-Bytes eines Strings — dieselbe Einheit, in der die Datei anschliessend
 * in PG und auf der Platte liegt.
 *
 * NICHT durch s.length ersetzen: das zaehlt UTF-16-Einheiten, nicht Bytes. Bei
 * reinem ASCII sind beide Zahlen gleich und der Unterschied faellt nicht auf;
 * sobald Umlaute oder Emojis vorkommen, weichen sie ab — und immer in dieselbe
 * Richtung, s.length faellt zu KLEIN aus. Solange size_before in Bytes und
 * size_after in Zeichen gemeldet wurde, konnte eine vergroessernde Aenderung
 * als Schrumpfung erscheinen und damit genau den Alarm unterdruecken, fuer den
 * die Vorschau-Groesse gedacht ist (FILES-3).
 */
function utf8Bytes(s: string): number {
  return Buffer.byteLength(s, 'utf8');
}

/**
 * Wendet eine Op sequenziell auf die Buffer-Map an. Mutiert die Buffer direkt
 * (bei move/copy mehrere Files gleichzeitig). Wirft bei semantischen Fehlern.
 *
 * Lifecycle-Ops (delete, move, copy) erfordern dass der DST-Buffer (move/copy)
 * vorher per ensureBuffer() geladen wurde — passiert in planBatch/commitBatch.
 */
/** Ops, die den Inhalt einer Datei aus Agenten-Text bilden (Text, Anker, Zeilen). */
const ENV_INHALTS_OPS = new Set<FileBatchOpAction>(['create', 'update', 'search_replace', 'search_replace_batch', 'replace_lines', 'insert_after', 'delete_lines']);

/**
 * P15-T36 Teil 2: Inhalts-Ops auf .env-Dateien laufen in der MASKIERTEN Sicht (NAME=[WERT]) — genau dem
 * Text, den der Agent gelesen hat. Anker, search, Zeilennummern und Fehlermeldungen (0 Treffer, fuzzy,
 * anchor mismatch) sehen also nur die Maske. Danach werden die Platzhalter gegen den echten Stand
 * aufgeloest (entmaskiereEnv: NAME=[WERT] = unveraendert). Der Puffer, seine Hashes und alles, was der
 * commit schreibt, bleiben echt. Gilt fuer Trockenlauf, commit, gemeinsamen commit und Plan-Schatten,
 * weil alle ueber diese Funktion laufen.
 */
function applyOpInMemory(
  buffers: Map<string, PreparedFile>,
  op: FileBatchOp,
  isFirstOpOnFile: boolean,
): { context: string; sizeBefore: number; sizeAfter: number } {
  const src = buffers.get(op.file_path);
  if (!src || src.deleted || !ENV_INHALTS_OPS.has(op.action) || !istMaskierteDatei(op.file_path)) {
    return applyOpInMemoryKern(buffers, op, isFirstOpOnFile);
  }
  const real = src.finalContent;
  const sicht = new PreparedFile(maskiereDatei(op.file_path, real));
  sicht.wasNewlyCreated = src.wasNewlyCreated;
  const r = applyOpInMemoryKern(new Map([[op.file_path, sicht]]), op, isFirstOpOnFile);
  src.finalContent = entmaskiereSensibleDatei(op.file_path, sicht.finalContent, real).inhalt;
  src.wasNewlyCreated = sicht.wasNewlyCreated;
  return { ...r, sizeBefore: utf8Bytes(real), sizeAfter: src.byteSize() };
}

function applyOpInMemoryKern(
  buffers: Map<string, PreparedFile>,
  op: FileBatchOp,
  isFirstOpOnFile: boolean,
): { context: string; sizeBefore: number; sizeAfter: number } {
  const src = buffers.get(op.file_path);
  if (!src) throw new Error(`Buffer fuer "${op.file_path}" nicht geladen`);
  const sizeBefore = src.byteSize();

  // Edit-Ops + create operieren nur auf src
  switch (op.action) {
    case 'create': {
      if (op.content === undefined) throw new Error('create: content fehlt');
      if (!isFirstOpOnFile) {
        throw new Error('create: nur als erste Op auf einer Datei zulaessig');
      }
      if (src.deleted) throw new Error('create: Datei wurde in dieser Batch geloescht');
      if (src.finalContent !== '') {
        // Upsert-Modus: existierende Datei wird ueberschrieben (wie update).
        if (op.upsert === true) {
          const before = sizeBefore;
          src.finalContent = op.content;
          src.finalHash = contentHash(op.content);
          return { context: `create(upsert): ${utf8Bytes(op.content)} bytes`, sizeBefore: before, sizeAfter: utf8Bytes(op.content) };
        }
        throw new Error(`create: Datei "${op.file_path}" existiert bereits — nutze "update", "search_replace" oder upsert:true`);
      }
      src.finalContent = op.content;
      src.finalHash = contentHash(op.content);
      src.wasNewlyCreated = true;
      return { context: `create: ${utf8Bytes(op.content)} bytes`, sizeBefore: 0, sizeAfter: utf8Bytes(op.content) };
    }
    case 'update': {
      if (op.content === undefined) throw new Error('update: content fehlt');
      if (src.deleted) throw new Error('update: Datei wurde in dieser Batch geloescht');
      // Safety: update ueberschreibt die KOMPLETTE Datei. Ohne Anker waere das
      // ein hohes Drift-Risiko (KI koennte aus Versehen die falsche Version
      // ueberschreiben). Daher PFLICHT: mind. ein Anker (anchor_text ODER
      // anchor_contains) muss im current content matchen. Fuer NEU-Erstellung
      // gibt es action='create' (mit upsert:true wenn ueberschreiben gewollt
      // UND der Pfad geloescht/leer ist).
      if (op.anchor_text === undefined && op.anchor_contains === undefined) {
        throw new Error(
          `update: anchor_text ODER anchor_contains ist PFLICHT bei "${op.file_path}" — ` +
          `verhindert versehentliches Ueberschreiben. Liefere einen kurzen Substring/Zeile ` +
          `aus dem aktuellen Datei-Inhalt zur Drift-Verifikation.`,
        );
      }
      const cur = src.finalContent;
      // Geteilte Pruefung (update-anker.ts): dieselbe wie beim obersten files(update), gleiche Fehlertexte.
      pruefeUpdateAnker(cur, op, op.file_path);
      src.finalContent = op.content;
      src.finalHash = contentHash(op.content);
      return { context: `update: ${utf8Bytes(op.content)} bytes`, sizeBefore, sizeAfter: utf8Bytes(op.content) };
    }
    case 'search_replace': {
      if (op.search === undefined) throw new Error('search_replace: search fehlt');
      if (op.replace === undefined) throw new Error('search_replace: replace fehlt');
      if (src.deleted) throw new Error('search_replace: Datei wurde in dieser Batch geloescht');
      // P6-T54: Regex-Op (Zeitlimit, Gruppen im Ersatz, Eindeutigkeit wie P15-T10); Vorschau nennt Trefferzahl und Zeilen.
      if (op.regex === true) {
        const rx = searchReplaceEindeutig(src.finalContent, op.search, op.replace, op.replace_all === true, { regex: true, flags: op.flags });
        if (!rx.ok) throw new Error(`search_replace (regex): ${rx.error}`);
        src.finalContent = rx.content;
        src.finalHash = contentHash(rx.content);
        return { context: `search_replace (regex): ${rx.count} ersetzt in Zeilen ${rx.lines.slice(0, 30).join(', ')}${rx.lines.length > 30 ? ', ...' : ''}`,
          sizeBefore, sizeAfter: utf8Bytes(rx.content) };
      }
      // P15-T10: Trefferzahl UND Zeilen nennen, damit der Agent weiss, wo der Suchtext steht.
      const treffer = findeTreffer(src.finalContent, op.search, op.replace);
      if (treffer.count === 0) throw new Error(`search_replace: 0 matches — ${trefferFehlerMeldung(0, [], op.search)}`);
      if (treffer.count > 1 && !op.replace_all) {
        throw new Error(`search_replace: ${treffer.count} matches — ${trefferFehlerMeldung(treffer.count, treffer.lines, op.search)}`);
      }
      const r = searchReplace(src.finalContent, op.search, op.replace);
      src.finalContent = r.content;
      src.finalHash = contentHash(r.content);
      return { context: `search_replace: ${r.count} ersetzt`, sizeBefore, sizeAfter: utf8Bytes(r.content) };
    }
    case 'search_replace_batch': {
      if (!op.edits || op.edits.length === 0) throw new Error('search_replace_batch: edits[] fehlt');
      if (src.deleted) throw new Error('search_replace_batch: Datei wurde in dieser Batch geloescht');
      const r = searchReplaceBatch(src.finalContent, op.edits);
      // P15-T10: atomar — passt ein Edit nicht (0 Treffer, mehrdeutig ohne replace_all), scheitert die Op.
      if (r.result.failed.length > 0) {
        throw new Error(
          `search_replace_batch: ${r.result.failed.length}/${r.result.total} Edits passen nicht, nichts angewendet — `
          + r.result.failed.slice(0, 20).map((f) => f.message).join(' | ')
          + (r.result.failed.length > 20 ? ` | … (${r.result.failed.length - 20} weitere)` : '')
        );
      }
      src.finalContent = r.content;
      src.finalHash = contentHash(r.content);
      return { context: `search_replace_batch: ${r.result.applied}/${r.result.total}`, sizeBefore, sizeAfter: utf8Bytes(r.content) };
    }
    case 'replace_lines': {
      if (op.line_start === undefined || op.line_end === undefined || op.content === undefined) {
        throw new Error('replace_lines: line_start, line_end, content erforderlich');
      }
      if (src.deleted) throw new Error('replace_lines: Datei wurde in dieser Batch geloescht');
      const lines = src.getLines();
      verifyAnchor(lines, op.line_start, op);
      checkLineRange(lines.length, op.line_start, op.line_end);
      // Single-Line-Replace: trailing \n strippen (sonst extra leere Zeile) — wie replaceLines.
      let replacement = op.content;
      if (op.line_start === op.line_end && replacement.endsWith('\n')) replacement = replacement.slice(0, -1);
      src.spliceLines(op.line_start - 1, op.line_end - op.line_start + 1, replacement.split('\n'));
      return { context: `replace_lines: ${op.line_start}-${op.line_end}`, sizeBefore, sizeAfter: src.byteSize() };
    }
    case 'insert_after': {
      if (op.after_line === undefined || op.content === undefined) {
        throw new Error('insert_after: after_line, content erforderlich');
      }
      if (src.deleted) throw new Error('insert_after: Datei wurde in dieser Batch geloescht');
      const lines = src.getLines();
      verifyAnchor(lines, op.after_line, op);
      if (op.after_line < 0 || op.after_line > lines.length) {
        throw new Error(`afterLine ${op.after_line} ausserhalb des gueltigen Bereichs (0-${lines.length})`);
      }
      src.spliceLines(op.after_line, 0, op.content.split('\n'));
      return { context: `insert_after: nach Zeile ${op.after_line}`, sizeBefore, sizeAfter: src.byteSize() };
    }
    case 'delete_lines': {
      if (op.line_start === undefined || op.line_end === undefined) {
        throw new Error('delete_lines: line_start, line_end erforderlich');
      }
      if (src.deleted) throw new Error('delete_lines: Datei wurde in dieser Batch geloescht');
      const lines = src.getLines();
      verifyAnchor(lines, op.line_start, op);
      checkLineRange(lines.length, op.line_start, op.line_end);
      src.spliceLines(op.line_start - 1, op.line_end - op.line_start + 1, []);
      return { context: `delete_lines: ${op.line_start}-${op.line_end}`, sizeBefore, sizeAfter: src.byteSize() };
    }
    case 'delete': {
      if (src.deleted || src.finalContent === '') throw new Error('delete: Datei existiert nicht (oder schon geloescht in dieser Batch)');
      src.deleted = true;
      return { context: `delete: ${sizeBefore} bytes`, sizeBefore, sizeAfter: 0 };
    }
    case 'move': {
      if (!op.new_path) throw new Error('move: new_path fehlt');
      if (src.deleted || src.finalContent === '') throw new Error('move: src existiert nicht');
      const dst = buffers.get(op.new_path);
      if (!dst) throw new Error(`move: dst-Buffer "${op.new_path}" nicht geladen`);
      if (!dst.deleted && dst.finalContent !== '') {
        throw new Error(`move: dst "${op.new_path}" existiert bereits — Konflikt`);
      }
      const movedContent = src.finalContent;
      const movedHash = src.finalHash;
      dst.finalContent = movedContent;
      dst.finalHash = movedHash;
      dst.deleted = false;
      dst.wasNewlyCreated = true;
      src.deleted = true;
      // src.finalContent bleibt fuer den Marker-Snapshot
      return { context: `move: ${sizeBefore} bytes -> ${op.new_path}`, sizeBefore, sizeAfter: 0 };
    }
    case 'copy': {
      if (!op.new_path) throw new Error('copy: new_path fehlt');
      if (src.deleted || src.finalContent === '') throw new Error('copy: src existiert nicht');
      const dst = buffers.get(op.new_path);
      if (!dst) throw new Error(`copy: dst-Buffer "${op.new_path}" nicht geladen`);
      if (!dst.deleted && dst.finalContent !== '') {
        throw new Error(`copy: dst "${op.new_path}" existiert bereits — Konflikt`);
      }
      dst.finalContent = src.finalContent;
      dst.finalHash = src.finalHash;
      dst.deleted = false;
      dst.wasNewlyCreated = true;
      return { context: `copy: -> ${op.new_path} (${utf8Bytes(src.finalContent)} bytes)`, sizeBefore, sizeAfter: utf8Bytes(src.finalContent) };
    }
    default:
      throw new Error(`Unbekannte Op-Action: ${(op as FileBatchOp).action}`);
  }
}

/**
 * V2 ohne Grenze: wendet eine Op an wie applyOpInMemory und liefert dazu ihren exakten Zeilen-Spleiss.
 * Zeilen-Ops: Bereich direkt aus der Op. Inhalts-Ops (create/update/search_replace/delete/move):
 * gemeinsamer Anfang und gemeinsames Ende von vorher/nachher — genau der Bereich, den die Op
 * ersetzt hat. Nur im commit (Inhalts-Ops kosten hier je ein Zeilen-Split).
 */
function applyOpMitZeilen(
  buffers: Map<string, PreparedFile>,
  op: FileBatchOp,
  isFirstOpOnFile: boolean,
  seq: number,
  /** P15-T22: zusaetzlich die genauen geaenderten Bereiche (Inhalts-Ops: Diff nur im Fenster des Spleisses). */
  fein = false,
): { context: string; sizeBefore: number; sizeAfter: number; zeilen?: ZeilenSplice; bereiche?: Bereich[] } {
  const src = buffers.get(op.file_path);
  const zeilenOp = op.action === 'replace_lines' || op.action === 'insert_after' || op.action === 'delete_lines';
  // Bei Zeilen-Ops wird das Array in-place gespleisst: nur die Laenge vorher merken.
  const vorherZeilen = src && !src.deleted ? src.getLines() : null;
  const vorher = vorherZeilen ? vorherZeilen.length : 0;
  const start = op.action === 'insert_after' ? (op.after_line ?? 0) : (op.line_start ?? 1) - 1;
  const weg = op.action === 'insert_after' ? 0 : (op.line_end ?? 0) - (op.line_start ?? 0) + 1;
  const result = applyOpInMemory(buffers, op, isFirstOpOnFile);
  if (!src || op.action === 'copy') return result;
  const nachher = src.deleted ? [] : src.getLines();
  if (zeilenOp) {
    const neu = nachher.length - vorher + weg;
    return { ...result, zeilen: { seq, start, weg, neu, vorher }, ...(fein ? { bereiche: [{ a0: start, a1: start + weg, b0: start, b1: start + neu }] } : {}) };
  }
  const alt = vorherZeilen ?? [];
  const min = Math.min(alt.length, nachher.length);
  let p = 0;
  while (p < min && alt[p] === nachher[p]) p++;
  let s = 0;
  while (s < min - p && alt[alt.length - 1 - s] === nachher[nachher.length - 1 - s]) s++;
  const zeilen: ZeilenSplice = { seq, start: p, weg: alt.length - p - s, neu: nachher.length - p - s, vorher };
  if (!fein) return { ...result, zeilen };
  const bereiche = aenderungsBereiche(alt.slice(p, alt.length - s), nachher.slice(p, nachher.length - s))
    .map((b) => ({ a0: b.a0 + p, a1: b.a1 + p, b0: b.b0 + p, b1: b.b1 + p }));
  return { ...result, zeilen, bereiche };
}

/** Text-Ops, deren Zeilen-Spleiss auto-Zeilen-Ops derselben Datei verschiebt (P15-T34-Nebenbefund). */
const VERSCHIEBENDE_TEXT_OPS = new Set<FileBatchOpAction>(['search_replace', 'search_replace_batch']);

function istAutoZeilenOp(op: FileBatchOp): boolean {
  return (op.action === 'insert_after' || op.action === 'replace_lines' || op.action === 'delete_lines')
    && (op.shift_mode ?? 'auto') === 'auto';
}

/**
 * P15-T34-Nebenbefund (thought 008bc782, Plan 24851): auto-Zeilen-Ops meinen den Stand bei plan(),
 * laufen aber NACH den search_replace-Ops derselben Datei. Vorher wurden ihre Zeilen nicht
 * umgerechnet: fuegte ein search_replace oberhalb 8 Zeilen ein, traf insert_after(1728) die Zeile
 * 1720. Jetzt: Zeilen durch die Spleisse der vorher angewendeten Text-Ops schieben (wie
 * spliceZuordnung). Liegt eine Zielzeile in einem Bereich, den eine Text-Op ersetzt hat, oder hat
 * eine Text-Op INNERHALB des Zielbereichs eingefuegt -> Fehler, nichts geraten.
 */
function zeilenOpUmrechnen(
  op: FileBatchOp,
  vorher: ReadonlyArray<{ splice: ZeilenSplice; index: number; action: FileBatchOpAction }>,
): FileBatchOp {
  const durch = (x: number): number => {
    let pos = x - 1;
    for (const { splice: s, index, action } of vorher) {
      if (pos < s.start) continue;
      if (pos >= s.start + s.weg) { pos += s.neu - s.weg; continue; }
      throw new Error(
        `${op.action}: Zeile ${x} (Stand bei plan()) wurde von Op #${index} (${action}) in derselben Datei ersetzt — ` +
        `Zeilen-Op und Text-Op ueberschneiden sich. Zeilen-Op an den neuen Text anpassen (Anker) oder beide als eine Op formulieren.`,
      );
    }
    return pos + 1;
  };
  if (op.action === 'insert_after') {
    const nach = op.after_line ?? 0;
    return nach <= 0 ? op : { ...op, after_line: durch(nach) };
  }
  const von = op.line_start ?? 1;
  const bis = op.line_end ?? von;
  const neuVon = durch(von);
  const neuBis = durch(bis);
  if (neuBis - neuVon !== bis - von) {
    const quelle = vorher.find(({ splice: s }) => s.start > neuVon - 1 && s.start <= neuBis - 1) ?? vorher[vorher.length - 1];
    throw new Error(
      `${op.action}: im Bereich ${von}-${bis} (Stand bei plan()) hat Op #${quelle.index} (${quelle.action}) in derselben Datei ` +
      `Zeilen eingefuegt oder entfernt — Zeilen-Op und Text-Op ueberschneiden sich. Zeilen-Op an den neuen Text anpassen oder beide als eine Op formulieren.`,
    );
  }
  return { ...op, line_start: neuVon, line_end: neuBis };
}

/** Ergebnis von wendeOpsAn. */
interface Angewendet {
  /** Vorschau je Op in Original-Reihenfolge (Luecken nur nach Abbruch). */
  previews: OpPreview[];
  zeilen: Map<number, ZeilenSplice>;
  /** Nur mit fein: genaue geaenderte Bereiche je Op (Koordinaten ihres Puffers zum Anwendezeitpunkt). */
  bereiche: Map<number, Bereich[]>;
  /** Original-Indizes der angewendeten Ops in Anwende-Reihenfolge. */
  folge: number[];
  fehler: Array<{ index: number; message: string }>;
}

/**
 * P15-T22: EINE Anwende-Schleife fuer Trockenlauf (planBatch), Legacy-commit, gemeinsamen commit
 * (buildCombinedCoeditPreview) und Plan-Schatten (plan_status, Diff). Vorher drei Kopien derselben
 * Schleife — ein Befund an der falschen Op waere die Folge, sobald eine davon abweicht.
 * Reihenfolge: prepareOpsForApply (Auto-Shift der Zeilen-Ops). applyOpInMemory wirft vor jeder
 * Mutation: eine gescheiterte Op laesst den Puffer unberuehrt. weiterBeiFehler:false bricht ab
 * (commit), true laeuft weiter und markiert jede gescheiterte Op (Trockenlauf, Schatten).
 */
function wendeOpsAn(
  buffers: Map<string, PreparedFile>,
  ops: FileBatchOp[],
  opts: {
    /** Zeilen-Spleiss je Op berechnen (commit: immer; Trockenlauf/Schatten: je Datei bis zur Groessengrenze). */
    zeilen: boolean | ((filePath: string) => boolean);
    fein?: boolean;
    /** Spleiss auch in previews[].zeilen (gemeinsamer commit). */
    zeilenInPreview?: boolean;
    weiterBeiFehler: boolean;
    /** P22-T198: Metadaten-Beobachter nur fuer die Co-Edit-Bereichsprojektion. */
    beobachte?: (op: FileBatchOp, index: number, vorher: string, nachher: string) => void;
  },
  applyPlan: Array<{ op: FileBatchOp; originalIndex: number }> = prepareOpsForApply(ops),
): Angewendet {
  const previews: OpPreview[] = new Array(ops.length);
  const zeilen = new Map<number, ZeilenSplice>();
  const bereiche = new Map<number, Bereich[]>();
  const folge: number[] = [];
  const fehler: Array<{ index: number; message: string }> = [];
  const seen = new Set<string>();
  let seq = 0;
  // P15-T34-Nebenbefund: Dateien mit auto-Zeilen-Ops und die Spleisse ihrer bereits angewendeten Text-Ops.
  const autoZeilenDateien = new Set(ops.filter(istAutoZeilenOp).map((op) => op.file_path));
  const textSpleisse = new Map<string, Array<{ splice: ZeilenSplice; index: number; action: FileBatchOpAction }>>();
  for (const { op, originalIndex } of applyPlan) {
    const first = !seen.has(op.file_path);
    seen.add(op.file_path);
    const mitZeilen = typeof opts.zeilen === 'function' ? opts.zeilen(op.file_path) : opts.zeilen;
    const spleissMerken = VERSCHIEBENDE_TEXT_OPS.has(op.action) && autoZeilenDateien.has(op.file_path);
    try {
      const vorherText = istAutoZeilenOp(op) ? textSpleisse.get(op.file_path) : undefined;
      const wirkOp = vorherText && vorherText.length > 0 ? zeilenOpUmrechnen(op, vorherText) : op;
      const vorherInhalt = opts.beobachte ? buffers.get(op.file_path)?.finalContent ?? '' : '';
      const r: { context: string; sizeBefore: number; sizeAfter: number; zeilen?: ZeilenSplice; bereiche?: Bereich[] } = mitZeilen || spleissMerken
        ? applyOpMitZeilen(buffers, wirkOp, first, seq++, mitZeilen && opts.fein === true)
        : applyOpInMemory(buffers, wirkOp, first);
      if (opts.beobachte) {
        const datei = buffers.get(op.file_path);
        opts.beobachte(wirkOp, originalIndex, vorherInhalt, datei?.deleted ? '' : datei?.finalContent ?? '');
      }
      if (spleissMerken && r.zeilen) {
        const liste = textSpleisse.get(op.file_path) ?? [];
        liste.push({ splice: r.zeilen, index: originalIndex, action: op.action });
        textSpleisse.set(op.file_path, liste);
      }
      if (!mitZeilen) { delete r.zeilen; delete r.bereiche; }
      previews[originalIndex] = {
        index: originalIndex,
        file_path: op.file_path,
        action: op.action,
        ok: true,
        size_before: r.sizeBefore,
        size_after: r.sizeAfter,
        context: r.context.slice(0, 200),
        ...(r.zeilen && opts.zeilenInPreview ? { zeilen: r.zeilen } : {}),
        ...(['create', 'update', 'delete', 'move', 'copy'].includes(op.action) ? {
          coedit_ganzdatei: { op_index: originalIndex, file_path: op.file_path, grund: op.action + ': ganze Datei/Quell- oder Zielpfad' },
        } : {}),
      };
      if (r.zeilen) zeilen.set(originalIndex, r.zeilen);
      if (r.bereiche) bereiche.set(originalIndex, r.bereiche);
      folge.push(originalIndex);
    } catch (error) {
      const message = (error as Error).message;
      previews[originalIndex] = { index: originalIndex, file_path: op.file_path, action: op.action, ok: false, error: message };
      fehler.push({ index: originalIndex, message });
      if (!opts.weiterBeiFehler) break;
    }
  }
  return { previews, zeilen, bereiche, folge, fehler };
}

/** V2: content_hash der Datei nach dem commit an jeden Spleiss haengen (Kette zum naechsten commit). */
function setzeZeilenNach(previews: OpPreview[], buffers: Map<string, PreparedFile>): OpPreview[] {
  for (const preview of previews) {
    if (!preview?.zeilen) continue;
    const buf = buffers.get(preview.file_path);
    preview.zeilen.nach = !buf || buf.deleted ? EMPTY_CONTENT_HASH : buf.finalHash;
  }
  return previews;
}

/** Helper: laedt Datei in Buffer-Map wenn noch nicht geladen, schreibt Hash in expectedHashes. */
async function ensureBuffer(
  buffers: Map<string, PreparedFile>,
  expectedHashes: Record<string, string>,
  project: string,
  filePath: string,
): Promise<PreparedFile> {
  const existing = buffers.get(filePath);
  if (existing) return existing;
  const initialContent = (await getFileContentFromPg(project, filePath)) ?? '';
  const initialHash = contentHash(initialContent);
  expectedHashes[filePath] = initialHash;
  const buf = new PreparedFile(initialContent, initialHash);
  buffers.set(filePath, buf);
  return buf;
}


function touchedPaths(op: FileBatchOp): string[] {
  return (op.action === 'move' || op.action === 'copy') && op.new_path
    ? [op.file_path, op.new_path]
    : [op.file_path];
}

function asIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

/**
 * Befund 4 (28.09.2026): files-Antworten liefern Zeitstempel einheitlich als
 * ISO-8601 UTC mit Z (vorher Postgres-Text "2026-09-28 11:34:33.65834+02").
 * Befund 1: committed_at nur bei status='committed' — Altzeilen, in denen
 * cancel/stale committed_at gesetzt hatten, werden in der Antwort maskiert.
 */
function pruefePlanBezug(plan:{owner_identity_id?:string|null;ops?:FileBatchOp[]}):void {
  if((!aktuellerAgentAufruf() || aktuellerAgentAufruf()?.bezug.modus==='alt')
    && (plan.owner_identity_id || plan.ops?.some(op=>op.author_identity_id))) throw new Error('agent_bezug_nicht_freigegeben');
}
function opAgentKey(op: {agent_id?: string | null; author_identity_id?: string | null}, plan: { owner_agent_id: string | null; owner_identity_id?: string | null }): string {
  return fileAgentKey(op.agent_id ? {agent_id:op.agent_id,identity_id:op.author_identity_id} : {agent_id:plan.owner_agent_id,identity_id:plan.owner_identity_id});
}
function ownerAgentKey(plan: { owner_agent_id: string | null; owner_identity_id?: string | null }): string {
  return fileAgentKey({agent_id:plan.owner_agent_id,identity_id:plan.owner_identity_id});
}
function eventAgent(name: string | null, identityId?: string | null): string {
  return identityId ? 'identity:' + identityId : name?.startsWith('identity:') || name?.startsWith('legacy:') ? 'legacy:' + JSON.stringify(name) : name ?? '';
}
function eventName(value:string):string { return value.startsWith('legacy:') ? JSON.parse(value.slice(7)) as string : value; }
function eventScope(value:string):string { return value.startsWith('identity:') ? value : 'agent:' + eventName(value); }
function opEventAgent(op: FileBatchOp, plan: {owner_agent_id:string|null;owner_identity_id?:string|null}): string {
  return op.agent_id ? eventAgent(op.agent_id,op.author_identity_id) : eventAgent(plan.owner_agent_id,plan.owner_identity_id);
}
function waitAgentKey(wait: {waiting_agent: string | null;waiting_identity_id?: string | null}): string {
  return fileAgentKey({agent_id:wait.waiting_agent,identity_id:wait.waiting_identity_id});
}
function primaryAgentKey(wait: {primary_agent: string;primary_identity_id?: string | null}): string {
  return fileAgentKey({agent_id:wait.primary_agent,identity_id:wait.primary_identity_id});
}
function normalizePlanRow(row: FileBatchPlanRow): FileBatchPlanRow {
  if (!row.owner_identity_id) delete row.owner_identity_id;
  if(!row.committed_by_identity_id) delete row.committed_by_identity_id;
  if(!row.cancelled_by_identity_id) delete row.cancelled_by_identity_id;
  return {
    ...row,
    ...(row.owner_identity_id ? {owner_identity_id:row.owner_identity_id} : {}),
    expires_at: asIso(row.expires_at),
    created_at: asIso(row.created_at),
    committed_at: row.status === 'committed' && row.committed_at ? asIso(row.committed_at) : null,
  };
}

/**
 * insertAt (Runde 3, Nachtrag dc2d7eac a): gesetzt bei REINEN Einfuegungen (0 alte Zeilen ersetzt:
 * insert_after, search_replace mit replace = search + X bzw. X + search) — die Einfuegestelle in der
 * Basis, auf Zeilenanfang normalisiert. Zwei reine Einfuegungen an derselben Stelle sind kein Konflikt.
 */
type CoeditRegion =
  | { file_path: string; kind: 'file'; anchor: string }
  | { file_path: string; kind: 'span'; start: number; end: number; anchor: string; insertAt?: number };

/** Reine Einfuegung per search_replace: der Suchtext bleibt unveraendert davor bzw. dahinter stehen. */
function istReineEinfuegung(op: FileBatchOp): 'nach' | 'vor' | null {
  if (op.action === 'insert_after') return 'nach';
  if (op.action !== 'search_replace' || op.replace_all || !op.search || op.replace === undefined) return null;
  if (op.replace.length <= op.search.length) return null;
  if (op.replace.startsWith(op.search)) return 'nach';
  if (op.replace.endsWith(op.search)) return 'vor';
  return null;
}

/** Text, den eine Op neu in die Datei bringt (fuer: Anker erst durch eine andere Op erzeugt). */
function neuerTextVon(op: FileBatchOp): string {
  if (op.action === 'search_replace') return op.replace ?? '';
  if (op.action === 'search_replace_batch') return (op.edits ?? []).map((edit) => edit.replace).join('\n');
  return op.content ?? '';
}

/** Hinweis (kein Fehler): zwei Agenten fuegen an derselben Stelle ein bzw. einer setzt auf den Text des anderen auf. */
export interface CoeditInsertNote {
  file_path: string;
  left_op_index: number;
  right_op_index: number;
  left_agent_id: string;
  right_agent_id: string;
  left_identity_id?:string;
  right_identity_id?:string;
  reason: 'same_insert_point' | 'builds_on';
  message: string;
  plan_id?: string;
  ansehen?: string[];
}

function insertNoteText(note: Omit<CoeditInsertNote, 'message'>): string {
  const links = `Op ${note.left_op_index} (${note.left_agent_id})`;
  const rechts = `Op ${note.right_op_index} (${note.right_agent_id})`;
  return note.reason === 'builds_on'
    ? `INFO, kein Fehler: auf ${note.file_path} setzt eine Einfuegung auf Text auf, den die andere Op erst einfuegt (${links} / ${rechts}). Angewendet wird in Beitragsreihenfolge.`
    : `INFO, kein Fehler: ${links} und ${rechts} fuegen auf ${note.file_path} an DERSELBEN Stelle ein. Beide bleiben erhalten und werden in Beitragsreihenfolge `
      + `angewendet (erst Op ${note.left_op_index}, dann Op ${note.right_op_index}); die spaeter angewendete steht direkt an der Einfuegestelle `
      + `(bei insert_after / Einfuegen hinter demselben Anker also Op ${note.right_op_index} vor Op ${note.left_op_index}). Reihenfolge anders gewollt: abstimmen.`;
}

function baselineLineOffsets(content: string): number[] {
  const lines = content.split('\n');
  const offsets = [0];
  for (let i = 0; i < lines.length - 1; i++) {
    offsets.push(offsets[i] + lines[i].length + 1);
  }
  return offsets;
}

function fullFileRegion(filePath: string, anchor: string): CoeditRegion {
  return { file_path: filePath, kind: 'file', anchor };
}

type LineIndexCache = Map<string, { offsets: number[]; lineCount: number }>;

function regionsForCoeditOp(
  op: FileBatchOp,
  baselines: Map<string, string>,
  lineCache?: LineIndexCache,
): CoeditRegion[] {
  const filePath = op.file_path;
  const content = baselines.get(filePath) ?? '';

  if ((op.action === 'move' || op.action === 'copy') && op.new_path) {
    return [
      fullFileRegion(filePath, `${op.action}:source`),
      fullFileRegion(op.new_path, `${op.action}:target`),
    ];
  }
  if (['create', 'update', 'delete'].includes(op.action)) {
    return [fullFileRegion(filePath, `${op.action}:file`)];
  }
  if (op.action === 'search_replace_batch' || op.shift_mode === 'absolute') {
    return [fullFileRegion(filePath, `${op.action}:non_baseline`)];
  }
  if (op.action === 'search_replace') {
    if (!op.search) return [fullFileRegion(filePath, 'search_replace:unresolvable')];
    const regions: CoeditRegion[] = [];
    let from = 0;
    while (from <= content.length) {
      const start = content.indexOf(op.search, from);
      if (start < 0) break;
      regions.push({
        file_path: filePath,
        kind: 'span',
        start,
        end: start + op.search.length,
        anchor: `search:${start}:${start + op.search.length}`,
      });
      from = start + Math.max(1, op.search.length);
      if (!op.replace_all) break;
    }
    const art = istReineEinfuegung(op);
    const einzige = regions.length === 1 ? regions[0] : null;
    if (art && einzige && einzige.kind === 'span') {
      let punkt = art === 'nach' ? einzige.end : einzige.start;
      // "Anker" + "\nX" am Zeilenende ergibt dasselbe wie "X\n" am naechsten Zeilenanfang (= insert_after).
      if (art === 'nach' && (op.replace ?? '').slice(op.search.length).startsWith('\n') && content[punkt] === '\n') punkt++;
      regions[0] = { ...einzige, insertAt: punkt };
    }
    return regions.length > 0
      ? regions
      : [fullFileRegion(filePath, 'search_replace:unresolvable')];
  }

  // Zeilen-Index je Datei nur EINMAL bauen: bei 1 Mio. Zeilen und hunderten Ops war
  // das Split der ganzen Datei pro Op der teuerste Teil der Konfliktpruefung.
  let lineIndex = lineCache?.get(filePath);
  if (!lineIndex) {
    const built = baselineLineOffsets(content);
    lineIndex = { offsets: built, lineCount: built.length };
    lineCache?.set(filePath, lineIndex);
  }
  const { offsets, lineCount } = lineIndex;
  if (op.action === 'insert_after') {
    const line = op.after_line;
    if (line === undefined || line < 0 || line > lineCount) {
      return [fullFileRegion(filePath, 'insert_after:unresolvable')];
    }
    const point = line === 0 ? 0 : line < lineCount ? offsets[line] : content.length;
    return [{
      file_path: filePath,
      kind: 'span',
      start: point,
      end: point,
      anchor: `after:${line}:${point}`,
      insertAt: point,
    }];
  }
  if (op.action === 'replace_lines' || op.action === 'delete_lines') {
    const startLine = op.line_start;
    const endLine = op.line_end;
    if (
      startLine === undefined || endLine === undefined ||
      startLine < 1 || endLine < startLine || endLine > lineCount
    ) {
      return [fullFileRegion(filePath, `${op.action}:unresolvable`)];
    }
    const start = offsets[startLine - 1];
    const end = endLine < lineCount ? offsets[endLine] : content.length;
    return [{
      file_path: filePath,
      kind: 'span',
      start,
      end,
      anchor: `lines:${startLine}:${endLine}`,
    }];
  }
  return [fullFileRegion(filePath, `${op.action}:unresolvable`)];
}


/** P22-T198: nur Batch/absolute brauchen die zusaetzliche Herkunftsspur.
 * Reihenfolge und tatsaechlicher Zwischenstand kommen aus wendeOpsAn, nicht aus
 * einer zweiten Anwende-Implementierung. Alte Baseline-Spans bleiben fuer die
 * uebrigen Op-Arten und die bestehenden Einfuegungs-Hinweise unveraendert. */
function projizierteCoeditRegionen(ops: FileBatchOp[], baselines: Map<string, string>): CoeditRegion[][] {
  const lineCache: LineIndexCache = new Map();
  const regions = ops.map(op => regionsForCoeditOp(op, baselines, lineCache));
  if (!ops.some(op => op.action === 'search_replace_batch' || op.shift_mode === 'absolute')) return regions;
  const buffers = new Map<string, PreparedFile>();
  for (const pfad of uniqueStrings(ops.flatMap(touchedPaths))) {
    const text = baselines.get(pfad) ?? '';
    buffers.set(pfad, new PreparedFile(text));
  }
  const spur = new CoeditRegionSpur(baselines);
  try {
    wendeOpsAn(buffers, ops, { zeilen: false, weiterBeiFehler: true,
      beobachte: (op, index, vorher, nachher) => spur.observe(op, index, vorher, nachher) });
    ops.forEach((op, index) => {
      if (op.action === 'search_replace_batch' || op.shift_mode === 'absolute')
        regions[index] = spur.regionen.get(index) ?? [fullFileRegion(op.file_path, op.action + ':Anwendepruefung_gescheitert')];
    });
  } catch {
    // Der normale Trockenlauf meldet den Anwende-/Reihenfolgefehler. Kein Bereich wird geraten.
  }
  return regions;
}

function coeditRegionsOverlap(left: CoeditRegion, right: CoeditRegion): boolean {
  if (left.kind === 'file' || right.kind === 'file') return true;
  const leftPoint = left.start === left.end;
  const rightPoint = right.start === right.end;
  // P22-T198: erzeugter Text erbt den kanonischen Einfuegepunkt. Bei einer
  // Ersetzung (ohne insertAt) muss er auch die dortige Einfuegung treffen,
  // deren alter Suchanker vor dem Punkt enden kann. Zwei reine Einfuegungen
  // werden bereits vorher als gleicherPunkt freigestellt.
  if (rightPoint && left.insertAt === right.start) return true;
  if (leftPoint && right.insertAt === left.start) return true;
  if (leftPoint && rightPoint) return left.start === right.start;
  if (leftPoint) return left.start >= right.start && left.start <= right.end;
  if (rightPoint) return right.start >= left.start && right.start <= left.end;
  return left.start < right.end && right.start < left.end;
}

function detectCrossAgentConflicts(
  ops: FileBatchOp[],
  baselines: Map<string, string>,
  /** Runde 3: sammelt Einfuege-Hinweise (gleiche Einfuegestelle / setzt auf fremden Text auf) — kein Konflikt. */
  hinweise?: CoeditInsertNote[],
): CoeditConflictDetail[] {
  const regions = projizierteCoeditRegionen(ops, baselines);
  // Runde 3 (Nachtrag dc2d7eac b): eine reine Einfuegung, deren Anker es in der Basis noch nicht gibt,
  // weil erst eine andere Op ihn einfuegt, liegt an deren Einfuegestelle — statt als Datei-Konflikt mit
  // allen Ops der Datei zu gelten. Wer auf fremden Text aufsetzt, laesst ihn unveraendert (reine Einfuegung).
  const bautAuf = new Map<number, number>();
  ops.forEach((op, index) => {
    const eigene = regions[index];
    if (eigene.length !== 1 || eigene[0].anchor !== 'search_replace:unresolvable' || !op.search) return;
    if (!istReineEinfuegung(op)) {
      // P6-T34: eigene Folgeersetzung auf neuem Text (25209 Op8 -> Op9).
      // Die Baseline kennt den Suchtext noch nicht. Nur eine eindeutig fruehere,
      // eigene Quelle darf die Region liefern; fremde/mehrdeutige bleiben konservativ.
      if (!op.agent_id || op.replace_all) return;
      const quellen = ops.flatMap((other, otherIndex) =>
        otherIndex < index && other.file_path === op.file_path && neuerTextVon(other).includes(op.search as string)
          ? [otherIndex] : []);
      if (quellen.length !== 1 || fileAgentKey({agent_id:ops[quellen[0]].agent_id??null,identity_id:ops[quellen[0]].author_identity_id}) !== fileAgentKey({agent_id:op.agent_id??null,identity_id:op.author_identity_id})) return;
      const quelle = quellen[0];
      regions[index] = regions[quelle].map((region) => region.kind === 'file' ? region : ({
        file_path: region.file_path,
        kind: 'span',
        start: region.insertAt ?? region.start,
        end: region.insertAt ?? region.end,
        anchor: `ersetzt-eigene-op:${quelle}`,
      }));
      // Kein insertAt/builds_on: eine Ersetzung bekommt keine Einfuegungsfreistellung.
      return;
    }
    const quelle = ops.findIndex((other, otherIndex) => otherIndex !== index && other.file_path === op.file_path
      && neuerTextVon(other).includes(op.search as string));
    if (quelle < 0) return;
    bautAuf.set(index, quelle);
    regions[index] = regions[quelle].map((region) => {
      if (region.kind !== 'span') return region;
      const punkt = region.insertAt ?? region.end;
      return { ...region, start: punkt, end: punkt, insertAt: punkt, anchor: `nach-op:${quelle}` };
    });
  });
  const conflicts: CoeditConflictDetail[] = [];
  for (let leftIndex = 0; leftIndex < ops.length; leftIndex++) {
    const leftAgent = ops[leftIndex].agent_id ?? 'unknown';
    for (let rightIndex = leftIndex + 1; rightIndex < ops.length; rightIndex++) {
      const rightAgent = ops[rightIndex].agent_id ?? 'unknown';
      if (fileAgentKey({agent_id:leftAgent,identity_id:ops[leftIndex].author_identity_id}) === fileAgentKey({agent_id:rightAgent,identity_id:ops[rightIndex].author_identity_id})) continue;
      for (const left of regions[leftIndex]) {
        for (const right of regions[rightIndex]) {
          if (left.file_path !== right.file_path) continue;
          // Runde 3 (Nachtrag dc2d7eac a): zwei REINE Einfuegungen an derselben Stelle sind kein Konflikt —
          // beide werden in Beitragsreihenfolge angewendet (prepareOpsForApply: gleiche Zeile -> Plan-Reihenfolge),
          // jede genau einmal. Ersetzungen/Loeschungen, die sich ueberlappen, bleiben Konflikt.
          const gleicherPunkt = left.kind === 'span' && right.kind === 'span'
            && left.insertAt !== undefined && left.insertAt === right.insertAt;
          const aufbauend = bautAuf.get(rightIndex) === leftIndex || bautAuf.get(leftIndex) === rightIndex;
          if (gleicherPunkt || aufbauend) {
            const note: Omit<CoeditInsertNote, 'message'> = {
              file_path: left.file_path, left_op_index: leftIndex, right_op_index: rightIndex,
              left_agent_id: leftAgent, right_agent_id: rightAgent,
              ...(ops[leftIndex].author_identity_id ? {left_identity_id:ops[leftIndex].author_identity_id} : {}),
              ...(ops[rightIndex].author_identity_id ? {right_identity_id:ops[rightIndex].author_identity_id} : {}), reason: aufbauend ? 'builds_on' : 'same_insert_point',
            };
            hinweise?.push({ ...note, message: insertNoteText(note) });
            continue;
          }
          if (!coeditRegionsOverlap(left, right)) continue;
          conflicts.push({
            file_path: left.file_path,
            left_op_index: leftIndex,
            right_op_index: rightIndex,
            left_agent_id: leftAgent,
            right_agent_id: rightAgent,
            ...(ops[leftIndex].author_identity_id ? {left_identity_id:ops[leftIndex].author_identity_id} : {}),
            ...(ops[rightIndex].author_identity_id ? {right_identity_id:ops[rightIndex].author_identity_id} : {}),
            reason:
              left.kind === 'span' && right.kind === 'span' && left.anchor === right.anchor
                ? 'same_anchor'
                : left.kind === 'file' || right.kind === 'file'
                  ? 'file_level_overlap'
                  : 'overlapping_range',
            ...((left.kind === 'file' || right.kind === 'file') ? { ganzdatei_ops: [
              ...(left.kind === 'file' ? [{ op_index: leftIndex, agent_id: leftAgent, file_path: left.file_path, grund: left.anchor }] : []),
              ...(right.kind === 'file' ? [{ op_index: rightIndex, agent_id: rightAgent, file_path: right.file_path, grund: right.anchor }] : []),
            ] } : {}),
            message: `Cross-Agent-Konflikt auf ${left.file_path}: Op ${leftIndex} (${leftAgent}) und Op ${rightIndex} (${rightAgent}).`
              + (left.kind === 'file' ? ` Ganzdatei-Region von Op ${leftIndex}: ${left.anchor}.` : '')
              + (right.kind === 'file' ? ` Ganzdatei-Region von Op ${rightIndex}: ${right.anchor}.` : ''),
          });
        }
      }
    }
  }
  return conflicts;
}

function conflictPreviews(
  ops: FileBatchOp[],
  conflicts: CoeditConflictDetail[],
): OpPreview[] {
  return ops.map((op, index) => {
    const related = conflicts.filter(
      (conflict) => conflict.left_op_index === index || conflict.right_op_index === index,
    );
    return {
      index,
      file_path: op.file_path,
      action: op.action,
      ok: related.length === 0,
      ...(related.length > 0
        ? { error: related.map((conflict) => conflict.message).join(' | ') }
        : { context: `coedit: Op von ${op.agent_id ?? 'unknown'} konfliktfrei integriert` }),
    };
  });
}

function buildCombinedCoeditPreview(
  plan: FileBatchPlanRow,
  baselines: Map<string, string>,
  /** V2 ohne Grenze: nur beim commit — je Op den Zeilen-Spleiss in previews[].zeilen festhalten. */
  mitZeilen = false,
):
  | { ok: true; buffers: Map<string, PreparedFile>; previews: OpPreview[] }
  | { ok: false; conflict: CoeditConflictDetail; previews: OpPreview[] } {
  const buffers = new Map<string, PreparedFile>();
  for (const [filePath, expectedHash] of Object.entries(plan.expected_hashes)) {
    const content = baselines.get(filePath) ?? '';
    buffers.set(filePath, new PreparedFile(content, expectedHash));
  }
  let applyPlan: Array<{ op: FileBatchOp; originalIndex: number }>;
  try {
    applyPlan = prepareOpsForApply(plan.ops);
  } catch (error) {
    const message = (error as Error).message;
    const conflict: CoeditConflictDetail = {
      file_path: plan.ops[0]?.file_path ?? '',
      left_op_index: 0,
      right_op_index: 0,
      left_agent_id: plan.ops[0]?.agent_id ?? 'unknown',
      right_agent_id: plan.ops[0]?.agent_id ?? 'unknown',
      reason: 'composite_reapply_failed',
      message,
    };
    return { ok: false, conflict, previews: conflictPreviews(plan.ops, [conflict]) };
  }

  // P15-T22: dieselbe Anwende-Schleife wie Trockenlauf, Legacy-commit und Plan-Schatten (wendeOpsAn).
  const angewendet = wendeOpsAn(buffers, plan.ops, { zeilen: mitZeilen, zeilenInPreview: true, weiterBeiFehler: false }, applyPlan);
  const gescheitert = angewendet.fehler[0];
  if (gescheitert) {
    const op = plan.ops[gescheitert.index];
    const conflict: CoeditConflictDetail = {
      file_path: op.file_path,
      left_op_index: gescheitert.index,
      right_op_index: gescheitert.index,
      left_agent_id: op.agent_id ?? 'unknown',
      right_agent_id: op.agent_id ?? 'unknown',
      reason: 'composite_reapply_failed',
      message: `Gemeinsamer Re-Apply von Op ${gescheitert.index} fehlgeschlagen: ${gescheitert.message}`,
    };
    return { ok: false, conflict, previews: conflictPreviews(plan.ops, [conflict]) };
  }
  const previews = angewendet.previews;
  return { ok: true, buffers, previews: mitZeilen ? setzeZeilenNach(previews, buffers) : previews };
}

/**
 * E1 READY-GATE (Entscheidung 29.09.2026, Variante b): wie viele Sekunden echte Tool-Aktivitaet
 * (tool_calls) einen noch nicht bereiten Beitragenden/Wartenden "aktiv" halten. P22-T199 (Freigabe bf31526a E5):
 * Einstellung coedit_aktiv_sekunden (admin ausweis_fristen, projekt > global); ohne PG-Wert wie live die Env
 * SYNAPSE_COEDIT_AKTIV_MIN (Minuten, je Aufruf) bzw. 300 s (t223-Nachbesserung: kein stiller Wechsel, der E5-Wert 60 s
 * wird ausdruecklich gesetzt). Nur bei Schalter coedit_ohne_gate AUS wirksam (bei EIN gibt es kein Gate).
 */
async function coeditAktivSekunden(project: string | null): Promise<number> {
  return (await coeditAktivFrist(project)).sekunden;
}

/**
 * Runde 3 (Befund 46ccab5b-6): EIN Status je Agent ueber mehrere Waits, gleich in contributions und
 * commit_wartet_auf: der am wenigsten fortgeschrittene OFFENE (waiting < conflict < linked); sind alle
 * fertig, ready vor no_changes.
 */
const WAIT_RANG: Record<string, number> = { waiting: 0, conflict: 1, linked: 2, no_changes: 3, ready: 4 };
function gesamtWaitStatus(stati: string[]): string {
  const offen = stati.filter((status) => status !== 'ready' && status !== 'no_changes');
  if (offen.length > 0) return offen.reduce((best, status) => ((WAIT_RANG[status] ?? 0) < (WAIT_RANG[best] ?? 0) ? status : best));
  return stati.reduce((best, status) => ((WAIT_RANG[status] ?? 0) > (WAIT_RANG[best] ?? 0) ? status : best));
}

/**
 * E1: Auf wen wartet ein commit dieses Plans? Nur auf Wartende/Beitragende mit an diesen Plan
 * GEBUNDENEM Wait, die noch nicht ready/no_changes sind UND in den letzten coeditAktivMinuten()
 * echte Tool-Aktivitaet hatten. Inaktive blockieren nie (ihre schon beigetragenen Ops werden
 * mitgeschrieben), Owner und Aufrufer selbst auch nicht. Harnesse sind unterschiedlich schnell:
 * ein langsamer, aber aktiver Agent verliert so seinen Beitrag nicht; ein verschwundener haelt
 * niemanden auf (Grundidee: keine blinde Barriere).
 */
async function readyGateBlockers(
  queryable: { query: PoolClient['query'] },
  plan: { id: string; project: string; owner_agent_id: string | null; owner_identity_id?: string | null; expected_hashes: Record<string, string> },
  caller: string | null,
): Promise<CommitWaitingFor[]> {
  const offen = await queryable.query<{
    waiting_agent: string; waiting_identity_id?: string | null; status: string; shared_files: string[]; contributed_files: string[]; no_change_files: string[];
  }>(
    `SELECT waiting_agent, waiting_identity_id, status::text AS status, shared_files, contributed_files, no_change_files
       FROM file_batch_waits
      WHERE primary_plan_id = $1::bigint AND waiting_agent IS NOT NULL
        AND status <> 'closed'
        AND NOT (${fileAgentSql('waiting_agent','waiting_identity_id','$2',plan.owner_identity_id)}) AND NOT (${caller ? fileCallerSql('waiting_agent','waiting_identity_id','$3') : '$3::text IS NOT NULL'})
      ORDER BY waiting_agent`,
    [plan.id, plan.owner_agent_id, caller],
  );
  const relevant = offen.rows.map(wait => waitImZiel(wait, plan.expected_hashes)).filter(wait =>
    wait.shared_files.length > 0 && (!['ready', 'no_changes'].includes(wait.status)
      || wait.shared_files.some(pfad => !wait.contributed_files.includes(pfad) && !wait.no_change_files.includes(pfad))));
  if (relevant.length === 0) return [];
  const sekunden = await coeditAktivSekunden(plan.project);
  const aktiv = await queryable.query<{ agent_id: string; ts: Date | string }>(
    `SELECT CASE WHEN identity_id IS NOT NULL THEN 'identity:'||identity_id ELSE 'legacy:'||to_json(agent_id)::text END AS agent_id, MAX(ts) AS ts
       FROM tool_calls
      WHERE (CASE WHEN identity_id IS NOT NULL THEN 'identity:'||identity_id ELSE 'legacy:'||to_json(agent_id)::text END) = ANY($1::text[]) AND (project = $2 OR project IS NULL)
        AND ts > NOW() - make_interval(secs => $3::double precision)
      GROUP BY 1`,
    [uniqueStrings(relevant.map(waitAgentKey)), plan.project, sekunden],
  );
  const letzte = new Map(aktiv.rows.map((row) => [row.agent_id, new Date(row.ts)] as const));
  const proAgent = new Map<string, CommitWaitingFor>();
  for (const wait of relevant) {
    const ts = letzte.get(waitAgentKey(wait));
    if (!ts) continue;
    const erledigt = new Set([...wait.contributed_files, ...wait.no_change_files]);
    const fehlend = wait.shared_files.filter((filePath) => !erledigt.has(filePath));
    const eintrag = proAgent.get(waitAgentKey(wait)) ?? {
      agent_id: wait.waiting_agent,
      ...(wait.waiting_identity_id ? {identity_id:wait.waiting_identity_id} : {}),
      wait_status: wait.status,
      letzte_aktivitaet: ts.toISOString(),
      inaktiv_ab: new Date(ts.getTime() + sekunden * 1000).toISOString(),
      dateien: [],
    };
    eintrag.wait_status = gesamtWaitStatus([eintrag.wait_status, wait.status]);
    eintrag.dateien = uniqueStrings([...eintrag.dateien, ...(fehlend.length > 0 ? fehlend : wait.contributed_files)]);
    proAgent.set(waitAgentKey(wait), eintrag);
  }
  return [...proAgent.values()];
}

async function releaseIdentityCommitReservations(
  client:{query:PoolClient['query']}, project:string, planId:string, paths:string[], identities:string[],
  retained:string[], callerIdentity:string|null,
):Promise<Array<{agent_id:string;identity_id:string;file_path:string}>> {
  const result=await client.query<{agent_id:string;identity_id:string;file_path:string}>(
    `UPDATE agent_identitaet_file_reservations SET released_at=COALESCE(
      (SELECT committed_at FROM file_batch_plans WHERE id=$2::bigint),NOW()),plan_id=COALESCE(plan_id,$2::bigint)
      WHERE project=$1 AND released_at IS NULL
      AND ((file_path=ANY($3::text[]) AND identity_id=ANY($4::text[]) AND NOT(identity_id=ANY($5::text[])))
        OR (identity_id=$6 AND plan_id IS NULL)) RETURNING agent_id,identity_id,file_path`,
    [project,planId,paths,identities,retained.filter(x=>x.startsWith('identity:')).map(x=>x.slice(9)),callerIdentity]);
  return result.rows;
}
function planIdentityIds(plan:{owner_identity_id?:string|null;ops:FileBatchOp[]}, waits:CoeditWaitRow[]=[]):string[] {
  return uniqueStrings([plan.owner_identity_id??'',...plan.ops.map(op=>op.author_identity_id??''),
    ...waits.flatMap(w=>[w.waiting_identity_id??'',w.primary_identity_id??''])].filter(Boolean));
}
function waitingForContributorsResult(planId: string, blockers: CommitWaitingFor[], aktivSekunden: number): CommitBatchResult {
  const wer = blockers.map((b) => `${b.agent_id} (${b.wait_status}: ${b.dateien.join(', ')})`).join('; ');
  return {
    success: false,
    plan_id: planId,
    status: 'waiting_for_contributors',
    error: 'waiting_for_contributors',
    waiting_for: blockers,
    message:
      `Kein Fehler, nichts geschrieben, Plan ${planId} bleibt offen: ${blockers.length} aktive(r) Beitragende(r) noch nicht ready — ${wer}. ` +
      'Laut Tool-Aktivitaet arbeiten sie noch daran; ihr Beitrag soll nicht verloren gehen. ' +
      `Warten ohne Schleife: files(action:"commit", plan_id:"${planId}", wait_seconds:50) schreibt, sobald alle ready/no_changes ` +
      `melden oder ${aktivSekunden} s ohne Tool-Aktivitaet sind (inaktiv_ab, Einstellung coedit_aktiv_sekunden). Inzwischen an anderen Dateien weiterarbeiten.`,
  };
}

type PlanFolgeEventTyp = 'PLAN_COMMITTED' | 'PLAN_CANCELLED' | 'PLAN_CHANGED' | 'PLAN_FOLLOWUP';

/**
 * V1 (Entscheidung 29.09.2026): Bei commit, cancel, Rueckzug und Folgeplan bekommt JEDER
 * betroffene Beitragende/Wartende ein persistentes Event, das in pending_events steht, bis er es
 * quittiert — statt PLAN_READY still zu quittieren (vorher erfuhr ein Wartender vom commit erst,
 * wenn er selbst nachfragte). Erledigte PLAN_READY werden nur fuer quittiereFuer quittiert: die,
 * die im selben Zug ihr Nachfolge-Event bekommen, und den Ausloeser selbst.
 */
async function emitPlanFolgeEvents(
  client: PoolClient,
  args: {
    project: string;
    planId: string;
    typ: PlanFolgeEventTyp;
    actor: string | null;
    empfaenger: Array<{ agent: string; payload: Record<string, unknown> }>;
    dedupe?: string;
    grund: string;
    quittiereFuer: string[];
  },
): Promise<void> {
  const gesehen = new Set<string>();
  for (const { agent, payload } of args.empfaenger) {
    if (!agent || agent === eventAgent(args.actor,aktuelleAgentIdentityId(args.project,args.actor)) || gesehen.has(agent)) continue;
    gesehen.add(agent);
    await emitEventOnce({
      project: args.project,
      eventType: args.typ,
      priority: 'normal',
      scope: eventScope(agent),
      sourceId: args.actor ?? 'synapse',
      payload: JSON.stringify({ plan_id: args.planId, ...payload }),
      requiresAck: true,
      dedupeKey: `${args.typ.toLowerCase()}:${args.planId}${args.dedupe ? `:${args.dedupe}` : ''}`,
    }, client);
  }
  const quittieren = uniqueStrings(args.quittiereFuer.filter(Boolean).map(agent => agent === args.actor ? eventAgent(agent,aktuelleAgentIdentityId(args.project,args.actor)) : agent));
  if (quittieren.length > 0) await resolvePlanReadyEvents(client, args.project, args.planId, args.grund, quittieren);
}

/**
 * V1: Wer ist von einem Plan betroffen? Gebundene Waits (nicht closed), ungebundene wartende
 * Waits auf den Owner fuer diese Dateien (sie haetten ihn als Ziel), Op-Autoren und der Owner.
 */
async function planBeteiligte(
  client: PoolClient,
  plan: { id: string; project: string; owner_agent_id: string | null; owner_identity_id?: string | null; ops: FileBatchOp[]; expected_hashes: Record<string, string> },
): Promise<{ waits: CoeditWaitRow[]; autoren: string[] }> {
  const waits = await client.query<CoeditWaitRow>(
    `${COEDIT_WAIT_SELECT}
      WHERE project = $1 AND waiting_agent IS NOT NULL AND status <> 'closed'
        AND (primary_plan_id = $2::bigint
          OR ($3::text IS NOT NULL AND primary_plan_id IS NULL AND ${fileAgentSql('primary_agent','primary_identity_id','$3',plan.owner_identity_id)}
              AND status = 'waiting' AND shared_files && $4::text[]))
      ORDER BY waiting_agent, wait_token`,
    [plan.project, plan.id, plan.owner_agent_id, Object.keys(plan.expected_hashes ?? {})],
  );
  const autoren = uniqueStrings([
    eventAgent(plan.owner_agent_id,plan.owner_identity_id),
    ...(Array.isArray(plan.ops) ? plan.ops : []).map((op) => opEventAgent(op,plan)),
  ].filter(Boolean));
  return { waits: waits.rows, autoren };
}

type CommitAuthorReservationTransfer = {
  filePaths: string[];
  expiresAt: string | null;
  versions: string[];
  hashes: Record<string, string>;
};

/** Erhaelt Reservierungen anderer Op-Autoren auf dem committed Datenstand. */
async function rebaseCommitAuthorReservations(
  client: PoolClient,
  plan: { id: string; project: string; owner_agent_id: string | null; owner_identity_id?: string | null; ops: FileBatchOp[]; expected_hashes: Record<string, string> },
  caller: string | null,
  /** P22-T199: Teilcommit ohne Gate - Versionen stehen unter der eigenen batch_id, nicht unter plan.id. */
  batchId: string = plan.id,
): Promise<Map<string, CommitAuthorReservationTransfer>> {
  const config = getReservationTtlConfig();
  const dateien = Object.keys(plan.expected_hashes ?? {});
  const autoren = uniqueStrings([
    eventAgent(plan.owner_agent_id,plan.owner_identity_id),
    ...(Array.isArray(plan.ops) ? plan.ops : []).map((op) => opEventAgent(op,plan)),
  ].filter((agent) => agent && agent !== eventAgent(caller,aktuelleAgentIdentityId(plan.project,caller))));
  const transfers = new Map<string, CommitAuthorReservationTransfer>();
  for (const agent of autoren) {
    const identityId = agent.startsWith('identity:') ? agent.slice(9) : null;
    const table=identityId ? 'agent_identitaet_file_reservations' : 'file_reservations';
    const rows = await client.query<{ file_path: string; hash: string; expires_at: Date | string }>(
      `UPDATE ${table} r
          SET plan_id = NULL,
              content_hash_at_reservation = CASE WHEN cf.deleted_at IS NULL THEN cf.content_hash ELSE $5 END,
              reserved_at = NOW(),
              last_extended_at = NOW(),
              expires_at = NOW() + ($6::double precision * INTERVAL '1 second')
         FROM code_files cf
        WHERE r.project = $1 AND ${identityId ? 'r.identity_id' : 'r.agent_id'} = $2
          AND r.file_path = ANY($3::text[]) AND r.released_at IS NULL
          AND (r.plan_id = $4::bigint OR r.plan_id IS NULL)
          AND cf.project = r.project AND cf.file_path = r.file_path
        RETURNING r.file_path,
                  r.content_hash_at_reservation AS hash,
                  r.expires_at`,
      [plan.project, identityId ?? eventName(agent), dateien, plan.id, EMPTY_CONTENT_HASH, config.planlessMinutes * 60],
    );
    const versions = await client.query<{ id: string }>(
      `SELECT id::text AS id FROM file_versions
        WHERE project = $1 AND batch_id = $2::bigint
        ORDER BY id`,
      [plan.project, batchId],
    );
    const hashes = Object.fromEntries(rows.rows.map((row) => [row.file_path, row.hash]));
    transfers.set(agent, {
      filePaths: rows.rows.map((row) => row.file_path),
      expiresAt: rows.rows.length > 0 ? new Date(rows.rows[0].expires_at).toISOString() : null,
      versions: versions.rows.map((row) => row.id),
      hashes,
    });
  }
  return transfers;
}

/** V1: PLAN_COMMITTED an alle Betroffenen ausser dem Committer, mit ihrem fehlenden Anteil. */
async function notifyPlanCommitted(
  client: PoolClient,
  plan: { id: string; project: string; owner_agent_id: string | null; owner_identity_id?: string | null; ops: FileBatchOp[]; expected_hashes: Record<string, string> },
  caller: string | null,
  reservationTransfers: Map<string, CommitAuthorReservationTransfer> = new Map(),
): Promise<void> {
  const { waits, autoren } = await planBeteiligte(client, plan);
  const fehlt = new Map<string, string[]>(autoren.map((agent) => [agent, []] as const));
  for (const wait of waits) {
    const agent = eventAgent(wait.waiting_agent,wait.waiting_identity_id);
    const offen = remainingWaitFiles(wait); // P22-T198: ausserhalb des fertigen Ziel-Scope bleibt der Beitrag offen.
    fehlt.set(agent, uniqueStrings([...(fehlt.get(agent) ?? []), ...offen]));
  }
  const dateien = Object.keys(plan.expected_hashes ?? {});
  const empfaenger = [...fehlt].filter(([agent]) => agent !== eventAgent(caller,aktuelleAgentIdentityId(plan.project,caller))).map(([agent, offen]) => {
    const transfer = reservationTransfers.get(agent);
    const hinweis = transfer
      ? 'Deine Aenderungen aus Plan ' + plan.id + ' wurden von ' + (caller ?? 'unbekannt')
        + ' committet (Batch ' + plan.id + '; Versionen ' + (transfer.versions.join(', ') || 'keine Version-ID') + '). '
        + 'Sie sind bereits enthalten. '
        + (transfer.filePaths.length > 0
          ? 'Deine Reservierungen gelten auf dem neuen Stand (' + transfer.filePaths.join(', ') + '; Hashes '
            + JSON.stringify(transfer.hashes) + ') bis ' + (transfer.expiresAt ?? 'zum Ablauf') + '. '
          : 'Es gab keine aktive Autoren-Reservierung zum Uebernehmen. ')
        + 'Weitere Aenderungen bitte in einem neuen Plan. Ohne weitere Aenderungen: reservation_release. '
        + 'Alte anchor_text/expected_hashes sind ungueltig; code_intel file bzw. files read auf dem neuen Stand, danach neu planen.'
      : offen.length > 0
        ? 'Dein Beitrag zu ' + offen.join(', ') + ' ist NICHT in diesem commit. coedit_add mit plan_id ' + plan.id
          + ' legt ihn in einen Folgeplan auf den aktuellen Stand (Zeilen werden umgerechnet) — oder neu planen.'
        : 'Plan ' + plan.id + ' ist geschrieben; restore_batch mit batch_id ' + plan.id + ' rollt ihn zurueck.';
    return {
      agent,
      payload: {
        batch_id: plan.id,
        committed_by: caller,
        dateien,
        ...(transfer ? {
          version_ids: transfer.versions,
          reservierungen: transfer.filePaths.map((file_path) => ({
            file_path, content_hash_at_reservation: transfer.hashes[file_path], expires_at: transfer.expiresAt,
          })),
        } : {}),
        ...(offen.length > 0 ? { offene_dateien: offen } : {}),
        hinweis,
      },
    };
  });
  await emitPlanFolgeEvents(client, {
    project: plan.project, planId: plan.id, typ: 'PLAN_COMMITTED', actor: caller, empfaenger,
    grund: 'Plan ' + plan.id + ' committed', quittiereFuer: [...empfaenger.map((eintrag) => eintrag.agent), caller ?? ''],
  });
}

async function commitCoeditBatch(args: {
  auto_commit?: boolean;
  plan_id: string;
  agent_id?: string;
  task_id?: string;
  agent_note?: string;
}, fsPlan: string): Promise<CommitBatchResult> {
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const planRes = await client.query<FileBatchPlanRow>(
      `SELECT id::text AS id, project, owner_agent_id, owner_identity_id, committed_by_identity_id, cancelled_by_identity_id, ops, expected_hashes, previews,
              status, open_for_coedit, notify_channel, reason,
              expires_at::text AS expires_at, created_at::text AS created_at,
              committed_at::text AS committed_at
         FROM file_batch_plans
        WHERE id = $1::bigint
        FOR UPDATE`,
      [args.plan_id],
    );
    const plan = planRes.rows[0];
    if(plan) pruefePlanBezug(plan);
    if (!plan) {
      await client.query('ROLLBACK');
      return {
        success: false, plan_id: args.plan_id, status: 'cancelled',
        error: 'plan_not_found', message: `Plan ${args.plan_id} nicht gefunden.`,
      };
    }
    if (plan.status !== 'open') {
      await client.query('ROLLBACK');
      return {
        success: false, plan_id: args.plan_id, status: plan.status,
        error: plan.status, message: `Plan ${args.plan_id} ist nicht offen (Status: ${plan.status}).`,
      };
    }

    if(JSON.stringify([plan.ops,plan.expected_hashes])!==fsPlan) {
      await client.query('ROLLBACK');
      return {success:false,plan_id:args.plan_id,status:'open',error:'fs_plan_changed',message:'Plan während FS-Prüfung geändert; commit erneut ausführen, damit alle aktuellen Pfade geprüft werden.'};
    }
    // Einheitliche Lock-Reihenfolge mit coedit_add: zuerst Primaerplan, dann Waits.
    // FOR UPDATE sperrt bestehende Zeilen; der Wait-Tabellenlock verhindert
    // Phantom-INSERTs zwischen Gate und COMMIT. code_files bleibt bis COMMIT gesperrt.
    await lockFilesForPlanning(client, plan.project, Object.keys(plan.expected_hashes));
    // KEINE Tabellensperre mehr auf file_batch_waits (Stresstest 875d6a8c: 4 Deadlocks).
    // Sie schuetzte das Ready-Gate gegen Phantom-Waits; das Gate gibt es nicht mehr. Mit ihr
    // hielt commit die Tabelle (SHARE ROW EXCLUSIVE) und wollte Wait-Zeilen, die ein
    // gleichzeitiges coedit_add auf einen ANDEREN Plan (Geschwister-Wait desselben Traegers)
    // schon gesperrt hatte — das wiederum brauchte fuer sein UPDATE die Tabelle: Zyklus.
    // Schutz bleibt: Plan-Zeile (FOR UPDATE), Datei-Sperre, Zeilensperre der gebundenen Waits.
    await client.query('LOCK TABLE code_files IN SHARE ROW EXCLUSIVE MODE');

    const planPaths = Object.keys(plan.expected_hashes);
    const linkedWaits = await client.query<CoeditWaitRow>(
      `${COEDIT_WAIT_SELECT}
        WHERE primary_plan_id = $1::bigint
        ORDER BY source_plan_id, wait_token
        FOR UPDATE`,
      [args.plan_id],
    );
    // E1 READY-GATE (Entscheidung 29.09.2026, Variante b — sichtbar, ohne tote Blocker): commit
    // wartet nur auf gebundene Wartende/Beitragende, die noch nicht ready/no_changes sind UND in
    // den letzten coedit_aktiv_sekunden (ohne PG-Wert Env SYNAPSE_COEDIT_AKTIV_MIN) echte Tool-Aktivitaet hatten (readyGateBlockers).
    // Inaktive blockieren nie, ihre schon beigetragenen Ops werden mitgeschrieben. Blockiert ist
    // kein Endzustand: Antwort waiting_for_contributors, Plan bleibt offen (commit mit wait_seconds
    // wartet serverseitig). Wer committet, ist mit seinem eigenen Beitrag fertig: seine Waits gelten
    // als ready — sonst blockierten sich zwei aktive Beitragende, die beide committen, gegenseitig.
    // Spaetere Beitraege landen wie bisher per coedit_add in einem Folgeplan. Die Plan-Zeile ist bis
    // COMMIT gesperrt: ein gleichzeitiges coedit_add wartet und sieht danach den neuen Stand.
    const commitCaller = resolveAgentId(args.agent_id);
    let eigeneFertig = false;
    for (const wait of linkedWaits.rows) {
      if (!commitCaller || waitAgentKey(wait) !== fileCallerKey(plan.project,commitCaller)) continue;
      if (wait.status === 'ready' || wait.status === 'no_changes' || wait.status === 'closed') continue;
      const status: CoeditWaitStatus = wait.contributed_files.length === 0 ? 'no_changes' : 'ready';
      await client.query(
        `UPDATE file_batch_waits SET status = $2, ready_at = NOW(), updated_at = NOW() WHERE wait_token = $1::uuid`,
        [wait.wait_token, status],
      );
      wait.status = status;
      eigeneFertig = true;
    }
    const blockers = await readyGateBlockers(client, plan, commitCaller);
    const aktivSekunden = await coeditAktivSekunden(plan.project);
    if (blockers.length > 0) {
      await client.query('COMMIT');
      if (eigeneFertig) notifyPlanChange();
      return waitingForContributorsResult(args.plan_id, blockers, aktivSekunden);
    }
    const unfinishedWaits = linkedWaits.rows.filter(
      (wait) => wait.status !== 'ready' && wait.status !== 'no_changes' && wait.status !== 'closed'
        && waitImZiel(wait, plan.expected_hashes).shared_files.length > 0
        && waitAgentKey(wait) !== ownerAgentKey(plan),
    ).length;

    const rows = planPaths.length > 0
      ? await client.query<{ file_path: string; content: string }>(
          `SELECT file_path, content
             FROM code_files
            WHERE project = $1 AND file_path = ANY($2::text[]) AND deleted_at IS NULL
            FOR UPDATE`,
          [plan.project, planPaths],
        )
      : { rows: [] as Array<{ file_path: string; content: string }> };
    const currentRows = new Map(rows.rows.map((row) => [row.file_path, row.content] as const));
    const baselines = new Map<string, string>();
    const hashConflicts: CommitConflictDetail[] = [];
    for (const [filePath, expectedHash] of Object.entries(plan.expected_hashes)) {
      const exists = currentRows.has(filePath);
      const content = currentRows.get(filePath) ?? '';
      baselines.set(filePath, content);
      const actualHash = contentHash(content);
      if (actualHash !== expectedHash) {
        hashConflicts.push({
          file_path: filePath,
          expected_hash: expectedHash,
          actual_hash: actualHash,
          reason: exists ? 'modified_outside_plan' : 'file_missing',
        });
      }
    }
    if (hashConflicts.length > 0) {
      // P22-T264 (34569 b): Web-Editor-User-Plan bleibt bei Drift offen (kein stale); commitBatch meldet den Grund an den User.
      if (await istEditorUserPlan(args.plan_id)) {
        await client.query('ROLLBACK');
        return {
          success: false, plan_id: args.plan_id, status: 'open', error: 'editor_userplan_drift', conflicts: hashConflicts,
          message: `${hashConflicts.length} Datei(en) wurden seit dem Abbild des Users geaendert. Der User-Plan bleibt offen, der Grund geht an den User (Inbox). Kein Rebase.`,
        };
      }
      await client.query(
        `UPDATE file_batch_plans SET status = 'stale' WHERE id = $1::bigint`,
        [args.plan_id],
      );
      await client.query('COMMIT'); notifyPlanChange();
      return {
        success: false, plan_id: args.plan_id, status: 'stale', error: 'stale',
        conflicts: hashConflicts,
        message: `${hashConflicts.length} Datei(en) wurden seit dem Plan extern geaendert. Plan ist stale — neu plannen.`,
      };
    }

    const regionConflicts = detectCrossAgentConflicts(plan.ops, baselines);
    if (regionConflicts.length > 0) {
      const previews = conflictPreviews(plan.ops, regionConflicts);
      await client.query(
        `UPDATE file_batch_plans SET status = 'conflict', previews = $2::jsonb WHERE id = $1::bigint`,
        [args.plan_id, JSON.stringify(previews)],
      );
      await client.query(
        `UPDATE file_batch_waits SET status = 'conflict', updated_at = NOW()
          WHERE primary_plan_id = $1::bigint`,
        [args.plan_id],
      );
      await client.query('COMMIT'); notifyPlanChange();
      return {
        success: false, plan_id: args.plan_id, status: 'conflict',
        error: 'coedit_conflict', conflicts: mitVerweis(regionConflicts, args.plan_id),
        message: `${regionConflicts.length} ueberlappende Cross-Agent-Bereiche; Plan ist terminal conflict, nichts geschrieben.`,
      };
    }

    const combined = buildCombinedCoeditPreview(plan, baselines, true);
    if (!combined.ok) {
      await client.query(
        `UPDATE file_batch_plans SET status = 'conflict', previews = $2::jsonb WHERE id = $1::bigint`,
        [args.plan_id, JSON.stringify(combined.previews)],
      );
      await client.query(
        `UPDATE file_batch_waits SET status = 'conflict', updated_at = NOW()
          WHERE primary_plan_id = $1::bigint`,
        [args.plan_id],
      );
      await client.query('COMMIT'); notifyPlanChange();
      return {
        success: false, plan_id: args.plan_id, status: 'conflict',
        error: 'coedit_conflict', conflicts: mitVerweis([combined.conflict], args.plan_id),
        message: 'Gemeinsame Vorschau fehlgeschlagen; Plan ist terminal conflict, nichts geschrieben.',
      };
    }

    // Ein Vorher-Snapshot je (Datei, Agent) statt je Op: der alte Weg schrieb den
    // kompletten Dateiinhalt pro Op (500 Ops x 2 MB = 1 GB je commit). Attribution
    // bleibt erhalten — jeder beteiligte Agent hat seinen Eintrag, mit Op-Zahl.
    const snapshots = new Map<string, {
      filePath: string; agentId: string | null; identityId: string | null; taskId: string | null; count: number; actions: Set<string>; reasons: Set<string>;
    }>();
    for (const op of plan.ops) {
      const agentId = op.agent_id ?? plan.owner_agent_id ?? resolveAgentId(args.agent_id) ?? null;
      const identityId = op.agent_id ? op.author_identity_id ?? null : plan.owner_identity_id ?? aktuelleAgentIdentityId(plan.project,args.agent_id);
      for (const filePath of touchedPaths(op)) {
        const taskId = op.task_id ?? args.task_id ?? null;
        const key = `${filePath}\u0000${fileAgentKey({agent_id:agentId,identity_id:identityId})}\u0000${taskId ?? ''}`;
        const entry = snapshots.get(key)
          ?? { filePath, agentId, identityId, taskId, count: 0, actions: new Set<string>(), reasons: new Set<string>() };
        entry.count++;
        entry.actions.add(op.action);
        // Begruendung je Autor: alle eigenen Op-reasons dieses Agenten auf dieser Datei.
        if (op.reason) entry.reasons.add(op.reason);
        snapshots.set(key, entry);
      }
    }
    const beforeHashes = new Map<string, string>();
    for (const entry of snapshots.values()) {
      const before = baselines.get(entry.filePath) ?? '';
      const beforeHash = beforeHashes.get(entry.filePath) ?? contentHash(before);
      beforeHashes.set(entry.filePath, beforeHash);
      const actions = [...entry.actions].join(',');
      const marker = await client.query<{ id: string }>(
        `INSERT INTO file_versions
           (project, file_path, content, content_hash, edit_action, agent_id, batch_id,
            size_bytes, reason, agent_note, task_id, author_identity_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7::bigint, $8, $9, $10, $11, $12) RETURNING id::text AS id`,
        [
          plan.project,
          entry.filePath,
          before,
          beforeHash,
          entry.count === 1 ? `batch:${args.plan_id}:${actions}` : `batch:${args.plan_id}:coedit(${entry.count}x ${actions})`,
          entry.agentId,
          args.plan_id,
          Buffer.byteLength(before, 'utf8'),
          entry.reasons.size > 0 ? [...entry.reasons].join(' | ') : plan.reason,
          args.agent_note ?? null,
          entry.taskId, entry.identityId,
        ],
      );
      for (const row of marker.rows) merkeFileTaskVersion({ id: row.id, file_path: entry.filePath, task_id: entry.taskId });
    }

    const writtenFiles: Array<{
      file_path: string;
      size: number;
      hash: string;
      created: boolean;
      deleted?: boolean;
    }> = [];
    for (const [filePath, buffer] of combined.buffers) {
      const expectedHash = plan.expected_hashes[filePath];
      const existedBefore = expectedHash !== EMPTY_CONTENT_HASH;
      if (buffer.deleted) {
        if (!existedBefore) continue;
        await client.query(
          `UPDATE code_files SET deleted_at = NOW(), updated_at = NOW()
            WHERE project = $1 AND file_path = $2`,
          [plan.project, filePath],
        );
        writtenFiles.push({
          file_path: filePath, size: 0, hash: EMPTY_CONTENT_HASH,
          created: false, deleted: true,
        });
      } else if (!existedBefore) {
        const fileName = filePath.split('/').pop() ?? filePath;
        const fileType = fileName.includes('.') ? fileName.split('.').pop() ?? '' : '';
        await client.query(
          `INSERT INTO code_files
             (id, project, file_path, file_name, file_type, content, content_hash,
              file_size, chunk_count, deleted_at, updated_at)
           VALUES (gen_random_uuid()::text, $1, $2, $3, $4, $5, $6, $7, 0, NULL, NOW())
           ON CONFLICT (project, file_path) DO UPDATE
             SET content = EXCLUDED.content, content_hash = EXCLUDED.content_hash,
                 file_size = EXCLUDED.file_size, deleted_at = NULL, updated_at = NOW()`,
          [
            plan.project, filePath, fileName, fileType, buffer.finalContent,
            buffer.finalHash, Buffer.byteLength(buffer.finalContent, 'utf8'),
          ],
        );
        writtenFiles.push({
          file_path: filePath,
          size: Buffer.byteLength(buffer.finalContent, 'utf8'),
          hash: buffer.finalHash,
          created: true,
        });
      } else if (buffer.finalHash !== expectedHash) {
        await client.query(
          `UPDATE code_files
              SET content = $3, content_hash = $4, file_size = $5,
                  deleted_at = NULL, updated_at = NOW()
            WHERE project = $1 AND file_path = $2`,
          [
            plan.project, filePath, buffer.finalContent, buffer.finalHash,
            Buffer.byteLength(buffer.finalContent, 'utf8'),
          ],
        );
        writtenFiles.push({
          file_path: filePath,
          size: Buffer.byteLength(buffer.finalContent, 'utf8'),
          hash: buffer.finalHash,
          created: false,
        });
      }
    }

    await client.query(
      `UPDATE file_batch_plans
          SET status = 'committed', ${args.auto_commit === true ? 'auto_commit = true, ' : ''}committed_at = clock_timestamp(), committed_by_identity_id=${fileIdentitySql(aktuelleAgentIdentityId(plan.project,args.agent_id))}, previews = $2::jsonb,
              reason = CONCAT_WS(' ', reason, $3::text)
        WHERE id = $1::bigint`,
      [args.plan_id, JSON.stringify(combined.previews), `[committed von ${resolveAgentId(args.agent_id) ?? 'unbekannt'}]`],
    );
    const involvedAgents = [...new Set([
      plan.owner_identity_id ? null : plan.owner_agent_id,
      ...plan.ops.filter(op=>!op.author_identity_id).map((op) => op.agent_id),
      ...linkedWaits.rows.flatMap((wait) => [wait.primary_identity_id ? null : wait.primary_agent, wait.waiting_identity_id ? null : wait.waiting_agent]),
    ].filter((agentId): agentId is string => Boolean(agentId)))];
    const reservationTransfers = await rebaseCommitAuthorReservations(client, plan, commitCaller);
    const retainedAuthors = [...reservationTransfers.keys()];
    let releasedReservations: Array<{ agent_id: string; file_path: string }> = [];
    if (planPaths.length > 0 && involvedAgents.length > 0) {
      releasedReservations = (await client.query<{ agent_id: string; file_path: string }>(
        `UPDATE file_reservations SET released_at = NOW(), plan_id = COALESCE(plan_id, $4::bigint)
          WHERE project = $1 AND file_path = ANY($2::text[])
            AND agent_id = ANY($3::text[]) AND NOT (agent_id = ANY($5::text[]))
            AND released_at IS NULL
          RETURNING agent_id, file_path`,
        [plan.project, planPaths, involvedAgents, args.plan_id, retainedAuthors.filter(x=>!x.startsWith('identity:')).map(eventName)],
      )).rows;
    }
    const planlessReleased = (await client.query<{ agent_id: string; file_path: string }>(
      `UPDATE file_reservations SET released_at = NOW()
        WHERE project = $1 AND ${fileCallerSql('agent_id','NULL::text','$2')} AND plan_id IS NULL AND released_at IS NULL
        RETURNING agent_id, file_path`,
      [plan.project, commitCaller],
    )).rows.map((reservation) => ({ ...reservation, reason: 'freigegeben nach eigenem Commit' }));
    releasedReservations.push(...planlessReleased);
    releasedReservations.push(...await releaseIdentityCommitReservations(client,plan.project,args.plan_id,planPaths,planIdentityIds(plan,linkedWaits.rows),retainedAuthors,aktuelleAgentIdentityId(plan.project,commitCaller)));
    // Leere Traegerplaene schliessen, deren Waits jetzt keinen offenen Zweck mehr haben —
    // aber NICHT den Traeger eines Agenten, der noch in einem anderen offenen Plan wartet
    // (Befund 875d6a8c: ein Traeger kann Waits auf mehrere Plaene haben).
    await closeOrphanCarriers(client, plan.project, `commit von Plan ${args.plan_id}`);
    await notifyPlanCommitted(client, plan, commitCaller, reservationTransfers);
    await client.query('COMMIT'); notifyPlanChange();
    if (releasedReservations.length > 0) await replanUnblockedReservationWaits(plan.project, releasedReservations.map((r) => r.file_path));

    for (const file of writtenFiles) {
      if (!file.deleted) enqueueParseAndEmbed(plan.project, file.file_path);
    }
    return {
      success: true,
      plan_id: args.plan_id,
      batch_id: args.plan_id,
      committed: writtenFiles.length,
      files: writtenFiles,
      committed_ops: plan.ops.length,
      ...(releasedReservations.length > 0 ? { released_reservations: releasedReservations } : {}),
      ...(unfinishedWaits > 0
        ? {
            coedit_note: `${unfinishedWaits} Wait(s) waren noch nicht ready, aber seit ueber ${aktivSekunden} s ohne Tool-Aktivitaet — kein Blocker: ihre schon beigetragenen Ops sind mitgeschrieben, sie sind per PLAN_COMMITTED informiert. ` +
              'Spaetere Beitraege landen per coedit_add automatisch in einem Folgeplan.',
          }
        : {}),
      ...(writtenFiles.some((file) => !file.deleted)
        ? {
            embeddings_pending: true,
            embeddings_hint:
              'Struktur/Symbole (code_intel) sind sofort nutzbar. Die semantische Suche (Embeddings) ' +
              'spiegelt diese Aenderung noch nicht — laeuft im Hintergrund nach.',
          }
        : {}),
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}


// ─── P22-T199: Co-Edit ohne Gate (Produkt-Schalter coedit_ohne_gate EIN, coedit-methode.ts) ──────────────────────────

const ZEILEN_OPS_OHNE_GATE = new Set<FileBatchOpAction>(['replace_lines', 'insert_after', 'delete_lines']);

/** Puffer fuer genau die Pfade der Ops aus den Basen (fehlende Datei = ''). */
function basenPuffer(ops: FileBatchOp[], basen: Map<string, string>): Map<string, PreparedFile> {
  return new Map(uniqueStrings(ops.flatMap(touchedPaths)).map((filePath) => [filePath, new PreparedFile(basen.get(filePath) ?? '')] as const));
}

/**
 * P22-T199: Werkzeuge fuer file-coedit-zustand.ts aus DERSELBEN Logik wie Trockenlauf und commit (prepareOpsForApply,
 * wendeOpsAn, detectCrossAgentConflicts) und der kleinen Pruefung - nur Syntax und Fehlermuster, ohne Typen/Build
 * (Freigabe bf31526a E3; Einstellung plan_pruefung aktiv gilt). Wirft nie: ein Fehler der Anwende-Reihenfolge gilt fuer
 * alle Ops der Teilmenge als nicht anwendbar, ein Pruefungsfehler sperrt nichts (Log).
 */
/** P22-T199: Schluessel einer Befund-Quittierung unabhaengig von Teilmengen-Index und Zeilen (Pruefer, Datei, Muster/Code, Autor). */
function quittierSchluessel(b: Pick<PlanBefund, 'pruefer' | 'datei' | 'code' | 'pattern_id' | 'agent_id'>): string {
  return [b.pruefer, b.datei, b.code ?? b.pattern_id ?? '', b.agent_id ?? ''].join('|');
}

/** P22-T199: quittierte Befunde eines Plans (am Plan gespeichert) als Schluesselmenge fuer das Op-Gate. Wirft nie. */
async function quittierteSchluessel(planId: string): Promise<Set<string>> {
  const gespeichert = await ladePlanBefunde(planId);
  return new Set((gespeichert?.befunde ?? []).filter((b) => b.status === 'quittiert').map(quittierSchluessel));
}

// ─── P22-T201: Schattenstand-Puffer (Entwurf 07f41a1e A, Freigabe T1-T3) ───────────────────────────────────────────────

/** P22-T201: nur diese Ops wirken je Datei streng nacheinander (keine Umordnung, keine Zeilen-Umrechnung, kein create/delete/move). */
const PUFFER_OPS = new Set<FileBatchOpAction>(['search_replace', 'search_replace_batch']);

/** P22-T201: Stand EINER Datei nach einer Kette (Indizes = Position in der Kette). Gehoert dem Puffer, wird nie veraendert. */
interface PufferStand {
  inhalt: string;
  bereiche: Array<Bereich[] | undefined>;
  fehler: Array<string | undefined>;
}

const opSchluesselCache = new WeakMap<FileBatchOp, string>();

/** P22-T201: Schluessel einer Op in der Kette (ganzer Op-Inhalt; plan_update an derselben Stelle ergibt einen anderen). */
function opSchluessel(op: FileBatchOp): string {
  let s = opSchluesselCache.get(op);
  if (s === undefined) { s = JSON.stringify(op); opSchluesselCache.set(op, s); }
  return s;
}

/** Zeilenzahl von text, hoechstens bis (bricht frueh ab). */
function zeilenBis(text: string, bis: number): number {
  let n = 1;
  for (let i = text.indexOf('\n'); i !== -1 && n < bis; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

/**
 * P22-T201: Schatten der ops ueber den Puffer je Datei - DIESELBE Anwende-Schleife (wendeOpsAn) mit denselben Optionen wie die
 * kleine Pruefung (Zeilen bis diffMaxZeichen, fein), nur ohne die schon gepufferten Ops erneut anzuwenden. Nur wenn jede Op eine
 * Text-Op auf genau einer Datei ist (search_replace/_batch): dann wirken die Ops je Datei streng nacheinander
 * (prepareOpsForApply ordnet nichts um, keine Zeilen-Umrechnung), und Fehler, Endstand und Bereiche je Op sind identisch zum
 * Neuaufbau aus der Basis. Sonst, bei Puffer aus oder kleiner Datei: aus (der Aufrufer baut wie vorher neu auf).
 */
function schattenUeberPuffer(planId: string, ops: FileBatchOp[], basen: Map<string, string>, grenze: { bytes: number; minZeilen: number }):
  { stand: SchattenStand; art: SchattenPufferArt; angewendet: number } | { aus: string } {
  if (!(grenze.bytes > 0)) return { aus: 'schatten_puffer_mb = 0' };
  const jeDatei = new Map<string, number[]>();
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (!PUFFER_OPS.has(op.action) || touchedPaths(op).length !== 1) return { aus: `Op ${op.action} (Puffer nur fuer search_replace/_batch)` };
    jeDatei.set(op.file_path, [...(jeDatei.get(op.file_path) ?? []), i]);
  }
  const zeilenAn = (filePath: string) => (basen.get(filePath)?.length ?? 0) <= diffMaxZeichen();
  const buffers = new Map<string, PreparedFile>();
  const bereiche = new Map<number, Bereich[]>();
  const folge: number[] = [];
  const fehler: Array<{ index: number; message: string }> = [];
  let angewendet = 0;
  let neuaufbau = false;
  let verlaengert = false;
  for (const [datei, idx] of jeDatei) {
    const basis = basen.get(datei) ?? '';
    const kette = idx.map((i) => opSchluessel(ops[i]));
    const gefunden = holePuffer<PufferStand>(planId, datei, basis, kette);
    if (!gefunden && zeilenBis(basis, grenze.minZeilen) < grenze.minZeilen) return { aus: `${datei}: unter ${grenze.minZeilen} Zeilen` };
    let stand: PufferStand = gefunden?.stand ?? { inhalt: basis, bereiche: [], fehler: [] };
    const fehlend = idx.slice(gefunden?.laenge ?? 0);
    if (fehlend.length > 0) {
      const buf = new PreparedFile(stand.inhalt);
      const a = wendeOpsAn(new Map([[datei, buf]]), fehlend.map((i) => ops[i]), { zeilen: zeilenAn, fein: true, weiterBeiFehler: true });
      stand = {
        inhalt: buf.finalContent,
        bereiche: [...stand.bereiche, ...fehlend.map((_, k) => a.bereiche.get(k))],
        fehler: [...stand.fehler, ...fehlend.map((_, k) => a.fehler.find((f) => f.index === k)?.message)],
      };
      angewendet += fehlend.length;
      if (gefunden) verlaengert = true; else neuaufbau = true;
      legePufferAb(planId, datei, basis, kette, stand, stand.inhalt.length + basis.length + 64 * kette.length, grenze.bytes);
    }
    idx.forEach((i, k) => {
      const meldung = stand.fehler[k];
      if (meldung !== undefined) { fehler.push({ index: i, message: meldung }); return; }
      folge.push(i);
      const b = stand.bereiche[k];
      if (b) bereiche.set(i, b);
    });
    buffers.set(datei, new PreparedFile(stand.inhalt));
  }
  folge.sort((a, b) => a - b);
  fehler.sort((a, b) => a.index - b.index);
  return {
    stand: {
      basen: new Map([...jeDatei.keys()].map((filePath) => [filePath, basen.get(filePath) ?? ''] as const)), buffers,
      angewendet: { previews: [], zeilen: new Map(), bereiche, folge, fehler }, drift: new Map(),
    },
    art: neuaufbau ? 'neuaufbau' : verlaengert ? 'verlaengert' : 'treffer',
    angewendet,
  };
}

function coeditWerkzeuge(plan: { id?: string; project: string; owner_agent_id: string | null; owner_identity_id?: string | null }, quittiert: Set<string> = new Set()): CoeditZustandWerkzeuge<FileBatchOp> {
  const alleNicht = (ops: FileBatchOp[], error: unknown) => ops.map((_, index) => ({ index, message: (error as Error).message }));
  // P22-T201: Schatten ueber den Puffer je Plan und Datei; Grenze einmal je Werkzeug gelesen. null = wie vorher neu aufbauen.
  let grenze: Promise<{ bytes: number; minZeilen: number }> | null = null;
  const pufferSchatten = async (ops: FileBatchOp[], basen: Map<string, string>): Promise<SchattenStand | null> => {
    const planId = plan.id;
    if (!planId) return null;
    try {
      grenze ??= schattenPufferGrenze(plan.project);
      const g = await grenze;
      const t0 = performance.now();
      const r = schattenUeberPuffer(planId, ops, basen, g);
      const ms = performance.now() - t0;
      if ('aus' in r) { zaehleSchattenPuffer(planId, 'aus', { ops: ops.length, angewendet: 0, ms, grund: r.aus }); return null; }
      zaehleSchattenPuffer(planId, r.art, { ops: ops.length, angewendet: r.angewendet, ms });
      return r.stand;
    } catch (error) {
      console.error('[file-batch] P22-T201: Schattenstand-Puffer fehlgeschlagen, Neuaufbau (non-blocking):', (error as Error).message);
      return null;
    }
  };
  return {
    pfade: touchedPaths,
    autor: (op) => opAgentKey(op, plan),
    wendeAn: async (ops, basen) => {
      const gepuffert = await pufferSchatten(ops, basen);
      if (gepuffert) return gepuffert.angewendet.fehler;
      let applyPlan: Array<{ op: FileBatchOp; originalIndex: number }>;
      try { applyPlan = prepareOpsForApply(ops); } catch (error) { return alleNicht(ops, error); }
      try { return wendeOpsAn(basenPuffer(ops, basen), ops, { zeilen: false, weiterBeiFehler: true }, applyPlan).fehler; } catch (error) { return alleNicht(ops, error); }
    },
    konflikte: (ops, basen) => {
      try {
        return detectCrossAgentConflicts(ops, basen).map((k) => ({ left_op_index: k.left_op_index, right_op_index: k.right_op_index, reason: k.reason, message: k.message }));
      } catch { return []; }
    },
    pruefe: async (ops, basen) => {
      const ergebnis = new Map<number, string[]>();
      if (!(await planPruefungAn(plan.project))) return ergebnis;
      try {
        // P22-T201: derselbe Schatten aus dem Puffer (identisch zum Neuaufbau, siehe schattenUeberPuffer), sonst wie vorher.
        let stand = await pufferSchatten(ops, basen);
        if (!stand) {
          const buffers = basenPuffer(ops, basen);
          const angewendet = wendeOpsAn(buffers, ops, { zeilen: (filePath) => (basen.get(filePath)?.length ?? 0) <= diffMaxZeichen(), fein: true, weiterBeiFehler: true });
          stand = { basen: new Map([...buffers.keys()].map((filePath) => [filePath, basen.get(filePath) ?? ''] as const)), buffers, angewendet, drift: new Map() };
        }
        const pruefung = await pruefePlanDateien(plan.project, pruefDateienAus(stand, ops, plan.owner_agent_id, plan.owner_identity_id ?? null), [], { ohneTypen: true });
        // Quittierte Befunde (absichtlich fehlerhafter Inhalt) sperren auch im Op-Gate nicht (Luecke 1).
        for (const [index, befunde] of opGateBefunde(pruefung.befunde)) {
          const offen = befunde.filter((befund) => !quittiert.has(quittierSchluessel(befund)));
          for (const befund of offen) merkeOpGateBefund(befund);
          if (offen.length > 0) ergebnis.set(index, offen.map((befund) => befund.id));
        }
      } catch (error) {
        console.error('[file-batch] P22-T199: kleine Pruefung je Op fehlgeschlagen (non-blocking):', (error as Error).message);
      }
      return ergebnis;
    },
  };
}

/** P22-T199: Zeilen-Op ueber die exakten Spleisse eines Teilcommits umrechnen (gleiche Regel wie spaeteZeilenOpsUmrechnen). */
function zeilenOpUeberZuordnung(op: FileBatchOp, map: Zuordnung): { op: FileBatchOp } | { grund: string } {
  if (op.action === 'insert_after') {
    const nach = op.after_line ?? 0;
    if (nach <= 0 || nach > map.basisZeilen) return { op };
    const ziel = map.zeile(nach);
    return ziel ? { op: { ...op, after_line: ziel } } : { grund: `Zeile ${nach} (nach der eingefuegt werden soll) wurde vom Teilcommit geaendert oder entfernt` };
  }
  const start = op.line_start ?? 0;
  const ende = op.line_end ?? 0;
  if (start < 1 || ende < start || ende > map.basisZeilen) return { op };
  const zielStart = map.zeile(start);
  for (let i = start; i <= ende; i++) {
    const y = i === start ? zielStart : map.zeile(i);
    if (!y || y - zielStart !== i - start) return { grund: `Zeile ${i} wurde vom Teilcommit geaendert oder entfernt` };
  }
  return { op: { ...op, line_start: zielStart, line_end: zielStart + (ende - start) } };
}

/** P22-T199: offene Ops eines Plans mit Zustand (Antwortfeld offen). */
function offeneOpsAus(plan: { owner_agent_id: string | null; ops: FileBatchOp[]; op_zustaende?: unknown }, alt?: number[]): OffeneOp[] {
  const ops = Array.isArray(plan.ops) ? plan.ops : [];
  const zustaende = leseOpZustaende(plan.op_zustaende, ops.length);
  return ops.map((op, i) => {
    const z = zustaende[i];
    return {
      op_index: i, ...(alt ? { alter_op_index: alt[i] } : {}), agent_id: op.agent_id ?? plan.owner_agent_id, file_path: op.file_path, action: op.action,
      zustand: z?.zustand ?? 'unbewertet', ...(z?.grund ? { grund: z.grund } : {}), ...(z?.befund_ids ? { befund_ids: z.befund_ids } : {}),
      ...(z?.mit ? { mit: z.mit } : {}), ...(op.gruppe ? { gruppe: op.gruppe } : {}),
    };
  });
}

/** P22-T199: Vorschau-Eintraege der verbliebenen Ops (fehlerhaft/drift -> ok:false wie ein gescheiterter Trockenlauf). */
function restVorschau(ops: FileBatchOp[], zustaende: Array<OpZustand | null>, anlass: string): OpPreview[] {
  return ops.map((op, index) => {
    const z = zustaende[index];
    // t215: ein fester Konflikt (mit einer schon geschriebenen Op) ist wie fehlerhaft nicht anwendbar - sonst schriebe ihn ein
    // Altweg (Schalter wieder AUS) still ueber die fremde Aenderung.
    const kaputt = z?.zustand === 'fehlerhaft' || z?.zustand === 'drift' || (z?.zustand === 'konflikt' && z.fest === true);
    return { index, file_path: op.file_path, action: op.action, ok: !kaputt,
      ...(kaputt ? { error: z?.grund ?? z?.zustand } : { context: `P22-T199: ${anlass} (${z?.zustand ?? 'unbewertet'})` }) };
  });
}

/** P22-T201: Grenze des Schattenstand-Puffers (Einstellung plan_pruefung schatten_puffer_mb/_min_zeilen; 0 MB = aus). Wirft nie. */
async function schattenPufferGrenze(project: string): Promise<{ bytes: number; minZeilen: number }> {
  const e = await lesePlanPruefEinstellungen(project);
  return { bytes: e.schatten_puffer_mb.wert * 1024 * 1024, minZeilen: e.schatten_puffer_min_zeilen.wert };
}

/** P22-T201 (Freigabe T1): Details der Op-Gate-Befunde je Befund-ID fuer die coedit_add-Antwort (prozesslokal, begrenzt). */
const opGateBefundDetails = new Map<string, PlanBefund>();
function merkeOpGateBefund(befund: PlanBefund): void {
  opGateBefundDetails.delete(befund.id);
  opGateBefundDetails.set(befund.id, befund);
  if (opGateBefundDetails.size > 2000) opGateBefundDetails.delete(opGateBefundDetails.keys().next().value as string);
}

/**
 * P22-T201 (Freigabe T1): Antwortfelder pruefung/eigene_befunde einer coedit_add-Antwort bei EIN aus den Op-Zustaenden
 * (befund_ids) statt aus einer Gesamtplan-Pruefung. sperre ist bei EIN immer false: eine fehlerhafte Op blockiert niemanden.
 */
function opGatePruefungAntwort(alle: OffeneOp[], eigene: OffeneOp[]): Record<string, unknown> {
  const details = (op: OffeneOp) => (op.befund_ids ?? []).map((id) => {
    const b = opGateBefundDetails.get(id);
    return { id, op_index: op.op_index, severity: b?.severity ?? 'error', datei: b?.datei ?? op.file_path, zeilen: b?.zeilen ?? null, was: b?.was ?? op.grund ?? null };
  });
  const befunde = alle.flatMap(details);
  const eigeneBefunde = eigene.flatMap(details);
  return {
    pruefung: {
      status: 'fertig', quelle: 'op_gate', sperre: false, anzahl: befunde.length,
      op_indices_mit_befund: alle.filter((op) => (op.befund_ids ?? []).length > 0).map((op) => op.op_index),
      befunde: befunde.slice(0, 10), ...(befunde.length > 10 ? { weitere: befunde.length - 10 } : {}),
      hinweis: 'Schalter coedit_ohne_gate EIN: jede Op wird beim Bewerten auf dem Stand ihrer Datei geprueft (Syntax/Fehlermuster); '
        + 'eine fehlerhafte Op bleibt beim Autor und blockiert niemanden. Zustand je Op: eigene_op_zustaende bzw. plan_status offen[].',
    },
    ...(eigeneBefunde.length > 0 ? { eigene_befunde: eigeneBefunde } : {}),
  };
}

/**
 * P22-T201 (Entwurf C/V3): Bewertungsergebnis je Index speichern statt CAS ueber die ganze Op-Liste. Bedingung: die bewerteten
 * Ops (Praefix in der gelesenen Laenge) sind unveraendert. Inzwischen angehaengte Ops behalten ihren Zustand - eine angehaengte
 * Op aendert keinen frueheren Zustand (bewerteOps schaut nur auf fruehere Ops). false = Praefix geaendert (plan_update,
 * Teilcommit, Rueckzug) oder Plan nicht mehr offen; dann liest der Aufrufer neu.
 */
async function speichereBewertungJeIndex(planId: string, ops: FileBatchOp[], zustaende: OpZustand[]): Promise<boolean> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const jetzt = (await client.query<{ status: string; ops: FileBatchOp[]; op_zustaende: unknown; previews: OpPreview[] | null }>(
      `SELECT status::text AS status, ops, op_zustaende, previews FROM file_batch_plans WHERE id = $1::bigint FOR UPDATE`, [planId])).rows[0];
    const alleOps = jetzt && Array.isArray(jetzt.ops) ? jetzt.ops : [];
    if (!jetzt || jetzt.status !== 'open' || alleOps.length < ops.length || JSON.stringify(alleOps.slice(0, ops.length)) !== JSON.stringify(ops)) {
      await client.query('ROLLBACK');
      return false;
    }
    const gemischt = [...zustaende, ...leseOpZustaende(jetzt.op_zustaende, alleOps.length).slice(ops.length)];
    const previews = [...restVorschau(ops, zustaende, 'bewertet'), ...(Array.isArray(jetzt.previews) ? jetzt.previews.slice(ops.length) : [])];
    await client.query('UPDATE file_batch_plans SET op_zustaende = $2::jsonb, previews = $3::jsonb WHERE id = $1::bigint',
      [planId, JSON.stringify(gemischt), JSON.stringify(previews)]);
    await client.query('COMMIT');
    return true;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * P22-T199: noch unbewertete Ops eines offenen Plans bewerten und speichern (best effort, ausserhalb jeder Sperre;
 * CAS ueber die Op-Liste - hat sich der Plan inzwischen geaendert, bleibt es beim naechsten Anlass). Wirft nie.
 */
export async function bewerteOffenePlanOps(planId: string, neuIdx: number[] = [], opt: { nurUnbewertet?: boolean } = {}): Promise<void> {
  // P22-T201 (Entwurf C): je Plan in diesem Prozess nacheinander bewerten; parallele Beitraege haengen weiter sofort an.
  const lauf = (bewertungsSchlange.get(planId) ?? Promise.resolve()).then(() => bewerteOffenePlanOpsKern(planId, neuIdx, opt));
  bewertungsSchlange.set(planId, lauf);
  try { await lauf; } finally { if (bewertungsSchlange.get(planId) === lauf) bewertungsSchlange.delete(planId); }
}

const bewertungsSchlange = new Map<string, Promise<void>>();

async function bewerteOffenePlanOpsKern(planId: string, neuIdx: number[], opt: { nurUnbewertet?: boolean }): Promise<void> {
  try {
    const pool = getPool();
    // t215: CAS-Fehlschlag (paralleler Beitrag hat Ops angehaengt) -> neu lesen und erneut bewerten, hoechstens 5 Versuche;
    // vorher blieb der eigene Beitrag in der coedit_add-Antwort 'unbewertet' (T198-Last mit EIN).
    for (let versuch = 0; versuch < 5; versuch++) {
      const plan = (await pool.query<FileBatchPlanRow>(
        `SELECT id::text AS id, project, owner_agent_id, owner_identity_id, ops, expected_hashes, status::text AS status, op_zustaende
           FROM file_batch_plans WHERE id = $1::bigint`, [planId])).rows[0];
      if (!plan || plan.status !== 'open' || !Array.isArray(plan.ops) || plan.ops.length === 0) return;
      const zustaende = leseOpZustaende(plan.op_zustaende, plan.ops.length);
      // P22-T201 (Entwurf C/V2, nur mit Puffer): Anlass coedit_add bewertet nur noch unbewertete neue Ops samt Kaskade - eine von
      // einer parallelen Bewertung schon bewertete angehaengte Op haette dieselben Eingaben und dasselbe Ergebnis.
      const puffer = (await schattenPufferGrenze(plan.project)).bytes > 0;
      const neuJetzt = puffer && opt.nurUnbewertet ? neuIdx.filter((i) => zustaende[i] === null) : neuIdx;
      if (neuJetzt.length === 0 && !zustaende.some((z) => z === null)) return;
      const basen = new Map<string, string>();
      for (const filePath of uniqueStrings(plan.ops.flatMap(touchedPaths))) basen.set(filePath, (await getFileContentFromPg(plan.project, filePath)) ?? '');
      const neu = await bewerteOps({ ops: plan.ops, zustaende, neu: neuJetzt, basen, w: coeditWerkzeuge(plan, await quittierteSchluessel(planId)) });
      // P22-T201 (Entwurf C/V3, nur mit Puffer): je Index speichern; nur eine echte Praefix-Aenderung verlangt einen Neuversuch.
      if (puffer) {
        if (await speichereBewertungJeIndex(planId, plan.ops, neu)) { notifyPlanChange(); return; }
        neuIdx = neuIdx.filter((i) => i < plan.ops.length);
        continue;
      }
      const r = await pool.query(
        `UPDATE file_batch_plans SET op_zustaende = $3::jsonb, previews = $4::jsonb
          WHERE id = $1::bigint AND status = 'open' AND ops = $2::jsonb`,
        [planId, JSON.stringify(plan.ops), JSON.stringify(neu), JSON.stringify(restVorschau(plan.ops, neu, 'bewertet'))]);
      if ((r.rowCount ?? 0) > 0) { notifyPlanChange(); return; }
      // Nur angehaengte Ops verschieben keine Indizes; bei plan_update/Teilcommit bewertet der dortige Anlass selbst.
      neuIdx = neuIdx.filter((i) => i < plan.ops.length);
    }
  } catch (error) {
    console.error(`[file-batch] P22-T199: Bewertung offener Ops von Plan ${planId} fehlgeschlagen (best effort):`, (error as Error).message);
  }
}

/**
 * P22-T199 (t215): gilt fuer diesen offenen Plan die Methode ohne Gate? Schalter EIN und mehrere Autoren (E1) ODER schon ein
 * Teilcommit aus diesem Plan - der Rest-Plan eines Teilcommits hat oft nur noch EINEN Autor und muss trotzdem im
 * ohne-Gate-Weg bleiben (sonst schriebe der Altweg einen festen Konflikt still ueber die fremde Aenderung). Wirft nie.
 */
async function ohneGatePlan(
  plan: { id: string; project: string; owner_agent_id: string | null; owner_identity_id?: string | null; ops: FileBatchOp[] },
  transaktion?: { client: PoolClient; coeditAktiv: boolean },
): Promise<boolean> {
  if (!(transaktion?.coeditAktiv ?? await coeditOhneGate(plan.project))) return false;
  // P22-T264 (34569 b): ein Web-Editor-User-Plan laeuft nie ohne Gate - kein Umrechnen fremder Drift (kein stiller Rebase).
  const leser = transaktion?.client ?? getPool();
  if (await istEditorUserPlan(plan.id, leser)) return false;
  const ops = Array.isArray(plan.ops) ? plan.ops : [];
  if (new Set(ops.map((op) => opAgentKey(op, plan))).size > 1) return true;
  try {
    return ((await leser.query('SELECT 1 FROM file_batch_plans WHERE aus_plan_id = $1::bigint LIMIT 1', [plan.id])).rowCount ?? 0) > 0;
  } catch { return false; }
}

type CommitOhneGateArgs = { auto_commit?: boolean; plan_id: string; agent_id?: string; task_id?: string; agent_note?: string; befunde_quittieren?: Array<{ id: string; grund?: string }> };

/**
 * P22-T199 SOLL 3/4/6/7 (Schalter coedit_ohne_gate EIN, gemeinsamer Plan mit mehreren Autoren; Entwurf 7efece9b, Freigabe
 * bf31526a): schreibt ALLE in diesem Moment gueltigen Ops atomar - ohne Ready-Gate, ohne Warten, ohne Inaktivitaetsfrist.
 * Fehlerhafte, kollidierende oder gedriftete Ops werden nicht geschrieben und blockieren nichts; sie bleiben mit Zustand
 * beim Autor im Plan.
 *  - Phase 1 ohne Sperren: Plan und Dateien lesen, fremde Drift je Datei umrechnen (spaeteZeilenOpsUmrechnen, sonst drift),
 *    Zustaende bewerten, Kandidaten im Fixpunkt waehlen (kommitKandidaten, inkl. Syntax/Fehlermuster der Teilmenge).
 *  - Phase 2 unter Sperre (Plan FOR UPDATE, Dateisperren, code_files): hat seit Aufrufbeginn schon ein Teilcommit dieses
 *    Plans geschrieben, antwortet der Aufruf bereits_committet + offen (SOLL 7). Haben sich Plan oder Dateien seit Phase 1
 *    geaendert, beginnt er neu (hoechstens 3x).
 *  - Teilcommit als EIGENE committete Zeile (aus_plan_id = dieser Plan, E4): ihre id ist die batch_id - restore_batch,
 *    history, Diff-Nachlauf, Zeilenumrechnung spaeterer Beitraege und PLAN_COMMITTED (Dedupe je batch_id) arbeiten damit
 *    unveraendert. Der Plan bleibt mit derselben plan_id offen: Rest-Ops werden neu durchnummeriert, Zeilen-Ops ueber die
 *    Spleisse des Teilcommits umgerechnet (nicht abbildbar -> drift), betroffene Ops nach dem COMMIT neu bewertet
 *    (bewerteOffenePlanOps). Ohne Rest-Ops wird der Plan committed.
 *  - Reservierungen werden nur fuer Autoren ohne offene Ops im Plan freigegeben (Nachtrag 0f1ce666, angenommen).
 */
async function commitOhneGate(args: CommitOhneGateArgs, versuch = 0): Promise<CommitBatchResult> {
  const pool = getPool();
  const caller = resolveAgentId(args.agent_id);
  const beginn = (await pool.query<{ t: string }>('SELECT clock_timestamp()::text AS t')).rows[0].t;
  const plan = (await pool.query<FileBatchPlanRow>(
    `SELECT id::text AS id, project, owner_agent_id, owner_identity_id, committed_by_identity_id, cancelled_by_identity_id, ops, expected_hashes, previews,
            status, open_for_coedit, notify_channel, reason, expires_at::text AS expires_at, created_at::text AS created_at,
            committed_at::text AS committed_at, op_zustaende
       FROM file_batch_plans WHERE id = $1::bigint`, [args.plan_id])).rows[0];
  if (!plan) return { success: false, plan_id: args.plan_id, status: 'cancelled', error: 'plan_not_found', message: `Plan ${args.plan_id} nicht gefunden.` };
  pruefePlanBezug(plan);
  if (plan.status !== 'open') {
    return { success: false, plan_id: args.plan_id, status: plan.status, error: plan.status, coedit_methode: 'ohne_gate', message: `Plan ${args.plan_id} ist nicht offen (Status: ${plan.status}).` };
  }
  // Luecke 1: befunde_quittieren wie im bisherigen commit am Plan speichern (Grund Pflicht); quittierte sperren das Op-Gate nicht.
  if (Array.isArray(args.befunde_quittieren) && args.befunde_quittieren.length > 0) await pruefeGespeichertenPlanSicher(plan.id, args.befunde_quittieren);
  const snapshot = JSON.stringify([plan.ops, plan.expected_hashes]);
  const jetzt = new Date().toISOString();
  const w = coeditWerkzeuge(plan, await quittierteSchluessel(plan.id));
  const ops: FileBatchOp[] = [...plan.ops];
  const expected: Record<string, string> = { ...plan.expected_hashes };
  const planPaths = uniqueStrings([...Object.keys(expected), ...ops.flatMap(touchedPaths)]);
  const basen = new Map<string, string>();
  const gelesen = new Map<string, string>();
  for (const filePath of planPaths) {
    const inhalt = (await getFileContentFromPg(plan.project, filePath)) ?? '';
    basen.set(filePath, inhalt);
    gelesen.set(filePath, contentHash(inhalt));
  }
  let zustaende: Array<OpZustand | null> = leseOpZustaende(plan.op_zustaende, ops.length);
  const neu: number[] = [];
  // Drift je Datei (fremdes Schreiben): nur die Ops dieser Datei umrechnen bzw. neu bewerten, nie den ganzen Plan stale setzen.
  for (const filePath of Object.keys(expected)) {
    if (gelesen.get(filePath) === expected[filePath]) continue;
    for (let i = 0; i < ops.length; i++) {
      if (!touchedPaths(ops[i]).includes(filePath) || neu.includes(i)) continue;
      // t215: ein fester Konflikt (mit schon geschriebener Op) bleibt auch bei fremder Drift beim Autor - neu bewertet saehe er
      // auf dem neuen Stand gueltig aus und ueberschriebe die fremde Aenderung still.
      if (zustaende[i]?.fest) continue;
      if (ZEILEN_OPS_OHNE_GATE.has(ops[i].action)) {
        const umgerechnet = await spaeteZeilenOpsUmrechnen(plan.project, plan.id, [ops[i]]);
        if (umgerechnet.ok) { ops[i] = umgerechnet.ops[0]; zustaende[i] = null; neu.push(i); }
        else zustaende[i] = { zustand: 'drift', grund: umgerechnet.abgelehnt[0]?.grund ?? 'nach fremder Aenderung nicht umrechenbar', bewertet_am: jetzt };
      } else { zustaende[i] = null; neu.push(i); }
    }
    expected[filePath] = gelesen.get(filePath) as string;
  }
  zustaende = await bewerteOps({ ops, zustaende, neu, basen, w, jetzt });
  const auswahl = await kommitKandidaten({ ops, zustaende, basen, w });
  const kandidaten = new Set(auswahl.kandidaten);

  const client = await pool.connect();
  let nochmal = false;
  let nachCommit: (() => Promise<void>) | null = null;
  try {
    await client.query('BEGIN');
    const gesperrt = (await client.query<{ status: string; ops: FileBatchOp[]; expected_hashes: Record<string, string>; op_zustaende: unknown; owner_agent_id: string | null }>(
      `SELECT status::text AS status, ops, expected_hashes, op_zustaende, owner_agent_id FROM file_batch_plans WHERE id = $1::bigint FOR UPDATE`, [plan.id])).rows[0];
    const frueher = (await client.query<{ batch_id: string; committed_at: string; reason: string | null }>(
      `SELECT id::text AS batch_id, committed_at::text AS committed_at, reason FROM file_batch_plans
        WHERE aus_plan_id = $1::bigint AND status = 'committed' AND committed_at > $2::timestamptz
        ORDER BY committed_at DESC, id DESC LIMIT 1`, [plan.id, beginn])).rows[0];
    if (frueher) {
      await client.query('ROLLBACK');
      const offen = gesperrt && gesperrt.status === 'open' ? offeneOpsAus(gesperrt) : [];
      return {
        success: true, plan_id: plan.id, batch_id: frueher.batch_id, committed: 0, files: [], committed_ops: 0,
        coedit_methode: 'ohne_gate', plan_offen: gesperrt?.status === 'open', offen,
        bereits_committet: { batch_id: frueher.batch_id, committed_at: asIso(frueher.committed_at), grund: frueher.reason },
        message: `Bereits committet: waehrend dieses Aufrufs wurde Teilcommit ${frueher.batch_id} aus Plan ${plan.id} geschrieben (${frueher.reason ?? 'ohne Grund'}); `
          + `nichts erneut geschrieben. Offen: ${offen.length} Op(s) (offen[]). Ein neuer commit schreibt, was inzwischen gueltig ist.`,
      };
    }
    if (!gesperrt || gesperrt.status !== 'open' || JSON.stringify([gesperrt.ops, gesperrt.expected_hashes]) !== snapshot) {
      await client.query('ROLLBACK');
      if (gesperrt && gesperrt.status !== 'open') {
        return { success: false, plan_id: plan.id, status: gesperrt.status as FileBatchStatus, error: gesperrt.status, coedit_methode: 'ohne_gate', message: `Plan ${plan.id} ist nicht offen (Status: ${gesperrt.status}).` };
      }
      nochmal = true;
    } else {
      await lockFilesForPlanning(client, plan.project, planPaths);
      await client.query('LOCK TABLE code_files IN SHARE ROW EXCLUSIVE MODE');
      const jetztStand = await client.query<{ file_path: string; content: string }>(
        `SELECT file_path, content FROM code_files WHERE project = $1 AND file_path = ANY($2::text[]) AND deleted_at IS NULL FOR UPDATE`,
        [plan.project, planPaths]);
      const jetztHash = new Map(jetztStand.rows.map((row) => [row.file_path, contentHash(row.content ?? '')] as const));
      if (planPaths.some((filePath) => (jetztHash.get(filePath) ?? EMPTY_CONTENT_HASH) !== gelesen.get(filePath))) {
        await client.query('ROLLBACK');
        nochmal = true;
      } else if (kandidaten.size === 0) {
        // Nichts gueltig: Zustaende (und umgerechnete Drift-Ops) speichern, nichts schreiben, niemanden blockieren.
        await client.query(
          `UPDATE file_batch_plans SET ops = $2::jsonb, expected_hashes = $3::jsonb, op_zustaende = $4::jsonb, previews = $5::jsonb WHERE id = $1::bigint`,
          [plan.id, JSON.stringify(ops), JSON.stringify(expected), JSON.stringify(zustaende), JSON.stringify(restVorschau(ops, zustaende, 'offen'))]);
        await client.query('COMMIT'); notifyPlanChange();
        const offen = offeneOpsAus({ owner_agent_id: plan.owner_agent_id, ops, op_zustaende: zustaende });
        return {
          success: false, plan_id: plan.id, status: 'open', error: 'nichts_gueltig', committed: 0, nichts_geschrieben: true,
          coedit_methode: 'ohne_gate', offen, ...(auswahl.zurueckgehalten.length > 0 ? { zurueckgehalten: auswahl.zurueckgehalten } : {}),
          message: `Nichts geschrieben, kein Fehler fuer andere: Plan ${plan.id} hat gerade keine gueltige Op (${offen.length} offen, Zustand je Op in offen[]). `
            + 'Fehlerhafte/kollidierende/gedriftete Ops korrigiert ihr Autor (plan_update bzw. coedit_add mit op_index); danach erneut committen.',
        };
      } else {
        const kandidatenListe = [...kandidaten].sort((a, b) => a - b);
        const teilOps = kandidatenListe.map((i) => ops[i]);
        const teilPfade = uniqueStrings(teilOps.flatMap(touchedPaths));
        const teilHashes = Object.fromEntries(teilPfade.map((filePath) => [filePath, expected[filePath] ?? gelesen.get(filePath) ?? EMPTY_CONTENT_HASH] as const));
        const combined = buildCombinedCoeditPreview({ ...plan, ops: teilOps, expected_hashes: teilHashes }, basen, true);
        if (!combined.ok) {
          await client.query('ROLLBACK');
          return { success: false, plan_id: plan.id, status: 'open', error: 'teilmenge_nicht_anwendbar', coedit_methode: 'ohne_gate',
            message: `Nichts geschrieben: die gueltigen Ops von Plan ${plan.id} liessen sich zusammen nicht anwenden (${combined.conflict.message}). Erneut committen; bleibt es, Befund melden.` };
        }
        const abspaltung = await client.query<{ id: string }>(
          `INSERT INTO file_batch_plans (project, owner_agent_id, ops, expected_hashes, previews, status, open_for_coedit, reason, owner_identity_id, aus_plan_id, committed_at, committed_by_identity_id)
           VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::jsonb, 'committed', false, $6, $7, $8::bigint, clock_timestamp(), ${fileIdentitySql(aktuelleAgentIdentityId(plan.project, args.agent_id))})
           RETURNING id::text AS id`,
          [plan.project, plan.owner_agent_id, JSON.stringify(teilOps), JSON.stringify(teilHashes), JSON.stringify(combined.previews),
            `Teilcommit aus Plan ${plan.id} [committed von ${caller ?? 'unbekannt'}]`, plan.owner_identity_id ?? null, plan.id]);
        const batchId = abspaltung.rows[0].id;

        // Ein Vorher-Snapshot je (Datei, Autor, Task) wie im gemeinsamen commit, batch_id = Teilcommit.
        const snapshots = new Map<string, { filePath: string; agentId: string | null; identityId: string | null; taskId: string | null; count: number; actions: Set<string>; reasons: Set<string> }>();
        for (const op of teilOps) {
          const agentId = op.agent_id ?? plan.owner_agent_id ?? caller ?? null;
          const identityId = op.agent_id ? op.author_identity_id ?? null : plan.owner_identity_id ?? aktuelleAgentIdentityId(plan.project, args.agent_id);
          for (const filePath of touchedPaths(op)) {
            const taskId = op.task_id ?? args.task_id ?? null;
            const key = `${filePath}\u0000${fileAgentKey({ agent_id: agentId, identity_id: identityId })}\u0000${taskId ?? ''}`;
            const entry = snapshots.get(key) ?? { filePath, agentId, identityId, taskId, count: 0, actions: new Set<string>(), reasons: new Set<string>() };
            entry.count++;
            entry.actions.add(op.action);
            if (op.reason) entry.reasons.add(op.reason);
            snapshots.set(key, entry);
          }
        }
        for (const entry of snapshots.values()) {
          const before = basen.get(entry.filePath) ?? '';
          const actions = [...entry.actions].join(',');
          const marker = await client.query<{ id: string }>(
            `INSERT INTO file_versions
               (project, file_path, content, content_hash, edit_action, agent_id, batch_id,
                size_bytes, reason, agent_note, task_id, author_identity_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7::bigint, $8, $9, $10, $11, $12) RETURNING id::text AS id`,
            [plan.project, entry.filePath, before, contentHash(before),
              entry.count === 1 ? `batch:${batchId}:${actions}` : `batch:${batchId}:coedit(${entry.count}x ${actions})`,
              entry.agentId, batchId, Buffer.byteLength(before, 'utf8'),
              entry.reasons.size > 0 ? [...entry.reasons].join(' | ') : plan.reason, args.agent_note ?? null, entry.taskId, entry.identityId]);
          for (const row of marker.rows) merkeFileTaskVersion({ id: row.id, file_path: entry.filePath, task_id: entry.taskId });
        }
        const writtenFiles: Array<{ file_path: string; size: number; hash: string; created: boolean; deleted?: boolean }> = [];
        for (const [filePath, buffer] of combined.buffers) {
          const existedBefore = teilHashes[filePath] !== EMPTY_CONTENT_HASH;
          if (buffer.deleted) {
            if (!existedBefore) continue;
            await client.query(`UPDATE code_files SET deleted_at = NOW(), updated_at = NOW() WHERE project = $1 AND file_path = $2`, [plan.project, filePath]);
            writtenFiles.push({ file_path: filePath, size: 0, hash: EMPTY_CONTENT_HASH, created: false, deleted: true });
          } else if (!existedBefore) {
            const fileName = filePath.split('/').pop() ?? filePath;
            const fileType = fileName.includes('.') ? fileName.split('.').pop() ?? '' : '';
            await client.query(
              `INSERT INTO code_files
                 (id, project, file_path, file_name, file_type, content, content_hash,
                  file_size, chunk_count, deleted_at, updated_at)
               VALUES (gen_random_uuid()::text, $1, $2, $3, $4, $5, $6, $7, 0, NULL, NOW())
               ON CONFLICT (project, file_path) DO UPDATE
                 SET content = EXCLUDED.content, content_hash = EXCLUDED.content_hash,
                     file_size = EXCLUDED.file_size, deleted_at = NULL, updated_at = NOW()`,
              [plan.project, filePath, fileName, fileType, buffer.finalContent, buffer.finalHash, Buffer.byteLength(buffer.finalContent, 'utf8')]);
            writtenFiles.push({ file_path: filePath, size: Buffer.byteLength(buffer.finalContent, 'utf8'), hash: buffer.finalHash, created: true });
          } else if (buffer.finalHash !== teilHashes[filePath]) {
            await client.query(
              `UPDATE code_files SET content = $3, content_hash = $4, file_size = $5, deleted_at = NULL, updated_at = NOW()
                WHERE project = $1 AND file_path = $2`,
              [plan.project, filePath, buffer.finalContent, buffer.finalHash, Buffer.byteLength(buffer.finalContent, 'utf8')]);
            writtenFiles.push({ file_path: filePath, size: Buffer.byteLength(buffer.finalContent, 'utf8'), hash: buffer.finalHash, created: false });
          }
        }

        // SOLL 4: Rest-Ops auf den neuen Stand. Zeilen-Ops auf geschriebenen Dateien ueber die exakten Spleisse des
        // Teilcommits; Ganzdatei-Ops, move/copy-Ziele und shift_mode absolute sind nicht sicher abbildbar -> drift.
        const restIdx = ops.map((_, i) => i).filter((i) => !kandidaten.has(i));
        const zuordnung = new Map<string, Zuordnung | null>();
        for (const filePath of teilPfade) {
          const splices = combined.previews.filter((preview) => preview && preview.file_path === filePath && preview.zeilen).map((preview) => preview.zeilen as ZeilenSplice);
          const ganz = teilOps.some((op) => op.new_path === filePath || (op.file_path === filePath && ['create', 'update', 'delete', 'move'].includes(op.action)));
          zuordnung.set(filePath, splices.length > 0 && !ganz ? spliceZuordnung(splices) : null);
        }
        const restOps: FileBatchOp[] = [];
        const restZustaende: Array<OpZustand | null> = [];
        for (const i of restIdx) {
          let op = ops[i];
          let z: OpZustand | null = zustaende[i] ?? null;
          // Konflikt mit einer Op, die gerade geschrieben wurde: bleibt Konflikt beim Autor (fest), bis er die Op aendert -
          // auf dem neuen Stand saehe sie sonst gueltig aus und ueberschriebe die fremde Aenderung still.
          if (z?.zustand === 'konflikt' && z.mit && kandidaten.has(z.mit.op_index)) {
            z = { ...z, fest: true, grund: `kollidiert mit Op ${z.mit.op_index} (${z.mit.agent_id ?? '?'}), geschrieben mit Teilcommit ${batchId} - Op aendern (plan_update) oder zurueckziehen (cancel)` };
          }
          if (!z?.fest && touchedPaths(op).some((filePath) => zuordnung.has(filePath))) {
            if (ZEILEN_OPS_OHNE_GATE.has(op.action) && zuordnung.has(op.file_path)) {
              const map = zuordnung.get(op.file_path);
              const r = op.shift_mode === 'absolute' || !map
                ? { grund: 'Zeilen-Op nach Teilcommit nicht sicher umrechenbar (Ganzdatei-Op, move/copy oder shift_mode absolute) - neu planen (search_replace oder Anker)' }
                : zeilenOpUeberZuordnung(op, map);
              if ('op' in r) { op = r.op; z = null; } else z = { zustand: 'drift', grund: r.grund, bewertet_am: jetzt };
            } else z = z?.zustand === 'drift' ? z : null;
          }
          restOps.push(op);
          restZustaende.push(z);
        }
        const geschriebenStand = new Map([...combined.buffers].map(([filePath, buffer]) => [filePath, buffer.deleted ? EMPTY_CONTENT_HASH : buffer.finalHash] as const));
        const restHashes = Object.fromEntries(uniqueStrings(restOps.flatMap(touchedPaths)).map((filePath) => [
          filePath, geschriebenStand.get(filePath) ?? expected[filePath] ?? gelesen.get(filePath) ?? EMPTY_CONTENT_HASH] as const));
        if (restOps.length === 0) {
          await client.query(
            `UPDATE file_batch_plans SET status = 'committed', committed_at = clock_timestamp(),
                    committed_by_identity_id = ${fileIdentitySql(aktuelleAgentIdentityId(plan.project, args.agent_id))},
                    ops = '[]'::jsonb, expected_hashes = '{}'::jsonb, previews = '[]'::jsonb, op_zustaende = '[]'::jsonb, befunde = NULL,
                    reason = CONCAT_WS(' ', reason, $2::text)
              WHERE id = $1::bigint`,
            [plan.id, `[alle Ops in Teilcommits geschrieben, letzter Teilcommit ${batchId} von ${caller ?? 'unbekannt'}]`]);
        } else {
          await client.query(
            `UPDATE file_batch_plans SET ops = $2::jsonb, expected_hashes = $3::jsonb, previews = $4::jsonb, op_zustaende = $5::jsonb, befunde = NULL
              WHERE id = $1::bigint`,
            [plan.id, JSON.stringify(restOps), JSON.stringify(restHashes), JSON.stringify(restVorschau(restOps, restZustaende, `offen nach Teilcommit ${batchId}`)), JSON.stringify(restZustaende)]);
        }

        // Reservierungen nur fuer Autoren freigeben, die keine offene Op mehr im Plan haben.
        const offeneAutoren = new Set(restOps.map((op) => opAgentKey(op, plan)));
        const fertig = teilOps.filter((op) => !offeneAutoren.has(opAgentKey(op, plan)));
        // Luecke 5: fertige Fremdautoren behalten ihre Reservierung auf dem neuen Stand (wie im gemeinsamen commit,
        // rebaseCommitAuthorReservations; PLAN_COMMITTED nennt Versionen und Hashes). Der Aufrufer gibt seine frei, wenn er
        // keine offene Op mehr hat. Autoren mit offenen Ops behalten ihre Reservierung unveraendert.
        const fertigOps = fertig.map((op) => (op.agent_id ? op : { ...op, agent_id: plan.owner_agent_id ?? undefined, author_identity_id: plan.owner_identity_id ?? undefined }));
        const transfers = await rebaseCommitAuthorReservations(client,
          { id: plan.id, project: plan.project, owner_agent_id: null, owner_identity_id: null, ops: fertigOps, expected_hashes: teilHashes }, caller, batchId);
        const released: Array<{ agent_id: string; file_path: string }> = [];
        if (caller && !offeneAutoren.has(fileCallerKey(plan.project, caller))) {
          const callerIdentity = aktuelleAgentIdentityId(plan.project, caller);
          released.push(...(await client.query<{ agent_id: string; file_path: string }>(
            callerIdentity
              ? `UPDATE agent_identitaet_file_reservations SET released_at = NOW(), plan_id = COALESCE(plan_id, $4::bigint)
                  WHERE project = $1 AND file_path = ANY($2::text[]) AND identity_id = $3 AND released_at IS NULL RETURNING agent_id, file_path`
              : `UPDATE file_reservations SET released_at = NOW(), plan_id = COALESCE(plan_id, $4::bigint)
                  WHERE project = $1 AND file_path = ANY($2::text[]) AND agent_id = $3 AND released_at IS NULL RETURNING agent_id, file_path`,
            [plan.project, teilPfade, callerIdentity ?? caller, batchId])).rows);
        }
        await closeOrphanCarriers(client, plan.project, `Teilcommit ${batchId} von Plan ${plan.id}`);
        // PLAN_COMMITTED an die Autoren der geschriebenen Ops, dedupliziert je batch_id (nicht je plan_id).
        await notifyPlanCommitted(client, { ...plan, id: batchId, ops: teilOps, expected_hashes: teilHashes }, caller, transfers);
        await client.query('COMMIT'); notifyPlanChange();
        // P22-T201: neue Basis und neue Op-Nummern - der Schattenstand-Puffer dieses Plans gilt nicht mehr.
        verwerfeSchattenPuffer(plan.id);
        const offen = offeneOpsAus({ owner_agent_id: plan.owner_agent_id, ops: restOps, op_zustaende: restZustaende }, restIdx);
        nachCommit = async () => {
          if (released.length > 0) await replanUnblockedReservationWaits(plan.project, released.map((r) => r.file_path));
          for (const file of writtenFiles) if (!file.deleted) enqueueParseAndEmbed(plan.project, file.file_path);
          if (restOps.length > 0) void bewerteOffenePlanOps(plan.id);
        };
        const ergebnis: CommitBatchResult = {
          success: true, plan_id: plan.id, batch_id: batchId, committed: writtenFiles.length, files: writtenFiles, committed_ops: teilOps.length,
          coedit_methode: 'ohne_gate', plan_offen: restOps.length > 0, geschriebene_op_indices: kandidatenListe, offen,
          ...(auswahl.zurueckgehalten.length > 0 ? { zurueckgehalten: auswahl.zurueckgehalten } : {}),
          ...(released.length > 0 ? { released_reservations: released } : {}),
          ...(writtenFiles.some((file) => !file.deleted) ? { embeddings_pending: true, embeddings_hint: 'Struktur/Symbole (code_intel) sind sofort nutzbar. Die semantische Suche (Embeddings) spiegelt diese Aenderung noch nicht — laeuft im Hintergrund nach.' } : {}),
          message: `Teilcommit ${batchId} aus Plan ${plan.id}: ${teilOps.length} gueltige Op(s) in ${writtenFiles.length} Datei(en) geschrieben (batch_id ${batchId}; restore_batch rollt genau ihn zurueck). `
            + (restOps.length > 0
              ? `Plan ${plan.id} bleibt mit derselben plan_id offen: ${restOps.length} Op(s), neu durchnummeriert (offen[].alter_op_index). Gueltige gehen beim naechsten commit mit; `
                + 'fehlerhafte, kollidierende oder gedriftete Ops korrigiert ihr Autor per plan_update bzw. coedit_add mit op_index - sie blockieren niemanden.'
              : `Plan ${plan.id} ist damit vollstaendig geschrieben.`),
        };
        try { await nachCommit(); } catch (error) { console.error('[file-batch] P22-T199: Nacharbeit nach Teilcommit (best effort):', (error as Error).message); }
        return ergebnis;
      }
    }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  if (nochmal && versuch < 3) return commitOhneGate(args, versuch + 1);
  return { success: false, plan_id: plan.id, status: 'open', error: 'plan_geaendert', coedit_methode: 'ohne_gate',
    message: `Plan ${plan.id} oder seine Dateien aenderten sich waehrend des commits mehrfach; nichts geschrieben. Erneut committen.` };
}

/**
 * Wie lange ein in einen gemeinsamen Plan gefuehrter Wait (ohne Reservierung des
 * Owners) den commit dieses Plans als "unlinked" aufhaelt — Zeit fuer coedit_add.
 * Beitreten kann der Wartende auch danach noch (waiting/linked laufen fuer Beitraege
 * nicht ab); die Frist verhindert nur, dass ein Verschwundener den commit ewig sperrt.
 */
const SHARED_PLAN_WAIT_MINUTES = 20;

export interface SharedPlanRef {
  plan_id: string;
  owner: string;
  files: string[];
}

interface JoinableSharedPlanRow {
  file_path: string;
  plan_id: string;
  owner_agent_id: string;
  owner_identity_id?: string | null;
  created_at: Date | string;
}

/**
 * Offene, co-edit-offene Plaene ANDERER Agenten auf den Pfaden, denen man noch
 * sinnvoll beitreten kann: keine gescheiterte Op, mindestens eine Op, und ALLE
 * expected_hashes passen zum aktuellen Dateistand — ein Plan, dessen Dateien
 * inzwischen ausserhalb geaendert wurden, waere beim commit stale und risse jeden
 * Beitrag mit. Pro Pfad der aelteste Plan.
 */
async function findJoinableSharedPlans(
  queryable: { query: PoolClient['query'] },
  project: string,
  callerAgentId: string | null | undefined,
  filePaths: string[],
  /** V4: auch offene Plaene des Aufrufers selbst (dort wird angehaengt statt ein Zweitplan gebaut). */
  mitEigenen = false,
  ohneGate?: boolean,
): Promise<JoinableSharedPlanRow[]> {
  if (filePaths.length === 0) return [];
  const { rows } = await queryable.query<JoinableSharedPlanRow>(
    `SELECT DISTINCT ON (f.file_path)
            f.file_path, p.id::text AS plan_id, p.owner_agent_id, p.owner_identity_id, p.created_at
       FROM unnest($3::text[]) AS f(file_path)
       JOIN file_batch_plans p
         ON p.project = $1 AND p.status = 'open' AND p.owner_agent_id IS NOT NULL AND NOT p.editor_userplan
        AND (${aktuellerAgentAufruf()?.bezug.modus !== 'alt' && !!aktuellerAgentAufruf() ? 'true' : "p.owner_identity_id IS NULL AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p.ops) ao WHERE ao->>'author_identity_id' IS NOT NULL)"})
        AND ((p.open_for_coedit = true AND NOT (${fileCallerSql('p.owner_agent_id','p.owner_identity_id','$2')}))
          OR ($5::boolean AND ${fileCallerSql('p.owner_agent_id','p.owner_identity_id','$2')}))
        AND p.expected_hashes ? f.file_path
        AND jsonb_array_length(p.ops) > 0
        -- P22-T199: bei Schalter coedit_ohne_gate EIN sperrt eine gescheiterte Op den Beitritt nicht ($6) - nur bei fremden
        -- bzw. gemeinsamen Plaenen (mehrere Autoren). Ein eigener Ein-Autor-Plan mit gescheiterter Op bleibt wie bei AUS
        -- kein Merge-Ziel (E1: Ein-Autor-Plaene atomar; t215 Fall 1 alte plan_id nach plan_update).
        AND (NOT (p.previews @> '[{"ok": false}]'::jsonb)
          OR ($6::boolean AND (NOT (${fileCallerSql('p.owner_agent_id','p.owner_identity_id','$2')})
            OR (SELECT count(DISTINCT COALESCE(o->>'agent_id', p.owner_agent_id)) FROM jsonb_array_elements(p.ops) o) > 1)))
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_each_text(p.expected_hashes) e
           WHERE e.value IS DISTINCT FROM COALESCE((
             SELECT cf.content_hash FROM code_files cf
              WHERE cf.project = p.project AND cf.file_path = e.key AND cf.deleted_at IS NULL
              LIMIT 1
           ), $4)
        )
      ORDER BY f.file_path, p.created_at, p.id`,
    [project, callerAgentId ?? null, filePaths, EMPTY_CONTENT_HASH, mitEigenen, ohneGate ?? await coeditOhneGate(project)],
  );
  return rows;
}

/**
 * P6-T50 (P6-T48 Punkt 2, Fix acc82f49 T9/T12a): Fremdreservierungen, deren Reservierender im Projekt einen offenen,
 * co-edit-offenen Plan ohne gescheiterte Op hat (dieselbe Bedingung wie emitPlanReadyForExactlyOneExistingPlan), bleiben
 * Co-Edit: der Aufrufer bekommt einen Wait auf diesen Plan, coedit_add erweitert ihn um die reservierte Datei. Nur
 * Reservierungen OHNE offenen Plan des Reservierenden sind seit P6-T48 reine Hinweise (Planung schreibt sofort).
 * Zum Plan gehoert eine Reservierung nur, wenn sie schon bestand, als der Plan angelegt wurde ("reservieren, dann planen",
 * acc82f49 T9/T11/T12a). Eine erst NACH dem Plan angelegte planlose Reservierung ist eine neue, eigene Absicht und bleibt
 * Hinweis (P6-T48 Punkt 1, file-reservation-planless-p6-t48: Owner mit offenem Plan reserviert danach weitere Dateien).
 * Regression seit P6-T48: dort wurden ALLE Reservierungen ohne Plan auf der Datei zum Hinweis (Befund P25-T15, cf2fd83f).
 */
async function reservierungenMitOffenemPlan(
  client: PoolClient,
  project: string,
  rows: ForeignActiveReservationPrimary[],
  ohneGate: boolean,
): Promise<ForeignActiveReservationPrimary[]> {
  const ergebnis: ForeignActiveReservationPrimary[] = [];
  for (const row of rows) {
    const offen = await client.query(
      `SELECT 1 FROM file_batch_plans
        WHERE project = $1 AND ${fileAgentSql('owner_agent_id', 'owner_identity_id', '$2', row.reserved_identity_id)}
          AND status = 'open' AND open_for_coedit = true AND NOT editor_userplan AND jsonb_array_length(ops) > 0
          -- P22-T199 (Luecke 3): bei Schalter coedit_ohne_gate EIN zaehlt ein Plan mit gescheiterter Op weiter als Co-Edit-Ziel.
          AND ($4::boolean OR NOT (previews @> '[{"ok": false}]'::jsonb))
          AND created_at >= $3::timestamptz
        LIMIT 1`,
      [project, row.reserved_by, row.reserved_since, ohneGate],
    );
    if ((offen.rowCount ?? 0) > 0) ergebnis.push(row);
  }
  return ergebnis;
}

function groupSharedPlans(rows: JoinableSharedPlanRow[]): SharedPlanRef[] {
  const byPlan = new Map<string, SharedPlanRef>();
  for (const row of rows) {
    const entry = byPlan.get(row.plan_id) ?? { plan_id: row.plan_id, owner: row.owner_agent_id, files: [] };
    entry.files.push(row.file_path);
    byPlan.set(row.plan_id, entry);
  }
  return [...byPlan.values()];
}

/**
 * Serialisierung je Datei (28.09.2026, Lasttest-Befund): planBatch und commit nehmen fuer
 * jede beteiligte Datei eine transaktionale Advisory-Sperre, sortiert (keine Deadlocks
 * untereinander) und im commit VOR der Tabellensperre auf file_batch_waits. Damit
 * entscheiden gleichzeitige plan-Aufrufe NACHEINANDER, ob sie einem offenen gemeinsamen
 * Plan beitreten, und ein laufender commit ist fuer planBatch nicht mehr unsichtbar.
 * Ohne das bekamen 4 gleichzeitige Nachzuegler je einen eigenen Folgeplan; der erste
 * commit machte die anderen stale und 150 von 500 Ops gingen verloren.
 */
async function lockFilesForPlanning(
  client: PoolClient,
  project: string,
  filePaths: readonly string[],
): Promise<void> {
  for (const filePath of [...new Set(filePaths)].sort()) {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`file-plan:${project}:${filePath}`]);
  }
}

/**
 * Phase A — Plan: liest betroffene Dateien, wendet alle Ops im Speicher an,
 * erfasst expected_hashes (Stand VOR der ersten Op pro Datei) + Previews,
 * legt einen Plan-Eintrag an.
 *
 * Bei Op-Fehler im Trockenlauf (seit 28.09.2026): alle Ops laufen trotzdem durch,
 * der Batch wird als NEUER offener Plan mit eigener ID gespeichert (gescheiterte
 * Ops markiert, keine Co-Edit-Waits) und es wird PlanBatchOpsFailedError mit
 * plan_id + failed_ops geworfen. persist_failed:false (per-File-auto_commit)
 * wirft wie frueher nur die erste Fehlermeldung, ohne etwas zu speichern.
 *
 * Plaene laufen nicht ab: expires_at hat keine Bedeutung mehr. Ein Plan bleibt
 * offen, bis er committed oder per cancel verworfen wird.
 */
export async function planBatch(args: Parameters<typeof planBatchKern>[0]):Promise<PlanBatchResult> {
  // P6-T54: Regex-Op mit Glob in file_path -> konkrete Ops je Datei mit Treffer (regex-glob.ts; Obergrenze nur mit bestaetigt).
  const { expandiereMusterOps } = await import('./regex-glob.js');
  const ops=await normalisiereOps(args.project,(await expandiereMusterOps(args.project,args.ops)).map(withoutCoeditMetadata));
  const fs_pruefung=await pruefeFsDrift(args.project,ops.flatMap(touchedPaths));
  // P6-T52: Hashes je Kennung ausblenden (Schalter fs_hashes_ausblenden).
  return {...await planBatchKern({...args,ops}),fs_pruefung:await fsPruefungFuerAntwort(args.project,fs_pruefung)};
}
async function planBatchKern(args: {
  project: string;
  agent_id?: string;
  task_id?: string;
  ops: FileBatchOp[];
  open_for_coedit?: boolean;
  reason?: string;
  /** Default true. false = gescheiterten Batch NICHT als Plan speichern. */
  persist_failed?: boolean;
  /** Intern: Zaehler fuer das Neu-Planen nach Drift unter der Datei-Sperre. */
  _replan_attempt?: number;
  /** Intern (V4): Zaehler fuer das Neu-Planen, wenn der Ziel-Plan zum Anhaengen gerade gesperrt ist. */
  _merge_attempt?: number;
  /** Intern (P22-T217): schon umgerechnete Ops, bleibt beim Neu-Planen erhalten (dann passt der Anker bereits). */
  _anker_umgerechnet?: Record<number, AnkerUmrechnung>;
}): Promise<PlanBatchResult> {
  if (!args.ops || args.ops.length === 0) {
    throw new Error('ops[] darf nicht leer sein');
  }
  if (args.ops.length > MAX_OPS_JE_AUFRUF) {
    throw new Error(`ops[] maximal ${MAX_OPS_JE_AUFRUF} Eintraege (got ${args.ops.length})`);
  }

  // 0. Pre-Flight: file_path-Pflichtcheck + Overlap-Check + Auto-Shift Reorder.
  //    Single-Op-Plaene und Plaene ohne Multi-Op pro Datei kommen unveraendert
  //    durch — backwards compatible.
  // P6-T24: Task-Refs vor Planerzeugung projektweit aufloesen; unbekannt heisst kein Plan/Write.
  const opsMitTasks = await Promise.all(args.ops.map(async (op) => {
    const ref = op.task_id ?? args.task_id;
    return ref !== undefined ? { ...op, task_id: await resolveProjectTaskId(args.project, ref) } : op;
  }));
  // P15-T36: Pfade jeder Op normalisieren (projekt-pfad.ts, inkl. Pflicht "Op i: file_path fehlt") und F3:
  // Schreibziele auf gesperrten Pfaden ablehnen - BEVOR etwas geladen oder als Plan gespeichert wird.
  args = { ...args, ops: await normalisiereOps(args.project, opsMitTasks) };
  // P22-T217: replace_lines/delete_lines mit veraltetem line_start und eindeutigem Anker vor Overlap-Check und
  // Trockenlauf verschieben; gespeichert wird die verschobene Op (anker-umrechnung.ts, Schalter AUS = null).
  const anker = await ankerUmrechnungVorbereiten(args.project, args.ops);
  if (anker) args = { ...args, ops: anker.ops, _anker_umgerechnet: { ...args._anker_umgerechnet, ...anker.umgerechnet } };
  const applyPlan = prepareOpsForApply(args.ops);

  // 1. Group by file_path, lade aktuelle Dateien nur einmal.
  const fileBuffers = new Map<string, PreparedFile>();
  const expectedHashes: Record<string, string> = {};
  // previews wird in Original-Reihenfolge zurueckgeliefert (User-Sicht), nicht
  // in Apply-Reihenfolge. Pro originalIndex eine Slot-Position vorbelegen.
  const previews: OpPreview[] = new Array(args.ops.length);
  // P15-T22: erst alle Dateien laden (gleiche Reihenfolge wie vorher -> gleiche expected_hashes und
  // files_touched), die Basis fuer den Plan-Schatten festhalten (kein Extra-Lesezugriff), dann EINE
  // Anwende-Schleife wie commit (wendeOpsAn). Kein Abbruch: alle Ops laufen durch, damit der gespeicherte
  // Plan JEDE gescheiterte Op markiert; applyOpInMemory wirft vor jeder Mutation.
  for (const { op } of applyPlan) {
    await ensureBuffer(fileBuffers, expectedHashes, args.project, op.file_path);
    if ((op.action === 'move' || op.action === 'copy') && op.new_path) {
      await ensureBuffer(fileBuffers, expectedHashes, args.project, op.new_path);
    }
  }
  const schattenStart = performance.now();
  const schattenBasen = new Map([...fileBuffers].map(([filePath, buf]) => [filePath, buf.finalContent] as const));
  const trocken = wendeOpsAn(fileBuffers, args.ops, {
    zeilen: (filePath) => (schattenBasen.get(filePath)?.length ?? 0) <= diffMaxZeichen(),
    fein: true,
    weiterBeiFehler: true,
  }, applyPlan);
  trocken.previews.forEach((preview, index) => { previews[index] = preview; });
  ergaenzeAnkerVorschau(previews, args._anker_umgerechnet, anker?.fundstellen);
  const schattenStand: SchattenStand = { basen: schattenBasen, buffers: fileBuffers, angewendet: trocken, drift: new Map() };
  const planDiffFuer = (nurDateien?: Set<string>, indexMap?: Map<number, number>): PlanDiff => planDiffAus({
    ops: args.ops, owner: resolveAgentId(args.agent_id) ?? null, stand: schattenStand, start: schattenStart, previews, nurDateien, indexMap,
  });
  // P15-T17 E3: Pruefbefunde (Syntax + Signatur-Muster) auf DEMSELBEN Trockenlauf-Schatten - kein Extra-
  // Lesezugriff. Das Ergebnis wird vor der Plan-Transaktion abgewartet.
  const pruefungLauf: Promise<PlanPruefung | null> = failedOpsOf(previews).length > 0 || !(await planPruefungAn(args.project))
    ? Promise.resolve(null)
    : pruefePlanDateien(args.project, pruefDateienAus(schattenStand, args.ops, resolveAgentId(args.agent_id) ?? null, aktuelleAgentIdentityId(args.project,args.agent_id))).catch(() => null);

  // Runde 3 (Nachtrag dc2d7eac b): Pfade, die als Wait in einen offenen fremden Plan gehen, werden spaeter
  // auf den Stand DES ZIELPLANS angewendet (Platte + dessen Ops). Eine gegen die Platte gescheiterte Op
  // wird darum noch einmal gemeinsam mit den Ops des Zielplans geprueft — z. B. ein Anker, den erst eine Op
  // im Zielplan erzeugt. Passt sie dort, ist sie kein plan_failed; verbindlich prueft coedit_add.
  const zielGeprueft = new Map<number, string>();
  const vorabGescheitert = failedOpsOf(previews);
  if (vorabGescheitert.length > 0 && args.persist_failed !== false) {
    const pfade = uniqueStrings(vorabGescheitert.flatMap((failed) => touchedPaths(args.ops[failed.index])));
    // P6-T21 (11.10.2026): auch der EIGENE offene Plan ist Pruefstand (mitEigenen). Vorher nahm diese
    // Abfrage nur fremde Plaene; ein Nachtrag mit einem Anker, den erst eine Op des eigenen Entwurfs
    // erzeugt (update/create im Plan, dann search_replace), scheiterte gegen die Platte -> plan_failed
    // -> neuer Entwurf mit eigener ID, obwohl das Anhaengen weiter unten (merged_into) bereitsteht.
    const ziele = groupSharedPlans(await findJoinableSharedPlans(getPool(), args.project, resolveAgentId(args.agent_id), pfade, true));
    for (const ziel of ziele) {
      const zielOps = (await getPool().query<{ ops: FileBatchOp[] }>(
        `SELECT ops FROM file_batch_plans WHERE id = $1::bigint`, [ziel.plan_id],
      )).rows[0]?.ops ?? [];
      const zielPfade = new Set(ziel.files);
      const eigene = args.ops.map((op, index) => ({ op, index })).filter(({ op }) => touchedPaths(op).some((filePath) => zielPfade.has(filePath)));
      if (!eigene.some(({ index }) => previews[index]?.ok === false)) continue;
      const dateien = verbundeneDateien(eigene.flatMap(({ op }) => touchedPaths(op)), [...zielOps, ...eigene.map(({ op }) => op)]);
      const teil = [...zielOps.filter((op) => touchedPaths(op).some((filePath) => dateien.has(filePath))), ...eigene.map(({ op }) => op)];
      const baselines = new Map<string, string>();
      const hashes: Record<string, string> = {};
      for (const filePath of dateien) {
        const content = (await getFileContentFromPg(args.project, filePath)) ?? '';
        baselines.set(filePath, content);
        hashes[filePath] = contentHash(content);
      }
      const probe = buildCombinedCoeditPreview({ ops: teil, expected_hashes: hashes } as unknown as FileBatchPlanRow, baselines);
      if (!probe.ok) continue;
      const versatz = teil.length - eigene.length;
      eigene.forEach(({ index }, position) => {
        if (previews[index]?.ok !== false) return;
        const geprueft = probe.previews[versatz + position];
        previews[index] = {
          ...geprueft,
          index,
          context: `gegen den Stand von Plan ${ziel.plan_id} (Ziel dieser Datei) geprueft: ${geprueft?.context ?? ''}`.slice(0, 200),
        };
        zielGeprueft.set(index, ziel.plan_id);
      });
    }
  }

  const failedOps = failedOpsOf(previews);
  if (failedOps.length > 0) {
    const first = failedOps[0];
    if (args.persist_failed === false) {
      throw new Error(`Op ${first.index} (${first.action} auf "${first.file_path}") fehlgeschlagen: ${first.error}`);
    }
    const failedOwner = resolveAgentId(args.agent_id);
    // Liegt auf den Pfaden schon ein offener gemeinsamer Plan, wird er genannt. Der
    // Entwurf konkurriert nicht: Plaene mit gescheiterter Op sind weder committbar
    // noch beitretbar, und plan_update schickt die Ops durch planBatch — also in
    // diesen gemeinsamen Plan (Wait + coedit_add).
    const sharedPlansForDraft = groupSharedPlans(
      await findJoinableSharedPlans(getPool(), args.project, failedOwner, [...fileBuffers.keys()]),
    );
    // P6-T21: liegt auf den Pfaden ein EIGENER offener Plan, wurde oben schon gemeinsam mit ihm
    // geprueft — auch das passte nicht. Richtig ist dann plan_update auf DIESEN Plan; die Antwort nennt ihn.
    const eigenePlaeneForDraft = failedOwner
      ? groupSharedPlans((await findJoinableSharedPlans(getPool(), args.project, failedOwner, [...fileBuffers.keys()], true))
          .filter((row) => ownerAgentKey(row) === fileCallerKey(args.project,failedOwner)))
      : [];
    const storedFailedOps = args.ops.map((op) => ({
      ...withoutCoeditMetadata(op),
      ...(failedOwner ? { agent_id: failedOwner, ...(aktuelleAgentIdentityId(args.project,failedOwner) ? {author_identity_id:aktuelleAgentIdentityId(args.project,failedOwner)!} : {}) } : {}),
    }));
    const inserted = await getPool().query<{ id: string }>(
      `INSERT INTO file_batch_plans (project, owner_agent_id, ops, expected_hashes, previews, open_for_coedit, reason, owner_identity_id)
       VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6, $7, ${fileIdentitySql(aktuelleAgentIdentityId(args.project,failedOwner))})
       RETURNING id::text AS id`,
      [
        args.project,
        failedOwner,
        JSON.stringify(storedFailedOps),
        JSON.stringify(expectedHashes),
        JSON.stringify(previews),
        args.open_for_coedit ?? true,
        args.reason ?? null,
      ],
    );
    for (const failed of failedOps) {
      const familie = /anchor(?:_contains)? mismatch/i.test(failed.error)
        ? 'anchor_mismatch'
        : /(?:0 matches|\d+ matches|edits passen nicht|nicht gefunden)/i.test(failed.error)
          ? 'nicht_anwendbar'
          : /(?:erforderlich|fehlt|required)/i.test(failed.error)
            ? 'op_parameter'
            : null;
      if (!familie) continue;
      meldeFehlerfall({
        project: args.project,
        agent_id: failedOwner,
        familie: `fileplan:${familie}`,
        befund: {
          quelle: 'muster',
          pruefer: 'fileplan',
          severity: 'error',
          datei: failed.file_path,
          zeilen: [1, 1],
          code: familie,
          was: 'A file plan operation could not be applied safely.',
          wo: [],
        },
        basis: '',
        ergebnis: '',
        weg: 'plan',
        op_index: failed.index,
      });
    }
    throw new PlanBatchOpsFailedError({
      plan_id: inserted.rows[0].id,
      failed_ops: failedOps,
      previews,
      total_ops: args.ops.length,
      files_touched: [...fileBuffers.keys()],
      shared_plans: sharedPlansForDraft,
      eigene_plaene: eigenePlaeneForDraft,
      diff: planDiffFuer(),
    });
  }

  // 2. Reservierungen und Plan/Wait-Datensaetze werden in einer PG-TX ermittelt.
  //    Die Window-Funktion bestimmt die primaere (aelteste) aktive Reservierung
  //    pro Datei. Eine eigene primaere Reservierung erzeugt keinen Wait.
  const pool = getPool();
  // Schalter und Typprüfung können selbst DB-Verbindungen benötigen. Beide vor
  // dem Checkout abwarten, damit Lock-Warter den Pool nicht gegenseitig blockieren.
  const [ohneGate, pruefungVorTransaktion] = await Promise.all([coeditOhneGate(args.project), pruefungLauf]);
  const client = await pool.connect();
  let clientReleased = false;
  let clientDefekt = false;
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL idle_in_transaction_session_timeout = ${dbIdleTransaktionTimeoutMs()}`);
    const ownerAgentId = resolveAgentId(args.agent_id);
    const plannedPaths = [...fileBuffers.keys()];
    await lockFilesForPlanning(client, args.project, plannedPaths);
    // Hat ein paralleler commit eine Datei seit dem Trockenlauf geaendert, mit dem neuen
    // Stand neu planen, statt einen von Anfang an veralteten Plan anzulegen.
    const drift = await client.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n
         FROM unnest($2::text[], $3::text[]) AS e(file_path, expected)
        WHERE e.expected IS DISTINCT FROM COALESCE((
          SELECT cf.content_hash FROM code_files cf
           WHERE cf.project = $1 AND cf.file_path = e.file_path AND cf.deleted_at IS NULL LIMIT 1
        ), $4)`,
      [args.project, plannedPaths, plannedPaths.map((filePath) => expectedHashes[filePath]), EMPTY_CONTENT_HASH],
    );
    if ((drift.rows[0]?.n ?? 0) > 0 && (args._replan_attempt ?? 0) < 3) {
      await client.query('ROLLBACK');
      client.release();
      clientReleased = true;
      return planBatch({ ...args, _replan_attempt: (args._replan_attempt ?? 0) + 1 });
    }
    // V4 (29.09.2026): Ein offener Plan auf einer Datei ist ihr EINZIGES Ziel — auch wenn ein
    // anderer die Datei reserviert hat (ohne dort zu planen), und auch fuer den Owner selbst. Pro
    // Pfad der aelteste offene Plan (eigener oder fremder); Pfade ohne offenen Plan tragen
    // seit P6-T48 nur Reservierungshinweise. Vorher ging die fremde Reservierung vor: der
    // Wartende bekam kein Ziel, solange der Reservierende nicht plante, obwohl schon ein Plan offen war.
    // P15-T27 Ziel 2: tote Waits des Aufrufers auf diesen Dateien schliessen (kein Ziel gebunden, der
    // Primaeragent haelt keine lebende Reservierung mehr: abgelaufen, freigegeben, abgemeldet). Ein
    // dadurch leerer Traeger wird unten zum Plan, statt dass ein neuer Plan entsteht. Vorher legte
    // jeder Wiederholungsversuch einen neuen leeren Traeger an (Plaene 24809-24812).
    let toteWaits = 0;
    let toterTraeger: string | null = null;
    if (ownerAgentId) {
      const tot = await client.query<{ source_plan_id: string }>(
        `UPDATE file_batch_waits w SET status = 'closed', updated_at = NOW()
          WHERE w.project = $1 AND ${fileCallerSql('w.waiting_agent','w.waiting_identity_id','$2')} AND w.shared_files && $3::text[]
            AND ${totWaitSql('w')}
            AND EXISTS (SELECT 1 FROM file_batch_plans c WHERE c.id = w.source_plan_id AND c.status = 'open')
          RETURNING w.source_plan_id::text AS source_plan_id`,
        [args.project, ownerAgentId, plannedPaths],
      );
      toteWaits = tot.rowCount ?? 0;
      const quellen = uniqueStrings(tot.rows.map((row) => row.source_plan_id));
      if (quellen.length > 0) {
        const leer = await client.query<{ id: string }>(
          `SELECT c.id::text AS id FROM file_batch_plans c
            WHERE c.id = ANY($1::bigint[]) AND c.status = 'open' AND jsonb_array_length(c.ops) = 0
              AND NOT EXISTS (SELECT 1 FROM file_batch_waits w WHERE w.source_plan_id = c.id AND w.status <> 'closed')
            ORDER BY c.created_at, c.id LIMIT 1`,
          [quellen],
        );
        toterTraeger = leer.rows[0]?.id ?? null;
      }
    }
    const joinableRows = await findJoinableSharedPlans(client, args.project, ownerAgentId, plannedPaths, true, ohneGate);
    const eigeneRows = joinableRows.filter((row) => ownerAgentId && ownerAgentKey(row) === fileCallerKey(args.project,ownerAgentId));
    const fremdeRows = joinableRows.filter((row) => !ownerAgentId || ownerAgentKey(row) !== fileCallerKey(args.project,ownerAgentId));
    const offenePlanPfade = new Set(joinableRows.map((row) => row.file_path));
    const reservationRows = (await findForeignActiveReservationPrimaries({
      project: args.project,
      callerAgentId: ownerAgentId,
      filePaths: plannedPaths,
    }, client)).filter((row) => !offenePlanPfade.has(row.file_path));

    // Gemeinsamer Plan (28.09.2026): Liegt auf einem Pfad ein offener, co-edit-offener Plan eines
    // anderen Agenten, wird der Aufrufer per Wait + PLAN_READY in diesen Plan gefuehrt (coedit_add)
    // statt einen Parallelplan zu bekommen — auch wenn dessen Owner verschwunden ist.
    const sharedPlanByPath = new Map(fremdeRows.map((row) => [row.file_path, row.plan_id] as const));
    const planPrimaryRows: ForeignActiveReservationPrimary[] = fremdeRows.map((row) => ({
      file_path: row.file_path,
      reserved_by: row.owner_agent_id,
      ...(row.owner_identity_id ? {reserved_identity_id:row.owner_identity_id} : {}),
      reserved_since: asIso(row.created_at),
      expires_at: new Date(Date.now() + SHARED_PLAN_WAIT_MINUTES * 60000).toISOString(),
    }));
    // P6-T48: nur ein existierender offener Plan erzeugt deferred Ops/Waits.
    // Reservierungen ohne Plan bleiben sichtbar, blockieren aber keine Planung.
    // P6-T50 (P6-T48 Punkt 2): hat der Reservierende selbst einen offenen co-edit-Plan, bleibt es Co-Edit (Wait auf
    // diesen Plan, wie vor P6-T48); nur Reservierungen ohne offenen Plan des Reservierenden sind reine Hinweise.
    const coeditReservationRows = reservationRows.length ? await reservierungenMitOffenemPlan(client, args.project, reservationRows, ohneGate) : [];
    const hinweisReservationRows = reservationRows.filter((row) => !coeditReservationRows.includes(row));
    const planloseHinweise = hinweisReservationRows.length
      ? (await lesePlanloseReservierungen(args.project, hinweisReservationRows.map(row => row.file_path), client))
          .filter(row => hinweisReservationRows.some(primary => primary.file_path === row.file_path && primary.reserved_by === row.reserviert_von && (primary.reserved_identity_id??null)===(row.reserviert_identity_id??null)))
      : [];
    const primaryByPath = new Map(
      [...coeditReservationRows, ...planPrimaryRows].map((row) => [row.file_path, row] as const),
    );
    const sharedPaths = new Set(primaryByPath.keys());
    // Runde 3: eine nur gegen den Zielplan gepruefte Op muss auch wirklich dorthin gehen. Ist das Ziel
    // inzwischen weg (committed/verworfen), neu planen — dann scheitert sie sauber als plan_failed.
    // P6-T21: das Ziel kann auch der eigene offene Plan sein (dann Anhaengen per merged_into).
    const eigenesZielByPath = new Map(eigeneRows.map((row) => [row.file_path, row.plan_id] as const));
    const zielWeg = [...zielGeprueft].some(([index, zielId]) => !touchedPaths(args.ops[index]).every((filePath) =>
      (sharedPlanByPath.get(filePath) ?? eigenesZielByPath.get(filePath)) === zielId));
    if (zielWeg) {
      await client.query('ROLLBACK');
      client.release();
      clientReleased = true;
      if ((args._replan_attempt ?? 0) >= 3) throw new Error('Der Ziel-Plan, gegen den geprueft wurde, ist nicht mehr offen — bitte neu planen.');
      return planBatch({ ...args, _replan_attempt: (args._replan_attempt ?? 0) + 1 });
    }
    // V4: Ops auf Dateien eines offenen EIGENEN Plans werden dort angehaengt, statt einen zweiten
    // Plan auf denselben Dateien zu bauen (transitiv ueber move/copy). Ops, die auch eine fremd
    // koordinierte Datei beruehren, bleiben im Wait (fremder Vorrang wie bisher).
    const mergeZiel = new Map<number, string>();
    const zielByPath = new Map(eigeneRows.map((row) => [row.file_path, row.plan_id] as const));
    for (let gewachsen = zielByPath.size > 0; gewachsen;) {
      gewachsen = false;
      args.ops.forEach((op, index) => {
        if (mergeZiel.has(index)) return;
        const pfade = touchedPaths(op);
        if (pfade.some((filePath) => sharedPaths.has(filePath))) return;
        const ziel = pfade.map((filePath) => zielByPath.get(filePath)).find((id): id is string => Boolean(id));
        if (!ziel) return;
        mergeZiel.set(index, ziel);
        gewachsen = true;
        for (const filePath of pfade) if (!zielByPath.has(filePath)) zielByPath.set(filePath, ziel);
      });
    }
    const immediateEntries = args.ops
      .map((op, originalIndex) => ({ op, originalIndex }))
      .filter(({ op, originalIndex }) => !mergeZiel.has(originalIndex) && touchedPaths(op).every((filePath) => !sharedPaths.has(filePath)));
    const immediateOps = immediateEntries.map(({ op }) => op);
    const immediatePreviews = immediateEntries.map(({ originalIndex }, index) => ({
      ...previews[originalIndex],
      index,
    }));
    const immediateFiles = new Set(immediateOps.flatMap(touchedPaths));
    const immediateExpectedHashes = Object.fromEntries(
      [...immediateFiles].map((filePath) => [filePath, expectedHashes[filePath]]),
    );

    const geteilt = sharedPaths.size > 0 || mergeZiel.size > 0;
    const planOps = geteilt ? immediateOps : args.ops;
    const planPreviews = geteilt ? immediatePreviews : previews;
    const planExpectedHashes = geteilt ? immediateExpectedHashes : expectedHashes;
    const planFiles = geteilt ? [...immediateFiles] : plannedPaths;

    // V4: Anhaengen an den eigenen offenen Plan nach RAM-Probe (gemeinsamer Trockenlauf mit dessen
    // Ops auf den beruehrten Dateien). Die Plan-Zeile wird mit NOWAIT gesperrt: commit sperrt erst
    // die Plan-Zeile, dann die Dateien — hier ist es umgekehrt, also nicht warten, sondern nach
    // kurzer Pause neu planen (danach ist der Plan committed und kein Ziel mehr, oder wieder frei).
    const zusammengefuehrt: Array<{
      plan_id: string; ops: number; files: string[]; total_ops: number; expected: Record<string, string>; previews: OpPreview[]; ohne_gate?: boolean;
    }> = [];
    const mergeOverlaps: CoeditConflictDetail[] = [];
    const nachZiel = new Map<string, FileBatchOp[]>();
    for (const index of [...mergeZiel.keys()].sort((left, right) => left - right)) {
      const ziel = mergeZiel.get(index) as string;
      nachZiel.set(ziel, [...(nachZiel.get(ziel) ?? []), args.ops[index]]);
    }
    const nochmalPlanen = async (zielId: string): Promise<PlanBatchResult> => {
      await client.query('ROLLBACK');
      client.release();
      clientReleased = true;
      const versuch = (args._merge_attempt ?? 0) + 1;
      if (versuch > 50) throw new Error(`Plan ${zielId} ist dauerhaft gesperrt (commit laeuft?) — bitte erneut planen.`);
      await new Promise((resolve) => setTimeout(resolve, 100));
      return planBatch({ ...args, _merge_attempt: versuch });
    };
    for (const [zielId, zielOps] of nachZiel) {
      let gesperrt;
      try {
        gesperrt = await client.query<FileBatchPlanRow>(
          `SELECT id::text AS id, project, owner_agent_id, owner_identity_id, committed_by_identity_id, cancelled_by_identity_id, ops, expected_hashes, previews, status, open_for_coedit,
                  notify_channel, reason, expires_at::text AS expires_at, created_at::text AS created_at,
                  committed_at::text AS committed_at
             FROM file_batch_plans WHERE id = $1::bigint FOR UPDATE NOWAIT`,
          [zielId],
        );
      } catch (error) {
        if ((error as { code?: string }).code !== '55P03') throw error;
        // P22-T198: finally darf den Client nicht vor dem asynchronen Retry-ROLLBACK freigeben.
        return await nochmalPlanen(zielId);
      }
      const ziel = gesperrt.rows[0];
      if (!ziel || ziel.status !== 'open') return await nochmalPlanen(zielId);
      const neueOps = zielOps.map((op) => ({ ...withoutCoeditMetadata(op), ...(ownerAgentId ? { agent_id: ownerAgentId, ...(aktuelleAgentIdentityId(args.project,ownerAgentId) ? {author_identity_id:aktuelleAgentIdentityId(args.project,ownerAgentId)!} : {}) } : {}) }));
      const zielHashes = { ...ziel.expected_hashes };
      const pruefDateien = verbundeneDateien(neueOps.flatMap(touchedPaths), [...ziel.ops, ...neueOps]);
      const baselines = new Map<string, string>();
      for (const filePath of pruefDateien) {
        const content = (await getFileContentFromPg(args.project, filePath, client)) ?? '';
        baselines.set(filePath, content);
        if (!(filePath in zielHashes)) zielHashes[filePath] = contentHash(content);
      }
      const pruefIdx = ziel.ops
        .map((op, index) => ({ op, index }))
        .filter(({ op }) => touchedPaths(op).some((filePath) => pruefDateien.has(filePath)))
        .map(({ index }) => index);
      const teilOps = [...pruefIdx.map((index) => ziel.ops[index]), ...neueOps];
      const probe = buildCombinedCoeditPreview(
        { ...ziel, ops: teilOps, expected_hashes: Object.fromEntries([...pruefDateien].map((filePath) => [filePath, zielHashes[filePath]])) },
        baselines,
      );
      // Luecke 2 (P22-T199): Schalter coedit_ohne_gate EIN und gemeinsamer Ziel-Plan -> nicht anwendbare Ops werden angehaengt
      // und danach als fehlerhaft/konflikt markiert, statt das Anhaengen zu sperren.
      const zielOhneGate = new Set([...ziel.ops, ...neueOps].map((op) => opAgentKey(op, ziel))).size > 1 && ohneGate;
      if (!probe.ok && !zielOhneGate) {
        throw new Error(
          `Deine Ops liegen auf Dateien deines offenen Plans ${ziel.id} und werden dort angehaengt (ein Plan je Datei), ` +
          `sind aber zusammen mit ihm nicht anwendbar: ${probe.conflict.message} — nichts geplant, nichts geaendert. ` +
          `Ops anpassen oder den Plan selbst aendern: files(action:"plan_update", plan_id:"${ziel.id}", op_index, ops).`,
        );
      }
      const imZiel = (index: number) => (index < pruefIdx.length ? pruefIdx[index] : ziel.ops.length + (index - pruefIdx.length));
      mergeOverlaps.push(...mitVerweis(detectCrossAgentConflicts(teilOps, baselines)
        .filter((conflict) => conflict.left_op_index >= pruefIdx.length || conflict.right_op_index >= pruefIdx.length)
        .map((conflict) => ({ ...conflict, left_op_index: imZiel(conflict.left_op_index), right_op_index: imZiel(conflict.right_op_index) })), ziel.id));
      const alleOps = [...ziel.ops, ...neueOps];
      const vorschau = [
        ...(Array.isArray(ziel.previews) ? ziel.previews : []),
        ...probe.previews.slice(pruefIdx.length).map((preview, index) => ({ ...preview, index: ziel.ops.length + index })),
      ];
      await client.query(
        `UPDATE file_batch_plans SET ops = $2::jsonb, expected_hashes = $3::jsonb, previews = $4::jsonb WHERE id = $1::bigint`,
        [ziel.id, JSON.stringify(alleOps), JSON.stringify(zielHashes), JSON.stringify(vorschau)],
      );
      await emitPlanReadyForExistingWaits(client, {
        id: ziel.id, project: args.project, owner_agent_id: ziel.owner_agent_id, owner_identity_id:ziel.owner_identity_id,
        expected_hashes: zielHashes, open_for_coedit: ziel.open_for_coedit,
      });
      zusammengefuehrt.push({
        plan_id: ziel.id, ops: neueOps.length, files: uniqueStrings(neueOps.flatMap(touchedPaths)),
        total_ops: alleOps.length, expected: zielHashes, previews: vorschau, ohne_gate: zielOhneGate,
      });
    }
    const mergedInto = zusammengefuehrt.map(({ plan_id, ops, files }) => ({ plan_id, ops, files }));
    if (zusammengefuehrt.length > 0 && immediateOps.length === 0 && sharedPaths.size === 0) {
      // Alles angehaengt: kein neuer Plan, die Antwort nennt den (ersten) Ziel-Plan.
      if (toteWaits > 0) await closeOrphanCarriers(client, args.project, `Neuplanung nach Ablauf der Reservierung (angehaengt an Plan ${zusammengefuehrt[0].plan_id})`);
      await client.query('COMMIT');
      client.release();
      clientReleased = true;
      notifyPlanChange();
      const erster = zusammengefuehrt[0];
      // P15-T17 E3: die Zielplaene mit den angehaengten Ops neu pruefen (Befunde an deren Ops).
      const zielPruefung = await pruefeGespeichertenPlanSicher(erster.plan_id);
      for (const weiterer of zusammengefuehrt.slice(1)) await pruefeGespeichertenPlanSicher(weiterer.plan_id);
      // P22-T199: angehaengte Ops eines gemeinsamen Plans bei Schalter EIN sofort bewerten (unbewertet -> Zustand).
      for (const ziel of zusammengefuehrt) if (ziel.ohne_gate) await bewerteOffenePlanOps(ziel.plan_id);
      return {
        plan_id: erster.plan_id,
        ...(planloseHinweise.length ? { reservation_hint: {
          files: planloseHinweise,
          message: 'Reservierung ohne offenen Plan: nur Hinweis; Planung wurde nicht blockiert.',
        } } : {}),
        total_ops: erster.total_ops,
        files_touched: Object.keys(erster.expected),
        expected_hashes: erster.expected,
        previews: erster.previews,
        merged_into: mergedInto,
        ...(mergeOverlaps.length > 0 ? { overlap_warnings: mergeOverlaps } : {}),
        ...(zielPruefung ? { pruefung: befundUebersicht(zielPruefung.pruefung) } : {}),
      };
    }

    // Runde 3 (Befund 46ccab5b-5): bliebe der neue Plan ein leerer Traeger und hat der Aufrufer schon
    // einen offenen leeren Traeger mit offenem Wait auf dieselben Ziele (Primaeragenten), wird dieser
    // wiederverwendet (analog merged_into) — kein zweiter Traeger, keine doppelten PLAN_READY. Die
    // neuen deferred-Indizes werden hinter die vorhandenen gesetzt (Schluessel source_plan:index).
    let traeger: { id: string; indexOffset: number } | null = null;
    if (planOps.length === 0 && sharedPaths.size > 0 && ownerAgentId) {
      const primaere = uniqueStrings([...primaryByPath.values()].map((row) => fileAgentKey({agent_id:row.reserved_by,identity_id:row.reserved_identity_id})));
      const vorhanden = await client.query<{ id: string; max_index: number }>(
        `SELECT c.id::text AS id,
                COALESCE((SELECT MAX(i) FROM file_batch_waits w2, unnest(w2.deferred_op_indexes) AS i
                           WHERE w2.source_plan_id = c.id), -1)::int AS max_index
           FROM file_batch_plans c
          WHERE c.project = $1 AND ${fileCallerSql('c.owner_agent_id','c.owner_identity_id','$2')} AND c.status = 'open' AND jsonb_array_length(c.ops) = 0
            AND EXISTS (SELECT 1 FROM file_batch_waits w
                         WHERE w.source_plan_id = c.id AND w.status <> 'closed' AND (CASE WHEN w.primary_identity_id IS NOT NULL THEN 'identity:'||w.primary_identity_id ELSE 'legacy:'||to_json(w.primary_agent)::text END) = ANY($3::text[]))
          ORDER BY c.created_at, c.id
          LIMIT 1`,
        [args.project, ownerAgentId, primaere],
      );
      if (vorhanden.rows[0]) traeger = { id: vorhanden.rows[0].id, indexOffset: vorhanden.rows[0].max_index + 1 };
    }

    const storedPlanOps = planOps.map((op) => ({
      ...withoutCoeditMetadata(op),
      ...(ownerAgentId ? { agent_id: ownerAgentId, ...(aktuelleAgentIdentityId(args.project,ownerAgentId) ? {author_identity_id:aktuelleAgentIdentityId(args.project,ownerAgentId)!} : {}) } : {}),
    }));
    // P15-T27 Ziel 2: der leere Traeger eines toten Waits wird zum Plan (gleiche plan_id). Nur ohne
    // neue Waits, sonst kollidierten deren Op-Indizes mit denen der geschlossenen Waits.
    const umgewidmet = !traeger && toterTraeger && sharedPaths.size === 0
      ? (await client.query<{ id: string }>(
          `UPDATE file_batch_plans
              SET ops = $2::jsonb, expected_hashes = $3::jsonb, previews = $4::jsonb, open_for_coedit = $5,
                  reason = COALESCE($6, reason)
            WHERE id = $1::bigint AND status = 'open' AND jsonb_array_length(ops) = 0
            RETURNING id::text AS id`,
          [toterTraeger, JSON.stringify(storedPlanOps), JSON.stringify(planExpectedHashes), JSON.stringify(planPreviews),
            args.open_for_coedit ?? true, args.reason ?? null],
        )).rows[0]?.id ?? null
      : null;
    // P15-T17 E3: voller Plan -> Befunde gleich beim INSERT speichern (kein zweiter Roundtrip nach dem COMMIT).
    const vorabPruefung = !traeger && !umgewidmet && !geteilt && planOps.length > 0 ? pruefungVorTransaktion : null;
    const planRes = traeger || umgewidmet ? null : await client.query<{ id: string; expires_at: string }>(
      `INSERT INTO file_batch_plans (project, owner_agent_id, ops, expected_hashes, previews, open_for_coedit, reason, befunde, owner_identity_id)
       VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6, $7, $8::jsonb, ${fileIdentitySql(aktuelleAgentIdentityId(args.project,ownerAgentId))})
       RETURNING id::text AS id, expires_at::text AS expires_at`,
      [
        args.project,
        ownerAgentId,
        JSON.stringify(storedPlanOps),
        JSON.stringify(planExpectedHashes),
        JSON.stringify(planPreviews),
        args.open_for_coedit ?? true,
        args.reason ?? null,
        vorabPruefung ? JSON.stringify(vorabPruefung) : null,
      ],
    );
    const planRow = traeger
      ? { id: traeger.id }
      : umgewidmet
        ? { id: umgewidmet }
        : (planRes as { rows: Array<{ id: string; expires_at: string }> }).rows[0];

    await emitPlanReadyForExistingWaits(client, {
      id: planRow.id,
      project: args.project,
      owner_agent_id: ownerAgentId,
      owner_identity_id: aktuelleAgentIdentityId(args.project,ownerAgentId),
      expected_hashes: planExpectedHashes,
      open_for_coedit: args.open_for_coedit ?? true,
    });

    const coeditWaits: CoeditWaitGroup[] = [];
    if (sharedPaths.size > 0) {
      const groups = new Map<string, ForeignActiveReservationPrimary[]>();
      // Reihenfolge folgt den geplanten Pfaden, nicht der zufaelligen Query-Reihenfolge.
      for (const filePath of plannedPaths) {
        const reservation = primaryByPath.get(filePath);
        if (!reservation) continue;
        const entries = groups.get(fileAgentKey({agent_id:reservation.reserved_by,identity_id:reservation.reserved_identity_id})) ?? [];
        entries.push(reservation);
        groups.set(fileAgentKey({agent_id:reservation.reserved_by,identity_id:reservation.reserved_identity_id}), entries);
      }

      for (const reservations of groups.values()) {
        const primaryAgent = reservations[0].reserved_by;
        const primaryIdentityId = reservations[0].reserved_identity_id;
        const groupPaths = reservations.map((entry) => entry.file_path);
        const groupPathSet = new Set(groupPaths);
        const deferredIndexes = args.ops
          .map((op, index) => ({ op, index }))
          .filter(({ op }) => touchedPaths(op).some((filePath) => groupPathSet.has(filePath)))
          .map(({ index }) => index);
        const deferredOps = deferredIndexes.map((index) => args.ops[index]);
        const waitExpiresAt = reservations
          .map((entry) => asIso(entry.expires_at))
          .sort()[0];

        const gespeicherteIndexes = deferredIndexes.map((index) => index + (traeger?.indexOffset ?? 0));
        // Runde 3: im wiederverwendeten Traeger den offenen Wait auf dasselbe Ziel erweitern, statt einen
        // zweiten anzulegen (sonst zwei PLAN_READY fuer denselben Plan).
        const zielVorab = uniqueStrings(groupPaths.map((filePath) => sharedPlanByPath.get(filePath) ?? ''));
        // P15-T27 Ziel 2: wiederholt der Agent denselben plan, solange der Wait lebt, kommen identische
        // Ops nicht ein zweites Mal in den Wait (vorher: deferred_ops doppelt).
        let erweiterIdx = deferredIndexes;
        if (traeger) {
          const vorhandenerWait = await client.query<{ deferred_ops: FileBatchOp[] }>(
            `SELECT deferred_ops FROM file_batch_waits
              WHERE source_plan_id = $1::bigint AND ${fileAgentSql('primary_agent','primary_identity_id','$2',primaryIdentityId)} AND status <> 'closed'
                AND primary_plan_id IS NOT DISTINCT FROM $3::bigint
              ORDER BY wait_token LIMIT 1`,
            [traeger.id, primaryAgent, zielVorab.length === 1 && zielVorab[0] ? zielVorab[0] : null],
          );
          const schonDa = new Set((vorhandenerWait.rows[0]?.deferred_ops ?? []).map(coeditOpKey));
          erweiterIdx = deferredIndexes.filter((index) => !schonDa.has(coeditOpKey(args.ops[index])));
        }
        const erweitert = traeger
          ? await client.query<{ wait_token: string; expires_at: string }>(
              `UPDATE file_batch_waits
                  SET deferred_ops = deferred_ops || $4::jsonb,
                      deferred_op_indexes = deferred_op_indexes || $5::integer[],
                      shared_files = ARRAY(SELECT DISTINCT value FROM unnest(shared_files || $6::text[]) AS valueset(value)),
                      status = CASE WHEN status IN ('ready', 'no_changes') THEN 'linked' ELSE status END,
                      ready_at = CASE WHEN status IN ('ready', 'no_changes') THEN NULL ELSE ready_at END,
                      updated_at = NOW()
                WHERE wait_token = (
                  SELECT wait_token FROM file_batch_waits
                   WHERE source_plan_id = $1::bigint AND ${fileAgentSql('primary_agent','primary_identity_id','$2',primaryIdentityId)} AND status <> 'closed'
                     AND primary_plan_id IS NOT DISTINCT FROM $3::bigint
                   ORDER BY wait_token
                   LIMIT 1)
                RETURNING wait_token::text AS wait_token, expires_at::text AS expires_at`,
              [traeger.id, primaryAgent, zielVorab.length === 1 && zielVorab[0] ? zielVorab[0] : null,
                JSON.stringify(erweiterIdx.map((index) => args.ops[index])),
                erweiterIdx.map((index) => index + (traeger?.indexOffset ?? 0)), groupPaths],
            )
          : null;
        // P6-T55: gleicher Wartender + gleicher Primaeragent + gleiches Ziel + inhaltsgleiche Ops (z. B. plan()-Retry nach Timeout
        // ueber einen neuen Traeger) -> vorhandenen offenen Wait wiederverwenden statt einen Doppel anzulegen (idempotent).
        const doppel = (erweitert && erweitert.rows.length > 0) || !ownerAgentId ? null : (await client.query<{ wait_token: string; expires_at: string; source_plan_id: string }>(
          `SELECT wait_token::text AS wait_token, expires_at::text AS expires_at, source_plan_id::text AS source_plan_id
             FROM file_batch_waits
            WHERE project = $1 AND ${fileCallerSql('waiting_agent','waiting_identity_id','$2')}
              AND ${fileAgentSql('primary_agent','primary_identity_id','$3',primaryIdentityId)} AND status <> 'closed'
              AND primary_plan_id IS NOT DISTINCT FROM $4::bigint AND deferred_ops @> $5::jsonb
            ORDER BY created_at, wait_token LIMIT 1`,
          [args.project, ownerAgentId, primaryAgent, zielVorab.length === 1 && zielVorab[0] ? zielVorab[0] : null, JSON.stringify(deferredOps)],
        )).rows[0] ?? null;
        const waitRes: { rows: Array<{ wait_token: string; expires_at: string }> } = erweitert && erweitert.rows.length > 0 ? erweitert : doppel ? { rows: [doppel] } : await client.query<{ wait_token: string; expires_at: string }>(
          `INSERT INTO file_batch_waits (
             source_plan_id, project, waiting_agent, primary_agent, shared_files,
             deferred_ops, deferred_op_indexes, expires_at, waiting_identity_id, primary_identity_id
           )
           VALUES ($1::bigint, $2, $3, $4, $5::text[], $6::jsonb, $7::integer[], $8::timestamptz, ${fileIdentitySql(aktuelleAgentIdentityId(args.project,ownerAgentId))}, ${fileIdentitySql(primaryIdentityId)})
           RETURNING wait_token::text AS wait_token, expires_at::text AS expires_at`,
          [
            planRow.id,
            args.project,
            ownerAgentId,
            primaryAgent,
            groupPaths,
            JSON.stringify(deferredOps),
            gespeicherteIndexes,
            waitExpiresAt,
          ],
        );
        // Befund 693bbf48 (d): KEINE Verlaengerung fremder Reservierungen mehr. Der
        // plan-Aufruf des Wartenden hob die Reservierung des (evtl. ausgefallenen) Owners
        // an — eine Barriere gegen "nur echte eigene Aktivitaet verlaengert".
        const synchronizedWait = await client.query<{ wait_token: string; expires_at: string }>(
          `UPDATE file_batch_waits
              SET expires_at = COALESCE((
                    SELECT MIN(r.expires_at) FROM ${reservierungsQuelle()} r
                     WHERE r.project = $2 AND ${fileAgentSql('r.agent_id','r.identity_id','$3',primaryIdentityId)}
                       AND r.file_path = ANY($4::text[]) AND r.released_at IS NULL
                  ), expires_at),
                  updated_at = NOW()
            WHERE wait_token = $1::uuid
            RETURNING wait_token::text AS wait_token, expires_at::text AS expires_at`,
          [waitRes.rows[0].wait_token, args.project, primaryAgent, groupPaths],
        );
        const waitRow = synchronizedWait.rows[0] ?? waitRes.rows[0];
        const reservationTarget = await emitPlanReadyForExactlyOneExistingPlan(client, {
          wait_token: waitRow.wait_token,
          project: args.project,
          waiting_agent: ownerAgentId,
          waiting_identity_id: aktuelleAgentIdentityId(args.project,ownerAgentId),
          primary_agent: primaryAgent,
          primary_identity_id: primaryIdentityId,
          shared_files: groupPaths,
          deferred_ops: deferredOps,
        });
        const retryAfterSeconds = Math.max(
          1,
          Math.min(60, Math.ceil((new Date(waitRow.expires_at).getTime() - Date.now()) / 1000)),
        );
        const targetPlanIds = uniqueStrings(groupPaths.map((filePath) => sharedPlanByPath.get(filePath) ?? ''));
        const targetPlanId = targetPlanIds.length === 1 && targetPlanIds[0] ? targetPlanIds[0] : reservationTarget;
        if (!targetPlanId && ownerAgentId) {
          await emitEventOnce({
            project: args.project,
            eventType: 'PLAN_WAITING',
            priority: 'normal',
            scope: primaryIdentityId ? `identity:${primaryIdentityId}` : `agent:${primaryAgent}`,
            sourceId: ownerAgentId,
            payload: JSON.stringify({
              wait_token: waitRow.wait_token,
              waiting_agent: ownerAgentId,
              primary_agent: primaryAgent,
              shared_files: groupPaths,
              expires_at: asIso(waitRow.expires_at),
              actions: {
                plan: {
                  tool: 'files',
                  action: 'plan',
                  project: args.project,
                  agent_id: primaryAgent,
                  file_paths: groupPaths,
                  ops_hint: 'Eigene konkrete Ops fuer diese Datei(en) einsetzen; dadurch wird der wartende Beitrag an deinen Plan gebunden.',
                },
                release: {
                  tool: 'files',
                  action: 'reservation_release',
                  project: args.project,
                  agent_id: primaryAgent,
                  file_path: groupPaths.length === 1 ? groupPaths[0] : groupPaths,
                },
                waiting_agent: {
                  tool: 'files',
                  action: 'coedit_add',
                  project: args.project,
                  agent_id: ownerAgentId,
                  wait_token: waitRow.wait_token,
                  plan_id: 'aus PLAN_READY',
                },
              },
            }),
            requiresAck: true,
            dedupeKey: `plan-waiting:${waitRow.wait_token}`,
          }, client);
        }
        if (targetPlanId) {
          // Befund 875d6a8c (a): Ziel bekannt -> Wait sofort binden (nicht nur im Event nennen).
          await client.query(
            `UPDATE file_batch_waits SET primary_plan_id = $2::bigint WHERE wait_token = $1::uuid AND primary_plan_id IS NULL`,
            [waitRow.wait_token, targetPlanId],
          );
        }
        const handlungsanweisung = targetPlanId ? undefined : [
          `Kein Zielplan vorhanden. ${primaryAgent}: Lege mit deinen eigenen Ops einen Plan auf den gemeldeten Pfaden an (${JSON.stringify(groupPaths)}); dadurch wird ${ownerAgentId} gebunden und kann per coedit_add mit diesem wait_token beitragen.`,
          `Oder gib nicht mehr benoetigte Pfade frei: files(action:"reservation_release", project:${JSON.stringify(args.project)}, agent_id:${JSON.stringify(primaryAgent)}, file_path:${JSON.stringify(groupPaths.length === 1 ? groupPaths[0] : groupPaths)}).`,
          `${ownerAgentId}: pruefe den Status hoechstens alle 60 Sekunden mit files(action:"plan_status", project:${JSON.stringify(args.project)}, agent_id:${JSON.stringify(ownerAgentId)}, plan_id:${JSON.stringify(planRow.id)}, wait_seconds:50) oder files(action:"shared_plan_status", project:${JSON.stringify(args.project)}, agent_id:${JSON.stringify(ownerAgentId)}, wait_token:${JSON.stringify(waitRow.wait_token)}, wait_seconds:50).`,
          `Wenn der Wait expired ist, plane dieselben Ops erneut; der leere Traeger ${planRow.id} wird wiederverwendet. Vorher nicht canceln.`,
        ].join(' ');
        coeditWaits.push({
          primary_agent: primaryAgent,
          ...(primaryIdentityId ? {primary_identity_id:primaryIdentityId} : {}),
          shared_files: groupPaths,
          wait_token: waitRow.wait_token,
          retry_after_seconds: retryAfterSeconds,
          expires_at: asIso(waitRow.expires_at),
          ...(handlungsanweisung ? { handlungsanweisung } : {}),
          ...(targetPlanId ? { target_plan_id: targetPlanId } : {}),
          ...(doppel ? { vorhandener_wait: { wait_token: doppel.wait_token, source_plan_id: doppel.source_plan_id,
            hinweis: `Inhaltsgleicher offener Wait aus Plan ${doppel.source_plan_id} wiederverwendet (z. B. Retry nach Timeout) - kein zweiter Wait angelegt. Beitragen/ready mit diesem wait_token.` } } : {}),
        });
      }
    }

    if (toteWaits > 0) await closeOrphanCarriers(client, args.project, `Neuplanung nach Ablauf der Reservierung (Plan ${planRow.id})`);
    await client.query('COMMIT');
    client.release();
    clientReleased = true;
    notifyPlanChange();
    // P15-T17 E3: Pruefbefunde an die Ops dieses Plans. Voller Plan: Ergebnis des Laufs auf dem Trockenlauf-
    // Schatten. Teilplan (Waits/Anhaengen): andere Op-Indizes -> am gespeicherten Plan neu pruefen.
    let planPruefung: PlanPruefung | null = null;
    if (planOps.length > 0 && await planPruefungAn(args.project)) {
      const roh = geteilt ? null : pruefungVorTransaktion;
      if (roh) {
        planPruefung = roh;
        if (!vorabPruefung) await speicherePlanBefunde(planRow.id, roh);
      } else {
        planPruefung = (await pruefeGespeichertenPlanSicher(planRow.id))?.pruefung ?? null;
      }
    }
    for (const ziel of zusammengefuehrt) await pruefeGespeichertenPlanSicher(ziel.plan_id);
    for (const ziel of zusammengefuehrt) if (ziel.ohne_gate) await bewerteOffenePlanOps(ziel.plan_id);
    const result: PlanBatchResult = {
      plan_id: planRow.id,
      ...(planloseHinweise.length ? { reservation_hint: {
        files: planloseHinweise,
        message: 'Reservierung ohne offenen Plan: nur Hinweis; Planung wurde nicht blockiert.',
      } } : {}),
      total_ops: planOps.length,
      files_touched: planFiles,
      expected_hashes: planExpectedHashes,
      previews: planPreviews,
      // P15-T22: Diff aus dem Trockenlauf-Schatten; bei Teilplaenen (Waits/Anhaengen) nur dessen Dateien und Ops.
      ...(planOps.length > 0
        ? { diff: diffMitBefunden(geteilt ? planDiffFuer(new Set(planFiles), new Map(immediateEntries.map(({ originalIndex }, index) => [originalIndex, index] as const))) : planDiffFuer(), planPruefung?.befunde) }
        : {}),
      // P15-T17 E3: Befunde je Op (Zaehler, erste Befunde, Sperre) - severity error sperrt den commit.
      ...(planPruefung ? { pruefung: befundUebersicht(planPruefung) } : {}),
      ...(mergedInto.length > 0 ? { merged_into: mergedInto } : {}),
      ...(mergeOverlaps.length > 0 ? { overlap_warnings: mergeOverlaps } : {}),
      ...(traeger
        ? {
            reused_carrier: {
              plan_id: traeger.id,
              hinweis: `Kein zweiter Traeger: deine Ops liegen im vorhandenen leeren Traeger ${traeger.id} (Wait auf dasselbe Ziel erweitert). Beitragen wie gewohnt per coedit_add.`,
            },
          }
        : {}),
      ...(umgewidmet
        ? {
            reused_carrier: {
              plan_id: umgewidmet,
              hinweis: `Kein neuer Plan: dein Wait hatte kein Ziel mehr (Reservierung des anderen abgelaufen, freigegeben oder abgemeldet) und ist geschlossen. Deine Ops liegen jetzt direkt in deinem bisherigen Traeger ${umgewidmet}; committen wie gewohnt.`,
            },
          }
        : {}),
    };
    // Abnahmekriterium: Ohne Overlap exakt die bisherige Response-Form.
    if (sharedPaths.size === 0) return result;
    return {
      ...result,
      requested_total_ops: args.ops.length,
      deferred_ops: args.ops.length - immediateOps.length,
      coedit_waits: coeditWaits,
    };
  } catch (error) {
    if (!clientReleased) {
      await client.query('ROLLBACK').catch(() => { clientDefekt = true; });
    }
    throw error;
  } finally {
    if (!clientReleased) client.release(clientDefekt);
  }
}

interface CoeditWaitRow {
  wait_token: string;
  source_plan_id: string;
  project: string;
  waiting_agent: string | null;
  waiting_identity_id?: string | null;
  primary_identity_id?: string | null;
  primary_agent: string;
  shared_files: string[];
  deferred_ops: FileBatchOp[];
  deferred_op_indexes: number[];
  primary_plan_id: string | null;
  status: CoeditWaitStatus;
  contributed_files: string[];
  no_change_files: string[];
  consumed_deferred_op_indexes: number[];
  expires_at: string;
  ready_at: string | null;
  updated_at: string;
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}

function withoutCoeditMetadata(op: FileBatchOp): FileBatchOp {
  const { agent_id: _agentId, author_identity_id: _identityId, coedit_source_plan_id: _sourcePlan, coedit_source_op_index: _sourceIndex, ...clean } = op;
  return clean;
}

function coeditOpKey(op: FileBatchOp): string {
  const normalize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(normalize);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .filter(([, entry]) => entry !== undefined)
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([key, entry]) => [key, normalize(entry)]),
      );
    }
    return value;
  };
  // reason ist Begruendung, kein Inhalt: eine andere Begruendung beim coedit_add darf die
  // Zuordnung zur geplanten Op nicht verhindern (Befund 875d6a8c g).
  const { reason: _reason, ...content } = withoutCoeditMetadata(op);
  return JSON.stringify(normalize(content));
}

/**
 * Dateien, deren Inhalt fuer die Pruefung eines Beitrags zaehlt: die vom Beitrag beruehrten plus
 * alle, die per move/copy (auch in Plan-Ops) damit verbunden sind — transitiv. Ops auf anderen
 * Dateien veraendern das Ergebnis nicht.
 */
function verbundeneDateien(start: string[], ops: FileBatchOp[]): Set<string> {
  const dateien = new Set(start);
  let gewachsen = true;
  while (gewachsen) {
    gewachsen = false;
    for (const op of ops) {
      const pfade = touchedPaths(op);
      if (pfade.length < 2 || !pfade.some((filePath) => dateien.has(filePath))) continue;
      for (const filePath of pfade) {
        if (!dateien.has(filePath)) { dateien.add(filePath); gewachsen = true; }
      }
    }
  }
  return dateien;
}

/** Befund 875d6a8c (g): nennt bei abgelehntem coedit_add das abweichende Feld. */
function describeOpMismatch(wanted: FileBatchOp, open: FileBatchOp[]): string {
  const strip = (op: FileBatchOp): Record<string, unknown> => {
    const { reason: _reason, ...rest } = withoutCoeditMetadata(op);
    return rest as Record<string, unknown>;
  };
  if (open.length === 0) return ' Es gibt keinen offenen geplanten Op mehr (schon beigetragen oder Wait geschlossen) — neu planen.';
  const same = open.filter((op) => op.file_path === wanted.file_path && op.action === wanted.action);
  if (same.length === 0) {
    return ` Offene geplante Ops: ${open.slice(0, 5).map((op) => `${op.action} auf ${op.file_path}`).join(', ')}.`;
  }
  const w = strip(wanted);
  const ranked = same.map((op) => {
    const c = strip(op);
    const fields = uniqueStrings([...Object.keys(w), ...Object.keys(c)])
      .filter((key) => JSON.stringify(w[key]) !== JSON.stringify(c[key]));
    return { c, fields };
  }).sort((left, right) => left.fields.length - right.fields.length)[0];
  const show = (value: unknown) => JSON.stringify(value ?? null).slice(0, 60);
  return ` Naechster geplanter Op weicht ab in: ${ranked.fields.map((key) => `${key} (geplant ${show(ranked.c[key])}, gesendet ${show(w[key])})`).join('; ')}.`;
}

/** P22-T198 / Fall 26299: ein Wait darf mehrere Ziele beruehren. Nur der
 * tatsaechliche Zielplan-Scope bestimmt dessen Ready/Gate/Rest; rohe deferred Ops
 * und ausserhalb liegende Dateien bleiben fuer andere Ziele/Folgeplaene erhalten. */
function waitImZiel<T extends Pick<CoeditWaitRow, 'shared_files' | 'contributed_files' | 'no_change_files'>>(
  wait: T, expected: Record<string, string>,
): T {
  const imPlan = (pfad: string) => Object.hasOwn(expected, pfad);
  return { ...wait, shared_files: wait.shared_files.filter(imPlan),
    contributed_files: wait.contributed_files.filter(imPlan), no_change_files: wait.no_change_files.filter(imPlan) };
}

function completedWaitFiles(wait: CoeditWaitRow): string[] {
  const completed = new Set([...wait.contributed_files, ...wait.no_change_files]);
  return wait.shared_files.filter((filePath) => completed.has(filePath));
}

function remainingWaitFiles(wait: CoeditWaitRow): string[] {
  const completed = new Set(completedWaitFiles(wait));
  return wait.shared_files.filter((filePath) => !completed.has(filePath));
}

const COEDIT_WAIT_SELECT = `
  SELECT wait_token::text AS wait_token, source_plan_id::text AS source_plan_id, project,
         waiting_agent, waiting_identity_id, primary_agent, primary_identity_id, shared_files, deferred_ops, deferred_op_indexes,
         primary_plan_id::text AS primary_plan_id, status, contributed_files, no_change_files,
         consumed_deferred_op_indexes, expires_at::text AS expires_at,
         ready_at::text AS ready_at, updated_at::text AS updated_at
    FROM file_batch_waits`;

interface PlanReadyPlan {
  id: string;
  project: string;
  owner_agent_id: string | null;
  owner_identity_id?: string | null;
  expected_hashes: Record<string, string>;
  open_for_coedit: boolean;
  /** Anzahl Ops; leere Traegerplaene des Owners (0) sind nie Ziel eines Waits. */
  op_count?: number;
}

interface PlanReadyWait {
  wait_token: string;
  project: string;
  waiting_agent: string | null;
  waiting_identity_id?: string | null;
  primary_identity_id?: string | null;
  primary_agent: string;
  shared_files: string[];
  deferred_ops: FileBatchOp[];
}

/**
 * Ist dieser Plan des Owners ein Ziel fuer den Wait? (Stresstest acc82f49, Runde 2) Es reicht,
 * dass er MINDESTENS EINE Datei des Waits schon abdeckt: coedit_add erweitert den Plan um die
 * uebrigen Dateien, die derselbe Owner reserviert hat. Vorher musste der Plan ALLE Dateien des
 * Waits abdecken — plante der Owner nicht auf jeder reservierten Datei, hingen die Wartenden
 * bis zum Ablauf seiner Reservierung (ein Agent blockierte andere).
 */
function planFullyCoversWait(plan: PlanReadyPlan, wait: PlanReadyWait): boolean {
  const planPaths = new Set(Object.keys(plan.expected_hashes));
  const requiredPaths = uniqueStrings(wait.deferred_ops.flatMap(touchedPaths));
  return requiredPaths.length > 0 && requiredPaths.some((filePath) => planPaths.has(filePath));
}

/**
 * Ziel eines Waits unter den offenen Plaenen seines Owners (s2-Marke, 29.09.2026): zuerst der
 * EINE Plan, der schon eine Datei des Waits abdeckt; deckt keiner sie ab, der EINZIGE offene
 * Owner-Plan mit Ops — coedit_add erweitert ihn um die vom Owner reservierte Datei. Vorher bekam
 * ein Wait auf eine reservierte, aber (noch) nicht geplante Datei kein Ziel, hing bis zum commit
 * des Owners und fand danach keins mehr: seine Op ging verloren, sein Traeger blieb offen.
 */
function zielPlanFuerWait<T extends PlanReadyPlan>(plans: T[], wait: PlanReadyWait): T | null {
  const covering = plans.filter((plan) => planFullyCoversWait(plan, wait));
  // V4: decken mehrere ab, der aelteste (Eingabe nach created_at sortiert) — immer genau ein Ziel.
  if (covering.length > 0) return covering[0];
  const mitOps = plans.filter((plan) => (plan.op_count ?? 0) > 0);
  return mitOps.length === 1 ? mitOps[0] : null;
}

async function emitPlanReady(
  client: PoolClient,
  plan: PlanReadyPlan,
  wait: PlanReadyWait,
): Promise<void> {
  if (!wait.waiting_agent || !plan.owner_agent_id) return;
  await emitEventOnce({
    project: wait.project,
    eventType: 'PLAN_READY',
    priority: 'normal',
    scope: wait.waiting_identity_id ? `identity:${wait.waiting_identity_id}` : `agent:${wait.waiting_agent}`,
    sourceId: wait.primary_agent,
    payload: JSON.stringify({
      plan_id: plan.id,
      wait_token: wait.wait_token,
      shared_files: wait.shared_files,
      primary_agent: wait.primary_agent,
    }),
    requiresAck: true,
    dedupeKey: `plan-ready:${wait.wait_token}`,
  }, client);
}

async function emitPlanReadyForExistingWaits(
  client: PoolClient,
  plan: PlanReadyPlan,
): Promise<void> {
  if (!plan.owner_agent_id || !plan.open_for_coedit || Object.keys(plan.expected_hashes).length === 0) return;
  const waits = await client.query<CoeditWaitRow>(
    `${COEDIT_WAIT_SELECT}
      WHERE project = $1 AND ${fileAgentSql('primary_agent','primary_identity_id','$2',plan.owner_identity_id)}
        AND waiting_agent IS NOT NULL
        AND primary_plan_id IS NULL
        AND status = 'waiting'
      ORDER BY source_plan_id, wait_token
      FOR UPDATE`,
    [plan.project, plan.owner_agent_id],
  );
  for (const wait of waits.rows) {
    if (!planFullyCoversWait(plan, wait)) continue;
    await emitPlanReady(client, plan, wait);
    // Befund 875d6a8c (a): der wartende Wait wird an den jetzt entstandenen Plan GEBUNDEN,
    // nicht nur per Event benachrichtigt. Damit kennt er sein Ziel, und sein leerer Traeger
    // schliesst, sobald dieser Plan committet oder verworfen wird (auch ohne Beitrag).
    await client.query(
      `UPDATE file_batch_waits SET primary_plan_id = $2::bigint, updated_at = NOW()
        WHERE wait_token = $1::uuid AND primary_plan_id IS NULL`,
      [wait.wait_token, plan.id],
    );
  }
}

async function emitPlanReadyForExactlyOneExistingPlan(
  client: PoolClient,
  wait: PlanReadyWait,
): Promise<string | null> {
  if (!wait.waiting_agent) return null;
  const candidates = await client.query<PlanReadyPlan>(
    `SELECT id::text AS id, project, owner_agent_id, owner_identity_id, expected_hashes, open_for_coedit,
            jsonb_array_length(ops)::int AS op_count
       FROM file_batch_plans
      WHERE project = $1 AND ${fileAgentSql('owner_agent_id','owner_identity_id','$2',wait.primary_identity_id)}
        AND status = 'open' AND open_for_coedit = true
        AND NOT (previews @> '[{"ok": false}]'::jsonb)
      ORDER BY created_at, id`,
    // Bewusst OHNE FOR UPDATE: hier wird nur ein Event gesendet. Die Sperre drehte die
    // Lock-Reihenfolge um (Wait-Insert -> Plan-Zeile) gegen commit (Plan-Zeile ->
    // Wait-Tabelle) und konnte unter Last einen Deadlock erzeugen.
    [wait.project, wait.primary_agent],
  );
  const ziel = zielPlanFuerWait(candidates.rows, wait);
  if (!ziel) return null;
  await emitPlanReady(client, ziel, wait);
  // Befund 693bbf48 (b): die Ziel-Plan-ID gehoert auch in die plan-Antwort, nicht nur ins Event.
  return ziel.id;
}

/**
 * V2 ohne Grenze (User-Vorgabe 29.09.2026: Agenten aendern so viel, wie sie wollen). Eine
 * Zeilen-Zuordnung alt -> neu: zeile(x) ist die Zeile im neuen Stand, die unveraendert der alten
 * Zeile x entspricht (1-basiert), 0 = geaendert/entfernt. ungefaehr(x) nennt auch fuer geaenderte
 * Zeilen die Stelle im neuen Stand (fuer den Ausschnitt einer Ablehnung).
 */
interface Zuordnung {
  basisZeilen: number;
  zeile(x: number): number;
  ungefaehr(x: number): number;
}

/**
 * Exakte Zuordnung aus den beim commit gespeicherten Zeilen-Spleissen (OpPreview.zeilen) — in
 * Anwende-Reihenfolge. O(Ops) je Zeile, unabhaengig davon, wie viel geaendert wurde.
 */
function spliceZuordnung(splices: ZeilenSplice[]): Zuordnung {
  const folge = [...splices].sort((left, right) => left.seq - right.seq);
  const durch = (x: number, streng: boolean): number => {
    let pos = x - 1;
    for (const s of folge) {
      if (pos < s.start) continue;
      if (pos >= s.start + s.weg) { pos += s.neu - s.weg; continue; }
      if (streng) return 0;
      pos = s.start;
    }
    return pos + 1;
  };
  return { basisZeilen: folge[0]?.vorher ?? 0, zeile: (x) => durch(x, true), ungefaehr: (x) => durch(x, false) };
}

function arrayZuordnung(map: Int32Array): Zuordnung {
  return {
    basisZeilen: map.length - 1,
    zeile: (x) => (x >= 1 && x < map.length ? map[x] : 0),
    ungefaehr: (x) => {
      for (let i = Math.min(x, map.length - 1); i >= 1; i--) if (map[i]) return map[i] + (x - i);
      return x;
    },
  };
}

function verkette(teile: Zuordnung[]): Zuordnung {
  return {
    basisZeilen: teile[0]?.basisZeilen ?? 0,
    zeile: (x) => { let y = x; for (const teil of teile) { y = teil.zeile(y); if (!y) return 0; } return y; },
    ungefaehr: (x) => teile.reduce((y, teil) => teil.ungefaehr(y), x),
  };
}

/**
 * Zuordnung vom Stand VOR dem commit von planId bis zum aktuellen Stand der Datei: die Zeilentabelle
 * dieses commits, dann die der folgenden commits, deren Ausgangsstand genau dort anschliesst (Kette
 * ueber content_hash). Fehlt fuer ein Stueck eine Tabelle (alter commit, Schreiben ohne Plan),
 * schliesst der Fallback-Diff vom letzten bekannten Stand bis jetzt die Luecke.
 */
async function zuordnungSeitCommit(
  project: string,
  planId: string,
  filePath: string,
  basisHash: string,
  aktuell: string[],
  aktuellHash: string,
): Promise<{ zuordnung: Zuordnung | null; grund?: string; tabellen: number; fallback: boolean }> {
  const pool = getPool();
  const teile: Zuordnung[] = [];
  let hash = basisHash;
  let zeile = (await pool.query<{ id: string; ops: FileBatchOp[]; previews: OpPreview[]; committed_at: string }>(
    `SELECT id::text AS id, ops, previews, committed_at::text AS committed_at FROM file_batch_plans WHERE id = $1::bigint AND project = $2`,
    [planId, project],
  )).rows[0];
  const gesehen = new Set<string>();
  while (zeile && hash !== aktuellHash && !gesehen.has(zeile.id)) {
    gesehen.add(zeile.id);
    const splices = (Array.isArray(zeile.previews) ? zeile.previews : [])
      .filter((preview) => preview && preview.file_path === filePath && preview.zeilen)
      .map((preview) => preview.zeilen as ZeilenSplice);
    // move/copy AUF diese Datei steht nicht in ihren Spleissen -> keine exakte Tabelle.
    const ziel = (Array.isArray(zeile.ops) ? zeile.ops : []).some((op) => op.new_path === filePath);
    if (splices.length === 0 || ziel || !splices[0].nach) break;
    teile.push(spliceZuordnung(splices));
    hash = splices[0].nach;
    if (hash === aktuellHash) break;
    zeile = (await pool.query<{ id: string; ops: FileBatchOp[]; previews: OpPreview[]; committed_at: string }>(
      `SELECT id::text AS id, ops, previews, committed_at::text AS committed_at FROM file_batch_plans
        WHERE project = $1 AND status = 'committed' AND expected_hashes ->> $2 = $3
          AND committed_at >= $4::timestamptz AND id <> $5::bigint
        ORDER BY committed_at, id LIMIT 1`,
      [project, filePath, hash, zeile.committed_at, zeile.id],
    )).rows[0];
  }
  const tabellen = teile.length;
  if (hash === aktuellHash) return { zuordnung: verkette(teile), tabellen, fallback: false };
  const text = hash === EMPTY_CONTENT_HASH
    ? ''
    : (await pool.query<{ content: string }>(
        `SELECT content FROM file_versions
          WHERE project = $1 AND file_path = $2 AND content_hash = $3
          ORDER BY (batch_id = $4::bigint) DESC NULLS LAST, id DESC LIMIT 1`,
        [project, filePath, hash, planId],
      )).rows[0]?.content ?? null;
  if (text === null) {
    return { zuordnung: null, grund: 'ein Zwischenstand der Datei ist nicht mehr lesbar (file_versions)', tabellen, fallback: true };
  }
  teile.push(arrayZuordnung(zeilenZuordnung(text.split('\n'), aktuell)));
  return { zuordnung: verkette(teile), tabellen, fallback: true };
}

interface AbgelehnteSpaeteOp {
  index: number;
  file_path: string;
  action: FileBatchOpAction;
  zeilen: string;
  grund: string;
  aktueller_stand: { file_path: string; ab_zeile: number; zeilen: string[] };
  /** Ops des committeten Plans auf dieser Datei (plan_id, op_index, agent_id, Aufruf zum Ansehen). */
  aendernde_ops?: Array<{ plan_id: string; op_index: number; agent_id: string | null; action: FileBatchOpAction; ansehen: string }>;
}

/**
 * V2: Zeilen-Ops eines spaeten Beitrags beziehen sich auf die Basis des committeten Plans
 * (expected_hashes). Umgerechnet wird ueber die exakten Zeilentabellen der commits seitdem
 * (zuordnungSeitCommit) — ohne Obergrenze fuer die Groesse der Aenderung. Jede Zielzeile muss
 * unveraendert wiederzufinden sein, sonst wird die Op abgelehnt (mit Ausschnitt des aktuellen
 * Stands). Dateien, die der Plan nicht enthielt oder deren Stand gleich der Basis ist, bleiben
 * unberuehrt.
 */
async function spaeteZeilenOpsUmrechnen(
  project: string,
  planId: string,
  ops: FileBatchOp[],
): Promise<
  | { ok: true; ops: FileBatchOp[]; verschoben: number; messung: Array<{ file_path: string; ms: number; tabellen: number; fallback: boolean }> }
  | { ok: false; abgelehnt: AbgelehnteSpaeteOp[] }
> {
  const zeilenAktionen = new Set<FileBatchOpAction>(['replace_lines', 'insert_after', 'delete_lines']);
  const dateien = uniqueStrings(ops.filter((op) => zeilenAktionen.has(op.action)).map((op) => op.file_path));
  if (dateien.length === 0) return { ok: true, ops, verschoben: 0, messung: [] };
  const pool = getPool();
  const planZeile = (await pool.query<{ expected_hashes: Record<string, string>; ops: FileBatchOp[] }>(
    `SELECT expected_hashes, ops FROM file_batch_plans WHERE id = $1::bigint AND project = $2`,
    [planId, project],
  )).rows[0];
  const basisHashes = planZeile?.expected_hashes ?? {};
  // Welche Ops des committeten Plans die Datei geaendert haben — je mit Aufruf zum vollstaendigen Ansehen.
  const aendernde = (filePath: string) => (Array.isArray(planZeile?.ops) ? planZeile.ops : [])
    .map((op, opIndex) => ({ op, opIndex }))
    .filter(({ op }) => op.file_path === filePath || op.new_path === filePath)
    .map(({ op, opIndex }) => ({ plan_id: planId, op_index: opIndex, agent_id: op.agent_id ?? null, action: op.action, ansehen: opAnsehen(planId, opIndex) }));
  const zuordnung = new Map<string, { map: Zuordnung | null; aktuell: string[]; grund?: string }>();
  const messung: Array<{ file_path: string; ms: number; tabellen: number; fallback: boolean }> = [];
  for (const filePath of dateien) {
    const basisHash = basisHashes[filePath];
    if (!basisHash) continue;
    const aktuellText = (await getFileContentFromPg(project, filePath)) ?? '';
    const aktuellHash = contentHash(aktuellText);
    if (aktuellHash === basisHash) continue;
    const t0 = Date.now();
    const aktuell = aktuellText.split('\n');
    const kette = await zuordnungSeitCommit(project, planId, filePath, basisHash, aktuell, aktuellHash);
    messung.push({ file_path: filePath, ms: Date.now() - t0, tabellen: kette.tabellen, fallback: kette.fallback });
    zuordnung.set(filePath, kette.zuordnung
      ? { map: kette.zuordnung, aktuell }
      : { map: null, aktuell, grund: kette.grund ?? 'nicht umrechenbar' });
  }

  const abgelehnt: AbgelehnteSpaeteOp[] = [];
  let verschoben = 0;
  const neu = ops.map((op, index) => {
    if (!zeilenAktionen.has(op.action)) return op;
    const z = zuordnung.get(op.file_path);
    if (!z) return op;
    const lehneAb = (grund: string, basisZeile: number): FileBatchOp => {
      const ab = Math.max(1, (z.map ? z.map.ungefaehr(basisZeile) : basisZeile) - 3);
      abgelehnt.push({
        index,
        file_path: op.file_path,
        action: op.action,
        zeilen: op.action === 'insert_after' ? `nach ${op.after_line}` : `${op.line_start}-${op.line_end}`,
        grund,
        aktueller_stand: { file_path: op.file_path, ab_zeile: ab, zeilen: z.aktuell.slice(ab - 1, ab + 9) },
        aendernde_ops: aendernde(op.file_path),
      });
      return op;
    };
    const erste = op.action === 'insert_after' ? (op.after_line ?? 0) : (op.line_start ?? 0);
    if (!z.map) return lehneAb(z.grund ?? 'nicht umrechenbar', erste);
    const map = z.map;
    if (op.shift_mode === 'absolute' && ops.filter((o) => o.file_path === op.file_path && zeilenAktionen.has(o.action)).length > 1) {
      return lehneAb('shift_mode "absolute" mit mehreren Zeilen-Ops auf der Datei laesst sich nicht sicher umrechnen', erste);
    }
    if (op.action === 'insert_after') {
      const nach = op.after_line ?? 0;
      if (nach <= 0 || nach > map.basisZeilen) return op; // 0 = Dateianfang; ausserhalb meldet der Trockenlauf
      const ziel = map.zeile(nach);
      if (!ziel) return lehneAb(`Zeile ${nach} (nach der eingefuegt werden soll) wurde seit dem Stand vor dem commit geaendert oder entfernt`, nach);
      if (ziel !== nach) verschoben++;
      return { ...op, after_line: ziel };
    }
    const start = op.line_start ?? 0;
    const ende = op.line_end ?? 0;
    if (start < 1 || ende < start || ende > map.basisZeilen) return op;
    const zielStart = map.zeile(start);
    // Zusammenhaengend unveraendert: Start und Ende bilden sich ab und liegen gleich weit auseinander,
    // und keine Zeile dazwischen wurde geaendert (je Zeile O(Ops) — nur die Zielzeilen der Op).
    for (let i = start; i <= ende; i++) {
      const y = i === start ? zielStart : map.zeile(i);
      if (!y || y - zielStart !== i - start) {
        return lehneAb(`Zeile ${i} wurde seit dem Stand vor dem commit geaendert oder entfernt`, i);
      }
    }
    if (zielStart !== start) verschoben++;
    return { ...op, line_start: zielStart, line_end: zielStart + (ende - start) };
  });
  return abgelehnt.length > 0 ? { ok: false, abgelehnt } : { ok: true, ops: neu, verschoben, messung };
}

/**
 * V1: Ein Nachzuegler hat nach dem commit einen Folgeplan eroeffnet (oder ist einem offenen
 * gemeinsamen Plan beigetreten). Die anderen Wartenden des committeten Plans, deren Beitrag
 * noch fehlt, erfahren das per PLAN_FOLLOWUP — sonst wuesste keiner vom neuen Ziel. Best effort:
 * der Beitrag selbst ist schon gespeichert.
 */
async function notifyFollowUp(project: string, committedPlanId: string, caller: string, folgeplanId: string): Promise<void> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const waits = await client.query<CoeditWaitRow>(
      `${COEDIT_WAIT_SELECT}
        WHERE project = $1 AND primary_plan_id = $2::bigint AND waiting_agent IS NOT NULL
          AND NOT (${caller ? fileCallerSql('waiting_agent','waiting_identity_id','$3') : '$3::text IS NOT NULL'}) AND status IN ('waiting', 'linked', 'ready', 'no_changes')
        ORDER BY waiting_agent, wait_token`,
      [project, committedPlanId, caller],
    );
    const empfaenger = waits.rows
      .map((wait) => ({ agent: eventAgent(wait.waiting_agent,wait.waiting_identity_id), fehlend: remainingWaitFiles(wait) }))
      .filter((eintrag) => eintrag.fehlend.length > 0)
      .map((eintrag) => ({
        agent: eintrag.agent,
        payload: {
          folgeplan_id: folgeplanId,
          folgeplan_von: caller,
          offene_dateien: eintrag.fehlend,
          hinweis: `Plan ${committedPlanId} ist committed; ${caller} macht in Plan ${folgeplanId} weiter. Dein fehlender Beitrag: coedit_add mit plan_id ${committedPlanId} fuehrt automatisch dorthin (Zeilen werden umgerechnet).`,
        },
      }));
    await emitPlanFolgeEvents(client, {
      project, planId: committedPlanId, typ: 'PLAN_FOLLOWUP', actor: caller, empfaenger,
      dedupe: folgeplanId, grund: `Folgeplan ${folgeplanId} zu Plan ${committedPlanId}`, quittiereFuer: [],
    });
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[Synapse] PLAN_FOLLOWUP fehlgeschlagen (best effort):', error instanceof Error ? error.message : error);
  } finally {
    client.release();
  }
}

/**
 * Spaeter Beitrag zu einem schon committeten gemeinsamen Plan: die Ops werden als
 * Folgeplan des Beitragenden auf den AKTUELLEN Dateistand geplant (planBatch). Liegt
 * auf den Pfaden schon ein anderer offener gemeinsamer Plan, fuehrt planBatch dorthin, und
 * der Beitrag wird dort gleich angehaengt (coedit_add mit denselben Ops) — ein Ziel, kein
 * zweiter Plan, kein zweiter Aufruf noetig.
 *
 * V2 (29.09.2026): Zeilen-Ops eines coedit_add beziehen sich auf den Stand VOR dem commit
 * (Basis des Plans). Sie werden vorher umgerechnet (spaeteZeilenOpsUmrechnen); trifft eine Op
 * Zeilen, die sich seitdem geaendert haben, wird der Beitrag klar abgelehnt — nichts geaendert,
 * mit dem aktuellen Stand der Stelle. Anker prueft danach der Trockenlauf gegen den aktuellen
 * Stand. Vorher lief die Op unveraendert auf den neuen Stand: ohne Anker traf sie falsche Zeilen.
 */
async function followUpForLateContribution(
  args: { project: string; plan_id: string; ops: FileBatchOp[] },
  caller: string,
  committedOwner: string | null,
  committedIdentityId?: string | null,
): Promise<CoeditAddResult> {
  const umgerechnet = await spaeteZeilenOpsUmrechnen(args.project, args.plan_id, args.ops.map(withoutCoeditMetadata));
  if (!umgerechnet.ok) {
    return {
      success: false,
      error: 'late_line_ops_unmappable',
      follow_up: false,
      committed_plan_id: args.plan_id,
      plan_id: args.plan_id,
      appended_ops: 0,
      already_consumed_ops: 0,
      abgelehnte_ops: umgerechnet.abgelehnt,
      aktueller_stand: umgerechnet.abgelehnt.map((eintrag) => eintrag.aktueller_stand),
      message: `Plan ${args.plan_id} ist schon committed; ${umgerechnet.abgelehnt.length} Zeilen-Op(s) deines Beitrags beziehen sich auf Zeilen, `
        + `die sich seitdem geaendert haben: ${umgerechnet.abgelehnt.map((eintrag) => `Op ${eintrag.index} (${eintrag.action} ${eintrag.file_path} ${eintrag.zeilen}): ${eintrag.grund}`).join('; ')}. `
        + 'Nichts geaendert, keine falsche Zeile getroffen. aktueller_stand zeigt die Stelle jetzt — neu lesen und neu planen.',
    };
  }
  const ops = umgerechnet.ops;
  // Leere Traegerplaene des Nachzueglers (alles lag im Wait auf den jetzt committeten
  // Plan) schliessen — die Ops wandern in den Folgeplan, sonst blieben sie ewig offen.
  await getPool().query(
    `UPDATE file_batch_plans SET status = 'cancelled', reason = CONCAT_WS(' ', reason, $5::text)
      WHERE status = 'open' AND jsonb_array_length(ops) = 0
        AND id IN (
          SELECT source_plan_id FROM file_batch_waits
           WHERE project = $1 AND ${fileCallerSql('waiting_agent','waiting_identity_id','$2')}
             AND (primary_plan_id = $3::bigint OR (primary_plan_id IS NULL AND ${fileAgentSql('primary_agent','primary_identity_id','$4',committedIdentityId)}))
        )`,
    [args.project, caller, args.plan_id, committedOwner, `[Traegerplan geschlossen: Beitrag nach commit von Plan ${args.plan_id} in Folgeplan]`],
  );
  try {
    const result = await planBatch({ project: args.project, agent_id: caller, ops });
    const waits = result.coedit_waits ?? [];
    // Ziel steht fest -> gleich beitragen (dieselben Ops, die planBatch im Wait abgelegt hat).
    const beigetragen: Array<{ plan_id: string; appended_ops: number; success: boolean; message?: string }> = [];
    for (const wait of waits) {
      if (!wait.target_plan_id) continue;
      const geteilt = new Set(wait.shared_files);
      const waitOps = ops.filter((op) => touchedPaths(op).some((filePath) => geteilt.has(filePath)));
      if (waitOps.length === 0) continue;
      const beitrag = await addCoeditContribution({
        project: args.project, plan_id: wait.target_plan_id, agent_id: caller, ops: waitOps, wait_token: wait.wait_token,
      }).catch((error: unknown) => ({ success: false, plan_id: wait.target_plan_id as string, appended_ops: 0, message: error instanceof Error ? error.message : String(error) }));
      beigetragen.push({
        plan_id: String(beitrag.plan_id), appended_ops: beitrag.appended_ops, success: beitrag.success,
        ...(beitrag.success ? {} : { message: String(beitrag.message) }),
      });
    }
    const folgeplanId = result.total_ops > 0
      ? result.plan_id
      : (beigetragen.find((eintrag) => eintrag.success)?.plan_id ?? waits.find((wait) => wait.target_plan_id)?.target_plan_id ?? result.plan_id);
    await notifyFollowUp(args.project, args.plan_id, caller, folgeplanId);
    const alleBeigetragen = waits.length > 0 && waits.every((wait) => beigetragen.some((eintrag) => eintrag.success && eintrag.plan_id === wait.target_plan_id));
    return {
      success: true,
      follow_up: true,
      committed_plan_id: args.plan_id,
      plan_id: folgeplanId,
      appended_ops: 0,
      already_consumed_ops: 0,
      total_plan_ops: result.total_ops,
      ...(umgerechnet.verschoben > 0 ? { umgerechnete_zeilen_ops: umgerechnet.verschoben } : {}),
      ...(umgerechnet.messung.length > 0 ? { umrechnung: umgerechnet.messung } : {}),
      ...(waits.length > 0 ? { coedit_waits: waits } : {}),
      ...(beigetragen.length > 0 ? { beigetragen_in: beigetragen } : {}),
      message: waits.length === 0
        ? `Plan ${args.plan_id} ist schon committed. Deine Ops liegen im Folgeplan ${result.plan_id} (neue ID, aktueller Dateistand${umgerechnet.verschoben > 0 ? `, ${umgerechnet.verschoben} Zeilen-Op(s) umgerechnet` : ''}) — commit oder weitere Beitraege dort.`
        : alleBeigetragen
          ? `Plan ${args.plan_id} ist schon committed. Auf den Pfaden lag schon ein offener gemeinsamer Plan: dein Beitrag ist dort angehaengt (beigetragen_in)${result.total_ops > 0 ? `, der Rest liegt im Folgeplan ${result.plan_id}` : ''}.`
          : `Plan ${args.plan_id} ist schon committed. Deine Ops sind neu geplant; auf den Pfaden liegt ein gemeinsamer Plan — coedit_add dort (coedit_waits[].target_plan_id).`,
    };
  } catch (error) {
    const failed = planFailureResponse(error);
    if (typeof failed.plan_id !== 'string') throw error;
    return {
      ...failed,
      success: false,
      follow_up: true,
      committed_plan_id: args.plan_id,
      plan_id: failed.plan_id,
      appended_ops: 0,
      already_consumed_ops: 0,
      message: `Plan ${args.plan_id} ist schon committed; der Folgeplan ${failed.plan_id} ist ein Entwurf: ${String(failed.message)}`,
    };
  }
}

/**
 * Runde 3 (Befund 46ccab5b-3): WELCHE Op macht einen Beitrag unanwendbar? Die Ops laufen in
 * Anwende-Reihenfolge; nach jeder, die dieselbe Datei beruehrt, wird geprobt, ob die gescheiterte Op
 * noch passt — die erste, nach der sie scheitert, ist der Verursacher (Index in ops). -1: sie
 * scheitert schon allein gegen die Basis; null: nicht bestimmbar. Nur im Fehlerfall.
 */
function findeVerursacher(ops: FileBatchOp[], fehlIndex: number, baselines: Map<string, string>): number | null {
  const fehlOp = ops[fehlIndex];
  if (!fehlOp) return null;
  let reihenfolge: Array<{ op: FileBatchOp; originalIndex: number }>;
  try { reihenfolge = prepareOpsForApply(ops); } catch { return null; }
  const buffers = new Map<string, PreparedFile>();
  for (const [filePath, content] of baselines) buffers.set(filePath, new PreparedFile(content));
  const fehlPfade = touchedPaths(fehlOp);
  const passt = (): boolean => {
    const probe = new Map<string, PreparedFile>();
    for (const filePath of fehlPfade) {
      const buf = buffers.get(filePath);
      probe.set(filePath, new PreparedFile(buf && !buf.deleted ? buf.finalContent : ''));
    }
    try { applyOpInMemory(probe, fehlOp, true); return true; } catch { return false; }
  };
  if (!passt()) return -1;
  const gesehen = new Set<string>();
  for (const { op, originalIndex } of reihenfolge) {
    if (originalIndex === fehlIndex) break;
    const first = !gesehen.has(op.file_path);
    gesehen.add(op.file_path);
    try { applyOpInMemory(buffers, op, first); } catch { continue; }
    if (touchedPaths(op).some((filePath) => fehlPfade.includes(filePath)) && !passt()) return originalIndex;
  }
  return null;
}

async function addCoeditContributionKern(args: {
  project: string;
  plan_id: string;
  agent_id?: string;
  ops: FileBatchOp[];
  /** Optional: genau diesen Wait verwenden (Befund 875d6a8c). */
  wait_token?: string;
  /**
   * Runde 3 (Befund 46ccab5b-4): die zurueckgestellte Op mit diesem coedit_source_op_index durch
   * ops[0] ERSETZEN und beitragen (z. B. nach contribution_failed). Nur eine Op, dieselben Dateien.
   */
  op_index?: number;
}): Promise<CoeditAddResult> {
  const caller = resolveAgentId(args.agent_id);
  if (!caller) throw new Error("agent_id ist fuer coedit_add erforderlich");
  if (!Array.isArray(args.ops) || args.ops.length === 0) throw new Error("ops[] darf nicht leer sein");
  if (args.ops.length > MAX_OPS_JE_AUFRUF) throw new Error(`ops[] maximal ${MAX_OPS_JE_AUFRUF} Eintraege`);
  // P15-T36: Co-Edit-Beitraege laufen nicht ueber den planBatch-Pre-Flight -> hier dieselbe Pfadpruefung.
  args = { ...args, ops: await normalisiereOps(args.project, await Promise.all((await (await import('./regex-glob.js')).expandiereMusterOps(args.project, args.ops)).map(async (op) => op.task_id !== undefined ? { ...op, task_id: await resolveProjectTaskId(args.project, op.task_id) } : op))) };

  // Perf (User-Auftrag 29.09.2026): Die Dateien, die der Beitrag beruehrt, werden VOR der
  // Transaktion geladen und gehasht — ohne Plan-/Wait-Sperren. Unter der Sperre wird nur noch
  // billig per content_hash geprueft, ob sie inzwischen anders sind (dann Nachladen). Dieselben
  // Texte dienen danach der Overlap-Warnung; nichts wird zweimal aus PG geladen.
  const dateiCache = new Map<string, { content: string; hash: string }>();
  const ladeDatei = async (filePath: string) => {
    let entry = dateiCache.get(filePath);
    if (!entry) {
      const content = (await getFileContentFromPg(args.project, filePath)) ?? "";
      entry = { content, hash: contentHash(content) };
      dateiCache.set(filePath, entry);
    }
    return entry;
  };
  for (const filePath of uniqueStrings(args.ops.flatMap(touchedPaths))) await ladeDatei(filePath);

  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const planRes = await client.query<FileBatchPlanRow>(
      `SELECT id::text AS id, project, owner_agent_id, owner_identity_id, committed_by_identity_id, cancelled_by_identity_id, ops, expected_hashes, previews,
              status, open_for_coedit, notify_channel, reason,
              expires_at::text AS expires_at, created_at::text AS created_at,
              committed_at::text AS committed_at
         FROM file_batch_plans
        WHERE id = $1::bigint AND project = $2
        FOR UPDATE`,
      [args.plan_id, args.project],
    );
    const plan = planRes.rows[0];
    if(plan) pruefePlanBezug(plan);
    if (!plan) throw new Error(`Plan ${args.plan_id} nicht gefunden`);
    if (plan.status === "committed") {
      // Zu spaet fuer diesen Plan — kein Fehler: der Beitrag landet automatisch in einem
      // Folgeplan auf den aktuellen Dateistand. Die Plan-Zeile war waehrend des commits
      // gesperrt, dieser Aufruf hat gewartet und sieht jetzt 'committed'.
      await client.query("ROLLBACK");
      return await followUpForLateContribution(args, caller, plan.owner_agent_id, plan.owner_identity_id);
    }
    if (plan.status !== "open") throw new Error(`Plan ${args.plan_id} ist nicht offen (Status: ${plan.status})`);
    // P22-T264 (34569 a): ausdruecklicher Beitritt zu einem belegten Web-Editor-User-Plan ohne vorherigen Wait - derselbe Weg wie
    // plan_update-Anhaengen (updatePlanInPlace: Trockenlauf, Ueberlappung, Drift). Der Wait-Weg fuer Agentenplaene bleibt unveraendert.
    if (await istEditorUserPlan(args.plan_id)) {
      await client.query("ROLLBACK");
      const angehaengt = await updatePlanInPlace({ project: args.project, plan_id: args.plan_id, ops: args.ops }, caller);
      return {
        success: true, plan_id: angehaengt.plan_id, appended_ops: args.ops.length, already_consumed_ops: 0, total_plan_ops: angehaengt.total_ops,
        message: `${args.ops.length} Op(s) an den Web-Editor-User-Plan ${angehaengt.plan_id} angehaengt (Beitritt ohne Wait). Korrigieren: files(plan_update, op_index); committen: files(commit).`,
      };
    }
    // P22-T199 (E2): bei Schalter coedit_ohne_gate EIN sperren gescheiterte Ops niemanden; ein Beitrag wird angenommen und
    // danach bewertet (gueltig | fehlerhaft | konflikt), statt mit contribution_failed abgelehnt zu werden.
    const ohneGate = await coeditOhneGate(args.project);
    if (!ohneGate && failedOpsOf(plan.previews).length > 0) {
      throw new Error(`Plan ${args.plan_id} enthaelt gescheiterte Ops — erst plan_update durch den Owner`);
    }
    if (!plan.open_for_coedit) throw new Error(`Plan ${args.plan_id} ist nicht fuer Co-Edit geoeffnet`);
    if (!plan.owner_agent_id) throw new Error(`Plan ${args.plan_id} hat keinen primaeren owner_agent_id`);

    const directWaits = await client.query<CoeditWaitRow>(
      `${COEDIT_WAIT_SELECT}
        WHERE project = $1 AND ${fileCallerSql('waiting_agent','waiting_identity_id','$2')}
          -- Befund 875d6a8c: geschlossene Waits zaehlen nie; optional genau ein Wait per Token.
          AND status <> 'closed'
          AND ($5::uuid IS NULL OR wait_token = $5::uuid)
          -- Befund 693bbf48: nach einer Owner-Uebergabe zaehlt auch der an diesen Plan gebundene Wait.
          AND (${fileAgentSql('primary_agent','primary_identity_id','$3',plan.owner_identity_id)} OR primary_plan_id = $4::bigint)
          -- Ein wartender oder gebundener Wait bleibt fuer Beitraege gueltig, auch wenn die
          -- Reservierung des Owners (und damit expires_at) abgelaufen ist: der Plan laeuft
          -- nicht ab, also darf der Weg hinein es auch nicht (28.09.2026).
          AND (expires_at > NOW() OR status IN ('waiting', 'linked'))
          AND (primary_plan_id IS NULL OR primary_plan_id = $4::bigint)
        ORDER BY source_plan_id, wait_token`,
      // Bewusst OHNE FOR UPDATE (Stresstest 875d6a8c): gesperrt wird nur in der geordneten
      // Geschwister-Abfrage unten, die diese Waits mit umfasst. Vorher sperrte ein Agent, der
      // parallel in zwei Plaene beitrug, hier zuerst "seinen" Wait und danach die Geschwister
      // — zwei solche Aufrufe griffen dieselben Zeilen in umgekehrter Reihenfolge: Deadlock.
      [args.project, caller, plan.owner_agent_id, args.plan_id, args.wait_token ?? null],
    );
    if (directWaits.rows.length === 0) {
      throw new Error(fileCallerKey(plan.project, caller) === ownerAgentKey(plan)
        ? `Du bist Owner von Plan ${args.plan_id}: eigene Ops per plan_update aendern, kein coedit_add/coedit_ready noetig. plan_update nutzt den Plan-Op-Index aus plan_status.`
        : `Kein aktiver Wait von ${caller} fuer Primaeragent ${plan.owner_agent_id}. Erst files(plan) mit den Ops; dann coedit_waits[].target_plan_id und wait_token der Rueckgabe verwenden.`);
    }

    const sourcePlanIds = uniqueStrings(directWaits.rows.map((wait) => wait.source_plan_id));
    const siblingWaits = await client.query<CoeditWaitRow>(
      `${COEDIT_WAIT_SELECT}
        WHERE project = $1 AND ${fileCallerSql('waiting_agent','waiting_identity_id','$2')}
          AND source_plan_id = ANY($3::bigint[])
          AND status <> 'closed'
          AND (expires_at > NOW() OR status IN ('waiting', 'linked'))
        ORDER BY source_plan_id, wait_token
        FOR UPDATE`,
      [args.project, caller, sourcePlanIds],
    );
    // Befund 875d6a8c (HAUPTBUG): KEIN Pauschalabbruch mehr, nur weil ein Geschwister-Wait
    // desselben Traegers schon an einen ANDEREN Plan gebunden ist. Ein Agent traegt parallel
    // in beliebig viele gemeinsame Plaene bei; abgelehnt wird nur eine Op, die selbst schon
    // anderswo gebunden ist (Pruefung je Op unten).

    type SourceOp = {
      key: string;
      sourcePlanId: string;
      sourceIndex: number;
      op: FileBatchOp;
      waits: CoeditWaitRow[];
      consumed: boolean;
    };
    const sourceOps = new Map<string, SourceOp>();
    for (const wait of siblingWaits.rows) {
      wait.deferred_op_indexes.forEach((sourceIndex, position) => {
        const key = `${wait.source_plan_id}:${sourceIndex}`;
        const existing = sourceOps.get(key);
        if (existing) {
          existing.waits.push(wait);
          existing.consumed ||= wait.consumed_deferred_op_indexes.includes(sourceIndex);
          return;
        }
        const op = wait.deferred_ops[position];
        if (!op) throw new Error(`Wait ${wait.wait_token}: deferred_op_indexes und deferred_ops sind inkonsistent`);
        sourceOps.set(key, {
          key, sourcePlanId: wait.source_plan_id, sourceIndex, op, waits: [wait],
          consumed: wait.consumed_deferred_op_indexes.includes(sourceIndex),
        });
      });
    }

    const selected = new Set<string>();
    const additions: FileBatchOp[] = [];
    const planExpectedHashes = { ...plan.expected_hashes };
    let alreadyConsumedOps = 0;
    const allSources = [...sourceOps.values()];

    // Runde 3 (Befund 46ccab5b-4): op_index = coedit_source_op_index ersetzt genau diese zurueckgestellte
    // Op durch ops[0] (z. B. nach contribution_failed). Sonst bleibt es beim exakten Abgleich.
    const ersetzt = new Map<string, FileBatchOp>();
    if (args.op_index !== undefined && args.op_index !== null) {
      if (args.ops.length !== 1) throw new Error('coedit_add mit op_index ersetzt genau EINE zurueckgestellte Op — ops[] muss genau 1 Op enthalten');
      const kandidaten = allSources.filter((entry) => entry.sourceIndex === Number(args.op_index));
      const offen = kandidaten.filter((entry) => !entry.consumed);
      if (offen.length === 0) {
        throw new Error(kandidaten.length > 0
          ? `Zurueckgestellte Op ${args.op_index} ist schon beigetragen — die Op im Plan aendert plan_update (op_index der Plan-Op).`
          : `Keine zurueckgestellte Op mit coedit_source_op_index ${args.op_index} in deinen Waits fuer Plan ${args.plan_id}.`);
      }
      if (offen.length > 1) throw new Error(`coedit_source_op_index ${args.op_index} ist mehrdeutig (${offen.map((entry) => entry.key).join(', ')}) — wait_token mitgeben.`);
      const neu = withoutCoeditMetadata(args.ops[0]);
      if (uniqueStrings(touchedPaths(neu)).sort().join('\n') !== uniqueStrings(touchedPaths(offen[0].op)).sort().join('\n')) {
        throw new Error(`Die Ersatz-Op muss dieselben Dateien beruehren wie die zurueckgestellte (${touchedPaths(offen[0].op).join(', ')}) — sonst neu planen.`);
      }
      ersetzt.set(offen[0].key, neu);
      offen[0].op = neu;
    }

    for (const rawOp of args.ops) {
      const cleanOp = withoutCoeditMetadata(rawOp);
      const wantedKey = coeditOpKey(cleanOp);
      const source = allSources.find((entry) => !entry.consumed && !selected.has(entry.key) && coeditOpKey(entry.op) === wantedKey);
      if (!source) {
        const consumed = allSources.find((entry) => entry.consumed && coeditOpKey(entry.op) === wantedKey);
        if (consumed) {
          alreadyConsumedOps++;
          continue;
        }
        throw new Error(
          `coedit_add Op ${cleanOp.action} auf ${cleanOp.file_path} gehoert zu keinem offenen deferred source-op.`
          + describeOpMismatch(cleanOp, allSources.filter((entry) => !entry.consumed && !selected.has(entry.key)).map((entry) => entry.op))
          + ' task_id gehoert zur geplanten Op (normalisierte Task-UUID unveraendert mitgeben). Zum Korrigieren: coedit_add mit genau einer Op, wait_token und op_index = deferred_op_index/coedit_source_op_index aus dem Traeger; NICHT der Zielplan-Op-Index.',
        );
      }
      const elsewhere = source.waits.find((wait) => wait.primary_plan_id && wait.primary_plan_id !== args.plan_id);
      if (elsewhere) {
        throw new Error(`Deferred Op ${source.key} (${cleanOp.action} auf ${cleanOp.file_path}) ist ueber Wait ${elsewhere.wait_token} schon an Plan ${elsewhere.primary_plan_id} gebunden — dort beitragen`);
      }
      if (!source.waits.some((wait) => primaryAgentKey(wait) === ownerAgentKey(plan) || wait.primary_plan_id === args.plan_id)) {
        throw new Error(`Deferred Op ${source.key} gehoert nicht zum Owner ${plan.owner_agent_id}`);
      }

      const paths = touchedPaths(cleanOp);
      // Nur Pfade eines ANDEREN Primaers duerfen nicht in diesen Plan wandern. Dateien, die der
      // Owner dieses Plans selbst reserviert hat, erweitern den Plan (Stresstest acc82f49).
      const sharedPaths = uniqueStrings(source.waits
        .filter((wait) => primaryAgentKey(wait) !== ownerAgentKey(plan) && wait.primary_plan_id !== args.plan_id)
        .flatMap((wait) => wait.shared_files));
      const missingSharedPaths = paths.filter((filePath) => sharedPaths.includes(filePath) && !(filePath in planExpectedHashes));
      if (missingSharedPaths.length > 0) {
        await client.query("ROLLBACK");
        return {
          success: false,
          plan_id: args.plan_id,
          appended_ops: 0,
          already_consumed_ops: alreadyConsumedOps,
          error: "multi_primary_plan_scope",
          conflict_files: missingSharedPaths,
          message: `Die deduplizierte Op ${source.key} beruehrt Shared-Pfade ausserhalb des Zielplans. Keine Mutation.`,
        };
      }
      for (const filePath of paths) {
        if (filePath in planExpectedHashes) continue;
        planExpectedHashes[filePath] = (await ladeDatei(filePath)).hash;
      }

      selected.add(source.key);
      additions.push({
        ...cleanOp,
        agent_id: caller,
        ...(aktuelleAgentIdentityId(args.project,caller) ? {author_identity_id:aktuelleAgentIdentityId(args.project,caller)!} : {}),
        coedit_source_plan_id: source.sourcePlanId,
        coedit_source_op_index: source.sourceIndex,
      });
    }

    // Befund acc82f49 (6): ein Beitrag, der ZUSAMMEN mit dem Plan nicht anwendbar ist (z. B.
    // search_replace, dessen Suchtext durch eine Op des Plans mehrdeutig wird), wird hier
    // abgelehnt — nichts geaendert. Vorher wurde er angenommen und machte den gemeinsamen Plan
    // beim commit terminal conflict, fuer alle, bis sein Autor ihn zurueckzog.
    //
    // Perf: geprueft werden NUR die Dateien, die der Beitrag beruehrt (plus per move/copy damit
    // verbundene) und nur die Plan-Ops auf diesen Dateien — Ops anderer Dateien beeinflussen das
    // Ergebnis nicht. Was UNTER der Sperre bleiben muss: der gemeinsame Trockenlauf gegen die
    // endgueltige Op-Liste des Plans. Ausserhalb koennten zwei gleichzeitige Beitraege je fuer
    // sich passen und zusammen scheitern (die Plan-Zeile ist gesperrt, coedit_adds laufen nach-
    // einander). Nur das Laden der Texte liegt davor; hier wird es per content_hash abgesichert.
    let pruefDateien = new Set<string>();
    let pruefPlanIdx: number[] = [];
    if (additions.length > 0) {
      pruefDateien = verbundeneDateien(additions.flatMap(touchedPaths), [...plan.ops, ...additions]);
      pruefPlanIdx = plan.ops
        .map((op, index) => ({ op, index }))
        .filter(({ op }) => touchedPaths(op).some((filePath) => pruefDateien.has(filePath)))
        .map(({ index }) => index);
      const aktuell = await client.query<{ file_path: string; content_hash: string }>(
        `SELECT file_path, content_hash FROM code_files
          WHERE project = $1 AND file_path = ANY($2::text[]) AND deleted_at IS NULL`,
        [args.project, [...pruefDateien]],
      );
      const aktuellerHash = new Map(aktuell.rows.map((row) => [row.file_path, row.content_hash] as const));
      for (const filePath of pruefDateien) {
        if (dateiCache.get(filePath)?.hash !== (aktuellerHash.get(filePath) ?? EMPTY_CONTENT_HASH)) {
          dateiCache.delete(filePath);
        }
        const entry = await ladeDatei(filePath);
        // Von DIESEM Beitrag neu aufgenommene Datei: Basis ist der jetzt gueltige Stand.
        if (filePath in planExpectedHashes && !(filePath in plan.expected_hashes)) planExpectedHashes[filePath] = entry.hash;
      }
      const baselines = new Map<string, string>();
      let basisStimmt = true;
      for (const filePath of pruefDateien) {
        const entry = dateiCache.get(filePath)!;
        if (filePath in planExpectedHashes && entry.hash !== planExpectedHashes[filePath]) { basisStimmt = false; break; }
        baselines.set(filePath, entry.content);
      }
      if (basisStimmt) {
        const subsetHashes = Object.fromEntries(
          [...pruefDateien].map((filePath) => [filePath, planExpectedHashes[filePath] ?? dateiCache.get(filePath)!.hash]),
        );
        const combined = buildCombinedCoeditPreview(
          { ...plan, ops: [...pruefPlanIdx.map((index) => plan.ops[index]), ...additions], expected_hashes: subsetHashes },
          baselines,
        );
        if (!ohneGate && !combined.ok && combined.conflict.left_op_index >= pruefPlanIdx.length) {
          await client.query("ROLLBACK");
          const index = combined.conflict.left_op_index - pruefPlanIdx.length;
          const bad = additions[index];
          // Runde 3 (Befund 46ccab5b-3/4): combined zaehlt nur die geprueften Ops (Teilmenge) — die Meldung
          // nennt jetzt die GLOBALE op_index und den Autor der Op, nach der der Beitrag scheitert, samt
          // Abruf-Aufruf, und den fertigen Aufruf, mit dem der Beitragende seine Op anpasst.
          const teilOps = [...pruefPlanIdx.map((planIndex) => plan.ops[planIndex]), ...additions];
          const ursache = findeVerursacher(teilOps, combined.conflict.left_op_index, baselines);
          const ursacheOp = ursache !== null && ursache >= 0 ? teilOps[ursache] : null;
          const grund = combined.conflict.message.replace(/^Gemeinsamer Re-Apply von Op \d+ fehlgeschlagen: /, "");
          const verursacher = ursacheOp && ursache !== null && ursache < pruefPlanIdx.length
            ? {
                plan_id: args.plan_id, op_index: pruefPlanIdx[ursache], agent_id: ursacheOp.agent_id ?? plan.owner_agent_id,
                action: ursacheOp.action, file_path: ursacheOp.file_path, ansehen: opAnsehen(args.plan_id, pruefPlanIdx[ursache]),
              }
            : ursacheOp && ursache !== null
              ? { eigene_op: ursache - pruefPlanIdx.length, agent_id: caller, action: ursacheOp.action, file_path: ursacheOp.file_path }
              : null;
          const wer = verursacher && "op_index" in verursacher
            ? `Sie scheitert erst nach Op ${verursacher.op_index} von ${verursacher.agent_id} (${verursacher.action} auf ${verursacher.file_path}) — vollstaendig: ${verursacher.ansehen}.`
            : verursacher
              ? `Sie scheitert nach deiner eigenen Op ${verursacher.eigene_op} dieses Aufrufs.`
              : ursache === -1 ? "Sie scheitert schon allein gegen den aktuellen Dateistand." : "Die verursachende Op liess sich nicht eindeutig bestimmen (ops_auf_datei).";
          const quelle = bad ? sourceOps.get(`${bad.coedit_source_plan_id}:${bad.coedit_source_op_index}`) : undefined;
          const anpassen = bad && bad.coedit_source_op_index !== undefined
            ? `files(action:'coedit_add', plan_id:'${args.plan_id}', agent_id:'${caller}', op_index:${bad.coedit_source_op_index}${quelle?.waits[0] ? `, wait_token:'${quelle.waits[0].wait_token}'` : ""}, ops:[<geaenderte Op>])`
            : undefined;
          return {
            success: false,
            plan_id: args.plan_id,
            appended_ops: 0,
            already_consumed_ops: alreadyConsumedOps,
            error: "contribution_failed",
            failed_ops: [{
              index, file_path: bad?.file_path, action: bad?.action, error: grund,
              ...(bad?.coedit_source_op_index !== undefined ? { coedit_source_plan_id: bad.coedit_source_plan_id, coedit_source_op_index: bad.coedit_source_op_index } : {}),
            }],
            ...(verursacher ? { verursacher } : {}),
            ...(anpassen ? { anpassen } : {}),
            // Die Ops des Plans auf dieser Datei — je mit Aufruf, der sie vollstaendig liefert.
            ops_auf_datei: plan.ops
              .map((op, opIndex) => ({ op, opIndex }))
              .filter(({ op }) => op.file_path === bad?.file_path || op.new_path === bad?.file_path)
              .map(({ op, opIndex }) => ({ op_index: opIndex, agent_id: op.agent_id ?? plan.owner_agent_id, action: op.action, ansehen: opAnsehen(args.plan_id, opIndex) })),
            message: `Beitrag abgelehnt, nichts geaendert: deine Op ${bad?.action ?? "?"} auf ${bad?.file_path ?? "?"} ist zusammen mit Plan ${args.plan_id} nicht anwendbar (${grund}). ${wer} `
              + `Der gemeinsame Plan bleibt unberuehrt — Op anpassen und mit op_index (= coedit_source_op_index) erneut beitragen${anpassen ? `: ${anpassen}` : ""}.`,
          };
        }
      }
    }
    if (additions.length > 0) {
      await client.query(
        `UPDATE file_batch_plans
            SET ops = $2::jsonb, expected_hashes = $3::jsonb
          WHERE id = $1::bigint`,
        [args.plan_id, JSON.stringify([...plan.ops, ...additions]), JSON.stringify(planExpectedHashes)],
      );
    }

    for (const sourceKey of selected) {
      const source = sourceOps.get(sourceKey)!;
      const paths = touchedPaths(source.op);
      // Runde 3: eine per op_index ersetzte Op steht danach auch im Wait (Nachvollziehbarkeit, Dedup).
      const neueOp = ersetzt.get(sourceKey);
      for (const wait of neueOp ? source.waits : []) {
        const position = wait.deferred_op_indexes.indexOf(source.sourceIndex);
        if (position < 0) continue;
        await client.query(
          `UPDATE file_batch_waits SET deferred_ops = jsonb_set(deferred_ops, ARRAY[$2::text], $3::jsonb), updated_at = NOW()
            WHERE wait_token = $1::uuid`,
          [wait.wait_token, String(position), JSON.stringify(neueOp)],
        );
      }
      for (const wait of source.waits) {
        const contributionFiles = paths.filter((filePath) => wait.shared_files.includes(filePath));
        await client.query(
          `UPDATE file_batch_waits
              SET primary_plan_id = $2::bigint,
                  status = CASE WHEN status IN ('waiting', 'conflict') THEN 'linked' ELSE status END,
                  contributed_files = ARRAY(
                    SELECT DISTINCT value FROM unnest(contributed_files || $3::text[]) AS valueset(value)
                  ),
                  consumed_deferred_op_indexes = ARRAY(
                    SELECT DISTINCT value FROM unnest(consumed_deferred_op_indexes || $4::integer[]) AS valueset(value)
                  ),
                  updated_at = NOW()
            WHERE wait_token = $1::uuid`,
          [wait.wait_token, args.plan_id, contributionFiles, [source.sourceIndex]],
        );
      }
    }

    await client.query("COMMIT"); notifyPlanChange();
    // Befund 6: fruehe, nicht blockierende Overlap-Warnung mit derselben Erkennung
    // wie commit (detectCrossAgentConflicts). Best effort gegen den aktuellen Stand;
    // verbindlich bleibt die Pruefung im commit.
    let overlapWarnings: CoeditConflictDetail[] = [];
    let insertNotes: CoeditInsertNote[] = [];
    if (additions.length > 0) {
      try {
        // Perf: dieselben Texte und nur die Ops der betroffenen Dateien — keine zweite PG-Ladung.
        const subsetOps = [...pruefPlanIdx.map((index) => plan.ops[index]), ...additions];
        const baselines = new Map([...pruefDateien].map((filePath) => [filePath, dateiCache.get(filePath)?.content ?? ""] as const));
        const vollIndex = (index: number) => (index < pruefPlanIdx.length ? pruefPlanIdx[index] : plan.ops.length + (index - pruefPlanIdx.length));
        const notes: CoeditInsertNote[] = [];
        overlapWarnings = detectCrossAgentConflicts(subsetOps, baselines, notes)
          .filter((conflict) => conflict.left_op_index >= pruefPlanIdx.length || conflict.right_op_index >= pruefPlanIdx.length)
          .map((conflict) => {
            const left = vollIndex(conflict.left_op_index);
            const right = vollIndex(conflict.right_op_index);
            return {
              ...conflict,
              left_op_index: left,
              right_op_index: right,
              ...(conflict.ganzdatei_ops ? { ganzdatei_ops: conflict.ganzdatei_ops.map(op => ({ ...op, op_index: vollIndex(op.op_index) })) } : {}),
              message: conflict.message.replace(/Op (\d+)/g, (_match, index: string) => 'Op ' + vollIndex(Number(index))),
            };
          });
        // Runde 3 (Nachtrag dc2d7eac a): gleiche Einfuegestelle -> INFO an den Beitragenden (der andere sieht
        // es in plan_status.insert_notes). Globale Op-Indizes wie bei overlap_warnings.
        insertNotes = notes
          .filter((note) => note.left_op_index >= pruefPlanIdx.length || note.right_op_index >= pruefPlanIdx.length)
          .map((note) => {
            const umgerechnet = { ...note, left_op_index: vollIndex(note.left_op_index), right_op_index: vollIndex(note.right_op_index) };
            return { ...umgerechnet, message: insertNoteText(umgerechnet) };
          });
      } catch (error) {
        console.error("[Synapse] coedit_add Overlap-Hinweis fehlgeschlagen (best-effort):", error instanceof Error ? error.message : error);
      }
    }
    return {
      success: true,
      plan_id: args.plan_id,
      appended_ops: additions.length,
      already_consumed_ops: alreadyConsumedOps,
      total_plan_ops: plan.ops.length + additions.length,
      contributions: additions,
      ...(overlapWarnings.length > 0 ? { overlap_warnings: mitVerweis(overlapWarnings, args.plan_id) } : {}),
      ...(insertNotes.length > 0 ? { insert_notes: mitVerweis(insertNotes, args.plan_id) } : {}),
      message: (overlapWarnings.length > 0
        ? `${additions.length} Co-Edit-Op(s) an Plan ${args.plan_id} angehaengt. ACHTUNG: ${overlapWarnings.length} Ueberlappung(en) mit Ops eines anderen Agenten (overlap_warnings) — commit endet voraussichtlich in coedit_conflict. Schatten und betroffene Ops ansehen; den eigenen Beitrag mit plan_update im Zielplan gezielt korrigieren. Nicht pauschal cancel + replan; den gemeinsamen Plan und fremde Beitraege erhalten.`
        : `${additions.length} Co-Edit-Op(s) genau einmal an Plan ${args.plan_id} angehaengt.`)
        + (insertNotes.length > 0 ? ` INFO: ${insertNotes.length} Einfuegung(en) an derselben Stelle wie die eines anderen Agenten (insert_notes) — kein Konflikt, beide bleiben, Reihenfolge = Beitragsreihenfolge.` : ""),
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function markCoeditNoChanges(args: {
  project: string;
  plan_id: string;
  agent_id?: string;
  files: string[];
  /** P22-T218: eigene Ops im Zielplan auf diesen Dateien zurueckziehen (wie cancel als Beitragender). */
  zurueckziehen?: boolean;
}): Promise<CoeditLifecycleResult> {
  const caller = resolveAgentId(args.agent_id);
  if (!caller) throw new Error("agent_id ist fuer coedit_no_changes erforderlich");
  const requestedFiles = uniqueStrings(args.files);
  if (requestedFiles.length === 0) throw new Error("files[] darf nicht leer sein");

  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const planRes = await client.query<FileBatchPlanRow>(
      `SELECT id::text AS id, project, owner_agent_id, owner_identity_id, committed_by_identity_id, cancelled_by_identity_id, ops, expected_hashes, previews,
              status, open_for_coedit, notify_channel, reason,
              expires_at::text AS expires_at, created_at::text AS created_at,
              committed_at::text AS committed_at
         FROM file_batch_plans
        WHERE id = $1::bigint AND project = $2
        FOR UPDATE`,
      [args.plan_id, args.project],
    );
    const plan = planRes.rows[0];
    if(plan) pruefePlanBezug(plan);
    if (!plan || plan.status !== "open" || !plan.owner_agent_id) throw new Error(`Plan ${args.plan_id} ist nicht offen`);

    const waitsRes = await client.query<CoeditWaitRow>(
      `${COEDIT_WAIT_SELECT}
        WHERE project = $1 AND ${fileCallerSql('waiting_agent','waiting_identity_id','$2')}
          AND status <> 'closed'
          AND (expires_at > NOW() OR status IN ('waiting', 'linked'))
          AND (primary_plan_id = $3::bigint OR (primary_plan_id IS NULL AND ${fileAgentSql('primary_agent','primary_identity_id','$4',plan.owner_identity_id)}))
        ORDER BY source_plan_id, wait_token
        FOR UPDATE`,
      [args.project, caller, args.plan_id, plan.owner_agent_id],
    );
    if (waitsRes.rows.length === 0) throw new Error(`Kein aktiver Wait von ${caller} fuer Plan ${args.plan_id}`);

    const allShared = new Set(waitsRes.rows.flatMap((wait) => wait.shared_files));
    const invalid = requestedFiles.filter((filePath) => !allShared.has(filePath) || !(filePath in plan.expected_hashes));
    if (invalid.length > 0) throw new Error(`Dateien ausserhalb des konkreten Shared-Plan-Scope: ${invalid.join(", ")}`);

    const requested = new Set(requestedFiles);
    // P22-T218 (Stresstest B3, a0e03e58): hat der Aufrufer auf diesen Dateien schon eigene Ops im Zielplan, passt
    // no_changes nicht (vorher still linked, der commit wartete weiter auf ihn). Klare Antwort ohne Aenderung;
    // mit zurueckziehen:true derselbe Rueckzug wie cancel als Beitragender (nur eigene Ops, fremde bleiben).
    const callerKey = fileCallerKey(plan.project, caller);
    const eigeneOps = plan.ops
      .map((op, index) => ({ op, index }))
      .filter(({ op }) => opAgentKey(op, plan) === callerKey && touchedPaths(op).some((filePath) => requested.has(filePath)));
    if (eigeneOps.length > 0) {
      await client.query("ROLLBACK");
      const fremdeOps = plan.ops.filter((op) => opAgentKey(op, plan) !== callerKey).length;
      if (args.zurueckziehen === true && fremdeOps > 0) {
        const rueckzug = await cancelBatch(args.plan_id, caller, "coedit_no_changes mit zurueckziehen");
        const antwort = buildCancelResponse(args.plan_id, rueckzug);
        return {
          ...antwort,
          success: rueckzug.ok && rueckzug.mode === "withdrawn", plan_id: args.plan_id, status: "closed",
          completed_files: [], remaining_files: [], zurueckgezogen: true, message: String(antwort.message),
        };
      }
      const zielWaits = waitsRes.rows.map(wait => waitImZiel(wait, plan.expected_hashes));
      const dateien = uniqueStrings(eigeneOps.flatMap(({ op }) => touchedPaths(op).filter((filePath) => requested.has(filePath))));
      const opIndexe = eigeneOps.map(({ index }) => index);
      return {
        success: false, plan_id: args.plan_id, status: "linked",
        completed_files: uniqueStrings(zielWaits.flatMap(completedWaitFiles)),
        remaining_files: uniqueStrings(zielWaits.flatMap(remainingWaitFiles)),
        error: "eigene_ops_vorhanden", eigene_ops: eigeneOps.length, op_indexe: opIndexe, dateien,
        fertig: `files({action:"coedit_ready", project:"${args.project}", plan_id:"${args.plan_id}"})`,
        ...(fremdeOps > 0 ? {
          rueckzug: `files({action:"cancel", project:"${args.project}", plan_id:"${args.plan_id}"})`,
          rueckzug_alternativ: `files({action:"coedit_no_changes", project:"${args.project}", plan_id:"${args.plan_id}", files:${JSON.stringify(requestedFiles)}, zurueckziehen:true})`,
        } : {}),
        message: `Du hast in Plan ${args.plan_id} schon ${eigeneOps.length} eigene Op(s) auf ${dateien.join(", ")} (op_index ${opIndexe.join(", ")}) - no_changes passt nicht, nichts geaendert. `
          + "Fertig mit deinem Beitrag: coedit_ready (Aufruf in fertig). "
          + (fremdeOps > 0
            ? "Beitrag zurueckziehen (nur deine Ops, fremde bleiben, dein Wait schliesst): cancel mit plan_id als Beitragender (rueckzug) oder coedit_no_changes mit zurueckziehen:true."
            : "Der Plan enthaelt nur deine Ops: cancel wuerde ihn ganz verwerfen, zurueckziehen:true tut das bewusst nicht."),
      };
    }
    const seenSourceOps = new Set<string>();
    for (const wait of waitsRes.rows) {
      wait.deferred_op_indexes.forEach((sourceIndex, position) => {
        const sourceKey = `${wait.source_plan_id}:${sourceIndex}`;
        if (seenSourceOps.has(sourceKey)) return;
        seenSourceOps.add(sourceKey);
        const op = wait.deferred_ops[position];
        if (!op) return;
        const sharedTouched = touchedPaths(op).filter((filePath) => allShared.has(filePath));
        if (sharedTouched.some((filePath) => requested.has(filePath)) && !sharedTouched.every((filePath) => requested.has(filePath))) {
          throw new Error(`Unteilbare ${op.action}-Op ${sourceKey}: alle Shared-Pfade gemeinsam als no_changes markieren (${sharedTouched.join(", ")})`);
        }
      });
    }

    for (const wait of waitsRes.rows) {
      const rowFiles = requestedFiles.filter((filePath) => wait.shared_files.includes(filePath));
      if (rowFiles.length === 0) continue;
      const nextNoChanges = uniqueStrings([...wait.no_change_files, ...rowFiles]);
      const completed = new Set([...wait.contributed_files, ...nextNoChanges]);
      const allComplete = waitImZiel(wait, plan.expected_hashes).shared_files.every((filePath) => completed.has(filePath));
      const nextStatus = allComplete && wait.contributed_files.length === 0 ? "no_changes" : "linked";
      await client.query(
        `UPDATE file_batch_waits
            SET primary_plan_id = $2::bigint, no_change_files = $3::text[],
                status = $4, updated_at = NOW()
          WHERE wait_token = $1::uuid`,
        [wait.wait_token, args.plan_id, nextNoChanges, nextStatus],
      );
      wait.primary_plan_id = args.plan_id;
      wait.no_change_files = nextNoChanges;
      wait.status = nextStatus;
    }

    await client.query("COMMIT"); notifyPlanChange();
    const zielWaits = waitsRes.rows.map(wait => waitImZiel(wait, plan.expected_hashes));
    const completedFiles = uniqueStrings(zielWaits.flatMap(completedWaitFiles));
    const remainingFiles = uniqueStrings(zielWaits.flatMap(remainingWaitFiles));
    return {
      // P22-T199: bei Schalter coedit_ohne_gate EIN ist no_changes keine Commit-Bedingung mehr (Aufruf bleibt kompatibel).
      ...(await coeditOhneGate(args.project) ? { coedit_methode: 'ohne_gate', hinweis: 'Schalter coedit_ohne_gate EIN: no_changes/ready sind keine Commit-Bedingung mehr; jeder Beteiligte kann jederzeit committen (alle gueltigen Ops werden geschrieben).' } : {}),
      success: true, plan_id: args.plan_id, status: remainingFiles.length > 0 || zielWaits.some(wait => wait.shared_files.length > 0 && wait.status !== 'ready' && wait.status !== 'no_changes')
        ? 'linked' : zielWaits.some(wait => wait.shared_files.length > 0 && wait.status === 'ready') ? 'ready' : 'no_changes',
      completed_files: completedFiles, remaining_files: remainingFiles, no_change_files: requestedFiles,
      message: `${requestedFiles.length} Datei(en) ohne eigenen Beitrag abgeschlossen.`
        + (remainingFiles.length === 0 && zielWaits.some(wait => wait.shared_files.length > 0 && wait.status === 'linked')
          ? ' Alle Ziel-Dateien sind behandelt; gemischten eigenen Beitrag jetzt mit coedit_ready ausdruecklich abschliessen.' : ''),
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function markCoeditReady(args: {
  project: string;
  plan_id: string;
  agent_id?: string;
}): Promise<CoeditLifecycleResult> {
  const caller = resolveAgentId(args.agent_id);
  if (!caller) throw new Error("agent_id ist fuer coedit_ready erforderlich");
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // P22-T198: gleiche Sperrreihenfolge wie commit; Scope darf waehrend Ready nicht wachsen.
    const ziel = (await client.query<{ expected_hashes: Record<string, string>; status: string }>(
      'SELECT expected_hashes, status::text AS status FROM file_batch_plans WHERE id=$1::bigint AND project=$2 FOR UPDATE',
      [args.plan_id, args.project],
    )).rows[0];
    if (!ziel || ziel.status !== 'open') throw new Error(`Plan ${args.plan_id} ist nicht offen`);
    const waitsRes = await client.query<CoeditWaitRow>(
      `${COEDIT_WAIT_SELECT}
        WHERE project = $1 AND ${fileCallerSql('waiting_agent','waiting_identity_id','$2')} AND primary_plan_id = $3::bigint
          -- Befund acc82f49 (3): zurueckgezogene (closed) Waits nie wieder aufleben lassen.
          AND status <> 'closed'
          AND (expires_at > NOW() OR status IN ('waiting', 'linked'))
        ORDER BY source_plan_id, wait_token
        FOR UPDATE`,
      [args.project, caller, args.plan_id],
    );
    if (waitsRes.rows.length === 0) throw new Error(`Kein verbundener aktiver Wait von ${caller} fuer Plan ${args.plan_id}`);
    // P6-T55: inhaltsgleiche Doppel-Waits ohne eigenen Beitrag (plan()-Retry nach Timeout) schliessen statt ready daran
    // scheitern zu lassen; der staerkere Wait bleibt (file-coedit-doppel.ts). Ihre Ops stecken vollstaendig im behaltenen Wait.
    const doppelt = doppelWaitTokens(waitsRes.rows, coeditOpKey);
    if (doppelt.length > 0) {
      await client.query(`UPDATE file_batch_waits SET status = 'closed', updated_at = NOW() WHERE wait_token = ANY($1::uuid[])`, [doppelt]);
      waitsRes.rows.splice(0, waitsRes.rows.length, ...waitsRes.rows.filter((wait) => !doppelt.includes(wait.wait_token)));
    }
    const zielWaits = waitsRes.rows.map(wait => waitImZiel(wait, ziel.expected_hashes));
    const ausserhalb = uniqueStrings(waitsRes.rows.flatMap(wait => wait.shared_files.filter(pfad => !Object.hasOwn(ziel.expected_hashes, pfad))));
    const remainingFiles = uniqueStrings(zielWaits.flatMap(remainingWaitFiles));
    if (remainingFiles.length > 0) {
      await client.query("ROLLBACK");
      return {
        success: false, plan_id: args.plan_id, status: "linked",
        completed_files: uniqueStrings(zielWaits.flatMap(completedWaitFiles)),
        remaining_files: remainingFiles,
        error: "coedit_incomplete",
        message: `Noch nicht aufgeloeste Shared-Dateien: ${remainingFiles.join(", ")}`,
      };
    }
    for (const wait of waitsRes.rows) {
      const status: CoeditWaitStatus = waitImZiel(wait, ziel.expected_hashes).contributed_files.length === 0 ? "no_changes" : "ready";
      await client.query(
        `UPDATE file_batch_waits SET status = $2, ready_at = NOW(), updated_at = NOW()
          WHERE wait_token = $1::uuid`,
        [wait.wait_token, status],
      );
      wait.status = status;
    }
    await client.query("COMMIT"); notifyPlanChange();
    return {
      // P22-T199: bei Schalter coedit_ohne_gate EIN ist ready keine Commit-Bedingung mehr (Aufruf bleibt kompatibel).
      ...(await coeditOhneGate(args.project) ? { coedit_methode: 'ohne_gate', hinweis: 'Schalter coedit_ohne_gate EIN: ready/no_changes sind keine Commit-Bedingung mehr; jeder Beteiligte kann jederzeit committen (alle gueltigen Ops werden geschrieben).' } : {}),
      success: true, plan_id: args.plan_id, status: "ready",
      completed_files: uniqueStrings(zielWaits.flatMap(completedWaitFiles)), remaining_files: [],
      ausserhalb_zielplan: ausserhalb,
      message: `Co-Edit-Beitrag von ${caller} fuer Zielplan ${args.plan_id} ist fertig.`
        + (ausserhalb.length ? ` Andere Ziel-Dateien bleiben als deferred Ops erhalten: ${ausserhalb.join(', ')}.` : ''),
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/** Long-Poll (Befund 036c979a-7): hoechstens so lange haelt der Server eine Anfrage (Cloudflare 100 s). */
const LONG_POLL_MAX_SECONDS = 50;
/** Serverseitiges Nachsehen, sparsam: eine billige Abfrage je Intervall. */
const LONG_POLL_INTERVAL_MS = 1500;

/**
 * Befund acc82f49 (1): jede Aenderung am Planbestand weckt wartende Long-Polls SOFORT (gleicher
 * Prozess, z. B. die REST-API). Das Intervall bleibt nur als Rueckfall fuer Aenderungen aus
 * anderen Prozessen (lokaler MCP-Server). Vorher: commit waehrend des Wartens wurde erst beim
 * naechsten Intervall bemerkt.
 */
const planWake = new EventEmitter();
planWake.setMaxListeners(0);
function notifyPlanChange(): void {
  planWake.emit('change');
}

/** Weckt Long-Polls nach Freigabe oder Ablauf einer Reservierung. */
export function notifyReservationWaiters(): void {
  notifyPlanChange();
}

/**
 * Planlose Freigabe: Waits ohne Zielplan erhalten ihre gespeicherten Ops erneut über planBatch.
 * Ein Wait wird erst fällig, wenn für keine seiner Dateien mehr eine aktive Reservierung besteht.
 */
export async function replanUnblockedReservationWaits(project: string, filePaths: readonly string[]): Promise<number> {
  const k=aktuellerAgentAufruf();
  if(k) return replanUnblockedReservationWaitsKern(project,filePaths);
  const bezug=await leseAgentBezugModus();
  return mitAgentAufrufKontext({principal:null,bezug},()=>replanUnblockedReservationWaitsKern(project,filePaths));
}
async function replanUnblockedReservationWaitsKern(project:string,filePaths:readonly string[]):Promise<number> {
  // P6-T38: keine projektweite Alt-Wait-Aufarbeitung als Nebenwirkung eines Writes.
  if (!project || !filePaths?.length) return 0;
  const pool = getPool();
  let planned = 0;
  const bezug=aktuellerAgentAufruf()?.bezug ?? await leseAgentBezugModus();
  const eligible = `(${bezug.modus === 'alt' ? 'w.waiting_identity_id IS NULL AND w.primary_identity_id IS NULL' : 'true'}) AND w.project = $1 AND w.shared_files && $2::text[]
    AND w.status = 'waiting' AND w.primary_plan_id IS NULL
    AND w.waiting_agent IS NOT NULL AND jsonb_array_length(w.deferred_ops) > 0
    AND NOT EXISTS (
      SELECT 1 FROM unnest(w.shared_files) AS shared(file_path)
      JOIN ${reservierungsQuelle()} r ON r.project = w.project AND r.file_path = shared.file_path
        AND r.released_at IS NULL AND r.expires_at > NOW()
    )`;
  try {
    const { rows } = await pool.query<{ wait_token: string }>(
      `SELECT w.wait_token::text FROM file_batch_waits w WHERE ${eligible}`,
      [project, [...filePaths]],
    );
    for (const candidate of rows) {
      const client = await pool.connect();
      const lockKey = `reservation-replan:${candidate.wait_token}`;
      let locked = false;
      try {
        // Zwei Freigaben duerfen denselben gespeicherten Beitrag nicht doppelt planen.
        locked = (await client.query<{ locked: boolean }>(
          'SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked', [lockKey],
        )).rows[0].locked;
        if (!locked) continue;
        const current = await client.query<{ waiting_agent: string; waiting_identity_id?:string|null; source_plan_id: string; deferred_ops: FileBatchOp[] }>(
          `UPDATE file_batch_waits w SET expires_at = NOW(), updated_at = NOW()
            WHERE ${eligible} AND w.wait_token = $3::uuid
            RETURNING w.waiting_agent, w.waiting_identity_id, w.source_plan_id::text, w.deferred_ops`,
          [project, [...filePaths], candidate.wait_token],
        );
        const wait = current.rows[0];
        if (!wait) continue;
        // P6-T39: der Wait-Lock schuetzt auch die Entscheidung, einen verwaisten Beitrag zu schliessen.
        const aktiv = (await client.query(
          `SELECT 1 FROM ${wait.waiting_identity_id ? 'agent_identitaet_sitzungen' : 'agent_sessions'} WHERE ${wait.waiting_identity_id ? 'identity_id' : 'id'} = $1 AND project = $2 AND status = 'active'`,
          [wait.waiting_identity_id ?? wait.waiting_agent, project],
        )).rowCount;
        if (!aktiv) {
          await client.query('BEGIN');
          await client.query(
            "UPDATE file_batch_waits SET status = 'closed', updated_at = NOW() WHERE wait_token = $1::uuid AND project = $2",
            [candidate.wait_token, project],
          );
          await client.query(
            `UPDATE file_batch_plans c SET status = 'cancelled',
                reason = CONCAT_WS(' ', c.reason, $3::text)
              WHERE c.id = $1::bigint AND c.project = $2 AND c.status = 'open'
                AND jsonb_array_length(c.ops) = 0
                AND NOT EXISTS (SELECT 1 FROM file_batch_waits w WHERE w.source_plan_id = c.id AND w.status <> 'closed')`,
            [wait.source_plan_id, project, '[P6-T39: Wait geschlossen, keine aktive Agent-Sitzung; gespeicherte Ops erhalten]'],
          );
          await emitEventOnce({
            project, eventType: 'PLAN_CHANGED', priority: 'normal',
            scope: wait.waiting_identity_id ? `identity:${wait.waiting_identity_id}` : `agent:${wait.waiting_agent}`, sourceId: 'files', requiresAck: false,
            dedupeKey: `inactive-wait-closed:${candidate.wait_token}`,
            payload: JSON.stringify({
              reason: 'inactive_wait_closed', wait_token: candidate.wait_token,
              source_plan_id: wait.source_plan_id,
              message: 'Wait ohne aktive Agent-Sitzung geschlossen; gespeicherte Ops erhalten, kein neuer Plan.',
            }),
          }, client);
          await client.query('COMMIT');
          continue;
        }
        try {
          const result = await mitAgentAufrufKontext({principal:null,bezug},()=>mitFileAgentBezug(project,
            {agent_id:wait.waiting_agent,identity_id:wait.waiting_identity_id},
            ()=>planBatch({ project, agent_id: wait.waiting_agent, ops: wait.deferred_ops })));
          planned += result.total_ops ?? 0;
        } catch (error) {
          if (!(error instanceof PlanBatchOpsFailedError)) throw error;
          // planBatch hat den gesamten Beitrag bereits verlustfrei als Fehlerentwurf gespeichert.
          // Nur diesen Wait abschliessen und seinen Autor informieren; Hauptwrite bleibt erfolgreich.
          await client.query('BEGIN');
          await client.query(
            `UPDATE file_batch_waits SET status = 'closed', primary_plan_id = $2::bigint, updated_at = NOW()
              WHERE wait_token = $1::uuid AND project = $3`,
            [candidate.wait_token, error.plan_id, project],
          );
          await client.query(
            `UPDATE file_batch_plans c SET status = 'cancelled',
                reason = CONCAT_WS(' ', c.reason, $3::text)
              WHERE c.id = $1::bigint AND c.project = $2 AND c.status = 'open'
                AND jsonb_array_length(c.ops) = 0
                AND NOT EXISTS (SELECT 1 FROM file_batch_waits w WHERE w.source_plan_id = c.id AND w.status <> 'closed')`,
            [wait.source_plan_id, project, `[Beitrag erhalten in Fehlerentwurf ${error.plan_id}]`],
          );
          await emitEventOnce({
            project, eventType: 'PLAN_CHANGED', priority: 'normal',
            scope: wait.waiting_identity_id ? `identity:${wait.waiting_identity_id}` : `agent:${wait.waiting_agent}`, sourceId: 'files', requiresAck: true,
            dedupeKey: `reservation-replan-failed:${candidate.wait_token}:${error.plan_id}`,
            payload: JSON.stringify({
              plan_id: error.plan_id, source_plan_id: wait.source_plan_id, wait_token: candidate.wait_token,
              reason: 'reservation_replan_failed',
              message: 'Reservierung freigegeben; dein Folgebeitrag ist nicht anwendbar und als Fehlerentwurf erhalten. Der ausloesende Write war erfolgreich.',
              ansehen: `files(action:"plan_status", plan_id:"${error.plan_id}", ansicht:"befunde")`,
              reparieren: `files(action:"plan_update", plan_id:"${error.plan_id}", op_index:<Index>, ops:[<korrigierte Op>])`,
            }),
          }, client);
          await client.query('COMMIT');
        }
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        // Auch unerwartete Folgefehler duerfen einen bereits gespeicherten Write nicht umdeuten.
        // Ohne gesicherten Fehlerentwurf bleibt der Wait fuer einen spaeteren Versuch erhalten.
        console.warn('[Coedit] Reservierungs-Folgeplanung fehlgeschlagen:', candidate.wait_token,
          error instanceof Error ? error.name : 'unknown');
      } finally {
        if (locked) await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [lockKey]).catch(() => {});
        client.release();
      }
    }
    if (rows.length > 0) notifyPlanChange();
  } catch (error) {
    console.warn('[Coedit] Reservierungs-Folgeplanung nicht verfuegbar:', error instanceof Error ? error.name : 'unknown');
  }
  return planned;
}
function sleepOrWake(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); planWake.off('change', done); resolve(); };
    const timer = setTimeout(done, ms);
    planWake.on('change', done);
  });
}

/**
 * base wird VOR dem Laden von first genommen (Befund acc82f49: Race). Aendert sich der
 * Bestand zwischen base und first, zeigt first das schon; aendert er sich danach, weicht der
 * billige Fingerabdruck von base ab und die Antwort kommt sofort — kein Verpassen mehr.
 */
async function longPoll<T extends Record<string, unknown>>(
  first: T,
  fingerprint: (value: T) => string,
  cheapFingerprint: () => Promise<string>,
  refetch: () => Promise<T>,
  seconds: number,
  base: string,
): Promise<T & { changed: boolean; waited_seconds: number }> {
  const start = Date.now();
  const deadline = start + Math.min(LONG_POLL_MAX_SECONDS, seconds) * 1000;
  let seen = base;
  for (;;) {
    const now = await cheapFingerprint();
    if (now !== seen) {
      const next = await refetch();
      if (fingerprint(next) !== fingerprint(first)) {
        return { ...next, changed: true, waited_seconds: Math.round((Date.now() - start) / 100) / 10 };
      }
      seen = now; // Aenderung ohne Wirkung auf die Antwort: weiter warten
    }
    if (Date.now() >= deadline) break;
    await sleepOrWake(Math.min(LONG_POLL_INTERVAL_MS, Math.max(0, deadline - Date.now())));
  }
  return { ...first, changed: false, waited_seconds: Math.round((Date.now() - start) / 100) / 10 };
}

/**
 * shared_plan_status mit optionalem wait_seconds (Long-Poll, max. 50 s): der Server haelt
 * die Anfrage, bis sich Status, Zielplan, erledigte Dateien oder ready aendern, oder die
 * Zeit um ist — echtes Warten ohne Schleifen beim Agenten.
 */
export async function getSharedPlanStatus(args: {
  project: string;
  wait_token: string;
  agent_id?: string;
  wait_seconds?: number;
}): Promise<SharedPlanStatusResult> {
  const seconds = Math.max(0, Math.min(LONG_POLL_MAX_SECONDS, Number(args.wait_seconds ?? 0) || 0));
  if (!seconds) return sharedPlanStatusOnce(args);
  const fp = (value: SharedPlanStatusResult) => JSON.stringify([
    value.status, value.primary_plan_id, value.target_plan_id, value.target_plan_status, value.completed_files, value.ready_at,
  ]);
  const cheap = async () => {
    const r = await getPool().query<{ f: string }>(
      `SELECT concat_ws('|', w.status, w.primary_plan_id, w.ready_at, cardinality(w.contributed_files), cardinality(w.no_change_files),
              -- P15-T27: "tot" weckt den Long-Poll beim Ablauf der Reservierung des Primaeragenten.
              (${totWaitSql('w')})::text,
              (SELECT t.status::text FROM file_batch_plans t WHERE t.id = w.primary_plan_id),
              -- s2-Marke: auch die Op-Zahl, sonst weckt ein Beitrag, der den Owner-Plan auf die
              -- Datei des Waits erweitert, den Long-Poll nicht.
              (SELECT string_agg(p.id::text || ':' || p.status || ':' || jsonb_array_length(p.ops), ',' ORDER BY p.id) FROM file_batch_plans p
                WHERE p.project = w.project AND p.owner_identity_id IS NOT DISTINCT FROM w.primary_identity_id AND (w.primary_identity_id IS NOT NULL OR p.owner_agent_id = w.primary_agent) AND p.status = 'open')) AS f
         FROM file_batch_waits w WHERE w.wait_token = $1::uuid`,
      [args.wait_token],
    );
    return r.rows[0]?.f ?? '';
  };
  const base = await cheap();
  const first = await sharedPlanStatusOnce(args);
  // Endzustand (Befund acc82f49): Wait geschlossen oder Zielplan schon erledigt -> sofort antworten.
  const zielStatus = typeof first.target_plan_status === 'string' ? first.target_plan_status : null;
  if (first.status === 'closed' || (zielStatus !== null && zielStatus !== 'open' && zielStatus !== 'conflict')) {
    return { ...first, changed: false, waited_seconds: 0, endzustand: true };
  }
  return longPoll(first, fp, cheap, () => sharedPlanStatusOnce(args), seconds, base);
}

/**
 * plan_status mit optionalem wait_seconds (Long-Poll, max. 50 s): kehrt zurueck, sobald sich
 * Status, Ops, Owner oder Wait-/Ready-Stand aendern, sonst nach Ablauf der Frist.
 */
export async function pollPlanStatus(args: { plan_id: string; wait_seconds?: number }): Promise<Record<string, unknown>> {
  // P6-T53: ausdruecklicher Rueckgabetyp - nach dem Spread mit ausgelagertFeld kann TS den Union-Typ sonst nicht mehr auf status eingrenzen (TS2339).
  const load = async (): Promise<Record<string, unknown>> => {
    const plan = await getBatchPlan(args.plan_id);
    return plan
      ? { ...buildPlanStatusResponse(plan), ...await ausgelagertFeld(plan.id) }
      : { success: false, error: 'plan_not_found', message: `Plan ${args.plan_id} nicht gefunden.` };
  };
  const seconds = Math.max(0, Math.min(LONG_POLL_MAX_SECONDS, Number(args.wait_seconds ?? 0) || 0));
  if (!seconds) return load();
  const cheap = async () => {
    const r = await getPool().query<{ f: string }>(
      `SELECT concat_ws('|', p.status, jsonb_array_length(p.ops), p.owner_agent_id, p.committed_at,
              (SELECT string_agg(w.waiting_agent || ':' || w.status, ',' ORDER BY w.waiting_agent)
                 FROM file_batch_waits w WHERE w.primary_plan_id = p.id),
              -- P15-T27: eigene Waits (Traeger) samt "tot" — weckt den Long-Poll beim Ablauf der Reservierung.
              (SELECT string_agg(w.wait_token::text || ':' || w.status || ':' || (${totWaitSql('w')})::text, ',' ORDER BY w.wait_token)
                 FROM file_batch_waits w WHERE w.source_plan_id = p.id)) AS f
         FROM file_batch_plans p WHERE p.id = $1::bigint`,
      [args.plan_id],
    );
    return r.rows[0]?.f ?? '';
  };
  const base = await cheap();
  const first = await load();
  if (first.success === false) return first;
  // Endzustand (Befund acc82f49): auf committed/cancelled/stale gibt es nichts zu warten.
  if (first.status === 'committed' || first.status === 'cancelled' || first.status === 'stale') {
    return { ...first, changed: false, waited_seconds: 0, endzustand: true };
  }
  // commit_wartet_auf ohne Zeitstempel: Tool-Aktivitaet eines Beitragenden ist keine Aenderung am Plan.
  const fp = (value: Record<string, unknown>) => JSON.stringify({
    ...value,
    commit_wartet_auf: Array.isArray(value.commit_wartet_auf)
      ? (value.commit_wartet_auf as CommitWaitingFor[]).map((blocker) => blocker.agent_id)
      : undefined,
  });
  return longPoll(first, fp, cheap, load, seconds, base);
}

async function sharedPlanStatusOnce(args: {
  project: string;
  wait_token: string;
  agent_id?: string;
}): Promise<SharedPlanStatusResult> {
  const caller = resolveAgentId(args.agent_id);
  if (!caller) throw new Error("agent_id ist fuer shared_plan_status erforderlich");
  const pool = getPool();
  const waitRes = await pool.query<CoeditWaitRow>(
    `${COEDIT_WAIT_SELECT} WHERE project = $1 AND wait_token = $2::uuid`,
    [args.project, args.wait_token],
  );
  const wait = waitRes.rows[0];
  if (!wait) throw new Error(`Wait ${args.wait_token} nicht gefunden`);
  if (fileCallerKey(args.project,caller) !== waitAgentKey(wait) && fileCallerKey(args.project,caller) !== primaryAgentKey(wait)) {
    throw new Error(`Agent ${caller} ist an Wait ${args.wait_token} nicht beteiligt`);
  }
  let contributions: FileBatchOp[] = [];
  if (wait.primary_plan_id) {
    const planRes = await pool.query<{ ops: FileBatchOp[] }>(
      `SELECT ops FROM file_batch_plans WHERE id = $1::bigint AND project = $2`,
      [wait.primary_plan_id, args.project],
    );
    contributions = (planRes.rows[0]?.ops ?? []).filter((op) =>
      opAgentKey(op,{owner_agent_id:null}) === waitAgentKey(wait) && op.coedit_source_plan_id === wait.source_plan_id,
    );
  }
  // Befund 693bbf48 (b): Ziel-Plan schon VOR dem Beitritt nennen (vorher nur im Event PLAN_READY).
  let targetPlanId: string | null = wait.primary_plan_id;
  if (!targetPlanId) {
    const candidates = await pool.query<PlanReadyPlan>(
      `SELECT id::text AS id, project, owner_agent_id, owner_identity_id, expected_hashes, open_for_coedit,
              jsonb_array_length(ops)::int AS op_count
         FROM file_batch_plans
        WHERE project = $1 AND ${fileAgentSql('owner_agent_id','owner_identity_id','$2',wait.primary_identity_id)} AND status = 'open' AND open_for_coedit = true
          AND NOT (previews @> '[{"ok": false}]'::jsonb)
        ORDER BY created_at, id`,
      [args.project, wait.primary_agent],
    );
    targetPlanId = zielPlanFuerWait(candidates.rows, wait)?.id ?? null;
    if (!targetPlanId && wait.status === 'waiting' && candidates.rows.every((plan) => (plan.op_count ?? 0) === 0)) {
      // s2-Marke (Race commit vs. Wait): der Owner hat NACH dem Entstehen dieses Waits committet,
      // ohne dass der Wait je ein Ziel sah, und haelt keine der offenen Dateien mehr reserviert.
      // Dann ist dieser committete Plan das Ziel: coedit_add fuehrt von dort in einen Folgeplan
      // auf den aktuellen Stand und schliesst den leeren Traeger. Ohne das fand der Wartende nie
      // mehr ein Ziel, seine Op ging verloren.
      const erledigt = await pool.query<{ id: string }>(
        `SELECT p.id::text AS id FROM file_batch_plans p
          WHERE p.project = $1 AND ${fileAgentSql('p.owner_agent_id','p.owner_identity_id','$2',wait.primary_identity_id)} AND p.status = 'committed'
            AND p.committed_at >= (SELECT w.created_at FROM file_batch_waits w WHERE w.wait_token = $3::uuid)
            AND NOT EXISTS (
              SELECT 1 FROM ${reservierungsQuelle()} r
               WHERE r.project = $1 AND ${fileAgentSql('r.agent_id','r.identity_id','$2',wait.primary_identity_id)} AND r.released_at IS NULL
                 AND r.file_path = ANY($4::text[])
            )
          ORDER BY p.committed_at DESC, p.id DESC LIMIT 1`,
        [args.project, wait.primary_agent, wait.wait_token, remainingWaitFiles(wait)],
      );
      targetPlanId = erledigt.rows[0]?.id ?? null;
    }
  }
  // P15-T27: ohne lebende Reservierung des Primaeragenten entsteht kein Ziel mehr -> expired,
  // nicht erst nach expires_at (und auch, wenn er freigegeben hat oder abgemeldet ist).
  const tot = !targetPlanId && (await pool.query<{ tot: boolean }>(
    `SELECT ${totWaitSql('w')} AS tot FROM file_batch_waits w WHERE w.wait_token = $1::uuid`, [wait.wait_token],
  )).rows[0]?.tot === true;
  const expired = tot || new Date(wait.expires_at).getTime() <= Date.now();
  const ziel = targetPlanId ? (await pool.query<{ expected_hashes: Record<string, string> }>(
    'SELECT expected_hashes FROM file_batch_plans WHERE id=$1::bigint AND project=$2', [targetPlanId, args.project],
  )).rows[0] : null;
  const imZiel = ziel ? waitImZiel(wait, ziel.expected_hashes) : wait;
  const completedFiles = completedWaitFiles(imZiel);
  return {
    success: true, wait_token: wait.wait_token, source_plan_id: wait.source_plan_id,
    primary_plan_id: wait.primary_plan_id, waiting_agent: wait.waiting_agent,
    ...(wait.waiting_identity_id ? {waiting_identity_id:wait.waiting_identity_id} : {}),
    ...(wait.primary_identity_id ? {primary_identity_id:wait.primary_identity_id} : {}),
    primary_agent: wait.primary_agent, status: expired && wait.status === "waiting" && !wait.primary_plan_id ? "expired" : wait.status,
    shared_files: imZiel.shared_files, completed_files: completedFiles,
    remaining_files: remainingWaitFiles(imZiel),
    ausserhalb_zielplan: wait.shared_files.filter(pfad => !imZiel.shared_files.includes(pfad)),
    contributed_files: imZiel.contributed_files, no_change_files: imZiel.no_change_files,
    contributions, expires_at: asIso(wait.expires_at), ready_at: wait.ready_at ? asIso(wait.ready_at) : null,
    target_plan_id: targetPlanId,
    target_plan_status: targetPlanId
      ? (await pool.query<{ s: string }>('SELECT status::text AS s FROM file_batch_plans WHERE id = $1::bigint', [targetPlanId])).rows[0]?.s ?? null
      : null,
  };
}

/**
 * Phase B — Commit: laedt Plan, prueft Hashes gegen aktuellen Stand,
 * wendet bei Match alle Ops innerhalb einer PG-Transaktion an. updateFileInPg
 * bekommt batch_id=plan_id, sodass alle file_versions-Snapshots zur Batch
 * gehoeren (-> restore_batch funktioniert).
 *
 * Bei Hash-Mismatch: Plan wird auf 'stale' gesetzt, Konflikt-Details werden
 * zurueckgeliefert. KI kann ein neues plan() machen.
 */
export async function commitBatch(args: {
  /** Internal call provenance, set only by the auto_commit tool branch. */
  auto_commit?: boolean;
  plan_id: string;
  task_id?: string;
  agent_id?: string;
  /** IDEA-6: optionale KI-Beobachtungen — wird in alle file_versions dieser Batch geschrieben. */
  agent_note?: string;
  /** E1: so lange (Sekunden, max. 50) warten, solange aktive Beitragende noch nicht ready sind. */
  wait_seconds?: number;
  /** P6-T33: nach erfolgreichem Commit optional auf den Datei-Hash beim lokalen Daemon warten. */
  wait_sync?: boolean;
  /** P15-T17 E3: Pruefbefunde quittieren [{id, grund}] (Syntax nur bei absichtlich fehlerhaftem Inhalt). */
  befunde_quittieren?: Array<{ id: string; grund?: string }>;
}): Promise<CommitBatchResult> {
  if (args.task_id !== undefined) {
    const taskPlan = await getBatchPlan(args.plan_id);
    if (!taskPlan) throw new Error(`Plan ${args.plan_id} nicht gefunden`);
    args = { ...args, task_id: await resolveProjectTaskId(taskPlan.project, args.task_id) };
  }
  // E1 (29.09.2026): wartet ein gemeinsamer Plan noch auf aktive Beitragende
  // (waiting_for_contributors), haelt wait_seconds die Anfrage serverseitig, bis alle
  // ready/no_changes melden oder inaktiv werden, und schreibt dann — echtes Warten ohne Schleife
  // beim Agenten. Dazwischen wird OHNE Sperren nachgesehen; geweckt wird per notifyPlanChange
  // (ready, no_changes, coedit_add, cancel) oder zum Zeitpunkt inaktiv_ab des naechsten Blockers.
  const seconds = Math.max(0, Math.min(LONG_POLL_MAX_SECONDS, Number(args.wait_seconds ?? 0) || 0));
  const start = Date.now();
  const deadline = start + seconds * 1000;
  const caller = resolveAgentId(args.agent_id);
  for (;;) {
    const result = await commitBatchOnce(args);
    // P6-T53: jede commit-Antwort (Erfolg, Warten, Fehler) nennt die ausgelagerten Ops des Plans samt Zustand.
    Object.assign(result, await ausgelagertFeld(args.plan_id));
    // P22-T264 (34558 (3)): passt ein Web-Editor-User-Plan nicht (Drift, gescheiterte Op, Pruefsperre, FS-Drift), bleibt er offen und
    // der Grund geht an den User (User-Inbox). Andere Plaene: keine Wirkung.
    if (!result.success && result.status !== 'waiting_for_contributors') await meldeEditorUserPlanFehler(args.plan_id, result, caller);
    // P22-T199 (Luecke 4): ohne Gate gibt es nichts zu warten - wait_seconds wird ignoriert, die Antwort sagt es.
    if (result.coedit_methode === 'ohne_gate' && seconds > 0) {
      result.message = `${result.message ?? ''} Hinweis: wait_seconds wird bei Schalter coedit_ohne_gate EIN ignoriert (kein Warten; commit schreibt sofort alle gueltigen Ops).`.trim();
    }
    // P15-T22 Ziel 2: endgueltiges Diff an die file_versions des Batches haengen — nebenlaeufig nach dem
    // COMMIT, verzoegert und gefaehrdet den commit nicht (Fehler nur im Log; fehlt es, rechnet history/
    // get_version es beim Lesen nach).
    // P22-T199: Teilcommit ohne Gate hat eine eigene batch_id (sonst batch_id = plan_id, unveraendert).
    if (result.success) diffNachCommitPlanen(result.batch_id);
    // P6-T55: Waits, deren Quell- UND Zielplan jetzt abgeschlossen sind, sichern (falls Ops nicht beigetragen) und schliessen.
    // Nebenlaeufig nach dem COMMIT, gefaehrdet ihn nicht; dynamischer Import wegen Zyklus intern-waits -> file-batch.
    if (result.success) void import('./intern-waits.js').then((m) => m.schliesseErledigteWaits(args.plan_id))
      .catch((error) => console.error('[file-batch] P6-T55: erledigte Waits nicht geschlossen (non-blocking):', (error as Error).message));
    // P15-T36 Teil 2: kein Abbruch, aber ein Hinweis, welche .env-Variablen mit Wert der commit ueberschrieben
    // oder entfernt hat (nur Namen; Stand vor dem commit aus file_versions des Batches).
    if (result.success) {
      let syncStatus: Map<string, CommitSyncStatus> | undefined;
      if (args.wait_sync === true) {
        const planProjekt = (await getPool().query<{ project: string }>(
          'SELECT project FROM file_batch_plans WHERE id = $1::bigint', [result.plan_id],
        )).rows[0]?.project;
        syncStatus = planProjekt
          ? await commitDateienAufPlatteWarten(planProjekt, result.files, commitSyncWartezeitMs())
          : new Map(result.files.map((datei) => [datei.file_path, 'unbekannt' as const]));
      }
      const files = result.files.map((datei) => ({ ...datei, auf_platte: syncStatus?.get(datei.file_path) ?? 'unbekannt' as const }));
      const mitSyncStatus = {
        ...result,
        files,
        sync_hinweis: args.wait_sync === true
          ? 'Auf Platte beschreibt den Hashvergleich des verbundenen lokalen Daemons; ohne eindeutige Daemon-Antwort bleibt der Status unbekannt.'
          : 'PG->FS-Sync laeuft asynchron; ohne lokale Daemon-Bestaetigung ist auf_platte unbekannt. Vor lokaler Ausfuehrung kurz warten.',
        // P6-T44: fs_pruefung bleibt der Pre-Flight-Stand, gekennzeichnet; nach_commit nennt den Stand danach.
        // P6-T52: Hashes je Kennung ausblenden (Schalter fs_hashes_ausblenden, fuer den Aufrufer).
        ...(result.fs_pruefung ? { fs_pruefung: await fsPruefungFuerAntwort(
          (await getPool().query<{ project: string }>('SELECT project FROM file_batch_plans WHERE id = $1::bigint', [result.plan_id]).catch(() => ({ rows: [] as Array<{ project: string }> }))).rows[0]?.project ?? null,
          fsPruefungNachCommit(result.fs_pruefung, files)) } : {}),
      };
      const envListe = await envHinweiseFuerBatch(result.batch_id).catch(() => [] as string[]);
      return envListe.length > 0 ? { ...mitSyncStatus, env_hinweise: envListe } : mitSyncStatus;
    }
    if (result.status !== 'waiting_for_contributors') return result;
    let blockers = result.waiting_for ?? [];
    for (;;) {
      const rest = deadline - Date.now();
      if (rest <= 0) {
        return seconds > 0 ? { ...result, waited_seconds: Math.round((Date.now() - start) / 100) / 10 } : result;
      }
      const bisInaktiv = Math.min(...blockers.map((b) => new Date(b.inaktiv_ab).getTime() - Date.now()));
      await sleepOrWake(Math.max(100, Math.min(LONG_POLL_INTERVAL_MS, rest, bisInaktiv + 50)));
      const plan = (await getPool().query<{ project: string; owner_agent_id: string | null; owner_identity_id?:string|null; status: string; expected_hashes: Record<string, string> }>(
        `SELECT project, owner_agent_id, owner_identity_id, status::text AS status, expected_hashes FROM file_batch_plans WHERE id = $1::bigint`,
        [args.plan_id],
      )).rows[0];
      if (!plan || plan.status !== 'open') break;
      blockers = await readyGateBlockers(getPool(), { id: args.plan_id, project: plan.project, owner_agent_id: plan.owner_agent_id, owner_identity_id: plan.owner_identity_id, expected_hashes: plan.expected_hashes }, caller);
      if (blockers.length === 0) break;
    }
  }
}

/** P15-T31: Co-Edit-Metadaten aus einer Wait-Op entfernen, damit sie direkt in files(plan) passt. */
export function opZumNeuPlanen(op: FileBatchOp): FileBatchOp {
  const sauber: Record<string, unknown> = {};
  for (const [schluessel, wert] of Object.entries(op as unknown as Record<string, unknown>)) {
    if (schluessel === 'agent_id' || schluessel.startsWith('coedit_')) continue;
    sauber[schluessel] = wert;
  }
  return sauber as unknown as FileBatchOp;
}

/**
 * P15-T31: Antwort fuer einen commit bzw. auto_commit, der NICHTS geschrieben hat, weil der Plan
 * (bzw. jeder der Plaene) keine Op enthaelt. Schreibt nichts, aendert keinen Status.
 *  - wartet:     offene Waits leben noch (der Primaeragent haelt seine Reservierung) — warten.
 *  - abgelaufen: mindestens ein Wait ist tot (totWaitSql) — dieselben Ops neu planen, der Traeger
 *                wird wiederverwendet (P15-T27); die Ops stehen in ops_zum_neu_planen.
 *  - leer:       keine Op und kein offener Wait — es gab nichts zu schreiben; Plan verwerfen.
 * Mehrere Plaene (auto_commit ueber mehrere Dateien): abgelaufen vor wartet vor leer.
 */
export async function nichtsGeschriebenBefund(
  planIds: string | string[],
  anlass: 'commit' | 'auto_commit' = 'commit',
): Promise<Extract<CommitBatchResult, { success: false }>> {
  const ids = uniqueStrings(Array.isArray(planIds) ? planIds : [planIds]);
  const res = await getPool().query<{
    plan_id: string; wait_token: string; primary_agent: string; shared_files: string[];
    wait_status: string; target_plan_id: string | null; deferred_ops: FileBatchOp[];
  }>(
    `SELECT w.source_plan_id::text AS plan_id, w.wait_token::text AS wait_token, w.primary_agent, w.shared_files,
            CASE WHEN ${totWaitSql('w')} THEN 'expired' ELSE w.status END AS wait_status,
            w.primary_plan_id::text AS target_plan_id, w.deferred_ops
       FROM file_batch_waits w
      WHERE w.source_plan_id = ANY($1::bigint[]) AND w.status <> 'closed'
      ORDER BY w.source_plan_id, w.created_at, w.wait_token`,
    [ids],
  );
  const waits: NichtsGeschriebenWait[] = res.rows.map((row) => ({
    plan_id: row.plan_id, wait_token: row.wait_token, primary_agent: row.primary_agent,
    shared_files: row.shared_files, wait_status: row.wait_status, target_plan_id: row.target_plan_id,
    ops: Array.isArray(row.deferred_ops) ? row.deferred_ops.length : 0,
  }));
  const tot = res.rows.filter((row) => row.wait_status === 'expired');
  const grund: NichtsGeschriebenGrund = tot.length > 0 ? 'abgelaufen' : waits.length > 0 ? 'wartet' : 'leer';
  const planText = ids.length === 1 ? `Plan ${ids[0]}` : `Plaene ${ids.join(', ')}`;
  const opsGesamt = waits.reduce((summe, wait) => summe + wait.ops, 0);
  const auf = uniqueStrings(waits.map((wait) => wait.primary_agent)).join(', ');
  const dateien = uniqueStrings(waits.flatMap((wait) => wait.shared_files)).join(', ');
  const vorsatz = `NICHTS GESCHRIEBEN${anlass === 'auto_commit' ? ' (auto_commit)' : ''}: ${planText}`;
  const opsZumNeuPlanen = tot.flatMap((row) => (Array.isArray(row.deferred_ops) ? row.deferred_ops : []).map(opZumNeuPlanen));
  let message: string;
  let wasTun: string;
  if (grund === 'abgelaufen') {
    const totAuf = uniqueStrings(tot.map((row) => row.primary_agent)).join(', ');
    message = `${vorsatz} enthaelt keine Op. Deine Op(s) liegen in ${tot.length} Co-Edit-Wait(s), die auf ${totAuf} warten — `
      + `dessen Reservierung ist abgelaufen, freigegeben oder der Agent ist abgemeldet. Dieser Wait loest sich nie mehr (wait_status expired), `
      + `die Op(s) sind NICHT geschrieben.`;
    wasTun = `Dieselben Ops erneut planen: files(action:"plan", ops:<ops_zum_neu_planen>) — liegt noch ein leerer Traeger auf den Dateien, `
      + `wird er wiederverwendet (reused_carrier), die Ops landen direkt im Plan; danach files(action:"commit", plan_id) oder gleich auto_commit:true. `
      + `Den Traeger vorher NICHT verwerfen (cancel schliesst seine Waits). ops_zum_neu_planen enthaelt die Ops vollstaendig.`;
  } else if (grund === 'wartet') {
    message = `${vorsatz} ist ein leerer Traeger: ${opsGesamt} Op(s) warten im Co-Edit-Wait auf ${auf} (Datei(en) ${dateien}) `
      + `und sind NICHT geschrieben.`;
    wasTun = `Warten statt neu planen: files(action:"plan_status", plan_id:"${waits[0]?.plan_id ?? ids[0]}", wait_seconds:50) bzw. `
      + `files(action:"shared_plan_status", wait_token, wait_seconds:50) — Long-Poll, wacht bei Zielplan, Ablauf oder Aenderung auf. `
      + `Steht target_plan_id (Event PLAN_READY): dort mit coedit_add beitragen und coedit_ready melden. Wird der Wait expired, `
      + `dieselben Ops neu planen (der Traeger wird wiederverwendet). Den Traeger NICHT verwerfen — cancel schliesst die Waits samt deinen Ops.`;
  } else {
    message = `${vorsatz} enthaelt keine Op und keinen offenen Wait — es gab nichts zu schreiben.`;
    wasTun = `Pruefen, ob die Aenderung woanders liegt (merged_into der plan-Antwort, files(action:"history")). `
      + `Den leeren Plan verwerfen: files(action:"cancel", plan_id:"${ids[0]}").`;
  }
  return {
    success: false,
    plan_id: ids[0] ?? '',
    status: 'open',
    error: 'nothing_written',
    nichts_geschrieben: true,
    committed: 0,
    grund,
    ...(waits.length > 0 ? { waits } : {}),
    ...(opsZumNeuPlanen.length > 0 ? { ops_zum_neu_planen: opsZumNeuPlanen } : {}),
    was_tun: wasTun,
    message: `${message} ${wasTun}`,
  };
}

async function commitBatchOnce(args: {
  auto_commit?: boolean;
  plan_id: string;
  agent_id?: string;
  task_id?: string;
  agent_note?: string;
  befunde_quittieren?: Array<{ id: string; grund?: string }>;
}): Promise<CommitBatchResult> {
  const pool = getPool();

  // Plan laden
  const planRes = await pool.query<FileBatchPlanRow>(
    `SELECT id::text AS id, project, owner_agent_id, owner_identity_id, committed_by_identity_id, cancelled_by_identity_id, ops, expected_hashes, previews,
            status, open_for_coedit, notify_channel, reason,
            expires_at::text AS expires_at,
            created_at::text AS created_at,
            committed_at::text AS committed_at
     FROM file_batch_plans WHERE id = $1`,
    [args.plan_id],
  );
  if (planRes.rows.length === 0) {
    return {
      success: false,
      plan_id: args.plan_id,
      status: 'cancelled',
      error: 'plan_not_found',
      message: `Plan ${args.plan_id} nicht gefunden.`,
    };
  }
  const plan = planRes.rows[0];
    if(plan) pruefePlanBezug(plan);

  if (plan.status === 'committed') {
    return {
      success: false,
      plan_id: args.plan_id,
      status: 'committed',
      error: 'already_committed',
      message: `Plan ${args.plan_id} wurde bereits committed.`,
    };
  }
  if (plan.status === 'cancelled') {
    return {
      success: false,
      plan_id: args.plan_id,
      status: 'cancelled',
      error: 'cancelled',
      message: `Plan ${args.plan_id} ist abgebrochen.`,
    };
  }
  if (plan.status === 'stale') {
    return {
      success: false,
      plan_id: args.plan_id,
      status: 'stale',
      error: 'stale',
      message: `Plan ${args.plan_id} war bereits stale (Datei wurde aussen aendert seit dem Plan).`,
    };
  }
  if (plan.status === 'conflict') {
    return {
      success: false,
      plan_id: args.plan_id,
      status: 'conflict',
      error: 'conflict',
      message: `Plan ${args.plan_id} hat einen terminalen Co-Edit-Konflikt; cancel + replan erforderlich.`,
    };
  }
  const caller = resolveAgentId(args.agent_id);
  const opAutoren = uniqueStrings((Array.isArray(plan.ops) ? plan.ops : [])
    .map((op) => opAgentKey(op,plan))
    .filter(Boolean));
  let beteiligt = caller !== null && fileCallerKey(plan.project,caller) === ownerAgentKey(plan);
  if (caller && (!aktuelleAgentIdentityId(plan.project,caller) || aktuellerAgentPrincipal()?.art === 'identity') && darfKoordinatorOderUser(caller)) beteiligt = true;
  if (caller && opAutoren.includes(fileCallerKey(plan.project,caller))) beteiligt = true;
  // P22-T264 (34558 (1)): belegten Web-Editor-User-Plan darf jeder aktive Projektagent mit Ausweis committen (Ansage nur im Channel,
  // keine gespeicherte Zuweisung). Kein allgemeines Fremdplanrecht: gilt nur fuer editor_userplan.
  const editorUserPlan = await istEditorUserPlan(args.plan_id);
  if (caller && !beteiligt && editorUserPlan && await aktiverProjektAgent(plan.project)) beteiligt = true;
  if (caller && !beteiligt) {
    const wait = await pool.query<{ beteiligt: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM file_batch_waits
          WHERE project = $1 AND ${fileCallerSql('waiting_agent','waiting_identity_id','$2')}
            AND (source_plan_id = $3::bigint OR primary_plan_id = $3::bigint)
       ) AS beteiligt`,
      [plan.project, caller, args.plan_id],
    );
    beteiligt = wait.rows[0]?.beteiligt === true;
  }
  // Ohne agent_id gilt dieselbe Sicherheitsregel wie bei cancel: nur ein Plan
  // ohne Ops fremder Autoren darf durch den nicht zuordenbaren Aufrufer laufen.
  const fremdeAutoren = opAutoren.filter((autor) => autor !== ownerAgentKey(plan));
  const ohneIdentitaetErlaubt = caller === null && fremdeAutoren.length === 0;
  if (!beteiligt && !ohneIdentitaetErlaubt) {
    const eigeneOffenePlaene = caller
      ? (await pool.query<{ plan_id: string; project: string }>(
        `SELECT id::text AS plan_id, project
           FROM file_batch_plans
          WHERE project = $1 AND ${fileCallerSql('owner_agent_id','owner_identity_id','$2')} AND status = 'open'
          ORDER BY created_at DESC, id DESC
          LIMIT 10`,
        [plan.project, caller],
      )).rows
      : [];
    const ownerText = plan.owner_agent_id ?? 'unbekannt';
    const eigeneText = eigeneOffenePlaene.length > 0
      ? eigeneOffenePlaene.map((p) => p.plan_id).join(', ')
      : 'keine';
    return {
      success: false,
      plan_id: args.plan_id,
      status: 'open',
      error: 'fremder_plan',
      owner_agent_id: plan.owner_agent_id,
    ...(plan.owner_identity_id ? {owner_identity_id:plan.owner_identity_id} : {}),
      caller_agent_id: caller,
      ...(aktuelleAgentIdentityId(plan.project,caller) ? {caller_identity_id:aktuelleAgentIdentityId(plan.project,caller)} : {}),
      eigene_offene_plaene: eigeneOffenePlaene,
      message: `Fremder Plan: Owner ist ${ownerText}; Aufrufer ${caller ?? 'ohne agent_id'} ist nicht beteiligt. Deine offenen Plaene: ${eigeneText}. Pruefe die Plan-ID und committe einen eigenen Plan.`,
    };
  }
  // P22-T199: Schalter coedit_ohne_gate EIN und gemeinsamer Plan mit MEHREREN Autoren (E1) -> commit ohne Gate
  // (commitOhneGate): gescheiterte Ops, Pruefbefunde, Konflikte und nicht bereite Beitragende sperren nichts. Plaene mit
  // einem Autor und Schalter AUS laufen unveraendert weiter unten.
  const ohneGate = await ohneGatePlan(plan);
  const failedOps = failedOpsOf(plan.previews);
  if (!ohneGate && failedOps.length > 0) {
    return {
      success: false,
      plan_id: args.plan_id,
      status: 'open',
      error: 'plan_has_failed_ops',
      failed_ops: failedOps,
      message: `Plan ${args.plan_id} enthaelt ${failedOps.length} gescheiterte Op(s) und ist nicht committbar. ` +
        `Korrigieren: files(action:"plan_update", plan_id:"${args.plan_id}", op_index:<index>, ops:[...]) oder verwerfen: files(action:"cancel").`,
    };
  }

  // P15-T31: ein Plan ohne Op schreibt nichts. Vorher meldete der commit eines leeren Traegers
  // success mit committed 0 und setzte ihn auf 'committed' — der Agent hielt das fuer einen
  // Schreiberfolg, und der Wait mit seinen Ops verlor seinen Traeger. Jetzt: nothing_written mit
  // Grund, Plan und Waits bleiben offen. Ausnahme: an diesen Plan gebundene Beitragende (er ist
  // ZIEL eines Waits) — dann entscheidet wie bisher der Co-Edit-Pfad (waiting_for_contributors).
  if (!Array.isArray(plan.ops) || plan.ops.length === 0) {
    const gebunden = await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM file_batch_waits WHERE primary_plan_id = $1::bigint AND status <> 'closed'`,
      [args.plan_id],
    );
    if (Number(gebunden.rows[0]?.n ?? 0) === 0) return nichtsGeschriebenBefund(args.plan_id, 'commit');
  }

  // Nur echte gemeinsame Plaene wechseln in den dedizierten CE-4-TX-Pfad.
  // Verlinkte Waits (auch abgelaufene) und aktive, noch unlinked Waits fuer Owner+Pfade
  // werden erkannt. Dadurch kann coedit_add nicht zwischen Gate-Check und Commit
  // unbemerkt einen vorhandenen Wait an diesen Plan haengen.
  const planPaths = Object.keys(plan.expected_hashes);
  const coeditWaitCount = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count
       FROM file_batch_waits
      WHERE primary_plan_id = $1::bigint
         OR ($2::text IS NOT NULL
             AND project = $3 AND ${fileAgentSql('primary_agent','primary_identity_id','$2',plan.owner_identity_id)}
             AND primary_plan_id IS NULL AND expires_at > NOW()
             AND shared_files && $4::text[])`,
    [args.plan_id, plan.owner_agent_id, plan.project, planPaths],
  );
  // P15-T17 E3: Pruefbefunde gegen den aktuellen Stand neu bauen (Drift, neue Beitraege, Quittierungen) -
  // ein offener error-Befund an einer Op sperrt den commit, BEVOR etwas geschrieben wird.
  let commitArgs = args;
  // P16-T23: Pruefdateien des Plans fuer den Nachlauf nach dem Schreiben (nur bei Schalter EIN wirksam).
  let nachlaufDateien: PruefDatei[] | undefined;
  if (!ohneGate && Array.isArray(plan.ops) && plan.ops.length > 0) {
    const pruef = await pruefeVorCommit(args.plan_id, args.befunde_quittieren, { project: plan.project, owner: plan.owner_agent_id, args: { ...args } });
    if (pruef.sperre) return pruef.sperre;
    nachlaufDateien = pruef.dateien;
    if (pruef.vermerk && !(args.agent_note ?? '').includes(pruef.vermerk)) {
      commitArgs = { ...args, agent_note: [args.agent_note, pruef.vermerk].filter(Boolean).join(' ') };
    }
  }
  // P22-T264 (34558 (2)): die Historie zeigt den User als Autor und den committenden Agenten (file_versions.agent_note).
  if (editorUserPlan) {
    const vermerk = `Autor: user (Web-Editor-User-Plan ${args.plan_id}); Committer: ${caller ?? 'unbekannt'}.`;
    commitArgs = { ...commitArgs, agent_note: [commitArgs.agent_note, vermerk].filter(Boolean).join(' ') };
  }
  const distinctOpAgents = new Set(plan.ops.map((op) => opAgentKey(op,plan)));
  // Mehrere Tasks an derselben Datei brauchen je Task einen atomaren Snapshot.
  const tasksJeDatei = new Map<string, Set<string | undefined>>();
  for (const op of plan.ops) for (const path of touchedPaths(op)) {
    const tasks = tasksJeDatei.get(path) ?? new Set<string | undefined>();
    tasks.add(op.task_id ?? args.task_id);
    tasksJeDatei.set(path, tasks);
  }
  const mehrereTasks = [...tasksJeDatei.values()].some((tasks) => tasks.size > 1);
  let fs_pruefung:FsPruefung;
  try {fs_pruefung=await pruefeFsDrift(plan.project,plan.ops.flatMap(touchedPaths));}
  catch(err) {
    if(err instanceof FsDriftFehler)return {success:false,plan_id:args.plan_id,status:'open',error:'fs_drift',geschrieben:false,fs_pruefung:err.fs_pruefung,message:err.message};
    throw err;
  }
  const result=ohneGate ? await commitOhneGate(commitArgs) : Number(coeditWaitCount.rows[0]?.count ?? 0)>0||distinctOpAgents.size>1||mehrereTasks
    ? await commitCoeditBatch(commitArgs,JSON.stringify([plan.ops,plan.expected_hashes])) : await commitLegacyLocked(commitArgs,plan);
  // P16-T23: geschrieben -> nichts starten, nur vormerken; die Antwort nennt den fertigen Aufruf build_pruefen
  // (Nachlauf-Schalter; sonst null, Antwort unveraendert).
  const vorgemerkt = result.success && nachlaufDateien
    ? await merkeBuildNachlaufVor(plan.project, args.plan_id, caller ?? plan.owner_agent_id, nachlaufDateien, (e) => speichereNachlaufErgebnis(args.plan_id, e))
    : null;
  // P6-T52: Erfolg -> commitBatch kuerzt nach fsPruefungNachCommit; sonst (z. B. waiting_for_contributors) hier.
  return {...result,fs_pruefung:result.success ? fs_pruefung : await fsPruefungFuerAntwort(plan.project,fs_pruefung),...(vorgemerkt ? { build_pruefen: vorgemerkt } : {})};
}

/**
 * Legacy-Commit unter Zeilensperre des Plans (28.09.2026). Frueher lief er ohne Sperre:
 * ein coedit_add zwischen Laden und 'committed' haengte Ops an, die nie geschrieben
 * wurden, und zwei gleichzeitige commits desselben Plans schrieben doppelt. Jetzt
 * wartet ein coedit_add auf die Sperre und landet danach im Folgeplan; ein zweiter
 * commit sieht 'committed'. Hat sich der Plan zwischen Laden und Sperre geaendert,
 * beginnt der commit neu (Routing wird neu entschieden).
 */
type LegacyCommitTransaktion = DateiSchreibTransaktion & { committedAt?: string };

async function commitLegacyLocked(
  args: { plan_id: string; agent_id?: string; task_id?: string; agent_note?: string; auto_commit?: boolean },
  plan: FileBatchPlanRow,
): Promise<CommitBatchResult> {
  const lockClient = await getPool().connect();
  const transaktion: LegacyCommitTransaktion = { client: lockClient, nachCommit: [] };
  let result: CommitBatchResult | null = null;
  let commitVersucht = false;
  let commitFehler: unknown;
  let verbindungVerwerfen = false;
  try {
    await lockClient.query('BEGIN');
    const locked = await lockClient.query<{ status: FileBatchStatus; ops_count: number; ops: FileBatchOp[]; expected_hashes: Record<string,string> }>(
      `SELECT status, ops, expected_hashes, jsonb_array_length(ops) AS ops_count FROM file_batch_plans WHERE id = $1::bigint FOR UPDATE`,
      [args.plan_id],
    );
    const row = locked.rows[0];
    if (!row || row.status !== 'open' || Number(row.ops_count) !== plan.ops.length || JSON.stringify([row.ops,row.expected_hashes]) !== JSON.stringify([plan.ops,plan.expected_hashes])) {
      await lockClient.query('ROLLBACK');
    } else {
      await lockFilesForPlanning(lockClient, plan.project, Object.keys(plan.expected_hashes));
      result = await commitLegacyBody(args, plan, transaktion);
      commitVersucht = true;
      const abschluss = await lockClient.query('COMMIT');
      if (abschluss.command === 'ROLLBACK') throw new Error('Datenbank hat den Commit zurückgerollt');
    }
  } catch (error) {
    if (commitVersucht) {
      verbindungVerwerfen = true;
      commitFehler = error;
    } else {
      await lockClient.query('ROLLBACK').catch(() => { verbindungVerwerfen = true; });
      throw error;
    }
  } finally {
    lockClient.release(verbindungVerwerfen);
  }

  if (!result) return commitBatchOnce(args);
  if (verbindungVerwerfen) {
    // Der Server kann COMMIT ausgeführt haben, bevor die Verbindung abbrach.
    // Nur der in dieser Transaktion gesetzte Zeitstempel bestätigt unser Ergebnis.
    const bestaetigt = result.success && transaktion.committedAt !== undefined &&
      await getPool().query(
        `SELECT 1 FROM file_batch_plans
          WHERE id = $1::bigint AND project = $2 AND status = 'committed' AND committed_at = $3::timestamptz`,
        [plan.id, plan.project, transaktion.committedAt],
      ).then((r: { rowCount: number | null }) => r.rowCount === 1, () => false);
    if (!bestaetigt) {
      throw new Error(`Commit für Plan ${plan.id} konnte nicht bestätigt werden. Erst files(plan_status) prüfen.`, { cause: commitFehler });
    }
  }

  notifyPlanChange();
  for (const arbeit of transaktion.nachCommit) {
    try { await arbeit(); }
    catch (error) { console.error('[file-batch] Nacharbeit nach Commit fehlgeschlagen:', plan.id, (error as Error).message); }
  }
  return result;
}

async function commitLegacyBody(
  args: { plan_id: string; agent_id?: string; task_id?: string; agent_note?: string; auto_commit?: boolean },
  plan: FileBatchPlanRow,
  transaktion: LegacyCommitTransaktion,
): Promise<CommitBatchResult> {
  const lockClient = transaktion.client;

  // Konsistenz-Check: Hash der Datei jetzt = expected_hash zum Plan-Zeitpunkt?
  const conflicts: CommitConflictDetail[] = [];
  const aktuelleDateien = await lockClient.query<{ file_path: string; content: string | null }>(
    `SELECT file_path, content FROM code_files
      WHERE project = $1 AND file_path = ANY($2::text[]) AND deleted_at IS NULL
      ORDER BY file_path FOR UPDATE`,
    [plan.project, Object.keys(plan.expected_hashes)],
  );
  const aktuelleInhalte = new Map<string, string | null>(
    aktuelleDateien.rows.map((row: { file_path: string; content: string | null }) => [row.file_path, row.content]),
  );
  const currentBuffers = new Map<string, string>();
  for (const [filePath, expectedHash] of Object.entries(plan.expected_hashes)) {
    const fileResult = aktuelleInhalte.get(filePath) ?? null;
    const actualContent = fileResult ?? '';
    const actualHash = contentHash(actualContent);
    currentBuffers.set(filePath, actualContent);
    if (actualHash !== expectedHash) {
      conflicts.push({
        file_path: filePath,
        expected_hash: expectedHash,
        actual_hash: actualHash,
        reason: fileResult !== null ? 'modified_outside_plan' : 'file_missing',
      });
    }
  }

  if (conflicts.length > 0) {
    // P22-T264 (34569 b): ein Web-Editor-User-Plan bleibt bei Drift offen (kein stale, kein Rebase); commitBatch meldet den Grund an den User.
    if (await istEditorUserPlan(args.plan_id)) {
      return {
        success: false, plan_id: args.plan_id, status: 'open', error: 'editor_userplan_drift', conflicts,
        message: `${conflicts.length} Datei(en) wurden seit dem Abbild des Users geaendert. Der User-Plan bleibt offen, der Grund geht an den User (Inbox). Kein Rebase.`,
      };
    }
    await lockClient.query(
      `UPDATE file_batch_plans SET status = 'stale' WHERE id = $1`,
      [args.plan_id],
    );
    return {
      success: false,
      plan_id: args.plan_id,
      status: 'stale',
      error: 'stale',
      conflicts,
      message: `${conflicts.length} Datei(en) wurden seit dem Plan extern geaendert. Plan ist stale — neu plannen.`,
    };
  }

  // Re-Apply Ops auf den AKTUELLEN Stand (Hashes matchen → Stand identisch zu Plan-Zeitpunkt).
  // Die Buffer-Map nutzt jetzt PreparedFile (mit deleted/wasNewlyCreated-Flags) damit der
  // Write-Loop fuer delete/move/copy die richtige DB-Operation waehlen kann.
  const finalBuffers = new Map<string, PreparedFile>();
  for (const [filePath, expectedHash] of Object.entries(plan.expected_hashes)) {
    const content = currentBuffers.get(filePath) ?? '';
    finalBuffers.set(filePath, new PreparedFile(content, expectedHash));
  }
  // Re-Apply muss IDENTISCH zu planBatch ablaufen — d.h. erneuter Auto-Shift. P15-T22: dieselbe
  // Anwende-Schleife wie Trockenlauf, gemeinsamer commit und Plan-Schatten (wendeOpsAn); prepareOpsForApply
  // ergibt aus plan.ops (Original-Reihenfolge) dieselbe Apply-Reihenfolge wie im Trockenlauf.
  // V2 ohne Grenze: Zeilen-Spleiss je Op, landet beim Abschluss in previews[].zeilen.
  const reapply = wendeOpsAn(finalBuffers, plan.ops, { zeilen: true, weiterBeiFehler: false });
  const zeilenJeOp = reapply.zeilen;
  if (reapply.fehler.length > 0) {
    // Sollte eigentlich nicht passieren wenn Plan sauber war — defensive Behandlung.
    return {
      success: false,
      plan_id: args.plan_id,
      status: 'stale',
      error: 'reapply_failed',
      message: `Re-Apply von Op ${reapply.fehler[0].index} fehlgeschlagen: ${reapply.fehler[0].message}`,
    };
  }

  // Schreiben mit batch_id=plan.id — file_versions-Snapshots tragen die Batch-ID.
  const writtenFiles: Array<{ file_path: string; size: number; hash: string; created: boolean; deleted?: boolean }> = [];
  const batchIdNum = Number(args.plan_id);
  const batchIdSafe = Number.isFinite(batchIdNum) && batchIdNum <= Number.MAX_SAFE_INTEGER ? batchIdNum : undefined;

  // Pro Datei: erste Op im Plan, deren reason gesetzt ist, gewinnt — sonst Top-Level reason.
  const reasonPerFile = new Map<string, string | undefined>();
  const taskIdPerFile = new Map<string, string>();
  for (const op of plan.ops) {
    for (const path of touchedPaths(op)) if (op.task_id && !taskIdPerFile.has(path)) taskIdPerFile.set(path, op.task_id);
    if (op.reason && !reasonPerFile.has(op.file_path)) {
      reasonPerFile.set(op.file_path, op.reason);
    }
    // Sekundaerer Pfad bei move/copy soll auch reason erben (gleicher reason wie src).
    if (op.reason && op.new_path && !reasonPerFile.has(op.new_path)) {
      reasonPerFile.set(op.new_path, op.reason);
    }
  }
  const fallbackReason = plan.reason ?? undefined;

  for (const [filePath, buf] of finalBuffers) {
    const expectedHash = plan.expected_hashes[filePath];
    const existedBefore = expectedHash !== EMPTY_CONTENT_HASH;
    const effectiveReason = reasonPerFile.get(filePath) ?? fallbackReason;
    const effectiveTaskId = taskIdPerFile.get(filePath) ?? args.task_id;

    if (buf.deleted) {
      if (!existedBefore) {
        // Existed not before, in-batch erstellt + geloescht: nichts zu tun.
        continue;
      }
      // softDelete + Marker-Snapshot mit ALTEM Inhalt fuer restore_batch.
      await softDeleteFile(plan.project, filePath, lockClient);
      const oldContent = currentBuffers.get(filePath) ?? '';
      const oldSize = Buffer.byteLength(oldContent, 'utf8');
      const marker = await lockClient.query<{ id: string }>(
        `INSERT INTO file_versions (project, file_path, content, content_hash, edit_action, agent_id, batch_id, size_bytes, reason, task_id, author_identity_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, ${fileIdentitySql(aktuelleAgentIdentityId(plan.project,args.agent_id))}) RETURNING id::text AS id`,
        [plan.project, filePath, oldContent, contentHash(oldContent), `batch:${args.plan_id}:delete`, resolveAgentId(args.agent_id), batchIdSafe ?? null, oldSize, effectiveReason ?? null, effectiveTaskId ?? null],
      );
      for (const row of marker.rows) transaktion.nachCommit.push(() => {
        merkeFileTaskVersion({ id: row.id, file_path: filePath, task_id: effectiveTaskId ?? null });
      });
      writtenFiles.push({ file_path: filePath, size: 0, hash: EMPTY_CONTENT_HASH, created: false, deleted: true });
    } else if (!existedBefore) {
      // Datei wurde in dieser Batch erstellt (create | move-target | copy-target).
      await createFileInPg(plan.project, filePath, buf.finalContent, args.agent_id, effectiveReason, batchIdSafe, `batch:${args.plan_id}:create`, effectiveTaskId ? { task_id: effectiveTaskId } : undefined, undefined, transaktion);
      writtenFiles.push({
        file_path: filePath,
        size: Buffer.byteLength(buf.finalContent, 'utf8'),
        hash: buf.finalHash,
        created: true,
      });
    } else if (buf.finalHash !== expectedHash) {
      // Bestehende Datei wurde im Plan editiert.
      await updateFileInPg(plan.project, filePath, buf.finalContent, args.agent_id, `batch:${args.plan_id}`, batchIdSafe, effectiveReason, effectiveTaskId ? { task_id: effectiveTaskId } : undefined, undefined, transaktion);
      writtenFiles.push({
        file_path: filePath,
        size: Buffer.byteLength(buf.finalContent, 'utf8'),
        hash: buf.finalHash,
        created: false,
      });
    }
    // sonst: Datei war im Plan aber unveraendert (z.B. nur als move-src in der Op-Liste,
    // schon ueber den 'deleted' branch behandelt) — keine Aktion noetig.
  }


  // IDEA-6: agent_note auf alle in dieser Batch geschriebenen file_versions-Rows propagieren.
  if (args.agent_note && batchIdSafe !== undefined) {
    await lockClient.query(
      `UPDATE file_versions SET agent_note = $1 WHERE batch_id = $2`,
      [args.agent_note, batchIdSafe],
    );
  }

  // clock_timestamp statt NOW(): NOW() waere der Beginn der Sperr-Transaktion, bei grossen
  // Dateien Sekunden frueher — reservation_release vergleicht released_at mit committed_at.
  const abgeschlossen = await lockClient.query<{ committed_at: string }>(
    `UPDATE file_batch_plans SET status = 'committed', ${args.auto_commit === true ? 'auto_commit = true, ' : ''}committed_at = clock_timestamp(), committed_by_identity_id=${fileIdentitySql(aktuelleAgentIdentityId(plan.project,args.agent_id))},
            reason = CONCAT_WS(' ', reason, $2::text), previews = $3::jsonb WHERE id = $1 RETURNING committed_at::text AS committed_at`,
    [
      args.plan_id,
      `[committed von ${resolveAgentId(args.agent_id) ?? 'unbekannt'}]`,
      JSON.stringify(setzeZeilenNach(
        plan.ops.map((op, index) => {
          const basis = Array.isArray(plan.previews) ? plan.previews : [];
          const preview = basis[index]?.index === index ? basis[index] : (basis.find((p) => p?.index === index) ?? { index, file_path: op.file_path, action: op.action, ok: true });
          const zeilen = zeilenJeOp.get(index);
          return zeilen ? { ...preview, zeilen: { ...zeilen } } : preview;
        }),
        finalBuffers,
      )),
    ],
  );
  transaktion.committedAt = abgeschlossen.rows[0]?.committed_at;
  if (!transaktion.committedAt) throw new Error(`Commit-Status für Plan ${plan.id} fehlt`);
  const commitCaller = resolveAgentId(args.agent_id);
  const reservationTransfers = await rebaseCommitAuthorReservations(lockClient, plan, commitCaller);
  await notifyPlanCommitted(lockClient, plan, commitCaller, reservationTransfers);
  const legacyParticipants = [...new Set([
    plan.owner_identity_id ? null : plan.owner_agent_id,
    ...plan.ops.filter(op=>!op.author_identity_id).map((op) => op.agent_id),
  ].filter((agentId): agentId is string => Boolean(agentId)))];
  const legacyPaths = Object.keys(plan.expected_hashes);
  let legacyReleased: Array<{ agent_id: string; file_path: string }> = [];
  if (legacyPaths.length > 0 && legacyParticipants.length > 0) {
    // released_at = committed_at des Plans und plan_id = Plan: reservation_release
    // erkennt die Freigabe danach eindeutig als already_released (reason "commit").
    legacyReleased = (await lockClient.query<{ agent_id: string; file_path: string }>(
      `UPDATE file_reservations
          SET released_at = COALESCE((SELECT committed_at FROM file_batch_plans WHERE id = $4::bigint), NOW()),
              plan_id = COALESCE(plan_id, $4::bigint)
        WHERE project = $1 AND file_path = ANY($2::text[])
          AND agent_id = ANY($3::text[]) AND NOT (agent_id = ANY($5::text[]))
          AND released_at IS NULL
        RETURNING agent_id, file_path`,
      [plan.project, legacyPaths, legacyParticipants, args.plan_id, [...reservationTransfers.keys()].filter(x=>!x.startsWith('identity:')).map(eventName)],
    )).rows;
  }
  const ownPlanlessReleased = (await lockClient.query<{ agent_id: string; file_path: string }>(
    `UPDATE file_reservations SET released_at = NOW()
      WHERE project = $1 AND ${fileCallerSql('agent_id','NULL::text','$2')} AND plan_id IS NULL AND released_at IS NULL
      RETURNING agent_id, file_path`,
    [plan.project, resolveAgentId(args.agent_id)],
  )).rows.map((reservation) => ({ ...reservation, reason: 'freigegeben nach eigenem Commit' }));
  legacyReleased.push(...ownPlanlessReleased);
  legacyReleased.push(...await releaseIdentityCommitReservations(lockClient,plan.project,args.plan_id,legacyPaths,planIdentityIds(plan),[...reservationTransfers.keys()],aktuelleAgentIdentityId(plan.project,commitCaller)));
  if (legacyReleased.length > 0) transaktion.nachCommit.push(async () => {
    await replanUnblockedReservationWaits(plan.project, legacyReleased.map((r) => r.file_path));
  });

  return {
    success: true,
    plan_id: args.plan_id,
    batch_id: args.plan_id,
    committed: writtenFiles.length,
    files: writtenFiles,
    committed_ops: plan.ops.length,
    // Befund 036c979a-1: auch der Legacy-commit nennt, was er freigegeben hat.
    ...(legacyReleased.length > 0 ? { released_reservations: legacyReleased } : {}),
    // Nicht-blockierender Hinweis: committete Dateien werden noch embedded.
    ...(writtenFiles.some(f => !f.deleted)
      ? {
          embeddings_pending: true,
          embeddings_hint:
            'Struktur/Symbole (code_intel) sind sofort nutzbar. Die semantische Suche (Embeddings) ' +
            'spiegelt diese Aenderung noch nicht — laeuft im Hintergrund nach. Kein Blocker: warten ' +
            'oder mit etwas anderem weiterarbeiten; nicht extra danach suchen.',
        }
      : {}),
  };
}

/**
 * Plan abbrechen (Soft-Delete: status='cancelled').
 * committed_at bleibt NULL: es wurde nichts geschrieben (Befund 28.09.2026 —
 * Plan 6459 stand nach conflict+cancel mit gesetztem committed_at da).
 */
export interface CancelBatchResult {
  ok: boolean;
  status: FileBatchStatus;
  /** cancelled = Plan verworfen; withdrawn = nur eigene Ops zurueckgezogen, Plan bleibt; none = nichts Eigenes drin. */
  /** refused (V3) = ohne agent_id und mit fremden Ops: nichts verworfen. */
  mode?: 'cancelled' | 'withdrawn' | 'none' | 'refused';
  withdrawn_ops?: number;
  remaining_ops?: number;
  remaining_agents?: string[];
  remaining_identity_ids?:string[];
  /** withdrawn: Eintrag, der die zurueckgezogenen Ops samt Begruendung haelt. */
  record_plan_id?: string;
  /** cancelled (Runde 3): so viele eigene Waits des Plans (Traeger) wurden mit geschlossen. */
  closed_waits?: number;
  /** P6-T49: ganz verworfen durch Koordinator/User bzw. Fristablauf - Autoren fremder Ops, die mit verworfen wurden. */
  verworfen_fremd?: string[];
  /** P6-T49: cancel mit grund wollte fremde Ops verwerfen, durfte aber nicht (nur_koordinator_oder_user | grund_zu_kurz). */
  fremd_verwerfen_abgelehnt?: 'nur_koordinator_oder_user' | 'grund_zu_kurz';
}

/** P6-T49: Optionen fuer cancelBatch. Ohne Angabe gilt das bisherige Verhalten (fremde Ops bleiben immer). */
export interface CancelBatchOptionen {
  /** files(cancel) MIT grund: Koordinator/User (darfKoordinatorOderUser) verwerfen den GANZEN Plan samt fremder Ops,
   *  Grund mindestens 5 Zeichen. Andere Aufrufer: bisheriges Verhalten (nur eigene Ops) + fremd_verwerfen_abgelehnt. */
  fremdeVerwerfen?: boolean;
  /** Fristablauf (file-plan-ablauf.ts, REST-Worker): ganz verwerfen mit Zielstatus expired, ohne Rollenpruefung. */
  ablauf?: boolean;
}

/**
 * cancel (28.09.2026): niemand zerstoert fremde Arbeit. Enthaelt der Plan Ops ANDERER
 * Agenten, zieht cancel nur die eigenen Ops des Aufrufers zurueck (withdraw); der Plan
 * bleibt fuer die anderen offen (ein conflict-Plan wird dabei wieder open — der
 * Rueckzug kann den Konflikt aufloesen). Eigene Waits werden wieder beitrittsfaehig.
 * Ganz verworfen wird der Plan nur, wenn keine fremden Ops drin sind (oder ohne agent_id).
 */
export async function cancelBatch(plan_id: string, agent_id?: string, grund?: string, opt: CancelBatchOptionen = {}): Promise<CancelBatchResult> {
  const caller = resolveAgentId(agent_id);
  // P6-T49 (User 19.10.2026): ganz verworfen (auch fremde Ops) wird nur durch den Fristablauf oder ausdruecklich durch
  // Koordinator/User mit Grund. Agenten ziehen weiterhin nur ihre eigenen Ops zurueck.
  const grundOk = typeof grund === 'string' && grund.trim().length >= 5;
  const koordinatorGanz = opt.fremdeVerwerfen === true && grundOk && !!caller && darfKoordinatorOderUser(caller);
  const ganz = opt.ablauf === true || koordinatorGanz;
  const zielStatus: FileBatchStatus = opt.ablauf === true ? 'expired' : 'cancelled';
  const fremdHinweis: CancelBatchResult['fremd_verwerfen_abgelehnt'] = opt.fremdeVerwerfen === true && !ganz
    ? (grundOk ? 'nur_koordinator_oder_user' : 'grund_zu_kurz') : undefined;
  const fremdFeld = fremdHinweis ? { fremd_verwerfen_abgelehnt: fremdHinweis } : {};
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const res = await client.query<{
      project: string; status: FileBatchStatus; owner_agent_id: string | null; owner_identity_id?: string | null; ops: FileBatchOp[];
      previews: OpPreview[]; expected_hashes: Record<string, string>;
    }>(
      `SELECT project, status, owner_agent_id, owner_identity_id, ops, previews, expected_hashes
         FROM file_batch_plans WHERE id = $1::bigint FOR UPDATE`,
      [plan_id],
    );
    const plan = res.rows[0];
    if(plan) pruefePlanBezug(plan);
    if (!plan || (plan.status !== 'open' && plan.status !== 'conflict')) {
      await client.query('ROLLBACK');
      return { ok: false, status: plan?.status ?? 'cancelled' };
    }
    const authorOf = (op: FileBatchOp) => op.agent_id ?? plan.owner_agent_id ?? null;
    // V3 (29.09.2026): ohne bekannten Aufrufer (keine agent_id) weiss niemand, wessen Arbeit
    // verworfen wuerde — dann nur, wenn KEINE fremden Ops drin sind (alles vom Owner). Vorher
    // verwarf cancel ohne agent_id den ganzen Plan samt Beitraegen anderer.
    if (!caller && !ganz) {
      const fremdeAutoren = uniqueStrings(plan.ops.map((op) => opAgentKey(op,plan)).filter((agent) => agent !== ownerAgentKey(plan)));
      if (fremdeAutoren.length > 0) {
        await client.query('ROLLBACK');
        return {
          ok: false, status: plan.status, mode: 'refused', withdrawn_ops: 0,
          remaining_ops: plan.ops.length,
          remaining_agents: uniqueStrings(plan.ops.map((op) => authorOf(op) ?? '').filter(Boolean)),
        };
      }
    }
    // V1: wer betroffen ist, VOR den Aenderungen ermitteln (danach sind Waits geschlossen).
    const beteiligte = await planBeteiligte(client, {
      id: String(plan_id), project: plan.project, owner_agent_id: plan.owner_agent_id, owner_identity_id:plan.owner_identity_id, ops: plan.ops, expected_hashes: plan.expected_hashes,
    });
    const foreignIdx = plan.ops.map((op, index) => ({ op, index })).filter(({ op }) => !caller || opAgentKey(op,plan) !== fileCallerKey(plan.project,caller));
    if (caller && foreignIdx.length > 0 && !ganz) {
      const ownCount = plan.ops.length - foreignIdx.length;
      if (ownCount === 0) {
        await client.query('ROLLBACK');
        return {
          ok: false, status: plan.status, mode: 'none', withdrawn_ops: 0, ...fremdFeld,
          remaining_ops: plan.ops.length,
          remaining_agents: uniqueStrings(plan.ops.map((op) => authorOf(op) ?? '').filter(Boolean)),
        };
      }
      const remainingOps = foreignIdx.map(({ op }) => op);
      const keptPaths = new Set(remainingOps.flatMap(touchedPaths));
      const expected = Object.fromEntries(Object.entries(plan.expected_hashes).filter(([filePath]) => keptPaths.has(filePath)));
      // BUG 1 (Befund 693bbf48): die verbleibenden Ops NEU trocken laufen lassen. Die alten
      // previews trugen Konflikt-/Fehlermarken, deren eine Seite gerade zurueckgezogen wurde
      // ("Op 0 (B) und Op 2 (C)" — Op 2 gibt es nach der Neu-Indizierung gar nicht mehr);
      // der Plan war danach fuer niemanden committbar.
      const freshPreviews = await revalidatePreviews(plan.project, remainingOps, expected);
      // BUG 2: Zieht der Owner zurueck, geht der Plan an den Autor der ersten verbleibenden Op.
      // Sonst bliebe ein Agent ohne Ops Owner: er bekaeme beim erneuten Planen einen
      // Parallelplan statt eines Waits (eigene Plaene sind nie "beitretbar").
      const ownerWechselt = ownerAgentKey(plan) === fileCallerKey(plan.project,caller);
      const newOwnerIdentityId = ownerWechselt ? remainingOps[0].author_identity_id ?? null : plan.owner_identity_id;
      const newOwner = ownerWechselt
        ? (authorOf(remainingOps[0]) ?? plan.owner_agent_id)
        : plan.owner_agent_id;
      await client.query(
        `UPDATE file_batch_plans
            SET ops = $2::jsonb, previews = $3::jsonb, expected_hashes = $4::jsonb, status = 'open', op_zustaende = NULL,
                owner_agent_id = $5, owner_identity_id = ${fileIdentitySql(newOwnerIdentityId)}
          WHERE id = $1::bigint`,
        [plan_id, JSON.stringify(remainingOps), JSON.stringify(freshPreviews), JSON.stringify(expected), newOwner],
      );
      if (newOwner !== plan.owner_agent_id || newOwnerIdentityId !== plan.owner_identity_id) {
        await client.query(
          `UPDATE file_batch_waits SET primary_agent = $3, primary_identity_id = ${fileIdentitySql(newOwnerIdentityId)}, updated_at = NOW()
            WHERE project = $1 AND (primary_plan_id = $2::bigint
              OR (primary_plan_id IS NULL AND ${fileAgentSql('primary_agent','primary_identity_id','$4',plan.owner_identity_id)} AND status = 'waiting' AND shared_files && $5::text[]))`,
          [plan.project, plan_id, newOwner, plan.owner_agent_id, [...keptPaths]],
        );
        // Der neue Owner wartet nicht mehr auf sich selbst: sein Wait ist erledigt
        // (Befund 036c979a-2), sein leerer Traeger schliesst unten mit.
        await client.query(
          `UPDATE file_batch_waits SET status = 'closed', updated_at = NOW()
            WHERE primary_plan_id = $1::bigint AND ${fileAgentSql('waiting_agent','waiting_identity_id','$2',newOwnerIdentityId)}`,
          [plan_id, newOwner],
        );
      }
      // BUG 3: die eigenen Waits auf diesen Plan haben keinen Zweck mehr -> closed (ihr leerer
      // Traegerplan wird unten geschlossen). Erneut beitreten = neu planen (fuehrt hierher).
      await client.query(
        `UPDATE file_batch_waits SET status = 'closed', updated_at = NOW()
          WHERE primary_plan_id = $1::bigint AND ${fileCallerSql('waiting_agent','waiting_identity_id','$2')}`,
        [plan_id, caller],
      );
      await client.query(
        `UPDATE file_batch_waits SET status = CASE WHEN cardinality(contributed_files) + cardinality(no_change_files) > 0 THEN 'linked' ELSE 'waiting' END, updated_at = NOW()
          WHERE primary_plan_id = $1::bigint AND status = 'conflict'`,
        [plan_id],
      );
      // NICHTS loeschen (User-Vorgabe 28.09.2026): die zurueckgezogenen Ops bleiben samt
      // reason & Co. als Rueckzugsprotokoll erhalten — ein eigener, verworfener Eintrag
      // (Owner = wer, created_at = wann, reason = Grund), jede Op mit withdrawn_from.
      // Schemafrei: keine neue Spalte, nie committbar, nie beitretbar, nicht in open_plans.
      const ownOps = plan.ops.filter((op) => opAgentKey(op,plan) === fileCallerKey(plan.project,caller));
      const record = await client.query<{ id: string }>(
        `INSERT INTO file_batch_plans (project, owner_agent_id, ops, expected_hashes, previews, status, open_for_coedit, reason, owner_identity_id)
         VALUES ($1, $2, $3::jsonb, '{}'::jsonb, $4::jsonb, 'cancelled', false, $5, ${fileIdentitySql(aktuelleAgentIdentityId(plan.project,caller))})
         RETURNING id::text AS id`,
        [
          plan.project,
          caller,
          JSON.stringify(ownOps),
          JSON.stringify(ownOps.map((op, index) => ({
            index, file_path: op.file_path, action: op.action, ok: true,
            context: `zurueckgezogen aus Plan ${plan_id}`, withdrawn_from: plan_id,
          }))),
          `Rueckzug aus Plan ${plan_id} durch ${caller}${grund ? `: ${grund}` : ''}`,
        ],
      );
      await closeOrphanCarriers(client, plan.project, `Rueckzug von ${caller} aus Plan ${plan_id}`);
      // V1: die Verbleibenden erfahren vom Rueckzug (PLAN_CHANGED); nur das eigene PLAN_READY des
      // Zurueckziehenden wird quittiert — fuer die anderen bleibt der Plan ein gueltiges Ziel.
      const verbleibende = uniqueStrings([
        eventAgent(newOwner,newOwnerIdentityId),
        ...remainingOps.map((op) => opEventAgent(op,plan)),
        ...beteiligte.waits.filter((wait) => wait.primary_plan_id === String(plan_id)).map((wait) => eventAgent(wait.waiting_agent,wait.waiting_identity_id)),
      ].filter((agent) => agent && agent !== eventAgent(caller,aktuelleAgentIdentityId(plan.project,caller))));
      await emitPlanFolgeEvents(client, {
        project: plan.project, planId: String(plan_id), typ: 'PLAN_CHANGED', actor: caller,
        empfaenger: verbleibende.map((agent) => ({
          agent,
          payload: {
            withdrawn_by: caller, withdrawn_ops: ownCount, remaining_ops: remainingOps.length, owner: newOwner,
            record_plan_id: record.rows[0].id,
            hinweis: `${caller} hat ${ownCount} eigene Op(s) zurueckgezogen; der gemeinsame Plan bleibt offen (Owner ${newOwner}). plan_status zeigt Ops und withdrawn.`,
          },
        })),
        dedupe: record.rows[0].id, grund: `Rueckzug aus Plan ${plan_id}`, quittiereFuer: [caller],
      });
      await client.query('COMMIT'); notifyPlanChange();
      return {
        record_plan_id: record.rows[0].id,
        ok: true, status: 'open', mode: 'withdrawn', withdrawn_ops: ownCount, ...fremdFeld,
        remaining_ops: remainingOps.length,
        remaining_agents: uniqueStrings(remainingOps.map((op) => authorOf(op) ?? '').filter(Boolean)),
        ...(remainingOps.some(op=>op.author_identity_id) ? {remaining_identity_ids:uniqueStrings(remainingOps.flatMap(op=>op.author_identity_id?[op.author_identity_id]:[]))} : {}),
      };
    }
    // P6-T49: bei ganz=true (Koordinator/User mit Grund, Fristablauf) die Autoren fremder Ops fuer Antwort und Audit.
    const fremdeAutorenGanz = ganz ? uniqueStrings(plan.ops.map((op) => authorOf(op) ?? '').filter((a) => a && a !== caller)) : [];
    // Auch der ganz verworfene Plan behaelt ops und reason; der Vermerk sagt wer/wann/warum.
    await client.query(
      `UPDATE file_batch_plans SET status = $3::file_batch_status, cancelled_by_identity_id=${fileIdentitySql(aktuelleAgentIdentityId(plan.project,caller))}, reason = CONCAT_WS(E'\n', reason, $2::text) WHERE id = $1::bigint`,
      [plan_id, `[${zielStatus === 'expired' ? 'abgelaufen (Frist files_plan_stunden ohne Aktivitaet), abgeschlossen von' : 'verworfen von'} ${caller ?? 'unbekannt'} am ${new Date().toISOString()}${fremdeAutorenGanz.length > 0 ? ` inkl. fremder Ops von ${fremdeAutorenGanz.join(', ')}` : ''}${grund ? `: ${grund}` : ''}]`, zielStatus],
    );
    // BUG 3: Ziel-Plan verworfen -> die daran gebundenen Waits und leeren Traegerplaene auch.
    await client.query(
      `UPDATE file_batch_waits SET status = 'closed', updated_at = NOW()
        WHERE primary_plan_id = $1::bigint AND status <> 'closed'`,
      [plan_id],
    );
    // Runde 3 (Befund 46ccab5b-2): auch die EIGENEN Waits dieses Plans (source_plan_id — typisch der
    // leere Traeger eines Wartenden) haben keinen Zweck mehr. Vorher blieben sie offen und hielten
    // den commit des Ziel-Plans auf (coedit_incomplete / waiting_for_contributors). Schon
    // beigetragene Ops bleiben im Ziel-Plan; dessen Owner erfaehrt es wie beim Rueckzug (PLAN_CHANGED).
    const eigeneWaits = await client.query<{ primary_plan_id: string | null; primary_agent: string; primary_identity_id?: string | null; shared_files: string[] }>(
      `UPDATE file_batch_waits SET status = 'closed', updated_at = NOW()
        WHERE source_plan_id = $1::bigint AND status IN ('waiting', 'linked', 'conflict')
        RETURNING primary_plan_id::text AS primary_plan_id, primary_agent, primary_identity_id, shared_files`,
      [plan_id],
    );
    for (const wait of eigeneWaits.rows) {
      if (!wait.primary_plan_id) continue;
      await emitPlanFolgeEvents(client, {
        project: plan.project, planId: wait.primary_plan_id, typ: 'PLAN_CHANGED', actor: caller ?? null,
        empfaenger: [{
          agent: eventAgent(wait.primary_agent,wait.primary_identity_id),
          payload: {
            withdrawn_by: caller ?? null, withdrawn_ops: 0, wait_geschlossen: true, traeger_plan_id: String(plan_id), dateien: wait.shared_files,
            hinweis: `${caller ?? 'Ein Wartender'} hat seinen Plan ${plan_id} verworfen: sein Wait auf Plan ${wait.primary_plan_id} ist geschlossen und haelt den commit nicht mehr auf. Schon beigetragene Ops bleiben im Plan.`,
          },
        }],
        dedupe: `traeger-${plan_id}`, grund: `Traeger ${plan_id} verworfen`, quittiereFuer: caller ? [caller] : [],
      });
    }
    await closeOrphanCarriers(client, plan.project, `cancel von Plan ${plan_id}`);
    const betroffene = uniqueStrings([
      ...beteiligte.autoren,
      ...beteiligte.waits.map((wait) => eventAgent(wait.waiting_agent,wait.waiting_identity_id)),
    ].filter((agent) => agent && agent !== eventAgent(caller,aktuelleAgentIdentityId(plan.project,caller))));
    await emitPlanFolgeEvents(client, {
      project: plan.project, planId: String(plan_id), typ: 'PLAN_CANCELLED', actor: caller ?? null,
      empfaenger: betroffene.map((agent) => ({
        agent,
        payload: {
          ...(zielStatus === 'expired' ? { abgelaufen: true } : {}),
          cancelled_by: caller ?? null, grund: grund ?? null, dateien: Object.keys(plan.expected_hashes ?? {}),
          hinweis: `Plan ${plan_id} ist ${zielStatus === 'expired' ? 'nach Frist ohne Aktivitaet abgelaufen' : 'verworfen'}, nichts davon geschrieben. Wer seine Ops noch braucht: neu planen (files plan) — dieser Plan ist kein Ziel mehr.`,
        },
      })),
      grund: `Plan ${plan_id} verworfen`, quittiereFuer: [...betroffene, caller ?? ''],
    });
    await client.query('COMMIT'); notifyPlanChange();
    // P6-T55: wie nach commit - Waits mit abgeschlossenem Quell- UND Zielplan sichern und schliessen (nebenlaeufig).
    void import('./intern-waits.js').then((m) => m.schliesseErledigteWaits(String(plan_id)))
      .catch((error) => console.error('[file-batch] P6-T55: erledigte Waits nicht geschlossen (non-blocking):', (error as Error).message));
    return {
      ok: true, status: zielStatus, mode: 'cancelled', withdrawn_ops: plan.ops.length, remaining_ops: 0,
      ...(fremdeAutorenGanz.length > 0 ? { verworfen_fremd: fremdeAutorenGanz } : {}),
      ...(eigeneWaits.rows.length > 0 ? { closed_waits: eigeneWaits.rows.length } : {}),
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Befund 693bbf48 (BUG 1): previews einer geaenderten Op-Menge neu berechnen — gemeinsamer
 * Trockenlauf gegen die Ausgangsbasis. Stimmt eine Datei nicht mehr mit expected_hashes,
 * wird nicht neu bewertet (der commit meldet dann sauber stale), statt alte Marken zu
 * behalten. Cross-Agent-Ueberlappungen stehen NICHT in previews (die meldet commit bzw.
 * plan_status.overlap_warnings), sonst blockierte failed_ops den commit statt ihn zu pruefen.
 */
async function revalidatePreviews(
  project: string,
  ops: FileBatchOp[],
  expected: Record<string, string>,
): Promise<OpPreview[]> {
  const baselines = new Map<string, string>();
  let stale = false;
  for (const [filePath, expectedHash] of Object.entries(expected)) {
    const content = (await getFileContentFromPg(project, filePath)) ?? '';
    if (contentHash(content) !== expectedHash) stale = true;
    baselines.set(filePath, content);
  }
  if (stale) {
    return ops.map((op, index) => ({
      index, file_path: op.file_path, action: op.action, ok: true,
      context: 'nicht neu geprueft: Datei ausserhalb des Plans geaendert — commit endet stale',
    }));
  }
  const combined = buildCombinedCoeditPreview({ ops, expected_hashes: expected } as unknown as FileBatchPlanRow, baselines);
  return combined.previews;
}

/**
 * Befund 693bbf48 (BUG 3): leere Traegerplaene schliessen, sobald keiner ihrer Waits mehr
 * einen Zweck hat — kein Wait wartet noch (waiting ohne Ziel) oder haengt an einem OFFENEN
 * Plan. Kein Zeitablauf (Plaene laufen nicht ab): ausgeloest durch commit, cancel, Rueckzug.
 */
async function closeOrphanCarriers(client: PoolClient, project: string, anlass: string): Promise<number> {
  const res = await client.query(
    `UPDATE file_batch_plans c
        SET status = 'cancelled',
            reason = CONCAT_WS(' ', c.reason, $2::text)
      WHERE c.project = $1 AND c.status = 'open' AND jsonb_array_length(c.ops) = 0
        AND EXISTS (SELECT 1 FROM file_batch_waits w WHERE w.source_plan_id = c.id)
        AND NOT EXISTS (
          SELECT 1 FROM file_batch_waits w
            LEFT JOIN file_batch_plans t ON t.id = w.primary_plan_id
           WHERE w.source_plan_id = c.id
             -- Befund acc82f49 (2): JEDER nicht geschlossene Wait auf ein noch offenes Ziel haelt
             -- den Traeger offen (auch ready/no_changes) — erst wenn ALLE Ziele erledigt sind.
             AND w.status <> 'closed'
             AND (w.primary_plan_id IS NULL OR t.status = 'open')
        )`,
    // Befund 036c979a-3: Vermerk wer/warum, z. B. "geschlossen durch commit von Plan 8892".
    [project, `[Traegerplan geschlossen durch ${anlass}]`],
  );
  return res.rowCount ?? 0;
}

/**
 * P15-T27: SQL-Bedingung "toter Wait" fuer die Wait-Zeile mit Alias w. Ein Wait ohne gebundenes Ziel
 * wartet darauf, dass sein Primaeragent plant. Haelt der auf KEINER der geteilten Dateien mehr eine
 * lebende Reservierung (abgelaufen, freigegeben oder Agent abgemeldet), entsteht dieses Ziel nie mehr.
 * Vorher hing so ein Wait endlos (retry_after_seconds 1, expires_at in der Vergangenheit).
 */
export function totWaitSql(w: string): string {
  return `(${w}.status = 'waiting' AND ${w}.primary_plan_id IS NULL AND NOT EXISTS (
    SELECT 1 FROM ${reservierungsQuelle()} tot_r
     WHERE tot_r.project = ${w}.project AND tot_r.identity_id IS NOT DISTINCT FROM ${w}.primary_identity_id
       AND (${w}.primary_identity_id IS NOT NULL OR tot_r.agent_id = ${w}.primary_agent)
       AND tot_r.file_path = ANY(${w}.shared_files)
       AND tot_r.released_at IS NULL AND tot_r.expires_at > NOW()
       AND NOT EXISTS (SELECT 1 FROM agent_sessions tot_s WHERE tot_r.identity_id IS NULL AND tot_s.id = tot_r.agent_id AND tot_s.status <> 'active')))`;
}

/**
 * Befund 875d6a8c (c): PLAN_READY-Events zu einem committeten/verworfenen Plan als erledigt
 * quittieren — V1 (29.09.2026): nur fuer die uebergebenen Agenten, und die bekommen im selben Zug
 * ein Nachfolge-Event (emitPlanFolgeEvents). Nie mehr still fuer alle.
 */
async function resolvePlanReadyEvents(
  client: PoolClient, project:string, planId:string, grund:string, agenten:string[],
):Promise<void> {
  const legacy=agenten.filter(x=>!x.startsWith('identity:')).map(eventName);
  const identities=agenten.filter(x=>x.startsWith('identity:')).map(x=>x.slice(9));
  if(legacy.length) await client.query(
    `INSERT INTO agent_event_acks(event_id,agent_id,reaction)
     SELECT e.id,substring(e.scope from 7),$3 FROM agent_events e
     WHERE e.project=$1 AND e.event_type='PLAN_READY' AND e.scope LIKE 'agent:%'
       AND e.target_identity_id IS NULL AND e.payload LIKE '{%' AND e.payload::jsonb->>'plan_id'=$2
       AND substring(e.scope from 7)=ANY($4::text[]) ON CONFLICT(event_id,agent_id) DO NOTHING`,
    [project,String(planId),`erledigt: ${grund}`,legacy]);
  if(identities.length) await client.query(
    `INSERT INTO agent_identitaet_event_acks(event_id,identity_id,reaction,actor_identity_id)
     SELECT e.id,e.target_identity_id,$3,$5 FROM agent_events e
     WHERE e.project=$1 AND e.event_type='PLAN_READY' AND e.target_identity_id=ANY($4::text[])
       AND e.payload LIKE '{%' AND e.payload::jsonb->>'plan_id'=$2
     ON CONFLICT(event_id,identity_id) DO NOTHING`,
    [project,String(planId),`erledigt: ${grund}`,identities,aktuelleAgentIdentityId(project)]);
}

/** Einheitliche cancel-Antwort fuer REST und MCP-stdio: sagt klar, was passiert ist. */
export function buildCancelResponse(planId: string, result: CancelBatchResult): Record<string, unknown> {
  const andere = (result.remaining_agents ?? []).join(', ');
  const message = result.mode === 'withdrawn'
    ? `Nur deine ${result.withdrawn_ops} Op(s) aus Plan ${planId} zurueckgezogen — der gemeinsame Plan bleibt offen mit ${result.remaining_ops} Op(s) von ${andere}. Deine Waits auf diesen Plan sind geschlossen — erneut beitreten = einfach neu planen. Die zurueckgezogenen Ops bleiben samt Begruendung erhalten (Rueckzugsprotokoll ${result.record_plan_id}, sichtbar in plan_status.withdrawn).`
    : result.mode === 'refused'
      ? `Plan ${planId} enthaelt Beitraege anderer Agenten (${andere}) — cancel OHNE agent_id wuerde fremde Arbeit verwerfen und ist abgelehnt, nichts geaendert. Mit agent_id zieht jeder nur seine eigenen Ops zurueck; ganz verworfen wird ein Plan erst, wenn keine fremden Ops mehr drin sind.`
    : result.mode === 'none'
      ? `Plan ${planId} enthaelt keine Ops von dir — nichts zurueckgezogen, fremde Arbeit (${andere}) bleibt unangetastet.`
      : result.ok
        ? `Plan ${planId} ${result.status === 'expired' ? 'nach Frist abgelaufen (expired)' : 'verworfen'} (${result.withdrawn_ops ?? 0} Op(s), ${result.verworfen_fremd?.length ? `inkl. fremder Ops von ${result.verworfen_fremd.join(', ')}` : 'keine fremden Beitraege'}). Ops und Begruendung bleiben lesbar (plan_status), mit Vermerk wer/wann/warum.`
          + (result.closed_waits ? ` ${result.closed_waits} eigene(r) Wait(s) dieses Plans geschlossen — sie halten keinen commit mehr auf; schon beigetragene Ops bleiben im Ziel-Plan (dort per cancel mit agent_id zurueckziehen).` : '')
        : `Plan ${planId} nicht abbrechbar (Status: ${result.status}).`;
  return {
    success: result.ok,
    plan_id: planId,
    ...result,
    message,
    ...(result.fremd_verwerfen_abgelehnt ? {
      hinweis_fremd: result.fremd_verwerfen_abgelehnt === 'grund_zu_kurz'
        ? 'Fremde Ops verwerfen (Koordinator/User) braucht einen grund mit mindestens 5 Zeichen - behandelt wurden nur deine eigenen Ops.'
        : 'cancel mit grund verwirft fremde Ops nur fuer Koordinator/User - behandelt wurden nur deine eigenen Ops; fremde Arbeit bleibt.',
    } : {}),
    hinweis_plan_update: `Bei fehlerhaften Ops reparieren statt verwerfen + neu planen: files(action:"plan_update", plan_id:"${planId}", op_index:<index>, ops:[<korrigierte Op>]).`,
  };
}

/** P6-T51: was plan_update am Plan veraendert hat (steht in jeder Antwort, Debug). */
export interface PlanUpdateBilanz { ops_vorher: number; ops_nachher: number; entfernt: Array<{ index: number; file_path: string; action: string }> }

function planUpdateBilanz(vorher: number, nachher: number, entfernt: Array<{ op: FileBatchOp; index: number }>): PlanUpdateBilanz {
  return { ops_vorher: vorher, ops_nachher: nachher, entfernt: entfernt.map(({ op, index }) => ({ index, file_path: op.file_path, action: op.action })) };
}

/**
 * P6-T51 (User 31.10.2026, Befund thought 8952e3af, Entscheidung Variante B): plan_update ohne op_index entfernte still alle
 * eigenen Ops, obwohl Agenten eine Op ERGAENZEN wollten (moo 29670: 4 Ops -> 1). Jetzt haengt plan_update ohne op_index an;
 * ersetzen nur ausdruecklich mit ersetzen_alle:true. Die Bilanz zeigt jedes Mal, was sich geaendert hat.
 */
const ersetztAlle = (args: { op_index?: number | null; ersetzen_alle?: boolean }): boolean =>
  (args.op_index === undefined || args.op_index === null) && args.ersetzen_alle === true;

/**
 * plan_update IM SELBEN Plan (28.09.2026), fuer alle Agenten: ersetzt die Op an
 * op_index (bzw. ohne op_index mit ersetzen_alle alle EIGENEN Ops des Aufrufers; sonst haengt es an, P6-T51) durch ops[].
 * Unveraenderte Ops behalten ihre agent_id; neue Ops tragen die des Aufrufers.
 * Co-Edit-Beitraege eines anderen Agenten darf nur ihr Autor ersetzen; Ops des Owners
 * (Basis des Plans) und eigene darf jeder Beteiligte ersetzen. Validiert wird gegen
 * die Ausgangsbasis des Plans (Hashes muessen noch stimmen), ohne Ueberlappung mit
 * fremden Ops, und der ganze Plan muss gemeinsam anwendbar bleiben — sonst wird
 * NICHTS geaendert. Waits und Beitraege bleiben an derselben plan_id.
 */
async function updatePlanInPlace(
  args: { project: string; plan_id: string; ops: FileBatchOp[]; op_index?: number; anhaengen?: boolean; ersetzen_alle?: boolean; task_id?: string },
  caller: string | null | undefined,
): Promise<PlanBatchResult & { in_place: true } & PlanUpdateBilanz> {
  if (!caller) throw new Error('agent_id ist fuer plan_update erforderlich');
  // P15-T36: plan_update im selben Plan laeuft nicht ueber planBatch -> hier dieselbe Pfadpruefung.
  args = { ...args, ops: await normalisiereOps(args.project, await Promise.all((await (await import('./regex-glob.js')).expandiereMusterOps(args.project, args.ops)).map(async (op) => op.task_id !== undefined ? { ...op, task_id: await resolveProjectTaskId(args.project, op.task_id) } : op))) };
  const [coeditAktiv, ankerAktiv] = await Promise.all([coeditOhneGate(args.project), ankerUmrechnungAn(args.project)]);
  const client = await getPool().connect();
  let freigegeben = false;
  let defekt = false;
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL idle_in_transaction_session_timeout = ${dbIdleTransaktionTimeoutMs()}`);
    const res = await client.query<FileBatchPlanRow>(
      `SELECT id::text AS id, project, owner_agent_id, owner_identity_id, committed_by_identity_id, cancelled_by_identity_id, ops, expected_hashes, previews,
              status, open_for_coedit, notify_channel, reason,
              expires_at::text AS expires_at, created_at::text AS created_at,
              committed_at::text AS committed_at, op_zustaende
         FROM file_batch_plans
        WHERE id = $1::bigint AND project = $2
        FOR UPDATE`,
      [args.plan_id, args.project],
    );
    const plan = res.rows[0];
    if(plan) pruefePlanBezug(plan);
    if (!plan) throw new Error(`Plan ${args.plan_id} nicht gefunden`);
    // Auch ein conflict-Plan laesst sich im selben Plan reparieren (danach wieder open).
    if (plan.status !== 'open' && plan.status !== 'conflict') {
      throw new Error(`Plan ${args.plan_id} ist nicht offen (Status: ${plan.status})`);
    }
    const authorOf = (op: FileBatchOp) => op.agent_id ?? plan.owner_agent_id ?? null;
    const replacement = args.ops.map((op) => ({ ...withoutCoeditMetadata(op), agent_id: caller, ...(aktuelleAgentIdentityId(args.project,caller) ? {author_identity_id:aktuelleAgentIdentityId(args.project,caller)!} : {}) }));
    let nextOps: FileBatchOp[];
    let replacedFrom: number;
    // P6-T51: entfernte Ops (Bilanz); ohne op_index haengt es an, nur ersetzen_alle ersetzt alle eigenen.
    let entfernt: Array<{ op: FileBatchOp; index: number }> = [];
    const ohneIndex = args.op_index === undefined || args.op_index === null;
    const anhaengen = ohneIndex && !ersetztAlle(args);
    if (anhaengen) {
      nextOps = [...plan.ops, ...replacement];
      replacedFrom = plan.ops.length;
    } else if (args.op_index === undefined || args.op_index === null) {
      // Direkte Bedingung (nicht ohneIndex): sonst verliert TypeScript die Verengung von op_index im else-Zweig.
      entfernt = plan.ops.map((op, index) => ({ op, index })).filter(({ op }) => opAgentKey(op,plan) === fileCallerKey(plan.project,caller));
      const others = plan.ops.filter((op) => opAgentKey(op,plan) !== fileCallerKey(plan.project,caller));
      nextOps = [...others, ...replacement];
      replacedFrom = others.length;
    } else {
      if (!Number.isInteger(args.op_index) || args.op_index < 0 || args.op_index >= plan.ops.length) {
        throw new Error(`op_index ${args.op_index} ausserhalb 0..${plan.ops.length - 1}`);
      }
      const author = authorOf(plan.ops[args.op_index]);
      // P22-T264 (34569 c, U4): Ops des Web-Editor-User-Plans (Autor user, ohne Ausweis) darf ein beigetretener Agent ersetzen.
      const userOp = plan.ops[args.op_index].agent_id === EDITOR_USER_AGENT && !plan.ops[args.op_index].author_identity_id
        && await istEditorUserPlan(plan.id, client);
      if (!userOp && author !== null && (plan.ops[args.op_index].author_identity_id || aktuelleAgentIdentityId(plan.project,caller)
        ? opAgentKey(plan.ops[args.op_index],plan) !== fileCallerKey(plan.project,caller)
        : author !== caller && author !== plan.owner_agent_id)) {
        throw new Error(`Op ${args.op_index} ist ein Co-Edit-Beitrag von ${author} — nur der Autor darf ihn ersetzen`);
      }
      nextOps = [...plan.ops];
      entfernt = [{ op: plan.ops[args.op_index], index: args.op_index }];
      nextOps.splice(args.op_index, 1, ...replacement);
      replacedFrom = args.op_index;
    }
    if (nextOps.length === 0) throw new Error('plan_update wuerde den Plan leeren — dafuer cancel verwenden');
    // P22-T219: plan_update mit task_id ordnet auch die schon geplanten eigenen Ops ohne Task zu; fremde bleiben.
    const planTask = args.task_id;
    if (planTask) nextOps = nextOps.map((op) => !op.task_id && opAgentKey(op,plan) === fileCallerKey(plan.project,caller) ? { ...op, task_id: planTask } : op);
    // P22-T199: Schalter coedit_ohne_gate EIN und gemeinsamer Plan -> Ueberlappung, Drift und nicht anwendbare Ops sperren die
    // Korrektur nicht; die Ops werden danach bewertet (fehlerhaft/konflikt/drift beim Autor, niemand blockiert).
    const ohneGate = await ohneGatePlan({ ...plan, ops: nextOps }, { client, coeditAktiv });
    const isReplaced = (index: number) => index >= replacedFrom && index < replacedFrom + replacement.length;

    // P6-T21 (a): nur Dateien, die nach der Aenderung noch eine Op haben. Eine Datei ohne Op bliebe
    // sonst in expected_hashes/files_touched — und findJoinableSharedPlans ("expected_hashes ? Pfad")
    // leitete fremde Agenten fuer genau diese Datei in einen Wait auf diesen Plan.
    const verbleibend = new Set(nextOps.flatMap(touchedPaths));
    const expected: Record<string, string> = Object.fromEntries(
      Object.entries(plan.expected_hashes).filter(([filePath]) => verbleibend.has(filePath)),
    );
    const baselines = new Map<string, string>();
    // P22-T217: Dateien mit Drift (nur ohne Gate) rechnet die Anker-Umrechnung nicht um - ihre Zeilen meinen die alte Basis.
    const driftDateien = new Set<string>();
    for (const filePath of uniqueStrings([...Object.keys(expected), ...verbleibend])) {
      const content = (await getFileContentFromPg(args.project, filePath, client)) ?? '';
      const hash = contentHash(content);
      if (filePath in expected && expected[filePath] !== hash) {
        // P22-T199: ohne Gate bleibt die alte Basis; der commit rechnet die Ops dieser Datei um (sonst drift).
        if (ohneGate) { baselines.set(filePath, content); driftDateien.add(filePath); continue; }
        throw new Error(`Plan ${args.plan_id} ist veraltet: ${filePath} wurde ausserhalb des Plans geaendert — nichts geaendert (commit wuerde stale enden)`);
      }
      expected[filePath] = hash;
      baselines.set(filePath, content);
    }
    // P22-T217 (Abnahme ed19eafd): ersetzte/angehaengte replace_lines/delete_lines mit veraltetem line_start und eindeutigem
    // Anker wie bei plan verschieben (Schalter anker_umrechnung, AUS = null); fremde und unveraenderte Ops bleiben.
    const anker = await ankerUmrechnungImPlan(args.project, nextOps, new Map([...baselines].filter(([filePath]) => !driftDateien.has(filePath))), isReplaced, ankerAktiv);
    if (anker) nextOps = anker.ops;
    const ankerZusatz = Object.values(anker?.fundstellen ?? {}).map(ankerFundstellenText).join('');
    const overlaps = detectCrossAgentConflicts(nextOps, baselines)
      .filter((conflict) => isReplaced(conflict.left_op_index) || isReplaced(conflict.right_op_index));
    if (!ohneGate && overlaps.length > 0) {
      throw new Error(`plan_update ueberlappt mit Ops anderer Agenten — nichts geaendert: ${overlaps.map((c) => c.message).join(' | ')}. `
        + `Vollstaendig ansehen: files(action:'plan_status', plan_id:'${args.plan_id}', op_indices:[${uniqueStrings(overlaps.flatMap((c) => [String(c.left_op_index), String(c.right_op_index)])).join(',')}])`);
    }
    const combined = buildCombinedCoeditPreview({ ...plan, ops: nextOps, expected_hashes: expected }, baselines);
    if (!ohneGate && !combined.ok) throw new Error(`${combined.conflict.message}${ankerZusatz} — nichts geaendert`);
    ergaenzeAnkerVorschau(combined.previews, anker?.umgerechnet, anker?.fundstellen);
    // P22-T199: Zustaende an die neuen Op-Indizes anpassen; ersetzte Ops sind unbewertet (danach bewerteOffenePlanOps).
    const alteZustaende = leseOpZustaende(plan.op_zustaende, plan.ops.length);
    const neueZustaende: Array<OpZustand | null> = anhaengen
      ? [...alteZustaende, ...replacement.map(() => null)]
      : args.op_index === undefined || args.op_index === null
      ? [...plan.ops.map((op, i) => ({ op, z: alteZustaende[i] })).filter(({ op }) => opAgentKey(op,plan) !== fileCallerKey(plan.project,caller)).map(({ z }) => z), ...replacement.map(() => null)]
      : [...alteZustaende.slice(0, args.op_index), ...replacement.map(() => null), ...alteZustaende.slice(args.op_index + 1)];
    await client.query(
      `UPDATE file_batch_plans SET ops = $2::jsonb, expected_hashes = $3::jsonb, previews = $4::jsonb, status = 'open',
              op_zustaende = CASE WHEN $5::boolean THEN $6::jsonb ELSE op_zustaende END WHERE id = $1::bigint`,
      [args.plan_id, JSON.stringify(nextOps), JSON.stringify(expected), JSON.stringify(combined.previews), ohneGate, JSON.stringify(neueZustaende)],
    );
    if (plan.status === 'conflict') {
      await client.query(
        `UPDATE file_batch_waits SET status = CASE WHEN cardinality(contributed_files) + cardinality(no_change_files) > 0 THEN 'linked' ELSE 'waiting' END, updated_at = NOW()
          WHERE primary_plan_id = $1::bigint AND status = 'conflict'`,
        [args.plan_id],
      );
    }
    await client.query('COMMIT');
    client.release();
    freigegeben = true;
    notifyPlanChange();
    if (ohneGate) await bewerteOffenePlanOps(plan.id, replacement.map((_, k) => replacedFrom + k));
    return {
      plan_id: plan.id,
      total_ops: nextOps.length,
      files_touched: Object.keys(expected),
      expected_hashes: expected,
      previews: combined.previews,
      in_place: true,
      ...planUpdateBilanz(plan.ops.length, nextOps.length, entfernt),
    };
  } catch (error) {
    if (!freigegeben) await client.query('ROLLBACK').catch(() => { defekt = true; });
    throw error;
  } finally {
    if (!freigegeben) client.release(defekt);
  }
}

/**
 * plan_update (28.09.2026): korrigiert einen offenen Plan, ohne ihn zu ueberschreiben.
 * op_index gesetzt: ersetzt genau diese Op durch ops[] (1..n Ops, splice);
 * ohne op_index haengt ops[] an; ersetzen_alle:true ersetzt alle Ops (P6-T51).
 * Der neue Op-Satz laeuft komplett durch
 * planBatch — Trockenlauf gegen den AKTUELLEN Stand, frische expected_hashes,
 * Co-Edit-Waits wie bei jedem plan — und bekommt eine EIGENE plan_id. Der alte
 * Plan wird erst danach cancelled, auch wenn der Folgeplan wieder eine
 * gescheiterte Op hat (dann ist der Folgeplan der neue offene Entwurf).
 * DIESER Folgeplan-Weg gilt nur fuer den EIGENEN Entwurf (gescheiterte Op, keine
 * fremden Ops, Aufrufer = Owner). Alles andere — insbesondere gemeinsame Plaene — wird
 * von JEDEM Agenten im selben Plan geaendert (updatePlanInPlace).
 */
export async function replanBatch(args:Parameters<typeof replanBatchKern>[0]):ReturnType<typeof replanBatchKern> {
  // P22-T219 (Stresstest P22-T214 B4): Ops ohne task_id erben die Task des Plans, sonst verlor plan_update sie.
  const task_id=args.task_id!==undefined ? await resolveProjectTaskId(args.project,args.task_id) : undefined;
  const geerbt=!task_id && args.ops.some((op)=>!op.task_id) ? await geerbteTaskId(args) : undefined;
  // P6-T54: Regex-Glob-Ops auch im Folgeplan aufloesen (wie planBatch).
  const ops=await normalisiereOps(args.project,(await (await import('./regex-glob.js')).expandiereMusterOps(args.project,args.ops)).map(withoutCoeditMetadata).map((op)=>geerbt && !op.task_id ? {...op,task_id:geerbt} : op));
  const fs_pruefung=await pruefeFsDrift(args.project,ops.flatMap(touchedPaths));
  return {...await replanBatchKern({...args,ops,task_id}),fs_pruefung:await fsPruefungFuerAntwort(args.project,fs_pruefung),...(geerbt ? {task_geerbt:geerbt} : {})};
}
/** P22-T219: geerbte Task fuer plan_update - die der ersetzten Op (op_index) bzw. die einheitliche Task aller Plan-Ops. */
async function geerbteTaskId(args:{project:string;plan_id:string;op_index?:number}):Promise<string|undefined> {
  const plan=await getBatchPlan(args.plan_id);
  if (!plan || plan.project!==args.project || !Array.isArray(plan.ops)) return undefined;
  if (args.op_index!==undefined && args.op_index!==null) return plan.ops[args.op_index]?.task_id || undefined;
  const tasks=new Set(plan.ops.map((op)=>op.task_id ?? ''));
  return tasks.size===1 ? [...tasks][0] || undefined : undefined;
}
async function replanBatchKern(args: {
  project: string;
  plan_id: string;
  agent_id?: string;
  ops: FileBatchOp[];
  op_index?: number;
  /** P6-T51: ohne op_index ist Anhaengen der Standard; true nur zur Klarheit. */
  anhaengen?: boolean;
  /** P6-T51: ohne op_index ausdruecklich alle eigenen Ops ersetzen. */
  ersetzen_alle?: boolean;
  open_for_coedit?: boolean;
  reason?: string;
  /** P22-T219: Task des plan_update-Aufrufs; ordnet auch die schon geplanten eigenen Ops ohne Task zu. */
  task_id?: string;
}): Promise<PlanBatchResult & { superseded_plan_id?: string; in_place?: boolean; message?: string; task_geerbt?: string } & Partial<PlanUpdateBilanz>> {
  if (!Array.isArray(args.ops) || args.ops.length === 0) throw new Error('ops[] darf nicht leer sein');
  args = { ...args, ops: await Promise.all(args.ops.map(async (op) => op.task_id !== undefined ? { ...op, task_id: await resolveProjectTaskId(args.project, op.task_id) } : op)) };
  const plan = await getBatchPlan(args.plan_id);
  if (!plan || plan.project !== args.project) throw new Error(`Plan ${args.plan_id} nicht gefunden`);
  if (plan.status !== 'open') {
    throw new Error(`Plan ${args.plan_id} ist nicht offen (Status: ${plan.status}) — nur offene Plaene lassen sich korrigieren`);
  }
  const caller = resolveAgentId(args.agent_id);
  // P22-T199 (t215): ein ohne-Gate-Plan (z. B. Rest-Plan nach Teilcommit mit nur noch Owner-Ops) wird immer im Plan korrigiert
  // (SOLL 4: gleiche plan_id bleibt offen) - der Entwurfsweg mit neuer plan_id scheiterte dort an den Co-Edit-Waits.
  const ownDraft = failedOpsOf(plan.previews).length > 0
    && (!plan.owner_agent_id || fileCallerKey(plan.project,caller) === ownerAgentKey(plan))
    && !plan.ops.some((op) => op.agent_id && opAgentKey(op,plan) !== ownerAgentKey(plan))
    && !(await ohneGatePlan(plan))
    // P22-T264 (34569 d): ein Web-Editor-User-Plan wird immer im Plan korrigiert - dieselbe plan_id, nie ein Folgeentwurf.
    && !(await istEditorUserPlan(plan.id));
  if (!ownDraft) {
    const imPlan = await updatePlanInPlace(args, caller);
    // P15-T17 E3: neu pruefen, Quittierungen bleiben (Schluessel ohne Zeilen).
    const geprueft = await pruefeGespeichertenPlanSicher(imPlan.plan_id);
    return { ...imPlan, ...(geprueft ? { pruefung: befundUebersicht(geprueft.pruefung) } : {}) };
  }
  const waits = await getPool().query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM file_batch_waits
      WHERE (source_plan_id = $1::bigint OR primary_plan_id = $1::bigint)
        AND status IN ('waiting', 'linked', 'ready', 'no_changes')`,
    [args.plan_id],
  );
  if (Number(waits.rows[0]?.n ?? 0) > 0) {
    throw new Error(`Plan ${args.plan_id} haengt an Co-Edit-Waits — plan_update nicht moeglich, cancel + neu planen`);
  }

  const baseOps = plan.ops.map(withoutCoeditMetadata);
  let nextOps: FileBatchOp[];
  let entfernt: Array<{ op: FileBatchOp; index: number }> = [];
  if ((args.op_index === undefined || args.op_index === null) && !ersetztAlle(args)) {
    nextOps = [...baseOps, ...args.ops.map(withoutCoeditMetadata)];
  } else if (args.op_index === undefined || args.op_index === null) {
    // Eigener Entwurf: alle Ops sind eigene; ersetzen nur ausdruecklich (P6-T51).
    entfernt = baseOps.map((op, index) => ({ op, index }));
    nextOps = args.ops.map(withoutCoeditMetadata);
  } else {
    if (!Number.isInteger(args.op_index) || args.op_index < 0 || args.op_index >= baseOps.length) {
      throw new Error(`op_index ${args.op_index} ausserhalb 0..${baseOps.length - 1}`);
    }
    nextOps = [...baseOps];
    entfernt = [{ op: baseOps[args.op_index], index: args.op_index }];
    nextOps.splice(args.op_index, 1, ...args.ops.map(withoutCoeditMetadata));
  }

  // P22-T219: plan_update mit task_id ordnet auch die uebrigen Entwurfs-Ops ohne Task zu (alle Ops sind eigene).
  if (args.task_id) nextOps = nextOps.map((op) => op.task_id ? op : { ...op, task_id: args.task_id });

  // Befund 693bbf48 (e): der ersetzte Entwurf vermerkt seinen Folgeplan (plan_status.superseded_by).
  const supersede = (newPlanId: string) => getPool().query(
    `UPDATE file_batch_plans SET status = 'cancelled', reason = CONCAT_WS(' ', reason, $2::text)
      WHERE id = $1::bigint AND status = 'open'`,
    [args.plan_id, `[ersetzt durch Plan ${newPlanId}]`],
  );
  try {
    const result = await planBatch({
      project: args.project,
      agent_id: args.agent_id,
      ops: nextOps,
      open_for_coedit: args.open_for_coedit ?? plan.open_for_coedit,
      reason: args.reason ?? plan.reason ?? undefined,
    });
    await supersede(result.plan_id);
    return { ...result, superseded_plan_id: args.plan_id, ...planUpdateBilanz(baseOps.length, nextOps.length, entfernt),
      message: `NEUE plan_id ${result.plan_id} — ab jetzt ausschliesslich diese ID verwenden; Plan ${args.plan_id} wurde ersetzt. Nichts davon ist durch plan_update schon committed.`,
    };
  } catch (error) {
    if (error instanceof PlanBatchOpsFailedError) {
      await supersede(error.plan_id);
      error.superseded_plan_id = args.plan_id;
      // P6-T21 (b): die neue ID gehoert an den Anfang — sonst arbeitet man am verworfenen Plan weiter.
      error.message = `NEUE plan_id ${error.plan_id} — ab jetzt diese verwenden, Plan ${args.plan_id} ist dadurch verworfen. ${error.message}`;
    }
    throw error;
  }
}

/**
 * Plan-Details abfragen (z.B. fuer Status-Polling).
 * Zeitstempel kommen einheitlich als ISO-8601 UTC mit Z; committed_at ist nur
 * bei status='committed' gesetzt (Altzeilen aus cancel/stale werden maskiert).
 */
export async function getBatchPlan(plan_id: string): Promise<FileBatchPlanRow | null> {
  const pool = getPool();
  const res = await pool.query<FileBatchPlanRow>(
    `SELECT id::text AS id, project, owner_agent_id, owner_identity_id, committed_by_identity_id, cancelled_by_identity_id, ops, expected_hashes, previews,
            status, open_for_coedit, notify_channel, reason,
            expires_at, created_at, committed_at
     FROM file_batch_plans WHERE id = $1`,
    [plan_id],
  );
  const row = res.rows[0];
  if (!row) return null;
  const records = await pool.query<{ id: string; owner_agent_id: string | null; owner_identity_id?: string | null; ops: FileBatchOp[]; reason: string | null; created_at: Date | string }>(
    `SELECT id::text AS id, owner_agent_id, owner_identity_id, ops, reason, created_at
       FROM file_batch_plans
      WHERE project = $1 AND status = 'cancelled' AND previews @> $2::jsonb
      ORDER BY id`,
    [row.project, JSON.stringify([{ withdrawn_from: String(plan_id) }])],
  );
  const withdrawn: WithdrawalRecord[] = records.rows.map((record) => ({
    record_plan_id: record.id,
    by: record.owner_agent_id,
    ...(record.owner_identity_id ? {by_identity_id:record.owner_identity_id} : {}),
    at: asIso(record.created_at),
    reason: record.reason,
    ops: (Array.isArray(record.ops) ? record.ops : []).map((op) => ({
      agent_id: op.agent_id ?? record.owner_agent_id,
      ...(op.author_identity_id ? {author_identity_id:op.author_identity_id} : {}),
      file_path: op.file_path,
      action: op.action,
      ...(op.line_start !== undefined ? { line_start: op.line_start, line_end: op.line_end } : {}),
      ...(op.after_line !== undefined ? { after_line: op.after_line } : {}),
      ...(op.reason ? { reason: op.reason } : {}),
    })),
  }));
  // Befund 693bbf48 (a): wer beitraegt, mit welchem Wait-/Ready-Status, und aktuelle
  // Ueberlappungen — fuer JEDEN sichtbar, der den Plan spaeter uebernimmt.
  const waitRows = await pool.query<{
    waiting_agent: string | null; waiting_identity_id?: string | null; status: string; contributed_files: string[];
    no_change_files: string[]; ready_at: Date | string | null;
  }>(
    `SELECT waiting_agent, waiting_identity_id, status, contributed_files, no_change_files, ready_at
       FROM file_batch_waits
      WHERE primary_plan_id = $1::bigint
        -- Befund 875d6a8c (d) / 036c979a-2: Zurueckgezogene (closed) und der Owner selbst
        -- sind keine offenen Beitragenden.
        AND status <> 'closed' AND NOT (${fileAgentSql('waiting_agent','waiting_identity_id','$2',row.owner_identity_id)})
      ORDER BY waiting_agent`,
    [plan_id, row.owner_agent_id],
  );
  // Befund acc82f49 (3): EIN Eintrag je Agent (mehrere Waits desselben Agenten, z. B. nach
  // Rueckzug + Neuplan, werden zusammengefasst). Runde 3 (46ccab5b-6): Status wie commit_wartet_auf
  // (gesamtWaitStatus) — vorher zeigte contributions den weitesten, das Ready-Gate den offenen Stand.
  const proAgent = new Map<string, {
    agent_id: string | null; wait_status: string; contributed_files: string[];
    no_change_files: string[]; ready_at: string | null; waits: number;
  }>();
  for (const wait of waitRows.rows) {
    const key = waitAgentKey(wait);
    const readyAt = wait.ready_at ? asIso(wait.ready_at) : null;
    const entry = proAgent.get(key);
    if (!entry) {
      proAgent.set(key, {
        agent_id: wait.waiting_agent, ...(wait.waiting_identity_id ? {identity_id:wait.waiting_identity_id} : {}), wait_status: wait.status, contributed_files: [...wait.contributed_files],
        no_change_files: [...wait.no_change_files], ready_at: readyAt, waits: 1,
      });
      continue;
    }
    entry.wait_status = gesamtWaitStatus([entry.wait_status, wait.status]);
    entry.contributed_files = uniqueStrings([...entry.contributed_files, ...wait.contributed_files]);
    entry.no_change_files = uniqueStrings([...entry.no_change_files, ...wait.no_change_files]);
    if (readyAt && (!entry.ready_at || readyAt > entry.ready_at)) entry.ready_at = readyAt;
    entry.waits++;
  }
  const contributions = [...proAgent.values()];
  // Runde 3 (46ccab5b-6): die EIGENEN Waits dieses Plans (typisch: leerer Traeger) mit ihrem Ziel —
  // auch wenn das Ziel erst nach dem plan entstanden ist (Bindung in emitPlanReadyForExistingWaits).
  const eigeneWaits = await pool.query<NonNullable<FileBatchPlanRow['coedit_waits']>[number]>(
    `SELECT wait_token::text AS wait_token, primary_agent, primary_identity_id, primary_plan_id::text AS target_plan_id,
            -- P15-T27: toter Wait (kein Ziel, keine lebende Reservierung des Primaeragenten) -> expired
            CASE WHEN ${totWaitSql('w')} THEN 'expired' ELSE w.status::text END AS wait_status,
            ARRAY(SELECT pfad FROM unnest(w.shared_files) pfad
              WHERE t.id IS NULL OR t.expected_hashes ? pfad) AS shared_files,
            ARRAY(SELECT pfad FROM unnest(w.shared_files) pfad
              WHERE t.id IS NOT NULL AND NOT (t.expected_hashes ? pfad)) AS ausserhalb_zielplan,
            contributed_files, no_change_files, deferred_op_indexes AS coedit_source_op_indexes,
            (SELECT jsonb_agg(jsonb_build_object('deferred_op_index',w.deferred_op_indexes[o.nr::int],
              'task_id',o.op->>'task_id','file_path',o.op->>'file_path','action',o.op->>'action') ORDER BY o.nr)
              FROM jsonb_array_elements(w.deferred_ops) WITH ORDINALITY o(op,nr)) AS deferred_op_zuordnung
       FROM file_batch_waits w LEFT JOIN file_batch_plans t ON t.id=w.primary_plan_id AND t.project=w.project
      WHERE w.source_plan_id = $1::bigint AND w.status <> 'closed'
      ORDER BY w.wait_token`,
    [plan_id],
  );
  // P22-T199: Schalter coedit_ohne_gate EIN (gemeinsamer Plan mit mehreren Autoren): kein Ready-Gate, Zustand je Op.
  // Teilcommits (eigene batch_id) dieses Plans erscheinen, sobald es welche gibt (bei AUS gibt es keine).
  const ohneGateSicht = row.status === 'open' && await ohneGatePlan(row);
  let teilcommits: NonNullable<FileBatchPlanRow['teilcommits']> = [];
  try {
    teilcommits = (await pool.query<{ batch_id: string; committed_at: Date | string; reason: string | null; ops: number }>(
      `SELECT id::text AS batch_id, committed_at, reason, jsonb_array_length(ops)::int AS ops FROM file_batch_plans
        WHERE aus_plan_id = $1::bigint AND status = 'committed' ORDER BY committed_at, id`, [plan_id])).rows
      .map((t) => ({ batch_id: t.batch_id, committed_at: asIso(t.committed_at), ops: t.ops, committed_by: /\[committed von ([^\]]+)\]/.exec(t.reason ?? '')?.[1] ?? null }));
  } catch { teilcommits = []; }
  let offen: OffeneOp[] | undefined;
  if (ohneGateSicht) {
    const z = (await pool.query<{ op_zustaende: unknown }>('SELECT op_zustaende FROM file_batch_plans WHERE id = $1::bigint', [plan_id])).rows[0]?.op_zustaende;
    offen = offeneOpsAus({ owner_agent_id: row.owner_agent_id, ops: Array.isArray(row.ops) ? row.ops : [], op_zustaende: z });
    if (offen.some((op) => op.zustand === 'unbewertet')) void bewerteOffenePlanOps(String(plan_id));
  }
  // E1: auf wen ein commit gerade warten wuerde (aktive, noch nicht bereite Beitragende).
  const commitWartetAuf = !ohneGateSicht && row.status === 'open' && waitRows.rows.length > 0
    ? await readyGateBlockers(pool, { id: String(plan_id), project: row.project, owner_agent_id: row.owner_agent_id, owner_identity_id: row.owner_identity_id, expected_hashes: row.expected_hashes }, null)
    : [];
  let overlapWarnings: CoeditConflictDetail[] = [];
  let insertNotes: CoeditInsertNote[] = [];
  const planOps = Array.isArray(row.ops) ? row.ops : [];
  if (row.status === 'open' && new Set(planOps.map((op) => opAgentKey(op,row))).size > 1) {
    const baselines = new Map<string, string>();
    for (const filePath of uniqueStrings(planOps.flatMap(touchedPaths))) {
      baselines.set(filePath, (await getFileContentFromPg(row.project, filePath)) ?? '');
    }
    const notes: CoeditInsertNote[] = [];
    overlapWarnings = mitVerweis(detectCrossAgentConflicts(planOps, baselines, notes), String(plan_id));
    // Runde 3: gleiche Einfuegestelle — fuer ALLE Beteiligten sichtbar (INFO, kein Konflikt).
    insertNotes = mitVerweis(notes, String(plan_id));
  }
  return {
    ...normalizePlanRow(row),
    ...(withdrawn.length > 0 ? { withdrawn } : {}),
    ...(contributions.length > 0 ? { contributions } : {}),
    ...(overlapWarnings.length > 0 ? { overlap_warnings: overlapWarnings } : {}),
    ...(insertNotes.length > 0 ? { insert_notes: insertNotes } : {}),
    ...(commitWartetAuf.length > 0 ? { commit_wartet_auf: commitWartetAuf } : {}),
    ...(offen ? { coedit_methode: 'ohne_gate' as const, offen } : {}),
    ...(teilcommits.length > 0 ? { teilcommits } : {}),
    ...(eigeneWaits.rows.length > 0 ? { coedit_waits: eigeneWaits.rows.map(w=>{if(!w.primary_identity_id) delete w.primary_identity_id; return w;}) } : {}),
  };
}

/**
 * Runde 3 (Befund 46ccab5b-1): op_indices so lesen, wie es ankommt. Der Cloud-Connector schickt
 * Arrays teils als JSON-String ("[0,1]") — die Handler prueften nur Array.isArray und liessen den
 * Parameter still fallen (normale Uebersicht statt der Ops). Versteht Array, JSON-String,
 * Komma-Liste ("0, 1") und Einzelwert; undefined, wenn nichts Lesbares drin ist.
 */
export function opIndicesLesen(value: unknown): number[] | undefined {
  if (value === undefined || value === null) return undefined;
  let roh: unknown[];
  if (Array.isArray(value)) roh = value;
  else if (typeof value === 'number') roh = [value];
  else if (typeof value === 'string') {
    const text = value.trim();
    if (text === '') return undefined;
    let geparst: unknown = null;
    if (text.startsWith('[')) {
      try { geparst = JSON.parse(text); } catch { geparst = null; }
    }
    roh = Array.isArray(geparst) ? geparst : text.replace(/^\[|\]$/g, '').split(',');
  } else return undefined;
  const zahlen = roh
    .map((eintrag) => (typeof eintrag === 'string' ? eintrag.trim() : eintrag))
    .filter((eintrag) => eintrag !== '')
    .map(Number)
    .filter((zahl) => Number.isFinite(zahl));
  return zahlen.length > 0 ? zahlen : undefined;
}

/**
 * Fremde Op vollstaendig sehen (User-Vorgabe 29.09.2026): plan_status mit op_index / op_indices
 * liefert jede gewuenschte Op KOMPLETT — agent_id, action, alle Felder (content, search/replace,
 * edits, anchor_*, Zeilen), reason, Status (aktiv/committed/zurueckgezogen/verworfen) und ihr
 * Unified-Diff im Gesamtbild des Plans (P15-T22: Plan-Schatten = Stand bei plan() + alle Ops in
 * commit-Reihenfolge; nicht anwendbare Ops ehrlich als anwendbar:false, kein erfundenes nachher). Nichts gekuerzt; from_line/to_line schneiden nur auf Wunsch ein Fenster aus content.
 * Basis: offener Plan = aktueller Dateistand, committeter Plan = Stand vor dem commit (file_versions).
 */
export async function getPlanOpsVollstaendig(args: {
  plan_id: string;
  op_index?: number;
  op_indices?: number[] | string;
  from_line?: number;
  to_line?: number;
}): Promise<Record<string, unknown>> {
  const pool = getPool();
  const plan = (await pool.query<{
    id: string; project: string; owner_agent_id: string | null; owner_identity_id?: string | null; ops: FileBatchOp[]; expected_hashes: Record<string, string>;
    previews: OpPreview[]; status: FileBatchStatus; reason: string | null;
  }>(
    `SELECT id::text AS id, project, owner_agent_id, owner_identity_id, committed_by_identity_id, cancelled_by_identity_id, ops, expected_hashes, previews, status, reason
       FROM file_batch_plans WHERE id = $1::bigint`,
    [args.plan_id],
  )).rows[0];
  if (!plan) return { success: false, error: 'plan_not_found', message: `Plan ${args.plan_id} nicht gefunden.` };
  const ops = Array.isArray(plan.ops) ? plan.ops : [];
  const previews = Array.isArray(plan.previews) ? plan.previews : [];
  const indices = uniqueStrings([...(opIndicesLesen(args.op_indices) ?? []), ...(args.op_index !== undefined && args.op_index !== null ? [args.op_index] : [])]
    .map((index) => String(Number(index)))).map(Number);
  if (indices.length === 0) return { success: false, error: 'op_index_fehlt', message: 'op_index oder op_indices angeben.' };
  const rueckzug = previews.find((preview) => preview?.withdrawn_from);
  const opStatus = rueckzug ? 'zurueckgezogen'
    : plan.status === 'open' || plan.status === 'conflict' ? 'aktiv'
      : plan.status === 'committed' ? 'committed'
        : plan.status === 'cancelled' ? 'verworfen' : plan.status;
  // P15-T22: Plan-Schatten statt "Op allein gegen die Basis" (Befund Plan 23535: ein Block vom ersten bis
  // zum letzten Edit, nachher auch fuer nicht anwendbare Ops, Basis = heutiger Stand, CRLF-Rauschen).
  // Alle Ops des Plans in commit-Reihenfolge auf den Stand bei plan(), nur im Speicher; je Op die Hunks,
  // die sie im Endstand erzeugt — ungekuerzt.
  const stand = await ladeSchattenStand(plan);
  const dateien = 'fehler' in stand ? [] : schattenDateien(stand, ops);
  // P15-T17 E3: gespeicherte Pruefbefunde; je Op die eigenen (und Kombinationsbefunde mit beteiligt).
  const alleBefunde = (await ladePlanBefunde(plan.id))?.befunde ?? [];
  const mehrere = new Set(ops.map((op) => opAgentKey(op,plan))).size > 1;
  const label = (liste: number[]): string =>
    `op ${liste.map((i) => `${i}${mehrere ? ` (${ops[i]?.agent_id ?? plan.owner_agent_id ?? '?'})` : ''}`).join(',')}`;
  const ergebnis: Array<Record<string, unknown>> = [];
  for (const index of indices) {
    const op = ops[index];
    if (!Number.isInteger(index) || !op) {
      ergebnis.push({ op_index: index, fehler: `op_index ${index} ausserhalb 0..${ops.length - 1}` });
      continue;
    }
    // P15-T36 Teil 2: Ops auf .env-Dateien nur maskiert zeigen (content, search/replace, edits, Anker).
    const volleOp: Record<string, unknown> = maskiereEnvOp({ ...op });
    let contentFenster: Record<string, number> | undefined;
    if (typeof volleOp.content === 'string' && (args.from_line !== undefined || args.to_line !== undefined)) {
      const zeilen = (volleOp.content as string).split('\n');
      const von = Math.max(1, Number(args.from_line ?? 1));
      const bis = Math.min(zeilen.length, Number(args.to_line ?? zeilen.length));
      volleOp.content = zeilen.slice(von - 1, bis).join('\n');
      contentFenster = { from_line: von, to_line: bis, gesamt_zeilen: zeilen.length };
    }
    const eintrag: Record<string, unknown> = {
      op_index: index,
      agent_id: op.agent_id ?? plan.owner_agent_id,
      ...(op.author_identity_id ? {author_identity_id:op.author_identity_id} : {}),
      status: opStatus,
      op: volleOp,
      ...(contentFenster ? { content_fenster: contentFenster } : {}),
      ...(previews.find((preview) => preview?.index === index) ? { preview: previews.find((preview) => preview?.index === index) } : {}),
    };
    if ('fehler' in stand) {
      eintrag.diff_fehlt = `Plan-Schatten nicht baubar: ${stand.fehler} — die Op selbst ist vollstaendig oben.`;
    } else {
      const gescheitert = stand.angewendet.fehler.find((f) => f.index === index);
      if (gescheitert) {
        eintrag.anwendbar = false;
        eintrag.nicht_anwendbar = gescheitert.message;
        eintrag.diff = null;
        eintrag.diff_hinweis = 'Op ist im Gesamtbild des Plans (Stand bei plan() + alle Ops in commit-Reihenfolge) nicht anwendbar — '
          + 'es gibt kein nachher. Die Op selbst steht vollstaendig unter op.';
      } else {
        eintrag.anwendbar = true;
        eintrag.diff = touchedPaths(op).map((filePath) => {
          const datei = dateien.find((d) => d.file_path === filePath);
          if (!datei) return { file_path: filePath, plus: 0, minus: 0, hinweis: 'im Endstand unveraendert' };
          const eigene = datei.hunkOps.map((liste, k) => (liste.includes(index) ? k : -1)).filter((k) => k >= 0);
          if (datei.d && eigene.length === 0) {
            return {
              file_path: filePath, plus: 0, minus: 0, ...(datei.drift ? { drift: datei.drift } : {}),
              hinweis: 'Op aendert im Endstand nichts sichtbar (Ergebnis gleich Basis oder von einer spaeteren Op ueberschrieben).',
            };
          }
          return maskiereEnvDiff(filePath, dateiAusgabe(datei, eigene, (k) => label(datei.hunkOps[k]), Number.MAX_SAFE_INTEGER, datei.ops));
        });
      }
    }
    const opBefunde = alleBefunde.filter((b) => b.op_index === index || (b.beteiligt ?? []).includes(index));
    if (opBefunde.length > 0) {
      eintrag.befunde = opBefunde;
      if (Array.isArray(eintrag.diff)) {
        eintrag.diff = (eintrag.diff as Array<Record<string, unknown>>).map((d) => (typeof d.text === 'string'
          ? { ...d, text: befundeImDiffText(d.text, opBefunde.filter((b) => b.datei === d.file_path)) }
          : d));
      }
    }
    ergebnis.push(eintrag);
  }
  return {
    success: true,
    plan_id: plan.id,
    plan_status: plan.status,
    owner_agent_id: plan.owner_agent_id,
    ...(plan.owner_identity_id ? {owner_identity_id:plan.owner_identity_id} : {}),
    ops_count: ops.length,
    basis: plan.status === 'committed'
      ? 'Stand vor dem commit (file_versions)'
      : 'Stand bei plan() (expected_hashes; bei Drift aus file_versions, siehe drift)',
    ops: ergebnis,
    message: `${ergebnis.length} Op(s) von Plan ${plan.id} vollstaendig (ungekuerzt). diff: Unified-Diff der Hunks, die die Op im Gesamtbild des Plans erzeugt `
      + '(Basis + alle Ops in commit-Reihenfolge, 3 Zeilen Umfeld, Kopf "op <index>", CRLF nur fuer die Anzeige normalisiert). anwendbar:false = kein nachher.',
  };
}

/** Kompakte Planansichten; wird ausschliesslich bei explizitem ansicht-Parameter verwendet. */
export type PlanStatusAnsicht = 'uebersicht' | 'befunde';

function kompakteOps(plan: FileBatchPlanRow, pruefBefunde: unknown[] = [], nurBefunde = false) {
  const ops = Array.isArray(plan.ops) ? plan.ops : [];
  const previews = Array.isArray(plan.previews) ? plan.previews : [];
  const rows = ops.map((op, index) => {
    const preview = previews.find((eintrag) => eintrag.index === index);
    const findings = pruefBefunde.filter((befund) => {
      if (!befund || typeof befund !== 'object') return false;
      const eintrag = befund as Record<string, unknown>;
      return eintrag.op_index === index || (eintrag.datei === op.file_path && eintrag.op_index === undefined);
    });
    return {
      index,
      agent_id: op.agent_id ?? plan.owner_agent_id,
      ...(op.author_identity_id ? {author_identity_id:op.author_identity_id} : {}),
      action: op.action,
      file_path: op.file_path,
      ...(op.new_path ? { new_path: op.new_path } : {}),
      ...(op.reason ? { reason: op.reason } : {}),
      status: preview?.ok === false ? 'fehler' : 'geprueft',
      ...(typeof preview?.size_before === 'number' ? { size_before: preview.size_before } : {}),
      ...(typeof preview?.size_after === 'number' ? { size_after: preview.size_after } : {}),
      ...(findings.length ? { befunde: findings } : {}),
    };
  });
  return nurBefunde ? rows.filter((op) => op.status === 'fehler' || 'befunde' in op) : rows;
}

export async function buildCompactPlanStatusResponse(
  plan: FileBatchPlanRow,
  ansicht: PlanStatusAnsicht,
): Promise<Record<string, unknown>> {
  const gespeichert = ansicht === 'befunde' ? await ladePlanBefunde(plan.id) : null;
  const pruefBefunde = Array.isArray(gespeichert?.befunde) ? gespeichert.befunde : [];
  const ops = kompakteOps(plan, pruefBefunde, ansicht === 'befunde');
  return schwaerzeEnvWerteInAntwort(plan.project, {
    success: true,
    plan_id: plan.id,
    project: plan.project,
    status: plan.status,
    ansicht,
    ops_count: Array.isArray(plan.ops) ? plan.ops.length : 0,
    count: ops.length,
    ops,
    // P22-T201: Debug des Schattenstand-Puffers (nur Co-Edit ohne Gate): treffer/verlaengert/neuaufbau/aus, ms, letzter Fall.
    ...(ansicht === 'befunde' && (plan as { coedit_methode?: string }).coedit_methode === 'ohne_gate' ? { schatten_puffer: schattenPufferStatus(plan.id) } : {}),
  });
}

export async function buildCompactSharedPlanStatusResponse(
  status: SharedPlanStatusResult,
  ansicht: PlanStatusAnsicht,
  project: string,
): Promise<Record<string, unknown>> {
  const zielPlan = status.primary_plan_id ? await getBatchPlan(status.primary_plan_id) : null;
  if (zielPlan) {
    const gespeichert = ansicht === 'befunde' ? await ladePlanBefunde(zielPlan.id) : null;
    const pruefBefunde = Array.isArray(gespeichert?.befunde) ? gespeichert.befunde : [];
    // Nur die eigenen Beitraege zeigen, wie die volle shared_plan_status-Antwort
    // (sie liest den eigenen Wartezustand, nicht den ganzen Zielplan).
    const ops = kompakteOps(zielPlan, pruefBefunde, ansicht === 'befunde')
      .filter((op) => status.contributions.some((beitrag) =>
        beitrag.file_path === op.file_path && opAgentKey(beitrag,zielPlan) === opAgentKey(op,zielPlan)));
    return schwaerzeEnvWerteInAntwort(project, {
      success: true,
      wait_token: status.wait_token,
      status: status.status,
      ansicht,
      primary_plan_id: status.primary_plan_id,
      waiting_agent: status.waiting_agent,
      count: ops.length,
      ops,
    });
  }
  const ops = status.contributions.map((op, index) => ({
    index,
    action: op.action,
    file_path: op.file_path,
    ...(op.new_path ? { new_path: op.new_path } : {}),
    ...(op.reason ? { reason: op.reason } : {}),
    status: status.status,
  }));
  return schwaerzeEnvWerteInAntwort(project, {
    success: true,
    wait_token: status.wait_token,
    status: status.status,
    ansicht,
    primary_plan_id: status.primary_plan_id,
    waiting_agent: status.waiting_agent,
    count: ansicht === 'befunde' ? 0 : ops.length,
    ops: ansicht === 'befunde' ? [] : ops,
  });
}


/** Einheitliche plan_status-Antwort fuer MCP-Server und REST-API. */
export function buildPlanStatusResponse(plan: FileBatchPlanRow): Record<string, unknown> {
  const opsCount = Array.isArray(plan.ops) ? plan.ops.length : 0;
  const previews = Array.isArray(plan.previews) ? plan.previews : [];
  const coeditOps = Array.isArray(plan.ops)
    ? plan.ops.filter((op) => op.agent_id && plan.owner_agent_id && opAgentKey(op,plan) !== ownerAgentKey(plan)).length
    : 0;
  return {
    success: true,
    plan_id: plan.id,
    project: plan.project,
    status: plan.status,
    owner_agent_id: plan.owner_agent_id,
    ...(plan.owner_identity_id ? {owner_identity_id:plan.owner_identity_id} : {}),
    open_for_coedit: plan.open_for_coedit,
    ops_count: opsCount,
    coedit_ops_count: coeditOps,
    files_touched: Object.keys(plan.expected_hashes ?? {}),
    previews,
    previews_count: previews.length,
    // Gemeinsamer Plan: wer uebernimmt, sieht, was andere schon beigetragen haben,
    // und muss es nicht noch einmal schreiben.
    contributors: uniqueStrings(
      (Array.isArray(plan.ops) ? plan.ops : []).map((op) => op.agent_id ?? plan.owner_agent_id ?? '').filter(Boolean),
    ),
    ops_overview: (Array.isArray(plan.ops) ? plan.ops : []).map((op, index) => ({
      index,
      agent_id: op.agent_id ?? plan.owner_agent_id,
      ...(op.author_identity_id ? {author_identity_id:op.author_identity_id} : {}),
      file_path: op.file_path,
      action: op.action,
      ...(op.line_start !== undefined ? { line_start: op.line_start, line_end: op.line_end } : {}),
      ...(op.after_line !== undefined ? { after_line: op.after_line } : {}),
      ...(op.new_path ? { new_path: op.new_path } : {}),
      ...(op.reason ? { reason: op.reason } : {}),
    })),
    // Zurueckgezogene Ops getrennt, mit wer/wann/Grund und ihren eigenen reasons.
    ...(plan.withdrawn && plan.withdrawn.length > 0 ? { withdrawn: plan.withdrawn } : {}),
    ...(plan.contributions && plan.contributions.length > 0 ? { contributions: plan.contributions } : {}),
    ...(plan.overlap_warnings && plan.overlap_warnings.length > 0 ? { overlap_warnings: plan.overlap_warnings } : {}),
    ...(plan.insert_notes && plan.insert_notes.length > 0 ? { insert_notes: plan.insert_notes } : {}),
    // Runde 3: Traeger/Quellplan — wohin seine zurueckgestellten Ops gehoeren (target_plan_id, auch spaet gebunden).
    ...(plan.coedit_waits && plan.coedit_waits.length > 0
      ? {
          coedit_waits: plan.coedit_waits,
          coedit_waits_hinweis: 'Eigene Waits dieses Plans: target_plan_id = Plan, in den coedit_add gehoert (null = Ziel entsteht noch). '
            + 'coedit_source_op_indexes = Nummern der zurueckgestellten Ops (fuer coedit_add mit op_index).',
        }
      : {}),
    // P15-T27: ein toter Wait bekommt nie mehr ein Ziel — der Weg ist ein erneuter plan, nicht cancel.
    ...(plan.status === 'open' && (plan.coedit_waits ?? []).some((wait) => wait.wait_status === 'expired')
      ? {
          coedit_waits_abgelaufen: 'Wait(s) mit wait_status expired: der Primaeragent haelt keine lebende Reservierung mehr (abgelaufen, freigegeben oder abgemeldet), '
            + `dort entsteht kein Ziel mehr. Einfach erneut files(action:"plan") mit denselben Ops: dein Traeger ${plan.id} wird wiederverwendet und zum normalen Plan `
            + '(gleiche plan_id, kein Wait, kein neuer Plan). Vorher nicht verwerfen.',
        }
      : {}),
    // Anzeige hier ist gekuerzt (previews[].context, ops_overview ohne Inhalt) — der Weg zur vollen Op:
    op_vollstaendig: `Jede Op ungekuerzt (alle Felder, content, Anker, reason, Status, betroffene Zeilen vorher/nachher): files(action:'plan_status', plan_id:'${plan.id}', op_index:N) oder op_indices:[...]; from_line/to_line schneiden ein Fenster aus sehr grossem content.`,
    ...(plan.commit_wartet_auf && plan.commit_wartet_auf.length > 0
      ? {
          commit_wartet_auf: plan.commit_wartet_auf,
          commit_hinweis: `commit wartet auf ${plan.commit_wartet_auf.length} aktive(n), noch nicht bereite(n) Beitragende(n) — sie arbeiten laut Tool-Aktivitaet noch daran. commit mit wait_seconds schreibt, sobald alle ready/no_changes melden oder inaktiv werden (inaktiv_ab).`,
        }
      : {}),
    ...(previews.length < opsCount
      ? {
          previews_hint:
            `previews decken ${previews.length} von ${opsCount} Op(s) ab: Sie stammen aus dem plan-Trockenlauf des Primaerplans. ` +
            'Per coedit_add angehaengte Ops werden nicht einzeln vorab dry-gerunt, sondern erst beim commit gemeinsam validiert; ' +
            'danach enthaelt previews alle Ops. Nichts wurde gekappt.',
        }
      : {}),
    ...(() => {
      const failedOps = failedOpsOf(previews);
      const supersededBy = /\[ersetzt durch Plan (\d+)\]/.exec(plan.reason ?? '')?.[1];
      if (supersededBy || plan.status !== 'open') {
        // Befund 693bbf48 (e): kein "Korrigieren" mehr an einem erledigten Plan.
        return {
          ...(supersededBy ? { superseded_by: supersededBy } : {}),
          ...(failedOps.length > 0
            ? {
                failed_ops: failedOps,
                failed_hint: `Plan ist ${plan.status}${supersededBy ? ` — ersetzt durch Folgeplan ${supersededBy}` : ''}; hier ist nichts mehr zu korrigieren.`,
              }
            : {}),
        };
      }
      return failedOps.length > 0
        ? {
            failed_ops: failedOps,
            failed_hint: `Plan enthaelt gescheiterte Ops und ist nicht committbar. Zum Reparieren plan_update mit op_index statt cancel + neu planen: files(action:"plan_update", plan_id:"${plan.id}", op_index:${failedOps[0].index}, ops:[<korrigierte Op>]) — ersetzt die Op im selben Plan.`,
          }
        : {};
    })(),
    // P22-T199: Schalter coedit_ohne_gate EIN - Zustand je Op statt Ready-Gate; Teilcommits mit eigener batch_id.
    ...(plan.coedit_methode
      ? {
          coedit_methode: plan.coedit_methode,
          offen: plan.offen ?? [],
          ohne_gate_hinweis: 'Schalter coedit_ohne_gate EIN: kein ready, kein Warten. commit schreibt jederzeit alle gueltigen Ops (offen[].zustand gueltig); '
            + 'fehlerhafte, kollidierende oder gedriftete Ops bleiben beim Autor und blockieren niemanden. Korrektur: plan_update (op_index) bzw. coedit_add mit op_index.',
          ...(failedOpsOf(previews).length > 0 ? { failed_hint: 'Schalter coedit_ohne_gate EIN: gescheiterte Ops sperren den commit nicht; geschrieben werden die gueltigen.' } : {}),
        }
      : {}),
    ...(plan.teilcommits && plan.teilcommits.length > 0 ? { teilcommits: plan.teilcommits } : {}),
    reason: plan.reason,
    created_at: plan.created_at,
    committed_at: plan.committed_at,
    // Befund 875d6a8c (e): wer hat committet, unter welcher batch_id (fuer restore_batch).
    ...(plan.status === 'committed'
      ? { batch_id: plan.id, committed_by: /\[committed von ([^\]]+)\]/.exec(plan.reason ?? '')?.[1] ?? null }
      : {}),
  };
}

// ─── P15-T22: Plan-Schatten + Diff ─────────────────────────────────────────────────────────────────

/**
 * Plan-Schatten (User-Vorgabe 11.10.2026, Konzept d747d128 / ee444d99 / 5f914485): je betroffener Datei
 * der Stand bei plan() (Hash in expected_hashes) und der Endstand nach ALLEN Ops in commit-Reihenfolge —
 * gebaut mit derselben Anwende-Schleife wie commit (wendeOpsAn), NUR im Speicher, nie persistiert, nie in
 * code_files/Index/Qdrant/Sync. Grundlage fuer die Diffs (P15-T22) und die Pruefungen (P15-T17).
 */
interface SchattenStand {
  basen: Map<string, string>;
  buffers: Map<string, PreparedFile>;
  angewendet: Angewendet;
  /** Je Datei: Hinweis, wenn die Datei seit plan() geaendert wurde. */
  drift: Map<string, string>;
}

export interface PlanDiffDatei {
  file_path: string;
  /** Ops, die diese Datei im Endstand aendern (Original-Index des Plans). */
  ops: number[];
  plus: number;
  minus: number;
  /** Unified-Diff (Kopf je Hunk: "@@ -a,n +b,m @@ op <index>"). */
  text?: string;
  crlf?: true;
  nur_zeilenenden?: true;
  neu?: true;
  geloescht?: true;
  drift?: string;
  gekappt?: { zeilen: number; hunks: number; hinweis: string };
  hinweis?: string;
}

export interface PlanDiff {
  dateien: PlanDiffDatei[];
  nicht_anwendbar?: Array<{ op_index: number; file_path: string; agent_id: string | null; fehler: string }>;
  /** Dauer fuer Diff (inkl. Laden der Basis bei plan_status) in ms. */
  ms: number;
  hinweis: string;
}


/**
 * Position x (0-basiert, Zeilengrenze) durch die Bereiche einer spaeteren Op schieben. links = Anfang
 * einer Spanne, rechts = Ende. Eine Einfuegung genau an x gehoert nicht zur Spanne.
 */
function schiebe(x: number, spaeter: Bereich[], seite: 'links' | 'rechts'): number {
  let off = 0;
  for (const r of spaeter) {
    if (r.a1 < x || (r.a1 === x && r.a0 < r.a1)) { off = r.b1 - r.a1; continue; }
    if (r.a0 === r.a1 && r.a0 === x) return seite === 'links' ? r.b1 : r.b0;
    if (r.a0 < x) return seite === 'links' ? r.b0 : r.b1;
    break;
  }
  return x + off;
}

/** Je Op ihre geaenderten Zeilen im ENDSTAND der Datei (durch alle spaeteren Ops derselben Datei geschoben). */
function opBereicheImEndstand(angewendet: Angewendet, ops: FileBatchOp[]): Map<number, Array<[number, number]>> {
  const proDatei = new Map<string, Array<{ index: number; bereiche: Bereich[] }>>();
  for (const index of angewendet.folge) {
    const bereiche = angewendet.bereiche.get(index);
    if (!bereiche) continue;
    const liste = proDatei.get(ops[index].file_path) ?? [];
    liste.push({ index, bereiche });
    proDatei.set(ops[index].file_path, liste);
  }
  const out = new Map<number, Array<[number, number]>>();
  for (const liste of proDatei.values()) {
    // Sehr viele Ops auf einer Datei: Zuordnung je Hunk dann ueber alle Ops der Datei (O(Ops^2) vermeiden).
    if (liste.length > 500) continue;
    liste.forEach(({ index, bereiche }, k) => {
      let spannen = bereiche.map((b) => [b.b0, b.b1] as [number, number]);
      for (let j = k + 1; j < liste.length; j++) {
        const spaeter = liste[j].bereiche;
        spannen = spannen.map(([s, e]) => {
          const s2 = schiebe(s, spaeter, 'links');
          return [s2, Math.max(s2, schiebe(e, spaeter, 'rechts'))] as [number, number];
        });
      }
      out.set(index, spannen);
    });
  }
  return out;
}

function beruehrt(s: number, e: number, b: Bereich): boolean {
  if (s < e && b.b0 < b.b1) return s < b.b1 && e > b.b0;
  return s <= b.b1 && e >= b.b0;
}

interface SchattenDatei {
  file_path: string;
  d: DateiDiff | null;
  /** Je Hunk die Ops (Original-Index), die ihn erzeugen. */
  hunkOps: number[][];
  ops: number[];
  neu: boolean;
  geloescht: boolean;
  zu_gross?: number;
  drift?: string;
}

/** Diff Basis -> Endstand je Datei und Zuordnung jedes Hunks zu seinen Ops. */
function schattenDateien(stand: SchattenStand, ops: FileBatchOp[]): SchattenDatei[] {
  const imEnd = opBereicheImEndstand(stand.angewendet, ops);
  const out: SchattenDatei[] = [];
  for (const [filePath, basis] of stand.basen) {
    const buf = stand.buffers.get(filePath);
    if (!buf) continue;
    const ergebnis = buf.deleted ? '' : buf.finalContent;
    const opsDerDatei = stand.angewendet.folge.filter((i) => touchedPaths(ops[i]).includes(filePath)).sort((a, b) => a - b);
    if (opsDerDatei.length === 0 && basis === ergebnis) continue;
    const drift = stand.drift.get(filePath);
    const gemeinsam = {
      file_path: filePath,
      ops: opsDerDatei,
      neu: basis === '' && !buf.deleted && ergebnis !== '',
      geloescht: Boolean(buf.deleted) && basis !== '',
      ...(drift ? { drift } : {}),
    };
    const groesse = Math.max(basis.length, ergebnis.length);
    if (groesse > diffMaxZeichen()) {
      out.push({ ...gemeinsam, d: null, hunkOps: [], zu_gross: groesse });
      continue;
    }
    const d = dateiDiff(basis, ergebnis);
    const ohneZuordnung = opsDerDatei.filter((i) => !imEnd.has(i));
    const hunkOps = d.hunks.map((h) => {
      const treffer = opsDerDatei.filter((i) => (imEnd.get(i) ?? []).some(([s, e]) => h.bereiche.some((b) => beruehrt(s, e, b))));
      const alle = [...new Set([...treffer, ...ohneZuordnung])].sort((a, b) => a - b);
      return alle.length > 0 ? alle : [...opsDerDatei];
    });
    out.push({ ...gemeinsam, d, hunkOps });
  }
  return out;
}

/** Eine Datei (bzw. die Hunks hunkIndizes) als Antwort-Eintrag; maxZeilen kappt den Text. */
function dateiAusgabe(
  datei: SchattenDatei,
  hunkIndizes: number[],
  kopf: (k: number) => string,
  maxZeilen: number,
  opsAnzeige: number[],
): PlanDiffDatei {
  const aus: PlanDiffDatei = {
    file_path: datei.file_path,
    ops: opsAnzeige,
    plus: 0,
    minus: 0,
    ...(datei.neu ? { neu: true as const } : {}),
    ...(datei.geloescht ? { geloescht: true as const } : {}),
    ...(datei.drift ? { drift: datei.drift } : {}),
  };
  if (!datei.d) {
    return { ...aus, hinweis: `Datei zu gross fuer ein Diff (${datei.zu_gross} Zeichen > FILES_DIFF_MAX_ZEICHEN ${diffMaxZeichen()}) — die Ops selbst: plan_status(op_index).` };
  }
  const d = datei.d;
  const hunks = hunkIndizes.map((k) => d.hunks[k]);
  for (const h of hunks) for (const b of h.bereiche) { aus.minus += b.a1 - b.a0; aus.plus += b.b1 - b.b0; }
  if (d.crlf) aus.crlf = true;
  if (d.nur_zeilenenden) aus.nur_zeilenenden = true;
  if (hunks.length === 0) return { ...aus, hinweis: d.nur_zeilenenden ? 'nur Zeilenenden geaendert (CRLF/LF)' : 'keine Aenderung' };
  if (maxZeilen <= 0) {
    return { ...aus, gekappt: { zeilen: aus.plus + aus.minus, hunks: hunks.length, hinweis: 'Antwort-Budget erschoepft — Diff dieser Datei: files(action:"plan_status", plan_id, op_index).' } };
  }
  const nummer = new Map(hunks.map((h, i) => [h, hunkIndizes[i]] as const));
  const t = diffText(d, hunks, (h) => kopf(nummer.get(h) ?? 0), maxZeilen);
  return {
    ...aus,
    text: t.text,
    ...(t.gekappt
      ? { gekappt: { ...t.gekappt, hinweis: `gekappt bei ${maxZeilen} Zeilen (FILES_DIFF_MAX_ZEILEN) — einzelne Op ungekuerzt: files(action:"plan_status", plan_id, op_index).` } }
      : {}),
  };
}

/** Kompaktes Diff eines ganzen Plans (je Datei ueber alle Ops). indexMap/nurDateien: Teilplan (planBatch mit Waits). */
function planDiffAus(args: {
  ops: FileBatchOp[];
  owner: string | null;
  stand: SchattenStand;
  start: number;
  previews?: OpPreview[];
  nurDateien?: Set<string>;
  indexMap?: Map<number, number>;
}): PlanDiff {
  const { ops, stand } = args;
  const zeige = (i: number): number => (args.indexMap ? args.indexMap.get(i) ?? i : i);
  const agentVon = (i: number): string | null => ops[i]?.agent_id ?? args.owner;
  const mehrere = new Set(ops.map((_, i) => agentVon(i))).size > 1;
  const label = (liste: number[]): string => `op ${liste.map((i) => `${zeige(i)}${mehrere ? ` (${agentVon(i) ?? '?'})` : ''}`).join(',')}`;
  let budget = diffMaxZeilen() * 4;
  const dateien: PlanDiffDatei[] = [];
  for (const datei of schattenDateien(stand, ops)) {
    if (args.nurDateien && !args.nurDateien.has(datei.file_path)) continue;
    const alle = (datei.d?.hunks ?? []).map((_, k) => k);
    const ausgabe = dateiAusgabe(datei, alle, (k) => label(datei.hunkOps[k]), Math.min(diffMaxZeilen(), budget), datei.ops.map(zeige));
    budget -= ausgabe.text ? ausgabe.text.split('\n').length : 0;
    // P15-T36 Teil 2: Diff von .env-Dateien nur maskiert ausliefern.
    dateien.push(maskiereEnvDiff(datei.file_path, ausgabe));
  }
  const nichtAnwendbar = stand.angewendet.fehler
    .filter((f) => (!args.previews || args.previews[f.index]?.ok === false) && (!args.indexMap || args.indexMap.has(f.index)))
    .map((f) => ({ op_index: zeige(f.index), file_path: ops[f.index].file_path, agent_id: agentVon(f.index), fehler: f.message.slice(0, 500) }));
  return {
    dateien,
    ...(nichtAnwendbar.length > 0 ? { nicht_anwendbar: nichtAnwendbar } : {}),
    ms: Math.round((performance.now() - args.start) * 10) / 10,
    hinweis: 'Unified-Diff je Datei aus dem Plan-Schatten: Basis = Stand bei plan(), alle anwendbaren Ops in commit-Reihenfolge, 3 Zeilen Umfeld, '
      + 'Kopf je Hunk "op <index>". CRLF nur fuer die Anzeige normalisiert. nicht_anwendbar: diese Ops fehlen im Diff (kein erfundenes nachher). '
      + 'Einzelne Op ungekuerzt: files(action:"plan_status", plan_id, op_index).',
  };
}

/**
 * Basis des Schattens laden: committeter Plan = Stand vor dem commit (file_versions mit dem Hash aus
 * expected_hashes); sonst der aktuelle Stand, wenn sein Hash dem bei plan() gleicht — andernfalls (Drift)
 * der Stand bei plan() aus file_versions plus Hinweis, und wenn der fehlt, der aktuelle Stand plus Hinweis.
 */
async function ladeSchattenStand(plan: {
  id: string; project: string; ops: FileBatchOp[]; expected_hashes: Record<string, string>; status: FileBatchStatus;
}): Promise<SchattenStand | { fehler: string }> {
  const pool = getPool();
  const ops = Array.isArray(plan.ops) ? plan.ops : [];
  const pfade = uniqueStrings([...Object.keys(plan.expected_hashes ?? {}), ...ops.flatMap(touchedPaths)]);
  const ausVersion = async (filePath: string, hash: string): Promise<string | null> => (hash === EMPTY_CONTENT_HASH ? '' : (await pool.query<{ content: string }>(
    `SELECT content FROM file_versions WHERE project = $1 AND file_path = $2 AND content_hash = $3
      ORDER BY (batch_id = $4::bigint) DESC NULLS LAST, id DESC LIMIT 1`,
    [plan.project, filePath, hash, plan.id],
  )).rows[0]?.content ?? await abbildInhaltNachHash(plan.project, filePath, hash));
  const basen = new Map<string, string>();
  const drift = new Map<string, string>();
  for (const filePath of pfade) {
    const hash = plan.expected_hashes?.[filePath];
    if (plan.status === 'committed' && hash) {
      const damals = await ausVersion(filePath, hash);
      if (damals !== null) { basen.set(filePath, damals); continue; }
      basen.set(filePath, (await getFileContentFromPg(plan.project, filePath)) ?? '');
      drift.set(filePath, 'Stand vor dem commit ist nicht mehr lesbar (file_versions) — Diff gegen den AKTUELLEN Stand, ungenau.');
      continue;
    }
    const aktuell = (await getFileContentFromPg(plan.project, filePath)) ?? '';
    const aktuellHash = contentHash(aktuell);
    if (!hash || aktuellHash === hash) { basen.set(filePath, aktuell); continue; }
    const folge = plan.status === 'open' ? ' commit endet stale — neu planen.' : '';
    const damals = await ausVersion(filePath, hash);
    if (damals !== null) {
      basen.set(filePath, damals);
      drift.set(filePath, `Datei seit plan() geaendert (Hash ${hash.slice(0, 8)} -> ${aktuellHash.slice(0, 8)}); Diff gegen den Stand bei plan().${folge}`);
    } else {
      basen.set(filePath, aktuell);
      drift.set(filePath, `Datei seit plan() geaendert (Hash ${hash.slice(0, 8)} -> ${aktuellHash.slice(0, 8)}), Stand bei plan() nicht mehr lesbar — Diff gegen den AKTUELLEN Stand.${folge}`);
    }
  }
  const buffers = new Map([...basen].map(([filePath, text]) => [filePath, new PreparedFile(text)] as const));
  try {
    const angewendet = wendeOpsAn(buffers, ops, {
      zeilen: (filePath) => (basen.get(filePath)?.length ?? 0) <= diffMaxZeichen(),
      fein: true,
      weiterBeiFehler: true,
    });
    return { basen, buffers, angewendet, drift };
  } catch (error) {
    return { fehler: (error as Error).message };
  }
}

/**
 * P15-T22 Ziel 2: nach dem commit aus den tatsaechlich uebernommenen Ops (Plan-Schatten des committeten
 * Plans: Stand vor dem commit + alle Ops) je Datei das endgueltige Diff an die file_versions-Zeile des
 * Batches haengen (content = Stand vor dem Schreiben). Nur das Diff wird gespeichert, nie der Schatten.
 */
export async function schreibeCommitDiffs(planId: string): Promise<number> {
  const plan = (await getPool().query<{
    id: string; project: string; owner_agent_id: string | null; owner_identity_id?: string | null; ops: FileBatchOp[]; expected_hashes: Record<string, string>; status: FileBatchStatus;
  }>(
    `SELECT id::text AS id, project, owner_agent_id, owner_identity_id, committed_by_identity_id, cancelled_by_identity_id, ops, expected_hashes, status FROM file_batch_plans WHERE id = $1::bigint`,
    [planId],
  )).rows[0];
  if (!plan || plan.status !== 'committed') return 0;
  const ops = Array.isArray(plan.ops) ? plan.ops : [];
  const stand = await ladeSchattenStand(plan);
  if ('fehler' in stand) return 0;
  const mehrere = new Set(ops.map((op) => opAgentKey(op,plan))).size > 1;
  const label = (liste: number[]): string =>
    `op ${liste.map((i) => `${i}${mehrere ? ` (${ops[i]?.agent_id ?? plan.owner_agent_id ?? '?'})` : ''}`).join(',')}`;
  let geschrieben = 0;
  for (const datei of schattenDateien(stand, ops)) {
    const { file_path: filePath, ...rest } = dateiAusgabe(datei, (datei.d?.hunks ?? []).map((_, k) => k), (k) => label(datei.hunkOps[k]), diffMaxZeilen(), datei.ops);
    const r = await getPool().query(
      `UPDATE file_versions SET diff = $4::jsonb
        WHERE project = $1 AND batch_id = $2::bigint AND file_path = $3 AND diff IS NULL`,
      [plan.project, plan.id, filePath, JSON.stringify({ ...rest, plan_id: plan.id, quelle: 'commit' })],
    );
    geschrieben += r.rowCount ?? 0;
  }
  return geschrieben;
}

function diffNachCommitPlanen(planId: string): void {
  setImmediate(() => {
    schreibeCommitDiffs(planId).catch((error) => {
      console.error(`[file-batch] P15-T22: Diff nach commit ${planId} nicht geschrieben (wird beim Lesen nachberechnet): ${(error as Error).message}`);
    });
  });
}

/** P15-T22: kompaktes Diff eines gespeicherten Plans (plan_status ohne op_index). */
export async function planSchattenDiff(plan: FileBatchPlanRow): Promise<PlanDiff | { fehler: string }> {
  const start = performance.now();
  const stand = await ladeSchattenStand(plan);
  if ('fehler' in stand) return { fehler: `Plan-Schatten nicht baubar: ${stand.fehler}` };
  return planDiffAus({ ops: Array.isArray(plan.ops) ? plan.ops : [], owner: plan.owner_agent_id, stand, start, previews: plan.previews });
}

/** P6-T27: read-only Bruecke zur gemeinsamen Op-Anwendung, keine zweite Edit-Engine. */
export async function getCodeIntelSchatten(plan: Parameters<typeof ladeSchattenStand>[0]): Promise<{
  dateien: Array<{ file_path: string; content: string; deleted: boolean; neu: boolean; drift?: string }>;
  nicht_anwendbar: Array<{ op_index: number; file_path: string; fehler: string }>;
}> {
  const stand = await ladeSchattenStand(plan);
  if ('fehler' in stand) throw new Error('Plan-Schatten nicht baubar');
  const beruehrt = new Set(stand.angewendet.folge.flatMap(i => {
    const op = plan.ops[i];
    return op.action === 'copy' ? [op.new_path!] : op.new_path ? [op.file_path, op.new_path] : [op.file_path];
  }));
  return {
    dateien: [...stand.buffers].filter(([file]) => beruehrt.has(file)).map(([file, buffer]) => ({
      file_path: file, content: maskiereDatei(file, buffer.finalContent),
      deleted: buffer.deleted === true, neu: buffer.wasNewlyCreated === true,
      ...((stand.drift.get(file) ?? stand.drift.get(plan.ops.find(op => op.new_path === file && stand.drift.has(op.file_path))?.file_path ?? ''))
        ? { drift: stand.drift.get(file) ?? stand.drift.get(plan.ops.find(op => op.new_path === file && stand.drift.has(op.file_path))!.file_path) } : {}),
    })),
    nicht_anwendbar: stand.angewendet.fehler.map(f => ({
      op_index: f.index, file_path: plan.ops[f.index].file_path, fehler: 'Operation nicht anwendbar; plan_status mit op_index untersuchen',
    })),
  };
}

/**
 * P22-T263 Leinwand (User 01.11.2026, thought ad8d1f41): Plan-Schatten je Datei VOLLSTAENDIG fuer die Editor-Leinwand.
 * Basis und Endstand ungekuerzt (unmaskiert; maskiert wird in editor-plan-strom.ts), Zeilen-Diff mit Hunks (3 Zeilen Umfeld),
 * je Hunk die erzeugenden Ops und die nicht anwendbaren Ops mit Grund. Nur lesend, dieselbe Op-Anwendung wie plan_status.
 */
export async function planSchattenVollstaendig(plan: Parameters<typeof ladeSchattenStand>[0]): Promise<{
  dateien: Array<{
    file_path: string; basis: string; ergebnis: string | null; d: DateiDiff | null; hunk_ops: number[][]; ops: number[];
    neu: boolean; geloescht: boolean; drift?: string; zu_gross?: number;
  }>;
  nicht_anwendbar: Array<{ op_index: number; file_path: string; fehler: string }>;
} | { fehler: string }> {
  const stand = await ladeSchattenStand(plan);
  if ('fehler' in stand) return { fehler: stand.fehler };
  const ops = Array.isArray(plan.ops) ? plan.ops : [];
  return {
    dateien: schattenDateien(stand, ops).map((s) => {
      const buf = stand.buffers.get(s.file_path);
      return {
        file_path: s.file_path, basis: stand.basen.get(s.file_path) ?? '', ergebnis: buf && !buf.deleted ? buf.finalContent : null,
        d: s.d, hunk_ops: s.hunkOps, ops: s.ops, neu: s.neu, geloescht: s.geloescht,
        ...(s.drift ? { drift: s.drift } : {}), ...(s.zu_gross ? { zu_gross: s.zu_gross } : {}),
      };
    }),
    nicht_anwendbar: stand.angewendet.fehler.map((f) => ({ op_index: f.index, file_path: ops[f.index]?.file_path ?? '', fehler: f.message })),
  };
}

/** plan_status-Antwort mit Diff je Datei ueber alle Ops (MCP-Server und REST-API). */
export async function buildPlanStatusResponseMitDiff(plan: FileBatchPlanRow): Promise<Record<string, unknown>> {
  // P6-T53: ausgelagerte Ops auch im REST-plan_status (mit Diff).
  const antwort = { ...buildPlanStatusResponse(plan), ...await ausgelagertFeld(plan.id) };
  // P15-T17 E3: gespeicherte Pruefbefunde (Zaehler je Op, op_indices_mit_befund) und im Diff unter ihrer Zeile.
  const gespeichert = await ladePlanBefunde(plan.id);
  const pruefung = befundUebersicht(gespeichert);
  try {
    const diff = await planSchattenDiff(plan);
    return { ...antwort, ...(pruefung ? { pruefung } : {}), diff: 'fehler' in diff ? diff : diffMitBefunden(diff, gespeichert?.befunde) };
  } catch (error) {
    return { ...antwort, ...(pruefung ? { pruefung } : {}), diff: { fehler: (error as Error).message } };
  }
}

// ─── P15-T17 E3: Pruefbefunde an Plan-Ops ────────────────────────────────────────────────────────

/**
 * Adapter Plan-Schatten -> Pruefdateien (plan-befunde.ts): je Datei Basis (Stand bei plan()), Endstand nach
 * allen Ops und je Op ihre Zeilenspannen im Endstand (opBereicheImEndstand, 0-basiert halboffen). Dieselbe
 * Anwende-Schleife wie commit und Diff (ee444d99 P.2), damit der Befund an der richtigen Op landet.
 */
function pruefDateienAus(stand: SchattenStand, ops: FileBatchOp[], owner: string | null, ownerIdentity?:string|null): PruefDatei[] {
  const imEnd = opBereicheImEndstand(stand.angewendet, ops);
  const out: PruefDatei[] = [];
  for (const [filePath, basis] of stand.basen) {
    const buf = stand.buffers.get(filePath);
    if (!buf) continue;
    const opsDerDatei = stand.angewendet.folge.filter((i) => touchedPaths(ops[i]).includes(filePath)).sort((a, b) => a - b);
    if (opsDerDatei.length === 0) continue;
    out.push({
      file_path: filePath,
      basis,
      ergebnis: buf.deleted ? '' : buf.finalContent,
      ...(buf.deleted ? { geloescht: true } : {}),
      ops: opsDerDatei.map((i) => ({ op_index: i, agent_id: ops[i]?.agent_id ?? owner,
        ...((ops[i]?.agent_id ? ops[i]?.author_identity_id : ownerIdentity) ? {author_identity_id:ops[i]?.agent_id ? ops[i].author_identity_id : ownerIdentity!} : {}), spannen: imEnd.get(i) ?? [] })),
    });
  }
  return out;
}

/** P16-T15: Code-Intel und files prüfen genau denselben Schatten/Basisstand, auch nach Drift. */
export async function getTypPruefDateienFuerPlan(project: string, planId: string, nachOp?: number): Promise<PruefDatei[]> {
  const plan = (await getPool().query<FileBatchPlanRow>(
    "SELECT id::text,project,ops,expected_hashes,status,owner_agent_id,owner_identity_id FROM file_batch_plans WHERE id=$1::bigint AND project=$2 AND status IN ('open','committed')",
    [planId, project])).rows[0];
  if (!plan) throw new Error('Plan in diesem Projekt nicht gefunden.');
  if (nachOp !== undefined && (!Number.isInteger(nachOp) || nachOp < 0 || nachOp >= plan.ops.length))
    throw new Error('stand_nach_op liegt außerhalb des Plans.');
  if (nachOp !== undefined) plan.ops = plan.ops.slice(0, nachOp + 1);
  const stand = await ladeSchattenStand(plan);
  if ('fehler' in stand || stand.angewendet.fehler.length) throw new Error('Plan-Schatten nicht vollständig anwendbar.');
  return pruefDateienAus(stand, plan.ops, plan.owner_agent_id, plan.owner_identity_id ?? null);
}

/** sha256 des Endstands je (nicht geloeschter) Datei, wie PlanPruefung.ergebnis_hashes. */
function ergebnisHashesAus(dateien: PruefDatei[]): Record<string, string> {
  return Object.fromEntries(dateien.filter((d) => !d.geloescht)
    .map((d) => [d.file_path, createHash('sha256').update(d.ergebnis).digest('hex')] as const));
}

function gleicheHashes(a: Record<string, string>, b: Record<string, string>): boolean {
  const schluessel = Object.keys(a);
  return schluessel.length === Object.keys(b).length && schluessel.every((k) => a[k] === b[k]);
}

/**
 * Notaus/Messvergleich: Pruefung und commit-Sperre der Plaene an/aus (Standard an). P22-T199: Einstellung plan_pruefung aktiv
 * (code_check build_einstellungen, projekt > global), Env FEHLERPRUEFUNG_PLAN nur noch Rueckfall (plan-pruef-einstellungen.ts).
 */
async function planPruefungAn(project: string | null): Promise<boolean> {
  return (await lesePlanPruefEinstellungen(project)).aktiv.wert;
}

/** So lange gilt eine gespeicherte Pruefung bei unveraendertem Endstand (ms; P22-T199: Einstellung gueltig_ms, Env FEHLERPRUEFUNG_GUELTIG_MS nur Rueckfall, Standard 60000). */
async function pruefungGueltigMs(project: string | null): Promise<number> {
  return (await lesePlanPruefEinstellungen(project)).gueltig_ms.wert;
}

/**
 * Plan-Schatten eines gespeicherten Plans neu bauen (aktueller Stand; bei Drift der Stand bei plan()), pruefen
 * und speichern. Quittierungen frueherer Pruefungen bleiben (Schluessel ohne Zeilen); quittierungen werden
 * angewendet. Ist der Endstand seit der letzten vollstaendigen Pruefung unveraendert und diese juenger als
 * FEHLERPRUEFUNG_GUELTIG_MS, wird sie wiederverwendet (z. B. auto_commit direkt nach plan).
 */
export async function pruefeGespeichertenPlan(
  planId: string,
  quittierungen: Array<{ id: string; grund?: string }> = [],
): Promise<{ pruefung: PlanPruefung; abgelehnt: Array<{ id: string; grund: string }>; neu_geprueft: boolean; dateien: PruefDatei[] } | null> {
  const plan = (await getPool().query<{
    id: string; project: string; owner_agent_id: string | null; owner_identity_id?: string | null; ops: FileBatchOp[]; expected_hashes: Record<string, string>; status: FileBatchStatus;
  }>(
    `SELECT id::text AS id, project, owner_agent_id, owner_identity_id, committed_by_identity_id, cancelled_by_identity_id, ops, expected_hashes, status FROM file_batch_plans WHERE id = $1::bigint`,
    [planId],
  )).rows[0];
  const ops = plan && Array.isArray(plan.ops) ? plan.ops : [];
  if (!plan || ops.length === 0) return null;
  // P22-T199: Notaus je Projekt (Einstellung plan_pruefung aktiv); vorher in pruefeGespeichertenPlanSicher per Env.
  if (!(await planPruefungAn(plan.project))) return null;
  const gueltigMs = await pruefungGueltigMs(plan.project);
  const stand = await ladeSchattenStand(plan);
  if ('fehler' in stand) return null;
  const dateien = pruefDateienAus(stand, ops, plan.owner_agent_id, plan.owner_identity_id ?? null);
  const vorher = await ladePlanBefunde(planId);
  let pruefung: PlanPruefung;
  let neuGeprueft = false;
  // P16-T15: andere Paketdateien/Abhängigkeiten können sich trotz gleicher Plan-Hashes geändert haben.
  // Die Typstufe nutzt ihren eigenen Paketcache; gespeicherte Gesamtbefunde niemals blind wiederverwenden.
  if (!vorher?.typen && !vorher?.build && !dateien.some(d => /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/.test(d.file_path))
    && vorher && vorher.status === 'fertig' && Date.now() - new Date(vorher.geprueft_am).getTime() < gueltigMs
    && gleicheHashes(vorher.ergebnis_hashes ?? {}, ergebnisHashesAus(dateien))
    && vorher.befunde.every(b=>(b.author_identity_id??null)===(b.op_index===null?null:ops[b.op_index]?.author_identity_id??null))) {
    pruefung = vorher;
  } else {
    pruefung = await pruefePlanDateien(plan.project, dateien, vorher?.befunde ?? []);
    neuGeprueft = true;
  }
  let abgelehnt: Array<{ id: string; grund: string }> = [];
  if (quittierungen.length > 0) {
    const q = quittiereBefunde(pruefung.befunde, quittierungen);
    pruefung = { ...pruefung, befunde: q.befunde };
    abgelehnt = q.abgelehnt;
  }
  if (neuGeprueft || quittierungen.length > 0) await speicherePlanBefunde(planId, pruefung);
  return { pruefung, abgelehnt, neu_geprueft: neuGeprueft, dateien };
}

async function pruefeGespeichertenPlanSicher(
  planId: string,
  quittierungen: Array<{ id: string; grund?: string }> = [],
): Promise<Awaited<ReturnType<typeof pruefeGespeichertenPlan>>> {
  // P22-T199: der Notaus (plan_pruefung aktiv, je Projekt) wird jetzt in pruefeGespeichertenPlan nach dem Laden geprueft.
  try {
    return await pruefeGespeichertenPlan(planId, quittierungen);
  } catch (error) {
    console.error(`[file-batch] P15-T17: Pruefung von Plan ${planId} fehlgeschlagen (non-blocking): ${(error as Error).message}`);
    return null;
  }
}

// ─── P22-T264: Web-Editor-User-Plan ─────────────────────────────────────────────────────────────────────

/** P22-T264: Agentenname der Ops, die der User im Web-Editor speichert (Owner des User-Plans, ohne Ausweis). */
export const EDITOR_USER_AGENT = 'user';
const EDITOR_USER_GRUND = 'P22-T264 Web-Editor: Aenderung des Users (Autor user)';

/**
 * P22-T264: belegter Web-Editor-User-Plan (Spalte editor_userplan, Schema 178; nur schreibeEditorUserPlan setzt sie). Eigene Abfrage
 * ueber den Pool, nie im Transaktions-Client (ein Fehler dort braeche die laufende Transaktion ab). Wirft nie.
 */
async function istEditorUserPlan(planId: string, leser: Pick<PoolClient, 'query'> = getPool()): Promise<boolean> {
  try {
    return (await leser.query<{ u: boolean }>('SELECT editor_userplan AS u FROM file_batch_plans WHERE id = $1::bigint', [planId])).rows[0]?.u === true;
  } catch { return false; }
}

/** P22-T264 (34558 (1)): Commit-Recht fuer belegte User-Plaene - aktiver Agent DIESES Projekts mit Ausweis. Wirft nie. */
async function aktiverProjektAgent(project: string): Promise<boolean> {
  const p = aktuellerAgentPrincipal();
  if (!p || p.art !== 'identity' || p.project !== project) return false;
  try {
    return ((await getPool().query("SELECT 1 FROM agent_identitaeten WHERE id = $1 AND project = $2 AND status = 'aktiv'", [p.identity_id, project])).rowCount ?? 0) > 0;
  } catch { return false; }
}

/** P22-T264: die Basis eines User-Plans liegt im Editor-Abbild (editor_abbild_dateien), nicht zwingend in file_versions. Wirft nie. */
async function abbildInhaltNachHash(project: string, filePath: string, hash: string): Promise<string | null> {
  try {
    return (await getPool().query<{ inhalt: string }>(
      `SELECT d.inhalt FROM editor_abbild_dateien d JOIN editor_abbilder a ON a.id = d.abbild_id
        WHERE a.project = $1 AND d.file_path = $2 AND d.basis_hash = $3 AND NOT d.maskiert
        ORDER BY a.erstellt_am DESC LIMIT 1`, [project, filePath, hash])).rows[0]?.inhalt ?? null;
  } catch { return null; }
}

/** P22-T264: Basisinhalt einer Plan-Datei - aktueller PG-Stand, wenn der Hash passt, sonst das Abbild, sonst der aktuelle Stand (Drift). */
async function editorBasisInhalt(project: string, filePath: string, hash: string): Promise<string> {
  const aktuell = (await getFileContentFromPg(project, filePath)) ?? '';
  if (contentHash(aktuell) === hash) return aktuell;
  return (await abbildInhaltNachHash(project, filePath, hash)) ?? aktuell;
}

const EDITOR_USERPLAN_OHNE_MELDUNG = new Set(['fremder_plan', 'already_committed', 'cancelled', 'plan_not_found', 'nothing_written', 'fs_plan_changed']);

/**
 * P22-T264 (34558 (3)): passt ein User-Plan beim commit nicht (Drift, gescheiterte Op, Pruefsperre, FS-Drift), bleibt er offen und der
 * Grund geht an den User (bestehende User-Inbox). Fremd-/Statusfehler ohne Bezug zum Inhalt melden nichts. Wirft nie.
 */
async function meldeEditorUserPlanFehler(planId: string, result: CommitBatchResult, caller: string | null): Promise<void> {
  if (result.success || EDITOR_USERPLAN_OHNE_MELDUNG.has(result.error)) return;
  try {
    const plan = (await getPool().query<{ project: string; u: boolean; status: string }>(
      'SELECT project, editor_userplan AS u, status::text AS status FROM file_batch_plans WHERE id = $1::bigint', [planId])).rows[0];
    if (!plan?.u) return;
    const { postToInbox } = await import('./inbox.js');
    await postToInbox(caller ?? 'system', 'user',
      `Dein Web-Editor-User-Plan ${planId} wurde nicht committet (${result.error}): ${String(result.message ?? '').slice(0, 800)} `
      + `Der Plan bleibt offen (Status ${plan.status}). ${caller ?? 'Der Agent'} kann korrigieren oder nachfragen; du kannst im Editor neu speichern.`,
      plan.project);
  } catch (error) {
    console.error(`[file-batch] P22-T264: User-Inbox fuer Plan ${planId} nicht geschrieben: ${(error as Error).message}`);
  }
}

/**
 * P22-T264 (User 01.11.2026, thoughts 2a26e5e1 + 2d18aa69; Entwurf aa478ab3; Freigabe #t128-team 34580): Speichern im Web-Editor
 * schreibt die gezielten Ops EINER Datei in den EINEN offenen User-Plan des Projekts (U2: neu oder dieselbe plan_id). Normaler
 * files-Plan (file_batch_plans, Co-Edit an, editor_userplan), aber ohne planBatch: kein Neuplanen, kein Wait, keine Reservierung.
 * expected_hashes der Datei = basis_hash des Abbilds (Freeze-Hash; Drift erkennt der normale commit). Vorschau = gemeinsamer
 * Trockenlauf (buildCombinedCoeditPreview) gegen die Abbildbasis bzw. den Basisstand der uebrigen Plan-Dateien, danach dieselbe
 * gespeicherte Pruefung wie plan/plan_update (pruefeGespeichertenPlanSicher: Syntax, Fehlermuster, Befunde je Op).
 * User-Ops dieser Datei werden ersetzt; Korrekturen von Agenten und andere Dateien bleiben. Leere Ops nehmen die Datei zurueck;
 * ein leerer Plan wird verworfen. Nur mit belegter Web-Editor-Herkunft (user-herkunft.ts, gesetzt nur in der REST-Route).
 */
export async function schreibeEditorUserPlan(args: {
  project: string; file_path: string; basis: string; basis_hash: string; ops: FileBatchOp[];
}): Promise<{ plan_id: string | null; status: FileBatchStatus | 'leer'; ops: FileBatchOp[]; expected_hashes: Record<string, string>; previews: OpPreview[];
  pruefung?: ReturnType<typeof befundUebersicht> }> {
  if (aktuelleUserHerkunft()?.kanal !== 'web-ui-editor') throw new Error('editor_userplan_nur_web_editor');
  const userOps: FileBatchOp[] = (args.ops.length > 0 ? await normalisiereOps(args.project, args.ops.map(withoutCoeditMetadata)) : [])
    .map((op) => ({ ...op, agent_id: EDITOR_USER_AGENT, reason: op.reason ?? EDITOR_USER_GRUND }));
  if (userOps.some((op) => touchedPaths(op).some((filePath) => filePath !== args.file_path))) throw new Error('editor_userplan_pfad_abweichend');
  const istUserOp = (op: FileBatchOp) => op.agent_id === EDITOR_USER_AGENT && !op.author_identity_id;
  const betrifft = (op: FileBatchOp) => touchedPaths(op).includes(args.file_path);
  let planId = '';
  let ops: FileBatchOp[] = [];
  let expected: Record<string, string> = {};
  let previews: OpPreview[] = [];
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`editor-userplan:${args.project}`]);
    const alt = (await client.query<{ id: string; ops: FileBatchOp[]; expected_hashes: Record<string, string> }>(
      `SELECT id::text AS id, ops, expected_hashes FROM file_batch_plans
        WHERE project = $1 AND editor_userplan AND status = 'open' ORDER BY id LIMIT 1 FOR UPDATE`, [args.project])).rows[0];
    const bisher: FileBatchOp[] = alt && Array.isArray(alt.ops) ? alt.ops : [];
    const korrekturen = bisher.filter((op) => betrifft(op) && !istUserOp(op));
    const altHash = alt?.expected_hashes?.[args.file_path];
    if (alt && korrekturen.length > 0 && altHash && altHash !== args.basis_hash) {
      throw new Error(`editor_userplan_basis_abweichend: ${args.file_path} hat im User-Plan ${alt.id} Korrekturen von Agenten auf einem anderen Abbild. `
        + 'Im selben Abbild speichern oder mit dem Agenten klaeren.');
    }
    ops = [...bisher.filter((op) => !betrifft(op)), ...userOps, ...korrekturen];
    const verbleibend = new Set(ops.flatMap(touchedPaths));
    expected = Object.fromEntries(Object.entries(alt?.expected_hashes ?? {})
      .filter(([filePath]) => verbleibend.has(filePath) && filePath !== args.file_path));
    if (verbleibend.has(args.file_path)) expected[args.file_path] = args.basis_hash;
    if (ops.length === 0) {
      if (alt) await client.query(`UPDATE file_batch_plans SET status = 'cancelled', reason = CONCAT_WS(' ', reason, $2::text) WHERE id = $1::bigint`,
        [alt.id, '[User hat alle Aenderungen im Web-Editor zurueckgenommen]']);
      await client.query('COMMIT');
      notifyPlanChange();
      return { plan_id: alt?.id ?? null, status: alt ? 'cancelled' : 'leer', ops: [], expected_hashes: {}, previews: [] };
    }
    const baselines = new Map<string, string>();
    for (const [filePath, hash] of Object.entries(expected)) {
      baselines.set(filePath, filePath === args.file_path ? args.basis : await editorBasisInhalt(args.project, filePath, hash));
    }
    previews = buildCombinedCoeditPreview({ ops, expected_hashes: expected } as unknown as FileBatchPlanRow, baselines).previews;
    if (alt) {
      await client.query(`UPDATE file_batch_plans SET ops = $2::jsonb, expected_hashes = $3::jsonb, previews = $4::jsonb WHERE id = $1::bigint`,
        [alt.id, JSON.stringify(ops), JSON.stringify(expected), JSON.stringify(previews)]);
      planId = alt.id;
    } else {
      planId = (await client.query<{ id: string }>(
        `INSERT INTO file_batch_plans (project, owner_agent_id, ops, expected_hashes, previews, open_for_coedit, reason, editor_userplan)
         VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::jsonb, true, $6, true) RETURNING id::text AS id`,
        [args.project, EDITOR_USER_AGENT, JSON.stringify(ops), JSON.stringify(expected), JSON.stringify(previews),
          'P22-T264 Web-Editor: User-Plan (Autor user; Agenten korrigieren im Co-Edit und committen)'])).rows[0].id;
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  notifyPlanChange();
  const geprueft = await pruefeGespeichertenPlanSicher(planId);
  return { plan_id: planId, status: 'open', ops, expected_hashes: expected, previews, ...(geprueft ? { pruefung: befundUebersicht(geprueft.pruefung) } : {}) };
}

// P16-T16 E1: die Build-Warteschlange fuehrt eingereihte commits ueber denselben Weg aus (kein Import-Zyklus).
registriereBuildCommitAusfuehrer((a) => {
  const k=a.__dateiAufruf as {project:string;agent_id:string|null;identity_id:string|null;bezug:NonNullable<ReturnType<typeof aktuellerAgentAufruf>>['bezug']}|undefined;
  const {__dateiAufruf:_,...args}=a;
  const run=()=>commitBatch(args as unknown as Parameters<typeof commitBatch>[0]) as unknown as Promise<Record<string,unknown>>;
  return k ? mitAgentAufrufKontext({principal:null,bezug:k.bezug},()=>mitFileAgentBezug(k.project,k,run)) : run();
});

/**
 * commit-Sperre (P15-T17 E3): vor dem Schreiben gegen den aktuellen Stand neu pruefen und befunde_quittieren
 * anwenden. Offener error-Befund an einer Op -> pruef_befunde, nichts geschrieben (warning/Altlast nie).
 * vermerk: quittierte error-Befunde fuer agent_note der file_versions (der Grund wird protokolliert, E-b).
 */
async function pruefeVorCommit(
  planId: string,
  quittierungen: Array<{ id: string; grund?: string }> = [],
  /** P16-T16 E1: fuer das Einreihen in die Build-Warteschlange (Projekt, Owner, commit-Argumente). */
  kontext?: { project: string; owner: string | null; args: Record<string, unknown> },
): Promise<{ sperre: CommitBatchResult | null; vermerk?: string; dateien?: PruefDatei[] }> {
  const ergebnis = await pruefeGespeichertenPlanSicher(planId, Array.isArray(quittierungen) ? quittierungen : []);
  if (!ergebnis) return { sperre: null };
  const { pruefung, abgelehnt } = ergebnis;
  const sperre = commitSperre(planId, pruefung.befunde);
  if (sperre) {
    return {
      sperre: {
        ...sperre,
        status: 'open',
        pruefung: befundUebersicht(pruefung),
        ...(abgelehnt.length > 0 ? { quittierung_abgelehnt: abgelehnt } : {}),
      } as unknown as CommitBatchResult,
    };
  }
  // P16-T16 E1: Build-Tor (nur bei wirksamem Schalter, dann ist pruefung.build gesetzt). Laeuft die projektweite
  // Pruefung noch oder wartet schon ein commit dieses Projekts, wird EINGEREIHT statt blockiert: nichts geschrieben,
  // die Warteschlange fuehrt den commit nach dem Resultat selbst aus und meldet es als Event. Neue Build-Fehler
  // sperren oben ueber commitSperre (quittierbar); 'teilweise'/'nicht_verfuegbar' sperren nie.
  const build = pruefung.build;
  if (kontext && build?.tor && !laeuftAusBuildWarteschlange()
    && (build.status === 'laeuft' || buildWarteschlangeLaenge(kontext.project) > 0)) {
    const agentArg = typeof kontext.args.agent_id === 'string' ? kontext.args.agent_id : undefined;
    const platz = reiheCommitEin(kontext.project, planId, {...kontext.args,__dateiAufruf:aktuellerAgentAufruf()?.bezug.modus !== 'alt' && aktuellerAgentAufruf() ? {project:kontext.project,agent_id:resolveAgentId(agentArg)??kontext.owner,identity_id:aktuelleAgentIdentityId(kontext.project,resolveAgentId(agentArg)??kontext.owner),bezug:aktuellerAgentAufruf()!.bezug} : undefined}, resolveAgentId(agentArg) ?? kontext.owner);
    return {
      sperre: {
        success: false,
        plan_id: planId,
        status: 'open',
        error: 'build_pruefung_eingereiht',
        geschrieben: false,
        eingereiht: true,
        warteschlange: platz,
        pruefung: befundUebersicht(pruefung),
        message: `commit eingereiht (Platz ${platz.position} von ${platz.laenge}): die projektweite Build-Pruefung fuer ${kontext.project} laeuft. `
          + 'Nichts geschrieben; die Warteschlange fuehrt den commit nach dem Resultat selbst aus und meldet das Ergebnis als Event '
          + '(ANNOUNCEMENT, Quelle build-pruefung). Die Warteschlange liegt nur im Speicher der API: solange die API nicht neu '
          + 'startet, kommt das Ergebnis von selbst - dann nicht erneut committen. Ein API-Neustart (Deploy) verwirft den Eintrag '
          + 'OHNE Event. Bleibt das Event aus: steht der Plan in plan_status noch auf open und fuehrt build_status die plan_id '
          + `nicht mehr in der Warteschlange, denselben commit erneut ausfuehren. Stand: code_check(action:"build_status", project:"${kontext.project}") `
          + `bzw. files(action:"plan_status", plan_id:"${planId}").`,
      } as unknown as CommitBatchResult,
    };
  }
  const quittiert = pruefung.befunde.filter((b) => b.status === 'quittiert' && b.severity === 'error');
  if (quittiert.length === 0) return { sperre: null, dateien: ergebnis.dateien };
  return {
    sperre: null,
    dateien: ergebnis.dateien,
    vermerk: quittiert.map((b) => `[Befund quittiert: ${b.pruefer} ${b.datei}:${b.zeilen[0]} op ${b.op_index ?? '-'} - ${b.quittiert_grund ?? ''}]`).join(' '),
  };
}

/**
 * P16-T23: Nachlauf-Ergebnis an den (schon committeten) Plan haengen - plan_status zeigt es in pruefung.build
 * (nachlauf, nachlauf_befunde). Bewusst NICHT in befunde: die sperren nur vor dem Schreiben.
 */
async function speichereNachlaufErgebnis(planId: string, e: BuildPlanErgebnis | null): Promise<void> {
  if (!e) return;
  const vorher = await ladePlanBefunde(planId);
  const basis: PlanPruefung = vorher ?? { status: 'fertig', dauer_ms: 0, befunde: [], altlasten: 0, ergebnis_hashes: {}, geprueft_am: new Date().toISOString() };
  await speicherePlanBefunde(planId, {
    ...basis,
    build: {
      ...e.stand, nachlauf: true,
      nachlauf_befunde: e.befunde.map((b) => ({ datei: b.datei, zeile: b.zeilen[0], ...(b.code ? { code: b.code } : {}), severity: b.severity, was: b.was, op_index: b.op_index })),
    },
  });
}

/** Befunde im Unified-Diff direkt unter ihrer Zeile im Endstand ("+"- bzw. Umfeld-Zeile): "!! befund <id> ...". */
function befundeImDiffText(text: string, befunde: PlanBefund[]): string {
  if (!text || befunde.length === 0) return text;
  const nachZeile = new Map<number, PlanBefund[]>();
  for (const b of befunde) nachZeile.set(b.zeilen[0], [...(nachZeile.get(b.zeilen[0]) ?? []), b]);
  const aus: string[] = [];
  let neu = 0;
  for (const zeile of text.split('\n')) {
    aus.push(zeile);
    const kopf = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(zeile);
    if (kopf) { neu = Number(kopf[1]); continue; }
    if (neu <= 0 || !(zeile.startsWith('+') || zeile.startsWith(' '))) continue;
    for (const b of nachZeile.get(neu) ?? []) {
      aus.push(`!! befund ${b.id} op ${b.op_index ?? '-'} ${b.severity}${b.status === 'quittiert' ? ' (quittiert)' : ''}: ${b.was}`.slice(0, 300));
    }
    neu++;
  }
  return aus.join('\n');
}

function diffMitBefunden(diff: PlanDiff, befunde: PlanBefund[] | undefined): PlanDiff {
  if (!befunde || befunde.length === 0) return diff;
  return {
    ...diff,
    dateien: diff.dateien.map((d) => (d.text ? { ...d, text: befundeImDiffText(d.text, befunde.filter((b) => b.datei === d.file_path)) } : d)),
  };
}

/** befunde_quittieren aus Tool-Argumenten (Array oder JSON-String) lesen. */
export function befundeQuittierenLesen(wert: unknown): Array<{ id: string; grund?: string }> | undefined {
  let roh = wert;
  if (typeof roh === 'string') {
    try { roh = JSON.parse(roh); } catch { return undefined; }
  }
  if (!Array.isArray(roh)) return undefined;
  const liste = roh
    .filter((q): q is Record<string, unknown> => Boolean(q) && typeof q === 'object' && typeof (q as Record<string, unknown>).id === 'string')
    .map((q) => ({ id: String(q.id), ...(typeof q.grund === 'string' ? { grund: q.grund } : {}) }));
  return liste.length > 0 ? liste : undefined;
}

/**
 * coedit_add (P15-T17 E3): nach dem Beitrag den gemeinsamen Plan neu pruefen. Der Befund haengt an der Op des
 * Beitragenden (agent_id der Op); ein Kombinationsfehler an der spaeteren Op mit beteiligt.
 */
export async function addCoeditContribution(args: Parameters<typeof addCoeditContributionKern>[0]): Promise<CoeditAddResult> {
  // P22-T198: auch direkte Core-Aufrufer erhalten den Vertrag statt TypeError vor der Kernvalidierung.
  if (!Array.isArray(args.ops) || args.ops.length === 0) throw new Error(`coedit_add fuer Plan ${args.plan_id} braucht ein nicht-leeres ops[] mit dem geplanten Beitrag (files plan, dann coedit_add).`);
  const ops=await normalisiereOps(args.project,args.ops.map(withoutCoeditMetadata));
  let fs_pruefung:FsPruefung;
  try {fs_pruefung=await pruefeFsDrift(args.project,ops.flatMap(touchedPaths));}
  catch(err) {
    if(err instanceof FsDriftFehler)return {success:false,plan_id:args.plan_id,appended_ops:0,already_consumed_ops:0,error:'fs_drift',fs_pruefung:err.fs_pruefung,message:err.message};
    throw err;
  }
  const roh = {...await addCoeditContributionKern({...args,ops}),fs_pruefung:await fsPruefungFuerAntwort(args.project,fs_pruefung)};
  if (!roh.success || !roh.plan_id) return roh;
  const neu = Number(roh.appended_ops ?? 0);
  // P22-T199 (E2): bei Schalter coedit_ohne_gate EIN den angenommenen Beitrag sofort bewerten und den Zustand der eigenen Ops
  // nennen (fehlerhaft/konflikt blockieren niemanden; Korrektur per coedit_add mit op_index bzw. plan_update).
  // t215: auch wenn dieser Aufruf nichts neu anhaengt (Wiederholung, already_consumed_ops) - dann alle Ops des Aufrufers.
  let eigeneZustaende: OffeneOp[] | undefined;
  let alleZustaende: OffeneOp[] | undefined;
  if (await coeditOhneGate(args.project)) {
    const gesamt = Number(roh.total_plan_ops ?? 0);
    const idx = Array.from({ length: neu }, (_, k) => gesamt - neu + k).filter((i) => i >= 0);
    await bewerteOffenePlanOps(roh.plan_id, idx, { nurUnbewertet: true });
    const stand = (await getPool().query<{ owner_agent_id: string | null; ops: FileBatchOp[]; op_zustaende: unknown }>(
      'SELECT owner_agent_id, ops, op_zustaende FROM file_batch_plans WHERE id = $1::bigint', [roh.plan_id])).rows[0];
    const aufrufer = resolveAgentId(args.agent_id) ?? null;
    if (stand) {
      alleZustaende = offeneOpsAus(stand);
      eigeneZustaende = alleZustaende.filter((op) => (neu > 0 ? idx.includes(op.op_index) : op.agent_id === aufrufer));
    }
  }
  if (!(neu > 0)) return eigeneZustaende ? { ...roh, coedit_methode: 'ohne_gate', eigene_op_zustaende: eigeneZustaende } : roh;
  const result = eigeneZustaende ? { ...roh, coedit_methode: 'ohne_gate', eigene_op_zustaende: eigeneZustaende } : roh;
  // P22-T201 (Freigabe T1): bei EIN entfaellt die Gesamtplan-Pruefung nach coedit_add. Das Op-Gate hat jede neue Op schon auf
  // dem kumulierten Stand ihrer Datei geprueft (Syntax/Fehlermuster); pruefung und eigene_befunde kommen aus den Op-Zustaenden.
  if (eigeneZustaende && alleZustaende) return { ...result, ...opGatePruefungAntwort(alleZustaende, eigeneZustaende) };
  const ergebnis = await pruefeGespeichertenPlanSicher(result.plan_id);
  if (!ergebnis) return result;
  const caller = resolveAgentId(args.agent_id) ?? null;
  const eigene = ergebnis.pruefung.befunde.filter((b) => fileAgentKey({agent_id:b.agent_id,identity_id:b.author_identity_id}) === fileCallerKey(args.project,caller) && b.status === 'offen');
  return {
    ...result,
    pruefung: befundUebersicht(ergebnis.pruefung),
    ...(eigene.length > 0
      ? { eigene_befunde: eigene.map((b) => ({ id: b.id, op_index: b.op_index, severity: b.severity, datei: b.datei, zeilen: b.zeilen, was: b.was })) }
      : {}),
  };
}
