/**
 * Synapse MCP - Consolidated files Tool
 * Dateien erstellen, lesen, bearbeiten, loeschen in PostgreSQL.
 * FileWatcher synchronisiert Aenderungen automatisch auf das Dateisystem.
 */

import {
  createFileInPg,
  updateFileInPg,
  mitFileTaskWarnung,
  ordneFileTasksZu,
  resolveProjectTaskId,
  softDeleteFile,
  snapshotFileVersion,
  moveFileInPg,
  copyFileInPg,
  getFileContentFromPg,
  replaceLines,
  insertAfterLine,
  deleteLines,
  searchReplace,
  searchReplaceBatch,
  searchReplaceEindeutig,
  getDocsForFile,
  getProjectRoot,
  pruefeFilesPfadArgs,
  EnvSchreibweg,
  applyContentRange,
  listFileVersions,
  listFileHistory,
  getFileVersion,
  restoreFileVersion,
  restoreBatch,
  restoreBatchVorschau,
  planBatch,
  replanBatch,
  planFailureResponse,
  buildCancelResponse,
  pollPlanStatus,
  getPlanOpsVollstaendig,
  opIndicesLesen,
  reservationTtlHint,
  commitBatch,
  befundeQuittierenLesen,
  nichtsGeschriebenBefund,
  cancelBatch,
  getBatchPlan,
  buildPlanStatusResponse,
  buildPlanStatusResponseMitDiff,
  buildCompactPlanStatusResponse,
  buildCompactSharedPlanStatusResponse,
  addCoeditContribution,
  markCoeditReady,
  markCoeditNoChanges,
  getSharedPlanStatus,
  resolveAgentId,
  embeddingPendingHint,
  pruefeUndBereiteSchreibenVor,
  markiereEinzelneDateiIgnoriert,
  holeSprachSkillVorschlaege,
  addFileReservations,
  releaseFileReservations,
  updateFileReservations,
  listFileReservations,
  normalizeReservationFilePaths,
  waehleReservierungsDateiliste,
  getDirectWriteReservationHint,
} from '@synapse/core';
import {refVergleich,REF_VERGLEICH_PARAMETER} from '@synapse/core';
import {rufeReverseApi} from './reverse.js';
import type { BatchEdit, FileBatchOp } from '@synapse/core';

import * as path from 'path';
import { ConsolidatedTool, str, reqStr, num, bool, strArray } from './types.js';
import { getProjectPath } from '../index.js';

export const filesTool: ConsolidatedTool = {
  definition: {
    name: 'files',
    description:
      'Dateien in PostgreSQL erstellen, lesen, bearbeiten und loeschen. ' +
      'FileWatcher synchronisiert Aenderungen auf das Dateisystem. ' +
      'Bei Write-Operationen werden automatisch Error-Patterns geprueft (wenn agent_id gesetzt). ' +
      'Auto-Versionierung: jede Aenderung erzeugt einen Snapshot in file_versions — abrufbar mit ' +
      'action="versions", einzelne Version lesen mit "get_version", zurueckrollen mit "restore" ' +
      'oder ganze Multi-File-Batches mit "restore_batch". ' +
      'Multi-File Plan/Commit: action="plan" mit ops[] (mehrere Dateien) → erhaelt plan_id + previews. ' +
      'action="commit" wendet Legacy-Plaene unveraendert an; Co-Edit-Plaene werden in genau einer Server-TX gegated, auf Hash-/Anchor-/Range-Konflikte geprueft und entweder gemeinsam committed oder terminal conflict. ' +
      'Snapshots tragen die batch_id → restore_batch rollt das ganze Plan-Set zurueck. ' +
      'auto_commit:true bei plan() spart den separaten commit-Call. ' +
      'agent_note speichert KI-Beobachtungen pro Batch (zusaetzlich zum User-reason). ' +
      'ops[].anchor_text / anchor_contains macht Pre-flight Verifikation auf der Ziel-Zeile (Schutz vor Drift). ' +
      'feature_tag, parent_version_id, git_commit_sha reichern Versions-Snapshots an. task_id (UUID oder P<n>-T<m>) verknuepft Writes und filtert versions/history.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['create', 'update', 'read', 'delete', 'move', 'copy', 'replace_lines', 'insert_after', 'delete_lines', 'search_replace', 'search_replace_batch', 'versions', 'get_version', 'restore', 'restore_batch', 'plan', 'commit', 'cancel', 'plan_status', 'history', 'reservation_add', 'reservation_release', 'reservation_update', 'reservation_list', 'coedit_add', 'coedit_ready', 'coedit_no_changes', 'shared_plan_status', 'plan_update', 'task_zuordnen'],
          description: 'Action inkl. Multi-File, Reservierungen und CE-3: coedit_add | coedit_ready | coedit_no_changes | shared_plan_status. plan_update korrigiert einen offenen Plan (op_index + ops) als Folgeplan mit eigener ID.',
        },
        project: {
          type: 'string',
          description: 'Projekt-Name',
        },
        artefakt_id: {type:'string',description:'P22-T191: UUID oder eindeutiger Artefaktname statt file_path.'},
        from_column: {type:'number',description:'Artefakt-read: Spaltencursor.'},
        expected_revision: {type:'number',description:'Artefakt-Schreiben: erwartete Revision.'},
        ohne_task: { type: 'boolean', description: 'history/versions: nur Versionen ohne Task; since/seit grenzt Altbestand ein. Kein automatischer Nachtrag.' },
        seit: { type: 'string', description: 'history/versions: Alias fuer since (ISO-Zeitpunkt/Datum), damit Altbestand nicht die Kontrolle fuellt.' },
        version_ids: { type: 'array', items: { type: 'string' }, description: 'task_zuordnen: explizite Versions-IDs, alternativ batch_id oder plan_id.' },
        ueberschreiben: { type: 'boolean', description: 'task_zuordnen: vorhandene Zuordnung nur mit true und grund ersetzen.' },
        grund: { type: 'string', description: 'Begruendung der Nachzuordnung; Pflicht beim Ueberschreiben, wird auditiert.' },
        task_id: { type: 'string', description: 'Optional: Task-UUID oder Kurz-ID P<n>-T<m>, wird validiert; plan gilt fuer alle Ops, ops[].task_id ueberschreibt.' },
        file_path: {
          oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' }, minItems: 1 }],
          description: 'Projekt-relativer Pfad. Array nur fuer reservation_add/release/list; bestehende Datei-Actions erwarten weiter einen String. Alias: reservation_add/release/list nehmen auch files, coedit_no_changes nimmt file_path statt files; beide gesetzt und verschieden -> Fehler.',
        },
        release_paths: { type: 'array', items: { type: 'string' }, description: 'reservation_update: explizit freizugebende Pfade.' },
        keep_paths: { type: 'array', items: { type: 'string' }, description: 'reservation_update: explizit beizubehaltende Pfade.' },
        add_paths: { type: 'array', items: { type: 'string' }, description: 'reservation_update: neu hinzuzunehmende Pfade.' },
        expires_at: { type: 'string', description: 'reservation_add/update: optionaler ISO-Ablaufzeitpunkt; Default skaliert mit 20 Minuten je Beteiligtem (max. 120); BASE=0 aktiviert Legacy 5 Minuten.' },
        reservation_agent_id: { type: 'string', description: 'reservation_list: optionaler Besitzer-Filter. agent_id bleibt Attribution des aufrufenden Agenten.' },
        agent_filter: { type: 'string', description: 'Expliziter Agent-Filter fuer history oder reservation_list.' },
        include_released: { type: 'boolean', description: 'reservation_list: auch bereits freigegebene Zeilen anzeigen (Default false).' },

        content: {
          type: 'string',
          description: 'Dateiinhalt (fuer create, update, replace_lines, insert_after)',
        },
        anchor_text: {
          type: 'string',
          description: 'update (oberste Ebene): OPTIONALER Drift-Schutz — Text, der im AKTUELLEN Dateiinhalt vorkommen muss (getrimmter Substring). Mismatch -> Fehler anchor_mismatch, es wird nichts geschrieben. Ohne Anker wird wie bisher direkt geschrieben. PFLICHT ist der Anker nur bei update-Ops in plan/files_batch (ops[].anchor_text).',
        },
        anchor_contains: {
          type: 'string',
          description: 'update (oberste Ebene): OPTIONAL, wie anchor_text, aber Substring exakt wie angegeben. Mismatch -> Fehler anchor_mismatch, kein Schreiben.',
        },
        new_path: {
          type: 'string',
          description: 'Neuer Pfad (fuer move, copy)',
        },
        line_start: {
          type: 'number',
          description: 'Start-Zeile (fuer replace_lines, delete_lines)',
        },
        line_end: {
          type: 'number',
          description: 'End-Zeile (fuer replace_lines, delete_lines)',
        },
        after_line: {
          type: 'number',
          description: 'Zeile nach der eingefuegt wird (fuer insert_after)',
        },
        search: {
          type: 'string',
          description: 'Suchstring (fuer search_replace)',
        },
        replace: {
          type: 'string',
          description: 'Ersetzungsstring (fuer search_replace)',
        },
        replace_all: {
          type: 'boolean',
          description: 'Fuer search_replace: alle Vorkommen ersetzen (Default false). Ohne replace_all muss search GENAU EINMAL vorkommen, sonst wird nichts geschrieben (Fehler nennt Trefferzahl und Zeilen).',
        },
        edits: {
          type: 'array',
          description: 'Edits fuer search_replace_batch (1..10.000 Elemente — praktisch unbegrenzt)',
          minItems: 1,
          maxItems: 10000,
          items: {
            type: 'object',
            properties: {
              search: { type: 'string', description: 'Exakter Suchstring' },
              replace: { type: 'string', description: 'Ersetzungsstring' },
              replace_all: { type: 'boolean', description: 'Alle Vorkommen ersetzen (default: false)' },
              regex: { type: 'boolean', description: 'P6-T54: search ist ein Regex.' },
              flags: { type: 'string', description: 'P6-T54: Regex-Flags i, m, s, u, y.' },
            },
            required: ['search', 'replace'],
          },
        },
        agent_id: {
          type: 'string',
          description: 'Agent-ID — aktiviert Error-Pattern-Check bei Write-Operationen',
        },
        ...REF_VERGLEICH_PARAMETER,
        from_line: {
          type: 'number',
          description: 'read: Start-Zeile (1-basiert, Standard: 1)',
        },
        to_line: {
          type: 'number',
          description: 'read: End-Zeile inklusiv (Standard: letzte Zeile). Wird automatisch reduziert wenn Content > 80k Zeichen.',
        },
        truncate_long_lines: {
          type: 'number',
          description: 'read: Zeilen laenger als N Zeichen kuerzen und Marker anhaengen. 0 = deaktiviert (Standard).',
        },
        version_id: {
          type: 'string',
          description: 'Versions-ID (BIGSERIAL als String). Pflicht fuer get_version/restore. Bei history (): zeigt die Korrektur-Chain ab dieser Version (rekursiv via parent_version_id).',
        },
        batch_id: {
          type: 'string',
          description: 'Batch-ID (fuer restore_batch — rollt alle Files einer Multi-File-Batch zurueck).',
        },
        vorschau: {
          type: 'boolean',
          description: 'restore_batch: true = nur Vorschau, schreibt NICHTS. Je Datei batch_diff (was der Batch geaendert hat) und rueckgaengig (was restore_batch jetzt aendern wuerde), als Unified-Diff.',
        },
        limit: {
          type: 'number',
          description: 'versions: Max Eintraege (Standard 50, Max 500).',
        },
        plan_id: {
          type: 'string',
          description: 'Plan-ID (fuer commit, cancel, plan_status, plan_update). String wegen BIGSERIAL.',
        },
        ansicht: {
          type: 'string',
          enum: ['uebersicht', 'befunde'],
          description: 'Optional fuer plan_status/shared_plan_status: kompakte Op-Metadaten ohne Dateiinhalt oder Unified-Diff; befunde filtert auf Fehler und gespeicherte Befunde.',
        },
        op_indices: {
          type: 'array',
          items: { type: 'number' },
          description: 'plan_status: mehrere Ops VOLLSTAENDIG liefern (auch als JSON-String "[0,1]" oder "0,1"; alle Felder ungekuerzt, agent_id, Status, Unified-Diff der Op im Gesamtbild des Plans). from_line/to_line schneiden ein Fenster aus content.',
        },
        op_index: {
          type: 'number',
          description: 'coedit_add: coedit_source_op_index der zurueckgestellten Op, die ops[0] ersetzt und beitraegt (z. B. nach contribution_failed). plan_status: Index einer Op, die VOLLSTAENDIG geliefert wird (alle Felder ungekuerzt, agent_id, Status, Unified-Diff der Op im Gesamtbild des Plans, anwendbar:false wenn nicht anwendbar). plan_update: Index der zu ersetzenden Op (0-basiert); ops[] (1..n) ersetzt genau diese. Ohne op_index haengt ops[] an (nichts wird entfernt); ersetzen_alle:true ersetzt alle eigenen Ops. Antwort: ops_vorher, ops_nachher, entfernt.',
        },
        anhaengen: {
          type: 'boolean',
          description: 'plan_update ohne op_index: anhaengen ist der Standard (nur zur Klarheit).',
        },
        ersetzen_alle: {
          type: 'boolean',
          description: 'plan_update ohne op_index: ausdruecklich ALLE eigenen Ops durch ops[] ersetzen.',
        },
        ops: {
          type: 'array',
          description: 'Multi-File Edit-Plan: 1..10.000 Operationen (praktisch unbegrenzt) ueber mehrere Dateien (fuer action="plan"). Jede Op: { file_path, action, ...op-spezifische Felder }. Aktionen: create (neue Datei), update, search_replace, search_replace_batch, replace_lines (line_start/line_end/content), insert_after (after_line/content), delete_lines (line_start/line_end), delete (ganze Datei loeschen), move (file_path → new_path), copy (file_path → new_path). MULTI-OP AUF GLEICHER DATEI: line-basierte Ops werden per Default (shift_mode="auto") intern in absteigender line_start-Reihenfolge appliziert — du gibst absolute Zeilen aus dem Snapshot VOR plan() an, kein manuelles Shift-Tracking. Ueberlappende Line-Ranges → harter Error vor jeder Mutation. Setze shift_mode="absolute" pro Op wenn du Zeilen explizit auf den Stand NACH vorausgehenden Ops beziehst. Plan-Phase macht Trockenlauf, erfasst Hash + Preview pro Op. Commit per files(action: "commit", plan_id).',
          minItems: 1,
          maxItems: 10000,
          items: {
            type: 'object',
            properties: {
              file_path: { type: 'string' },
              action: { type: 'string', enum: ['create', 'update', 'search_replace', 'search_replace_batch', 'replace_lines', 'insert_after', 'delete_lines', 'delete', 'move', 'copy'] },
              new_path: { type: 'string' },
              reason: { type: 'string' },
              task_id: { type: 'string', description: 'Optional: Task-UUID oder Kurz-ID P<n>-T<m>, ueberschreibt task_id am Plan.' },
              content: { type: 'string' },
              search: { type: 'string' },
              replace: { type: 'string' },
              replace_all: { type: 'boolean' },
              regex: { type: 'boolean', description: 'P6-T54 search_replace(_batch): search ist ein Regex (Ersatz mit $1, $<name>); file_path darf dann ein Glob sein (**/*.tsx) -> eine Op je Datei mit Treffer.' },
              flags: { type: 'string', description: 'P6-T54 Regex-Flags i, m, s, u, y.' },
              bestaetigt: { type: 'boolean', description: 'P6-T54 Glob-Regex ueber der Treffer-Obergrenze trotzdem planen.' },
              edits: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    search: { type: 'string' },
                    replace: { type: 'string' },
                    replace_all: { type: 'boolean' },
                    regex: { type: 'boolean' },
                    flags: { type: 'string' },
                  },
                  required: ['search', 'replace'],
                },
              },
              line_start: { type: 'number' },
              line_end: { type: 'number' },
              after_line: { type: 'number' },
              shift_mode: {
                type: 'string',
                enum: ['auto', 'absolute'],
                description: 'Default "auto" = line-Ops auf gleicher Datei werden intern reverse-order appliziert (User gibt absolute Zeilen aus Pre-Plan-Snapshot an). "absolute" = Op wird in Plan-Reihenfolge mit den angegebenen Zeilen auf den AKTUELLEN Buffer-Stand bezogen. Single-Op-Plaene verhalten sich identisch in beiden Modi.',
              },
              anchor_text: {
                type: 'string',
                description: '(optional): Pre-flight Verifikation — pruefe dass die Ziel-Zeile (line_start fuer replace/delete, after_line fuer insert) exakt diesen Text enthaelt (.trim()-vergleich). Mismatch -> harter Error, KEINE Mutation. Schuetzt vor Drift zwischen plan() und commit().',
              },
              anchor_contains: {
                type: 'string',
                description: '(optional): Wie anchor_text, aber Substring-Match statt Exact. Nuetzlich wenn Zeile zusaetzliche Zeichen enthalten darf.',
              },
              gruppe: {
                type: 'string',
                description: '(optional, P22-T199, nur bei Schalter coedit_ohne_gate EIN wirksam): zusammengehoerige eigene Ops; eine Gruppe wird nur vollstaendig und gueltig committet und haelt nur sich selbst zurueck. Ohne gruppe ist jede Op eigenstaendig.',
              },
            },
            required: ['file_path', 'action'],
          },
        },
        open_for_coedit: {
          type: 'boolean',
          description: 'Optional fuer plan: ob der konkrete waiting_agent per coedit_add beitragen darf (default true). false lehnt coedit_add mutationsfrei ab.',
        },
        wait_token: {
          type: 'string',
          description: 'Opaquer CE-2-Wait-Token fuer shared_plan_status; optional fuer coedit_add (genau diesen Wait verwenden).',
        },
        wait_seconds: {
          type: 'number',
          description: 'plan_status/shared_plan_status: Long-Poll bis max. 50 s — der Server wartet, bis sich Status/Zielplan/Wait-Stand aendern (Antwort: changed, waited_seconds). commit: wartet der gemeinsame Plan auf aktive, noch nicht bereite Beitragende (status waiting_for_contributors, kein Fehler), haelt der Server bis max. 50 s und schreibt, sobald alle ready/no_changes sind oder inaktiv werden.',
        },
        wait_sync: {
          type: 'boolean',
          description: 'Optional fuer commit: nach dem Commit bis SYNAPSE_COMMIT_WAIT_SYNC_MAX_SECONDS (Default 5, max. 30) auf den Datei-Hash auf dem verbundenen lokalen Daemon warten. Ohne Daemon bleibt auf_platte unbekannt.',
        },
        files: {
          type: 'array',
          items: { type: 'string' },
          description: 'coedit_no_changes: konkrete gemeinsame Dateien ohne eigenen Beitrag.',
        },
        zurueckziehen: {
          type: 'boolean',
          description: 'coedit_no_changes (P22-T218): hast du auf den Dateien schon eigene Ops im Zielplan, zieht true sie zurueck wie cancel als Beitragender (nur eigene Ops, fremde bleiben, dein Wait schliesst). Ohne: Fehler eigene_ops_vorhanden mit op_indexe und fertigem Aufruf.',
        },
        auto_commit: {
          type: 'boolean',
          description: '(optional fuer plan): wenn true, wird direkt nach plan() automatisch commit() aufgerufen — spart einen Tool-Call wenn kein User-Review vor commit gewuenscht. Versionierung bleibt aktiv (file_versions + batch_id), Rollback via restore_batch jederzeit moeglich.',
        },
        agent_note: {
          type: 'string',
          description: '(optional fuer plan/commit): KI-eigene Beobachtungen/Analyse zum Batch zusaetzlich zum reason des Users. Wird in alle file_versions dieser Batch geschrieben. Empfohlen ab ≥3 Ops oder Multi-File Batches — User kann via files(history) sehen was die KI dabei gedacht hat.',
        },
        reason: {
          type: 'string',
          description: 'Optionale Begruendung fuer die Aenderung — landet in file_versions.reason und ist via "history"-Action abrufbar. Bei plan: Top-Level reason gilt fuer alle Ops (per-Op kann per ops[].reason ueberschrieben werden).',
        },
        since: {
          type: 'string',
          description: 'history: ISO-Timestamp ab dem Eintraege gelistet werden (z.B. "2026-05-02T10:00:00Z").',
        },
        feature_tag: {
          type: 'string',
          description: 'Logischer Feature-Group-Tag (z.B. "idea-thought-task-link"). Beim Schreiben → file_versions.feature_tag. Bei history → Filter (exakter Match).',
        },
        parent_version_id: {
          type: 'string',
          description: 'Referenziert die vorherige Version, die dieses Edit korrigiert/ersetzt. BIGINT als String. Erlaubt Tracking von Korrektur-Chains.',
        },
        git_commit_sha: {
          type: 'string',
          description: 'Optionaler Git-Commit-SHA, der diese Aenderung im File-System repraesentiert.',
        },
        befunde_quittieren: {
          type: 'array',
          items: { type: 'object', properties: { id: { type: 'string' }, grund: { type: 'string' } }, required: ['id', 'grund'] },
          description: 'commit: Pruefbefunde des Plans quittieren [{id, grund}] (id aus pruefung.befunde bzw. blockierende). Grund mind. 5 Zeichen, landet in file_versions.agent_note. Syntaxbefunde NUR bei absichtlich fehlerhaftem Inhalt (Test-Fixture, Negativbeispiel). Ohne Quittierung sperrt ein offener error-Befund an einer Op den commit (error pruef_befunde).',
        },
        quittieren: {
          type: 'string',
          description: 'Einzelschreibweg (create/update/search_replace/replace_lines/insert_after/delete_lines): Syntaxbefund quittieren - NUR bei absichtlich fehlerhaftem Inhalt (Test-Fixture, Negativbeispiel). Pflichtgrund (mind. 5 Zeichen), landet in file_versions.reason. Ohne quittieren lehnt ein Syntaxfehler in geaenderten Zeilen das Schreiben ab.',
        },
      },
      required: ['action', 'project'],
    },
  },

  handler: async (args: Record<string, unknown>) => mitFileTaskWarnung(args, async () => {
    const action = reqStr(args, 'action');
    const project = reqStr(args, 'project');
    const agentId = resolveAgentId(str(args, 'agent_id')) ?? undefined;
    const reason = str(args, 'reason');
    if (action === 'task_zuordnen') return ordneFileTasksZu({ project, agent_id: agentId, task_id: reqStr(args, 'task_id'),
      version_ids: strArray(args, 'version_ids'), batch_id: str(args, 'batch_id'), plan_id: str(args, 'plan_id'),
      ueberschreiben: bool(args, 'ueberschreiben') === true, grund: str(args, 'grund') });
    // P15-T17 E-a: Einzelschreibweg - Syntaxfehler lehnen ab (sobald Pruefer registriert sind), quittieren nur mit Absichtsgrund.
    const einzel = { einzelweg: true, quittieren: str(args, 'quittieren') };
    // History-Enrichment (additive, alle nullable)
    const featureTag = str(args, 'feature_tag');
    const parentVersionId = str(args, 'parent_version_id');
    const gitCommitSha = str(args, 'git_commit_sha');
    const taskRef = str(args, 'task_id');
    const taskId = taskRef !== undefined && ['create', 'update', 'search_replace', 'search_replace_batch', 'replace_lines', 'insert_after', 'delete_lines', 'delete', 'move', 'copy', 'plan', 'plan_update', 'coedit_add', 'restore', 'restore_batch', 'commit'].includes(action)
      ? await resolveProjectTaskId(project, taskRef) : taskRef;
    const enrichment = (featureTag || parentVersionId || gitCommitSha || taskId !== undefined)
      ? { feature_tag: featureTag ?? null, parent_version_id: parentVersionId ?? null, git_commit_sha: gitCommitSha ?? null, task_id: taskId ?? null }
      : undefined;


    // P15-T36: file_path/new_path EINMAL normalisieren (core projekt-pfad.ts) und in args zurueckschreiben.
    // Absolute Pfade werden streng abgelehnt (vorher hier unter dem Root umgerechnet), F3: pfad_gesperrt.
    const pfadFehler = await pruefeFilesPfadArgs(project, args);
    if (pfadFehler) return pfadFehler;

    // P22-T216: Dateilisten mit Alias (file_path <-> files), Fehler mit Beispiel (core waehleReservierungsDateiliste).
    const dateiliste = (name: 'file_path' | 'files', required: boolean): string[] => {
      const alias = name === 'file_path' ? 'files' : 'file_path';
      return waehleReservierungsDateiliste({ action: action ?? '', name, alias, wert: strArray(args, name), aliasWert: strArray(args, alias), required });
    };
    const reservationPaths = async (key: string, required = false): Promise<string[]> => {
      if (key === 'file_path' || key === 'files') return dateiliste(key, required);
      const raw = strArray(args, key);
      if (!raw || raw.length === 0) {
        if (required) throw new Error(`Parameter "${key}" ist erforderlich`);
        return [];
      }
      // P15-T36: absolute Pfade werden nicht mehr umgerechnet, sondern abgelehnt (wie REST, User 11.10.2026).
      return normalizeReservationFilePaths(raw);
    };


    if (action === "coedit_add") {
      if (!agentId) throw new Error("agent_id ist fuer coedit_add erforderlich");
      const opsRaw = (args as Record<string, unknown>).ops;
      if (!Array.isArray(opsRaw) || opsRaw.length === 0) throw new Error("ops[] muss mindestens eine Operation enthalten");
      return addCoeditContribution({ project, plan_id: reqStr(args, "plan_id"), agent_id: agentId, ops: opsRaw as FileBatchOp[], wait_token: str(args, "wait_token"), op_index: num(args, "op_index") });
    }
    if (action === "coedit_ready") {
      if (!agentId) throw new Error("agent_id ist fuer coedit_ready erforderlich");
      return markCoeditReady({ project, plan_id: reqStr(args, "plan_id"), agent_id: agentId });
    }
    if (action === "coedit_no_changes") {
      if (!agentId) throw new Error("agent_id ist fuer coedit_no_changes erforderlich");
      return markCoeditNoChanges({ project, plan_id: reqStr(args, "plan_id"), agent_id: agentId, files: await reservationPaths("files", true), zurueckziehen: (args as Record<string, unknown>).zurueckziehen === true });
    }
    if (action === "shared_plan_status") {
      if (!agentId) throw new Error("agent_id ist fuer shared_plan_status erforderlich");
      const status = await getSharedPlanStatus({ project, wait_token: reqStr(args, "wait_token"), agent_id: agentId, wait_seconds: num(args, "wait_seconds") });
      const ansicht = str(args, 'ansicht');
      return ansicht === 'uebersicht' || ansicht === 'befunde'
        ? buildCompactSharedPlanStatusResponse(status, ansicht, project)
        : status;
    }
    if (action === 'reservation_add') {
      if (!agentId) throw new Error('agent_id ist fuer reservation_add erforderlich');
      const filePaths = await reservationPaths('file_path', true);
      const reservations = await addFileReservations({
        project,
        agentId,
        filePaths,
        expiresAt: str(args, 'expires_at'),
        planId: str(args, 'plan_id'),
      });
      return {
        success: true,
        count: reservations.length,
        reservations,
        ...(reservationTtlHint(reservations) ? { ttl_hint: reservationTtlHint(reservations) } : {}),
        message: `${reservations.length} Datei(en) fuer ${agentId} reserviert. Mehrfachreservierungen durch andere Agenten bleiben erlaubt.`,
      };
    }
    if (action === 'reservation_release') {
      if (!agentId) throw new Error('agent_id ist fuer reservation_release erforderlich');
      const filePaths = await reservationPaths('file_path', true);
      const result = await releaseFileReservations({ project, agentId, filePaths });
      return {
        success: true,
        released_count: result.released.length,
        ...result,
        message: `${result.released.length} Reservierung(en) freigegeben.` +
          (result.already_released.length > 0
            ? ` ${result.already_released.length} Pfad(e) waren bereits freigegeben (already_released: ${[...new Set(result.already_released.map((entry) => entry.reason))].join(', ')}) — kein Fehler; commit gibt Reservierungen selbst frei.`
            : '') +
          (result.missing_paths.length > 0 ? ` ${result.missing_paths.length} Pfad(e) waren von diesem Agenten nie reserviert (missing_paths).` : ''),
      };
    }
    if (action === 'reservation_update') {
      if (!agentId) throw new Error('agent_id ist fuer reservation_update erforderlich');
      const result = await updateFileReservations({
        project,
        agentId,
        releasePaths: await reservationPaths('release_paths'),
        keepPaths: await reservationPaths('keep_paths'),
        addPaths: await reservationPaths('add_paths'),
        expiresAt: str(args, 'expires_at'),
        planId: str(args, 'plan_id'),
      });
      return {
        success: true,
        ...result,
        message: `Reservierungen atomar aktualisiert: ${result.released.length} freigegeben, ${result.kept.length} behalten, ${result.added.length} hinzugefuegt.` +
          (result.already_released.length > 0 ? ` ${result.already_released.length} release_path(s) waren bereits freigegeben (already_released, z.B. durch commit) — kein Fehler.` : ''),
      };
    }
    if (action === 'reservation_list') {
      const filePaths = await reservationPaths('file_path');
      const reservations = await listFileReservations({
        project,
        agentId: str(args, 'reservation_agent_id') ?? str(args, 'agent_filter'),
        filePaths,
        includeReleased: bool(args, 'include_released') === true,
      });
      return { success: true, count: reservations.length, reservations };
    }

    // Versionierungs-Actions brauchen kein file_path (versions: ja, get_version/restore: version_id,
    // restore_batch: batch_id). Werden hier vor der file_path-Pflicht abgefangen.
    if (action === 'get_version') {
      const versionId = reqStr(args, 'version_id');
      const v = await getFileVersion(versionId);
      if (!v) return { success: false, message: `Version ${versionId} nicht gefunden.` };
      return { success: true, version: v };
    }
    if (action === 'restore') {
      const versionId = reqStr(args, 'version_id');
      const r = await restoreFileVersion(versionId, agentId, reason, str(args, 'task_id'));
      return {
        success: true,
        ...r,
        message: `Datei "${r.file_path}" auf Version ${r.restored_from} zurueckgerollt. Vorheriger Stand wurde als neue Version gesnapshottet.`,
      };
    }
    if (action === 'restore_batch') {
      const batchId = reqStr(args, 'batch_id');
      if ((args as Record<string, unknown>).vorschau === true) {
        // P15-T22: Vorschau mit Diff, schreibt nichts.
        const vorschau = await restoreBatchVorschau(batchId);
        return {
          success: true,
          vorschau: true,
          batch_id: batchId,
          files: vorschau,
          message: `Vorschau restore_batch ${batchId}: ${vorschau.length} Datei(en), nichts geschrieben. batch_diff = was der Batch geaendert hat, rueckgaengig = was restore_batch jetzt aendern wuerde. Ausfuehren: restore_batch ohne vorschau.`,
        };
      }
      const restored = await restoreBatch(batchId, agentId, reason, str(args, 'task_id'));
      return {
        success: true,
        batch_id: batchId,
        files_restored: restored.length,
        files: restored,
        message: `Batch ${batchId} zurueckgerollt: ${restored.length} Datei(en).`,
      };
    }

    // Multi-File Plan/Commit (Schritt 2)
    if (action === 'plan') {
      const project = reqStr(args, 'project');
      const opsRaw = (args as Record<string, unknown>).ops;
      if (!Array.isArray(opsRaw) || opsRaw.length === 0) {
        return { success: false, error: 'invalid_ops', message: 'ops[] muss ein Array mit mindestens 1 Element sein.' };
      }
      let result: Awaited<ReturnType<typeof planBatch>>;
      try {
        result = await planBatch({
          project,
          agent_id: agentId,
          task_id: str(args, 'task_id'),
          ops: opsRaw as FileBatchOp[],
          open_for_coedit: typeof args.open_for_coedit === 'boolean' ? args.open_for_coedit : undefined,
          reason,
        });
      } catch (err) {
        // Scheitert eine Op, liegt der Batch als neuer offener Plan vor (plan_id + failed_ops).
        return planFailureResponse(err);
      }
      // Shared Ops bleiben persistent im Wait; auto_commit schreibt nur den
      // konfliktfreien Teilplan und niemals einen leeren Plan.
      // P15-T31: auto_commit ohne Op im Plan -> nothing_written mit Grund und was_tun (nie success).
      if (bool(args, 'auto_commit') === true && result.total_ops === 0) {
        const n = await nichtsGeschriebenBefund(result.plan_id, 'auto_commit');
        return { ...n, plan: result, auto_committed: false };
      }
      const allPreviewsOk = result.previews?.every(p => p.ok) ?? true;
      if (bool(args, 'auto_commit') === true && allPreviewsOk && result.total_ops > 0) {
        const c = await commitBatch({ plan_id: result.plan_id, agent_id: agentId, agent_note: typeof args.agent_note === 'string' ? args.agent_note : undefined, auto_commit: true });
        if (c.success) {
          return { ...c, plan: result, auto_committed: true, message: `Plan ${result.plan_id} angelegt + sofort committed (auto_commit) — ${c.committed} Datei(en), ${c.committed_ops ?? '?'} Op(s) geaendert. batch_id=${c.batch_id}.` };
        }
        if (c.error === 'pruef_befunde') {
          return { ...c, plan: result, auto_committed: false, message: `Plan ${result.plan_id} angelegt, NICHT committed (auto_commit): ${c.message} Plan bleibt offen.` };
        }
        return { ...c, plan: result, auto_committed: false, message: `Plan ${result.plan_id} angelegt, auto-commit fehlgeschlagen — Plan offen, kann manuell committet oder cancelt werden.` };
      }
      const skillHook = bool(args, 'auto_commit') === true
        ? null
        : await holeSprachSkillVorschlaege(agentId, (opsRaw as FileBatchOp[]).map((op) => op.file_path));
      return {
        success: true,
        ...result,
        ...(skillHook
          ? {
              skill_suggestions: skillHook.suggestions,
              skill_hook_metrics: skillHook.metrics,
              skill_hook_skipped_due_to_load: skillHook.skipped_due_to_load,
            }
          : {}),
        message: result.coedit_waits?.length
          ? `Plan ${result.plan_id}: ${result.total_ops} sofortige Op(s), ${result.deferred_ops ?? 0} Op(s) warten reservationsbasiert. Shared Ops wurden nicht geschrieben.`
          : result.merged_into?.length
            ? `${result.merged_into.map((m) => `${m.ops} Op(s) an deinen offenen Plan ${m.plan_id} angehaengt (ein Plan je Datei)`).join('; ')}. Plan ${result.plan_id}: ${result.total_ops} Op(s) — commit mit files(action: "commit", plan_id: "${result.plan_id}").`
            : `Plan ${result.plan_id} angelegt: ${result.total_ops} Op(s) ueber ${result.files_touched.length} Datei(en). commit mit files(action: "commit", plan_id: "${result.plan_id}") oder cancel mit "cancel". Offene Plaene laufen nach files_plan_stunden (Standard 48 h) ohne Aktivitaet ab (expired).`,
      };
    }
    if (action === 'plan_update') {
      const planId = reqStr(args, 'plan_id');
      const opsRaw = (args as Record<string, unknown>).ops;
      if (!Array.isArray(opsRaw) || opsRaw.length === 0) {
        return { success: false, error: 'invalid_ops', message: 'ops[] muss mindestens 1 Element enthalten (ersetzt op_index bzw. ohne op_index alle Ops).' };
      }
      let result: Awaited<ReturnType<typeof replanBatch>>;
      try {
        result = await replanBatch({
          project,
          plan_id: planId,
          agent_id: agentId,
          ops: (opsRaw as FileBatchOp[]).map((op) => ({ ...op, task_id: op.task_id ?? str(args, 'task_id') })),
          task_id: str(args, 'task_id'),
          op_index: num(args, 'op_index'),
          // P6-T51: ohne op_index haengt plan_update an; ersetzen_alle ersetzt alle eigenen Ops.
          anhaengen: args.anhaengen === true,
          ersetzen_alle: args.ersetzen_alle === true,
          open_for_coedit: typeof args.open_for_coedit === 'boolean' ? args.open_for_coedit : undefined,
          reason,
        });
      } catch (err) {
        return planFailureResponse(err, 'plan_update_failed');
      }
      const allPreviewsOk = result.previews?.every((p) => p.ok) ?? true;
      const wie = result.in_place
        ? `Plan ${planId} im selben Plan aktualisiert (Waits und Beitraege bleiben gebunden)`
        : `NEUE plan_id ${result.plan_id} — ab jetzt diese verwenden; Plan ${planId} ist dadurch verworfen`;
      // P15-T31: auto_commit ohne Op im Plan -> nichts geschrieben, klar gemeldet.
      if (bool(args, 'auto_commit') === true && result.total_ops === 0) {
        const n = await nichtsGeschriebenBefund(result.plan_id, 'auto_commit');
        return { ...n, plan: result, ...(result.in_place ? {} : { superseded_plan_id: planId }), auto_committed: false };
      }
      if (bool(args, 'auto_commit') === true && allPreviewsOk && result.total_ops > 0) {
        const c = await commitBatch({ plan_id: result.plan_id, agent_id: agentId, agent_note: typeof args.agent_note === 'string' ? args.agent_note : undefined, auto_commit: true });
        return {
          ...c,
          plan: result,
          ...(result.in_place ? {} : { superseded_plan_id: planId }),
          auto_committed: c.success,
          message: c.success
            ? `${wie} und ist committed — ${c.committed} Datei(en), ${c.committed_ops ?? '?'} Op(s) geaendert. batch_id=${c.batch_id}.`
            : c.error === 'pruef_befunde'
              ? `${wie}, NICHT committed: ${c.message} Plan bleibt offen.`
              : `${wie}, auto-commit fehlgeschlagen — Plan bleibt offen.`,
        };
      }
      return {
        success: true,
        ...result,
        message: `${wie}: ${result.total_ops} Op(s), Trockenlauf ok. commit mit files(action: "commit", plan_id: "${result.plan_id}").`,
      };
    }
    if (action === 'commit') {
      const planId = reqStr(args, 'plan_id');
      const result = await commitBatch({
        plan_id: planId, agent_id: agentId, task_id: str(args, 'task_id'), agent_note: typeof args.agent_note === 'string' ? args.agent_note : undefined, wait_seconds: num(args, 'wait_seconds'), wait_sync: bool(args, 'wait_sync') === true,
        befunde_quittieren: befundeQuittierenLesen((args as Record<string, unknown>).befunde_quittieren),
      });
      if (result.success) {
        return {
          ...result,
          message: `Plan ${result.plan_id} committed — ${result.committed} Datei(en), ${result.committed_ops ?? '?'} Op(s) geaendert. batch_id=${result.batch_id} (fuer restore_batch).`,
        };
      }
      return result;
    }
    if (action === 'cancel') {
      const planId = reqStr(args, 'plan_id');
      // Mit agent_id: fremde Beitraege bleiben, nur die eigenen Ops werden zurueckgezogen.
      return buildCancelResponse(planId, await cancelBatch(planId, agentId, reason));
    }
    if (action === 'plan_status') {
      const planId = reqStr(args, 'plan_id');
      // Fremde Op vollstaendig sehen: op_index / op_indices liefern die Op(s) ungekuerzt.
      const opIndex = num(args, 'op_index');
      // Runde 3: Arrays kommen teils als JSON-String — opIndicesLesen versteht beides.
      const opIndices = opIndicesLesen(args.op_indices);
      if (opIndex !== undefined || opIndices) {
        return getPlanOpsVollstaendig({ plan_id: planId, op_index: opIndex, op_indices: opIndices, from_line: num(args, 'from_line'), to_line: num(args, 'to_line') });
      }
      const waitSeconds = num(args, 'wait_seconds');
      if (waitSeconds) return pollPlanStatus({ plan_id: planId, wait_seconds: waitSeconds });
      const ansicht = str(args, 'ansicht');
      const plan = await getBatchPlan(planId);
      if (!plan) return { success: false, error: 'plan_not_found', message: `Plan ${planId} nicht gefunden.` };
      if (ansicht === 'uebersicht' || ansicht === 'befunde') return buildCompactPlanStatusResponse(plan, ansicht);
      // P15-T22: mit Unified-Diff je Datei aus dem Plan-Schatten.
      return buildPlanStatusResponseMitDiff(plan);
    }
    if (action === 'history') {
      const project = reqStr(args, 'project');
      const limit = num(args, 'limit') ?? 50;
      const agentFilter = str(args, 'agent_filter') ?? str(args, 'agent_id') ?? undefined;
      const entries = await listFileHistory(project, {
        agent_id: agentFilter, // READ-FILTER: kein resolveAgentId (DX-Befund 1)
        file_path: str(args, 'file_path'),
        since: str(args, 'since') ?? str(args, 'seit'),
        limit,
        // Enrichment-Filter
        feature_tag: str(args, 'feature_tag'),
        version_id: str(args, 'version_id'),
        task_id: str(args, 'task_id'),
        ohne_task: bool(args, 'ohne_task') === true,
      });
      return {
        success: true,
        project,
        count: entries.length,
        ...(entries.length === 0 && agentFilter
          ? { tip: `0 Treffer MIT Agent-Filter "${agentFilter}" — agent_id/agent_filter wirken bei history als EXAKTER Filter. Fuer die volle Projekt-History beide weglassen.` }
          : {}),
        entries,
        tip: entries.length > 0
          ? 'Eintraege chronologisch (neueste zuerst). reason = "Warum" der Aenderung. Voller Inhalt einer Version: files(action: "get_version", version_id). feature_tag und parent_version_id zeigen Feature-Group bzw. Korrektur-Chain.'
          : 'Keine Eintraege fuer diese Filter.',
      };
    }

    // Ab hier: actions die file_path brauchen.
    let filePath = reqStr(args, 'file_path');
    // P15-T36 Teil 2: Einzelweg auf .env-Dateien in der maskierten Sicht (NAME=[WERT]); beim Schreiben heisst
    // NAME=[WERT] "unveraendert" (core env-maske.ts). Hinweise auf ueberschriebene Werte haengt attachWarnings an.
    const envWeg = new EnvSchreibweg(project, filePath);

    // P15-T36: file_path ist oben (pruefeFilesPfadArgs) bereits normalisiert; absolute Pfade wurden abgelehnt.

    // Haiku escaped Content manchmal doppelt: "\"use client\";\n\nimport..."
    // Detection: Literale \n im String aber keine echten Newlines → doppelt escaped
    function unescapeIfNeeded(content: string): { content: string; wasFixed: boolean } {
      if (!content.includes('\n') && (content.includes('\\n') || content.startsWith('\\"'))) {
        try {
          const parsed = JSON.parse(`"${content.replace(/^"|"$/g, '')}"`);
          if (typeof parsed === 'string' && parsed.includes('\n')) {
            return { content: parsed, wasFixed: true };
          }
        } catch {
          // Fallback: manuelle Ersetzung
          const fixed = content
            .replace(/\\n/g, '\n')
            .replace(/\\t/g, '\t')
            .replace(/\\"/g, '"')
            .replace(/\\\\/g, '\\');
          if (fixed !== content) {
            return { content: fixed, wasFixed: true };
          }
        }
      }
      return { content, wasFixed: false };
    }

    async function attachDirectWriteReservationHint(
      response: Record<string, unknown>,
      filePaths: string[],
    ): Promise<Record<string, unknown>> {
      const reservationHint = await getDirectWriteReservationHint({
        project,
        agentId,
        filePaths,
      });
      if (reservationHint) response.reservation_hint = reservationHint;
      return response;
    }

    async function attachWarnings(response: Record<string, unknown>, result: { warnings?: Array<{ id: string; severity: string; description: string; fix: string }> }) {
      // P15-T17: Fehlermuster-Treffer kommen ueber die Auslieferung (server.ts, Feld fehlermuster); result.warnings war immer leer.
      void result;
      // Framework-Docs (Breaking Changes, Gotchas) einmalig pro Agent anhaengen
      if (agentId) {
        try {
          const docs = await getDocsForFile(filePath, agentId, project);
          if (docs.warnings.length > 0) {
            response.frameworkDocs = {
              agentCutoff: docs.agentCutoff,
              frameworks: docs.warnings,
              hint: 'Breaking Changes / Gotchas fuer erkannte Frameworks — bitte beachten!',
            };
          }
        } catch {
          // Docs-Check darf Write nicht blockieren
        }
      }
      // Nicht-blockierender Embedding-Lag-Hinweis (Symbole sofort da, Vektoren laden nach).
      try {
        Object.assign(response, envWeg.felder(), await embeddingPendingHint(project, filePath));
      } catch { /* Hinweis darf Write nicht blockieren */ }
      return attachDirectWriteReservationHint(response, [filePath]);
    }

    switch (action) {
      case 'create': {
        const raw = reqStr(args, 'content');
        const { content, wasFixed } = unescapeIfNeeded(raw);
        const vorbereitung = await pruefeUndBereiteSchreibenVor({ project, filePath, content, aktion: 'create', agentId, reason, task_id: taskId });
        if (vorbereitung.modus === 'plan') {
          const grundText = vorbereitung.hinweis.ignoriert
            ? `Pfad "${filePath}" existiert bereits UND ist durch die Regel "${vorbereitung.hinweis.regel}" ausgeblendet`
            : `Pfad "${filePath}" existiert bereits`;
          return {
            success: true,
            applied: false,
            ignoriert: vorbereitung.hinweis.ignoriert,
            regel: vorbereitung.hinweis.regel,
            herkunft: vorbereitung.hinweis.herkunft,
            aktueller_inhalt: vorbereitung.aktueller_inhalt,
            plan_id: vorbereitung.plan.plan_id,
            message:
              `${grundText} — deshalb NICHT direkt geschrieben` +
              (vorbereitung.hinweis.ignoriert ? ` (die vorhandene Datei war fuer dich unsichtbar, ein Ueberschreiben waere blind gewesen)` : ` (create ueberschreibt sonst ungeprueft — Schutz vor versehentlichem Datenverlust)`) +
              `. aktueller_inhalt zeigt den Bestand. Ein Plan (${vorbereitung.plan.plan_id}) mit deinem Inhalt liegt bereit — bei Bedarf anpassen, dann committen mit files(action:"commit", plan_id:"${vorbereitung.plan.plan_id}").` +
              (vorbereitung.hinweis.ignoriert ? ` Nach dem Commit bleibt der Pfad ausgeblendet, bis die Regel abgeschaltet wird: ignore(action:"disable", pattern:"${vorbereitung.hinweis.regel}").` : ''),
          };
        }
        const result = await createFileInPg(project, filePath, await envWeg.schreibInhalt(content), agentId, reason, undefined, undefined, enrichment, einzel);
        const response: Record<string, unknown> = { success: true, message: `Datei "${filePath}" erstellt (${content.length} Zeichen)` };
        if (wasFixed) response.autoFixed = 'Content war doppelt escaped (\\n statt Newlines) — automatisch korrigiert.';
        if (vorbereitung.modus === 'direkt_mit_hinweis') {
          await markiereEinzelneDateiIgnoriert(project, filePath);
          response.ignoriert = true;
          response.regel = vorbereitung.hinweis.regel;
          response.message += ` — ACHTUNG: Pfad ist durch die Regel "${vorbereitung.hinweis.regel}" ignoriert und wird in ca. einer Minute aus Suche/Baum ausgeblendet. Freigeben: ignore(action:"disable", pattern:"${vorbereitung.hinweis.regel}").`;
        }
        return await attachWarnings(response, result);
      }

      case 'update': {
        const raw = reqStr(args, 'content');
        const { content, wasFixed } = unescapeIfNeeded(raw);
        // P7-T11 (a): optionaler Drift-Schutz (geteilt mit file-batch). Ohne Anker unveraendert; Mismatch = Fehler, kein Schreiben.
        const { leseUpdateAnker, hatUpdateAnker, pruefeUpdateAnker } = await import('@synapse/core');
        const anker = leseUpdateAnker(args);
        if (hatUpdateAnker(anker)) {
          const aktuell = await envWeg.lese();
          if (aktuell === null) {
            return { success: false, error: 'anchor_mismatch', message: `update: Datei "${filePath}" nicht gefunden — mit Anker kann nur eine bestehende Datei aktualisiert werden (neu anlegen: action="create").` };
          }
          try {
            pruefeUpdateAnker(aktuell, anker, filePath);
          } catch (err) {
            return { success: false, error: 'anchor_mismatch', message: err instanceof Error ? err.message : String(err) };
          }
        }
        const vorbereitung = await pruefeUndBereiteSchreibenVor({ project, filePath, content, aktion: 'update', agentId, reason, task_id: taskId });
        if (vorbereitung.modus === 'plan') {
          return {
            success: true,
            applied: false,
            ignoriert: true,
            regel: vorbereitung.hinweis.regel,
            herkunft: vorbereitung.hinweis.herkunft,
            aktueller_inhalt: vorbereitung.aktueller_inhalt,
            plan_id: vorbereitung.plan.plan_id,
            message:
              `Pfad "${filePath}" ist durch die Regel "${vorbereitung.hinweis.regel}" ausgeblendet — deshalb NICHT direkt geschrieben. ` +
              `aktueller_inhalt zeigt den Bestand. Ein Plan (${vorbereitung.plan.plan_id}) mit deinem Inhalt liegt bereit — bei Bedarf anpassen, dann committen mit files(action:"commit", plan_id:"${vorbereitung.plan.plan_id}"). ` +
              `Nach dem Commit bleibt der Pfad ausgeblendet, bis die Regel abgeschaltet wird: ignore(action:"disable", pattern:"${vorbereitung.hinweis.regel}").`,
          };
        }
        const result = await updateFileInPg(project, filePath, await envWeg.schreibInhalt(content), agentId, 'update', undefined, reason, enrichment, einzel);
        const response: Record<string, unknown> = { success: true, message: `Datei "${filePath}" aktualisiert (${content.length} Zeichen)` };
        if (wasFixed) response.autoFixed = 'Content war doppelt escaped (\\n statt Newlines) — automatisch korrigiert.';
        if (vorbereitung.modus === 'direkt_mit_hinweis') {
          await markiereEinzelneDateiIgnoriert(project, filePath);
          response.ignoriert = true;
          response.regel = vorbereitung.hinweis.regel;
          response.message += ` — ACHTUNG: Pfad ist durch die Regel "${vorbereitung.hinweis.regel}" ignoriert und wird in ca. einer Minute aus Suche/Baum ausgeblendet. Freigeben: ignore(action:"disable", pattern:"${vorbereitung.hinweis.regel}").`;
        }
        return await attachWarnings(response, result);
      }

      case 'read': {
        const rawContent = await envWeg.lese();
        if (rawContent === null) {
          return { success: false, error: `Datei "${filePath}" nicht gefunden in Projekt "${project}"` };
        }
        const ranged = applyContentRange(rawContent, {
          from: num(args, 'from_line'),
          to: num(args, 'to_line'),
          truncate_long_lines: num(args, 'truncate_long_lines'),
        });
        return {
          success: true,
          file_path: filePath,
          size: rawContent.length,
          ...ranged,
          ...(args.ref_vergleich===true?await refVergleich({project,file_path:filePath,content:rawContent,agent_id:agentId,name:str(args,'name')},{reverse:rufeReverseApi}):{}),
          ...(await embeddingPendingHint(project, filePath)),
        };
      }

      case 'delete': {
        await snapshotFileVersion(project, filePath, 'delete', reason ?? 'delete', agentId ?? 'unknown', taskId);
        await softDeleteFile(project, filePath);
        return attachDirectWriteReservationHint(
          { success: true, message: `Datei "${filePath}" geloescht` },
          [filePath],
        );
      }

      case 'move': {
        const newPath = reqStr(args, 'new_path');
        await snapshotFileVersion(project, filePath, 'move', reason ?? 'move', agentId ?? 'unknown', taskId);
        await moveFileInPg(project, filePath, newPath);
        return attachDirectWriteReservationHint(
          { success: true, message: `Datei verschoben: "${filePath}" → "${newPath}"`, ...(await embeddingPendingHint(project, newPath)) },
          [filePath, newPath],
        );
      }

      case 'copy': {
        const newPath = reqStr(args, 'new_path');
        await copyFileInPg(project, filePath, newPath, agentId, taskId);
        return attachDirectWriteReservationHint(
          { success: true, message: `Datei kopiert: "${filePath}" → "${newPath}"`, ...(await embeddingPendingHint(project, newPath)) },
          [filePath, newPath],
        );
      }

      case 'replace_lines': {
        const currentContent = await envWeg.lese();
        if (currentContent === null) return { success: false, error: `Datei "${filePath}" nicht gefunden` };
        const lineStart = num(args, 'line_start');
        const lineEnd = num(args, 'line_end');
        const { content } = unescapeIfNeeded(reqStr(args, 'content'));
        if (lineStart === undefined || lineEnd === undefined) return { success: false, error: 'line_start und line_end erforderlich' };
        const newContent = replaceLines(currentContent, lineStart, lineEnd, content);
        const result = await updateFileInPg(project, filePath, await envWeg.schreibInhalt(newContent), agentId, 'replace_lines', undefined, reason, enrichment, einzel);
        return await attachWarnings(
          { success: true, message: `Zeilen ${lineStart}-${lineEnd} in "${filePath}" ersetzt` },
          result
        );
      }

      case 'insert_after': {
        const currentContent = await envWeg.lese();
        if (currentContent === null) return { success: false, error: `Datei "${filePath}" nicht gefunden` };
        const afterLine = num(args, 'after_line');
        const { content } = unescapeIfNeeded(reqStr(args, 'content'));
        if (afterLine === undefined) return { success: false, error: 'after_line erforderlich' };
        const newContent = insertAfterLine(currentContent, afterLine, content);
        const result = await updateFileInPg(project, filePath, await envWeg.schreibInhalt(newContent), agentId, 'insert_after', undefined, reason, enrichment, einzel);
        return await attachWarnings(
          { success: true, message: `Inhalt nach Zeile ${afterLine} in "${filePath}" eingefuegt` },
          result
        );
      }

      case 'delete_lines': {
        const currentContent = await envWeg.lese();
        if (currentContent === null) return { success: false, error: `Datei "${filePath}" nicht gefunden` };
        const lineStart = num(args, 'line_start');
        const lineEnd = num(args, 'line_end');
        if (lineStart === undefined || lineEnd === undefined) return { success: false, error: 'line_start und line_end erforderlich' };
        const newContent = deleteLines(currentContent, lineStart, lineEnd);
        const result = await updateFileInPg(project, filePath, await envWeg.schreibInhalt(newContent), agentId, 'delete_lines', undefined, reason, enrichment, einzel);
        return await attachWarnings(
          { success: true, message: `Zeilen ${lineStart}-${lineEnd} in "${filePath}" geloescht` },
          result
        );
      }

      case 'search_replace': {
        const currentContent = await envWeg.lese();
        if (currentContent === null) return { success: false, error: `Datei "${filePath}" nicht gefunden` };
        const searchStr = reqStr(args, 'search');
        const replaceStr = reqStr(args, 'replace');
        // P15-T10: ohne replace_all muss der Suchtext genau einmal vorkommen — sonst nichts schreiben.
        const sr = searchReplaceEindeutig(currentContent, searchStr, replaceStr, bool(args, 'replace_all') === true,
          { regex: args.regex === true, flags: typeof args.flags === 'string' ? args.flags : undefined });
        if (!sr.ok) {
          return {
            success: false,
            count: sr.count,
            lines: sr.lines,
            error: sr.error,
            ...(sr.fuzzyMatches && sr.fuzzyMatches.length > 0
              ? { fuzzyMatches: sr.fuzzyMatches, hint: 'Kein exakter Match. Ähnliche Zeilen oben — meintest du eine davon?' }
              : {}),
          };
        }
        const result = await updateFileInPg(project, filePath, await envWeg.schreibInhalt(sr.content), agentId, 'search_replace', undefined, reason, enrichment, einzel);
        return await attachWarnings(
          { success: true, count: sr.count, lines: sr.lines, message: `${sr.count} Vorkommen ersetzt in "${filePath}"` },
          result
        );
      }

      case 'search_replace_batch': {
        const currentContent = await envWeg.lese();
        if (currentContent === null) return { success: false, error: `Datei "${filePath}" nicht gefunden` };
        const rawEdits = args['edits'];
        if (!Array.isArray(rawEdits) || rawEdits.length === 0) {
          return { success: false, error: 'edits muss ein nicht-leeres Array sein' };
        }
        const edits = rawEdits as BatchEdit[];
        const { content: newContent, result: batchResult } = searchReplaceBatch(currentContent, edits);

        // P15-T10: atomar — passt ein Edit nicht, wird NICHTS geschrieben (vorher: Rest trotzdem geschrieben).
        if (batchResult.failed.length > 0) {
          return {
            success: false,
            ...batchResult,
            error: `${batchResult.failed.length}/${batchResult.total} Edits passen nicht — nichts geschrieben in "${filePath}". `
              + batchResult.failed.slice(0, 20).map((f) => f.message).join(' | '),
            message: `Nichts geschrieben in "${filePath}" — Edits korrigieren und den ganzen Batch erneut schicken`,
          };
        }

        const writeResult = await updateFileInPg(project, filePath, await envWeg.schreibInhalt(newContent), agentId, 'search_replace_batch', undefined, reason, enrichment, einzel);
        const response: Record<string, unknown> = {
          success: true,
          ...batchResult,
          message: `${batchResult.applied}/${batchResult.total} Edits angewendet in "${filePath}"`,
        };
        return await attachWarnings(response, writeResult);
      }

      case 'versions': {
        const limit = num(args, 'limit') ?? 50;
        const versions = await listFileVersions(project, filePath, limit, str(args, 'task_id'), { ohne_task: bool(args, 'ohne_task') === true, since: str(args, 'since') ?? str(args, 'seit'), agent_id: str(args, 'agent_filter') });
        return {
          success: true,
          project,
          file_path: filePath,
          count: versions.length,
          versions,
          tip: versions.length > 0
            ? `Voller Inhalt mit files(action: "get_version", version_id: "<id>"). Rollback mit files(action: "restore", version_id: "<id>").`
            : 'Keine Versionen — Datei wurde noch nicht editiert oder existiert nicht.',
        };
      }

      default:
        throw new Error(`Unbekannte files action: ${action}. Erlaubt: create, update, read, delete, move, copy, replace_lines, insert_after, delete_lines, search_replace, search_replace_batch, versions, get_version, restore, restore_batch, history, plan, commit, cancel, plan_status`);
    }
  }),
};
