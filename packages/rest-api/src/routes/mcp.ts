/**
 * Synapse API - MCP over HTTP Routes
 * Fuer Claude.ai Connectors (v0.2.0)
 *
 * Konsolidierte Action-basierte Tools (MCP_TOOLS) — Schemas wie im MCP-Server (stdio).
 * asset_intel (P4-T70) kommt fuer BEIDE Strecken als eine Definition + ein Dispatcher aus core.
 */

import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { accountsErzwungen, bindeCliSitzungBeiAnmeldung, AGENT_START_PROPERTIES, DaemonZielhostFehler, istSkillAgentName, MCP_MEMORY_OUTPUT_PROPERTIES } from '@synapse/core';
import { accountMcpErlaubt, accountPrincipal } from '../services/account-autorisation.js';
import { registriereClaudePreToolRoute } from './claude-pre-tool.js';
import {mitShellAufrufPerId,mitShellAusgabe,SHELL_SICHERUNGS_PARAMETER,shellSicherungsParameter,shellSicherungsAntwortAus} from '@synapse/core';
// P23-T3: schlanke Tool-Antworten (Schalter tool_antworten_schlank, Standard AUS).
import { schlankeShellRueckfrageWennAktiv, fremderLaufFeld } from '@synapse/core';
// P22-T183 B4: Hauptagenten-Kennung fuer den Identitaetsweg des API-Laufs (apiLaufZugang).
import { HAUPTAGENT_AGENT_ID as API_LAUF_MAIN_AGENT_ID } from '@synapse/core';
import {refVergleich,REF_VERGLEICH_PARAMETER} from '@synapse/core';
// P22-T116: specialist runtime_* - gemeinsamer Vertrag mit stdio (Schema + Handler aus core).
import { fuehreRuntimeAgentenAktion, DESKTOP_DEBUG_PROPERTIES, RUNTIME_TOOL_AKTIONEN, RUNTIME_TOOL_PROPERTIES, findeWrapperStatusPerName, leseRuntimeUebersicht } from '@synapse/core';
// P22-T157: search(action:'verlauf') - Sitzungsverlauf je Ausweis semantisch (verlauf-einbetten.ts).
import { sucheVerlaufTool, VERLAUF_SUCHE_PROPERTIES } from '@synapse/core';
// P22-T310: Seitengroesse fuer MCP-Antworten aller Agenten aus dem Modellfenster (gleicher Ueberlauf wie P22-T287 Paket 0).
import { begrenzeAntwortFuerAgent } from '@synapse/core';
import { getProjectRecordById, mitAgentToolAufruf, bereiteAgentToolAufrufVor, ergaenzeAgentTokenParameter, beworbeneAgentTools } from '@synapse/core';
// P22-T56: tools/list je Verbindung (Ausweis im Header / Legacy-Connector / gemeinsame Verbindung).
import { entscheideToolListeVerbindung, toolListeMeta } from '@synapse/core';
import { haengeAusloeserHinweiseAn, holeAusloeserHinweisMetriken, fuehreHinweisprofilAdminAus, initialisiereAssetKonfliktHinweise } from '@synapse/core';
// P23-T5: Fall-Skill-Hinweis bei Fehlbedienung (Tabelle Fehlercode -> Fall-Skill, je Weg Ausweis/Legacy).
import { haengeFallSkillHinweisAn, type FallSkillOptionen } from '@synapse/core';
import { fuehreArtefaktAus, fuehreArtefaktDateiAufrufAus, begrenzeArtefaktWerkzeugAntwort } from '../services/agent-runtime/artefakt-tool.js';
import { ARTEFAKT_DEFINITION, ANMERKUNGEN_DEFINITION, fuehreAnmerkungenAus } from '@synapse/core';
import { istMcpUserAnfrage, mainToolAccess, mainToolListeMitProfil, mainToolAblehnung, MCP_STREAMABLE_HTTP_PFADE, loggeMcpHttpFehler, type MainToolAccess } from '../services/agent-runtime/main-tool-profile.js';
import { leseW1bSchalter } from '@synapse/core';
import { initialisiereW1bAnmeldungHinweise, herkunftsortAusKopf, initialisiereZwangsPinHinweise } from '@synapse/core';
import { bearbeiterAusAufruf } from './task-bearbeiter.js';
// P22-T13 Paket C: gemeinsame Agentenprojektion (K16.4 Schritt 6) nach dem vollstaendigen Audit.
import { ChatEmpfaengerFehler, CHAT_NACHRICHTENFOLGE_PROPERTIES, projiziereToolAntwort, sendeChatNachrichtenfolge } from '@synapse/core';
import {
  // Code-Suche
  searchCode,
  searchFilesByPath,
  searchCodeBatch,
  searchDocsWithFallback,
  scoreSchwelleOderHinweis,
  listCollections,
  listeProjekte,
  scrollVectors,
  COLLECTIONS,
  // Projekt
  leseLokaleTechnologien,
  leseProjektTechnologienAusPg,
  TechProjektpfadFehlt,
  erkenneTechnologienAusPg,
  stosseContext7An,
  getProjectStats,
  setProjectEnabled,
  getCollectionStats,
  getEmbeddingQueueStats,
  // Plan
  getPlan,
  updatePlan,
  addTask,
  // P3-T15: gemeinsamer Task-/Plansuchvertrag
  suchePlanTool, PLAN_SEARCH_PROPERTIES,
  // Thought
  addThought,
  getEmbeddingPendingHint,
  getThoughts,
  getThoughtsByIds,
  searchThoughts,
  deleteThought,
  updateThought,
  // Memory
  writeMemory,
  getMemoryByName,
  getMemoriesByNames,
  listMemories,
  searchMemories,
  deleteMemory,
  readMemoryWithRelatedCode,
  findMemoriesForPath,
  updateMemory,
  // Proposals
  createProposal,
  getProposal,
  getProposalsByIds,
  listProposals,
  updateProposalStatus,
  deleteProposal,
  deleteProposals,
  searchProposals,
  updateProposal,
  // Onboarding (geteilt mit MCP-Server via agent_onboardings-Tabelle in PG)
  registerAgent,
  // P15-T32: Sitzungs-Signal admin(index_stats, sitzung)
  wendeSitzungsSignalAn,
  SITZUNG_PARAMETER,
  getOnboardingMemories,
  // Chat
  registerChatAgent,
  registerAgentsBatch,
  unregisterChatAgent,
  unregisterAgentsBatch,
  listActiveAgents,
  sendChatMessage,
  getChatMessages,
  // JEV-10: Jev entscheidet Rueckfragen (P7-T28)
  entscheideRueckfrage,
  setzeAbwesenheit,
  holeEntscheidungsProtokoll,
  ueberstimmeEntscheidung,
  // Events
  emitEvent,
  acknowledgeEvent,
  getPendingEvents,
  getPendingEventHints,
  pruefeEventEskalation,
  // Tech-Docs
  addTechDoc,
  searchTechDocs,
  getDocsForFile,
  getFileSteckbrief,
  deleteTechDoc,
  updateTechDoc,
  // Code Intelligence
  getProjectTree,
  getFunctions,
  getVariables,
  getSymbols,
  getReferences,
  planeUmbenennung,
  fullTextSearchCode,
  getFileContent,
  getStatements,
  getCallEdges,
  getExecutionFlow,
  getEntrypoints,
  getParserGesundheitDatei,
  getParserGesundheitUebersicht,
  // Media
  indexMediaDirectory,
  searchMedia,
  // Files (Code-Write)
  createFileInPg,
  updateFileInPg,
  mitFileTaskWarnung,
  mitSpeicherAehnlichkeit,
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
  applyContentRange,
  embeddingPendingHint,
  // File-Versionierung (Schritt 1)
  listFileVersions,
  getFileVersion,
  restoreFileVersion,
  restoreBatch,
  restoreBatchVorschau,
  listFileHistory,
  // Multi-File Plan/Commit (Schritt 2)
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
  addFileReservations,
  releaseFileReservations,
  updateFileReservations,
  listFileReservations,
  normalizeReservationFilePaths,
  waehleReservierungsDateiliste,
  pruefeFilesPfadArgs,
  EnvSchreibweg,
  schwaerzeEnvWerteInAntwort,
  getDirectWriteReservationHint,
  holeSprachSkillVorschlaege,
  holeChannelSkillVorschlaege,
  // Project-Init-Queue (Self-Service Project-Bootstrap)
  isValidProjectName,
  enqueueProjectInitJob,
  waitForProjectInitJob,
  expirePendingProjectInitJobs,
  getProjectInitJob,
  // Channels
  createChannel,
  joinChannel,
  leaveChannel,
  leaveChannels,
  postChannelMessage,
  leseVersandZustellungen, aktuelleAgentIdentityId, type VersandZustellstatus,
  getChannelMessages,
  listChannels,
  recordChannelRead,
  markChannelRead,
  ergaenzeToolHinweise,
  claimOpenPlanHints,
  // Inbox
  postToInbox,
  checkInbox, leseVeralteteInbox, leseInboxRueckstaende, inboxEmpfaengerSchluessel,
  // Shell-Queue
  enqueueShellJob, bereiteTeilprojektVor, TeilprojektFreigabeFehler,
  waitForShellJob,
  cancelShellJob,
  hideShellJobHints,
  DETACH_AFTER_MS,
  HARD_LIMIT_MS,
  getShellJobs,
  getShellJobById,
  getShellJobLogLines,
  // P22-T243 (+P22-T208): get_stream ueber PG, gedeckelte tails (Schalter shell_ausgabe_voll)
  leseShellAusgabeNeu,
  begrenzeShellTail,
  begrenzeShellTailLines,
  leseLogStromEnde,
  logStromSchalter,
  pruefeLogStromName,
  entferneLogStrom,
  initialisiereLogStromHinweise,
  searchShellJobLog,
  // Daemon-Heartbeat (Auto-Routing shell ↔ workspace)
  isDaemonAliveForProject,
  getProjectRegistryRows,
  // Error Patterns (code_check, P15-T37: Definition + Dispatcher aus core)
  CODE_CHECK_DEFINITION,
  fuehreCodeCheckAus,
  resolveAgentId,
  getSetupPhase,
  setSetupPhase,
} from '@synapse/core';
import { minimatch } from 'minimatch';
import { GUIDE_OVERVIEW, TOOL_GUIDES, logToolCall, queryToolCalls, baueToolErgebnis, kuerzeThoughtTreffer, toolArgsVorschau, guideFuerKennung, absenderFuerAbweisung } from '@synapse/core';
import { leiteAgentIdAusHeaders } from './agent-header.js';
// PA-1: unbekannte Parameter melden statt still verwerfen — dieselbe Funktion wie im
// lokalen MCP-Server, damit die beiden Strecken nicht auseinanderlaufen.
import { pruefeUnbekannteParameter, baueErlaubteParameter, baueJsonParameterTypen, koerziereJsonParameter } from '@synapse/core';
// asset_intel (P4-T70): Schema und Dispatcher aus core — dieselben, die die stdio-Strecke einhaengt.
import { ASSET_INTEL_DEFINITION, fuehreAssetIntelAus, ergaenzeCodeIntelAntwort } from '@synapse/core';
import { mitCodeIntelSchatten, setzeAnfrageAbbruch } from '@synapse/core';

/**
 * P22-T314: Abbruchsignal einer HTTP-Antwort - feuert, wenn der Client die Verbindung schliesst, bevor die Antwort fertig
 * ist (MCP-Client-/Cloudflare-Timeout). code_intel beendet dann die laufende PG-Abfrage (pg_cancel_backend).
 */
function anfrageAbbruch(reply: FastifyReply): AbortSignal {
  const ac = new AbortController();
  reply.raw.once('close', () => { if (!reply.raw.writableEnded) ac.abort(); });
  return ac.signal;
}
// P13-T34/A16: Parameter ansicht + MCP-Bildbloecke (Base64 nie in Text, structuredContent oder Log).
import { ANSICHT_SCHEMA_PROPERTIES, mitCodeIntelAnsicht, trenneMcpBilder, haengeMcpBilderAn, type McpBild } from '@synapse/core';
import { leiteReverseIntelUm } from '@synapse/core';
import { REVERSE_DEFINITION, fuehreReverseAus } from '@synapse/core';
import { HEX_DEFINITION, fuehreHexAus } from '@synapse/core';
// intern (P14): Definition und Dispatcher aus core; nur bei SYNAPSE_INTERN_TOOL=1 in der Liste.
import { INTERN_DEFINITION, INTERN_TOOL_AUS, internToolAktiv, fuehreInternAus } from '@synapse/core';
// P15-T33 E0.5: Jev-Schalter (tools/list-Filter, Sperre des Tools jev) und Jev-Steuerung am admin-Tool
import { filtereJevTool, jevToolSperre, istJevAdminAction, fuehreJevAdminAus, JEV_ADMIN_ACTIONS, JEV_ADMIN_BESCHREIBUNG, JEV_ADMIN_PARAMETER, KONTEXTPROFIL_ADMIN_ACTIONS, KONTEXTPROFIL_ADMIN_PARAMETER, istKontextprofilAdminAction, fuehreKontextprofilAdminAus } from '@synapse/core';
import { W1B_ADMIN_ACTIONS, W1B_ADMIN_PARAMETER, istW1bAdminAction, fuehreW1bAdminAus } from '@synapse/core';
// P23-T10: admin schlank (Katalogsuche, Setzen nur Diff, freie Namen statt grosser enums).
import { fuehreAdminSchlankAus, adminUnbekannteAktion, ohneGrosseEnums } from '@synapse/core';
// P15 E1: Entscheidungs-Topf am Tool jev (Definition + Dispatcher aus core, stdio identisch)
import { fuehreJevTopfActionAus, istJevTopfAction, JEV_TOPF_ACTIONS, JEV_TOPF_BESCHREIBUNG, JEV_TOPF_PARAMETER } from '@synapse/core';
import {
  listeIgnoreRegeln,
  fuegeIgnoreRegelnHinzu,
  blendeVoruebergehendEin,
  entferneIgnoreRegel,
  schalteIgnoreRegel,
  pruefeIgnorePfad,
  pruefeUndBereiteSchreibenVor,
  markiereEinzelneDateiIgnoriert,
} from '@synapse/core';
import { randomUUID } from 'crypto';

/**
 * Ermittelt das richtige Protokoll (HTTPS hinter Reverse Proxy)
 */
function getBaseUrl(request: FastifyRequest): string {
  // X-Forwarded-Proto Header prüfen
  const forwardedProto = request.headers['x-forwarded-proto'];
  if (forwardedProto) {
    const protocol = Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto;
    return `${protocol}://${request.hostname}`;
  }

  // Fallback: HTTPS erzwingen für öffentliche Domains
  const hostname = request.hostname;
  if (hostname.includes('.') && !hostname.startsWith('localhost') && !hostname.startsWith('127.') && !hostname.startsWith('192.168.') && !hostname.startsWith('172.') && !hostname.startsWith('10.')) {
    return `https://${hostname}`;
  }

  return `${request.protocol}://${hostname}`;
}

// =====================================================================
// MCP Tool Definitionen — konsolidierte Action-basierte Tools (24 Eintraege, Stand 02.10.2026)
// Schemas identisch zum MCP-Server (packages/mcp-server/src/tools/consolidated/)
// =====================================================================
/**
 * Abbruchgrenze fuer den Workspace-/Container-Pfad (SH-1).
 * Anders als der lokale Queue-Pfad kann der Container-Exec NICHT abgeloest werden:
 * er laeuft synchron ueber den Orchestrator und hinterlaesst keinen Job, an den man
 * sich spaeter wieder anhaengen koennte. Deshalb bleibt hier eine echte Grenze —
 * grosszuegiger als die frueheren 30 s, aber endlich. Fuer lange Laeufe: target:"local".
 */
const WORKSPACE_EXEC_TIMEOUT_MS = 10 * 60 * 1000;

/** projekt_db-Feld fuer project init/init_status/status — vorhanden ja/nein, ohne Passwort. */
async function projektDbFeld(projekt: string): Promise<object> {
  const { projektDbKurzinfo } = await import('@synapse/core');
  return projektDbKurzinfo(projekt);
}

/** Bei init: Projekt-DB immer durch die API anlegen (best-effort, init scheitert nie daran). */
async function projektDbBeiInit(projekt: string, projektPfad?: string): Promise<object> {
  try {
    const { stelleProjektDbSicher } = await import('./projekt-db.js');
    const anlage = await stelleProjektDbSicher(projekt, projektPfad);
    return { ...(await projektDbFeld(projekt)), anlage: anlage.status, anlage_hinweis: anlage.hinweis };
  } catch (err) {
    return { vorhanden: null, hinweis: (err as Error).message };
  }
}

// Additiv exportiert (P7-T16): nur fuer scripts/messe-tool-schemas.mjs (lesende Schema-Messung), kein Laufzeit-Eingriff.
export const MCP_TOOLS = [
  // 1. project
  {
    name: 'project',
    description: 'Lifecycle des eigenen Synapse-Projekts auf dem User-PC: Initialisierung, Setup, Tech-Detection, Aufraeumen, Status, Listing. Self-Service-Init: action="init" + name (ohne path) queued den Anlage-Job an den FileWatcher-Daemon auf dem Ziel-PC, der das Projekt unter SYNAPSE_WORKSPACE_ROOT (default ~/dev) anlegt und registriert. Status-Polling via init_status mit job_id.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['init', 'init_status', 'complete_setup', 'detect_tech', 'cleanup', 'stop', 'status', 'list', 'enable', 'disable', 'projekt_db', 'hinweise', 'host_loesen', 'loeschen', 'endpunkte', 'endpunkt_freigeben', 'endpunkt_entziehen', 'endpunkt_einrichten'],
          description: 'Eigene Modell-Endpunkte (P33): endpunkte = Sicht (Koordinator: Konto, Projekte, Last, letzte Nutzung; andere: nur Name/Typ/Modelle/Variablen) | endpunkt_freigeben (Koordinator, eigenes Projekt, nur mit user_zustimmung) | endpunkt_entziehen | endpunkt_einrichten (nur Hauptagent mit dem User: schritt anlegen|aendern|testen|importieren). Nutzung im shell-Befehl nur ueber $SYNAPSE_EP_<NAME>_URL/_KEY. Aktion: init | init_status | complete_setup | detect_tech | cleanup | stop | status | list | enable | disable | projekt_db | host_loesen | loeschen. loeschen (P9-T31): Projekt von einem Rechner und/oder aus Synapse loeschen, NUR mit dem Loesch-Code des USERS. Schritt 1 project+hostname(+umfang rechner|zentral|komplett, Standard komplett) = Vorschau mit Zaehlung je Tabelle + loesch_auftrag_id, nichts geloescht. Schritt 2 loesch_auftrag_id+loesch_code (6 Ziffern aus der Authenticator-App des Users fuer DIESEN Rechner, ~3 Min, einmalig) = loeschen. Nur loesch_auftrag_id = Stand. Geschuetzt: synapse, reverse-bibliothek, virtuelle Projekte. Zentrale Daten erst, wenn kein anderer Rechner mehr gebunden ist. host_loesen (project, hostname, nur Koordinator/User, Standard vorschau) entfernt NUR die Registry-Zeile dieses Hosts und ueber den Daemon dessen config.json-Eintrag; andere Hosts und alle Projektdaten bleiben, kein disable, lokale Ordner werden nicht geloescht. projekt_db (project) zeigt die Projekt-DB (Spielwiese auf 192.168.50.65:5433): Host, Port, DB, User, Passwort, DATABASE_URL — oder vorhanden:false plus fertigen Aufruf; mit erstellen:true wird sie angelegt, falls keine existiert. Neue Projekte bekommen sie bei init automatisch; status zeigt nur vorhanden ja/nein. enable/disable schalten das Projekt in PG (Source of Truth) — Parser-Worker und FileWatcher-Daemon folgen.',
        },
        hinweise: {type:'boolean',description:'project(hinweise): optionale Hinweise je Projekt gemeinsam an/aus; setzen nur Koordinator/User. Ohne Wert Status.'},
        geschuetzter_hauptbranch: {type:'string',description:'project(hinweise): geschuetzten Git-Hauptbranch je Projekt setzen; Standard main. Lesen/Setzen nur Koordinator/User, Anzeige in project(status).'},
        path: { type: 'string', description: 'Absoluter Pfad zum Projekt-Ordner. Bei action="init" optional — ohne path queued der Job an den Daemon und resolved gegen WORKSPACE_ROOT/name.' },
        erstellen: { type: 'boolean', description: 'Nur projekt_db: true legt die Projekt-DB an, falls keine existiert (sonst nur anzeigen).' },
        uebernehmen: { type: 'object', description: 'Nur projekt_db, nur Koordinator/User: BESTEHENDE Projekt-DB registrieren {database, user, passwort, host?, port?}. Prueft Ziel (nur Projekt-Instanz, nie System-DB) und Anmeldung; Standard Vorschau, eintragen mit vorschau:false. Ueberschreibt nie.', properties: { database: { type: 'string' }, user: { type: 'string' }, passwort: { type: 'string' }, host: { type: 'string' }, port: { type: 'number' } } },
        vorschau: { type: 'boolean', description: 'projekt_db mit uebernehmen und host_loesen: true (Standard) = nur pruefen/zeigen; false = ausfuehren.' },
        name: { type: 'string', description: 'Projekt-Name. Pflicht fuer init wenn kein path gegeben. Erlaubt: 2-64 Zeichen [a-zA-Z0-9_-], beginnt mit Buchstabe/Ziffer.' },
        index_docs: { type: 'boolean', description: 'Framework-Dokumentation vorladen (Standard: true, fuer init)' },
        standard_plaene: { type: 'boolean', description: 'Nur init: true legt nach erfolgreichem Anlegen die fuenf wiederkehrenden Standardplaene an (Schalter wiederkehr_plaene EIN; Skill taktik-wiederkehr-plaene). Spaeter nachruesten: plan(action:"standard_plaene").' },
        project: { type: 'string', description: 'Projekt-Name (fuer complete_setup, stop, list nutzt dies)' },
        phase: { type: 'string', enum: ['initial', 'post-indexing'], description: 'Setup-Phase (fuer complete_setup)' },
        agent_id: { type: 'string', description: 'Optionale Agent-ID fuer Onboarding (fuer init)' },
        hostname: { type: 'string', description: 'Optional fuer init: Ziel-Hostname falls mehrere Daemons im selben PG haengen. Pflicht fuer host_loesen: der zu loesende Host (nie rest-api).' },
        mode: {type:'string',enum:['create','restore_existing'],description:'init: bestehende Tray-Hostbindung via API wiederherstellen; name+hostname, kein path.'},
        template: { type: 'string', description: 'Optional fuer init: Skeleton-Template ("node"|"python"|"blank"). Aktuell informational, Daemon legt nur Basisordner + README an.' },
        job_id: { type: 'string', description: 'Erforderlich fuer init_status: Job-ID aus der ersten init-Antwort.' },
        umfang: { type: 'string', enum: ['rechner', 'zentral', 'komplett'], description: 'Nur loeschen (Vorschau): rechner = nur Ordner/Registry dieses Rechners, zentral = nur Synapse-Daten, komplett = beides (Standard).' },
        loesch_auftrag_id: { type: 'string', description: 'Nur loeschen: ID aus der Vorschau. Ohne loesch_code = Stand des Auftrags.' },
        loesch_code: { type: 'string', description: 'Nur loeschen: 6-stelliger Loesch-Code, den der USER aus seiner Authenticator-App (Eintrag Synapse-Loeschen:<Rechner>) nennt. Nie selbst erzeugen oder raten; wird in Logs geschwaerzt.' },
        // P33 Schritt 4: eigene Endpunkte (endpunkte | endpunkt_freigeben | endpunkt_entziehen | endpunkt_einrichten)
        user_zustimmung: { type: 'string', description: 'endpunkt_freigeben (Koordinator): Wortlaut der Zustimmung des USERS (z. B. "ja"). Ohne: keine Freigabe.' },
        grund: { type: 'string', description: 'endpunkt_freigeben: optionaler Grund (Audit).' },
        tage: { type: 'number', description: 'endpunkte (Koordinator): Zeitraum der Last in Tagen (Standard 30).' },
        schritt: { type: 'string', enum: ['anlegen', 'aendern', 'testen', 'importieren'], description: 'endpunkt_einrichten (nur Hauptagent): anlegen | aendern | testen | importieren.' },
        id: { type: 'string', description: 'endpunkt_einrichten: Endpunkt-ID (aus schritt anlegen) fuer aendern/testen/importieren.' },
        anzeige_name: { type: 'string', description: 'endpunkt_einrichten: Anzeigename.' },
        basis_url: { type: 'string', description: 'endpunkt_einrichten: OpenAI-kompatible Adresse, z. B. http://192.168.50.20:8094/v1.' },
        art: { type: 'string', enum: ['lan', 'extern'], description: 'endpunkt_einrichten: lan (Preis 0) | extern.' },
        typ: { type: 'string', description: 'endpunkt_einrichten: llm | embedding | 3d | bild | sprache | reranker | sonstig.' },
        rechner: { type: 'string', description: 'endpunkt_einrichten: Rechner (Anzeige).' },
        schluessel: { type: ['string', 'null'], description: 'endpunkt_einrichten: API-Schluessel (geht nie zurueck); null entfernt.' },
        parameter: { type: 'object', description: 'endpunkt_einrichten: Parameter (Katalog wie Web-UI; z. B. kontext_tokens, modell_regeln).' },
        aktiv: { type: 'boolean', description: 'endpunkt_einrichten: aktiv.' },
        modelle: { type: 'array', items: { type: 'string' }, description: 'endpunkt_einrichten schritt importieren: nur diese Modelle (Standard alle aus dem letzten Test).' },

      },
      required: ['action'],
    },
  },
  // 2. search
  {
    name: 'search',
    description: 'Semantische Lese-Suche in den eigenen Daten des Synapse-Projekts (Code-Vektor-Index, eigene Notizen, Tech-Doku, Pfade). Nur Read-Only. Kein Zugriff auf fremde Datenbanken, keine externen Quellen.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['code', 'path', 'code_with_path', 'memory', 'thoughts', 'proposals', 'tech_docs', 'media', 'tasks', 'plans', 'verlauf'],
          description: 'Such-Aktion: code|path|code_with_path|memory|thoughts|proposals|tech_docs|media|tasks|plans|verlauf (eigener Sitzungsverlauf, nur mit Kennung)',
        },
        query: { type: 'string', description: 'Suchanfrage (erforderlich fuer die meisten Actions)' },
        project: { type: 'string', description: 'Projekt-Name' },
        agent_id: { type: 'string', description: 'Agent-ID fuer Onboarding' },
        limit: { type: 'number', description: 'Max. Ergebnisse (Standard: 10 oder 50)' },
        volltext: { type: 'boolean', description: 'Nur fuer thoughts: true liefert je Treffer den vollen Inhalt (Standard false: vorschau ~300 Zeichen + content_laenge)' },
        file_type: { type: 'string', description: 'Dateityp-Filter (fuer code, code_with_path)' },
        path_pattern: { type: 'string', description: 'Glob-Pattern fuer Pfad-Filter (fuer path, code_with_path)' },
        content_pattern: { type: 'string', description: 'Regex-Pattern fuer Content-Filter (fuer path)' },
        media_type: { type: 'string', enum: ['image', 'video'], description: 'Media-Typ-Filter (image|video, fuer media)' },
        framework: { type: 'string', description: 'Framework-Filter (fuer tech_docs)' },
        type: { type: 'string', description: 'Tech-Doc-Type-Filter (fuer tech_docs)' },
        source: { type: 'string', description: 'Source-Filter (fuer tech_docs)' },
        scope: { type: 'string', enum: ['project', 'global', 'all'], description: 'Suchbereich (project|global|all, fuer tech_docs)' },
        category: { type: 'string', description: 'Memory-Kategorie-Filter (fuer memory)' },
        ...PLAN_SEARCH_PROPERTIES,
        task_id: { type: 'string', description: 'Thoughts: Task-UUID, Kurz-ID oder Alias als Filter.' },
        ...VERLAUF_SUCHE_PROPERTIES,
      },
      required: ['action'],
    },
  },
  // 3. memory
  {
    name: 'memory',
    description: 'Eigenes Projekt-Notizbuch (Memories) im lokalen Synapse-Workspace verwalten: anlegen, lesen, listen, aktualisieren, eintragen-entfernen, dateispezifisches Lookup. Wirkt ausschliesslich auf die User-eigene lokale Datenbank dieses Projekts. Keine externen Systeme.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['write', 'read', 'read_with_code', 'list', 'delete', 'update', 'find_for_file'],
          description: 'Aktion: write | read | read_with_code | list | delete | update | find_for_file',
        },
        project: { type: 'string', description: 'Projekt-Name (erforderlich fuer alle Aktionen)' },
        name: {
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' }, minItems: 1 },
          ],
          description: 'Memory-Name (erforderlich fuer read, read_with_code, delete, update). Array erlaubt fuer: read',
        },
        id: { type: 'string', description: 'Optional fuer memory(read): Memory-ID oder eindeutiges Praefix ab 8 Zeichen' },
        content: { type: 'string', description: 'Memory-Inhalt (erforderlich fuer write, optional fuer update)' },
        category: {
          type: 'string',
          enum: ['documentation', 'note', 'architecture', 'decision', 'rules', 'other'],
          description: 'Kategorie (optional fuer write, optional fuer update)',
        },
        tags: { type: 'array', items: { type: 'string' }, description: 'Tags (optional fuer write, optional fuer update)' },
        agent_id: { type: 'string', description: 'Agent-ID fuer Onboarding (optional)' },
        file_path: {
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' }, minItems: 1 },
          ],
          description: 'Dateipfad (erforderlich fuer find_for_file). Array erlaubt fuer: find_for_file',
        },
        limit: { type: 'number', description: 'Max. Ergebnisse (optional, Standard: 10 fuer find_for_file; list: Standard 100)' },
        names_only: { type: 'boolean', description: 'Nur fuer list: ausschliesslich Memory-Namen liefern (minimaler Context)' },
        bestaetigt: { type: 'boolean', description: 'Nur fuer write: im Modus pruefen_vor_anlegen (Produkt-Schalter speicher_aehnlichkeit_pruefen) eine User-Idee trotz aehnlicher Eintraege anlegen. Sonst wirkungslos.' },
        codeLimit: { type: 'number', description: 'Max. Code-Chunks (optional, Standard: 10 fuer read_with_code)' },
        includeSemanticMatches: { type: 'boolean', description: 'Semantische Matches einbeziehen (optional, Standard: true fuer read_with_code)' },
        dry_run: { type: 'boolean', description: 'Preview-Modus — NUR aktiv wenn name/id ein Array ist (Batch-Delete). Bei Single-String wird sofort geloescht, dry_run wird ignoriert. Wenn die UI eine Bestaetigung erzwingen soll, ruf erst mit Array + dry_run:true auf, dann mit Array ohne dry_run.' },
        max_items: { type: 'number', description: 'Max. erlaubte Items pro Batch-Delete (Standard: 10, nur fuer delete mit Array)' },
        items: {
          type: 'array',
          description: 'Bulk-Mode fuer write: 1..50 Memories in einem Call. Jedes Item: { name, content, category?, tags? }. Best-effort — bei Fehler eines Items wird der naechste weitergeschrieben, das Ergebnis enthaelt per-Item-Status.',
          minItems: 1,
          maxItems: 50,
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              content: { type: 'string' },
              category: { type: 'string', enum: ['documentation', 'note', 'architecture', 'decision', 'rules', 'other'] },
              tags: { type: 'array', items: { type: 'string' } },
            },
            required: ['name', 'content'],
          },
        },
      },
      required: ['action', 'project'],
    },
  },
  // 4. thought
  {
    name: 'thought',
    description: 'Kurze Notizen (Thoughts) im eigenen Projekt-Notizbuch ablegen, suchen, lesen, aktualisieren oder bereinigen. Lokale Synapse-Datenbank des Users, project-scoped. Keine fremden Daten, keine externen Systeme. add/add_batch akzeptieren optional task_id (Verknuepfung mit Plan-Task) + task_status (setzt zugleich den Status der verlinkten Task — spart einen plan(update_task)-Call).',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['add', 'add_batch', 'get', 'delete', 'update', 'search'],
          description: 'Aktion: add (speichern), add_batch (mehrere atomar speichern), get (abrufen), search (suchen), update (aktualisieren), delete (loeschen)',
        },
        project: { type: 'string', description: 'Projekt-Name' },
        agent_id: { type: 'string', description: 'Agent-ID fuer Onboarding. Neue Agenten sehen automatisch Projekt-Regeln.' },
        source: { type: 'string', description: 'Quelle (z.B. claude-code, gpt, user) - fuer action "add" oder "add_batch"' },
        content: { type: 'string', description: 'Inhalt des Gedankens - fuer action "add" oder "update"' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Optionale Tags - fuer action "add" oder "update"' },
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              content: { type: 'string' },
              tags: { type: 'array', items: { type: 'string' } },
              task_id: { type: 'string', description: 'Optional: Task-ID fuer Verknuepfung pro Item' },
            },
            required: ['content'],
          },
          minItems: 1,
          maxItems: 50,
          description: 'Items fuer add_batch (1..50 Gedanken). source gilt fuer alle Items.',
        },
        task_id: { type: 'string', description: 'Optional fuer add: Verknuepft den Thought mit einer Plan-Task (Spalte task_id). Suche und Plan-Lookups koennen darauf filtern.' },
        task_status: { type: 'string', enum: ['todo', 'in_progress', 'done', 'blocked'], description: 'Optional fuer add/add_batch: setzt zugleich den Status der via task_id verlinkten Task. Spart einen separaten plan(update_task)-Call.' },
        grund: { type: 'string', description: 'Optional fuer add/add_batch mit task_status: Grund. Pflicht fuer Agenten OHNE Token auf einer gebundenen Task, wenn der Produkt-Schalter task_bindung EIN ist (ohne Grund bleibt der Task-Status ungesetzt, Warnung grund_noetig; mit Grund erlaubt und in der Bindungs-Historie protokolliert).' },
        bestaetigt: { type: 'boolean', description: 'Nur fuer add/add_batch: im Modus pruefen_vor_anlegen (Produkt-Schalter speicher_aehnlichkeit_pruefen) eine User-Idee trotz aehnlicher Eintraege anlegen. Sonst wirkungslos.' },
        trigger_respawn: { type: 'boolean', description: 'Optional fuer add: Spezialist signalisiert sein Auto-Handoff. Server prueft Context-Stand gegen Korridor und triggert sofortigen Respawn (ohne auf 95% zu warten). Nur wirksam wenn source einem aktiven Spezialisten entspricht. Fuer Subagenten/Koordinator wirkungslos.' },
        id: {
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' }, minItems: 1 },
          ],
          description: 'ID des Gedankens - fuer action "get" (einzeln oder Array), "delete" oder "update". Volle UUID oder eindeutiger Praefix (mind. 8 Zeichen, z. B. "04e14f2a"); mehrdeutig/unbekannt -> Fehler mit Kandidaten, nichts wird geaendert.',
        },
        query: { type: 'string', description: 'Suchanfrage - fuer action "search"' },
        volltext: { type: 'boolean', description: 'Nur fuer search: true liefert je Treffer den vollen Inhalt (Standard false: vorschau ~300 Zeichen + content_laenge; Volltext auch per get mit id)' },
        limit: { type: 'number', description: 'Maximale Anzahl Ergebnisse (Standard: 50 fuer get, 10 fuer search)' },
        dry_run: { type: 'boolean', description: 'Preview-Modus — NUR aktiv wenn name/id ein Array ist (Batch-Delete). Bei Single-String wird sofort geloescht, dry_run wird ignoriert. Wenn die UI eine Bestaetigung erzwingen soll, ruf erst mit Array + dry_run:true auf, dann mit Array ohne dry_run.' },
        max_items: { type: 'number', description: 'Max. erlaubte Items pro Batch-Delete (Standard: 10, nur fuer delete mit Array)' },
      },
      required: ['action', 'project'],
    },
  },
  // 5. plan
  {
    name: 'plan',
    description: 'Eigenen Projekt-Plan + Tasks im lokalen Synapse-Workspace verwalten: abrufen, aktualisieren, Tasks anlegen (einzeln oder Batch), Tasks aendern, Tasks entfernen. Project-scoped, eigene User-Datenbank. Keine freien Pfade. empfehlen (EXPERIMENTELL): schlaegt je Task Modell + Effort + Kontext vor (ein Aufruf an das Entscheidungsmodell Jev ueber OpenRouter) — nur Empfehlung, kein Muss.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['search', 'get', 'update', 'add_task', 'add_tasks_batch', 'update_task', 'delete_task', 'empfehlen', 'list', 'create', 'aktivieren', 'passende_tasks', 'uebernehmen', 'abmelden', 'verschieben', 'zurueckstellen', 'einordnen', 'durchlauf_abschliessen', 'standard_plaene'],
          description: 'Aktion: "einordnen" (plan_id = Quellplan + task_id String/Array, max 200; optional ziele, verschieben, confidence_tor) laesst Jev je Task den passenden Plan waehlen — Standard nur Vorschlag, verschieben:true verschiebt die sicheren (confidence >= Tor, anderer Plan), "verschieben" (task_id String oder Array + ziel = Plan-UUID oder Kurz-ID) verschiebt Tasks atomar in einen anderen Plan; UUID und Felder bleiben, im Zielplan gibt es eine neue Kurz-ID, die alte bleibt als Alias gueltig, "passende_tasks" (agent_id Pflicht, plan_id optional) zeigt offene/laufende Tasks inkl. Beteiligter und unverbindlichem Profilhinweis; jeder Agent darf sich anmelden, "uebernehmen" (plan_id + task_id + agent_id Pflicht) meldet atomar und idempotent zur gemeinsamen Beteiligung an; bestehende Beteiligte blockieren nie, "abmelden" (task_id + agent_id Pflicht, plan_id optional) entfernt die eigene Beteiligung, letzter Beteiligter setzt nicht erledigte Tasks auf todo, "list" alle Plaene des Projekts (Kurz-ID, Name, Ziel, aktiv, offen/erledigt), "create" neuer Plan (name, description, goals, architecture, aktiv?), "aktivieren" plan_id zum aktiven Plan machen, "get" zum Abrufen, "update" zum Aktualisieren, "add_task" um eine Task hinzuzufuegen, "add_tasks_batch" um mehrere Tasks atomar hinzuzufuegen, "update_task" um eine Task zu aendern, "delete_task" um eine oder mehrere Tasks zu loeschen (id als String oder Array), "empfehlen" (EXPERIMENTELL) bewertet die per plan_id + task_id (beide PFLICHT, UUID oder Kurz-ID) genannten Tasks in EINEM Jev-Aufruf und schreibt je Task das Feld empfehlung {modell, effort, kontext 200k|1m, confidence, ...} — nur Empfehlung, kein Muss; unter dem Confidence-Tor unsicher statt Empfehlung',
        },
        project: { type: 'string', description: 'Projekt-Name' },
        agent_id: { type: 'string', description: 'Agent-ID fuer Onboarding. Neue Agenten sehen automatisch Projekt-Regeln.' },
        plan_id: { type: 'string', description: 'Optional bei allen Aktionen: Plan-UUID oder Kurz-ID "P<n>" (siehe list). Ohne plan_id wirkt der AKTIVE Plan des Projekts (bisheriges Verhalten). Pflicht fuer aktivieren. Tasks akzeptieren task_id als UUID oder Kurz-ID "P<n>-T<m>".' },
        git_branch: { type: 'string', description: 'Optional fuer create/update (Plan) und add_task/update_task (Task). Ziel-Branch für den GIT-Commit, nicht Synapse files commit; Task erbt den Plan-Branch. Ohne Wert gilt der aktuelle Arbeitsbranch.' },
        ziel: { type: 'string', description: 'Nur fuer verschieben: Zielplan (UUID oder Kurz-ID P<n>).' },
        ziele: { type: 'array', items: { type: 'string' }, description: 'Nur fuer einordnen: Kandidaten-Plaene (UUID oder Kurz-ID). Standard: alle Plaene des Projekts inkl. Quellplan.' },
        verschieben: { type: 'boolean', description: 'Nur fuer einordnen: true verschiebt Tasks mit confidence >= Tor und anderem Plan (Standard false = nur Vorschlag).' },
        tage: { type: 'number', description: 'Nur fuer zurueckstellen: Wiedervorlage in N Tagen (0 = aufheben). Entweder tage ODER bis. Mit task_id wird die TASK zurueckgestellt, ohne task_id der Plan. Der AKTIVE Plan kann nicht zurueckgestellt werden. Der Plan verschwindet bis dahin aus plan(list) und dem Onboarding; plan(get) mit plan_id geht immer.' },
        bis: { type: 'string', description: 'Nur fuer zurueckstellen: Wiedervorlage-Datum (2026-10-15 oder ISO-Zeitpunkt, in der Zukunft).' },
        alle: { type: 'boolean', description: 'Nur fuer list und get: true zeigt auch zurueckgestellte Plaene bzw. Tasks (mit Vermerk).' },
        aktiv: { type: 'boolean', description: 'Nur fuer create: neuen Plan gleich aktiv schalten (Standard false; der erste Plan eines Projekts ist immer aktiv).' },
        // P3-T16: wiederkehrende Plaene (Skill taktik-wiederkehr-plaene, Schalter wiederkehr_plaene)
        wiederkehrend: { type: 'boolean', description: 'Nur fuer create/update: Plan als wiederkehrenden Ablauf markieren (true) bzw. aufheben (false). Mit Produkt-Schalter wiederkehr_plaene EIN gehen die wiederkehrenden Tasks nach einem Durchlauf automatisch zurueck auf todo (Debugzeile wiederkehr in der Antwort). Rueckfall: action durchlauf_abschliessen (plan_id). Fuenf Standardplaene: action standard_plaene.' },
        einmalig: { type: 'boolean', description: 'Nur fuer add_task/update_task (und je Item in tasks): Aufbau-Task eines wiederkehrenden Plans, bleibt nach done erledigt.' },
        abschluss: { type: 'boolean', description: 'Nur fuer add_task/update_task (und je Item in tasks): Abschluss-Task eines wiederkehrenden Plans; ihr done beendet den Durchlauf.' },
        vorschau: { type: 'boolean', description: 'Nur fuer standard_plaene: true (Standard) zeigt, welche der fuenf Standardplaene angelegt wuerden; false legt sie an (Schalter wiederkehr_plaene EIN). Vorhandene Plaene gleichen Namensstamms werden nicht doppelt angelegt.' },
        vorlagen: { type: 'array', items: { type: 'string', enum: ['deploy', 'testlauf', 'befunde', 'agenten', 'doku'] }, description: 'Nur fuer standard_plaene: Auswahl (Standard alle fuenf).' },
        name: { type: 'string', description: 'Neuer Plan-Name' },
        description: { type: 'string', description: 'Neue Beschreibung' },
        goals: { type: 'array', items: { type: 'string' }, description: 'Neue Ziele' },
        plan_prioritaet: { type: 'string', enum: ['hoch', 'mittel', 'niedrig'], description: 'Plan-Prioritaet fuer create/update (Standard mittel). plan(list) und Onboarding sortieren: aktiver Plan zuerst, dann hoch > mittel > niedrig, dann zuletzt geaendert. Nicht zu verwechseln mit priority (Task).' },
        architecture: { type: 'string', description: 'Architektur-Beschreibung' },
        title: { type: 'string', description: 'Task-Titel' },
        priority: { type: 'string', enum: ['low', 'medium', 'high'], description: 'Prioritaet (Standard: medium)' },
        ...PLAN_SEARCH_PROPERTIES,
        tasks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              description: { type: 'string' },
              priority: { type: 'string', enum: ['low', 'medium', 'high'] },
              einmalig: { type: 'boolean' },
              abschluss: { type: 'boolean' },
            },
            required: ['title', 'description'],
          },
          minItems: 1,
          maxItems: 50,
          description: 'Tasks fuer add_tasks_batch (1..50 Items)',
        },
        task_id: {
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 200 },
          ],
          description: 'Task-ID (String fuer update_task/delete_task, Array fuer Batch-delete_task; bei empfehlen: PFLICHT, genau diese Task(s), hoechstens 50 — ohne task_id gibt es einen Fehler)',
        },
        status: {
          type: 'string',
          enum: ['todo', 'in_progress', 'done', 'blocked'],
          description: 'Neuer Task-Status (fuer update_task); bei action=get: optionaler Task-Filter',
        },
        grund: {
          type: 'string',
          description: 'Nur fuer update_task: Grund. Pflicht fuer Agenten OHNE Token auf einer gebundenen Task, wenn der Produkt-Schalter task_bindung EIN ist (ohne Grund Abweisung grund_noetig; mit Grund erlaubt und in der Bindungs-Historie protokolliert). Sonst ohne Wirkung.',
        },
        kandidaten: {
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' }, minItems: 1 },
          ],
          description: 'Nur fuer empfehlen: Modelle zur Auswahl — Aliase (opus, sonnet, haiku, fable, gpt-6-astra, ...) und/oder Gruppen (abos = Claude-CLI + Codex-CLI, alle, anthropic|claude-abo, codex|codex-abo, google|gemini-api, legacy). Standard: nur Claude-CLI-Modelle (anthropic); Codex/Gemini nachziehen, sobald deren Runtime steht — bis dahin nur ausdruecklich waehlbar (spawnbar:false).',
        },
        lage: {
          type: 'object',
          properties: {
            claude_quota: { type: 'string', enum: ['plenty', 'low', 'exhausted'] },
            codex_quota: { type: 'string', enum: ['plenty', 'low', 'exhausted'] },
            paid_api: { type: 'string', enum: ['allowed', 'not allowed'] },
          },
          description: 'Nur fuer empfehlen: Kontingent-Lage als Kategorien (Standard plenty/plenty/not allowed). exhausted entfernt die Gruppe, paid_api "not allowed" entfernt Gemini.',
        },
        hinweise: { type: 'string', description: 'Nur fuer empfehlen: eigene Prioritaeten fuer Jev (max. 500 Zeichen, laengere werden gekuerzt), z. B. "Abo-Kontingent schonen, Opus nur wenn noetig". Geht als state.hinweise an Jev; die Antwort nennt sie als hinweise_verwendet. Jev bekommt immer auch die Projektfakten aus dem Index (projekt_fakten in der Antwort).' },
        max_optionen: { type: 'number', description: 'Nur fuer empfehlen: Hoechstzahl der Modelle in der Modell-Choice (Standard unbegrenzt; jedes angefragte Modell kommt vor). Die Stufen fragt Jev je Modell getrennt.' },
        schreiben: { type: 'boolean', description: 'Nur fuer empfehlen: Empfehlung in plans.tasks schreiben (Standard true). false = nur anzeigen.' },
        confidence_tor: { type: 'number', description: 'Nur fuer empfehlen: unter dieser Confidence (0..1) gibt es keine Empfehlung, sondern unsicher + bester_vorschlag. Standard JEV_CONFIDENCE_TOR bzw. 0.5.' },
        compact: { type: 'boolean', description: 'get: Standard true; false liefert Beschreibungen. Mit task_id standardmaessig Volltext.' },
        limit: { type: 'number', description: 'Nur fuer get: max. Anzahl Tasks in der Antwort' },
      },
      required: ['action', 'project'],
    },
  },
  // 6. proposal
  {
    name: 'proposal',
    description: 'Eigene Code-Aenderungs-Vorschlaege (Proposals) im Projekt-Workspace anlegen (single oder Bulk via items[]), listen, lesen, aktualisieren, Status setzen, entfernen. Vorschlaege bleiben innerhalb der lokalen Synapse-DB, werden nicht automatisch auf den Code angewendet. Keine externen Systeme.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['create', 'list', 'get', 'update_status', 'delete', 'update'],
          description: 'Aktion: create (Anlegen, single oder items[]), list, get, update_status, delete, update',
        },
        project: { type: 'string', description: 'Projekt-Name' },
        agent_id: { type: 'string', description: 'Agent-ID fuer Onboarding' },
        id: {
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' }, minItems: 1 },
          ],
          description: 'Proposal-ID (fuer get, update_status, delete, update). Array erlaubt fuer: get. Volle UUID oder eindeutiger Praefix (mind. 8 Zeichen); mehrdeutig/unbekannt -> Fehler mit Kandidaten, nichts wird geaendert.',
        },
        status: {
          type: 'string',
          enum: ['pending', 'reviewed', 'accepted', 'rejected'],
          description: 'Status (fuer list: Filter; fuer update_status: Neuer Status; fuer update: Optional)',
        },
        content: { type: 'string', description: 'Neue Beschreibung (fuer update)' },
        suggested_content: { type: 'string', description: 'Neuer vorgeschlagener Inhalt (fuer update). Bei create: vorgeschlagener Datei-Inhalt.' },
        dry_run: { type: 'boolean', description: 'Preview-Modus — NUR aktiv wenn name/id ein Array ist (Batch-Delete). Bei Single-String wird sofort geloescht, dry_run wird ignoriert. Wenn die UI eine Bestaetigung erzwingen soll, ruf erst mit Array + dry_run:true auf, dann mit Array ohne dry_run.' },
        max_items: { type: 'number', description: 'Max. erlaubte Items pro Batch-Delete (Standard: 10, nur fuer delete mit Array)' },
        file_path: { type: 'string', description: 'Datei-Pfad (relativ) auf den sich der Proposal bezieht (fuer create).' },
        author: { type: 'string', description: 'Autor des Proposals (fuer create).' },
        description: { type: 'string', description: 'Kurzbeschreibung des Vorschlags (fuer create).' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Optionale Tags (fuer create).' },
        bestaetigt: { type: 'boolean', description: 'Nur fuer create: im Modus pruefen_vor_anlegen (Produkt-Schalter speicher_aehnlichkeit_pruefen) eine User-Idee trotz aehnlicher Eintraege anlegen. Sonst wirkungslos.' },
        items: {
          type: 'array',
          description: 'Bulk-Mode fuer create: 1..50 Proposals in einem Call. Jedes Item: { file_path, suggested_content, description, author, tags? }. project gilt fuer alle. Best-effort.',
          minItems: 1,
          maxItems: 50,
          items: {
            type: 'object',
            properties: {
              file_path: { type: 'string' },
              suggested_content: { type: 'string' },
              description: { type: 'string' },
              author: { type: 'string' },
              tags: { type: 'array', items: { type: 'string' } },
            },
            required: ['file_path', 'suggested_content', 'description', 'author'],
          },
        },
      },
      required: ['action', 'project'],
    },
  },
  // 7. chat
  {
    name: 'chat',
    description: 'Lokales Agenten-Adressbuch der eigenen Synapse-Instanz: Sub-Hilfsagenten registrieren / abmelden, Direktnachrichten + Inbox. Wirkt nur auf vom User selbst registrierte Agenten in dieser Datenbank. Keine externen Identities, keine externen Messaging-Systeme.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['register', 'anmelden', 'identitaet', 'unregister', 'register_batch', 'unregister_batch', 'send', 'get', 'list', 'inbox_send', 'inbox_check'],
          description: 'Die auszufuehrende Aktion (register, unregister, register_batch, unregister_batch, send, get, list, inbox_send, inbox_check)',
        },
        id: { type: 'string', description: 'Agent-ID (fuer register, unregister)' },
        project: { type: 'string', description: 'Projekt-Name' },
        project_path: { type: 'string', description: 'Absoluter Pfad zum Projekt-Ordner' },
        model: { type: 'string', description: 'Modell-Name (z.B. claude-opus-4-6)' },
        cutoff_date: { type: 'string', description: 'Wissens-Cutoff. Format YYYY-MM-DD (auch YYYY-MM und YYYY akzeptiert, wird automatisch gepadded). NICHT nur Jahr-Monat ohne Tag im Postgres-DATE-Feld.' },
        ids: { type: 'array', items: { type: 'string' }, description: 'Liste der Agent-IDs (fuer unregister_batch)' },
        agents: {
          type: 'array',
          items: {
            type: 'object',
            properties: { id: { type: 'string' }, model: { type: 'string' } },
            required: ['id'],
          },
          description: 'Liste der Agenten (fuer register_batch)',
        },
        sender_id: { type: 'string', description: 'Absender Agent-ID' },
        content: { type: 'string', description: 'Inhalt einer einzelnen Nachricht' },
        ...CHAT_NACHRICHTENFOLGE_PROPERTIES,
        recipient_id: {
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' }, minItems: 1 },
          ],
          description: 'PN-Empfänger: Kennung (sai_…), eindeutiger Name oder koordinator für den startenden Koordinator. Array für mehrere Empfänger. Ohne Wert Broadcast.',
        },
        agent_id: { type: 'string', description: 'Eigene Agent-ID' },
        since: { type: 'string', description: 'ISO-Timestamp fuer Polling' },
        sender_id_filter: { type: 'string', description: 'Optional: Nur Nachrichten von diesem Absender' },
        message_id: { type: 'number', description: 'get: einzelne Chat-Nachricht lesen. inbox_check mit inbox_veraltet: exklusive obere ID für die nächste Seite.' },
        limit: { type: 'number', description: 'Max. Nachrichten (Standard: 50)' },
        from_agent: { type: 'string', description: 'Absender Agent-Name' },
        to_agent: {
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' }, minItems: 1 },
          ],
          description: 'Empfaenger Agent-Name. Array erlaubt fuer: inbox_send (Multicast)',
        },
        agent_name: { type: 'string', description: 'Agent-Name (fuer inbox_check). NICHT agent_id verwenden — das ist eine andere Aktion-Param.' },
        inbox_veraltet: { type: 'boolean', description: 'Bei inbox_check ältere Nachrichten nach einem Neustart lesend abrufen.' },
      },
      required: ['action'],
    },
  },
  // 8. channel
  {
    name: 'channel',
    description: 'Channels (Gruppen-Notizboards) zwischen Sub-Hilfsagenten im eigenen Synapse-Projekt verwalten: anlegen, beitreten, verlassen, posten, lesen, listen. IDs sind einzeln abrufbar: memory(read,id), docs(get,id), channel(get,message_id), event(get,event_id), chat(get,message_id), jev(protokoll,id). Lokale Datenbank, project-scoped. Optionales agent_id aktiviert Attribution und einmaliges Projekt-Onboarding ueber den gemeinsamen MCP-Pfad; sender ist nur der sichtbare Nachrichten-Absender und ersetzt agent_id nicht. POSTS KURZ HALTEN: Ergebnisse, Befunde und laengere Berichte zuerst als thought (Zwischenstand/Befund/Uebergabe, per ID lesbar, 8 Zeichen reichen) oder memory (dauerhaftes Wissen, per Name lesbar) ablegen und im Channel nur ID bzw. Name mit einer Zeile nennen (z. B. "T2 fertig, Ergebnis: thought ab12cd34"). Ausfuehrlich nur, wenn etwas zu besprechen ist: Rueckfrage, Entscheidung, Blocker, Hinweis fuer den User. Keine externen Chat-Systeme.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['create', 'join', 'leave', 'post', 'feed', 'get', 'list', 'mark_read'],
          description: 'Die auszufuehrende Aktion',
        },
        name: { type: 'string', description: 'Channel-Name (fuer create)' },
        project: { type: 'string', description: 'Projekt-Name (fuer create und list)' },
        agent_id: { type: 'string', description: 'Optionale Agent-ID fuer Attribution und Projekt-Onboarding (zusammen mit project)' },
        description: { type: 'string', description: 'Beschreibung des Channels (fuer create)' },
        created_by: { type: 'string', description: 'Ersteller (Agent-Name, fuer create)' },
        channel_name: {
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' }, minItems: 1 },
          ],
          description: 'Channel-Name (fuer join, leave, post, feed). Array erlaubt fuer: join, leave',
        },
        message_id: { type: 'number', description: 'ID einer Channel-Nachricht (fuer get)' },
        agent_name: {
          type: 'string',
          description: 'Agent-Name. Bei join/leave: wer beitritt/verlaesst. '
            + 'Bei sichtung_setzen: WESSEN Beitraege du als ausgewertet vermerkst.',
        },
        status: {
          type: 'string',
          enum: ['gesichert', 'nichts_verwertbares'],
          description: 'sichtung_setzen: "gesichert" (dann memory_name angeben) oder "nichts_verwertbares".',
        },
        memory_name: {
          type: 'string',
          description: 'sichtung_setzen: Name des Memories mit dem gesicherten Wissen. Bekommt automatisch '
            + 'Herkunfts-Tags (aus-channel, channel:<name>, stand:<datum>). Fehlt der Name, sagt die Antwort das.',
        },
        sender: { type: 'string', description: 'Absender (Agent-Name, fuer post)' },
        content: { type: 'string', description: 'Nachrichteninhalt (fuer post). Kurz: Ergebnis vorher als thought (ID) oder memory (Name) ablegen, hier nur ID/Name mit einer Zeile; ausfuehrlich nur bei Rueckfrage, Entscheidung, Blocker oder Hinweis fuer den User.' },
        limit: { type: 'number', description: 'Max. Nachrichten (Standard: 20, fuer feed)' },
        since_id: { type: 'number', description: 'Nur Nachrichten nach dieser ID (fuer feed)' },
        preview: { type: 'boolean', description: 'Inhalte auf 200 Zeichen kuerzen (fuer feed)' },
        messages: {
          type: 'array',
          description: 'Bulk-Mode fuer post: 1..20 Nachrichten in einem Channel in einem Call. Jedes Item: { content }. project + channel_name + sender gelten fuer alle. Best-effort. Jede Nachricht kurz wie bei content (Ergebnisse als thought-ID/memory-Name).',
          minItems: 1,
          maxItems: 20,
          items: {
            type: 'object',
            properties: { content: { type: 'string' } },
            required: ['content'],
          },
        },
      },
      required: ['action'],
    },
  },
  // 8b. jev (JEV-10, P7-T28)
  {
    name: 'jev',
    description: 'Jev entscheidet Rueckfragen, wenn der User nicht da ist. Actions: entscheiden (erlaubte Rueckfrage per Jev beantworten: frage, typ noul|choice|score, kategorie variante|reihenfolge|umsetzungsweg|formulierung, optionen {key: Beschreibung}, agent_id — wirkt NUR bei aktivem Schalter, sonst Antwort "User/Koordinator fragen"; unter Confidence 0.7 keine Entscheidung; Antwort ist mit "entschieden von Jev, nicht vom User" gekennzeichnet), abwesend (modus an|aus|status; an/aus nur agent_id koordinator, auf Zuruf des Users; aus liefert das Protokoll), protokoll (Entscheidungen seit Schalter-Beginn), ueberstimmen (nur Koordinator). Verboten fuer Jev: loeschen, deploy, git, secrets, aussenwirkung, kosten, regeln, live_db, schema.' + JEV_TOPF_BESCHREIBUNG,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['entscheiden', 'abwesend', 'protokoll', 'ueberstimmen', ...JEV_TOPF_ACTIONS], description: 'Aktion' },
        project: { type: 'string', description: 'Projekt-Name' },
        agent_id: { type: 'string', description: 'Wer fragt/setzt (Pflicht fuer entscheiden, abwesend an/aus, ueberstimmen)' },
        frage: { type: 'string', description: 'Nur entscheiden: die Rueckfrage (max. 500 Zeichen)' },
        typ: { type: 'string', enum: ['noul', 'choice', 'score'], description: 'Nur entscheiden: noul = ja/nein, choice = Auswahl, score = Skala (Standard 1..5)' },
        kategorie: { type: 'string', description: 'Nur entscheiden (Pflicht): variante | reihenfolge | umsetzungsweg | formulierung. Verbotene und unbekannte lehnt der Server ab.' },
        optionen: { type: 'object', description: 'Nur entscheiden: choice IMMER genau 5 {key: Beschreibung}: 4 echte (je mit WANN sie richtig ist) + Schluessel "weitere" (Beschreibung setzt der Server); mit letzte_runde:true 2..5 echte OHNE weitere. score optional {"1": Anker, ...}', additionalProperties: { type: 'string' } },
        runde: { type: 'number', description: 'Nur entscheiden (choice): Runde der Kette, Start 1. Waehlt Jev "weitere", ruft der Agent mit runde+1 erneut auf.' },
        verworfen: { type: 'array', description: 'Nur entscheiden (choice): in frueheren Runden verworfene Optionen [{key, beschreibung}] (max 20); sie duerfen nicht wiederkommen und gehen als state.verworfen an Jev', items: { type: 'object', properties: { key: { type: 'string' }, beschreibung: { type: 'string' } }, required: ['key'] } },
        letzte_runde: { type: 'boolean', description: 'Nur entscheiden (choice): Abschluss — "weitere" nicht erlaubt, 2..5 echte Optionen (die besten bisherigen). Pflicht in der Grenzrunde (Standard 4, Env JEV_MAX_RUNDEN).' },
        erste_id: { type: 'number', description: 'Nur entscheiden: ab Runde 2 Pflicht — protokoll_id/erste_id der Antwort auf die erste Frage der Kette (haengt die Runden im Protokoll zusammen)' },
        keine_plausible_option: { type: 'boolean', description: 'Nur entscheiden: dem Agenten faellt keine plausible Option mehr ein — kein Jev-Aufruf, die Frage wird als OFFENE FRAGE fuer den User protokolliert (offen_fuer_user)' },
        blocker: { type: 'boolean', description: 'Nur entscheiden (am Ende der Kette): true = KOMPLETTER Blocker (keine andere passende Task) -> Einsprung Koordinator statt "Task auf todo, andere Task". Standard false.' },
        kontext: { type: 'string', description: 'Nur entscheiden: Task/Plan/bisherige Diskussion (max. 1500 Zeichen, wird gekuerzt)' },
        task_id: { type: 'string', description: 'Nur entscheiden: zugehoerige Task (fuer das Protokoll)' },
        hinweise: { type: 'string', description: 'Nur entscheiden: eigene Prioritaeten fuer Jev (max. 500 Zeichen)' },
        confidence_tor: { type: 'number', description: 'Nur entscheiden: Tor (0..1), Standard 0.7 (Env JEV_ENTSCHEIDUNG_TOR)' },
        modus: { type: 'string', enum: ['an', 'aus', 'status'], description: 'Nur abwesend: Schalter an/aus/status' },
        bis: { type: 'string', description: 'Nur abwesend an (freiwillig): ISO-Zeitpunkt in der Zukunft, danach gilt der Schalter als aus. Standard: kein Ablauf.' },
        stunden: { type: 'number', description: 'Nur abwesend an (freiwillig): Alternative zu bis, in N Stunden' },
        seit: { type: 'string', description: 'Nur protokoll: ISO-Zeitpunkt; Standard = Beginn des Schalters' },
        nur_entschieden: { type: 'boolean', description: 'Nur protokoll: nur tatsaechlich entschiedene Eintraege' },
        limit: { type: 'number', description: 'Nur protokoll: Hoechstzahl (Standard 50, max 200)' },
        id: { type: 'number', description: 'Nur protokoll optional: einzelne Protokoll-Nummer lesen; Pflicht fuer ueberstimmen' },
        wahl: { type: 'string', description: 'Nur ueberstimmen: die richtige Entscheidung (Option, ja/nein oder Zahl)' },
        notiz: { type: 'string', description: 'Nur ueberstimmen: Begruendung' },
        // P15 E1: Entscheidungs-Topf (Definition aus core)
        ...JEV_TOPF_PARAMETER,
      },
      required: ['action', 'project'],
    },
  },
  // 9. event
  {
    name: 'event',
    description: 'Lokale Steuersignale fuer eigene Sub-Hilfsagenten: emit (Signal absetzen), ack (Signal bestaetigen), pending (offene Signale lesen). Wirkt nur innerhalb der eigenen Synapse-Instanz. Keine externen Systeme, keine OS-Signals.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['emit', 'ack', 'pending', 'get'],
          description: 'Action: "emit", "ack", "pending" oder "get"',
        },
        project: { type: 'string', description: 'Projekt-Name (erforderlich fuer emit und pending)' },
        event_type: { type: 'string', description: 'Event-Typ fuer emit: WORK_STOP, CRITICAL_REVIEW, ARCH_DECISION, TEAM_DISCUSSION, ANNOUNCEMENT, NEW_TASK, CHECK_CHANNEL, PLAN_READY' },
        priority: { type: 'string', description: 'Prioritaet fuer emit: critical, high, normal' },
        scope: { type: 'string', description: 'Empfaenger fuer emit: "all" oder "agent:<id>" (Standard: "all")' },
        source_id: { type: 'string', description: 'Absender Agent-ID (erforderlich fuer emit)' },
        payload: { type: 'string', description: 'Optionaler JSON-Payload fuer emit' },
        requires_ack: { type: 'boolean', description: 'Ob Agenten quittieren muessen (Standard: true, nur fuer emit)' },
        event_id: {
          oneOf: [
            { type: 'number' },
            { type: 'array', items: { type: 'number' }, minItems: 1 },
          ],
          description: 'Event-ID (erforderlich fuer ack). Array erlaubt fuer Batch-Ack',
        },
        agent_id: { type: 'string', description: 'Eigene Agent-ID (erforderlich fuer ack und pending)' },
        reaction: { type: 'string', description: 'Optionale Reaktion/Kommentar (nur fuer ack)' },
        events: {
          type: 'array',
          description: 'Bulk-Mode fuer emit: 1..50 Events in einem Call. Jedes Item: { event_type, priority, scope?, payload?, requires_ack? }. project + source_id gelten fuer alle. Best-effort.',
          minItems: 1,
          maxItems: 50,
          items: {
            type: 'object',
            properties: {
              event_type: { type: 'string' },
              priority: { type: 'string' },
              scope: { type: 'string' },
              payload: { type: 'string' },
              requires_ack: { type: 'boolean' },
            },
            required: ['event_type', 'priority'],
          },
        },
      },
      required: ['action'],
    },
  },
  // 10. specialist
  {
    name: 'specialist',
    description: 'Lifecycle persistenter Sub-Hilfsagenten (Spezialisten) im eigenen Projekt-Workspace: anlegen (spawn / spawn_batch), ansprechen (wake), Skill-Konfiguration aktualisieren, pausieren (stop) oder endgültige Entfernung anfragen (purge, danach bestaetigen mit ID und Grund). Spezialisten sind vom User explizit konfigurierte lokale Helfer-Instanzen, gestartet als Subprozess via Claude-CLI auf dem Projekt-PC. Wirkt ausschliesslich auf registrierte Spezialisten-Namen im angegebenen project_path. Keine freien Dateipfade, keine Wildcards, keine Shell-Kommandos, keine externen Systeme. Optionales agent_id ermoeglicht Attribution und serverseitige Hook-Deduplizierung.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['spawn', 'spawn_batch', 'bestaetigen', 'stop', 'purge', 'status', 'wake', 'update_skill', 'capabilities', 'heartbeat', 'selbst', 'desktop_debug', ...RUNTIME_TOOL_AKTIONEN],
          description: 'Die auszufuehrende Aktion. selbst = Selbstauskunft eines Spezialisten (agent_id Pflicht, project optional): Modell, Effort, Kontext, Tokens, Schwellen, Cutoff — nur aus DB/Registry, nichts geschaetzt.',
        },
        hostname: { type: 'string', description: 'Pflicht bei desktop_cli, sonst nur für unterstützte Verwaltungsaktionen.' },
        ...RUNTIME_TOOL_PROPERTIES,
        ...DESKTOP_DEBUG_PROPERTIES,
        ...AGENT_START_PROPERTIES,
        name: {
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' }, minItems: 1 },
          ],
          description: 'Name des Spezialisten (erforderlich fuer: spawn, stop, status, wake, update_skill). Array erlaubt fuer: status',
        },
        alle: { type: 'boolean', description: 'status ohne name: auch inaktive Eintraege (Leichen, last_activity aelter als 24 h) zeigen. Standard: ausgeblendet, Antwort nennt Anzahl/Namen. Genannte Namen werden immer gezeigt.' },
        specialists: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              model: { type: 'string', description: 'Modell-Alias aus der Registry, siehe model' },
              expertise: { type: 'string' },
              task: { type: 'string' },
              channel: { type: 'string' },
              allowed_tools: { type: 'array', items: { type: 'string' } },
              keep_alive: { type: 'boolean' },
              cwd: { type: 'string' },
              effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max'], description: 'Effort-Stufe, siehe effort' },
            },
            required: ['name', 'model', 'expertise', 'task'],
          },
          minItems: 1,
          maxItems: 10,
          description: 'Liste der Spezialisten fuer spawn_batch (1..10 Items). project (+ project_path, bei REST aus der Datenbank) gelten fuer alle. Fehlende Pflichtfelder werden mit Index gemeldet, nichts wird halb gestartet.',
        },
        ort: {
          type: 'string',
          enum: ['pc', 'container'],
          description: 'Veraltet. Beim Start ausschließlich startart verwenden.',
        },
        model: { type: 'string', description: 'Modell-Alias (erforderlich fuer: spawn). Gueltige Aliase stehen in der Modell-Registry (capabilities → supportedModels; unbekannter Alias → Fehler mit Liste, geprueft beim Spawn im Daemon). CLAUDE, immer neueste Version: opus/haiku = 200k, sonnet = 1M nativ (sonnet[1m] gleichwertig), opus[1m] = 1M, fable = 1M nativ. Aeltere Versionen ueber versionierte Aliase: opus-5, opus-4.8, opus-4.7, opus-4.6 (je auch [1m]), sonnet-5(/[1m]), sonnet-4.6 (nur 200k), fable-5. ANTIGRAVITY: antigravity (agy-CLI, Pro-Abo). Mehrere 1M-Modelle gleichzeitig sind im Max-Abo moeglich (getestet 29.09.2026). GOOGLE: gemini-flash-lite/gemini-flash/gemini-pro = 1M Context, ~3-75x billiger als Claude (braucht GOOGLE_API_KEY).' },
        expertise: { type: 'string', description: 'Fachgebiet des Spezialisten (erforderlich fuer: spawn)' },
        task: { type: 'string', description: 'Aufgabe fuer den Spezialisten (erforderlich fuer: spawn)' },
        project: { type: 'string', description: 'Projekt-Name (erforderlich fuer: spawn)' },
        agent_id: { type: 'string', description: 'Optionale Agent-ID fuer Attribution und serverseitige Hook-Deduplizierung' },
        project_path: { type: 'string', description: 'Absoluter Pfad zum Projekt-Ordner. Bei REST-API OPTIONAL — wird vom Daemon aus dem Projektkontext (projects-Tabelle) anhand von project ermittelt. Nur fuer lokale MCP-Direktnutzung erforderlich.' },
        cwd: { type: 'string', description: 'Arbeitsverzeichnis (optional fuer: spawn, Standard: Projekt-Pfad)' },
        channel: { type: 'string', description: 'Channel fuer Kommunikation (optional fuer: spawn, Standard: {project}-general)' },
        allowed_tools: { type: 'array', items: { type: 'string' }, description: 'Erlaubte Tools fuer den Spezialisten (optional fuer: spawn)' },
        keep_alive: { type: 'boolean', description: '⚠️ WICHTIG: keep_alive: true setzen fuer langlaufende Spezialisten. Aktiviert (a) periodisches Wecken im Idle UND (b) Auto-Respawn bei Crash (Context-Limit, OOM). Ohne keep_alive stirbt der Wrapper mit dem Agenten — kein Comeback, manueller Spawn noetig. Standard ueber REST/Web-KI: false (nur fuer kurze One-Shot-Tasks); ueber den lokalen stdio-MCP-Server: true.' },
        effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max'], description: 'Effort-Stufe fuer claude --effort (optional fuer: spawn; bei spawn_batch je Item im specialists-Array). Weglassen = default_effort des Modells (capabilities -> supportedModels, Claude-Standard medium) — NICHT mehr die User-Einstellung. Bleibt bei Kontext-Rotation und keep_alive-Neustart gleich. Stufen je Modell: capabilities -> supportedModels[].effort_stufen. Eine Stufe, die das Modell nicht kann, wird abgelehnt (die CLI wiche sonst STILL aus: xhigh -> high bei opus-4.6/sonnet-4.6); haiku kennt keinen Effort (Fehler). Gemini/antigravity: kein Flag.' },
        message: { type: 'string', description: 'Nachricht an den Spezialisten (erforderlich fuer: wake)' },
        section: { type: 'string', enum: ['regeln', 'fehler', 'patterns'], description: 'Abschnitt der SKILL.md (legacy, optional fuer: update_skill). Alternative: file' },
        file: { type: 'string', enum: ['rules', 'errors', 'patterns', 'context'], description: 'Ziel-Datei (neu, optional fuer: update_skill). Alternative zu section (legacy).' },
        skill_action: { type: 'string', enum: ['add', 'remove'], description: 'Hinzufuegen oder entfernen (erforderlich fuer: update_skill)' },
        heartbeat_enabled: { type: 'boolean', description: 'Für heartbeat und Identitäts-Spawn: false = aus, true = an. Weglassen übernimmt die Identitätseinstellung.' },
        heartbeat_interval_ms: { type: ['number', 'null'], description: 'Für heartbeat und Identitäts-Spawn: fester Takt in Millisekunden (min. 5000), null = adaptiv. Weglassen übernimmt den gesetzten Takt.' },
        content: { type: 'string', description: 'Inhalt des Eintrags (erforderlich fuer: update_skill)' },
      },
      required: ['action'],
      allOf: [{ if: { properties: { action: { const: 'status' } }, required: ['action'] }, then: { required: ['project'] } }],
    },
  },
  // 11. docs
  {
    name: 'docs',
    description: 'Eigene Tech-Doku-Bibliothek im Projekt-Workspace verwalten: Wissens-Snippets indexieren, semantisch suchen, dateispezifische Warnungen abrufen (Wissens-Airbag). Lokale Datenbank, keine Web-Crawls, keine externen Systeme.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['add', 'search', 'get_for_file', 'get', 'update', 'delete'],
          description: 'Aktion: add (Indexieren), search (Suchen), get_for_file (Wissens-Airbag), get (Tech-Doc per ID lesen), update (Tech-Doc aktualisieren), delete (Tech-Doc loeschen)',
        },
        framework: { type: 'string', description: 'Framework/Sprache (z.B. react, python, express); bei get_for_file: optionaler Framework-Filter' },
        framework_warnungen: { type: 'boolean', description: 'get_for_file: Framework-Warnungen abrufen (Standard true)' },
        memories: { type: 'boolean', description: 'get_for_file: passende Projekt-Memories kompakt hinzufuegen (Standard false)' },
        steckbrief: { type: 'boolean', description: 'get_for_file: gespeicherten Datei-Steckbrief samt frischer Struktur hinzufuegen (Standard false)' },
        version: { type: 'string', description: 'Version (z.B. 19.0, 3.12)' },
        section: { type: 'string', description: 'Abschnitt (z.B. hooks, routing, breaking-changes)' },
        content: { type: 'string', description: 'Inhalt des Docs' },
        type: {
          type: 'string',
          enum: ['feature', 'breaking-change', 'migration', 'gotcha', 'code-example', 'best-practice', 'known-issue', 'community'],
          description: 'Chunk-Type',
        },
        category: { type: 'string', enum: ['framework', 'language'], description: 'framework oder language (Standard: framework)' },
        source: { type: 'string', enum: ['research', 'context7', 'manual'], description: 'Quelle (Standard: research)' },
        query: { type: 'string', description: 'Suchanfrage' },
        limit: { type: 'number', description: 'Max Ergebnisse (Standard: 10)' },
        scope: { type: 'string', enum: ['project', 'global', 'all'], description: 'Suchbereich: project (nur Projekt-Collection), global (nur globale), all (beide)' },
        file_path: {
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' }, minItems: 1 },
          ],
          description: 'Dateipfad (z.B. src/api.ts). Array erlaubt fuer get_for_file (Multi-File-Analyse)',
        },
        agent_id: { type: 'string', description: 'Agent-ID fuer Cutoff-Ermittlung' },
        project: { type: 'string', description: 'Projekt-Name (optional)' },
        id: { type: 'string', description: 'Tech-Doc-ID (Pflicht fuer get, update, delete; stammt aus docs search)' },
        docs: {
          type: 'array',
          description: 'Bulk-Mode fuer add: 1..50 Tech-Docs in einem Call. Jedes Item: { framework, version, section, content, type, category?, source? }. project gilt fuer alle. Best-effort.',
          minItems: 1,
          maxItems: 50,
          items: {
            type: 'object',
            properties: {
              framework: { type: 'string' },
              version: { type: 'string' },
              section: { type: 'string' },
              content: { type: 'string' },
              type: { type: 'string', enum: ['feature', 'breaking-change', 'migration', 'gotcha', 'code-example', 'best-practice', 'known-issue', 'community'] },
              category: { type: 'string', enum: ['framework', 'language'] },
              source: { type: 'string', enum: ['research', 'context7', 'manual'] },
            },
            required: ['framework', 'version', 'section', 'content', 'type'],
          },
        },
      },
      required: ['action'],
    },
  },
  // 12. admin
  {
    name: 'admin',
    description: 'Wartungs- und Statistik-Operationen der eigenen Synapse-Instanz: Index-Statistiken, Backup-Restore innerhalb der eigenen DB, Ideen-Eingang, Indexierung lokaler Mediendateien im Projekt-Verzeichnis. Wirkt nur auf die User-eigene lokale Synapse-Datenbank. Keine externen Systeme.' + JEV_ADMIN_BESCHREIBUNG,
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          // P23-T10: freier Name statt enum; unbekannt -> aehnliche Treffer (adminUnbekannteAktion).
          description: 'Admin-Aktion, freier Name (fall-admin); unbekannt -> aehnliche Treffer',
        },
        project: { type: 'string', description: 'Projekt-Name (erforderlich fuer alle Actions ausser confirm_idea)' },
        collections: { type: 'array', items: { type: 'string' }, description: 'Optional fuer migrate: Nur bestimmte Collections migrieren' },
        dry_run: { type: 'boolean', description: 'Optional fuer migrate: Nur pruefen ohne zu migrieren (Standard: false)' },
        backup_type: {
          type: 'string',
          enum: ['thoughts', 'memories', 'plans', 'proposals', 'all'],
          description: 'Optional fuer restore: Was wiederherstellen (Standard: all)',
        },
        title: { type: 'string', description: 'Erforderlich fuer save_idea: Titel der Idee' },
        description: { type: 'string', description: 'Erforderlich fuer save_idea: Beschreibung der Idee' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Optional fuer save_idea: Tags fuer die Idee' },
        idea_id: { type: 'string', description: 'Erforderlich fuer confirm_idea: ID der zu bestaetigenden Idee' },
        custom_name: { type: 'string', description: 'Optional fuer confirm_idea: Eigener Name statt des vorgeschlagenen' },
        path: { type: 'string', description: 'Erforderlich fuer index_media: Absoluter Pfad zu Datei oder Verzeichnis' },
        recursive: { type: 'boolean', description: 'Optional fuer index_media: Rekursiv durchsuchen (Standard: true)' },
        agent_id: { type: 'string', description: 'Optional fuer index_media/index_stats/detailed_stats: Agent-ID fuer Onboarding' },
        role: {
          type: 'string',
          enum: ['koordinator', 'spezialist', 'subagent', 'channelverwalter'],
          description: 'Agenten-Rolle fuer rollenspezifisches Onboarding (optional, Fallback: Erkennung ueber agent_id)',
        },
        // P15-T32: Sitzungs-Signal (neu = Spawn, fortsetzung = Handoff/Rotation), Schema aus core
        ...SITZUNG_PARAMETER,
        // P15-T33 E0.5: Jev-Steuerung (jev_status, jev_schalten, jev_kosten, jev_budget)
        ...JEV_ADMIN_PARAMETER,
        ...KONTEXTPROFIL_ADMIN_PARAMETER,
        ...ohneGrosseEnums(W1B_ADMIN_PARAMETER),
      },
      required: ['action'],
    },
  },
  // watcher-Tool entfernt aus REST-Schema (2026-05-02): der REST-Handler lehnte
  // ohnehin mit "nur via MCP" ab. Web-KIs sollen es nicht im tools/list sehen,
  // damit keine falschen Erwartungen entstehen. Daemon-Steuerung erfolgt durch
  // den User lokal via Tray oder den lokalen MCP-Server.
  // 14. code_intel
  {
    name: 'code_intel',
    description: 'Strukturierte Lese-Abfragen ueber den eigenen Code-Index des Projekts: Dateibaum, Funktionen, Variablen, Symbole, Querverweise, Suche, Dateiinhalt sowie die Ablauf-Ebene (Statements, Call-Kanten, Execution-Flow, Entrypoints). DIAGNOSE: action="health" beantwortet "was ist mit dieser Datei los" (mit file_path) bzw. "wo klemmt es ueberhaupt" (ohne file_path, je Parser) — zustaendiger Parser, Parser-Version gespeichert gegen aktuell, Symbolzahlen je Typ, Zeilenabdeckung, letzter Ausfall und Klartext-Befunde statt Flags. Read-Only auf eigene indexierte Projekt-Daten. SUCHE: action="search" hat ZWEI Modi: Default = PG-Volltext (lexikalisch); semantic:true = Qdrant-Embedding (konzeptuell). Antwort enthaelt mode-Feld. ZEILENNUMMERN: jeder Volltext-Treffer traegt matches:[{line, text}] (1-basiert, die Zeilen mit dem Suchwort, Standard 20 je Datei) plus total_matches und matches_gekappt; semantische Treffer tragen line_start/line_end. Standardweg: search -> file(file_path, from_line, to_line) um die Stelle herum — kein grep noetig. BATCH-SUCHE: action="search_batch" + queries[] (1..10) macht alle Queries semantisch in EINEM Call — Embeddings gebatched zu Google, parallel gegen Qdrant. Ideal wenn KI mehrere Discovery-Aspekte gleichzeitig abklopfen will. Damit deckt code_intel sowohl exakte als auch konzeptuelle Suche ab — das alte separate search(action:"code") wird nicht mehr gebraucht.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['tree', 'functions', 'variables', 'symbols', 'references', 'rename_preview', 'search', 'search_batch', 'file', 'statements', 'calls', 'flow', 'entrypoints', 'health'],
          description: 'Aktion: tree|functions|variables|symbols|references|rename_preview|search|search_batch|file|statements|calls|flow|entrypoints|health. rename_preview plant ein Umbenennen auf Basis der aufgeloesten Referenzen und schreibt NICHTS — es liefert ops fuer files(action:"plan").',
        },
        artefakt_id: {type:'string',description:'P22-T191: UUID oder eindeutiger Artefaktname statt Projektdatei.'},
        regex: {type:'boolean',description:'Artefakt-search: regulaerer Ausdruck.'},
        project: { type: 'string', description: 'Projekt-Name (erforderlich)' },
        agent_id: { type: 'string', description: 'Agent-ID fuer Onboarding' },
        path: { type: 'string', description: 'Verzeichnis-Pfad-Prefix zum Filtern (fuer tree und file)' },
        recursive: { type: 'boolean', description: 'Unterverzeichnisse einschliessen (Standard: true, fuer tree). false = nur Dateien direkt im Verzeichnis.' },
        depth: { type: 'number', description: 'Max. Verzeichnis-Tiefe relativ zum path (0 = nur das Verzeichnis, 1 = +1 Ebene, fuer tree)' },
        show_lines: { type: 'boolean', description: 'Zeilenzahl pro Datei anzeigen (Standard: true, fuer tree)' },
        show_counts: { type: 'boolean', description: 'Funktions-/Variablen-Counts anzeigen (Standard: true, fuer tree)' },
        show_comments: { type: ['boolean', 'integer', 'string'], description: "Kommentare unter Dateien anzeigen (Standard: false, fuer tree). true = einer je Datei, Zahl = so viele, '*' = alle bis 50. Gezeigt werden Zeilennummer und Inhalt; wird gekappt, steht das in der Ausgabe." },
        show_functions: { type: 'boolean', description: 'Funktionsnamen auflisten (Standard: false, fuer tree)' },
        show_imports: { type: 'boolean', description: 'Import-Statements auflisten (Standard: false, fuer tree)' },
        show_assets: { type: 'boolean', description: 'tree: Asset-Zeilen mit Marker zeigen (Standard true)' },
        schatten: { type: 'string', description: "Offener plan_id oder 'alle': Ghost-Overlay für file/functions/symbols/references/search/statements/calls. Alle Pläne getrennt; keine semantische Suche." },
        typen: { type: 'boolean', description: 'typen:true prüft unterstützte Dateien aus PG auch ohne Schatten; mit schatten automatisch typbefunde (typen:false aus), TS und JS bei checkJs. Fehlende externe Typen: vollstaendig:false.' },
        stand_nach_op: { type: 'integer', minimum: 0, description: 'Optionaler Zwischenstand nach diesem 0-basierten Op-Index.' },
        show_ghosts: { type: 'boolean', description: 'tree: Ghost-Dateien [g]/[g~] und neue Ordner [g] mit plan_id. Standard false, bisherige Index-Zählwerte unverändert.' },
        file_path: { type: 'string', description: 'Datei-Pfad-Filter (LIKE-Pattern) fuer functions/variables/symbols/file/statements/calls/entrypoints — UND seit 08.08.2026 auch fuer search: dort im Volltext-Modus als LIKE-Teilpfad, mit semantic:true dagegen als VOLLSTAENDIGER Pfad, weil Qdrant keinen Teilstring-Vergleich kennt. Vorher wurde der Parameter bei search still verworfen und die Suche lieferte Treffer aus dem ganzen Projekt.' },
        name: { type: 'string', description: 'Symbol-Name-Filter (fuer functions/variables/symbols/references)' },
        value_contains: { type: 'string', description: "Sucht im INHALT des Symbols statt im Namen (fuer symbols). PFLICHT fuer Kommentare, Strings und TODOs: die tragen name=NULL, ein name-Filter findet dort nie etwas. Beispiel: symbol_type='comment' + value_contains='@SYN-'. Jeder Treffer traegt match_line (echte Zeile des Treffers; bei mehrzeiligen Kommentarbloecken NICHT line_start) und match_lines." },
        new_name: { type: 'string', description: "Nur fuer rename_preview: der neue Name. Liefert eine Vorschau samt fertiger ops fuer files(action:'plan') — geschrieben wird hier NICHTS." },
        include_name_matches: { type: 'boolean', description: 'Nur fuer references: mischt die aussortierten Namensgleichen zurueck in references (Standard false). Sie stehen ohnehin immer unter name_matches.' },
        comment_contains: { type: 'string', description: "Macht den Baum zur Suche (fuer tree): gelistet werden NUR Dateien mit Treffer, je Treffer die echte Zeilennummer und der Inhalt dieser Zeile, in der Fusszeile Datei- und Trefferzahl. Ohne show_comments gilt '*' (bis 50 je Datei). Beispiel: comment_contains='@SYN-' listet alle Marken mit Datei und Zeile." },
        comment_chars: { type: 'integer', description: 'Anzeigelaenge je Kommentarzeile in Zeichen (fuer tree, Standard 100).' },
        comment_from: { type: 'integer', description: 'Startpunkt im Kommentartext (fuer tree, Standard 0). Mit comment_chars ein Fenster: comment_from=5 + comment_chars=20 zeigt Zeichen 5 bis 24. Ein Ausschnitt bekommt eine Ellipse.' },
        comment_skip: { type: 'integer', description: 'Die ersten N Kommentare je Datei ueberspringen (fuer tree, Standard 0). Blaetterfunktion: comment_skip=9 + show_comments=6 liefert Kommentar 10 bis 15.' },
        exported_only: { type: 'boolean', description: 'Nur exportierte Funktionen zurueckgeben (fuer functions)' },
        with_values: { type: 'boolean', description: 'Wert-Spalte einschliessen (fuer variables)' },
        symbol_type: {
          type: 'string',
          enum: ['function', 'variable', 'string', 'comment', 'import', 'export', 'class', 'interface', 'enum', 'const_object', 'todo', 'route', 'sql_query', 'table', 'column', 'index', 'view', 'trigger', 'constraint', 'field'],
          description: "Symbol-Typ fuer symbols-Action. 'field' = Interface-/Type-Alias-/Klassen-Feld (TypeScript/JavaScript), parent_symbol = Container; references auf ein Feld liefert nur Zugriffe in DERSELBEN Datei (obj.x, { x }, const { x } =). 'string' enthaelt auch Literale ueber 64 Zeichen (name NULL, Laenge in params) — suchen mit value_contains.",
        },
        query: { type: 'string', description: 'Suchbegriff fuer search-Action' },
        match_limit: { type: 'number', description: 'search (Volltext): max. Trefferzeilen je Datei in matches (Standard 20, max 1000, 0 = nur total_matches zaehlen). Case-insensitive; bei mehreren Woertern stehen Zeilen mit ALLEN Woertern zuerst, jede Zeile nennt ihre words.' },
        match_skip: { type: 'number', description: 'search (Volltext): die ersten N Trefferzeilen je Datei ueberspringen (Standard 0). Blaettern: matches_gekappt:true -> match_skip um match_limit erhoehen.' },
        semantic: { type: 'boolean', description: 'search: true = Qdrant-Embedding-Suche (konzeptuell/fuzzy). Default false = PG-Volltext (lexikalisch/exakt).' },
        queries: { type: 'array', items: { type: 'string' }, description: 'search_batch: 1..10 semantische Queries in EINEM Call. Embeddings werden gebatched an Google → spart N-1 API-Roundtrips. Antwort enthaelt results[] mit {query, count, hits}.' },
        limit_per_query: { type: 'number', description: 'search_batch: Max Hits pro Query (Default 5)' },
        file_type: { type: 'string', description: 'Dateityp-Filter fuer search-Action (z.B. "ts", "js")' },
        limit: { type: 'number', description: 'Max. Ergebnisse (search: Standard 20; entrypoints: Standard 200; calls/references: Standard 200, 0 = unbegrenzt — Antwort traegt total und gekappt)' },
        include_declarations: { type: 'boolean', description: 'entrypoints: auch reine Deklarations-/Re-Export-Statements und SQL-Dateien liefern (Standard: false = nur echte Seiteneffekte)' },
        from_line: { type: 'number', description: 'file: Start-Zeile (1-basiert, Standard: 1)' },
        to_line: { type: 'number', description: 'file: End-Zeile inklusiv (Standard: letzte Zeile). Auto-Reduce bei > 80k Zeichen.' },
        truncate_long_lines: { type: 'number', description: 'file: Zeilen laenger als N Zeichen kuerzen + Marker. 0 = aus (Standard).' },
        scope: { type: 'string', description: 'Scope-Name-Filter fuer statements/flow (z.B. Funktionsname). Ohne scope bei flow: Top-Level-Ausfuehrung der Datei.' },
        callee: { type: 'string', description: 'callee_name-Filter fuer calls-Action (aufgerufener Funktions-/Methodenname).' },
        top_level_only: { type: 'boolean', description: 'Nur Top-Level-Statements zurueckgeben (fuer statements).' },
        // P13-T34/A16: nur action file auf ein Asset; Spiegel: mcp-server consolidated/code-intel.ts.
        ...ANSICHT_SCHEMA_PROPERTIES,
      },
      required: ['action', 'project'],
    },
  },

  // 14b. asset_intel — Definition aus core (P4-T70), keine eigene Kopie des Schemas.
  // FLACHE KOPIE, weil die OUTPUT_EXTRAS-Schleife unten description und outputSchema AM OBJEKT
  // setzt: ohne Kopie veraenderte sie die core-Konstante, die die stdio-Strecke ausliefert.
  { ...ASSET_INTEL_DEFINITION },
  // P18-T19/RV9: nur additive neue Definition; Legacy-Verträge bleiben gleich.
  { ...REVERSE_DEFINITION },
  { ...HEX_DEFINITION },

  // 15. files
  {
    name: 'files',
    description: 'Datei-CRUD im eigenen Projekt-Verzeichnis. Optional task_id (UUID oder P<n>-T<m>) verknuepft Schreibversionen und filtert history/versions. Pfade sind relativ zum Projekt-Root: ".." innerhalb des Projekts wird aufgeloest, Backslash gilt als Trenner; abgelehnt werden Ausbruch ueber den Root, absolute Pfade (auch unter dem Root) und Steuerzeichen (error pfad_ungueltig) sowie Schreiben auf gesperrte Pfade wie .synapse/, .env, node_modules/ (error pfad_gesperrt; Lesen und Loeschen bleiben moeglich). FileWatcher synchronisiert die Aenderungen automatisch. ENTSCHEIDUNGS-MATRIX (Write-Ops): (1) Datei darf NICHT existieren → action="create" (ohne upsert). (2) Datei wurde gelesen, gezielt modifizieren → action="update" mit anchor_text/anchor_contains und optional anchor_text/anchor_contains aus dem gelesenen Snapshot (Drift-Schutz: Anker ist optional, ohne Anker wird direkt geschrieben; Mismatch = Fehler ohne Schreiben; PFLICHT ist der Anker nur bei update-Ops in plan/files_batch). (3) Datei generieren/regenerieren ohne Pre-Read (Templates, Migrations, Codegen) → action="create" mit upsert:true (akzeptierst Drift-Risiko bewusst). (4) Punktuelle Aenderung statt Komplett-Rewrite → search_replace / replace_lines / insert_after / delete_lines. Multi-File Plan/Commit (action="plan"+"commit") fuer atomare Edits ueber mehrere Dateien mit Hash-Konflikt-Erkennung; auto_commit:true wechselt bei Multi-File auf per-File-Atomicity. restore_batch rollt komplette Plan-Sets zurueck. Erweiterte Optionen: agent_note, feature_tag/parent_version_id/git_commit_sha (Versions-Anreicherung). Keine freien absoluten Pfade, keine externen Systeme.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['create', 'update', 'delete', 'move', 'copy', 'read', 'replace_lines', 'insert_after', 'delete_lines', 'search_replace', 'search_replace_batch', 'versions', 'get_version', 'restore', 'restore_batch', 'plan', 'commit', 'cancel', 'plan_status', 'history', 'reservation_add', 'reservation_release', 'reservation_update', 'reservation_list', 'coedit_add', 'coedit_ready', 'coedit_no_changes', 'shared_plan_status', 'plan_update', 'task_zuordnen'],
          description: 'Datei-Aktion. versions/get_version/restore/restore_batch arbeiten auf der Versionshistorie. plan/commit/cancel/plan_status/plan_update implementieren atomare Multi-File-Edits ueber mehrere Dateien. history listet Aenderungen mit Begruendung (Crash-Recovery) — agent_id wirkt dort als EXAKTER Filter, fuer die volle Projekt-History weglassen.',
        },
        project: { type: 'string', description: 'Projekt-Name' },
        artefakt_id: {type:'string',description:'P22-T191: UUID oder eindeutiger Artefaktname statt file_path.'},
        from_column: {type:'number',description:'Artefakt-read: Spaltencursor.'},
        expected_revision: {type:'number',description:'Artefakt-Schreiben: erwartete Revision.'},
        ohne_task: { type: 'boolean', description: 'history/versions: nur Versionen ohne task_id; since/seit begrenzt Altbestand. Kein Backfill.' },
        seit: { type: 'string', description: 'history/versions: Alias fuer since (ISO-Zeitpunkt/Datum).' },
        version_ids: { type: 'array', items: { type: 'string' }, description: 'task_zuordnen: Versions-IDs, alternativ batch_id oder plan_id.' },
        ueberschreiben: { type: 'boolean', description: 'task_zuordnen: vorhandene Zuordnung nur mit true und grund ersetzen.' },
        grund: { type: 'string', description: 'Audit-Begruendung; Pflicht beim Ueberschreiben.' },
        task_id: { type: 'string', description: 'Optional: Task-UUID oder Kurz-ID P<n>-T<m>; plan gilt fuer alle Ops, ops[].task_id ueberschreibt.' },
        file_path: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' }, minItems: 1 }], description: 'Projekt-relativer Pfad. Array nur fuer reservation_add/release/list; bestehende Datei-Actions erwarten weiter einen String. Alias: reservation_add/release/list nehmen auch files, coedit_no_changes nimmt file_path statt files; beide gesetzt und verschieden -> Fehler.' },
        release_paths: { type: 'array', items: { type: 'string' }, description: 'reservation_update: explizit freizugebende Pfade.' },
        keep_paths: { type: 'array', items: { type: 'string' }, description: 'reservation_update: explizit beizubehaltende Pfade.' },
        add_paths: { type: 'array', items: { type: 'string' }, description: 'reservation_update: neu hinzuzunehmende Pfade.' },
        expires_at: { type: 'string', description: 'reservation_add/update: optionaler ISO-Ablaufzeitpunkt; Default skaliert mit 20 Minuten je Beteiligtem (max. 120); BASE=0 aktiviert Legacy 5 Minuten.' },
        reservation_agent_id: { type: 'string', description: 'reservation_list: optionaler Besitzer-Filter. agent_id bleibt Attribution des aufrufenden Agenten.' },
        include_released: { type: 'boolean', description: 'reservation_list: auch bereits freigegebene Zeilen anzeigen (Default false).' },

        content: { type: 'string', description: 'Dateiinhalt. PFLICHT fuer create/update/replace_lines/insert_after.' },
        new_path: { type: 'string', description: 'Neuer Pfad (fuer move, copy)' },
        line_start: { type: 'number', description: 'Start-Zeile (fuer replace_lines, delete_lines)' },
        line_end: { type: 'number', description: 'End-Zeile (fuer replace_lines, delete_lines)' },
        after_line: { type: 'number', description: 'Nach dieser Zeile einfuegen (fuer insert_after)' },
        search: { type: 'string', description: 'Suchtext (fuer search_replace)' },
        replace: { type: 'string', description: 'Ersetzungstext (fuer search_replace)' },
        replace_all: { type: 'boolean', description: 'Fuer search_replace: alle Vorkommen ersetzen (Default false). Ohne replace_all muss search GENAU EINMAL vorkommen, sonst wird nichts geschrieben (Fehler nennt Trefferzahl und Zeilen).' },
        regex: { type: 'boolean', description: 'P6-T54 search_replace: search ist ein regulaerer Ausdruck (Zeitlimit, Ersatz mit $1/$<name>/$&); ohne regex woertlich.' },
        flags: { type: 'string', description: 'P6-T54 Regex-Flags i, m, s, u, y (g setzt files selbst).' },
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
        anchor_text: { type: 'string', description: 'update (oberste Ebene): OPTIONALER Drift-Schutz — Text, der im AKTUELLEN Dateiinhalt vorkommen muss (getrimmter Substring). Mismatch -> Fehler anchor_mismatch, es wird nichts geschrieben. Ohne Anker wird wie bisher direkt geschrieben. PFLICHT ist der Anker nur bei update-Ops in plan/files_batch (ops[].anchor_text).' },
        anchor_contains: { type: 'string', description: 'update (oberste Ebene): OPTIONAL, wie anchor_text, aber Substring exakt wie angegeben. Mismatch -> Fehler anchor_mismatch, kein Schreiben.' },
        ...REF_VERGLEICH_PARAMETER,
        from_line: { type: 'number', description: 'read: Start-Zeile (1-basiert, Standard: 1)' },
        to_line: { type: 'number', description: 'read: End-Zeile inklusiv (Standard: letzte Zeile). Auto-Reduce bei > 80k Zeichen.' },
        truncate_long_lines: { type: 'number', description: 'read: Zeilen laenger als N Zeichen kuerzen + Marker. 0 = aus (Standard).' },
        version_id: { type: 'string', description: 'Versions-ID (BIGSERIAL als String). Pflicht fuer get_version/restore. Bei history (): zeigt Korrektur-Chain ab dieser Version (rekursiv via parent_version_id).' },
        batch_id: { type: 'string', description: 'Batch-ID (fuer restore_batch — rollt alle Files einer Multi-File-Batch zurueck).' },
        vorschau: { type: 'boolean', description: 'restore_batch: true = nur Vorschau, schreibt NICHTS. Je Datei batch_diff (was der Batch geaendert hat) und rueckgaengig (was restore_batch jetzt aendern wuerde), als Unified-Diff.' },
        plan_id: { type: 'string', description: 'Plan-ID (fuer commit, cancel, plan_status, plan_update). String wegen BIGSERIAL.' },
        ansicht: { type: 'string', enum: ['uebersicht', 'befunde'], description: 'Optional fuer plan_status/shared_plan_status: kompakte Op-Metadaten ohne Dateiinhalt oder Unified-Diff; befunde filtert auf Fehler und gespeicherte Befunde.' },
        op_indices: { type: 'array', items: { type: 'number' }, description: 'plan_status: mehrere Ops VOLLSTAENDIG liefern (auch als JSON-String "[0,1]" oder "0,1") (alle Felder ungekuerzt, agent_id, Status, Unified-Diff der Op im Gesamtbild des Plans). from_line/to_line schneiden ein Fenster aus content.' },
        op_index: { type: 'number', description: 'coedit_add: coedit_source_op_index der zurueckgestellten Op, die ops[0] ersetzt und beitraegt (z. B. nach contribution_failed). plan_status: Index einer Op, die VOLLSTAENDIG geliefert wird (alle Felder ungekuerzt, agent_id, Status, Unified-Diff der Op im Gesamtbild des Plans, anwendbar:false wenn nicht anwendbar). plan_update: Index der zu ersetzenden Op (0-basiert); ops[] (1..n) ersetzt genau diese. Ohne op_index haengt ops[] an (nichts wird entfernt); ersetzen_alle:true ersetzt alle eigenen Ops. Antwort: ops_vorher, ops_nachher, entfernt.' },
        anhaengen: { type: 'boolean', description: 'plan_update ohne op_index: anhaengen ist der Standard (nur zur Klarheit).' },
        ersetzen_alle: { type: 'boolean', description: 'plan_update ohne op_index: ausdruecklich ALLE eigenen Ops durch ops[] ersetzen.' },
        agent_id: { type: 'string', description: 'Optional: Audit-Agent fuer file_versions. Bei Web-KI-Calls ohne Wrapper wird agent_id aus User-Agent/X-Openai-Session abgeleitet (z.B. "gpt-<8charsessionid>"). DARF weggelassen oder leer sein — Server ergaenzt automatisch. AUSNAHME action=history: dort wirkt agent_id als EXAKTER Read-Filter — fuer die volle Projekt-History weglassen!' },
        agent_filter: { type: 'string', description: 'Nur fuer history: expliziter exakter Agent-Filter (bevorzugt gegenueber agent_id-als-Filter)' },
        ops: {
          type: 'array',
          description: 'Multi-File Edit-Plan: 1..10.000 Operationen (praktisch unbegrenzt) ueber mehrere Dateien. Aktionen: create, update, search_replace, search_replace_batch, replace_lines, insert_after, delete_lines, delete (ganze Datei), move (-> new_path), copy (-> new_path).',
          minItems: 1,
          maxItems: 10000,
          items: {
            type: 'object',
            properties: {
              file_path: { type: 'string' },
              action: { type: 'string', enum: ['create', 'update', 'search_replace', 'search_replace_batch', 'replace_lines', 'insert_after', 'delete_lines', 'delete', 'move', 'copy'] },
              new_path: { type: 'string' },
              reason: { type: 'string' },
              task_id: { type: 'string', description: 'Optionale Task-UUID oder Kurz-ID P<n>-T<m>; ueberschreibt Task auf Plan-Ebene.' },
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
              shift_mode: { type: 'string', enum: ['auto', 'absolute'], description: 'Default "auto" = line-Ops auf gleicher Datei werden reverse-order appliziert (User gibt Zeilen aus Pre-Plan-Snapshot an). "absolute" = Op wird in Plan-Reihenfolge mit den angegebenen Zeilen auf den aktuellen Buffer-Stand bezogen.' },
              anchor_text: { type: 'string', description: 'Pre-flight Drift-Verifikation. Bei update: PFLICHT (anchor_text ODER anchor_contains) — Substring des aktuellen Datei-Inhalts. Bei line-Ops: Zielzeile muss diesen Text enthalten (.trim()-vergleich). Mismatch -> harter Error, KEINE Mutation.' },
              anchor_contains: { type: 'string', description: 'Wie anchor_text. Bei update: PFLICHT-Alternative zu anchor_text. Bei line-Ops: Substring-Match auf der Ziel-Zeile.' },
              upsert: { type: 'boolean', description: '(optional, nur fuer action="create"): wenn true und die Datei existiert bereits, wird der content als update ueberschrieben statt zu failen. Default false — bewusst opt-in damit KI nicht versehentlich existierende Files killt.' },
              gruppe: { type: 'string', description: '(optional, P22-T199, nur bei Schalter coedit_ohne_gate EIN wirksam): zusammengehoerige eigene Ops; eine Gruppe wird nur vollstaendig und gueltig committet und haelt nur sich selbst zurueck. Ohne gruppe ist jede Op eigenstaendig.' },
            },
            required: ['file_path', 'action'],
          },
        },
        open_for_coedit: { type: 'boolean', description: 'Optional fuer plan: ob der konkrete waiting_agent per coedit_add beitragen darf (default true). false lehnt coedit_add mutationsfrei ab.' },
        wait_token: { type: 'string', description: 'Opaquer CE-2-Wait-Token fuer shared_plan_status; optional fuer coedit_add (genau diesen Wait verwenden).' },
        wait_seconds: { type: 'number', description: 'plan_status/shared_plan_status: Long-Poll bis max. 50 s — der Server wartet, bis sich Status/Zielplan/Wait-Stand aendern (Antwort: changed, waited_seconds). commit: wartet der gemeinsame Plan auf aktive, noch nicht bereite Beitragende (status waiting_for_contributors, kein Fehler), haelt der Server bis max. 50 s und schreibt, sobald alle ready/no_changes sind oder inaktiv werden.' },
        wait_sync: { type: 'boolean', description: 'Optional fuer commit: nach dem Commit bis SYNAPSE_COMMIT_WAIT_SYNC_MAX_SECONDS (Default 5, max. 30) auf den Datei-Hash auf dem verbundenen lokalen Daemon warten. Ohne Daemon bleibt auf_platte unbekannt.' },
        files: { type: 'array', items: { type: 'string' }, description: 'coedit_no_changes: konkrete gemeinsame Dateien ohne eigenen Beitrag.' },
        zurueckziehen: { type: 'boolean', description: 'coedit_no_changes (P22-T218): hast du auf den Dateien schon eigene Ops im Zielplan, zieht true sie zurueck wie cancel als Beitragender (nur eigene Ops, fremde bleiben, dein Wait schliesst). Ohne: Fehler eigene_ops_vorhanden mit op_indexe und fertigem Aufruf.' },
        auto_commit: { type: 'boolean', description: '(optional fuer plan): wenn true, wird direkt nach plan() automatisch commit() aufgerufen — spart einen Tool-Call wenn kein User-Review vor commit gewuenscht. Versionierung bleibt aktiv (file_versions + batch_id), Rollback via restore_batch jederzeit moeglich.' },
        agent_note: { type: 'string', description: '(optional fuer plan/commit): KI-eigene Beobachtungen/Analyse zum Batch (zusaetzlich zum reason des Users). Wird in alle file_versions dieser Batch geschrieben. Empfohlen ab ≥3 Ops oder Multi-File Batches.' },
        reason: { type: 'string', description: 'Optionale Begruendung — landet in file_versions.reason und ist via "history"-Action abrufbar. Fuer Crash-Recovery nuetzlich.' },
        since: { type: 'string', description: 'history: ISO-Timestamp ab dem Eintraege gelistet werden.' },
        limit: { type: 'number', description: 'versions: Max Eintraege (Standard 50, Max 500).' },
        feature_tag: { type: 'string', description: 'Logischer Feature-Group-Tag (z.B. "idea-thought-task-link"). Wird in file_versions.feature_tag gespeichert. history(feature_tag=...) filtert danach.' },
        parent_version_id: { type: 'string', description: 'Referenziert vorherige Version, die dieses Edit korrigiert/ersetzt. BIGINT als String. Erlaubt Korrektur-Chain-Tracking.' },
        git_commit_sha: { type: 'string', description: 'Optionaler Git-Commit-SHA, der diese Aenderung im File-System repraesentiert.' },
        befunde_quittieren: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, grund: { type: 'string' } }, required: ['id', 'grund'] }, description: 'commit: Pruefbefunde des Plans quittieren [{id, grund}] (id aus pruefung.befunde bzw. blockierende). Grund mind. 5 Zeichen, landet in file_versions.agent_note. Syntaxbefunde NUR bei absichtlich fehlerhaftem Inhalt (Test-Fixture, Negativbeispiel). Ohne Quittierung sperrt ein offener error-Befund an einer Op den commit (error pruef_befunde).' },
        quittieren: { type: 'string', description: 'Einzelschreibweg (create/update/search_replace/replace_lines/insert_after/delete_lines): Syntaxbefund quittieren - NUR bei absichtlich fehlerhaftem Inhalt (Test-Fixture, Negativbeispiel). Pflichtgrund (mind. 5 Zeichen), landet in file_versions.reason. Ohne quittieren lehnt ein Syntaxfehler in geaenderten Zeilen das Schreiben ab.' },
      },
      required: ['action', 'project'],
    },
  },
  // 15b. files_batch — alias for files Multi-File-Plan/Commit (OpenAI-Cache-Buster)
  {
    name: 'files_batch',
    description: 'Optional task_id (UUID oder P<n>-T<m>) verknuepft Versionen; ops[].task_id hat Vorrang. Atomare Multi-File-Edits ueber mehrere Dateien (Plan-Phase Trockenlauf, dann Commit alle gemeinsam). Identische Implementierung wie files-Tool, aber als eigenes Tool exponiert weil manche MCP-Clients (z.B. ChatGPT) die action-Enum vom files-Tool aggressiv cachen und neue Werte (plan/commit/cancel) nicht erkennen. Nutze dieses Tool wenn files(action: "plan") nicht mehr klappt. Erweiterte Optionen: auto_commit:true (plan+commit in einem Call), agent_note (KI-Beobachtungen pro Batch), ops[].anchor_text/anchor_contains (Pre-flight Drift-Schutz auf der Ziel-Zeile), feature_tag/parent_version_id/git_commit_sha (Versions-Anreicherung + history-Filter).',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['plan', 'commit', 'cancel', 'plan_status', 'history', 'restore', 'restore_batch', 'reservation_add', 'reservation_release', 'reservation_update', 'reservation_list', 'coedit_add', 'coedit_ready', 'coedit_no_changes', 'shared_plan_status', 'plan_update', 'task_zuordnen'],
          description: 'plan: Trockenlauf, gibt plan_id zurueck; scheitert eine Op, entsteht trotzdem ein neuer offener Plan (plan_id + failed_ops), korrigierbar per plan_update (ersetzt op_index bzw. alle Ops, neue plan_id, alter Plan verworfen). Offene Plaene laufen nach files_plan_stunden (Standard 48 h) ohne Aktivitaet ab (expired). commit: Legacy-Plan unveraendert; Co-Edit-Plan atomar gaten, validieren und gemeinsam committen oder terminal conflict. cancel: open/conflict verwerfen. plan_status: Plan-Details. history: Aenderungs-Log. restore/restore_batch: Versionierungs-Rollback.',
        },
        project: { type: 'string', description: 'Projekt-Name' },
        artefakt_id: {type:'string',description:'P22-T191: UUID oder eindeutiger Artefaktname statt file_path.'},
        from_column: {type:'number',description:'Artefakt-read: Spaltencursor.'},
        expected_revision: {type:'number',description:'Artefakt-Schreiben: erwartete Revision.'},
        ohne_task: { type: 'boolean', description: 'history/versions: nur Versionen ohne task_id; since/seit begrenzt Altbestand. Kein Backfill.' },
        seit: { type: 'string', description: 'history/versions: Alias fuer since (ISO-Zeitpunkt/Datum).' },
        version_ids: { type: 'array', items: { type: 'string' }, description: 'task_zuordnen: Versions-IDs, alternativ batch_id oder plan_id.' },
        ueberschreiben: { type: 'boolean', description: 'task_zuordnen: vorhandene Zuordnung nur mit true und grund ersetzen.' },
        grund: { type: 'string', description: 'Audit-Begruendung; Pflicht beim Ueberschreiben.' },
        task_id: { type: 'string', description: 'Optionale Task-UUID oder P<n>-T<m>; Schreibversionen verknuepfen, history filtern.' },
        ops: {
          description: 'Multi-File Edit-Plan (1..10.000 Operationen, praktisch unbegrenzt). Jede Op: { file_path, action, ...op-spezifische Felder }. Aktionen: create, update, search_replace, search_replace_batch, replace_lines (line_start/line_end/content), insert_after (after_line/content), delete_lines (line_start/line_end), delete (ganze Datei), move (file_path -> new_path), copy (file_path -> new_path). Multi-Op-auf-gleicher-Datei: per Default shift_mode="auto" → line-Ops werden reverse-order appliziert; ueberlappende Ranges sind ein harter Error vor jeder Mutation.',
          type: 'array',
          minItems: 1,
          maxItems: 10000,
          items: {
            type: 'object',
            properties: {
              file_path: { type: 'string' },
              action: { type: 'string', enum: ['create', 'update', 'search_replace', 'search_replace_batch', 'replace_lines', 'insert_after', 'delete_lines', 'delete', 'move', 'copy'] },
              content: { type: 'string' },
              search: { type: 'string' },
              replace: { type: 'string' },
              replace_all: { type: 'boolean' },
              line_start: { type: 'number' },
              line_end: { type: 'number' },
              after_line: { type: 'number' },
              shift_mode: { type: 'string', enum: ['auto', 'absolute'], description: 'Default "auto" = line-Ops auf gleicher Datei werden reverse-order appliziert (User gibt Zeilen aus Pre-Plan-Snapshot an). "absolute" = Op wird in Plan-Reihenfolge mit den angegebenen Zeilen auf den aktuellen Buffer-Stand bezogen.' },
              anchor_text: { type: 'string', description: '(optional): Pre-flight Verifikation — pruefe dass die Ziel-Zeile (line_start fuer replace/delete, after_line fuer insert) exakt diesen Text enthaelt (.trim()-vergleich). Mismatch -> harter Error, KEINE Mutation.' },
              anchor_contains: { type: 'string', description: '(optional): Wie anchor_text, aber Substring-Match statt Exact.' },
              upsert: { type: 'boolean', description: '(optional, nur fuer action="create"): wenn true und die Datei existiert bereits, wird der content als update ueberschrieben statt zu failen. Default false — bewusst opt-in damit KI nicht versehentlich existierende Files killt.' },
              gruppe: { type: 'string', description: '(optional, P22-T199, nur bei Schalter coedit_ohne_gate EIN wirksam): zusammengehoerige eigene Ops; eine Gruppe wird nur vollstaendig und gueltig committet und haelt nur sich selbst zurueck. Ohne gruppe ist jede Op eigenstaendig.' },
              new_path: { type: 'string' },
              reason: { type: 'string' },
              task_id: { type: 'string', description: 'Optionale Task-Referenz, hat Vorrang vor task_id am Plan.' },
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
            },
            required: ['file_path', 'action'],
          },
        },
        plan_id: { type: 'string', description: 'Pflicht fuer commit, cancel, plan_status, plan_update' },
        op_indices: { type: 'array', items: { type: 'number' }, description: 'plan_status: mehrere Ops VOLLSTAENDIG liefern (auch als JSON-String "[0,1]" oder "0,1") (alle Felder ungekuerzt, agent_id, Status, Unified-Diff der Op im Gesamtbild des Plans). from_line/to_line schneiden ein Fenster aus content.' },
        op_index: { type: 'number', description: 'coedit_add: coedit_source_op_index der zurueckgestellten Op, die ops[0] ersetzt und beitraegt (z. B. nach contribution_failed). plan_status: Index einer Op, die VOLLSTAENDIG geliefert wird (alle Felder ungekuerzt, agent_id, Status, Unified-Diff der Op im Gesamtbild des Plans, anwendbar:false wenn nicht anwendbar). plan_update: Index der zu ersetzenden Op (0-basiert); ops[] (1..n) ersetzt genau diese. Ohne op_index haengt ops[] an (nichts wird entfernt); ersetzen_alle:true ersetzt alle eigenen Ops. Antwort: ops_vorher, ops_nachher, entfernt.' },
        anhaengen: { type: 'boolean', description: 'plan_update ohne op_index: anhaengen ist der Standard (nur zur Klarheit).' },
        ersetzen_alle: { type: 'boolean', description: 'plan_update ohne op_index: ausdruecklich ALLE eigenen Ops durch ops[] ersetzen.' },
        from_line: { type: 'number', description: 'plan_status (mit op_index/op_indices): erste Zeile (1-basiert) des ungekuerzten content-Fensters. Ohne Angabe: ab Zeile 1.' },
        to_line: { type: 'number', description: 'plan_status (mit op_index/op_indices): letzte Zeile (inklusiv) des ungekuerzten content-Fensters. Ohne Angabe: bis zum Ende.' },
        version_id: { type: 'string', description: 'Pflicht fuer restore' },
        batch_id: { type: 'string', description: 'Pflicht fuer restore_batch' },
        vorschau: { type: 'boolean', description: 'restore_batch: true = nur Vorschau (Diff je Datei), schreibt nichts.' },
        agent_id: { type: 'string', description: 'Optionale Agent-ID (Audit-Trail). AUSNAHME action=history: wirkt als exakter Read-Filter — fuer volle Projekt-History weglassen.' },
        agent_filter: { type: 'string', description: 'Expliziter Agent-Filter fuer history oder reservation_list.' },
        release_paths: { type: 'array', items: { type: 'string' }, description: 'reservation_update: explizit freizugebende Pfade.' },
        keep_paths: { type: 'array', items: { type: 'string' }, description: 'reservation_update: explizit beizubehaltende Pfade.' },
        add_paths: { type: 'array', items: { type: 'string' }, description: 'reservation_update: neu hinzuzunehmende Pfade.' },
        expires_at: { type: 'string', description: 'reservation_add/update: optionaler ISO-Ablaufzeitpunkt; Default skaliert mit 20 Minuten je Beteiligtem (max. 120); BASE=0 aktiviert Legacy 5 Minuten.' },
        reservation_agent_id: { type: 'string', description: 'reservation_list: optionaler Besitzer-Filter. agent_id bleibt Attribution des aufrufenden Agenten.' },
        include_released: { type: 'boolean', description: 'reservation_list: auch bereits freigegebene Zeilen anzeigen (Default false).' },
        open_for_coedit: { type: 'boolean', description: 'plan: ob der konkrete waiting_agent Co-Edit-Ops beitragen darf (default true)' },
        wait_token: { type: 'string', description: 'Opaquer CE-2-Wait-Token fuer shared_plan_status; optional fuer coedit_add (genau diesen Wait verwenden).' },
        wait_seconds: { type: 'number', description: 'plan_status/shared_plan_status: Long-Poll bis max. 50 s — der Server wartet, bis sich Status/Zielplan/Wait-Stand aendern (Antwort: changed, waited_seconds). commit: wartet der gemeinsame Plan auf aktive, noch nicht bereite Beitragende (status waiting_for_contributors, kein Fehler), haelt der Server bis max. 50 s und schreibt, sobald alle ready/no_changes sind oder inaktiv werden.' },
        wait_sync: { type: 'boolean', description: 'Optional fuer commit: nach dem Commit bis SYNAPSE_COMMIT_WAIT_SYNC_MAX_SECONDS (Default 5, max. 30) auf den Datei-Hash auf dem verbundenen lokalen Daemon warten. Ohne Daemon bleibt auf_platte unbekannt.' },
        files: { type: 'array', items: { type: 'string' }, description: 'coedit_no_changes: konkrete gemeinsame Dateien ohne eigenen Beitrag.' },
        zurueckziehen: { type: 'boolean', description: 'coedit_no_changes (P22-T218): hast du auf den Dateien schon eigene Ops im Zielplan, zieht true sie zurueck wie cancel als Beitragender (nur eigene Ops, fremde bleiben, dein Wait schliesst). Ohne: Fehler eigene_ops_vorhanden mit op_indexe und fertigem Aufruf.' },
        auto_commit: { type: 'boolean', description: 'plan + commit in einem Call (default false). Versionierung bleibt aktiv.' },
        befunde_quittieren: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, grund: { type: 'string' } }, required: ['id', 'grund'] }, description: 'commit: Pruefbefunde quittieren [{id, grund}]; Syntax nur bei absichtlich fehlerhaftem Inhalt.' },
        agent_note: { type: 'string', description: '(optional): KI-eigene Beobachtungen pro Batch (zusaetzlich zum User-reason).' },
        reason: { type: 'string', description: 'Optional fuer Audit-Trail (file_versions.reason)' },
        since: { type: 'string', description: 'history: ISO-Timestamp ab dem Eintraege gelistet werden' },
        file_path: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' }, minItems: 1 }], description: 'history: String-Filter; reservation_add/release/list: String oder Array (Alias files); coedit_no_changes: Alias zu files.' },
        limit: { type: 'number', description: 'history: Max Eintraege (Standard 50)' },
        feature_tag: { type: 'string', description: 'Logischer Feature-Group-Tag (z.B. "idea-thought-task-link"). history(feature_tag=...) filtert danach.' },
        parent_version_id: { type: 'string', description: 'Referenziert vorherige Version. BIGINT als String.' },
        git_commit_sha: { type: 'string', description: 'Optionaler Git-Commit-SHA.' },
      },
      required: ['action', 'project'],
    },
  },
  // 16. shell
  {
    name: 'shell',
    description: 'Shell-Kommando im Projekt-Verzeichnis ausfuehren. AUTO-ROUTING (Default): laeuft ein lokaler FileWatcher-Daemon (frischer Heartbeat <30s) → Job geht via shell-queue an den Daemon (echtes FS, native Tools, git/sudo/GPU verfuegbar). Ohne aktiven Daemon → Fehler kein_pc_daemon (KEIN automatischer Workspace-Start). Antwort enthaelt executed_via: "local"|"workspace" damit die KI sieht wo es lief. EXPLIZIT erzwingen: isolated:true (oder target:"workspace") zwingt Container — sinnvoll fuer isolierte Tests, Build-Sandboxing, dependency-Experimente. target:"local" zwingt Daemon (Error wenn keiner aktiv). cwd ist auf das Projekt-Root + optional cwd_relative beschraenkt. WICHTIG: Source-Files in beiden Modi via files-Tool editieren (Auto-Versionierung; im Workspace ist Source mode 0444). shell ist fuer install/build/test/git/etc. Kommt waehrend des Wartens eine neue Nachricht in einem deiner Channels, kehrt exec sofort mit status "running" und unterbrochen_durch zurueck — der Job laeuft weiter (shell(get|log, id) oder shell(cancel, id)).',
    inputSchema: {
      type: 'object',
      properties: {
        ...SHELL_SICHERUNGS_PARAMETER,
        maskierung: {type:'boolean',description:'Anzeige maskieren (Default true). false (exec|get|log, jeder Agent): erst Rueckfrage mit bestaetigung_id, dann shell(action:"bestaetigen", id, grund) (gespeicherter Aufruf; alter Weg: derselbe Aufruf mit bestaetigung:{id,grund}). Bestaetigt demaskierte exec-Ausgabe wird bis zur Frist (Standard 3 Tage, frist_stunden kuerzer) unmaskiert gespeichert und danach automatisch nachmaskiert. tool_calls, Embeddings und Logs bleiben maskiert.'},
        grund: {type:'string',description:'bestaetigen: Grund der Bestaetigung (mind. 10 Zeichen). Altweg Koordinator/User: Audit-Grund fuer maskierung:false ohne Rueckfrage (mind. 10 Zeichen, nur Anzeige)'},
        action: { type: 'string', enum: ['exec', 'get_stream', 'history', 'get', 'log', 'activity', 'cancel', 'hide', 'maskieren', 'bestaetigen', 'log_loeschen'], description: 'Default: exec. Gefaehrliche Befehle (Katalog-Kennzeichen gefaehrlich) laufen nicht sofort: Antwort stufe "rueckfrage" mit bestaetigung_id; der Aufruf ist gespeichert, bestaetigen + id (bestaetigung_id) + grund fuehrt ihn aus, ohne command erneut zu senden (nur der aufrufende Agent, Frist 60 s; alter Weg: derselbe Aufruf mit bestaetigung:{id,grund}). maskieren + id maskiert einen bestaetigt demaskierten Job sofort wieder. log + id liefert Zeilenrange (1-100); log + id + query liefert Such-Treffer mit Zeilennummern. cancel + id bricht einen laufenden Job ab — in den ersten 10 Minuten nur durch den Agenten, der ihn gestartet hat, danach durch jeden. hide + id blendet die shell_activity-Hinweise zu einem Job aus — in den ersten 3 Minuten NACH DEM ABSCHLUSS nur durch den Starter, danach durch jeden; der Starter bleibt dabei immer Empfaenger.' },
        id: { type: 'string', description: 'Job-UUID (Pflicht fuer get/log); bei bestaetigen die bestaetigung_id. NICHT die stream_id aus der exec-Antwort — die Job-UUID liefert shell(history).' },
        limit: { type: 'number', description: 'history: max Jobs (Default 20, Max 200); activity: max Eintraege (Default 50, Max 500)' },
        offset: { type: 'number', description: 'history: Skip N (Default 0)' },
        status: { type: 'string', enum: ['pending', 'running', 'done', 'failed', 'rejected', 'timeout'], description: 'history: Filter auf Status' },
        from_line: { type: 'number', description: 'log: ab Zeile N (1-basiert); mit query/filter Beginn des Suchbereichs' },
        to_line: { type: 'number', description: 'log: bis Zeile M inkl. (Schalter shell_ausgabe_voll: hoechstens log_max_zeilen je Abruf, Antwort nennt naechster_bereich); mit query/filter Ende des Suchbereichs' },
        query: { type: 'string', description: 'log: Such-Pattern (Substring oder Regex)' },
        regex: { type: 'boolean', description: 'log: query als Regex (Default false)' },
        case_sensitive: { type: 'boolean', description: 'log: case-sensitive (Default false)' },
        max_matches: { type: 'number', description: 'log: max Treffer (Default 200, Max 2000; Schalter shell_ausgabe_voll: hoechstens suche_max_treffer, Antwort nennt N von M und weiter_ab_zeile)' },
        kontext_zeilen: { type: 'number', description: 'log-Suche (P22-T243): Zeilen vor/nach jedem Treffer (vorher/nachher), hoechstens kontext_max_zeilen (10)' },
        filter: { type: 'string', enum: ['fehler', 'warnungen', 'fehler_und_warnungen'], description: 'log-Suche (P22-T243): nur Fehler-/Warnzeilen, allein oder zusaetzlich zu query; durchsucht die VOLLE Ausgabe' },
        seit_zeile: { type: 'number', description: 'get_stream (P22-T208): Cursor = naechste_seit_zeile der letzten Antwort; ohne die letzten tail_lines (Standard 20)' },
        project: { type: 'string', description: 'Projekt-Name (Pflicht fuer exec)' },
        command: { type: 'string', description: 'Shell-Kommando (Pflicht fuer exec)' },
        log_strom: { type:'string', description:'exec: Ausgabe in benannten Projektstrom; log: letzte Zeilen des Stroms (Produkt-Schalter log_strom).' },
        stream_id: { type: 'string', description: 'nur stdio-lokal (Live-Tail der Stream-Datei). Ueber die API get_stream mit id (Job-UUID) + seit_zeile (P22-T208, Schalter shell_ausgabe_voll)' },
        // timeout_ms wurde mit SH-1 ENTFERNT. Es existierte nur, damit Agenten
        // laengere Laeufe erlauben konnten — und genau das taten sie reflexhaft,
        // weil der Rueckgabestatus 'timeout' wie ein Fehlschlag aussah. Jetzt
        // kehrt exec nach 20 s mit 'running_background' zurueck und der Job
        // laeuft bis zu 3 h weiter; das Ergebnis kommt via shell(get)/shell(log).
        tail_lines: { type: 'number', description: 'Default 5' },
        agent_ids: { type: 'array', items: { type: 'string' }, description: 'activity: Filter auf Agenten (Namen ODER IDs, z.B. ["sub-r0"]). Ohne = alle.' },
        tools: { type: 'array', items: { type: 'string' }, description: 'activity: Filter auf Tools (z.B. ["files","memory"]). Ohne = alle Tools interleaved.' },
        detail: { type: 'string', enum: ['meta', 'summary', 'full'], description: 'get: standardmäßig kompakte Sicherungsanalyse; full liefert zusätzlich volle Lage/Inline-Texte und job_env (auch bei ausgeschalteten Hinweisen). activity: Rueckgabe-Tiefe. meta(Default)=ohne result; summary=+Vorschau; full=result bis Cap.' },
        mutations_only: { type: 'boolean', description: 'activity: nur Schreibzugriffe (files.create/update, memory.write, ...).' },
        errors_only: { type: 'boolean', description: 'activity: nur fehlgeschlagene Calls.' },
        since: { type: 'string', description: 'activity: ISO-Timestamp — nur Eintraege ab dann.' },
        cwd_relative: { type: 'string', description: 'Unterpfad innerhalb des Projekt-Roots' },
        agent_id: { type: 'string', description: 'exec: Attribution — welcher Agent den Job absetzt. Taucht in shell(history) + shell(activity) auf. Optional: Cloud leitet es aus dem Header ab, Spezialisten aus SYNAPSE_AGENT_NAME.' },
        target: { type: 'string', enum: ['auto', 'local', 'workspace'], description: 'exec: "auto" (Default, Heartbeat-basiert) | "local" (Daemon erzwingen) | "workspace" (Docker-Container erzwingen)' },
        hostname: { type: 'string', description: 'Optionaler Hostname eines gebundenen Zielrechners für exec mit auto/local. Bei projekt_host_uneindeutig angeben.' },
        teilprojekt: {type:'object', additionalProperties:false, description:'exec local + hostname: synapse-teilprojekt vorschau mit quellprojekt und dateien/ordner, danach synapse-teilprojekt holen nur mit freigabe_id.', properties:{
          quellprojekt:{type:'string'}, dateien:{type:'array',items:{type:'string'}}, ordner:{type:'array',items:{type:'string'}}, freigabe_id:{type:'string'},
        }},
        isolated: { type: 'boolean', description: 'exec: Kurzform fuer target="workspace" — fuer isolierte Tests im Docker-Container (Default false)' },
        force: { type: 'boolean', description: 'exec: erzwingt einen EIGENEN Lauf, auch wenn derselbe Befehl gerade schon laeuft. Normalerweise haengst du dich automatisch an den laufenden Job an (Antwort: attached:true) — zwei gleiche Builds wuerden sich sonst im selben dist/ ins Gehege kommen. Nur setzen wenn du wirklich einen unabhaengigen zweiten Lauf brauchst.' },
        workspace: { type: 'string', description: 'exec: WS3 — benannter Ziel-Workspace im Container-Modus (Default "main"). Mit workspace:"server" laeuft das Kommando im server-Container des Projekts (DNS synapse-ws-<projekt>-server). Wirkt nur bei target=workspace/isolated.' },
        for_agents: { type: 'array', items: { type: 'string' }, description: 'hide: wer den Hinweis DANACH NOCH bekommt. Weglassen oder leer = niemand mehr. Mit Namen = nur diese. Wer nicht selbst der Starter ist, kann den Starter nicht entfernen — der bleibt immer Empfaenger.' },
      },
      required: ['action'],
    },
  },
  // 17. code_check — Definition aus core (P15-T37), keine eigene Kopie des Schemas.
  // Flache Kopie wie asset_intel: die OUTPUT_EXTRAS-Schleife setzt Felder am Objekt.
  { ...CODE_CHECK_DEFINITION },
  // 19. ignore — welche Dateien Synapse sieht (IGN-2)
  {
    name: 'ignore',
    description:
      'Regelt, welche Dateien Synapse indexiert und anzeigt (frueher die Datei .synapseignore). Die Regeln liegen pro Projekt in der Datenbank und gelten fuer den lokalen Daemon und die API gleichermassen. ' +
      'Einzelne Regeln lassen sich ABSCHALTEN statt loeschen (enable/disable) — die Regel bleibt erhalten. ' +
      'Gesperrte Regeln (node_modules, .git, dist, .env, .mcp.json) sind nicht abschaltbar, damit kein Paket- oder Build-Verzeichnis in den Index geraet. ' +
      'action="test" beantwortet: wird dieser Pfad ignoriert, und durch WELCHE Regel.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'remove', 'enable', 'disable', 'test', 'einblenden'], description: 'Aktion' },
        project: { type: 'string', description: 'Projekt-Name (Pflicht)' },
        pattern: { type: 'string', description: 'Muster wie "*.txt" oder "docs/" — Pflicht fuer add, remove, enable, disable, einblenden' },
        dauer: { type: 'string', description: "Pflicht fuer einblenden: wie lange die Regel ausgesetzt wird. '30s', '5m', '2h', '1d' oder eine Zahl (Sekunden). Danach greift sie VON SELBST wieder — gedacht fuer den Fall, dass du genau die ausgeblendete Datei brauchst, sie aber nicht dauerhaft im Kontext haben willst." },
        patterns: { type: 'array', items: { type: 'string' }, description: 'Mehrere Muster auf einmal (nur fuer add)' },
        scope: { type: 'string', description: 'Optional fuer add: Muster nur unterhalb dieses Teilbaums anwenden' },
        kommentar: { type: 'string', description: 'Optional fuer add: wofuer die Regel da ist' },
        modus: { type: 'string', enum: ['ausgeblendet', 'gesperrt'], description: "Optional fuer add (Standard 'ausgeblendet'). 'ausgeblendet' betrifft NUR die Sichtbarkeit in code_intel, lexikalisch wie semantisch — die Datei laeuft weiterhin voellig normal zwischen Platte und Datenbank. 'gesperrt' haelt den Inhalt aus der Datenbank heraus: der lokale Daemon fragt vor dem Senden und schickt nichts los. Sperren ist der Eingriff, Ausblenden das Aufraeumen." },
        file_path: { type: 'string', description: 'Pflicht fuer test: der zu pruefende Pfad, relativ zum Projekt' },
        agent_id: { type: 'string', description: 'Agent-ID' },
      },
      required: ['action', 'project'],
    },
  },
  // 18. guide — Web-KI-Onboarding + Tool-Dokumentation (nur REST-API)
  {
    name: 'guide',
    description: 'Zeigt Quick-Start fuer Web-KIs + detaillierte Nutzungs-Anleitung fuer alle Tools. Ohne Parameter: Uebersicht. Mit tool_name: Deep-Dive. Mit tool_name + action_name: Action-Details. Dieses Tool ist nur via REST-API verfuegbar und verbraucht KEINEN Kontext auf lokalen MCP-Sessions. Optionales agent_id ermoeglicht Attribution und serverseitige Hook-Deduplizierung.',
    inputSchema: {
      type: 'object',
      properties: {
        tool_name: { type: 'string', description: 'Name des Tools fuer Detail-Doku (z.B. "code_intel", "shell", "files"). Weglassen fuer Uebersicht.' },
        action_name: { type: 'string', description: 'Optional: Spezifische Action innerhalb eines Multi-Action-Tools (z.B. "tree" bei code_intel).' },
        agent_id: { type: 'string', description: 'Optionale Agent-ID fuer Attribution und serverseitige Hook-Deduplizierung' },
      },
    },
  },
  // 20. workspace — pro-Projekt Docker-Container fuer Shell + File-Sync (server-seitig auf Unraid)
  {
    name: 'workspace',
    description: 'Lifecycle-Management der pro-Projekt Docker-Sandbox-Container (synapse-workspace:latest) auf dem Synapse-Server. ⚠️ FUER SHELL-AUSFUEHRUNG: nutze IMMER das shell-Tool (Auto-Routing: lokaler Daemon vs Workspace; isolated:true fuer Container-Erzwingung). Dieses workspace-Tool ist nur fuer Lifecycle: list (Status aller Container), start/stop (manuell), pin/unpin (vor Idle-Eviction schuetzen), materialize (FULL sync PG→Container — selten noetig, Auto-Sync laeuft via PG-LISTEN/NOTIFY). exec-Action existiert noch, aber lieber shell({isolated:true}) verwenden — gleiche Engine, einheitliche Antwort, executed_via-Feld. WORKFLOW: Files via files-Tool in code_files → automatisch in Container synchronisiert. Source-Files im /workspace sind READ-ONLY (mode 0444); install/build schreiben in /workspace/node_modules bzw. /workspace/dist (writable). Lifecycle: Idle-Stop nach 10 Min, LRU-Eviction bei Cap. 🌐 NETZWERK: Jede Workspace-Response liefert dns_name (z.B. "synapse-ws-<project>"). Andere proxynet-Container (insbesondere ki-browser) erreichen den Workspace via http://<dns_name>:<port> — NIE die Container-IP nutzen, die wechselt bei Restart. Actions: list, start, stop, pin, unpin, materialize, exec (deprecated → shell), commit (deprecated → files-Tool), configure (cpu_limit/mem_limit_mb/pids_limit/tmpfs_mb/image pro Projekt setzen — greift beim naechsten Container-Start; fuer Build-/Test-Szenarien z.B. mem_limit_mb: 2048, tmpfs_mb: 1024), reset_home (HOME-Volume /home/synapse zuruecksetzen — Selbstheilung wenn npm/pip/cargo/rustup-Caches oder Configs im persistenten Home kaputt sind; stoppt den Container, /workspace bleibt unberuehrt), make_writable (Pfad unterhalb /workspace fuer Build-Artefakte freigeben — chown auf synapse via root-exec; noetig weil der PG-Sync Source-Files als root/0444 anlegt, das Volume selbst ist rw; z.B. path: compiler/target). 🔀 WS3 MULTI-WORKSPACE + WS4 ROLLEN: Benannte Workspaces pro Projekt (Cap ENV SYNAPSE_WS_PER_PROJECT_CAP, Default 6). Rolle = Template (role_set/role_list/role_delete; project weglassen = global), Workspace = Instanz: start/exec mit role:"db-postgres" + name:"db-1" instanziiert ein Template — beliebig oft (db-1, db-2, app, qa, ...), init_command faehrt Dienste nach jedem Start hoch. So entstehen Multi-Geraete-Setups (db ↔ app ↔ wine-qa) im selben proxynet (Param name, Default "main") — z.B. Backend in name:"server", App/Client in name:"app". Alle teilen /workspace (eine Quelle, ein Sync), haben aber EIGENES Home-Volume, eigene Caps und eigenes Image (configure mit name). Sie erreichen sich gegenseitig ueber proxynet-DNS: main = http://synapse-ws-<projekt>:<port> (unveraendert), benannte = http://synapse-ws-<projekt>-<name>:<port>. Use-Case: Backend in "server" starten (exec mit expose_ports), aus "app" oder main per curl dagegen testen — Netzwerk-Integrationstest wie im echten Einsatz, ohne die Sandbox zu verlassen. 🔐 WS5 CONTAINER-BUILDS: Rolle container-builder (Tier-2-Image synapse-workspace-podman:latest) baut/testet Dockerfiles + docker-compose der User-Projekte mit rootless Podman (docker = podman-Alias, daemonless, fuse-overlayfs, Storage im HOME-Volume). Privilegierte Rollen-Optionen (devices/security_opts via role_set) wirken NUR wenn die Rolle in ENV SYNAPSE_WS_PRIVILEGED_ROLES (Komma-Liste) allowlisted ist — sonst verweigert der Orchestrator den Container-Start hart. Kein --privileged, kein docker.sock-Mount — gibt es bewusst nicht. Optionales agent_id ermoeglicht Attribution und serverseitige Hook-Deduplizierung.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'start', 'stop', 'pin', 'unpin', 'exec', 'materialize', 'commit', 'configure', 'reset_home', 'make_writable', 'role_set', 'role_list', 'role_delete'], description: 'Aktion' },
        role: { type: 'string', description: 'WS4 Rollen-Template. Bei start/exec: Template fuer die ERST-Anlage der Instanz (name frei waehlbar; eine Rolle ist beliebig oft instanziierbar — db-1, db-2, app, qa, ...). Bei role_set/role_delete: Name der Rolle (^[a-z0-9][a-z0-9-]{0,29}$). Rollen sind NIE fest: role_set ueberschreibt; project weglassen = globale Rolle, projekt-scoped schlaegt global.' },
        init_command: { type: 'string', description: 'Nur role_set: Kommando das nach JEDEM Container-Start einer Instanz dieser Rolle laeuft (User synapse, 120s Timeout) — Dienste-Bootstrap, z.B. initdb + pg_ctl start. Fehler -> last_error, Container bleibt nutzbar.' },
        description: { type: 'string', description: 'Nur role_set: Kurzbeschreibung der Rolle.' },
        devices: { type: 'array', items: { type: 'string' }, description: 'Nur role_set (WS5): Geraete-Whitelist der Rolle — erlaubt sind ausschliesslich /dev/fuse, /dev/kvm, /dev/net/tun. Wirkt NUR wenn die Rolle in ENV SYNAPSE_WS_PRIVILEGED_ROLES steht, sonst verweigert der Start. Leeren: role_delete + role_set neu (leeres Array wird als nicht-gesetzt behandelt).' },
        security_opts: { type: 'array', items: { type: 'string' }, description: 'Nur role_set (WS5): SecurityOpt-Whitelist — erlaubt sind ausschliesslich seccomp=unconfined, apparmor=unconfined, label=disable. Gleiches ENV-Gate wie devices. --privileged und docker.sock existieren bewusst NICHT.' },
        name: { type: 'string', description: 'WS3: Benannter Workspace innerhalb des Projekts (Default "main"). Cap pro Projekt via ENV SYNAPSE_WS_PER_PROJECT_CAP (Default 6), Regex ^[a-z0-9][a-z0-9-]{0,19}$. Gilt fuer start/stop/pin/unpin/exec/configure/reset_home. DNS: main=synapse-ws-<projekt>, sonst synapse-ws-<projekt>-<name>.' },
        path: { type: 'string', description: 'make_writable: relativer Pfad unterhalb /workspace, der fuer User synapse schreibbar gemacht wird (chown -R + u+rwX, mkdir -p inklusive). Fuer BUILD-ARTEFAKTE gedacht (z.B. compiler/target, build, dist) — der PG-Sync legt Source-Files als root/0444 an, das /workspace-Volume selbst ist rw. Kein "..", nicht "." (Komplett-Freigabe verboten). Source-Edits weiterhin via files-Tool.' },
        project: { type: 'string', description: 'Projekt-Name (Pflicht ausser bei list)' },
        agent_id: { type: 'string', description: 'Optionale Agent-ID fuer Attribution und serverseitige Hook-Deduplizierung' },
        command: { type: 'string', description: 'Shell-Kommando fuer exec (Pflicht bei exec)' },
        timeout_ms: { type: 'number', description: 'exec: Hard-Timeout in ms (Default 60000)' },
        working_dir: { type: 'string', description: 'exec: alternativer WorkingDir (Default /workspace)' },
        expose_ports: { type: 'array', items: { type: 'number' }, description: 'exec: gewuenschte Container-Ports — Response liefert internal_urls mit DNS-Namen "http://synapse-ws-<project>:<port>", erreichbar von anderen proxynet-Containern (z.B. ki-browser). Kein Host-Port, keine Konflikte.' },
        ignore_patterns: { type: 'array', items: { type: 'string' }, description: 'materialize/commit: glob-Patterns die uebersprungen werden (Default: node_modules, .git, dist, build, target, .next, coverage, __pycache__, ...)' },
        cpu_limit: { type: 'number', description: 'configure: CPU-Kerne (0-32, z.B. 2)' },
        mem_limit_mb: { type: 'number', description: 'configure: RAM-Limit in MB (min 128)' },
        pids_limit: { type: 'number', description: 'configure: max. Prozesse (min 16)' },
        tmpfs_mb: { type: 'number', description: 'configure: /tmp-Groesse in MB (min 16, Default 256)' },
        image: { type: 'string', description: 'configure: Docker-Image fuer dieses Projekt (Default synapse-workspace:latest)' },
      },
      required: ['action'],
    },
  },
  // 21. skills (EXPERIMENTAL) — Zugriff auf User-eigene Skill-DB (Qdrant collection 'skills')
  {
    name: 'skills',
    description: 'EXPERIMENTAL: Direkter Lese-Zugriff auf die User-Skill-Datenbank (Qdrant collection "skills" auf Unraid). Ersetzt das vorherige Pattern "via shell ein Node-Skript starten" — KI kann jetzt direkt search/list/get. ⚠️ EXPERIMENTAL weil die Skill-DB in einer kommenden Iteration umgebaut wird (Trennung private vs allgemeine Skills) — die Action-Signatur kann sich aendern. Actions: search (semantic, default 5 hits; optional skill_name-Filter → nur innerhalb eines Skills semantisch suchen), list (alle skill_names + section_counts, optional gefiltert auf 1 skill_name fuer dessen Sections), get_section (skill_name + section → content + tags), get_full (alle sections eines skills bulk, deterministisch, alphabetisch sortiert). Optionales agent_id ermoeglicht Attribution und serverseitige Hook-Deduplizierung.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['search', 'list', 'get_section', 'get_full', 'add_section', 'update_section', 'delete_section', 'delete_skill', 'replace_skill'], description: 'search | list | get_section | get_full | add_section (neue Section, Fehler wenn vorhanden) | update_section (vorhandene aendern, Fehler wenn nicht da) | delete_section | delete_skill | replace_skill (ganzen Skill durch sections[] ersetzen). Schreiben: PostgreSQL zuerst (Quelle der Wahrheit), der Vektor folgt im Hintergrund (embeddings_pending).' },
        content: { type: 'string', description: 'add_section/update_section: Inhalt der Section (Pflicht)' },
        tags: { type: 'array', items: { type: 'string' }, description: 'add_section/update_section: Tags (optional; auch als Komma-Liste)' },
        scope: { type: 'string', enum: ['global', 'project', 'agent'], description: 'add/update/delete_section: Sichtbarkeit (Default global); project braucht skill_project, agent braucht skill_project + skill_agent' },
        skill_project: { type: 'string', description: 'add/update/delete_section: Projekt bei scope project/agent' },
        skill_agent: { type: 'string', description: 'add/update/delete_section: Agent bei scope agent' },
        sections: {
          type: 'array',
          description: 'replace_skill: alle Sections des Skills [{ section, content, tags?, scope?, project?, agent? }]; nicht genannte werden geloescht',
          items: {
            type: 'object',
            properties: {
              section: { type: 'string' }, content: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } },
              scope: { type: 'string', enum: ['global', 'project', 'agent'] }, project: { type: 'string' }, agent: { type: 'string' },
            },
            required: ['section', 'content'],
          },
        },
        query: { type: 'string', description: 'search: Suchbegriff (semantisch)' },
        skill_name: { type: 'string', description: 'search (optional, filter): nur innerhalb 1 Skills semantisch suchen. list (optional, filter): nur Sections eines Skills. get_section/get_full: Pflicht.' },
        section: { type: 'string', description: 'get_section: Section-Name (Pflicht)' },
        limit: { type: 'number', description: 'search: max Hits (Default 5, Max 20)' },
        agent_id: { type: 'string', description: 'Optionale Agent-ID fuer Attribution und serverseitige Hook-Deduplizierung' },
      },
      required: ['action'],
    },
  },
  // 22. artefakt — Hauptagenten-Werkzeug: HTML-Block als Artefakt in die Web-UI
  { ...ARTEFAKT_DEFINITION },
  { ...ANMERKUNGEN_DEFINITION },
  // 23. intern — Debugging/Steuerung interner Ablaeufe (P14). NUR bei SYNAPSE_INTERN_TOOL=1 beim
  // Prozessstart in der Liste (beide tools/list-Stellen lesen MCP_TOOLS, PA-1 ebenso).
  // Flache Kopie wie asset_intel: die OUTPUT_EXTRAS-Schleife setzt Felder am Objekt.
  ...(internToolAktiv() ? [{ ...INTERN_DEFINITION }] : []),
];

// ═══ OUTPUT-SCHEMAS (OpenAI-Empfehlung, Apps-SDK) ════════════════════════════
// Jedes Tool bekommt ein outputSchema (JSON-Schema des Rueckgabe-Objekts) und
// — wo bekannt — ein Beispiel-Output in der Beschreibung. Der tools/call-Handler
// liefert zusaetzlich structuredContent. So versteht das Modell das Rueckgabe-
// format vorab und kann Felder/IDs in Folge-Calls wiederverwenden.
// Da die Tools action-gemultiplext sind (heterogene Shapes je action), ist der
// Envelope permissiv (additionalProperties:true); die wichtigsten/ID-Felder je
// Tool sind explizit gelistet. Fuer Tools ohne Extras bleibt der Envelope.
const OUTPUT_ENVELOPE_PROPS: Record<string, unknown> = {
  success: { type: 'boolean', description: 'true bei Erfolg, false bei Fehler' },
  error: { type: 'string', description: 'Fehlermeldung wenn success=false' },
  pending_events: {
    type: 'array',
    maxItems: 3,
    description: 'Bis zu 3 offene Inbox-Events; nur bei agent_id+project und nur wenn nicht leer.',
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['event_id', 'event_type', 'summary'],
      properties: {
        event_id: { type: 'number' },
        event_type: { type: 'string' },
        summary: { type: 'string', maxLength: 80 },
      },
    },
  },
};

const COEDIT_WAIT_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: 'array',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['primary_agent', 'shared_files', 'wait_token', 'retry_after_seconds', 'expires_at'],
    properties: {
      primary_agent: { type: 'string' },
      shared_files: { type: 'array', items: { type: 'string' } },
      wait_token: { type: 'string', description: 'Opaquer CE-2-Wait-Token' },
      retry_after_seconds: { type: 'number' },
      expires_at: { type: 'string' },
      target_plan_id: { type: 'string', description: 'Offener gemeinsamer Plan, in den der Wait fuehrt (Ziel fuer coedit_add)' },
    },
  },
};
const DIRECT_WRITE_RESERVATION_HINT_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['files', 'message'],
  properties: {
    files: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['file_path', 'reserved_by', 'reserved_since', 'expires_at'],
        properties: {
          file_path: { type: 'string' },
          reserved_by: { type: 'string' },
          reserved_since: { type: 'string' },
          expires_at: { type: 'string' },
        },
      },
    },
    message: { type: 'string' },
  },
};

const OUTPUT_EXTRAS: Record<string, { props?: Record<string, unknown>; example?: unknown }> = {
  files: {
    props: {
      file_path: { type: 'string' },
      status: { type: 'string' },
      size: { type: 'number', description: 'Groesse in Bytes/Zeichen' },
      content: { type: 'string' },
      total_lines: { type: 'number' },
      version_id: { type: 'string', description: 'BIGSERIAL-Versions-ID (fuer get_version/restore)' },
      returned_range: { type: 'object', properties: { from: { type: 'number' }, to: { type: 'number' }, eof: { type: 'boolean' } } },
      requested_total_ops: { type: 'number' },
      deferred_ops: { type: 'number' },
      coedit_waits: COEDIT_WAIT_OUTPUT_SCHEMA,
      reservation_hint: DIRECT_WRITE_RESERVATION_HINT_OUTPUT_SCHEMA,
      wait_token: { type: 'string' },
      primary_plan_id: { type: 'string' },
      shared_files: { type: 'array', items: { type: 'string' } },
      completed_files: { type: 'array', items: { type: 'string' } },
      remaining_files: { type: 'array', items: { type: 'string' } },
      contributed_files: { type: 'array', items: { type: 'string' } },
      no_change_files: { type: 'array', items: { type: 'string' } },
      contributions: { type: 'array', items: { type: 'object' } },
      appended_ops: { type: 'number' },
      already_consumed_ops: { type: 'number' },
      previews: { type: 'array', items: { type: 'object' } },
      conflicts: { type: 'array', items: { type: 'object' } },
    },
    example: { success: true, file_path: 'src/index.ts', size: 1234, content: '...', total_lines: 42, returned_range: { from: 1, to: 42, eof: true } },
  },
  code_intel: {
    props: {
      count: { type: 'number' },
      project: { type: 'string' },
      mode: { type: 'string', description: 'fulltext | semantic (bei search)' },
      functions: { type: 'array', items: { type: 'object' } },
      results: { type: 'array', items: { type: 'object' } },
    },
    example: { success: true, count: 1, project: 'synapse', functions: [{ id: 'uuid', file_path: 'src/a.ts', name: 'foo', line_start: 10, line_end: 20, params: ['x:string'], return_type: 'void', is_exported: true }] },
  },
  asset_intel: {
    props: {
      beantwortet_von: { type: 'string' },
      total: { type: ['number', 'null'] },
      gekappt: { type: 'boolean' },
      fehler: { type: 'string', description: 'Fehlercode bei success:false' },
      nicht_verwendet: { type: 'array', items: { type: 'string' } },
    },
    example: { success: true, action: 'used_by', project: 'synapse', beantwortet_von: 'asset_intel', verweise: [{ file_path: 'models/crate.gltf', kind: 'texture', aufloesung: 'datei' }], total: 1, gekappt: false },
  },
  search: {
    props: { results: { type: 'array', items: { type: 'object' } }, count: { type: 'number' }, mode: { type: 'string' } },
    example: { success: true, count: 3, mode: 'semantic', results: [{ id: 'uuid', score: 0.82, content: '...' }] },
  },
  channel: {
    props: { channel: { type: 'object', properties: { id: { type: 'number' }, name: { type: 'string' }, project: { type: 'string' } } }, action: { type: 'string' }, messages: { type: 'array', items: { type: 'object' } } },
    example: { success: true, channel: { id: 566, name: 'general', project: 'synapse' }, action: 'create' },
  },
  project: {
    props: { projects: { type: 'array', items: { type: 'string' } }, job_id: { type: 'string' } },
    example: { success: true, projects: ['synapse'], details: [{ name: 'synapse', path: '/home/user/dev/synapse', enabled: true }] },
  },
  memory: {
    props: MCP_MEMORY_OUTPUT_PROPERTIES,
    example: { success: true, id: '123', memories: [{ id: '123', title: '...', content: '...' }] },
  },
  thought: {
    props: { id: { type: 'string' }, thoughts: { type: 'array', items: { type: 'object' } } },
    example: { success: true, id: '42' },
  },
  plan: {
    props: { plan_id: { type: 'string' }, plan: { type: 'object' } },
    example: { success: true, plan_id: '7', plan: { name: 'Migration', steps: [] } },
  },
  chat: {
    props: { messages: { type: 'array', items: { type: 'object' } }, message_id: { type: 'number' } },
    example: { success: true, messages: [{ id: 1, sender: 'agentA', content: '...' }] },
  },
  event: {
    props: { event_id: { type: 'string' }, events: { type: 'array', items: { type: 'object' } } },
    example: { success: true, event_id: '9' },
  },
  admin: {
    props: { stats: { type: 'object' } },
    example: { success: true, stats: { code_files: 20096, code_symbols: 535147 } },
  },
  workspace: {
    props: { workspaces: { type: 'array', items: { type: 'object' } } },
    example: { success: true, workspaces: [{ project: 'synapse', status: 'active', pinned: false }] },
  },
  proposal: {
    props: { proposals: { type: 'array', items: { type: 'object' } }, count: { type: 'number' }, message: { type: 'string' } },
    example: { success: true, count: 3, proposals: [{ id: 'uuid', filePath: 'src/x.ts', description: '...', author: 'agentA', status: 'pending', tags: ['refactor'], createdAt: '2026-05-02T16:39:39Z' }] },
  },
  specialist: {
    props: { wrappers: { type: 'object' }, supportedModels: { type: 'array', items: { type: 'object' } }, daemons: { type: 'array', items: { type: 'object' } }, specialists: { type: 'array', items: { type: 'object' } }, message: { type: 'string' } },
    example: { success: true, wrappers: { total: 65, active: 37 }, supportedModels: [{ alias: 'opus', provider: 'anthropic', context_window: 200000 }], message: '37 aktive Wrapper' },
  },
  docs: {
    props: { results: { type: 'array', items: { type: 'object' } }, message: { type: 'string' } },
    example: { success: true, results: [{ id: 'uuid', score: 0.72, framework: 'fastify', version: 'latest', section: 'JWT', content: '...', type: 'code-example', source: 'context7' }], message: '2 Tech-Docs gefunden' },
  },
  guide: {
    props: { scope: { type: 'string' }, tool: { type: 'string' }, guide: { type: 'object' }, tip: { type: 'string' } },
    example: { success: true, scope: 'tool', tool: 'files', guide: { summary: '...', when_to_use: '...', examples: ['files({ action: "create", ... })'], actions: {} } },
  },
  files_batch: {
    props: {
      project: { type: 'string' },
      count: { type: 'number' },
      entries: { type: 'array', items: { type: 'object' } },
      plan_id: { type: 'string' },
      status: { type: 'string' },
      requested_total_ops: { type: 'number' },
      deferred_ops: { type: 'number' },
      coedit_waits: COEDIT_WAIT_OUTPUT_SCHEMA,
      reservation_hint: DIRECT_WRITE_RESERVATION_HINT_OUTPUT_SCHEMA,
      wait_token: { type: 'string' },
      primary_plan_id: { type: 'string' },
      shared_files: { type: 'array', items: { type: 'string' } },
      completed_files: { type: 'array', items: { type: 'string' } },
      remaining_files: { type: 'array', items: { type: 'string' } },
      contributed_files: { type: 'array', items: { type: 'string' } },
      no_change_files: { type: 'array', items: { type: 'string' } },
      contributions: { type: 'array', items: { type: 'object' } },
      appended_ops: { type: 'number' },
      already_consumed_ops: { type: 'number' },
      previews: { type: 'array', items: { type: 'object' } },
      conflicts: { type: 'array', items: { type: 'object' } },
    },
    example: { success: true, project: 'synapse', count: 1, entries: [{ id: '6595', file_path: 'x.html', edit_action: 'create', agent_id: null, reason: '...', created_at: '2026-07-17T07:19:36Z' }] },
  },
  shell: {
    props: { count: { type: 'number' }, jobs: { type: 'array', items: { type: 'object' } }, stream_id: { type: 'string' }, exit_code: { type: 'number' }, status: { type: 'string' } },
    example: { success: true, count: 1, jobs: [{ id: 'uuid', command: 'docker build ...', status: 'done', exit_code: 0, tail: ['#12 DONE'], created_at: '2026-07-11T11:40:22Z' }] },
  },
  code_check: {
    props: { patterns: { type: 'array', items: { type: 'object' } }, count: { type: 'number' } },
    example: { success: true, count: 1, patterns: [{ id: 'uuid', description: '...', fix: '...', severity: 'warning', modelScope: 'all', foundBy: 'agentA' }] },
  },
  ignore: {
    props: { count: { type: 'number' }, rules: { type: 'array', items: { type: 'object' } }, ignoriert: { type: 'boolean' }, regel: { type: 'string' }, herkunft: { type: 'string' } },
    example: { success: true, count: 19, rules: [{ pattern: '*.txt', enabled: true, locked: false, kommentar: 'Nicht-Code-Dateien' }] },
  },
  skills: {
    props: { experimental: { type: 'boolean' }, count: { type: 'number' }, skills: { type: 'array', items: { type: 'object' } } },
    example: { success: true, experimental: true, count: 159, skills: [{ skill_name: 'react:components', section_count: 13, sections: ['overview', 'pitfalls'] }] },
  },
};

ergaenzeAgentTokenParameter(MCP_TOOLS);

for (const _t of MCP_TOOLS as any[]) {
  // RV9: der gemeinsame neue Vertrag wird auch bei Output nicht lokal überschrieben.
  if (_t.name === 'reverse') continue;
  const extra = OUTPUT_EXTRAS[_t.name as string];
  _t.outputSchema = {
    type: 'object',
    description: `Rueckgabe von "${_t.name}": JSON-Objekt mit success + action-abhaengigen Feldern.`,
    properties: { ...OUTPUT_ENVELOPE_PROPS, ...(extra?.props ?? {}) },
    required: ['success'],
    additionalProperties: true,
  };
  if (extra?.example) {
    _t.description = `${_t.description}\n\nBeispiel-Output:\n${JSON.stringify(extra.example)}`;
  }
}

interface PendingIdea {
  content: string;
  project: string;
  suggestedName: string;
  tags: string[];
  createdAt: Date;
}

const pendingIdeas = new Map<string, PendingIdea>();

// Cleanup alte Ideen nach 30 Minuten; der Wartungstimer darf Tests und kurze CLI-Prozesse nicht halten.
setInterval(() => {
  const now = Date.now();
  for (const [id, idea] of pendingIdeas.entries()) {
    if (now - idea.createdAt.getTime() > 30 * 60 * 1000) {
      pendingIdeas.delete(id);
    }
  }
}, 5 * 60 * 1000).unref();

/**
 * Generiert einen eindeutigen Namen aus dem Content
 */
function generateIdeaName(content: string): string {
  const stopwords = new Set([
    'und', 'oder', 'der', 'die', 'das', 'ein', 'eine', 'fuer', 'mit', 'von', 'zu', 'auf',
    'the', 'a', 'an', 'and', 'or', 'for', 'with', 'to', 'on', 'in', 'is', 'are', 'be',
    'that', 'this', 'it', 'as', 'at', 'by', 'from', 'into', 'of', 'about', 'should',
    'could', 'would', 'will', 'can', 'may', 'might', 'must', 'shall', 'need', 'want',
    'ich', 'du', 'wir', 'sie', 'er', 'es', 'man', 'kann', 'soll', 'will', 'wird',
  ]);

  const words = content
    .toLowerCase()
    .replace(/[^a-zA-Z0-9\u00E4\u00F6\u00FC\u00C4\u00D6\u00DC\u00DF\s-]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length > 2 && !stopwords.has(w));

  const keywords = words.slice(0, 3);
  const date = new Date().toISOString().split('T')[0];
  const namePart = keywords.length > 0 ? keywords.join('-') : 'idea';
  return `idea-${namePart}-${date}`;
}

/**
 * Generiert eine kurze Vorschau des Contents
 */
function generatePreview(content: string, maxLength: number = 200): string {
  if (content.length <= maxLength) {
    return content;
  }
  return content.substring(0, maxLength).trim() + '...';
}

/**
 * Generiert eine eindeutige temporäre ID
 */
function generateTempId(): string {
  return `temp-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
}

// SSE Verbindungen speichern
const sseConnections = new Map<string, { reply: FastifyReply; tokenHash?: string }>();

/**
 * Sendet SSE Nachricht
 */
function sendSSEMessage(reply: FastifyReply, message: object): void {
  const data = JSON.stringify(message);
  reply.raw.write(`data: ${data}\n\n`);
}

// =====================================================================
// Hilfsfunktionen fuer Argument-Zugriff
//
// Hintergrund: Web-KI-Connectors (ChatGPT, Claude.ai) serialisieren
// JSON-Bodies nicht immer mit nativer Type-Erhaltung — Arrays kommen
// teilweise als JSON-Strings ("[\"a\",\"b\"]"), Booleans als "true"/
// "false"-Strings, Numbers als "42"-Strings durch. Wenn der Server
// diese 1:1 weiterreicht, wirft PG malformed-array-literal Fehler
// und der gesamte Request hangt 30s im Cloudflare-Timeout.
//
// Loesung: Defensive Coercion — die Helpers akzeptieren beide Formen
// und normalisieren auf die TypeScript-Typen.
// =====================================================================
function str(a: Record<string, unknown>, k: string): string | undefined {
  const v = a[k];
  return typeof v === 'string' ? v : undefined;
}
function reqStr(a: Record<string, unknown>, k: string): string {
  const v = str(a, k);
  if (!v) throw new Error(`Parameter "${k}" ist erforderlich`);
  return v;
}
/** Teil A (eiche a0aa88d6): feed/post arbeiten auf EINEM Channel; String oder Array mit genau einem Namen (wie stdio tools/consolidated/channel.ts einzelChannelName). */
function einzelChannelName(a: Record<string, unknown>, aktion: string): string {
  const v = a.channel_name;
  if (!Array.isArray(v)) return reqStr(a, 'channel_name');
  if (v.length === 0) throw new Error('channel_name darf nicht leer sein');
  if (v.length > 1) throw new Error(`${aktion}: nur ein Channel pro Aufruf (channel_name als Name oder Array mit genau einem Namen)`);
  if (typeof v[0] !== 'string' || !v[0].trim()) throw new Error('channel_name: der Eintrag muss ein Channel-Name sein');
  return v[0].trim();
}
function num(a: Record<string, unknown>, k: string): number | undefined {
  const v = a[k];
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}
/**
 * Liest einen Wahrheitswert aus den Argumenten — auch dann, wenn er als Zeichenkette ankommt.
 *
 * ⚠️ DIESE FUNKTION MUSS BENUTZT WERDEN, ein `args.x === true` ist ein Fehler.
 * Auf dem Cloud-Weg (claude.ai, ChatGPT) kommen Wahrheitswerte als 'true'/'false' an. Ein
 * strikter Vergleich ist dort IMMER falsch, und zwar still: die Aktion laeuft weiter, nur ohne
 * die angeforderte Eigenschaft, und die Antwort meldet Erfolg.
 * GEFUNDEN am 02.08.2026 an trigger_respawn (Auto-Handoff seit dem 25.05. wirkungslos, 14 von 14
 * Cloud-Aufrufen verpufft) und daraufhin an ELF weiteren Stellen derselben Datei — darunter
 * auto_commit (es wurde nicht committed, obwohl angefordert) und isolated (der Aufruf lief nicht
 * im Container, obwohl Isolation verlangt war).
 */
function bool(a: Record<string, unknown>, k: string): boolean | undefined {
  const v = a[k];
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    if (v === 'true') return true;
    if (v === 'false') return false;
  }
  return undefined;
}

/**
 * Liest ein String-Array aus den Args. Akzeptiert:
 *   - natives Array (string[]), filtert non-strings raus
 *   - JSON-String "[\"a\",\"b\"]" (Connector-Quirk)
 *   - einzelner String "a"  → ["a"]  (Convenience, wenn Caller statt Array
 *     einen einzelnen Wert sendet)
 * Returnt undefined wenn der Wert fehlt oder leer/unparseabar ist.
 */
function strArray(a: Record<string, unknown>, k: string): string[] | undefined {
  const v = a[k];
  if (v === undefined || v === null) return undefined;
  if (Array.isArray(v)) {
    const out = v.filter((x): x is string => typeof x === 'string');
    return out.length > 0 ? out : undefined;
  }
  if (typeof v === 'string') {
    const trimmed = v.trim();
    if (trimmed === '') return undefined;
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          const out = parsed.filter((x): x is string => typeof x === 'string');
          return out.length > 0 ? out : undefined;
        }
      } catch { /* fall through to single-string */ }
    }
    return [trimmed];
  }
  return undefined;
}

/**
 * Wie strArray, aber returnt [] statt undefined wenn nichts da ist.
 * Fuer Felder wo der Service ein Array erwartet (statt undefined).
 */
function strArrayOrEmpty(a: Record<string, unknown>, k: string): string[] {
  return strArray(a, k) ?? [];
}

/**
 * Liest ein Number-Array. Akzeptiert Array, JSON-String, Single-Number/-String.
 * Strings werden via Number() konvertiert (NaN-filter).
 */
function numArray(a: Record<string, unknown>, k: string): number[] | undefined {
  const v = a[k];
  if (v === undefined || v === null) return undefined;
  const toNum = (x: unknown): number | null => {
    if (typeof x === 'number' && Number.isFinite(x)) return x;
    if (typeof x === 'string' && x.trim() !== '') {
      const n = Number(x);
      if (Number.isFinite(n)) return n;
    }
    return null;
  };
  if (Array.isArray(v)) {
    const out = v.map(toNum).filter((x): x is number => x !== null);
    return out.length > 0 ? out : undefined;
  }
  if (typeof v === 'string') {
    const trimmed = v.trim();
    if (trimmed === '') return undefined;
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          const out = parsed.map(toNum).filter((x): x is number => x !== null);
          return out.length > 0 ? out : undefined;
        }
      } catch { /* fall through */ }
    }
    const single = toNum(trimmed);
    return single !== null ? [single] : undefined;
  }
  const single = toNum(v);
  return single !== null ? [single] : undefined;
}

/**
 * Liest ein Array von Objekten — gleiche Coercion-Regeln wie strArray
 * (Array, JSON-String, Single-Object). Optional mit Validator.
 */
function objArray<T extends Record<string, unknown>>(
  a: Record<string, unknown>,
  k: string,
): T[] | undefined {
  const v = a[k];
  if (v === undefined || v === null) return undefined;
  if (Array.isArray(v)) {
    const out = v.filter((x): x is T => typeof x === 'object' && x !== null && !Array.isArray(x));
    return out.length > 0 ? out : undefined;
  }
  if (typeof v === 'string') {
    const trimmed = v.trim();
    if (trimmed === '') return undefined;
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        const out = parsed.filter((x): x is T => typeof x === 'object' && x !== null && !Array.isArray(x));
        return out.length > 0 ? out : undefined;
      }
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        return [parsed as T];
      }
    } catch { /* fall through */ }
  }
  if (typeof v === 'object' && v !== null && !Array.isArray(v)) {
    return [v as T];
  }
  return undefined;
}

// =====================================================================
// handleToolCall — Kompakter Dispatcher fuer 14 konsolidierte Tools
// =====================================================================
// Aus Request-Headern eine Agent-ID ableiten (Web-KIs ohne Wrapper-Kontext).
// OpenAI/ChatGPT: User-Agent "openai-mcp/*" + X-Openai-Session "v1/<token>".
//   → agent_id = "gpt-" + first8(session-token), pro ChatGPT-Konversation stabil.
// Claude: liefert keinen stable User-/Session-Identifier — hier kein Auto-Detect.
// Umgesetzt in ./agent-header.ts (leiteAgentIdAusHeaders): zusaetzlich X-Synapse-Agent der Spezialisten-Bruecke (P7-T32).

// =====================================================================
// REST-Onboarding — Projekt-Regeln einmal pro (Agent, Projekt, Prozess)
// =====================================================================
// Gleiches Gedaechtnis wie der MCP-Server: registerAgent() schreibt in die
// PG-Tabelle agent_onboardings (PK agent_id, project, server_instance_id) —
// lokaler MCP-stdio-Pfad und REST-API-Pfad teilen sich damit den Stand.
// Bewusst OHNE Dateisystem-Check (status.json existiert im Container nicht)
// und ohne ensureHandoffRules (Auto-Inject bleibt Sache des MCP-Servers).
const REST_INSTANCE_ID = randomUUID();

type RestAgentRole = 'koordinator' | 'spezialist' | 'subagent';

async function attachRestOnboarding(
  result: unknown,
  args: Record<string, unknown>,
  toolName?: string,
): Promise<unknown> {
  // Registrierung bereitet den Start vor; index_stats liefert dessen Regeln genau einmal.
  if (toolName === 'chat' && ['register', 'register_batch'].includes(String(args.action))) return result;
  // P22-T55: mit Ausweis zaehlt der Principal, nie ein agent_id-Fachfilter (files.history/chat.get): sonst wurde der
  // FILTER-Name als Agent onboardet und bekam eine Legacy-Sitzung (danach ging sein Name ohne Ausweis durch).
  const { aktuellerAgentPrincipal: principalJetzt } = await import('@synapse/core');
  const agentId = principalJetzt()?.agent_id ?? (typeof args.agent_id === 'string' ? args.agent_id : undefined);
  const project = typeof args.project === 'string' ? args.project : undefined;
  // ⚠️ OHNE agent_id GAB ES BISHER WORTLOS NICHTS (Punkt 2.4, 02.08.2026).
  // GEMESSEN: 25 Prozent aller Tool-Aufrufe im Projekt tragen keine agent_id. Sie bekamen
  // keine einzige Projektregel und keinen Hinweis darauf — die Antwort sah vollstaendig aus.
  // Betroffen sind vor allem Web-KIs, die sich nicht anmelden koennen: die Anweisung, eine
  // agent_id mitzuschicken, steht in genau den Regeln, die sie ohne sie nicht bekommen.
  if (!agentId && project && typeof result === 'object' && result !== null && !Array.isArray(result)) {
    return {
      ...result,
      hinweis_agent_id:
        'Ohne agent_id bekommst du KEINE Projekt-Regeln und keine Skill-Vorschlaege. '
        + 'Schick bei jedem Aufruf agent_id mit (ein selbst gewaehlter, gleichbleibender Name).',
    };
  }
  if (!agentId || !project) return result;
  // Nur plain Objects erweiterbar — Arrays/Primitives unveraendert durchreichen
  if (typeof result !== 'object' || result === null || Array.isArray(result)) return result;

  if ('agentOnboarding' in result) return result;
  try {
    const { holeAgentOnboarding } = await import('@synapse/core');
    const agentOnboarding = await holeAgentOnboarding({
      project, agentId, role: typeof args.role === 'string' ? args.role : undefined,
      serverInstanceId: REST_INSTANCE_ID,
    });
    return agentOnboarding ? { ...result, agentOnboarding } : result;
  } catch (error) {
    console.error('[Onboarding] Aufbereitung fehlgeschlagen; beim nächsten Aufruf erneut versuchen:', error);
    return result;
  }
}


/**
 * SH-3 — laufende und frisch beendete Shell-Jobs des Projekts anhaengen.
 *
 * Zweck ist Koordination, nicht Information: Agent B soll sehen, dass A gerade
 * baut, und es nicht ein zweites Mal tun. Der Hinweis traegt nie Ausgabe, nur
 * Job-ID, Befehl und Status — den Output holt sich wer ihn braucht gezielt.
 *
 * Shell-/Chat-/Channel-Hinweise kommen zentral aus ergaenzeToolHinweise.
 * Hier bleiben die übrigen projektbezogenen Antwort-Anhänge.
 *
 * Zusaetzlich open_plans (28.09.2026): offene Multi-File-Plaene des Projekts. Sie
 * laufen nicht mehr ab; wer sie sieht, committet oder verwirft sie. Gedrosselt je
 * Agent in claimOpenPlanHints (eigene Aenderungen sofort, sonst 30 Min bei files/plan).
 */
async function attachShellJobHints(
  result: unknown,
  toolName: string,
  args: Record<string, unknown>,
  effectiveAgentId?: string,
): Promise<unknown> {
  if (!effectiveAgentId
    || toolName === 'guide'
    || typeof result !== 'object'
    || result === null
    || Array.isArray(result)) {
    return result;
  }
  const project = str(args, 'project');
  // P22-T50: '*' (jev abwesend: alle Projekte) ist nie ein Projekt.
  if (!project || project === '*') return result;

  const extras: Record<string, unknown> = {};
  // P22-T50: chat(anmelden) traegt keine open_plans (alte files-Plaene sind Ballast in der Anmeldung).
  if (!(toolName === 'chat' && args.action === 'anmelden')) {
    try {
      const plans = await claimOpenPlanHints(project, effectiveAgentId, Date.now(), 'agentOnboarding' in result, toolName);
      if (plans) extras.open_plans = plans;
    } catch { /* best effort */ }
  }
  // JEV-11 (P7-T30): bei aktivem jev-Schalter EINE kurze Zeile, sonst nichts. Das jev-Tool selbst
  // ist ausgenommen (seine Antworten tragen den Hinweis schon).
  if (toolName !== 'jev') {
    try {
      const { holeJevSitzungsHinweis } = await import('@synapse/core');
      const jevModus = await holeJevSitzungsHinweis(project, effectiveAgentId, 'agentOnboarding' in result);
      if (jevModus) extras.jev_modus = jevModus;
    } catch { /* best effort */ }
  }
  // P15-T17 E0: Fehlermuster-Treffer der eigenen Schreibvorgaenge (vorher nur im Log).
  // Wartet kurz auf eine noch laufende Pruefung, sonst Nachlieferung mit der naechsten Antwort.
  try {
    const { holeFehlermusterHinweise } = await import('@synapse/core');
    const fehlermuster = await holeFehlermusterHinweise(effectiveAgentId);
    if (fehlermuster) extras.fehlermuster = fehlermuster;
  } catch { /* best effort */ }
  return Object.keys(extras).length > 0 ? { ...result, ...extras } : result;
}

async function attachRestPendingEventHints(
  result: unknown,
  toolName: string,
  args: Record<string, unknown>,
  effectiveAgentId?: string,
): Promise<unknown> {
  if (!effectiveAgentId
    || toolName === 'event'
    || toolName === 'guide'
    || typeof result !== 'object'
    || result === null
    || Array.isArray(result)) {
    return result;
  }
  const project = str(args, 'project');
  if (!project) return result;

  try {
    const pendingEvents = await getPendingEventHints(project, effectiveAgentId, 3);
    const warnung = await pruefeEventEskalation(project, effectiveAgentId, pendingEvents.urgent);
    // P22-T21: die Eskalationswarnung (Pflichtanteil) geht auch ohne sichtbare Hinweise nie verloren (wie stdio).
    if (pendingEvents.hints.length === 0 && !warnung) return result;
    return {
      ...result,
      ...(pendingEvents.hints.length > 0 ? { pending_events: pendingEvents.hints } : {}),
      ...(warnung ? { event_warning: warnung } : {}),
    };
  } catch {
    // Eine Inbox-Zugabe darf den eigentlichen Tool-Aufruf nie brechen.
    return result;
  }
}

/**
 * CE-2b — additiver Hinweis nach erfolgreichen direkten Datei-Writes.
 *
 * Fehlgeschlagene, nicht angewendete und planbasierte Aktionen bleiben unveraendert.
 * Der gemeinsame Core-Helper ist best-effort; Reservierungen blockieren den Write nie.
 */
async function attachDirectWriteReservationHint(
  result: unknown,
  toolName: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  if ((toolName !== 'files' && toolName !== 'files_batch')
    || typeof result !== 'object' || result === null || Array.isArray(result)) {
    return result;
  }

  const action = str(args, 'action');
  const directWriteActions = new Set([
    'create', 'update', 'delete', 'move', 'copy',
    'replace_lines', 'insert_after', 'delete_lines',
    'search_replace', 'search_replace_batch',
  ]);
  if (!action || !directWriteActions.has(action)) return result;

  const response = result as Record<string, unknown>;
  if (response.success !== true) return result;
  if ((action === 'create' || action === 'update') && response.applied === false) return result;
  if (action === 'search_replace' && (typeof response.count !== 'number' || response.count <= 0)) return result;
  if (action === 'search_replace_batch' && (typeof response.applied !== 'number' || response.applied <= 0)) return result;

  const filePath = str(args, 'file_path');
  if (!filePath) return result;
  const newPath = action === 'move' || action === 'copy' ? str(args, 'new_path') : undefined;
  const reservationHint = await getDirectWriteReservationHint({
    project: reqStr(args, 'project'),
    agentId: resolveAgentId(str(args, 'agent_id')) ?? undefined,
    filePaths: newPath ? [filePath, newPath] : [filePath],
  });
  if (!reservationHint) return result;
  return { ...response, reservation_hint: reservationHint };
}

/**
 * PUNKT 2.2 — REGELN AN DIE HANDLUNG HAENGEN, NICHT AN DIE ROLLE.
 *
 * Haengt die Regeln an, die ueber eine "bei:"-Marke an genau diesen Werkzeug-Aufruf gebunden
 * sind (siehe core/services/werkzeug-regeln.ts fuer die Begruendung und die Messungen).
 *
 * ⚠️ BEWUSST OHNE agent_id-BEDINGUNG. Alle anderen Anreicherungen in dieser Datei steigen bei
 * fehlender Identitaet aus. Genau das waere hier der Fehler: von 23 gemessenen
 * specialist(purge)-Aufrufen hatten 18 keine agent_id. Eine Warnung, die nur Identifizierte
 * erreicht, verfehlt drei Viertel der Faelle — und zwar still.
 *
 * ⚠️ ARRAYS BLEIBEN UNVERAENDERT. Ein Array anzureichern hiesse, es in ein Objekt zu verwandeln;
 * das waere eine stille Schnittstellenaenderung fuer jeden bestehenden Aufrufer. Betroffen sind
 * nur lesende Such-Aktionen, keine zerstoerende — fuer 2.2 also folgenlos.
 */
async function attachWerkzeugRegeln(
  result: unknown,
  toolName: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  result = await haengeAusloeserHinweiseAn(result, toolName, args, typeof args.agent_id === 'string' ? args.agent_id : undefined);
  if (typeof result !== 'object' || result === null || Array.isArray(result)) return result;
  try {
    const { holeWerkzeugRegeln, WERKZEUG_REGEL_FELD } = await import('@synapse/core');
    if (WERKZEUG_REGEL_FELD in (result as Record<string, unknown>)) return result;
    const project = typeof args.project === 'string' ? args.project : undefined;
    const action = typeof args.action === 'string' ? args.action : undefined;
    const regeln = await holeWerkzeugRegeln(project, toolName, action, typeof args.agent_id === 'string' ? args.agent_id : undefined, { argumente: args });
    if (regeln.length === 0) return result;
    return { ...result, [WERKZEUG_REGEL_FELD]: regeln };
  } catch {
    // Eine Anreicherung darf einen Tool-Aufruf niemals brechen.
    return result;
  }
}

/**
 * Behandelt memory, thought und plan als Hinweisgeber: aus dem Aufruf werden Skill-Kandidaten
 * vorberechnet, und das Ergebnis bekommt die naechsten Vorschlaege angehaengt.
 *
 * ⚠️ DER CHANNEL WAR NUR DER ERSTE HINWEISGEBER (Vorgabe des Users, 02.08.2026).
 * Ein Skillname steht genauso in einer Memory, einem Gedanken oder einer Task. Wer nie einen
 * Channel betritt, bekam bis hierher nie einen Vorschlag — obwohl er die ganze Zeit mit
 * Texten arbeitet, die Skills beim Namen nennen.
 *
 * Die Dedup bleibt global je Agent (skill_hook_deliveries): wer einen Skill ueber eine Task
 * gesehen hat, bekommt ihn spaeter im Channel NICHT ein zweites Mal.
 *
 * Bewusst mit await: der Agent soll die Vorschlaege im selben oder unmittelbar naechsten
 * Ergebnis sehen. Ein Vorrat, der erst danach fertig wird, waere so gut wie keiner.
 */
async function attachSkillHinweisgeber(
  result: unknown,
  toolName: string,
  args: Record<string, unknown>,
  effectiveAgentId?: string,
): Promise<unknown> {
  if (!effectiveAgentId || typeof result !== 'object' || result === null || Array.isArray(result)) {
    return result;
  }
  if (toolName !== 'memory' && toolName !== 'thought' && toolName !== 'plan') {
    // P23-T1 (2c): an allen uebrigen Tools nur die 99%-Kette nachliefern (vorgegebene und verknuepfte Skills),
    // bis der Agent sie gesehen hat. skills liefert selbst; eigene Vorschlaege bleiben.
    // P23-T8: woertlich genannte Skills sind KEINE Kette mehr (KETTEN_QUELLEN) - sie kamen hier ohne Bezug an.
    if (toolName === 'skills' || 'skill_suggestions' in (result as Record<string, unknown>)) return result;
    try {
      const { holeOffeneSkillVorschlaege, KETTEN_SCORE } = await import('@synapse/core');
      const kette = await holeOffeneSkillVorschlaege(effectiveAgentId, undefined, undefined, { mindestScore: KETTEN_SCORE });
      return kette.suggestions.length === 0
        ? result
        : { ...result, skill_suggestions: kette.suggestions, skill_hook_metrics: kette.metrics };
    } catch {
      return result;
    }
  }
  try {
    // P23-T8: Namenstreffer nur aus den Quellen DIESES Aufrufs (holeSkillVorschlaegeFuerAufruf).
    const { holeSkillVorschlaegeFuerAufruf } = await import('@synapse/core');
    const weitere = await holeSkillVorschlaegeFuerAufruf(
      toolName, str(args, 'action'), args, result, effectiveAgentId,
    );
    if (weitere.suggestions.length === 0) return result;
    return {
      ...result,
      skill_suggestions: weitere.suggestions,
      skill_hook_metrics: weitere.metrics,
    };
  } catch (fehler) {
    // Ein Hinweis ist eine Zugabe und darf den Tool-Aufruf nie kippen — aber er wird sichtbar.
    console.error(
      `[SkillHook] Hinweisgeber ${toolName} fuer ${effectiveAgentId} fehlgeschlagen:`,
      fehler instanceof Error ? `${fehler.name}: ${fehler.message}` : fehler,
    );
    return result;
  }
}

/**
 * PA-1: erlaubte Parameternamen je Tool, abgeleitet aus MCP_TOOLS — also aus genau dem, was
 * diese Strecke auch ausliefert. Die Pruef-FUNKTION teilen sich beide Strecken
 * (core/services/unbekannte-parameter.ts); die LISTEN bleiben getrennt, weil die Strecken
 * unterschiedliche Tools anbieten.
 */
const ERLAUBTE_PARAMETER = baueErlaubteParameter(
  MCP_TOOLS as Array<{ name: string; inputSchema?: { properties?: Record<string, unknown> } }>,
);
/** P22-T160: Objekt-/Listen-Parameter je Tool (JSON-Text eines Clients mit altem Schema wird zurueckgewandelt). */
const JSON_PARAMETER_TYPEN = baueJsonParameterTypen(
  MCP_TOOLS as Array<{ name: string; inputSchema?: { properties?: Record<string, unknown> } }>,
);

/** P15-T36 Teil 2: Tools, deren Antworten Dateiinhalte tragen koennen (Sicherheitsnetz fuer .env-Werte). */
const ENV_NETZ_TOOLS = new Set(['files', 'files_batch', 'code_intel']);

/**
 * P15-T36 Teil 2: Sicherheitsnetz hinter der strukturierten Maskierung (core env-maske.ts). Sind an einem
 * files/files_batch/code_intel-Aufruf .env-Dateien beteiligt (Argumente oder file_path-Felder der Antwort),
 * werden deren aktuelle Werte in allen Strings der Antwort durch [WERT] ersetzt — auch an Stellen, die die
 * Maskierung nicht kennt (z. B. eine Fehlermeldung, die eine Zeile zitiert). Ohne .env-Bezug ein No-op.
 */
export async function handleToolCall(
  name: string, args: Record<string, unknown>, effectiveAgentId?: string,
): Promise<unknown> {
  return mitAgentToolAufruf(name, args, REST_INSTANCE_ID, async (kontext) =>
    kontext.antwort ?? handleAuthentifiziertenToolCall(name, kontext.args, kontext.principal?.agent_id ?? effectiveAgentId),
    undefined, ERLAUBTE_PARAMETER.get(name));
}

async function handleAuthentifiziertenToolCall(
  name: string,
  args: Record<string, unknown>,
  effectiveAgentId?: string,
): Promise<unknown> {
  // P23-T9: Rueckfrage-Aufruf zur bestaetigung_id merken; bestaetigen fuehrt ihn ohne erneuten Befehl aus.
  if(name==='shell')return mitShellAufrufPerId(args,a=>mitShellAusgabe({...a,agent_id:effectiveAgentId??a.agent_id},()=>handleToolCallKern(name,a,effectiveAgentId)),undefined,effectiveAgentId);
  const antwort = name === 'files' || name === 'files_batch'
    ? await mitFileTaskWarnung(args, () => handleToolCallKern(name, args, effectiveAgentId))
    // P10-T88: Aehnlichkeitspruefung beim Speichern (thought/memory/proposal/plan; Schalter speicher_aehnlichkeit, Standard AUS).
    : await mitSpeicherAehnlichkeit(name, args, () => handleToolCallKern(name, args, effectiveAgentId));
  if (!ENV_NETZ_TOOLS.has(name)) return antwort;
  const ops = Array.isArray(args.ops) ? (args.ops as Array<Record<string, unknown> | null>) : [];
  const pfade = [args.file_path, args.new_path, ...ops.flatMap((op) => [op?.file_path, op?.new_path])]
    .filter((pfad): pfad is string => typeof pfad === 'string');
  return schwaerzeEnvWerteInAntwort(typeof args.project === 'string' ? args.project : undefined, antwort, pfade);
}

async function handleToolCallKern(
  name: string,
  args: Record<string, unknown>,
  effectiveAgentId?: string,
): Promise<unknown> {
  // ══════════════════════════════════════════════════════════════════════════════
  // PA-1: unbekannter Parameter ist ein Fehler — VOR jedem Seiteneffekt.
  // Gleiche Regel wie im lokalen MCP-Server, gleiche Funktion aus core. Ohne das haette die
  // eine Strecke streng geprueft und die andere weiter still verworfen.
  // ══════════════════════════════════════════════════════════════════════════════
  // intern (P14): ohne SYNAPSE_INTERN_TOOL=1 gibt es das Tool nicht — klare Ablehnung statt
  // "unbekannter Parameter" aus PA-1 (ohne Schema waere jeder Parameter unbekannt).
  if (name === 'intern' && !internToolAktiv()) return { ...INTERN_TOOL_AUS };
  // P15-T33 E0.5: Jev fuer das Projekt (oder global/Budget) abgeschaltet -> das Tool jev lehnt klar ab.
  if (name === 'jev') {
    const sperre = await jevToolSperre(typeof args.project === 'string' ? args.project : null);
    if (sperre) return sperre;
  }

  // RV9 prüft unbekannte Parameter selbst, damit auch Fehler den festen Dateikontext tragen.
  if (name === 'reverse') return fuehreReverseAus({ ...args, ...(effectiveAgentId ? { agent_id: effectiveAgentId } : {}) });

  // P22-T160: Objekt-/Listen-Parameter als JSON-Text (MCP-Client mit Tool-Schema von vor dem Deploy) laut Schema zurueckwandeln.
  koerziereJsonParameter(JSON_PARAMETER_TYPEN.get(name), args);
  const parameterBefund = pruefeUnbekannteParameter(
    name,
    ERLAUBTE_PARAMETER.get(name) ?? new Set<string>(),
    args,
  );
  if (parameterBefund) {
    return {
      success: false,
      error: 'unbekannter_parameter',
      tool: name,
      unbekannte_parameter: parameterBefund.unbekannt,
      message: parameterBefund.meldung,
    };
  }

  const action = str(args, 'action');

  switch (name) {
    // =================================================================
    // 1. PROJECT
    // =================================================================
    case 'project': {
      switch (action) {
        case 'init': {
          const explicitPath = str(args, 'path');
          const requestedName = str(args, 'name');
          const restoreMode = str(args, 'mode');
          if(restoreMode && !['create','restore_existing'].includes(restoreMode))return {success:false,error:'invalid_mode'};
          if(restoreMode==='restore_existing'){
            if(explicitPath||!requestedName||!str(args,'hostname'))return {success:false,error:'restore_arguments',message:'restore_existing braucht name+hostname und eine bereits im Tray bestätigte Bindung; kein path.'};
            const {enqueueProjectInitJob}=await import('@synapse/core');
            const job=await enqueueProjectInitJob({name:requestedName,hostname:str(args,'hostname'),mode:'restore_existing',requested_by:str(args,'agent_id')});
            return {success:true,mode:'restore_existing',project:requestedName,job_id:job.id,status:'pending'};
          }
          const indexDocs = bool(args, 'index_docs') !== false;
          const requestedBy = resolveAgentId(str(args, 'agent_id')) ?? undefined;

          // Self-Service: Wenn kein path gegeben ist aber ein Name, queue an den
          // FileWatcher-Daemon auf dem Ziel-PC. Der legt das Verzeichnis unter
          // SYNAPSE_WORKSPACE_ROOT an, registriert es in PG, startet den Watcher.
          if (!explicitPath) {
            if (!requestedName) {
              return {
                success: false,
                error: 'missing_arguments',
                message: 'Mindestens "name" oder "path" muss gesetzt sein.',
              };
            }
            if (!isValidProjectName(requestedName)) {
              return {
                success: false,
                error: 'invalid_name',
                message: `Projekt-Name "${requestedName}" ist ungueltig. Erlaubt: 2-64 Zeichen, [a-zA-Z0-9_-], beginnt mit Buchstabe/Ziffer.`,
              };
            }
            const hostname = str(args, 'hostname');
            const template = str(args, 'template');
            const { id: jobId } = await enqueueProjectInitJob({
              name: requestedName,
              hostname,
              template,
              requested_by: requestedBy,
            });
            const job = await waitForProjectInitJob(jobId, 35_000);
            // Sicherheits-Cleanup falls kein Daemon laeuft — markiert >30s alte
            // pending Jobs als timeout (verhindert dass Jobs ewig haengen).
            if (job.status === 'pending' || job.status === 'running') {
              try { await expirePendingProjectInitJobs(30); } catch { /* best-effort */ }
            }

            if (job.status === 'done' && job.resolved_path) {
              // P12-T17: Erkennung aus PG statt vom Dateisystem (der PC-Pfad existiert im
              // API-Container nicht). Die Docs holt die Context7-Automatik im Hintergrund —
              // gedrosselt und nur, was global noch fehlt. Ein frisch angelegtes Projekt hat
              // meist noch keine Dateien in PG; die Automatik erkennt sie, sobald sie da sind.
              let techs: Awaited<ReturnType<typeof erkenneTechnologienAusPg>> = [];
              const docsIndexed = 0;
              if (indexDocs) {
                try {
                  techs = await erkenneTechnologienAusPg(job.name);
                } catch (err) {
                  console.error(`[project init] Tech-Erkennung aus PG fehlgeschlagen: ${(err as Error).message}`);
                }
                stosseContext7An(job.name);
              }
              return {
                success: true,
                project: job.name,
                path: job.resolved_path,
                technologies: techs,
                docsIndexed,
                docs_automatik: indexDocs ? 'angestossen (Context7 im Hintergrund, gedrosselt)' : 'aus',
                job_id: job.id,
                projekt_db: await projektDbBeiInit(job.name, job.resolved_path),
                // P3-T16: optional die fuenf Standardplaene (ohne standard_plaene:true kein Feld = Altverhalten)
                ...(await (await import('@synapse/core')).standardPlaeneBeiInit(args.standard_plaene, job.name)),
                message: job.message ?? `Projekt "${job.name}" angelegt unter ${job.resolved_path}.`,
              };
            }

            // pending nach Wait = Daemon hat sich nicht gemeldet
            if (job.status === 'pending' || job.status === 'running') {
              return {
                success: false,
                error: 'daemon_unreachable',
                job_id: job.id,
                status: job.status,
                projekt_db: await projektDbBeiInit(requestedName),
                message: 'FileWatcher-Daemon auf dem Ziel-PC hat den Job nicht abgeholt. Pruefe ob der Tray laeuft. Status erneut abrufen mit project(action: "init_status", job_id: "<id>").',
              };
            }

            return {
              success: false,
              error: job.error ?? job.status,
              job_id: job.id,
              status: job.status,
              message: job.message ?? `Project-Init fehlgeschlagen mit Status "${job.status}".`,
            };
          }

          // Bestehender Pfad-Modus (Doku-Indexierung ohne Anlegen). Dieser Zweig
          // kann NICHT vollstaendig einrichten: registerProject() stempelt den
          // Hostnamen intern per os.hostname() — von hier aus waere das der
          // Hostname des API-Containers, nicht der des Ziel-PCs, und der
          // Eintrag waere fuer den dortigen FileWatcher-Daemon unsichtbar.
          // Einen lokalen FileWatcher kann die REST-API ohnehin nicht starten.
          // Frueher meldete dieser Zweig trotzdem success:true — nur der
          // message-Text verriet die Luecke ("FileWatcher nicht verfuegbar ueber
          // HTTP"). Jetzt ehrlich: success:false, solange PG-Registrierung und
          // Watcher fehlen. Volle Einrichtung: Self-Service-Zweig oben (kein
          // "path", nur "name") oder lokaler MCP-Server (stdio).
          const projectName = requestedName || explicitPath.split(/[/\\]/).pop() || 'unknown';
          // P12-T17: wie oben — Erkennung aus PG (Projektname), Docs ueber die Context7-Automatik.
          let techs: Awaited<ReturnType<typeof erkenneTechnologienAusPg>> = [];
          const docsIndexed = 0;

          if (indexDocs) {
            try {
              techs = await erkenneTechnologienAusPg(projectName);
            } catch (err) {
              console.error(`[project init] Tech-Erkennung aus PG fehlgeschlagen: ${(err as Error).message}`);
            }
            stosseContext7An(projectName);
          }

          return {
            success: false,
            error: 'watcher_not_registered',
            project: projectName,
            path: explicitPath,
            technologies: techs,
            docsIndexed,
            registered_in_db: false,
            watcher_active: false,
            projekt_db: await projektDbBeiInit(projectName, explicitPath),
            message: `Projekt "${projectName}": Docs-Automatik ${indexDocs ? 'angestossen' : 'aus'}, aber NICHT in PostgreSQL registriert und KEIN FileWatcher gestartet — dieser REST-Aufruf kann das fuer einen expliziten Pfad nicht leisten (Hostname-Problem, siehe Code-Kommentar). Fuer vollstaendige Einrichtung project(action:"init", name:"${projectName}") OHNE path aufrufen (Self-Service ueber den lokalen Daemon) oder lokal ueber den MCP-Server (stdio) initialisieren.`,
          };
        }
        case 'host_loesen': {
          // P9-T30: Host-Bindung gezielt loesen (nur Koordinator/User, Vorschau zuerst).
          const {projektHostLoesen} = await import('@synapse/core');
          if(args.vorschau !== undefined && typeof args.vorschau !== 'boolean')throw new Error('vorschau muss boolean sein');
          return projektHostLoesen({project:reqStr(args,'project'),hostname:reqStr(args,'hostname'),agent:String(effectiveAgentId??args.agent_id??process.env.SYNAPSE_AGENT_NAME??''),vorschau:args.vorschau!==false});
        }
        case 'loeschen': {
          // P9-T31: Projekt loeschen nur mit rechnergebundenem Loesch-Code des Users (Vorschau zuerst).
          const kern = await import('@synapse/core');
          const agent = String(effectiveAgentId ?? args.agent_id ?? process.env.SYNAPSE_AGENT_NAME ?? '');
          try {
            if (args.loesch_auftrag_id !== undefined) {
              if (args.loesch_code === undefined) return await kern.loeschAuftragStatus(args.loesch_auftrag_id);
              const {loeschPsql} = await import('./loesch-routes.js');
              return await kern.projektLoeschenAusfuehren({loesch_auftrag_id: args.loesch_auftrag_id, loesch_code: args.loesch_code, agent, psql: loeschPsql()});
            }
            if (args.loesch_code !== undefined) return { success: false, error: 'loesch_auftrag_id_fehlt', message: 'loesch_code nur zusammen mit loesch_auftrag_id aus der Vorschau.' };
            return await kern.projektLoeschenVorschau({project: args.project, hostname: args.hostname, umfang: args.umfang, agent});
          } catch (e) {
            if (e instanceof kern.ProjektLoeschenFehler || e instanceof kern.LoeschTokenFehler) {
              const details = e instanceof kern.ProjektLoeschenFehler && e.details !== undefined ? { details: e.details } : {};
              return { success: false, error: e.code, message: e.message, ...details };
            }
            throw e;
          }
        }
        case 'hinweise': {
          const {projektHinweisOption,projektHauptbranchOption} = await import('@synapse/core');
          if(args.hinweise !== undefined && typeof args.hinweise !== 'boolean')throw new Error('hinweise muss boolean sein');
          if(args.geschuetzter_hauptbranch !== undefined) {
            if(typeof args.geschuetzter_hauptbranch !== 'string')throw new Error('geschuetzter_hauptbranch muss string sein');
            return projektHauptbranchOption(reqStr(args,'project'),String(effectiveAgentId??args.agent_id??process.env.SYNAPSE_AGENT_NAME??''),args.geschuetzter_hauptbranch);
          }
          return projektHinweisOption(reqStr(args,'project'),String(effectiveAgentId??args.agent_id??process.env.SYNAPSE_AGENT_NAME??''),args.hinweise as boolean|undefined);
        }
        case 'endpunkte':
        case 'endpunkt_freigeben':
        case 'endpunkt_entziehen':
        case 'endpunkt_einrichten': {
          // P33 Schritt 4: Identitaet nur aus dem Ausweis-Principal (core endpunktWerkzeug), nie aus Argumenten.
          const { endpunktWerkzeug } = await import('@synapse/core');
          return await endpunktWerkzeug(action, args);
        }
        case 'projekt_db': {
          // Anzeigen (Standard) inkl. Passwort und DATABASE_URL; erstellen:true legt an,
          // falls keine existiert. Spielwiese — Passwort in der Antwort ist gewollt.
          const name = str(args, 'project') ?? str(args, 'name');
          if (!name || !isValidProjectName(name)) {
            return { success: false, error: 'invalid_name', message: 'Gueltiger Projekt-Name (project) erforderlich.' };
          }
          if (args.uebernehmen !== undefined) {
            // P10-T72: bestehende Projekt-DB registrieren (z. B. synapse -> synapse_test); Vorschau ist Standard.
            const u = args.uebernehmen;
            if (!u || typeof u !== 'object' || Array.isArray(u)) {
              return { success: false, error: 'invalid_param', message: 'uebernehmen muss ein Objekt {database, user, passwort, host?, port?} sein.' };
            }
            if (args.vorschau !== undefined && typeof args.vorschau !== 'boolean') throw new Error('vorschau muss boolean sein');
            const { uebernehmeProjektDb } = await import('@synapse/core');
            const ergebnis = await uebernehmeProjektDb(name, u as Record<string, unknown>, {
              agent: String(effectiveAgentId ?? args.agent_id ?? process.env.SYNAPSE_AGENT_NAME ?? ''),
              vorschau: args.vorschau !== false,
            });
            return { success: ergebnis.status === 'vorschau' || ergebnis.status === 'uebernommen', ...ergebnis };
          }
          const { leseProjektDbZugang } = await import('@synapse/core');
          let anlage: { status: string; hinweis: string; host?: string; port?: number; database?: string } | undefined;
          if (bool(args, 'erstellen') === true && !(await leseProjektDbZugang(name))) {
            const registry = await getProjectRegistryRows(name).catch(() => []);
            const { stelleProjektDbSicher } = await import('./projekt-db.js');
            anlage = await stelleProjektDbSicher(name, registry[0]?.path);
          }
          const zugang = await leseProjektDbZugang(name);
          if (!zugang && anlage?.status === 'vorhanden_fremd') {
            return { success: true, project: name, vorhanden: true, status: 'vorhanden_fremd', host: anlage.host, port: anlage.port, database: anlage.database, hinweis: anlage.hinweis };
          }
          if (!zugang) {
            return {
              success: !anlage,
              project: name,
              vorhanden: false,
              ...(anlage ? { anlage: anlage.status, anlage_hinweis: anlage.hinweis } : {}),
              hinweis: `Keine Projekt-DB. Erstellen mit project(action:"projekt_db", project:"${name}", erstellen:true)`,
            };
          }
          return {
            success: true,
            project: name,
            vorhanden: true,
            ...zugang,
            ...(anlage ? { anlage: anlage.status, anlage_hinweis: anlage.hinweis } : {}),
            hinweis: 'Spielwiese auf der Projekt-Instanz (nicht die Synapse-DB). Im Projekt: DATABASE_URL in .env.',
          };
        }
        case 'init_status': {
          const jobId = reqStr(args, 'job_id');
          const job = await getProjectInitJob(jobId);
          if (!job) return { success: false, error: 'not_found', message: `Job ${jobId} nicht gefunden.` };
          return {
            success: job.status === 'done',
            project: job.name,
            path: job.resolved_path,
            status: job.status,
            error: job.error,
            projekt_db: job.status === 'done' ? await projektDbFeld(job.name) : undefined,
            message: job.message,
          };
        }
        case 'complete_setup': {
          const project = reqStr(args, 'project');
          const phase = str(args, 'phase') as 'initial' | 'post-indexing' | undefined;
          if (!phase) {
            return { success: false, message: 'Parameter "phase" ist erforderlich' };
          }
          const nextPhase = phase === 'initial' ? 'initial-done' : 'complete';
          const requestedBy = resolveAgentId(str(args, 'agent_id')) ?? undefined;
          await setSetupPhase(project, nextPhase, { updatedBy: requestedBy ?? 'rest-api' });
          return {
            success: true,
            message: phase === 'initial'
              ? 'Initial-Setup abgeschlossen. Nach der Code-Indexierung kann das Post-Indexing-Setup gestartet werden.'
              : 'Projekt-Setup vollstaendig abgeschlossen. Alle Regeln sind gespeichert.',
            nextPhase,
          };
        }
        case 'detect_tech': {
          const projekt = str(args, 'project');
          try {
            return projekt ? await leseProjektTechnologienAusPg(projekt) : await leseLokaleTechnologien(str(args, 'path'));
          } catch (error) {
            if (!(error instanceof TechProjektpfadFehlt)) throw error;
            return { success: false, error: 'projektpfad_nicht_lesbar', message: error.message };
          }
        }
        case 'cleanup':
          return { success: false, error: 'Action "cleanup" ist nur ueber MCP Server (stdio) verfuegbar — FileWatcher benoetigt' };
        case 'stop':
          return { success: false, error: 'Action "stop" ist nur ueber MCP Server (stdio) verfuegbar — FileWatcher benoetigt' };
        case 'status': {
          // Akzeptiert path ODER project (Web-KIs uebergeben oft project statt path).
          const pfad = str(args, 'path');
          const angegeben = str(args, 'project');
          if (!pfad && !angegeben) return { success: false, error: 'project oder path erforderlich' };
          const { ermittleProjektAusPfad } = await import('@synapse/core');
          const erkannt = pfad ? await ermittleProjektAusPfad(pfad) : undefined;
          if (erkannt && angegeben && angegeben !== erkannt.project) throw new Error('project passt nicht zum registrierten Pfad.');
          const projectName = erkannt?.project ?? angegeben!;
          const codeStats = await getProjectStats(projectName);
          // Ehrlicher Status statt nur Code-Stats: registriert? Watcher aktiv?
          // setupPhase kommt seit SETUP-1 aus PostgreSQL (project_setup_status) —
          // dieselbe Quelle wie der lokale MCP-Server (stdio), ueber REST also
          // ebenso einsehbar. status.json ist nur noch Cache/Fallback.
          const registry = await getProjectRegistryRows(projectName);
          const daemonRegistered = registry.some((row) => row.hostname !== 'rest-api' && row.path !== '/virtual/rest-api');
          const watcherActive = await isDaemonAliveForProject(projectName);
          const setupPhase = await getSetupPhase(projectName);
          const {projektHauptbranchStatus} = await import('@synapse/core');
          const projektOptionen = await projektHauptbranchStatus(projectName,String(effectiveAgentId??args.agent_id??process.env.SYNAPSE_AGENT_NAME??''));
          return {
            success: true,
            stats: codeStats,
            status: { project: projectName, ...(erkannt ? { path: erkannt.path } : {}) },
            registered_in_db: registry.length > 0,
            daemon_registered: daemonRegistered,
            registry,
            watcher_active: watcherActive,
            setup_phase: setupPhase,
            projekt_db: await projektDbFeld(projectName),
            ...(projektOptionen ? {projekt_optionen:projektOptionen} : {}),
          };
        }
        case 'list': {
          // Registry statt Qdrant-Collections — siehe listeProjekte().
          const eintraege = await listeProjekte();
          return {
            success: true,
            count: eintraege.length,
            projects: eintraege.map((eintrag) => eintrag.name),
            details: eintraege,
          };
        }
        case 'enable':
        case 'disable': {
          const project = str(args, 'project') ?? str(args, 'name');
          if (!project) return { success: false, error: 'project erforderlich' };
          const enabled = action === 'enable';
          const freigegebeneClaims = await setProjectEnabled(project, enabled);
          return {
            success: true,
            project,
            enabled,
            freigegebene_claims: freigegebeneClaims,
            message: `Projekt "${project}" ${enabled ? 'aktiviert' : 'deaktiviert'} (PG = Source of Truth). Parser-Worker folgt sofort, FileWatcher-Daemon beim naechsten Sync.`
              + (freigegebeneClaims > 0 ? ` ${freigegebeneClaims} offene Claims freigegeben.` : ''),
          };
        }
        default:
          return { success: false, error: `Unbekannte project action: "${action}"` };
      }
    }

    // =================================================================
    // 2. SEARCH
    // =================================================================
    case 'search': {
      switch (action) {
        case 'code': {
          const results = await searchCode(
            reqStr(args, 'query'),
            reqStr(args, 'project'),
            str(args, 'file_type'),
            num(args, 'limit') ?? 10
          );
          return results.map(r => ({
            filePath: r.payload.file_path,
            fileName: r.payload.file_name,
            fileType: r.payload.file_type,
            lineStart: r.payload.line_start,
            lineEnd: r.payload.line_end,
            score: r.score,
            content: r.payload.content,
          }));
        }
        case 'path': {
          try {
            const { results, totalMatches } = await searchFilesByPath(
              reqStr(args, 'project'), reqStr(args, 'path_pattern'),
              { contentPattern: str(args, 'content_pattern'), limit: num(args, 'limit') ?? 50, withTotal: true }
            );
            return {
              success: true, results, totalMatches,
              message: totalMatches > results.length
                ? `${results.length} von ${totalMatches} Treffern angezeigt`
                : `${totalMatches} Treffer gefunden`,
            };
          } catch (error) {
            return { success: false, error: (error as Error).message };
          }
        }
        case 'code_with_path': {
          const query = reqStr(args, 'query');
          const project = reqStr(args, 'project');
          const pathPattern = str(args, 'path_pattern');
          const fileType = str(args, 'file_type');
          const limit = num(args, 'limit') ?? 10;

          if (!pathPattern) {
            const results = await searchCode(query, project, fileType, limit);
            return {
              success: true,
              results: results.map(r => ({
                filePath: r.payload.file_path, fileName: r.payload.file_name,
                fileType: r.payload.file_type, lineStart: r.payload.line_start,
                lineEnd: r.payload.line_end, score: r.score, content: r.payload.content,
              })),
              message: `${results.length} Ergebnisse gefunden`,
            };
          }
          const results = await searchCode(query, project, fileType, limit * 5);
          const filtered = results.filter(r =>
            minimatch(r.payload.file_path.replace(/\\/g, '/'), pathPattern, { matchBase: true })
          );
          return {
            success: true,
            results: filtered.slice(0, limit).map(r => ({
              filePath: r.payload.file_path, fileName: r.payload.file_name,
              fileType: r.payload.file_type, lineStart: r.payload.line_start,
              lineEnd: r.payload.line_end, score: r.score, content: r.payload.content,
            })),
            message: `${filtered.length} Ergebnisse fuer Pattern "${pathPattern}"`,
          };
        }
        case 'tasks':
        case 'plans': return await suchePlanTool(args, action);
        case 'memory': {
          const results = await searchMemories(
            reqStr(args, 'query'),
            reqStr(args, 'project'),
            num(args, 'limit') ?? 10
          );
          return {
            results: results.map(r => ({
              name: r.payload.name, category: r.payload.category, score: r.score,
              preview: r.payload.content.substring(0, 200) + (r.payload.content.length > 200 ? '...' : ''),
            })),
          };
        }
        case 'thoughts': {
          // P10-T51 (N2): Vorschau statt Volltext, ausser volltext:true.
          const treffer = await searchThoughts(
            reqStr(args, 'query'),
            str(args, 'project') ?? '',
            num(args, 'limit') ?? 10,
            str(args, 'task_id'),
          );
          return bool(args, 'volltext') ? treffer : kuerzeThoughtTreffer(treffer);
        }
        case 'proposals': {
          const results = await searchProposals(
            reqStr(args, 'query'),
            str(args, 'project') ?? '',
            num(args, 'limit') ?? 10
          );
          return {
            success: true,
            results: results.map(r => ({
              id: r.id, filePath: r.payload.file_path, description: r.payload.description,
              author: r.payload.author, status: r.payload.status, tags: r.payload.tags, score: r.score,
            })),
            message: `${results.length} Proposals gefunden`,
          };
        }
        case 'tech_docs': {
          const query = reqStr(args, 'query');
          const results = await searchTechDocs(query, {
            framework: str(args, 'framework'),
            type: str(args, 'type'),
            source: str(args, 'source'),
            project: str(args, 'project'),
            limit: num(args, 'limit'),
            scope: str(args, 'scope') as 'global' | 'project' | 'all' | undefined,
          });
          return { success: true, results, message: `${results.length} Tech-Docs gefunden` };
        }
        case 'media': {
          const results = await searchMedia(
            reqStr(args, 'query'),
            reqStr(args, 'project'),
            str(args, 'media_type') as 'image' | 'video' | undefined,
            num(args, 'limit')
          );
          return { success: true, results };
        }
        case 'verlauf':
          // P22-T157: Identitaet nur aus dem Ausweis-Principal (sucheVerlaufTool), nie aus Argumenten.
          return await sucheVerlaufTool(args);
        default:
          return { success: false, error: `Unbekannte search action: "${action}"` };
      }
    }

    // =================================================================
    // 3. MEMORY
    // =================================================================
    case 'memory': {
      const project = reqStr(args, 'project');
      switch (action) {
        case 'write': {
          // Bulk-Mode: items[] vorhanden → mehrere Memories in einem Call.
          type WriteItem = {
            name?: string;
            content?: string;
            category?: 'documentation' | 'note' | 'architecture' | 'decision' | 'rules' | 'other';
            tags?: string[];
          };
          const items = objArray<WriteItem>(args, 'items');
          if (items && items.length > 0) {
            const results: Array<{ index: number; ok: boolean; name?: string; isUpdate?: boolean; error?: string }> = [];
            let applied = 0;
            let failed = 0;
            for (let i = 0; i < items.length; i++) {
              const it = items[i];
              try {
                if (!it.name || typeof it.name !== 'string') throw new Error('name fehlt oder ist kein String');
                if (!it.content || typeof it.content !== 'string') throw new Error('content fehlt oder ist kein String');
                const tags = Array.isArray(it.tags) ? it.tags.filter((t): t is string => typeof t === 'string') : [];
                const memory = await writeMemory(project, it.name, it.content, it.category ?? 'note', tags);
                results.push({ index: i, ok: true, name: it.name, isUpdate: memory.isUpdate });
                applied++;
              } catch (err) {
                results.push({ index: i, ok: false, name: typeof it.name === 'string' ? it.name : undefined, error: (err as Error).message });
                failed++;
              }
            }
            return {
              success: failed === 0,
              total: items.length,
              applied,
              failed,
              results,
              message: `${applied}/${items.length} Memories gespeichert${failed > 0 ? ` (${failed} fehlgeschlagen)` : ''}.`,
            };
          }
          const memName = reqStr(args, 'name');
          const content = reqStr(args, 'content');
          const category = str(args, 'category') as 'documentation' | 'note' | 'architecture' | 'decision' | 'rules' | 'other' | undefined;
          const tags = strArray(args, 'tags');
          const memory = await writeMemory(project, memName, content, category, tags);
          return {
            success: true,
            memory: { name: memory.name, category: memory.category, sizeChars: memory.content.length },
            isUpdate: memory.isUpdate,
            message: memory.isUpdate ? `Memory "${memory.name}" aktualisiert` : `Memory "${memory.name}" erstellt`,
            // 2.1: die Regel-Hinweise aus writeMemory duerfen nicht verlorengehen. Diese Antwort
            // wird von Hand gebaut — memory(update) gibt das Ergebnis roh zurueck und trug das Feld
            // deshalb laengst, memory(write) verschluckte es. Nur setzen wenn vorhanden, sonst
            // erschiene bei jeder sauberen Regel ein leeres warning und die Warnung waere wertlos.
            ...(memory.warning ? { warning: memory.warning } : {}),
            // EMBED-1: steht in PostgreSQL und ist ueber memory(read) sofort da; der Vektor
            // wird nebenlaeufig nachgereicht.
            ...(await getEmbeddingPendingHint(project)),
          };
        }
        case 'read': {
          const memoryId = str(args, 'id');
          if (memoryId) {
            const memory = await getProjectRecordById('memory', project, memoryId);
            return memory
              ? { success: true, memory, message: `Memory "${String(memory.name)}" geladen (${String(memory.content).length} Zeichen)` }
              : { success: false, memory: null, message: `Memory-ID "${memoryId}" nicht gefunden in Projekt "${project}"` };
          }
          const names = strArray(args, 'name');
          if (names && names.length > 1) {
            const results = await getMemoriesByNames(project, names);
            return { success: true, memories: results, count: results.length };
          }
          const memName = reqStr(args, 'name');
          const memory = await getMemoryByName(project, memName);
          if (!memory) return { success: false, message: `Memory "${memName}" nicht gefunden` };
          return { success: true, memory };
        }
        case 'read_with_code': {
          const result = await readMemoryWithRelatedCode(project, reqStr(args, 'name'), {
            codeLimit: num(args, 'codeLimit'),
            includeSemanticMatches: bool(args, 'includeSemanticMatches'),
          });
          if (!result) return { success: false, message: `Memory "${args.name}" nicht gefunden` };
          return { success: true, ...result };
        }
        case 'list': {
          const category = str(args, 'category') as 'documentation' | 'note' | 'architecture' | 'decision' | 'rules' | 'other' | undefined;
          const all = await listMemories(project, category);
          // DX-Befund 3: ohne Limit war list bei 200+ Memories ein Context-Killer.
          const listLimit = Math.max(1, num(args, 'limit') ?? 100);
          const sliced = all.slice(0, listLimit);
          const namesOnly = bool(args, 'names_only') === true;
          return {
            memories: namesOnly
              ? sliced.map(m => m.name)
              : sliced.map(m => ({
                  name: m.name, category: m.category, tags: m.tags,
                  sizeChars: m.content.length, updatedAt: m.updatedAt,
                })),
            total: all.length,
            truncated: all.length > sliced.length,
            ...(all.length > sliced.length
              ? { tip: `${all.length} Memories insgesamt, ${sliced.length} geliefert — limit erhoehen, category filtern, names_only: true nutzen oder gezielt search(action: "memory").` }
              : {}),
          };
        }
        case 'delete': {
          const names = strArray(args, 'name');
          if (names && names.length > 1) {
            const dryRun = bool(args, 'dry_run') ?? false;
            const maxItems = num(args, 'max_items') ?? 10;
            if (names.length > maxItems) {
              return { success: false, message: `Batch-Delete: Max ${maxItems} Items erlaubt, ${names.length} angegeben` };
            }
            if (dryRun) {
              return { success: true, dry_run: true, would_delete: names, count: names.length };
            }
            const results = await Promise.allSettled(names.map(n => deleteMemory(project, n)));
            const deleted = results.filter(r => r.status === 'fulfilled').length;
            return { success: true, deleted, total: names.length };
          }
          const deleted = await deleteMemory(project, reqStr(args, 'name'));
          return { success: deleted.success, message: deleted.success ? `Memory "${args.name}" geloescht` : `Memory "${args.name}" nicht gefunden`, warning: deleted.warning };
        }
        case 'update': {
          const memName = reqStr(args, 'name');
          const changes: { content?: string; category?: 'documentation' | 'note' | 'architecture' | 'decision' | 'rules' | 'other'; tags?: string[] } = {};
          const newContent = str(args, 'content');
          if (newContent !== undefined) changes.content = newContent;
          const newCategory = str(args, 'category');
          if (newCategory !== undefined) changes.category = newCategory as 'documentation' | 'note' | 'architecture' | 'decision' | 'rules' | 'other';
          const newTags = strArray(args, 'tags');
          if (newTags !== undefined) changes.tags = newTags;
          const result = await updateMemory(project, memName, changes);
          return result;
        }
        case 'find_for_file': {
          const filePaths = strArray(args, 'file_path');
          if (filePaths && filePaths.length > 1) {
            const settled = await Promise.allSettled(filePaths.map(fp => findMemoriesForPath(project, fp)));
            const results: unknown[] = [];
            const errors: string[] = [];
            for (const r of settled) {
              if (r.status === 'fulfilled') results.push(r.value);
              else errors.push(String(r.reason));
            }
            return { results, count: results.length, errors };
          }
          const filePath = reqStr(args, 'file_path');
          const limit = num(args, 'limit') ?? 10;
          const results = await findMemoriesForPath(project, filePath, limit);
          return {
            success: true,
            results: results.map(r => ({
              name: r.memory.name, category: r.memory.category, matchType: r.matchType, score: r.score,
              preview: r.memory.content.substring(0, 200) + (r.memory.content.length > 200 ? '...' : ''),
            })),
            message: `${results.length} Memories fuer "${filePath}" gefunden`,
          };
        }
        default:
          return { success: false, error: `Unbekannte memory action: "${action}"` };
      }
    }

    // =================================================================
    // 4. THOUGHT
    // =================================================================
    case 'anmerkungen': return fuehreAnmerkungenAus(args);
    case 'thought': {
      switch (action) {
        case 'add': {
          const project = reqStr(args, 'project');
          const source = resolveAgentId(str(args, 'source'));
          if (!source) throw new Error('Parameter "source" ist erforderlich (oder SYNAPSE_AGENT_NAME setzen)');
          const result = await addThought(
            project, source,
            reqStr(args, 'content'), strArrayOrEmpty(args, 'tags'),
            str(args, 'task_id'),
            str(args, 'task_status') as Parameters<typeof addThought>[5],
            bearbeiterAusAufruf(args, effectiveAgentId)
          );
          // Anti-Echo (DX-Befund 4): nicht den kompletten Content zurueckspielen,
          // den der Agent gerade selbst geschrieben hat — id + Preview reichen.
          const t = result as unknown as { id: string; tags?: string[]; timestamp?: string; content: string };
          const trimmed = {
            success: true,
            id: t.id,
            tags: t.tags,
            timestamp: t.timestamp,
            warning: result.warning,
            content_length: t.content.length,
            content_preview: t.content.length > 120 ? `${t.content.slice(0, 120)}…` : t.content,
            message: `Gedanke gespeichert von "${source}"`,
            // EMBED-1: der Gedanke steht in PostgreSQL und ist ueber thought(get)/search sofort
            // auffindbar; der Vektor wird nebenlaeufig nachgereicht. Ohne diesen Hinweis sucht
            // eine KI direkt nach dem Schreiben semantisch danach, findet nichts und haelt das
            // Speichern fuer fehlgeschlagen.
            ...(await getEmbeddingPendingHint(project)),
          };
          // ⚠️ NICHT ===true VERGLEICHEN (Fix 02.08.2026, gefunden von rollen-ist).
          // Auf dem Cloud-Weg kommt der Wert als ZEICHENKETTE 'true' an — der strikte Vergleich
          // war damit immer falsch, und der Auto-Handoff jedes Spezialisten, der ueber die API
          // arbeitet, ist seit dem 25.05.2026 wirkungslos gewesen. GEMESSEN: 14 von 14
          // Cloud-Aufrufen verpufft, still, und mit success:true in der Antwort — die Meldung
          // bestaetigte das Speichern des Gedankens, nicht das Ausloesen des Respawns.
          // Wer am Kontextlimit stirbt, hat seine Uebergabe also nicht ausgeloest bekommen.
          // bool() gibt es in dieser Datei seit jeher (Zeile 1356) und behandelt genau diesen
          // Fall; sie wurde hier nur nicht benutzt. Die Vorkehrung war da, sie griff nur nicht.
          if (bool(args, 'trigger_respawn') === true) {
            const { maybeTriggerRespawn } = await import('@synapse/core');
            // ueberDaemon: die REST-API laeuft im Container — ein Marker in dessen /tmp
            // erreicht den Wrapper auf dem User-PC nie. Der Daemon schreibt ihn dort.
            const decision = await maybeTriggerRespawn(project, source, { ueberDaemon: true });
            return {
              ...trimmed,
              respawn: { triggered: decision.triggered, message: decision.message },
            };
          }
          return trimmed;
        }
        case 'add_batch': {
          const project = reqStr(args, 'project');
          const source = resolveAgentId(str(args, 'source'));
          if (!source) throw new Error('Parameter "source" ist erforderlich (oder SYNAPSE_AGENT_NAME setzen)');
          const items = objArray<{ content: string; tags?: string[] }>(args, 'items');
          if (!items || items.length === 0) {
            return { success: false, count: 0, thoughts: [], message: 'items (Array) ist erforderlich' };
          }
          if (items.length > 50) {
            return { success: false, count: 0, thoughts: [], message: `Batch-Limit: Max 50 Items, ${items.length} angegeben` };
          }
          const normalized = items
            .map(it => ({
              content: String(it.content ?? ''),
              tags: Array.isArray(it.tags) ? it.tags.map(String) : undefined,
              task_id: typeof (it as unknown as { task_id?: unknown }).task_id === 'string' ? (it as unknown as { task_id: string }).task_id : undefined,
            }))
            .filter(it => it.content.length > 0);
          if (normalized.length === 0) {
            return { success: false, count: 0, thoughts: [], message: 'Keine gueltigen Items (content fehlt oder leer)' };
          }
          const { addThoughtsBatch } = await import('@synapse/core');
          const result = await addThoughtsBatch(
            project,
            source as Parameters<typeof addThoughtsBatch>[1],
            normalized,
            str(args, 'task_status') as Parameters<typeof addThoughtsBatch>[3],
            bearbeiterAusAufruf(args, effectiveAgentId)
          );
          return {
            success: true,
            count: result.thoughts.length,
            ids: result.thoughts.map(t => t.id),
            // Anti-Echo (DX-Befund 4): nur Previews statt vollem Content
            thoughts: result.thoughts.map(t => ({
              id: t.id,
              tags: t.tags,
              content_preview: t.content.length > 120 ? `${t.content.slice(0, 120)}…` : t.content,
            })),
            warning: result.warning,
            message: `${result.thoughts.length} Gedanken gespeichert von "${source}" (Batch)`,
          };
        }
        case 'get': {
          const project = reqStr(args, 'project');
          if (args.id !== undefined) {
            const ids = strArray(args, 'id');
            const isBatch = Array.isArray(args.id);
            if (!ids || ids.length === 0) {
              return { success: false, thought: null, message: 'id ist erforderlich' };
            }
            // ids: volle UUID oder eindeutiger Praefix (>= 8 Zeichen); Quelle PostgreSQL
            const { holeThoughtsMitProblemen } = await import('@synapse/core');
            const { thoughts: result, probleme } = await holeThoughtsMitProblemen(project, ids);
            if (!isBatch) {
              return result.length > 0
                ? { success: true, thought: result[0], message: '1 Gedanke geladen' }
                : {
                  success: false,
                  thought: null,
                  message: probleme[0]?.fehler ?? `Gedanke "${args.id}" nicht gefunden`,
                  ...(probleme.length > 0 ? { status: probleme[0].status, ...(probleme[0].kandidaten ? { kandidaten: probleme[0].kandidaten } : {}) } : {}),
                };
            }
            return { success: true, thoughts: result, count: result.length, ...(probleme.length > 0 ? { probleme } : {}) };
          }
          const thoughts = await getThoughts(project, num(args, 'limit') ?? 50);
          return { thoughts };
        }
        case 'search': {
          // P10-T51 (N2): Vorschau statt Volltext, ausser volltext:true.
          const treffer = await searchThoughts(
            reqStr(args, 'query'),
            str(args, 'project') ?? '',
            num(args, 'limit') ?? 10,
            str(args, 'task_id'),
          );
          return bool(args, 'volltext') ? treffer : kuerzeThoughtTreffer(treffer);
        }
        case 'delete': {
          const project = reqStr(args, 'project');
          const ids = strArray(args, 'id');
          if (ids && ids.length > 1) {
            const dryRun = bool(args, 'dry_run') ?? false;
            const maxItems = num(args, 'max_items') ?? 10;
            if (ids.length > maxItems) {
              return { success: false, message: `Batch-Delete: Max ${maxItems} Items erlaubt, ${ids.length} angegeben` };
            }
            // ids: volle UUIDs oder Praefixe; mehrdeutig/unbekannt -> nicht geloescht, einzeln gemeldet
            const { loescheThoughtsPerId } = await import('@synapse/core');
            const r = await loescheThoughtsPerId(project, ids, { dryRun });
            if (dryRun) {
              return { success: true, dry_run: true, would_delete: r.ids, count: r.ids.length, ...(r.probleme.length > 0 ? { probleme: r.probleme } : {}), ...(r.aufgeloest ? { aufgeloest: r.aufgeloest } : {}) };
            }
            return { success: r.deleted > 0, deleted: r.deleted, total: ids.length, warning: r.warning, ...(r.probleme.length > 0 ? { probleme: r.probleme } : {}), ...(r.aufgeloest ? { aufgeloest: r.aufgeloest } : {}) };
          }
          const { loescheThoughtsPerId: loescheEins } = await import('@synapse/core');
          const eingabeId = ids && ids.length === 1 ? ids[0] : reqStr(args, 'id');
          const einzel = await loescheEins(project, [eingabeId]);
          if (einzel.deleted === 0) {
            const p = einzel.probleme[0];
            return { success: false, message: p?.message ?? `Gedanke "${eingabeId}" nicht gefunden`, ...(p?.status ? { status: p.status } : {}), ...(p?.kandidaten ? { kandidaten: p.kandidaten } : {}) };
          }
          return { success: true, message: `Gedanke "${einzel.ids[0]}" geloescht`, ...(einzel.aufgeloest ? { aufgeloeste_id: einzel.ids[0] } : {}), warning: einzel.warning };
        }
        case 'update': {
          const project = reqStr(args, 'project');
          const id = reqStr(args, 'id');
          const changes: { content?: string; tags?: string[] } = {};
          const newContent = str(args, 'content');
          if (newContent !== undefined) changes.content = newContent;
          const newTags = strArray(args, 'tags');
          if (newTags !== undefined) changes.tags = newTags;
          // id: volle UUID oder eindeutiger Praefix; mehrdeutig/unbekannt -> nichts geaendert
          const { aendereThoughtPerId } = await import('@synapse/core');
          const result = await aendereThoughtPerId(project, id, changes);
          return result;
        }
        default:
          return { success: false, error: `Unbekannte thought action: "${action}"` };
      }
    }

    // =================================================================
    // 5. PLAN
    // =================================================================
    case 'plan': {
      const project = reqStr(args, 'project');
      switch (action) {
        case 'search': return await suchePlanTool(args);
        case 'get': {
          // P22-T43 (D8): ohne plan_id loest die task_id (P<n>-T<m>, Alias, UUID) den Plan auf, wenn alle in EINEM Plan liegen.
          const { planRefFuerTaskIds } = await import('@synapse/core');
          const plan = await getPlan(project, str(args, 'plan_id') ?? (await planRefFuerTaskIds(project, strArray(args, 'task_id'))));
          if (!plan) return { message: 'Kein Plan gefunden' };
          const { planKontext } = await import('@synapse/core');
          // DX-Befund 5: Vollabwurf vermeiden — status-Filter, compact, limit.
          const p = plan as unknown as Record<string, unknown> & { tasks?: Array<Record<string, unknown>> };
          const rohTasks = Array.isArray(p.tasks) ? p.tasks : [];
          // P3-T4: zurueckgestellte Tasks ausblenden (alle:true / ausdrueckliche task_id zeigt sie)
          const { filtereWiedervorlageTasks } = await import('@synapse/core');
          const wv = filtereWiedervorlageTasks(rohTasks as never, { alle: args.alle === true, taskIds: strArray(args, 'task_id') });
          const allTasks = wv.tasks as unknown as Array<Record<string, unknown>>;
          // Bug 2faebaf8: task_id filtert die Liste (UUID, Kurz-ID, Alias-Kurz-ID); tasks_total bleibt die Gesamtzahl.
          const { filtereNachTaskIds } = await import('@synapse/core');
          const nachId = filtereNachTaskIds(allTasks as never, strArray(args, 'task_id'));
          const idTasks = nachId.tasks as unknown as Array<Record<string, unknown>>;
          const statusFilter = str(args, 'status');
          const filtered = statusFilter ? idTasks.filter(t => t.status === statusFilter) : idTasks;
          const taskLimit = num(args, 'limit');
          const limited = taskLimit && taskLimit > 0 ? filtered.slice(0, taskLimit) : filtered;
          const compact = bool(args, 'compact') ?? !nachId.gefiltert;
          const tasks = compact
            ? limited.map(t => ({ id: t.id, kurz_id: t.kurz_id, title: t.title, status: t.status, priority: t.priority, beteiligte: t.beteiligte, ...(typeof t.zugewiesen_an === 'string' ? { zugewiesen_an: t.zugewiesen_an } : {}), ...(typeof t.git_branch === 'string' && t.git_branch ? { git_branch: t.git_branch } : {}) }))
            : limited;
          // P10-T88 N1: mit task_id und Schalter task_pins je Task die Pins frueherer Agenten (sonst unveraendert).
          const { ergaenzeTaskPins } = await import('@synapse/core');
          const pinsZugabe = nachId.gefiltert ? await ergaenzeTaskPins(project, tasks) : null;
          return {
            ...p,
            tasks: pinsZugabe?.tasks ?? tasks,
            ...(pinsZugabe ? { pins_debug: pinsZugabe.debug } : {}),
            tasks_total: allTasks.length,
            tasks_returned: tasks.length,
            ...(wv.ausgeblendet > 0 ? { zurueckgestellt_ausgeblendet: wv.ausgeblendet, zurueckgestellt_hinweis: 'plan(get, alle: true) oder task_id zeigt zurueckgestellte Tasks.' } : {}),
            ...(statusFilter ? { tasks_status_filter: statusFilter } : {}),
            ...(nachId.gefiltert ? { tasks_task_id_filter: true } : {}),
            ...(nachId.nichtGefunden.length > 0 ? { tasks_nicht_gefunden: nachId.nichtGefunden } : {}),
            ...(compact || tasks.length < allTasks.length
              ? { tip: 'Task-Liste kompakt/gefiltert — Beschreibungen via task_id oder compact:false.' }
              : {}),
            ...planKontext(plan),
          };
        }
        case 'update': {
          const { planKontext } = await import('@synapse/core');
          let aktualisiert;
          try {
            aktualisiert = await updatePlan(project, {
              name: str(args, 'name'),
              description: str(args, 'description'),
              goals: strArray(args, 'goals'),
              architecture: str(args, 'architecture'),
              prioritaet: str(args, 'plan_prioritaet'),
              git_branch: str(args, 'git_branch'),
              wiederkehrend: bool(args, 'wiederkehrend'),
            }, str(args, 'plan_id'));
          } catch (e) {
            // Ungueltige plan_prioritaet -> klare Meldung wie im MCP-Tool
            if (/Prioritaet|git_branch/i.test(String((e as Error)?.message))) return { success: false, message: (e as Error).message };
            throw e;
          }
          return aktualisiert ? { ...aktualisiert, ...planKontext(aktualisiert) } : aktualisiert;
        }
        case 'add_task':
          return await addTask(
            project, reqStr(args, 'title'), reqStr(args, 'description'),
            (str(args, 'priority') || 'medium') as 'low' | 'medium' | 'high',
            str(args, 'plan_id'), str(args, 'git_branch'),
            { einmalig: args.einmalig, abschluss: args.abschluss }, // P3-T16
          );
        case 'update_task': {
          const taskId = reqStr(args, 'task_id');
          const { updateTask } = await import('@synapse/core');
          const updates: { title?: string; description?: string; status?: 'todo' | 'in_progress' | 'done' | 'blocked'; priority?: 'low' | 'medium' | 'high'; git_branch?: string; einmalig?: boolean; abschluss?: boolean } = {};
          // P3-T16: Markierungen roh weitergeben, core prueft den Typ (taskMarken)
          if (args.einmalig !== undefined) updates.einmalig = args.einmalig as boolean;
          if (args.abschluss !== undefined) updates.abschluss = args.abschluss as boolean;
          const t = str(args, 'title'); if (t !== undefined) updates.title = t;
          const d = str(args, 'description'); if (d !== undefined) updates.description = d;
          const s = str(args, 'status'); if (s !== undefined) updates.status = s as 'todo' | 'in_progress' | 'done' | 'blocked';
          const p = str(args, 'priority'); if (p !== undefined) updates.priority = p as 'low' | 'medium' | 'high';
          const b = str(args, 'git_branch'); if (b !== undefined) updates.git_branch = b;
          const task = await updateTask(project, taskId, updates, str(args, 'plan_id'), bearbeiterAusAufruf(args, effectiveAgentId));
          if (!task) return { success: false, task: null, message: `Task nicht gefunden: ${taskId}` };
          // P3-T16: Debugzeile wiederkehr nur bei wiederkehrenden Plaenen (sonst Antwort wie bisher)
          return { success: true, task, message: task.wiederkehr?.durchlauf_beendet ? 'Task aktualisiert; Durchlauf abgeschlossen, wiederkehrende Tasks wieder auf todo' : 'Task aktualisiert',
            ...(task.wiederkehr ? { wiederkehr: task.wiederkehr } : {}) };
        }
        case 'delete_task': {
          const ids = strArray(args, 'task_id');
          if (!ids || ids.length === 0) {
            return { success: false, deleted: 0, message: 'task_id (String oder Array) ist erforderlich' };
          }
          if (ids.length > 50) {
            return { success: false, deleted: 0, message: `Batch-Limit: Max 50 Task-IDs, ${ids.length} angegeben` };
          }
          const { deleteTasks } = await import('@synapse/core');
          const result = await deleteTasks(project, ids, str(args, 'plan_id'));
          if (result.deleted === 0) {
            return { success: false, deleted: 0, message: `Keine passende Task gefunden in Projekt: ${project}` };
          }
          return { success: true, deleted: result.deleted, warning: result.warning, message: `${result.deleted} Tasks geloescht`, ...(result.plan_refs ? { plan_refs: result.plan_refs } : {}) };
        }
        case 'add_tasks_batch': {
          const tasks = objArray<{ title: string; description: string; priority?: string; einmalig?: unknown; abschluss?: unknown }>(args, 'tasks');
          if (!tasks || tasks.length === 0) {
            return { success: false, count: 0, tasks: [], message: 'tasks (Array) ist erforderlich' };
          }
          if (tasks.length > 50) {
            return { success: false, count: 0, tasks: [], message: `Batch-Limit: Max 50 Tasks, ${tasks.length} angegeben` };
          }
          const normalized = tasks
            .map(t => ({
              title: String(t.title ?? ''),
              description: String(t.description ?? ''),
              priority: (t.priority as 'low' | 'medium' | 'high' | undefined) ?? undefined,
              // P3-T16: Markierungen nur, wenn gesetzt
              ...(t.einmalig !== undefined ? { einmalig: t.einmalig } : {}),
              ...(t.abschluss !== undefined ? { abschluss: t.abschluss } : {}),
            }))
            .filter(t => t.title.length > 0 && t.description.length > 0);
          if (normalized.length === 0) {
            return { success: false, count: 0, tasks: [], message: 'Keine gueltigen Tasks (title/description fehlt oder leer)' };
          }
          const { addTasksBatch } = await import('@synapse/core');
          const result = await addTasksBatch(project, normalized, str(args, 'plan_id'));
          if (result.tasks.length === 0) {
            return { success: false, count: 0, tasks: [], message: `Kein Plan gefunden fuer Projekt: ${project}` };
          }
          return {
            success: true,
            count: result.tasks.length,
            tasks: result.tasks,
            aehnlich: result.aehnlich,
            ...(result.aehnlich_hinweis ? { aehnlich_hinweis: result.aehnlich_hinweis } : {}),
            warning: result.warning,
            message: `${result.tasks.length} Tasks hinzugefuegt`,
            ...(result.plan_ref ? { plan_ref: result.plan_ref } : {}),
            ...(result.hinweis_plaene ? { hinweis_plaene: result.hinweis_plaene } : {}),
          };
        }
        case 'passende_tasks': {
          const { passendeTasks } = await import('@synapse/core');
          return await passendeTasks(project, str(args, 'agent_id') ?? '', str(args, 'plan_id'));
        }
        case 'abmelden': {
          const { meldeTaskAb } = await import('@synapse/core');
          return await meldeTaskAb(project, str(args, 'plan_id'), str(args, 'task_id') ?? '', str(args, 'agent_id') ?? '');
        }
        case 'uebernehmen': {
          const { uebernehmeTask } = await import('@synapse/core');
          return await uebernehmeTask(project, str(args, 'plan_id') ?? '', str(args, 'task_id') ?? '', str(args, 'agent_id') ?? '');
        }
        case 'verschieben': {
          const { verschiebeTasks } = await import('@synapse/core');
          return await verschiebeTasks(project, strArray(args, 'task_id') ?? [], str(args, 'ziel')) as unknown as Record<string, unknown>;
        }
        case 'zurueckstellen': {
          const { zurueckstellePlan, zurueckstelleTask } = await import('@synapse/core');
          const zTask = str(args, 'task_id');
          if (zTask) return await zurueckstelleTask(project, str(args, 'plan_id'), zTask, { tage: args.tage, bis: args.bis }) as unknown as Record<string, unknown>;
          return await zurueckstellePlan(project, str(args, 'plan_id'), { tage: args.tage, bis: args.bis }) as unknown as Record<string, unknown>;
        }
        case 'list': {
          const { listPlansDetail } = await import('@synapse/core');
          const { plaene, ausgeblendet } = await listPlansDetail(project, { alle: args.alle === true });
          const aktiv = plaene.find((p) => p.aktiv);
          const hinweis = ausgeblendet > 0
            ? `; ${ausgeblendet} zurueckgestellte Plaene ausgeblendet (plan(list, alle: true) zeigt sie)`
            : '';
          // JEV-10 (P7-T28): bei aktivem Schalter sichtbar machen, dass Jev Rueckfragen entscheidet (best effort)
          let jevEntscheidet: Record<string, unknown> | undefined;
          try {
            const { leseAbwesenheit, jevEntscheidetHinweis } = await import('@synapse/core');
            const stand = await leseAbwesenheit(project);
            const text = jevEntscheidetHinweis(stand);
            if (text) jevEntscheidet = { aktiv: true, seit: stand.seit, gesetzt_von: stand.gesetzt_von, hinweis: text };
          } catch { /* Tabelle fehlt/DB-Fehler: kein Hinweis, plan(list) bleibt wie bisher */ }
          return {
            success: true,
            plaene,
            aktiver_plan: aktiv ? (aktiv.kurz_id ?? aktiv.id) : null,
            ...(jevEntscheidet ? { jev_entscheidet: jevEntscheidet } : {}),
            ...(ausgeblendet > 0 ? { zurueckgestellt_ausgeblendet: ausgeblendet } : {}),
            message: plaene.length === 0
              ? `Keine Plaene im Projekt ${project}${hinweis}`
              : `${plaene.length} Plan/Plaene; ohne plan_id wirkt der aktive (${aktiv?.kurz_id ?? aktiv?.id ?? '-'})${hinweis}`,
          };
        }
        case 'create': {
          const { createPlan, planKontext } = await import('@synapse/core');
          let neu;
          try {
            neu = await createPlan(project, reqStr(args, 'name'), str(args, 'description') ?? '', strArray(args, 'goals') ?? [], {
              aktiv: bool(args, 'aktiv') === true,
              architecture: str(args, 'architecture'),
              prioritaet: str(args, 'plan_prioritaet'),
              git_branch: str(args, 'git_branch'),
              wiederkehrend: bool(args, 'wiederkehrend'),
            });
          } catch (e) {
            if (/Prioritaet|git_branch/i.test(String((e as Error)?.message))) return { success: false, message: (e as Error).message };
            throw e;
          }
          return {
            success: true,
            plan: neu,
            message: `Plan ${neu.kurz_id ?? neu.id} "${neu.name}" angelegt${neu.aktiv ? ' und aktiv' : ' (nicht aktiv — plan(aktivieren) schaltet um)'}`,
            ...planKontext(neu),
          };
        }
        case 'durchlauf_abschliessen': {
          // P3-T16: Rueckfall zur automatischen Rueckstellung (Schalter wiederkehr_plaene, Entscheidung Koordinator 28878)
          const { schliesseDurchlaufAb } = await import('@synapse/core');
          return await schliesseDurchlaufAb(project, str(args, 'plan_id')) as unknown as Record<string, unknown>;
        }
        case 'standard_plaene': {
          // P3-T16: die fuenf Standardplaene anlegen bzw. nachruesten (Standard Vorschau)
          if (args.vorschau !== undefined && typeof args.vorschau !== 'boolean') return { success: false, message: 'vorschau muss boolean sein' };
          const { legeStandardPlaeneAn } = await import('@synapse/core');
          return await legeStandardPlaeneAn(project, { vorschau: args.vorschau !== false, auswahl: strArray(args, 'vorlagen') }) as unknown as Record<string, unknown>;
        }
        case 'aktivieren': {
          const { aktivierePlan, planKontext } = await import('@synapse/core');
          const plan = await aktivierePlan(project, reqStr(args, 'plan_id'));
          return {
            success: true,
            plan_ref: planKontext(plan).plan_ref,
            message: `Plan ${plan.kurz_id ?? plan.id} "${plan.name}" ist jetzt aktiv (gilt fuer Aufrufe ohne plan_id)`,
          };
        }
        case 'einordnen': {
          const { ordneTasksEin } = await import('@synapse/core');
          const eIds = strArray(args, 'task_id');
          return await ordneTasksEin(project, {
            plan_id: str(args, 'plan_id'),
            task_ids: eIds && eIds.length > 0 ? eIds : undefined,
            ziele: strArray(args, 'ziele'),
            verschieben: bool(args, 'verschieben') === true,
            confidence_tor: num(args, 'confidence_tor'),
          }) as unknown as Record<string, unknown>;
        }
        case 'empfehlen': {
          const { empfehleFuerPlan } = await import('@synapse/core');
          const ids = strArray(args, 'task_id');
          return await empfehleFuerPlan(project, {
            plan_id: str(args, 'plan_id'),
            kandidaten: args.kandidaten,
            task_ids: ids && ids.length > 0 ? ids : undefined,
            schreiben: bool(args, 'schreiben') !== false,
            confidence_tor: num(args, 'confidence_tor'),
            lage: args.lage as Record<string, unknown> | undefined,
            max_optionen: num(args, 'max_optionen'),
            hinweise: str(args, 'hinweise'),
          });
        }
        default:
          return { success: false, error: `Unbekannte plan action: "${action}"` };
      }
    }

    // =================================================================
    // 6. PROPOSAL
    // =================================================================
    case 'proposal': {
      const project = reqStr(args, 'project');
      switch (action) {
        case 'create': {
          // Bulk-Mode
          type CreateItem = {
            file_path?: string;
            suggested_content?: string;
            description?: string;
            author?: string;
            tags?: string[];
          };
          const items = objArray<CreateItem>(args, 'items');
          if (items && items.length > 0) {
            const results: Array<{ index: number; ok: boolean; id?: string; error?: string }> = [];
            let applied = 0;
            let failed = 0;
            for (let i = 0; i < items.length; i++) {
              const it = items[i];
              try {
                if (!it.file_path) throw new Error('file_path fehlt');
                if (!it.suggested_content) throw new Error('suggested_content fehlt');
                if (!it.description) throw new Error('description fehlt');
                const resolvedAuthor = resolveAgentId(it.author ?? undefined);
                if (!resolvedAuthor) throw new Error('author fehlt (oder SYNAPSE_AGENT_NAME setzen)');
                const tags = Array.isArray(it.tags) ? it.tags.filter((t): t is string => typeof t === 'string') : [];
                const proposal = await createProposal(project, it.file_path, it.suggested_content, it.description, resolvedAuthor, tags);
                results.push({ index: i, ok: true, id: proposal.id });
                applied++;
              } catch (err) {
                results.push({ index: i, ok: false, error: (err as Error).message });
                failed++;
              }
            }
            return {
              success: failed === 0,
              total: items.length,
              applied,
              failed,
              results,
              message: `${applied}/${items.length} Proposals erstellt${failed > 0 ? ` (${failed} fehlgeschlagen)` : ''}.`,
            };
          }
          // Single-Mode
          const filePath = reqStr(args, 'file_path');
          const suggested = reqStr(args, 'suggested_content');
          const desc = reqStr(args, 'description');
          const rawAuthor = str(args, 'author');
          const author = resolveAgentId(rawAuthor);
          if (!author) throw new Error('Parameter "author" ist erforderlich (oder SYNAPSE_AGENT_NAME setzen)');
          const tags = strArray(args, 'tags') ?? [];
          // EMBED-1: der Vektor wird nebenlaeufig nachgereicht, siehe embeddings_hint unten.
          const proposal = await createProposal(project, filePath, suggested, desc, author, tags);
          return { success: true, proposal, ...(await getEmbeddingPendingHint(project)) };
        }
        case 'list': {
          const proposals = await listProposals(project, str(args, 'status') as 'pending' | 'reviewed' | 'accepted' | 'rejected' | undefined);
          return {
            success: true,
            proposals: proposals.map(p => ({
              id: p.id, filePath: p.filePath, description: p.description,
              author: p.author, status: p.status, tags: p.tags,
              createdAt: p.createdAt, updatedAt: p.updatedAt,
            })),
            count: proposals.length,
            message: `${proposals.length} Vorschlaege gefunden`,
          };
        }
        case 'get': {
          // ids: volle UUID oder eindeutiger Praefix (>= 8 Zeichen); Quelle PostgreSQL
          const { holeProposalsMitProblemen } = await import('@synapse/core');
          const ids = strArray(args, 'id');
          if (ids && ids.length > 1) {
            const { proposals: results, probleme } = await holeProposalsMitProblemen(project, ids);
            return { success: true, proposals: results, count: results.length, ...(probleme.length > 0 ? { probleme } : {}) };
          }
          const eine = await holeProposalsMitProblemen(project, [ids?.[0] ?? reqStr(args, 'id')]);
          const proposal = eine.proposals[0];
          if (!proposal) {
            const p = eine.probleme[0];
            return { success: false, message: p?.fehler ?? `Proposal "${args.id}" nicht gefunden`, ...(p ? { status: p.status } : {}), ...(p?.kandidaten ? { kandidaten: p.kandidaten } : {}) };
          }
          return { success: true, proposal };
        }
        case 'update_status': {
          const ids = strArray(args, 'id');
          if (ids && ids.length > 1) {
            const status = reqStr(args, 'status');
            const { setzeProposalStatusPerId } = await import('@synapse/core');
            const settled = await Promise.allSettled(
              ids.map(id => setzeProposalStatusPerId(project, id, status as 'pending' | 'reviewed' | 'accepted' | 'rejected'))
            );
            const results: unknown[] = [];
            const errors: string[] = [];
            for (const r of settled) {
              if (r.status === 'fulfilled') results.push(r.value);
              else errors.push(String(r.reason));
            }
            return { results, count: results.length, errors };
          }
          // id: volle UUID oder eindeutiger Praefix; mehrdeutig/unbekannt -> nichts geaendert
          const { setzeProposalStatusPerId: setzeStatusEins } = await import('@synapse/core');
          const geaendert = await setzeStatusEins(
            project, ids && ids.length === 1 ? ids[0] : reqStr(args, 'id'),
            reqStr(args, 'status') as 'pending' | 'reviewed' | 'accepted' | 'rejected'
          );
          if ('success' in geaendert && geaendert.success === false) {
            return { success: false, message: geaendert.message, status: geaendert.status, ...(geaendert.kandidaten ? { kandidaten: geaendert.kandidaten } : {}) };
          }
          const proposal = geaendert as Exclude<typeof geaendert, { success: false }>;
          return { success: true, proposal, message: `Proposal "${proposal.id}" Status geaendert zu "${proposal.status}"` };
        }
        case 'delete': {
          const ids = strArray(args, 'id');
          if (ids && ids.length > 1) {
            const dryRun = bool(args, 'dry_run') ?? false;
            const maxItems = num(args, 'max_items') ?? 10;
            if (ids.length > maxItems) {
              return { success: false, message: `Batch-Delete: Max ${maxItems} Items erlaubt, ${ids.length} angegeben` };
            }
            // ids: volle UUIDs oder Praefixe; mehrdeutig/unbekannt -> nicht geloescht, einzeln gemeldet
            const { loescheProposalsPerId } = await import('@synapse/core');
            const r = await loescheProposalsPerId(project, ids, { dryRun });
            if (dryRun) {
              return { success: true, dry_run: true, would_delete: r.ids, count: r.ids.length, ...(r.probleme.length > 0 ? { probleme: r.probleme } : {}), ...(r.aufgeloest ? { aufgeloest: r.aufgeloest } : {}) };
            }
            return { success: r.deleted > 0, deleted: r.deleted, total: ids.length, warning: r.warning, ...(r.probleme.length > 0 ? { probleme: r.probleme } : {}), ...(r.aufgeloest ? { aufgeloest: r.aufgeloest } : {}) };
          }
          const { loescheProposalsPerId: loescheEins } = await import('@synapse/core');
          const eingabeId = ids && ids.length === 1 ? ids[0] : reqStr(args, 'id');
          const einzel = await loescheEins(project, [eingabeId]);
          if (einzel.deleted === 0) {
            const p = einzel.probleme[0];
            return { success: false, message: p?.message ?? `Proposal "${eingabeId}" nicht gefunden`, ...(p?.status ? { status: p.status } : {}), ...(p?.kandidaten ? { kandidaten: p.kandidaten } : {}) };
          }
          return {
            success: true,
            message: `Proposal "${einzel.ids[0]}" geloescht`,
            ...(einzel.aufgeloest ? { aufgeloeste_id: einzel.ids[0] } : {}),
            ...(einzel.warning ? { warning: einzel.warning } : {}),
          };
        }
        case 'update': {
          const id = reqStr(args, 'id');
          const changes: { content?: string; suggestedContent?: string; status?: string } = {};
          if (args.content) changes.content = str(args, 'content');
          if (args.suggested_content) changes.suggestedContent = str(args, 'suggested_content');
          if (args.status) changes.status = str(args, 'status');
          // id: volle UUID oder eindeutiger Praefix; mehrdeutig/unbekannt -> nichts geaendert
          const { aendereProposalPerId } = await import('@synapse/core');
          const result = await aendereProposalPerId(project, id, changes);
          return result;
        }
        default:
          return { success: false, error: `Unbekannte proposal action: "${action}"` };
      }
    }

    // =================================================================
    // 7. CHAT
    // =================================================================
    case 'chat': {
      switch (action) {
        case 'register': {
          const session = await registerChatAgent(
            reqStr(args, 'id'), reqStr(args, 'project'),
            str(args, 'model'), str(args, 'cutoff_date')
          );
          return { ...session, action: 'register' };
        }
        case 'unregister': {
          await unregisterChatAgent(reqStr(args, 'id'));
          return { success: true, action: 'unregister' };
        }
        case 'register_batch': {
          const agents = objArray<{ id: string; model?: string; cutoffDate?: string }>(args, 'agents');
          if (!agents || agents.length === 0) throw new Error('Parameter "agents" muss ein Array mit mindestens einem Eintrag sein');
          const results = await registerAgentsBatch(agents, reqStr(args, 'project'));
          return { success: true, count: results.length, agents: results, action: 'register_batch' };
        }
        case 'unregister_batch': {
          const ids = strArray(args, 'ids');
          if (!ids || ids.length === 0) throw new Error('Parameter "ids" muss ein Array mit mindestens einem Eintrag sein');
          await unregisterAgentsBatch(ids);
          return { success: true, count: ids.length, action: 'unregister_batch' };
        }
        case 'send': {
          const sendProject = reqStr(args, 'project');
          const senderId = resolveAgentId(str(args, 'sender_id'));
          if (!senderId) throw new Error('Parameter "sender_id" ist erforderlich (oder SYNAPSE_AGENT_NAME setzen)');
          const folge = await sendeChatNachrichtenfolge(sendProject, senderId, args);
          if (folge) return { ...folge, action: 'send' };
          const content = reqStr(args, 'content');
          const recipientIds = strArray(args, 'recipient_id');
          const sendeMitStatus = async (empfaenger?: string) => {
            try {
              const nachricht = await sendChatMessage(sendProject, senderId, content, empfaenger);
              const [zustellung] = empfaenger ? await leseVersandZustellungen(sendProject, 'chat', nachricht.id) : [];
              return { ...nachricht, ...(zustellung ? { zustellung } : {}) };
            } catch (error) {
              if (error instanceof ChatEmpfaengerFehler) return { ...error.antwort(), recipient_id: empfaenger };
              throw error;
            }
          };
          if (recipientIds && recipientIds.length > 1) {
            const settled = await Promise.allSettled(recipientIds.map(sendeMitStatus));
            const results: unknown[] = [];
            const errors: string[] = [];
            for (const r of settled) {
              if (r.status === 'fulfilled') results.push(r.value);
              else errors.push(String(r.reason));
            }
            return { results, count: results.filter(r => !(r && typeof r === 'object' && 'success' in r && r.success === false)).length, errors, action: 'send' };
          }
          const result = await sendeMitStatus(recipientIds?.[0] ?? str(args, 'recipient_id'));
          return { ...result, action: 'send' };
        }
        case 'get': {
          const getProject = reqStr(args, 'project');
          const getAgentId = str(args, 'agent_id') ?? undefined; // READ-FILTER: kein resolveAgentId
          const messageId = num(args, 'message_id');
          if (messageId !== undefined) {
            const message = await getProjectRecordById('chat_message', getProject, messageId, getAgentId);
            const absender = aktuelleAgentIdentityId(getProject);
            const [zustellung] = message && absender ? await leseVersandZustellungen(getProject, 'chat', messageId, absender) : [];
            return { success: !!message, messages: message ? [message] : [], count: message ? 1 : 0, action: 'get',
              ...(zustellung ? { zustellung } : {}) };
          }
          const messages = await getChatMessages(getProject, {
            agentId: getAgentId,
            since: str(args, 'since'),
            senderId: str(args, 'sender_id_filter'),
            limit: num(args, 'limit'),
          });
          return { success: true, messages, count: messages.length, action: 'get' };
        }
        case 'list': {
          const agents = await listActiveAgents(reqStr(args, 'project'));
          return { success: true, agents, count: agents.length, action: 'list' };
        }
        case 'inbox_send': {
          const fromAgent = reqStr(args, 'from_agent');
          const toAgentParam = args.to_agent;
          const inboxContent = reqStr(args, 'content');
          if (Array.isArray(toAgentParam)) {
            // P22-T210: je Empfaenger pruefen; unbekannte melden, statt still zu schreiben oder alle abzubrechen.
            const settled = await Promise.allSettled(
              toAgentParam.map((t: string) => postToInbox(fromAgent, t, inboxContent, reqStr(args, 'project'), { pruefeEmpfaenger: true })));
            const andere = settled.find(s => s.status === 'rejected' && (s.reason as { code?: unknown })?.code !== 'empfaenger_unbekannt');
            if (andere && andere.status === 'rejected') throw andere.reason;
            const fehler = settled.flatMap((s, i) => s.status === 'rejected'
              ? [{ to_agent: toAgentParam[i], error: 'empfaenger_unbekannt', ...((s.reason as { details?: Record<string, unknown> }).details ?? {}) }] : []);
            const results = settled.flatMap(s => s.status === 'fulfilled' ? [s.value] : []);
            return { success: fehler.length === 0, results, count: results.length, ...(fehler.length ? { fehler } : {}), action: 'inbox_send' };
          }
          // P22-T210: Tool-Eingang prueft den Empfaenger (Schalter inbox_empfaenger_pruefen); unbekannt -> success:false statt NULL-Zeile.
          try {
            const inboxResult = await postToInbox(fromAgent, reqStr(args, 'to_agent'), inboxContent, reqStr(args, 'project'), { pruefeEmpfaenger: true });
            return { success: true, ...inboxResult, action: 'inbox_send' };
          } catch (err) {
            const e = err as { code?: unknown; details?: Record<string, unknown> };
            if (e?.code === 'empfaenger_unbekannt') return { success: false, error: 'empfaenger_unbekannt', ...(e.details ?? {}), action: 'inbox_send' };
            throw err;
          }
        }
        case 'inbox_check': {
          const inboxAgent = reqStr(args, 'agent_name');
          const project = reqStr(args, 'project');
          const inboxMessages = args.inbox_veraltet === true
            ? await leseVeralteteInbox(inboxAgent, project, typeof args.limit === 'number' ? args.limit : undefined,
              typeof args.message_id === 'number' ? args.message_id : undefined)
            : await checkInbox(inboxAgent, project);
          return { success: true, messages: inboxMessages, count: inboxMessages.length, action: 'inbox_check' };
        }
        default:
          return { success: false, error: `Unbekannte chat action: "${action}"` };
      }
    }

    // =================================================================
    // 8. CHANNEL — nur ueber MCP Server (stdio) verfuegbar
    // =================================================================
    case 'channel': {
      const projectParam = (args.project as string | undefined);
      if (!projectParam && action !== 'list') return { success: false, error: 'Parameter "project" ist erforderlich' };
      const project = projectParam ?? '';
      switch (action) {
        case 'create': {
          const chName = reqStr(args, 'name');
          const chDesc = (args.description as string | undefined) ?? null;
          const rawCreatedBy = str(args, 'created_by');
          const createdBy = resolveAgentId(rawCreatedBy);
          if (!createdBy) throw new Error('Parameter "created_by" ist erforderlich (oder SYNAPSE_AGENT_NAME setzen)');
          const channel = await createChannel(project, chName, chDesc, createdBy);
          return { success: true, channel, action: 'create' };
        }
        case 'join': {
          const chParam = args.channel_name;
          const agName = reqStr(args, 'agent_name');
          if (Array.isArray(chParam)) {
            if (chParam.length === 0) throw new Error('channel_name darf nicht leer sein');
            const results = await Promise.all(chParam.map((ch: string) => joinChannel(project, ch, agName)));
            return { success: true, results, action: 'join' };
          }
          const joined = await joinChannel(project, reqStr(args, 'channel_name'), agName);
          return { success: joined, action: 'join' };
        }
        case 'leave': {
          const chParam2 = args.channel_name;
          const agName2 = reqStr(args, 'agent_name');
          if (Array.isArray(chParam2)) {
            if (chParam2.length === 0) throw new Error('channel_name darf nicht leer sein');
            // P22-T105 C1: Ergebnis je Channel (verlassen | abgewiesen mit grund), wie stdio.
            const results = await leaveChannels(project, chParam2 as string[], agName2);
            return { success: true, results, action: 'leave' };
          }
          const left = await leaveChannel(project, reqStr(args, 'channel_name'), agName2);
          return { success: left, action: 'leave' };
        }
        case 'post': {
          const chName2 = einzelChannelName(args, 'post');
          const rawSender = str(args, 'sender');
          const sender = resolveAgentId(rawSender);
          if (!sender) throw new Error('Parameter "sender" ist erforderlich (oder SYNAPSE_AGENT_NAME setzen)');
          // Bulk-Mode
          type PostItem = { content?: string };
          const messages = objArray<PostItem>(args, 'messages');
          if (messages && messages.length > 0) {
            const results: Array<{ index: number; ok: boolean; messageId?: number; error?: string; weckrufe?: VersandZustellstatus[] }> = [];
            let applied = 0;
            let failed = 0;
            for (let i = 0; i < messages.length; i++) {
              const m = messages[i];
              try {
                if (!m.content) throw new Error('content fehlt');
                const r = await postChannelMessage(project, chName2, sender, m.content);
                if (!r) {
                  results.push({ index: i, ok: false, error: `Channel "${chName2}" nicht gefunden` });
                  failed++;
                } else {
                  const weckrufe = await leseVersandZustellungen(project, 'channel', r.id);
                  results.push({ index: i, ok: true, messageId: r.id, weckrufe });
                  applied++;
                }
              } catch (err) {
                results.push({ index: i, ok: false, error: (err as Error).message });
                failed++;
              }
            }
            return {
              success: failed === 0,
              total: messages.length, applied, failed, results,
              message: `${applied}/${messages.length} Nachrichten in "${chName2}" gepostet${failed > 0 ? ` (${failed} fehlgeschlagen)` : ''}.`,
              action: 'post',
            };
          }
          const postContent = reqStr(args, 'content');
          const postResult = await postChannelMessage(project, chName2, sender, postContent);
          if (!postResult) return { success: false, error: `Channel "${chName2}" nicht gefunden` };
          return { success: true, messageId: postResult.id, createdAt: postResult.createdAt, action: 'post',
            weckrufe: await leseVersandZustellungen(project, 'channel', postResult.id) };
        }
        case 'get': {
          const messageId = num(args, 'message_id');
          if (messageId === undefined) throw new Error('Parameter "message_id" ist erforderlich fuer channel(get)');
          const message = await getProjectRecordById('channel_message', project, messageId);
          const absender = aktuelleAgentIdentityId(project);
          const weckrufe = message && absender ? await leseVersandZustellungen(project, 'channel', messageId, absender) : [];
          return message
            ? { success: true, message, action: 'get', ...(weckrufe.length ? { weckrufe } : {}) }
            : { success: false, message: 'Channel-Nachricht nicht gefunden', action: 'get' };
        }
        case 'feed': {
          const chName3 = einzelChannelName(args, 'feed');
          const feedLimit = args.limit !== undefined ? Number(args.limit) : 20;
          const sinceId = args.since_id !== undefined ? Number(args.since_id) : 0;
          const beforeId = args.before_id !== undefined ? Number(args.before_id) : undefined;
          const feedOrder = str(args, 'order') === 'asc' ? 'asc' as const : undefined;
          const preview = bool(args, 'preview') === true;
          const mitArchiv = bool(args, 'archiv') === true;
          const msgs = await getChannelMessages(project, chName3, { limit: feedLimit, sinceId, beforeId, order: feedOrder, preview, mitArchiv });
          const feedAgentId = resolveAgentId(str(args, 'agent_id'));
          const skillHook = await holeChannelSkillVorschlaege(feedAgentId, msgs);
          if (effectiveAgentId) {
            await recordChannelRead(project, chName3, effectiveAgentId, msgs.map((msg) => msg.id));
          }
          return {
            success: true,
            channel: chName3,
            messages: msgs,
            count: msgs.length,
            action: 'feed',
            ...(skillHook.suggestions.length > 0 ? {
              skill_suggestions: skillHook.suggestions,
              skill_hook_metrics: skillHook.metrics,
            } : {}),
          };
        }
        // HOOK-6: Lesestand setzen, OHNE die Nachrichten zu liefern. Fuer den Fall, dass ein
        // Agent die letzten Meldungen kennt und den Rest nicht mehr sehen will — bis dahin
        // ging das nur, indem man die Merkdatei des Hooks von Hand ueberschrieb.
        // Verlangt eine EXPLIZITE agent_id: ohne sie ist nicht bekannt, wessen Stand gesetzt
        // wuerde, und der Cloud-Fallback waere hier die falsche Identitaet.
        case 'mark_read': {
          const chNameRead = reqStr(args, 'channel_name');
          if (!effectiveAgentId) {
            return {
              success: false,
              error: 'agent_id_erforderlich',
              message: 'mark_read braucht eine ausdrueckliche agent_id — sonst ist unklar, wessen Lesestand gesetzt wird.',
            };
          }
          const markiert = await markChannelRead(project, chNameRead, effectiveAgentId);
          return {
            success: true,
            channel: chNameRead,
            marked_read: markiert,
            action: 'mark_read',
            message: markiert > 0
              ? `${markiert} Nachricht(en) als gelesen markiert, ohne sie auszuliefern.`
              : 'Nichts offen — Lesestand war bereits aktuell.',
          };
        }
        case 'list': {
          const chProject = (args.project as string | undefined);
          const channels = await listChannels(chProject || undefined);
          return { success: true, channels, count: channels.length, action: 'list' };
        }
        // CH-5: archivieren statt loeschen — gleiche Aktion wie im lokalen Weg.
        // CH-8: mit bis_nachricht_id wird nur der INHALT bis dorthin archiviert, der Channel
        // bleibt offen — der Weg fuer den Standardchannel, der nie geschlossen wird.
        case 'archivieren': {
          const projekt = String(args.project);
          const kanal = String(args.channel_name);
          const bisId = args.bis_nachricht_id !== undefined && args.bis_nachricht_id !== null
            ? Number(args.bis_nachricht_id) : undefined;

          if (bisId !== undefined || args.bis_nachricht_id === null) {
            const { archiviereNachrichten } = await import('@synapse/core');
            const r = await archiviereNachrichten(projekt, kanal, bisId ?? null);
            if (!r.ok) return { success: false, error: r.grund };
            return bisId === undefined
              ? { success: true, action: 'archivieren', archiviert: 0, verbleibend: r.verbleibend,
                  hinweis: `Der Schnitt in "${kanal}" ist aufgehoben — alle ${r.verbleibend} Nachrichten sind wieder im Feed.` }
              : { success: true, action: 'archivieren', archiviert: r.archiviert, verbleibend: r.verbleibend,
                  hinweis: `${r.archiviert} Nachrichten aus "${kanal}" sind archiviert, ${r.verbleibend} bleiben im Feed. Der Channel ist offen. Geloescht wurde nichts: channel(feed, archiv:true) zeigt weiter alles, bis_nachricht_id:null nimmt es zurueck.` };
          }

          const { archiviereChannel } = await import('@synapse/core');
          const r = await archiviereChannel(projekt, kanal);
          return r.ok
            ? { success: true, action: 'archivieren', archivname: r.archivname,
                hinweis: `Archiviert. Nachrichten und Mitglieder bleiben erhalten und sind unter "${r.archivname}" abrufbar; der alte Name ist wieder frei.` }
            : { success: false, error: r.grund };
        }
        // CH-3 — gleiche Aktionen wie im lokalen Weg, damit die Strecken nicht auseinanderlaufen.
        case 'sichtung_status': {
          const { holeSichtungsstand } = await import('@synapse/core');
          const eintraege = await holeSichtungsstand(String(args.project), String(args.channel_name));
          const offen = eintraege.filter((e) => e.status === 'offen' || e.status === 'veraltet').length;
          return {
            success: true,
            action: 'sichtung_status',
            channel: args.channel_name,
            count: eintraege.length,
            offen,
            eintraege,
            ...(offen === 0 && eintraege.length > 0
              ? { hinweis: 'Alle Absender ausgewertet — der Channel kann geschlossen werden.' }
              : {}),
          };
        }
        case 'sichtung_setzen': {
          const { setzeSichtung } = await import('@synapse/core');
          const status = String(args.status);
          if (status !== 'gesichert' && status !== 'nichts_verwertbares') {
            return { success: false, error: 'status muss "gesichert" oder "nichts_verwertbares" sein.' };
          }
          const r = await setzeSichtung({
            project: String(args.project),
            channel: String(args.channel_name),
            agent: String(args.agent_name),
            status: status as 'gesichert' | 'nichts_verwertbares',
            memoryName: args.memory_name ? String(args.memory_name) : undefined,
            notiz: args.content ? String(args.content) : undefined,
            gesichtetVon: String(args.agent_id ?? args.sender ?? 'unbekannt'),
          });
          return {
            success: true,
            action: 'sichtung_setzen',
            ...r,
            ...(status === 'gesichert' && !r.memory_markiert
              ? { hinweis: 'Vermerk gesetzt, aber das Memory wurde NICHT gefunden — Name pruefen, sonst fehlt die Herkunfts-Markierung.' }
              : {}),
          };
        }
        default:
          return { success: false, error: `Unbekannte channel action: "${action}"` };
      }
    }

    // =================================================================
    // 8b. JEV (JEV-10, P7-T28): Jev entscheidet Rueckfragen, wenn der User weg ist
    // =================================================================
    case 'jev': {
      const project = reqStr(args, 'project');
      switch (action) {
        case 'entscheiden': {
          let optionen: Record<string, string> | undefined;
          const rohOpt = args.optionen;
          if (rohOpt && typeof rohOpt === 'object' && !Array.isArray(rohOpt)) optionen = rohOpt as Record<string, string>;
          else if (typeof rohOpt === 'string' && rohOpt.trim().startsWith('{')) {
            try { optionen = JSON.parse(rohOpt) as Record<string, string>; } catch { /* der Service meldet fehlende optionen */ }
          }
          return await entscheideRueckfrage(project, {
            agent_id: str(args, 'agent_id'),
            frage: str(args, 'frage'),
            typ: str(args, 'typ'),
            kategorie: str(args, 'kategorie'),
            optionen,
            kontext: str(args, 'kontext'),
            task_id: str(args, 'task_id'),
            hinweise: str(args, 'hinweise'),
            confidence_tor: num(args, 'confidence_tor'),
            runde: num(args, 'runde'),
            verworfen: args.verworfen,
            letzte_runde: bool(args, 'letzte_runde'),
            erste_id: num(args, 'erste_id'),
            blocker: bool(args, 'blocker'),
            keine_plausible_option: bool(args, 'keine_plausible_option'),
          });
        }
        case 'abwesend':
          return await setzeAbwesenheit(project, {
            modus: str(args, 'modus'),
            agent_id: str(args, 'agent_id'),
            bis: str(args, 'bis'),
            stunden: num(args, 'stunden'),
          });
        case 'protokoll': {
          const id = num(args, 'id');
          if (id !== undefined) {
            const eintrag = await getProjectRecordById('jev_decision', project, id);
            return { success: !!eintrag, anzahl: eintrag ? 1 : 0, eintraege: eintrag ? [eintrag] : [], message: eintrag ? 'Jev-Protokolleintrag geladen' : 'Jev-Protokolleintrag nicht gefunden' };
          }
          return await holeEntscheidungsProtokoll(project, {
            seit: str(args, 'seit'),
            nur_entschieden: bool(args, 'nur_entschieden'),
            limit: num(args, 'limit'),
          });
        }
        case 'ueberstimmen':
          return await ueberstimmeEntscheidung(project, {
            id: num(args, 'id'),
            wahl: args.wahl,
            notiz: str(args, 'notiz'),
            agent_id: str(args, 'agent_id'),
          });
        default:
          // P15 E1: Topf-Actions (entscheidung_ablegen, entscheidung_aufbereiten, topf, durchsicht)
          if (action && istJevTopfAction(action)) return await fuehreJevTopfActionAus(project, action, args);
          return { success: false, error: `Unbekannte jev action: "${action}"` };
      }
    }

    // =================================================================
    // 9. EVENT
    // =================================================================
    case 'event': {
      switch (action) {
        case 'emit': {
          const project = reqStr(args, 'project');
          const rawSourceId = str(args, 'source_id');
          const sourceId = resolveAgentId(rawSourceId);
          if (!sourceId) throw new Error('Parameter "source_id" ist erforderlich (oder SYNAPSE_AGENT_NAME setzen)');
          // Bulk-Mode
          type EmitItem = { event_type?: string; priority?: string; scope?: string; payload?: string; requires_ack?: boolean };
          const events = objArray<EmitItem>(args, 'events');
          if (events && events.length > 0) {
            const results: Array<{ index: number; ok: boolean; event_id?: number; error?: string }> = [];
            let applied = 0;
            let failed = 0;
            for (let i = 0; i < events.length; i++) {
              const e = events[i];
              try {
                if (!e.event_type) throw new Error('event_type fehlt');
                if (!e.priority) throw new Error('priority fehlt');
                const r = await emitEvent(
                  project,
                  e.event_type as 'WORK_STOP' | 'CRITICAL_REVIEW' | 'ARCH_DECISION' | 'TEAM_DISCUSSION' | 'ANNOUNCEMENT',
                  e.priority as 'critical' | 'high' | 'normal',
                  e.scope ?? 'all',
                  sourceId,
                  e.payload,
                  e.requires_ack,
                );
                const eid = (r as { event_id?: number; eventId?: number }).event_id ?? (r as { eventId?: number }).eventId;
                results.push({ index: i, ok: true, event_id: eid });
                applied++;
              } catch (err) {
                results.push({ index: i, ok: false, error: (err as Error).message });
                failed++;
              }
            }
            return {
              success: failed === 0,
              total: events.length,
              applied,
              failed,
              results,
              message: `${applied}/${events.length} Events emittiert${failed > 0 ? ` (${failed} fehlgeschlagen)` : ''}.`,
            };
          }
          const result = await emitEvent(
            project,
            reqStr(args, 'event_type') as 'WORK_STOP' | 'CRITICAL_REVIEW' | 'ARCH_DECISION' | 'TEAM_DISCUSSION' | 'ANNOUNCEMENT',
            reqStr(args, 'priority') as 'critical' | 'high' | 'normal',
            str(args, 'scope') ?? 'all',
            sourceId,
            str(args, 'payload'),
            bool(args, 'requires_ack')
          );
          return result;
        }
        case 'ack': {
          const rawAckAgentId = str(args, 'agent_id');
          const agentId = resolveAgentId(rawAckAgentId);
          if (!agentId) throw new Error('Parameter "agent_id" ist erforderlich fuer ack (oder SYNAPSE_AGENT_NAME setzen)');
          const reaction = str(args, 'reaction');
          const eventIds = numArray(args, 'event_id');
          if (eventIds && eventIds.length > 1) {
            const settled = await Promise.allSettled(
              eventIds.map(eid => acknowledgeEvent(eid, agentId, reaction))
            );
            const results: unknown[] = [];
            const errors: string[] = [];
            for (const r of settled) {
              if (r.status === 'fulfilled') results.push(r.value);
              else errors.push(String(r.reason));
            }
            return { results, count: results.length, errors };
          }
          const eventId = num(args, 'event_id');
          if (eventId === undefined) throw new Error('Parameter "event_id" ist erforderlich fuer action "ack"');
          return await acknowledgeEvent(eventId, agentId, reaction);
        }
        case 'get': {
          const eventId = num(args, 'event_id');
          if (eventId === undefined) throw new Error('Parameter "event_id" ist erforderlich fuer event(get)');
          const event = await getProjectRecordById('event', reqStr(args, 'project'), eventId, reqStr(args, 'agent_id'));
          return { success: !!event, event, action: 'get', message: event ? 'Event geladen' : 'Event nicht gefunden' };
        }
        case 'pending': {
          const events = await getPendingEvents(reqStr(args, 'project'), reqStr(args, 'agent_id'));
          return { success: true, events, count: events.length };
        }
        default:
          return { success: false, error: `Unbekannte event action: "${action}"` };
      }
    }

    // =================================================================
    // 10. SPECIALIST — nur ueber MCP Server (stdio) verfuegbar
    // =================================================================
    case 'specialist': {
      if (action === 'update_skill') {
        const { aktuellerAgentPrincipal } = await import('@synapse/core');
        const principal = aktuellerAgentPrincipal();
        if (args.name === undefined && principal?.art === 'identity' && principal.project === args.project) {
          args.name = principal.agent_id;
        }
        if (typeof args.name !== 'string' || !istSkillAgentName(args.name)) {
          return { success: false, error: 'skill_agent_name_ungueltig', message: 'Für update_skill ist der gültige Name des Zielagenten erforderlich.' };
        }
        const { updateApiAgentWissensshare } = await import('../services/api-agent-lauf.js');
        const apiWissen = await updateApiAgentWissensshare(args, args.name, principal);
        if (apiWissen) return apiWissen;
      }
      const { fuehreAgentenStartAus, istAgentStartAktion } = await import('@synapse/core');
      if (istAgentStartAktion(action)) return fuehreAgentenStartAus(args);
      // P22-T116: runtime_* ueber denselben core-Handler wie stdio (Akteur aus dem Ausweis-Aufrufkontext).
      const runtimeErgebnis = await fuehreRuntimeAgentenAktion(args as Record<string, unknown>);
      if (runtimeErgebnis) return runtimeErgebnis;
      const { fuehreDesktopSpecialistAktion, fuehreSpecialistIdentitaetsAktion } = await import('@synapse/core');
      const desktopResult = await fuehreDesktopSpecialistAktion(args, teil => handleToolCallKern(name,teil,effectiveAgentId));
      if (desktopResult) return desktopResult;
      const identityResult = await fuehreSpecialistIdentitaetsAktion(args);
      if (identityResult) return identityResult;
      // Specialist-Calls werden via PG-Queue an den lokalen FileWatcher-Daemon
      // delegiert (wo Claude-CLI + Projekt-FS verfuegbar sind).
      // status + capabilities lesen direkt aus PG ohne Queue.
      const { enqueueSpecialistJob, waitForSpecialistJob, getPool, getWrapperStatus, listWrapperStatus, postToInbox, EFFORT_STUFEN, pruefeEffort, waehleEffort, getModel, parseNamen: parseSpezNamen, waehleSpezialisten, kennzeichnung: spezKennzeichnung, ausblendHinweis, beschrifteZeile: beschrifteSpezZeile, veraltetSchwelleMs } = await import('@synapse/core');

      // capabilities ist projekt-agnostisch — direkt aus PG ableiten.
      // projects-Tabelle = registrierte Daemons je hostname.
      // wrapper_status-Tabelle = aktive Spezialisten (running/idle).
      // model_registry = welche Modelle SUPPORTED sind (unabhaengig davon was aktuell laeuft).
      // Selbstauskunft: nur DB/Registry, keine Queue (Channel 23092)
      if (action === 'selbst') {
        const { selbstAuskunft } = await import('@synapse/core');
        return await selbstAuskunft(str(args, 'agent_id'), str(args, 'project'));
      }

      if (action === 'capabilities') {
        const pool = getPool();
        const { listeDesktopKontoDaemons } = await import('@synapse/core');
        const [hosts, wrappersRes, modelsRes] = await Promise.all([
          listeDesktopKontoDaemons(),
          pool.query<{ provider: string | null; model: string | null; status: string; n: string }>(
            `SELECT provider, model, status, COUNT(*)::text AS n
             FROM wrapper_status GROUP BY provider, model, status`,
          ),
          pool.query<{ alias: string; full_id: string; provider: string; context_window: number; env_required: string[]; runtime_binary: string; default_effort: string | null; effort_stufen: string[] | null }>(
            `SELECT alias, full_id, provider, context_window, env_required, runtime_binary, default_effort, effort_stufen
             FROM model_registry WHERE enabled = true
             ORDER BY provider, alias`,
          ),
        ]);
        const totalActive = wrappersRes.rows
          .filter(r => r.status === 'active' || r.status === 'idle' || r.status === 'busy')
          .reduce((s, r) => s + Number(r.n), 0);
        const supportedProviders = Array.from(new Set(modelsRes.rows.map(r => r.provider)));
        const activeProviders = Array.from(new Set(wrappersRes.rows.map(r => r.provider).filter(Boolean)));
        return {
          success: true,
          daemons: hosts,
          wrappers: {
            total: wrappersRes.rows.reduce((s, r) => s + Number(r.n), 0),
            active: totalActive,
            byProviderModel: wrappersRes.rows,
          },
          supportedModels: modelsRes.rows,
          // Stufen fuer specialist(spawn, effort); je Modell effort_stufen/default_effort oben
          effortStufen: [...EFFORT_STUFEN],
          features: {
            specialists: hosts.length > 0,
            channels: true,
            inbox: true,
            providers: supportedProviders,
            activeProviders,
          },
          message: hosts.length > 0
            ? `${hosts.length} Daemon-Host(s) registriert, ${totalActive} aktive Wrapper. ${modelsRes.rows.length} Modelle supported (${supportedProviders.join(' + ')}).`
            : 'Keine Daemons registriert.',
        };
      }

      const project = reqStr(args, 'project');

      // project_path-Auflösung: REST-Web-KIs muessen den Pfad nicht kennen.
      // Lookup aus projects-Tabelle (Daemon-registriert) wenn nicht uebergeben.
      // Falsche Hostpfade (z.B. /home/moritz statt /home/blacky) wuerden EACCES
      // ausloesen — daher beim REST-Pfad IMMER den daemon-bekannten Pfad nehmen,
      // egal was der Caller schickt.
      try {
        // WICHTIG: '/virtual/%' raus — die REST-API selbst registriert sich als
        // virtuelles Projekt mit /virtual/<container-name>. Wir wollen den ECHTEN
        // User-Host-Pfad (z.B. /home/blacky/dev/synapse), nicht den Container-Stub.
        const pgRes = await getPool().query<{ path: string }>(
          `SELECT path FROM projects
           WHERE name = $1 AND path NOT LIKE '/virtual/%'
           ORDER BY last_access DESC NULLS LAST
           LIMIT 1`,
          [project],
        );
        if (pgRes.rows.length > 0) {
          (args as Record<string, unknown>).project_path = pgRes.rows[0].path;
        }
      } catch { /* fallthrough — nutzt was Caller geschickt hat */ }

      // status: direkt aus PG wrapper_status lesen — kein Daemon-Roundtrip noetig
      if (action === 'status') {
        // name: Array, JSON-String oder Komma-String (P7-T10) — leere Eintraege verworfen
        const namenListe = parseSpezNamen(args.name);
        const alle = args.alle === true || args.alle === 'true';
        const name = namenListe.length === 1 ? namenListe[0] : undefined;
        const THREE_MIN_MS = 3 * 60 * 1000;
        const toSpecialist = (row: NonNullable<Awaited<ReturnType<typeof getWrapperStatus>>>, inbox?: Awaited<ReturnType<typeof leseInboxRueckstaende>>) => ({
          inbox: inbox?.get(inboxEmpfaengerSchluessel(row)),
          name: row.agentName,
          model: row.model ?? '',
          status: row.status,
          ...(row.status === 'entfernt' ? { entfernt_am: row.beendetErkanntAm?.toISOString(), ausloeser: row.beendetUrsache } : {}),
          pid: row.innerPid ?? 0,
          wrapperPid: row.wrapperPid ?? 0,
          socket: row.socketPath ?? '',
          tokens: {
            input: row.contextCeiling === 0 ? null : row.tokensInput ?? 0,
            output: row.contextCeiling === 0 ? null : row.tokensOutput ?? 0,
            percent: row.contextCeiling === 0 ? null : row.tokensPercent ?? 0,
          },
          contextCeiling: row.contextCeiling || null,
          lastActivity: row.lastActivity instanceof Date
            ? row.lastActivity.toISOString()
            : String(row.lastActivity),
          channels: row.channels ?? [],
          currentTask: row.currentTask ?? null,
          busy: row.busy ?? false,
          ...(row.provider != null && { provider: row.provider }),
          ...(row.modelFullId != null && { modelFullId: row.modelFullId }),
          ...(row.effort != null && { effort: row.effort }),
          ...spezKennzeichnung(beschrifteSpezZeile(row, Date.now(), veraltetSchwelleMs())),
        });

        if (name) {
          // Einzelner Spezialist
          const row = await getWrapperStatus(name, project, alle).catch(() => null);
          if (!row) {
            // P22-T116 (Schalter runtime_agenten_uebersicht): Identitaets-Agenten per Name finden, wie stdio.
            const perName = await findeWrapperStatusPerName(name, project, alle);
            if (perName) {
              const r2 = perName.row;
              const connected2 = Date.now() - r2.lastActivity.getTime() < THREE_MIN_MS && (r2.status === 'running' || r2.status === 'idle');
              return { success: true, specialist: { ...toSpecialist(r2, await leseInboxRueckstaende([r2])), identity_id: r2.identityId ?? null }, connected: connected2,
                wrapperStatus: { via: 'pg_identitaet', lastActivity: r2.lastActivity.toISOString() }, debug: perName.debug };
            }
            return { success: false, message: `Spezialist "${name}" nicht gefunden.` };
          }
          const connected = Date.now() - row.lastActivity.getTime() < THREE_MIN_MS
            && (row.status === 'running' || row.status === 'idle');
          return {
            success: true,
            specialist: toSpecialist(row, await leseInboxRueckstaende([row])),
            connected,
            wrapperStatus: { via: 'pg', lastActivity: row.lastActivity.toISOString() },
            skill: '(Skill-Daten nur via lokalen MCP-Server verfuegbar)',
          };
        }

        // Alle Spezialisten des Projekts
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const rows = await listWrapperStatus(project, alle).catch(() => []);
        // mehrere Namen: nur diese (auch veraltet); ohne Namen: Leichen ausblenden, ausser alle:true
        const auswahl = waehleSpezialisten(rows, {
          namen: namenListe,
          alle,
        });
        const specialists: Record<string, unknown> = {};
        const inbox = await leseInboxRueckstaende(auswahl.sichtbar.map(z => z.row));
        for (const z of auswahl.sichtbar) {
          specialists[z.row.agentName] = toSpecialist(z.row, inbox);
        }
        return {
          success: true,
          specialists,
          runningCount: auswahl.sichtbar.filter((z: { row: { status: string }; verwaist: boolean }) => z.row.status === 'running' && !z.verwaist).length,
          lastUpdate: rows[0]?.lastActivity instanceof Date
            ? rows[0].lastActivity.toISOString()
            : new Date().toISOString(),
          ...ausblendHinweis(auswahl),
          // P22-T116: Uebersicht aller Runtime-Agenten (nur Schalter EIN), wie stdio.
          // P22-T125 R1: auch bei leerem Projekt (eigene Zeile des Aufrufers wird bei Schalter wrapper_status_ursache nachgeladen).
          ...await leseRuntimeUebersicht(project, rows).then(u => (u ? { runtime_uebersicht: u } : {}), () => ({})),
        };
      }

      // wake: PG NOTIFY (fast path) + Inbox (persistent fallback) — kein Daemon-Roundtrip
      if (action === 'wake') {
        const name = reqStr(args, 'name');
        const message = reqStr(args, 'message');
        const topic = `synapse_specialist_wake_${name}`;
        // P22-T119: echter Absender statt fest 'rest-api' (Schalter wake_echter_absender, Std AUS).
        const { wakeAbsenderFuer } = await import('@synapse/core');
        const wa = await wakeAbsenderFuer(project, effectiveAgentId);
        const payload = JSON.stringify({ message, from: wa.absender, project, timestamp: Date.now() });
        let notifyOk = false;
        let inboxId: number | undefined;
        const wakeErrors: string[] = [];

        // P22-T120 R2: Rueckadresse (Identitaet des Weckers) VORAB bestimmen, atomar im INSERT der wake-Zeile (Schalter wake_antwort_identitaet).
        const { wakeRueckadresseVorab, wakeReihenfolge } = await import('@synapse/core');
        const vorab = await wakeRueckadresseVorab(project, wa.absender);
        // Fast path: PG NOTIFY (wrapper.ts hat LISTEN synapse_specialist_wake_<name>)
        const notify = async (): Promise<boolean> => {
          try {
            await getPool().query('SELECT pg_notify($1, $2)', [topic, payload]);
            return true;
          } catch (e) {
            wakeErrors.push(`notify: ${(e as Error).message}`);
            return false;
          }
        };
        // Persistent fallback: Inbox (wird beim naechsten Heartbeat verarbeitet)
        const inbox = async (): Promise<number | undefined> => {
          try {
            return (await postToInbox(wa.absender, name, message, project, vorab.identity_id ? { fromIdentityId: vorab.identity_id } : undefined)).id;
          } catch (e) {
            wakeErrors.push(`inbox: ${(e as Error).message}`);
            return undefined;
          }
        };
        // Mit Rueckadresse: erst persistente Zeile (inkl. Rueckadresse), Notify NUR nach erfolgreichem INSERT, sonst success=false. Sonst Bestand.
        const ablauf = await wakeReihenfolge(!!vorab.identity_id, inbox, notify);
        notifyOk = ablauf.notifyOk; inboxId = ablauf.inboxId;
        if (ablauf.rueckadresse_fehler) wakeErrors.push(ablauf.rueckadresse_fehler);
        const rueckadresse = { ...vorab, gesetzt: !!vorab.identity_id && inboxId != null, fehler: ablauf.rueckadresse_fehler };

        const ok = ablauf.ok;
        return {
          success: ok,
          name,
          notified: notifyOk,
          inboxId,
          errors: wakeErrors.length > 0 ? wakeErrors : undefined,
          debug: { absender: wa.absender, absender_quelle: wa.quelle, principal_project: wa.principal_project, schalter: 'wake_echter_absender', rueckadresse },
          message: ok
            ? `Wake gesendet an "${name}" (notify=${notifyOk}, inbox=${inboxId != null})`
            : `Wake-Fehler fuer "${name}": ${wakeErrors.join(', ')}`,
        };
      }

      const actionStr = String(action ?? '');
      const queueableActions = ['stop', 'update_skill'];
      const agentHost = args.hostname;
      if (agentHost !== undefined && typeof agentHost !== 'string') return { success: false, error: 'hostname_ungueltig' };

      // P22-T183 B7d: stop fuer einen Agenten mit API-Lauf -> Status gestoppt; ohne Lauf Bestand (Daemon).
      if (actionStr === 'stop' && agentHost === undefined) {
        const { stoppeAlsApiLauf } = await import('@synapse/core');
        const a = args as Record<string, unknown>;
        const apiStop = await stoppeAlsApiLauf(project, a.name, effectiveAgentId ?? a.agent_id);
        if (apiStop) return apiStop;
      }
      if (!queueableActions.includes(actionStr)) {
        return { success: false, error: `Unbekannte specialist action: "${actionStr}"` };
      }

      try {
        const { id, hostname } = await enqueueSpecialistJob({
          project,
          action: actionStr as 'stop' | 'update_skill',
          args,
          hostname: agentHost,
        });
        const result = await waitForSpecialistJob(id, actionStr === 'stop' ? 135_000 : 60_000);
        const fertig = result.status === 'done'
          ? result.result ?? { success: true, message: 'Spezialist-Aktion erfolgreich' }
          : {
            success: false,
            status: result.status,
            error: result.error,
            message: result.message ?? 'Spezialist-Aktion fehlgeschlagen oder timeout. Pruefe ob FileWatcher-Daemon laeuft und das Projekt aktiv ist.',
          };
        return { ...fertig, ...(hostname ? { hostname } : {}) };
      } catch (err) {
        if (err instanceof DaemonZielhostFehler) return { success: false, error: err.code, message: err.message };
        return { success: false, error: 'queue_failure', message: String(err) };
      }
    }


    // =================================================================
    // 11. DOCS
    // =================================================================
    case 'docs': {
      switch (action) {
        case 'add': {
          // Bulk-Mode
          type DocItem = { framework?: string; version?: string; section?: string; content?: string; type?: string; category?: string; source?: string };
          const docs = objArray<DocItem>(args, 'docs');
          const project = str(args, 'project');
          if (docs && docs.length > 0) {
            const results: Array<{ index: number; ok: boolean; id?: string; duplicate?: boolean; error?: string }> = [];
            let applied = 0;
            let failed = 0;
            for (let i = 0; i < docs.length; i++) {
              const d = docs[i];
              try {
                if (!d.framework) throw new Error('framework fehlt');
                if (!d.version) throw new Error('version fehlt');
                if (!d.section) throw new Error('section fehlt');
                if (!d.content) throw new Error('content fehlt');
                if (!d.type) throw new Error('type fehlt');
                const r = await addTechDoc(
                  d.framework, d.version, d.section, d.content,
                  d.type as Parameters<typeof addTechDoc>[4],
                  d.category, d.source, project,
                );
                results.push({ index: i, ok: r.success, id: r.id, duplicate: r.duplicate });
                if (r.success) applied++; else failed++;
              } catch (err) {
                results.push({ index: i, ok: false, error: (err as Error).message });
                failed++;
              }
            }
            return {
              success: failed === 0,
              total: docs.length, applied, failed, results,
              message: `${applied}/${docs.length} Docs indexiert${failed > 0 ? ` (${failed} fehlgeschlagen)` : ''}.`,
            };
          }
          const result = await addTechDoc(
            reqStr(args, 'framework'), reqStr(args, 'version'),
            reqStr(args, 'section'), reqStr(args, 'content'),
            reqStr(args, 'type') as Parameters<typeof addTechDoc>[4],
            str(args, 'category'), str(args, 'source'), project
          );
          return result;
        }
        case 'search': {
          const results = await searchTechDocs(reqStr(args, 'query'), {
            framework: str(args, 'framework'),
            type: str(args, 'type'),
            source: str(args, 'source'),
            project: str(args, 'project'),
            limit: num(args, 'limit'),
            scope: str(args, 'scope') as 'global' | 'project' | 'all' | undefined,
          });
          return { success: true, results, message: `${results.length} Tech-Docs gefunden` };
        }
        case 'get_for_file': {
          const rawAgentId = str(args, 'agent_id');
          const agentId = resolveAgentId(rawAgentId);
          if (!agentId) throw new Error('agent_id erforderlich (oder SYNAPSE_AGENT_NAME setzen)');
          const project = reqStr(args, 'project');
          const opts = {
            limit: num(args, 'limit'),
            frameworks: str(args, 'framework') ? [str(args, 'framework') as string] : undefined,
            frameworkWarnings: bool(args, 'framework_warnungen') !== false,
          };
          const getForFile = async (filePath: string) => {
            const result = await getDocsForFile(filePath, agentId, project, opts);
            const ergaenzeSteckbrief = async <T extends Record<string, unknown>>(antwort: T) => (
              bool(args, 'steckbrief') === true
                ? { ...antwort, steckbrief: await getFileSteckbrief(project, filePath) }
                : antwort
            );
            if (bool(args, 'memories') !== true) return ergaenzeSteckbrief(result);
            let matches;
            try {
              matches = await findMemoriesForPath(project, filePath, 5);
            } catch (error) {
              if (typeof error === 'object' && error !== null && 'status' in error && error.status === 404) {
                return ergaenzeSteckbrief({ ...result, memories: [] });
              }
              throw error;
            }
            const memories = matches.map(({ memory }) => ({
              name: memory.name,
              kurzfassung: memory.content.trim().slice(0, 240) + (memory.content.trim().length > 240 ? '…' : ''),
              link: { action: 'read', project, name: memory.name },
            }));
            return ergaenzeSteckbrief({ ...result, memories });
          };
          const filePaths = strArray(args, 'file_path');
          if (filePaths && filePaths.length > 1) {
            const settled = await Promise.allSettled(filePaths.map(getForFile));
            const results: unknown[] = [];
            const errors: string[] = [];
            for (const r of settled) {
              if (r.status === 'fulfilled') results.push(r.value);
              else errors.push(String(r.reason));
            }
            return { results, count: results.length, errors };
          }
          const result = await getForFile(reqStr(args, 'file_path'));
          return { success: true, ...result };
        }
        case 'get': {
          const id = reqStr(args, 'id');
          const project = reqStr(args, 'project');
          const doc = await getProjectRecordById('doc', project, id);
          return { success: !!doc, doc, message: doc ? `Tech-Doc "${id}" geladen` : `Tech-Doc "${id}" nicht gefunden` };
        }
        case 'update': {
          const id = reqStr(args, 'id');
          const project = str(args, 'project');
          const updates: Record<string, string> = {};
          const f = str(args, 'framework'); if (f !== undefined) updates.framework = f;
          const v = str(args, 'version'); if (v !== undefined) updates.version = v;
          const s = str(args, 'section'); if (s !== undefined) updates.section = s;
          const c = str(args, 'content'); if (c !== undefined) updates.content = c;
          const t = str(args, 'type'); if (t !== undefined) updates.type = t;
          const cat = str(args, 'category'); if (cat !== undefined) updates.category = cat;
          const result = await updateTechDoc(id, updates as unknown as Parameters<typeof updateTechDoc>[1], project);
          return result;
        }
        case 'delete': {
          const id = reqStr(args, 'id');
          const project = str(args, 'project');
          const result = await deleteTechDoc(id, project);
          return { success: result.success, message: `Tech-Doc "${id}" geloescht`, warning: result.warning };
        }
        default:
          return { success: false, error: `Unbekannte docs action: "${action}"` };
      }
    }

    // =================================================================
    // 12. ADMIN
    // =================================================================
    case 'admin': {
      // P15-T33 E0.5: Jev-Schalter, Kosten, Budget (Logik in core jev-admin.ts, identisch zu stdio)
      if (istKontextprofilAdminAction(action as string)) return (await fuehreHinweisprofilAdminAus(action as string, args, effectiveAgentId)) ?? fuehreKontextprofilAdminAus(action as string, args, effectiveAgentId);
      if (istJevAdminAction(action)) return await fuehreJevAdminAus(action as string, args, effectiveAgentId);
      // P22-T13 Paket D: Profilverwaltung (Akteur nur aus User-Herkunft/Tokenpruefung, nie aus Argumenten).
      if (istW1bAdminAction(action as string)) return await fuehreAdminSchlankAus(action as string, args, () => fuehreW1bAdminAus(action as string, args));
      switch (action) {
        case 'migrate':
          return { success: false, error: 'Action "migrate" ist nur ueber MCP Server (stdio) verfuegbar' };
        case 'restore':
          return { success: false, error: 'Action "restore" ist nur ueber MCP Server (stdio) verfuegbar' };
        case 'save_idea': {
          const title = reqStr(args, 'title');
          const description = reqStr(args, 'description');
          const project = str(args, 'project') || 'ideas';
          const tags = strArrayOrEmpty(args, 'tags');
          const content = `## ${title}\n\n${description}`;

          const suggestedName = generateIdeaName(content);
          const tempId = generateTempId();
          const preview = generatePreview(content);

          pendingIdeas.set(tempId, {
            content, project, suggestedName, tags, createdAt: new Date(),
          });

          return {
            success: true, tempId, suggestedName, preview, project,
            confirmationRequired: true,
            message: `Idee vorgemerkt. Name: "${suggestedName}". Bitte mit admin(action:"confirm_idea") bestaetigen.`,
          };
        }
        case 'confirm_idea': {
          const ideaId = reqStr(args, 'idea_id');
          const customName = str(args, 'custom_name');
          const pendingIdea = pendingIdeas.get(ideaId);

          if (!pendingIdea) {
            return { success: false, message: `Keine vorgemerkte Idee mit ID "${ideaId}" gefunden. Ideen werden nach 30 Minuten automatisch geloescht.` };
          }

          const finalName = customName?.trim() || pendingIdea.suggestedName;
          const existing = await getMemoryByName(pendingIdea.project, finalName);
          if (existing) {
            return { success: false, name: finalName, project: pendingIdea.project, message: `Ein Memory mit dem Namen "${finalName}" existiert bereits.` };
          }

          const memory = await writeMemory(pendingIdea.project, finalName, pendingIdea.content, 'note', [...pendingIdea.tags, 'idea']);
          pendingIdeas.delete(ideaId);

          return {
            success: true, name: finalName, project: pendingIdea.project,
            memory: { name: memory.name, category: memory.category, sizeChars: memory.content.length },
            message: `Idee "${finalName}" erfolgreich gespeichert in Projekt "${pendingIdea.project}".`,
          };
        }
        case 'index_media': {
          const path = reqStr(args, 'path');
          const project = reqStr(args, 'project');
          const recursive = bool(args, 'recursive') !== false;
          const result = await indexMediaDirectory(path, project, { recursive });
          return result;
        }
        case 'index_stats': {
          const project = reqStr(args, 'project');
          // P15-T32: Sitzungs-Signal ZUERST (ungueltiger Wert wirft, bevor etwas geaendert wird).
          const signal = await wendeSitzungsSignalAn({ agentId: str(args, 'agent_id'), project, sitzung: args.sitzung, role: str(args, 'role'), onboarding: bool(args, 'onboarding') });
          const { agentOnboarding, ...sitzungFeld } = signal ?? {};
          const codeStats = await getProjectStats(project);
          let thoughtsCount = 0;
          let memoriesCount = 0;
          let mediaCount = 0;
          let mediaImages = 0;
          let mediaVideos = 0;

          try {
            const thoughtsStats = await getCollectionStats(COLLECTIONS.projectThoughts(project));
            thoughtsCount = thoughtsStats?.pointsCount ?? 0;
          } catch { /* Collection existiert nicht */ }
          try {
            const memoriesStats = await getCollectionStats(COLLECTIONS.projectMemories(project));
            memoriesCount = memoriesStats?.pointsCount ?? 0;
          } catch { /* Collection existiert nicht */ }
          try {
            const mediaStats = await getCollectionStats(COLLECTIONS.projectMedia(project));
            mediaCount = mediaStats?.pointsCount ?? 0;
            if (mediaCount > 0) {
              const mediaPoints = await scrollVectors<{ media_category: string }>(
                COLLECTIONS.projectMedia(project), {}, 10000
              );
              for (const p of mediaPoints) {
                if (p.payload?.media_category === 'image') mediaImages++;
                else if (p.payload?.media_category === 'video') mediaVideos++;
              }
            }
          } catch { /* Collection existiert nicht */ }

          return {
            project,
            totalFiles: codeStats?.fileCount ?? 0,
            totalVectors: (codeStats?.chunkCount ?? 0) + mediaCount + thoughtsCount + memoriesCount,
            collections: {
              code: { vectors: codeStats?.chunkCount ?? 0 },
              media: { vectors: mediaCount, images: mediaImages, videos: mediaVideos },
              thoughts: { vectors: thoughtsCount },
              memories: { vectors: memoriesCount },
            },
            ...(signal ? { sitzung: sitzungFeld } : {}),
            ...(agentOnboarding ? { agentOnboarding } : {}),
          };
        }
        case 'detailed_stats': {
          const project = reqStr(args, 'project');
          let codeByType: Record<string, number> = {};
          let totalChunks = 0;
          let thoughtsBySource: Record<string, number> = {};
          let totalThoughts = 0;
          let memoriesByCategory: Record<string, number> = {};
          let totalMemories = 0;

          try {
            const codePoints = await scrollVectors<{ file_type: string }>(COLLECTIONS.projectCode(project), {}, 10000);
            totalChunks = codePoints.length;
            codeByType = codePoints.reduce((acc, p) => {
              const type = p.payload?.file_type || 'unknown';
              acc[type] = (acc[type] || 0) + 1;
              return acc;
            }, {} as Record<string, number>);
          } catch { /* Collection existiert nicht */ }

          try {
            const thoughtPoints = await scrollVectors<{ source: string }>(
              COLLECTIONS.projectThoughts(project),
              {},
              10000
            );
            totalThoughts = thoughtPoints.length;
            thoughtsBySource = thoughtPoints.reduce((acc, p) => {
              const source = p.payload?.source || 'unknown';
              acc[source] = (acc[source] || 0) + 1;
              return acc;
            }, {} as Record<string, number>);
          } catch { /* Collection existiert nicht */ }

          try {
            const memoryPoints = await scrollVectors<{ category: string }>(
              COLLECTIONS.projectMemories(project),
              {},
              10000
            );
            totalMemories = memoryPoints.length;
            memoriesByCategory = memoryPoints.reduce((acc, p) => {
              const cat = p.payload?.category || 'unknown';
              acc[cat] = (acc[cat] || 0) + 1;
              return acc;
            }, {} as Record<string, number>);
          } catch { /* Collection existiert nicht */ }

          return {
            project,
            code: { totalChunks, byFileType: codeByType },
            thoughts: { total: totalThoughts, bySource: thoughtsBySource },
            memories: { total: totalMemories, byCategory: memoriesByCategory },
            embeddingQueue: getEmbeddingQueueStats(),
            ...await (async () => { const metriken = await holeAusloeserHinweisMetriken(project); return metriken.length ? { ausloeser_hinweis_metriken: metriken } : {}; })(),
          };
        }
        default:
          // P23-T10: kein enum mehr im Schema - unbekannte Aktion mit aehnlichen Treffern + Fall-Skill.
          return await adminUnbekannteAktion(String(action ?? ''), ['migrate', 'restore', 'save_idea', 'confirm_idea', 'index_media', 'index_stats', 'detailed_stats', ...JEV_ADMIN_ACTIONS, ...KONTEXTPROFIL_ADMIN_ACTIONS, ...W1B_ADMIN_ACTIONS]);
      }
    }

    // =================================================================
    // 13. WATCHER — nur ueber MCP Server (stdio) verfuegbar
    // =================================================================
    case 'watcher':
      return { success: false, error: 'Watcher-Tool ist nur ueber MCP Server (stdio) verfuegbar — benoetigt lokale Dateisystem-Zugriffe' };

    // =================================================================
    // 14b. ASSET_INTEL — Dispatcher aus core, identisch zur stdio-Strecke (P4-T70).
    // Unbekannte Parameter hat PA-1 oben schon abgewiesen; fuehreAssetIntelAus wirft nie.
    // =================================================================
    case 'hex':
      return fuehreHexAus(args, {apiAusfuehrung:true});

    case 'asset_intel':
      return fuehreAssetIntelAus(args, {apiAusfuehrung:true,agentId:effectiveAgentId??(typeof args.agent_id==='string'?args.agent_id:undefined)});

    // =================================================================
    // 23. INTERN — Dispatcher aus core (P14); Freischaltung oben vor PA-1 geprueft.
    // =================================================================
    case 'intern':
      return fuehreInternAus(args, effectiveAgentId);

    // =================================================================
    // 14. CODE_INTEL
    // =================================================================
    // Etappe C (P4-T67/T70): die Asset-Weiche aus core haengt NACH der Bestandsantwort nur Zusatzfelder an;
    // ohne Asset-Eintraege im Projekt bleibt jede Antwort byte-gleich. Spiegel: mcp-server consolidated/code-intel.ts.
    // P13-T34/A16: mitCodeIntelAnsicht liefert ohne ansicht-Parameter unveraendert den Bestand.
    // P18-T109: project="rev-…" -> Reverse-Eintrag (Schalter reverse_intel_abruf); null = Bestand. Spiegel: mcp-server code-intel.ts.
    case 'code_intel': return (str(args,'artefakt_id') ? await fuehreArtefaktDateiAufrufAus({...args,action:'code_intel',intel_action:action},effectiveAgentId) : null) ?? (await leiteReverseIntelUm('code_intel', args, effectiveAgentId)) ?? mitCodeIntelAnsicht(action, args, effectiveAgentId, () => mitCodeIntelSchatten(action!, args, async () => ergaenzeCodeIntelAntwort(action, args, await (async (): Promise<Record<string, unknown>> => {
      const project = reqStr(args, 'project');
      switch (action) {
        case 'tree': {
          // Asset-Zeilen mit Marker liefert getProjectTree selbst (Etappe C). Muss mit
          // mcp-server/src/tools/consolidated/code-intel.ts (case 'tree') uebereinstimmen.
          const tree = await getProjectTree(project, {
            path: str(args, 'path') ?? str(args, 'file_path'),
            recursive: bool(args, 'recursive'),
            depth: num(args, 'depth'),
            show_lines: bool(args, 'show_lines'),
            show_counts: bool(args, 'show_counts'),
            show_comments: args.show_comments as boolean | number | string | undefined,
            comment_contains: str(args, 'comment_contains'),
            comment_chars: num(args, 'comment_chars'),
            comment_from: num(args, 'comment_from'),
            comment_skip: num(args, 'comment_skip'),
            show_functions: bool(args, 'show_functions'),
            show_imports: bool(args, 'show_imports'),
            file_type: str(args, 'file_type'),
            show_assets: bool(args, 'show_assets'),
          });
          return { success: true, tree, project };
        }
        case 'functions': {
          const functions = await getFunctions(project, str(args, 'file_path'), str(args, 'name'), bool(args, 'exported_only'), num(args, 'limit'));
          return { success: true, functions, count: functions.length, project };
        }
        case 'variables': {
          const variables = await getVariables(project, str(args, 'file_path'), str(args, 'name'), bool(args, 'with_values'), num(args, 'limit'));
          return { success: true, variables, count: variables.length, project };
        }
        case 'symbols': {
          const symbolType = reqStr(args, 'symbol_type');
          const symbols = await getSymbols(project, symbolType, str(args, 'file_path'), str(args, 'name'), num(args, 'limit') ?? 100, str(args, 'value_contains'));
          return { success: true, symbols, count: symbols.length, symbol_type: symbolType, project };
        }
        case 'rename_preview': {
          const plan = await planeUmbenennung(project, reqStr(args, 'name'), reqStr(args, 'new_name'));
          return { success: true, ...plan, project };
        }
        case 'references': {
          // Muss mit mcp-server/src/tools/consolidated/code-intel.ts uebereinstimmen.
          const result = await getReferences(project, reqStr(args, 'name'), bool(args, 'include_name_matches') ?? false, num(args, 'limit') ?? 200);
          return { success: true, ...result, project };
        }
        case 'search_batch': {
          // Mehrere semantic Queries in EINEM Call — alle Embeddings in 1 Google-Batch.
          const queriesRaw = (args as Record<string, unknown>).queries;
          if (!Array.isArray(queriesRaw) || queriesRaw.length === 0) {
            return { success: false, error: 'invalid_queries', message: 'queries[] muss ein Array mit >=1 String sein.' };
          }
          if (queriesRaw.length > 10) {
            return { success: false, error: 'too_many_queries', message: `Max 10 queries pro Batch (got ${queriesRaw.length}).` };
          }
          const queries = queriesRaw.map((q) => String(q)).filter((q) => q.trim().length > 0);
          const fileType = str(args, 'file_type');
          const limitPerQuery = num(args, 'limit_per_query') ?? 5;
          const items = await searchCodeBatch(queries, project, fileType, limitPerQuery);
          const results = items.map((it) => ({
            query: it.query,
            count: it.count,
            hits: it.hits.map((h) => ({
              file_path: h.payload.file_path,
              file_type: h.payload.file_type,
              line_start: h.payload.line_start,
              line_end: h.payload.line_end,
              score: h.score,
              content: h.payload.content,
            })),
          }));
          return { success: true, mode: 'semantic', queries_count: queries.length, results, project };
        }
        case 'search': {
          const query = reqStr(args, 'query');
          const fileType = str(args, 'file_type');
          const limit = num(args, 'limit') ?? 20;
          // semantic:true → Qdrant Embedding-Suche (konzeptuell). Default = PG-Volltext (lexikalisch).
          if (bool(args, 'semantic') === true) {
            const sem = await searchCode(query, project, fileType, limit, str(args, 'file_path'));
            const results = sem.map(r => ({
              file_path: r.payload.file_path,
              file_type: r.payload.file_type,
              line_start: r.payload.line_start,
              line_end: r.payload.line_end,
              score: r.score,
              content: r.payload.content,
            }));
            return { success: true, results, count: results.length, mode: 'semantic', project };
          }
          const results = await fullTextSearchCode(project, query, fileType, limit, str(args, 'file_path'), {
            match_limit: num(args, 'match_limit'),
            match_skip: num(args, 'match_skip'),
          });
          return { success: true, results, count: results.length, mode: 'fulltext', project };
        }
        case 'file': {
          // Weiche zu asset_intel haengt ergaenzeCodeIntelAntwort an (Etappe C). Muss mit
          // mcp-server/src/tools/consolidated/code-intel.ts (case 'file') uebereinstimmen.
          const filePath = str(args, 'file_path') ?? str(args, 'path');
          if (!filePath) throw new Error('Parameter "file_path" oder "path" ist erforderlich fuer action "file"');
          const file = await getFileContent(project, filePath, {
            from: num(args, 'from_line'),
            to: num(args, 'to_line'),
            truncate_long_lines: num(args, 'truncate_long_lines'),
          });
          if (!file) return { success: false, message: `Datei nicht gefunden: ${filePath}`, project };
          return { success: true, ...file, project };
        }
        case 'statements': {
          const statements = await getStatements(project, str(args, 'file_path'), str(args, 'scope'), bool(args, 'top_level_only'), num(args, 'limit'));
          return { success: true, statements, count: statements.length, project };
        }
        case 'calls': {
          const ergebnis = await getCallEdges(project, str(args, 'file_path'), str(args, 'callee'), num(args, 'limit') ?? 200);
          return { success: true, call_edges: ergebnis.calls, count: ergebnis.calls.length, total: ergebnis.total, gekappt: ergebnis.gekappt, project };
        }
        case 'flow': {
          const filePath = str(args, 'file_path') ?? str(args, 'path');
          if (!filePath) throw new Error('Parameter "file_path" ist erforderlich fuer action "flow"');
          const flow = await getExecutionFlow(project, filePath, str(args, 'scope'));
          return { success: true, ...flow, project };
        }
        case 'entrypoints': {
          const entrypoints = await getEntrypoints(project, str(args, 'file_path'), num(args, 'limit'), bool(args, 'include_declarations') === true);
          return { success: true, entrypoints, count: entrypoints.length, project };
        }
        case 'health': {
          // Siehe MCP-Server: Diagnose einer Datei, wenn Symbolzahlen unerwartet
          // niedrig sind. Antwort ist bewusst klein (nur Kennzahlen + Befundsaetze).
          const filePath = str(args, 'file_path');
          if (!filePath) {
            const uebersicht = await getParserGesundheitUebersicht(project, {
              limit: num(args, 'limit'),
            });
            return { success: true, uebersicht, project };
          }
          const health = await getParserGesundheitDatei(project, filePath);
          if (!health) {
            return { success: false, error: `Datei nicht im Index: ${filePath}`, project };
          }
          return { success: true, health, project };
        }
        default:
          return { success: false, error: `Unbekannte code_intel action: "${action}"` };
      }
    })())));

    // =================================================================
    case 'files_batch':
    case 'files': {
      if(str(args,'artefakt_id'))return fuehreArtefaktDateiAufrufAus(args,effectiveAgentId);
      const project = reqStr(args, 'project');
      const agentId = resolveAgentId(str(args, 'agent_id')) ?? undefined;
      if (action === 'task_zuordnen') return ordneFileTasksZu({ project, agent_id: agentId, task_id: reqStr(args, 'task_id'),
        version_ids: strArray(args, 'version_ids'), batch_id: str(args, 'batch_id'), plan_id: str(args, 'plan_id'),
        ueberschreiben: bool(args, 'ueberschreiben') === true, grund: str(args, 'grund') });
      // History-Enrichment (additive, alle nullable)
      const featureTag = str(args, 'feature_tag');
      const parentVersionId = str(args, 'parent_version_id');
      const gitCommitSha = str(args, 'git_commit_sha');
      const agentNote = str(args, 'agent_note');
      const taskRef = str(args, 'task_id');
      const taskId = taskRef !== undefined && ['create', 'update', 'search_replace', 'search_replace_batch', 'replace_lines', 'insert_after', 'delete_lines', 'delete', 'move', 'copy', 'plan', 'plan_update', 'coedit_add', 'restore', 'restore_batch', 'commit'].includes(action ?? '')
        ? await resolveProjectTaskId(project, taskRef) : taskRef;
      const enrichment = (featureTag || parentVersionId || gitCommitSha || agentNote || taskId !== undefined)
        ? { feature_tag: featureTag ?? null, parent_version_id: parentVersionId ?? null, git_commit_sha: gitCommitSha ?? null, agent_note: agentNote ?? null, task_id: taskId ?? null }
        : undefined;
      // P15-T17 E-a: Einzelschreibweg - Syntaxfehler lehnen ab (sobald Pruefer registriert sind), quittieren nur mit Absichtsgrund.
      const einzel = { einzelweg: true, quittieren: str(args, 'quittieren') };
      // P15-T36: file_path/new_path EINMAL normalisieren (core projekt-pfad.ts) und in args zurueckschreiben,
      // damit alle Actions, Antworttexte und attachDirectWriteReservationHint denselben Pfad sehen. Absolute
      // Pfade werden streng abgelehnt (User 11.10.2026), F3: Schreibziel gesperrt -> pfad_gesperrt.
      const pfadFehler = await pruefeFilesPfadArgs(project, args as Record<string, unknown>);
      if (pfadFehler) return pfadFehler;


      // P22-T216: Dateilisten mit Alias (file_path <-> files), Fehler mit Beispiel (core waehleReservierungsDateiliste).
      const dateiliste = (name: 'file_path' | 'files', required: boolean): string[] => {
        const alias = name === 'file_path' ? 'files' : 'file_path';
        return waehleReservierungsDateiliste({ action: action ?? '', name, alias, wert: strArray(args, name), aliasWert: strArray(args, alias), required });
      };
      const reservationPaths = (key: string, required = false): string[] => {
        if (key === 'file_path' || key === 'files') return dateiliste(key, required);
        const raw = strArray(args, key);
        if (!raw || raw.length === 0) {
          if (required) throw new Error(`Parameter "${key}" ist erforderlich`);
          return [];
        }
        return normalizeReservationFilePaths(raw);
      };


      if (action === "coedit_add") {
        if (!agentId) throw new Error("agent_id ist fuer coedit_add erforderlich");
        const coeditOps = (args as Record<string, unknown>).ops;
        if (!Array.isArray(coeditOps) || coeditOps.length === 0) throw new Error("ops[] muss mindestens eine Operation enthalten");
        return addCoeditContribution({ project, plan_id: reqStr(args, "plan_id"), agent_id: agentId, ops: (coeditOps as import("@synapse/core").FileBatchOp[]).map((op) => ({ ...op, task_id: op.task_id ?? taskId })), wait_token: str(args, "wait_token"), op_index: num(args, "op_index") });
      }
      if (action === "coedit_ready") {
        if (!agentId) throw new Error("agent_id ist fuer coedit_ready erforderlich");
        return markCoeditReady({ project, plan_id: reqStr(args, "plan_id"), agent_id: agentId });
      }
      if (action === "coedit_no_changes") {
        if (!agentId) throw new Error("agent_id ist fuer coedit_no_changes erforderlich");
        return markCoeditNoChanges({ project, plan_id: reqStr(args, "plan_id"), agent_id: agentId, files: reservationPaths("files", true), zurueckziehen: bool(args, "zurueckziehen") === true });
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
        const reservations = await addFileReservations({
          project,
          agentId,
          filePaths: reservationPaths('file_path', true),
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
        const result = await releaseFileReservations({
          project,
          agentId,
          filePaths: reservationPaths('file_path', true),
        });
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
          releasePaths: reservationPaths('release_paths'),
          keepPaths: reservationPaths('keep_paths'),
          addPaths: reservationPaths('add_paths'),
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
        const reservations = await listFileReservations({
          project,
          agentId: str(args, 'reservation_agent_id') ?? str(args, 'agent_filter'),
          filePaths: reservationPaths('file_path'),
          includeReleased: bool(args, 'include_released') === true,
        });
        return { success: true, count: reservations.length, reservations };
      }

      // Versionierungs-Actions arbeiten ohne file_path (oder mit anderen IDs).
      // Vor der file_path-Pflicht abfangen.
      if (action === 'get_version') {
        const versionId = reqStr(args, 'version_id');
        const v = await getFileVersion(versionId);
        if (!v) return { success: false, message: `Version ${versionId} nicht gefunden.` };
        return { success: true, version: v };
      }
      if (action === 'restore') {
        const versionId = reqStr(args, 'version_id');
        const r = await restoreFileVersion(versionId, agentId, str(args, 'reason'), str(args, 'task_id'));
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
        const restored = await restoreBatch(batchId, agentId, str(args, 'reason'), str(args, 'task_id'));
        return {
          success: true,
          batch_id: batchId,
          files_restored: restored.length,
          files: restored,
          message: `Batch ${batchId} zurueckgerollt: ${restored.length} Datei(en).`,
        };
      }

      // Multi-File Plan/Commit (Schritt 2) — kein file_path noetig.
      if (action === 'plan') {
        const opsRaw = (args as Record<string, unknown>).ops;
        if (!Array.isArray(opsRaw) || opsRaw.length === 0) {
          return { success: false, error: 'invalid_ops', message: 'ops[] muss ein Array mit mindestens 1 Element sein.' };
        }
        const taskId = str(args, 'task_id');
        const opsTyped = (opsRaw as import('@synapse/core').FileBatchOp[]).map((op) => ({ ...op, task_id: op.task_id ?? taskId }));

        // auto_commit + Multi-File: per-File-Atomicity. Wir gruppieren nach file_path
        // und committen jede Datei isoliert — ein Fehler auf File X bricht nicht
        // die Ops auf File Y ab.
        const filePaths = new Set(opsTyped.map((o) => o.file_path));
        if (bool(args, 'auto_commit') === true && filePaths.size > 1) {
          const byFile = new Map<string, import('@synapse/core').FileBatchOp[]>();
          for (const op of opsTyped) {
            const list = byFile.get(op.file_path) ?? [];
            list.push(op);
            byFile.set(op.file_path, list);
          }
          const committed: Array<{ file_path: string; batch_id: string; ops: number }> = [];
          const failed: Array<{ file_path: string; error: string; message: string; plan_id?: string; blockierende?: unknown }> = [];
          const coeditWaits: import('@synapse/core').CoeditWaitGroup[] = [];
          const seenWaitTokens = new Set<string>();
          let deferredOps = 0;

          // Gedeckelt, weil der PG-Pool 20 Verbindungen hat und ein Commit mehrere
          // davon braucht. Jeder konfliktfreie Teilplan bleibt per Datei atomar.
          type WaitMeta = {
            waits: import('@synapse/core').CoeditWaitGroup[];
            deferred: number;
          };
          type Ergebnis =
            | ({ art: 'ok'; wert: { file_path: string; batch_id: string; ops: number } | null; traeger?: string } & WaitMeta)
            | ({ art: 'fehler'; wert: { file_path: string; error: string; message: string; plan_id?: string; blockierende?: unknown } } & WaitMeta);
          const eintraege = [...byFile.entries()];
          const ergebnisse: Array<Ergebnis | undefined> = new Array(eintraege.length);
          const GLEICHZEITIG = 8;
          let naechster = 0;

          const arbeite = async (): Promise<void> => {
            while (naechster < eintraege.length) {
              const index = naechster++;
              const [filePath, fileOps] = eintraege[index];
              try {
                const plan = await planBatch({
                  project,
                  agent_id: agentId,
                  ops: fileOps,
                  persist_failed: false,
                  open_for_coedit: typeof args.open_for_coedit === 'boolean' ? args.open_for_coedit as boolean : undefined,
                  reason: str(args, 'reason'),
                });
                const waits = plan.coedit_waits ?? [];
                const deferred = plan.deferred_ops ?? 0;
                if (plan.total_ops === 0) {
                  // P15-T31: leerer Traeger (Ops warten) — fuer den nothing_written-Befund merken.
                  ergebnisse[index] = { art: 'ok', wert: null, traeger: plan.plan_id, waits, deferred };
                  continue;
                }
                const c = await commitBatch({ plan_id: plan.plan_id, agent_id: agentId, agent_note: str(args, 'agent_note'), auto_commit: true });
                if (c.success) {
                  ergebnisse[index] = {
                    art: 'ok',
                    wert: { file_path: filePath, batch_id: String(c.batch_id ?? plan.plan_id), ops: plan.total_ops },
                    waits,
                    deferred,
                  };
                } else {
                  ergebnisse[index] = {
                    art: 'fehler',
                    wert: {
                      file_path: filePath, error: c.error ?? 'commit_failed', message: c.message ?? 'commit failed',
                      // P15-T17 E3: gesperrt durch Pruefbefunde -> Plan bleibt offen (korrigieren oder quittieren).
                      ...(c.error === 'pruef_befunde' ? { plan_id: plan.plan_id, blockierende: c.blockierende } : {}),
                    },
                    waits,
                    deferred,
                  };
                }
              } catch (err) {
                ergebnisse[index] = {
                  art: 'fehler',
                  wert: { file_path: filePath, error: 'plan_failed', message: (err as Error).message },
                  waits: [],
                  deferred: 0,
                };
              }
            }
          };

          await Promise.all(
            Array.from({ length: Math.min(GLEICHZEITIG, eintraege.length) }, () => arbeite())
          );

          // Eingabe-Reihenfolge wiederherstellen; Waits werden tokenbasiert dedupliziert.
          const traegerIds: string[] = [];
          for (const e of ergebnisse) {
            if (!e) continue;
            if (e.art === 'ok' && e.wert) committed.push(e.wert);
            if (e.art === 'ok' && !e.wert && e.traeger) traegerIds.push(e.traeger);
            if (e.art === 'fehler') failed.push(e.wert);
            deferredOps += e.deferred;
            for (const wait of e.waits) {
              if (seenWaitTokens.has(wait.wait_token)) continue;
              seenWaitTokens.add(wait.wait_token);
              coeditWaits.push(wait);
            }
          }
          const waitExtras = coeditWaits.length > 0
            ? { coedit_waits: coeditWaits, deferred_ops: deferredOps }
            : {};
          // Teilerfolg (28.09.2026): erfolgreiche Dateien sind committed. Dateien, deren
          // Trockenlauf scheiterte, landen GEMEINSAM als EIN neuer offener Plan mit eigener
          // ID (nicht committed) — korrigierbar per plan_update, verwerfbar per cancel.
          // Commit-Fehler (stale/conflict) bleiben wie bisher nur in failed[].
          const planFehlerDateien = new Set(failed.filter((f) => f.error === 'plan_failed').map((f) => f.file_path));
          let offenerPlan: { plan_id: string; status: 'open'; files_touched: unknown; failed_ops: unknown; hinweis: string } | null = null;
          if (planFehlerDateien.size > 0) {
            const restOps = opsTyped.filter((op) => planFehlerDateien.has(op.file_path));
            try {
              const offen = await planBatch({
                project,
                agent_id: agentId,
                ops: restOps,
                open_for_coedit: typeof args.open_for_coedit === 'boolean' ? args.open_for_coedit as boolean : undefined,
                reason: str(args, 'reason'),
              });
              offenerPlan = {
                plan_id: offen.plan_id,
                status: 'open',
                files_touched: offen.files_touched,
                failed_ops: [],
                hinweis: `Die gescheiterten Datei(en) liessen sich beim zweiten Trockenlauf planen: offener Plan ${offen.plan_id} (nicht committed) — pruefen, dann commit oder cancel.`,
              };
            } catch (err) {
              const antwort = planFailureResponse(err);
              if (typeof antwort.plan_id === 'string') {
                offenerPlan = {
                  plan_id: antwort.plan_id,
                  status: 'open',
                  files_touched: antwort.files_touched,
                  failed_ops: antwort.failed_ops,
                  hinweis: `Gescheiterte Datei(en) liegen als offener Plan ${antwort.plan_id} bereit (nicht committed) — korrigieren mit files(action:"plan_update", plan_id:"${antwort.plan_id}", op_index, ops), verwerfen mit cancel.`,
                };
              }
            }
          }
          // P15-T31: keine Datei committed und keine gescheitert -> alles wartet bzw. nichts zu tun.
          // Vorher success:true mit committed [] — sah aus wie geschrieben.
          if (committed.length === 0 && failed.length === 0) {
            const n = await nichtsGeschriebenBefund(traegerIds, 'auto_commit');
            return {
              ...n, mode: 'per_file_atomic', committed, failed, committed_count: 0, failed_count: 0,
              ...waitExtras, auto_committed: false,
            };
          }
          return {
            success: failed.length === 0,
            mode: 'per_file_atomic',
            committed,
            failed,
            committed_count: committed.length,
            failed_count: failed.length,
            ...waitExtras,
            ...(offenerPlan ? { open_plan: offenerPlan } : {}),
            message: (offenerPlan ? `${offenerPlan.hinweis} ` : '') + (coeditWaits.length > 0
              ? `${committed.length}/${byFile.size} Datei(en) committed; ${deferredOps} Op(s) warten reservationsbasiert und wurden nicht geschrieben.${failed.length > 0 ? ` ${failed.length} fehlgeschlagen.` : ''}`
              : failed.length === 0
                ? `${committed.length}/${byFile.size} Datei(en) committed.`
                : `${committed.length}/${byFile.size} committed, ${failed.length} fehlgeschlagen — Details in "failed[]".`),
          };
        }

        // Single-File ODER auto_commit:false → klassischer Plan-Pfad (atomic).
        let result;
        try {
          result = await planBatch({
            project,
            agent_id: agentId,
            task_id: str(args, 'task_id'),
            ops: opsTyped,
            open_for_coedit: typeof args.open_for_coedit === 'boolean' ? args.open_for_coedit as boolean : undefined,
            reason: str(args, 'reason'),
          });
        } catch (err) {
          // Scheitert eine Op, liegt der Batch als neuer offener Plan vor (plan_id + failed_ops).
          return planFailureResponse(err);
        }
        // P15-T31: auto_commit, aber keine Op im Plan (alles wartet im Co-Edit-Wait bzw. nichts zu tun):
        // es wird NICHTS geschrieben. Vorher kam success:true zurueck und der Agent hielt das fuer
        // geschrieben. Jetzt nothing_written mit Grund (wartet | abgelaufen | leer) und was_tun.
        if (bool(args, 'auto_commit') === true && result.total_ops === 0) {
          const n = await nichtsGeschriebenBefund(result.plan_id, 'auto_commit');
          return { ...n, plan: result, auto_committed: false };
        }
        // auto_commit:true -> direkt commit, ABER nur wenn alle Previews ok sind.
        const allPreviewsOk = result.previews?.every(p => p.ok) ?? true;
        if (bool(args, 'auto_commit') === true && allPreviewsOk && result.total_ops > 0) {
          const c = await commitBatch({ plan_id: result.plan_id, agent_id: agentId, agent_note: str(args, 'agent_note'), auto_commit: true });
          if (c.success) {
            return { ...c, plan: result, auto_committed: true, message: `Plan ${result.plan_id} angelegt + sofort committed (auto_commit) — ${c.committed} Datei(en), ${c.committed_ops ?? '?'} Op(s) geaendert. batch_id=${c.batch_id}.` };
          }
          if (c.error === 'pruef_befunde') {
            return { ...c, plan: result, auto_committed: false, message: `Plan ${result.plan_id} angelegt, NICHT committed (auto_commit): ${c.message} Plan bleibt offen.` };
          }
          return { ...c, plan: result, auto_committed: false, message: `Plan ${result.plan_id} angelegt, auto-commit fehlgeschlagen — Plan bleibt offen, kann manuell committet oder cancelt werden.` };
        }
        const skillHook = bool(args, 'auto_commit') === true
          ? null
          : await holeSprachSkillVorschlaege(agentId, opsTyped.map((op) => op.file_path));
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
              ? `${result.merged_into.map((m) => `${m.ops} Op(s) an deinen offenen Plan ${m.plan_id} angehaengt (ein Plan je Datei)`).join('; ')}. Plan ${result.plan_id}: ${result.total_ops} Op(s) — commit mit files(action:"commit", plan_id:"${result.plan_id}").`
              : `Plan ${result.plan_id} angelegt: ${result.total_ops} Op(s) ueber ${result.files_touched.length} Datei(en).`,
        };
      }
      if (action === 'plan_update') {
        const planId = reqStr(args, 'plan_id');
        const opsRaw = (args as Record<string, unknown>).ops;
        if (!Array.isArray(opsRaw) || opsRaw.length === 0) {
          return { success: false, error: 'invalid_ops', message: 'ops[] muss mindestens 1 Element enthalten (ersetzt op_index bzw. ohne op_index alle Ops).' };
        }
        let result;
        try {
          result = await replanBatch({
            project,
            plan_id: planId,
            agent_id: agentId,
            ops: (opsRaw as import('@synapse/core').FileBatchOp[]).map((op) => ({ ...op, task_id: op.task_id ?? str(args, 'task_id') })),
            task_id: str(args, 'task_id'),
            op_index: num(args, 'op_index'),
            // P6-T51: ohne op_index haengt plan_update an; ersetzen_alle ersetzt alle eigenen Ops.
            anhaengen: args.anhaengen === true,
            ersetzen_alle: args.ersetzen_alle === true,
            open_for_coedit: typeof args.open_for_coedit === 'boolean' ? args.open_for_coedit as boolean : undefined,
            reason: str(args, 'reason'),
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
          const c = await commitBatch({ plan_id: result.plan_id, agent_id: agentId, agent_note: str(args, 'agent_note'), auto_commit: true });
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
          message: `${wie}: ${result.total_ops} Op(s), Trockenlauf ok. commit mit files(action:"commit", plan_id:"${result.plan_id}").`,
        };
      }
      if (action === 'commit') {
        const planId = reqStr(args, 'plan_id');
        try {
          const result = await commitBatch({
            plan_id: planId, agent_id: agentId, task_id: str(args, 'task_id'), agent_note: str(args, 'agent_note'), wait_seconds: num(args, 'wait_seconds'), wait_sync: bool(args, 'wait_sync') === true,
            befunde_quittieren: befundeQuittierenLesen((args as Record<string, unknown>).befunde_quittieren),
          });
          if (result.success) {
            return { ...result, message: `Plan ${result.plan_id} committed — ${result.committed} Datei(en), ${result.committed_ops ?? '?'} Op(s) geaendert. batch_id=${result.batch_id}.` };
          }
          return result;
        } catch (err) {
          return { success: false, error: 'commit_failed', message: (err as Error).message };
        }
      }
      if (action === 'cancel') {
        const planId = reqStr(args, 'plan_id');
        // Mit agent_id: fremde Beitraege bleiben, nur die eigenen Ops werden zurueckgezogen.
        // P6-T49: MIT grund verwerfen Koordinator/User ausdruecklich den ganzen Plan samt fremder Ops (Pruefung im Kern).
        const grund = str(args, 'grund');
        if (grund !== undefined) return buildCancelResponse(planId, await cancelBatch(planId, agentId, grund, { fremdeVerwerfen: true }));
        return buildCancelResponse(planId, await cancelBatch(planId, agentId, str(args, 'reason')));
      }
      if (action === 'plan_status') {
        const planId = reqStr(args, 'plan_id');
        // Fremde Op vollstaendig sehen: op_index / op_indices liefern die Op(s) ungekuerzt.
        const opIndex = num(args, 'op_index');
        // Runde 3: der Connector schickt Arrays teils als JSON-String — opIndicesLesen versteht beides.
        const opIndices = opIndicesLesen((args as Record<string, unknown>).op_indices);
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
        const limit = num(args, 'limit') ?? 50;
        // DX-Befund 1: agent_filter ist der explizite Filter; agent_id bleibt
        // aus Kompatibilitaet wirksam, aber 0-Treffer liefern jetzt einen tip.
        const agentFilter = str(args, 'agent_filter') ?? str(args, 'agent_id') ?? undefined;
        const entries = await listFileHistory(project, {
          agent_id: agentFilter, // READ-FILTER: kein resolveAgentId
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
          entries,
          tip: entries.length > 0
            ? 'Eintraege chronologisch (neueste zuerst). reason = "Warum" der Aenderung. Voller Inhalt: files(action: "get_version", version_id). feature_tag und parent_version_id zeigen Feature-Group bzw. Korrektur-Chain.'
            : (agentFilter
                ? `0 Treffer MIT Agent-Filter "${agentFilter}" — agent_id/agent_filter wirken bei history als EXAKTER Filter. Fuer die volle Projekt-History beide weglassen.`
                : 'Keine Eintraege fuer diese Filter.'),
        };
      }

      const filePath = reqStr(args, 'file_path');
      // P15-T36 Teil 2: Einzelweg auf .env-Dateien in der maskierten Sicht (NAME=[WERT]) — lesen, suchen,
      // Anker und Zeilen sehen die Maske; beim Schreiben heisst NAME=[WERT] "unveraendert" (core env-maske.ts).
      const envWeg = new EnvSchreibweg(project, filePath);

      if (action === 'versions') {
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

      switch (action) {
        case 'create': {
          const content = reqStr(args, 'content');
          const vorbereitung = await pruefeUndBereiteSchreibenVor({ project, filePath, content, aktion: 'create', agentId, reason: str(args, 'reason'), task_id: taskId });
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
                `. aktueller_inhalt zeigt den Bestand. Ein Plan (${vorbereitung.plan.plan_id}) mit deinem Inhalt liegt bereit — bei Bedarf mit files(action:"plan", ops:[...]) auf demselben Pfad anpassen, dann committen mit files(action:"commit", plan_id:"${vorbereitung.plan.plan_id}").` +
                (vorbereitung.hinweis.ignoriert ? ` Nach dem Commit bleibt der Pfad ausgeblendet, bis die Regel abgeschaltet wird: ignore(action:"disable", pattern:"${vorbereitung.hinweis.regel}").` : ''),
            };
          }
          const result = await createFileInPg(project, filePath, await envWeg.schreibInhalt(content), agentId, str(args, 'reason'), undefined, undefined, enrichment, einzel);
          const response: Record<string, unknown> = { success: true, message: `Datei "${filePath}" erstellt (${content.length} Zeichen)` };
          if (vorbereitung.modus === 'direkt_mit_hinweis') {
            await markiereEinzelneDateiIgnoriert(project, filePath);
            response.ignoriert = true;
            response.regel = vorbereitung.hinweis.regel;
            response.message += ` — ACHTUNG: Pfad ist durch die Regel "${vorbereitung.hinweis.regel}" ignoriert und wird in ca. einer Minute aus Suche/Baum ausgeblendet. Freigeben: ignore(action:"disable", pattern:"${vorbereitung.hinweis.regel}").`;
          }
          if (result.warnings?.length) {
            response.errorPatterns = {
              count: result.warnings.length,
              warnings: result.warnings,
              hint: `${result.warnings.length} bekannte Fehler-Patterns matchen deinen Code`,
            };
          }
          Object.assign(response, envWeg.felder(), await embeddingPendingHint(project, filePath));
          return response;
        }
        case 'update': {
          const content = reqStr(args, 'content');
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
          const vorbereitung = await pruefeUndBereiteSchreibenVor({ project, filePath, content, aktion: 'update', agentId, reason: str(args, 'reason'), task_id: taskId });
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
          const result = await updateFileInPg(project, filePath, await envWeg.schreibInhalt(content), agentId, 'update', undefined, str(args, 'reason'), enrichment, einzel);
          const response: Record<string, unknown> = { success: true, message: `Datei "${filePath}" aktualisiert (${content.length} Zeichen)` };
          if (vorbereitung.modus === 'direkt_mit_hinweis') {
            await markiereEinzelneDateiIgnoriert(project, filePath);
            response.ignoriert = true;
            response.regel = vorbereitung.hinweis.regel;
            response.message += ` — ACHTUNG: Pfad ist durch die Regel "${vorbereitung.hinweis.regel}" ignoriert und wird in ca. einer Minute aus Suche/Baum ausgeblendet. Freigeben: ignore(action:"disable", pattern:"${vorbereitung.hinweis.regel}").`;
          }
          if (result.warnings?.length) {
            response.errorPatterns = {
              count: result.warnings.length,
              warnings: result.warnings,
              hint: `${result.warnings.length} bekannte Fehler-Patterns matchen deinen Code`,
            };
          }
          Object.assign(response, envWeg.felder(), await embeddingPendingHint(project, filePath));
          return response;
        }
        case 'delete': {
          await snapshotFileVersion(project, filePath, 'delete', str(args, 'reason') ?? 'delete', agentId ?? 'unknown', str(args, 'task_id'));
          await softDeleteFile(project, filePath);
          return { success: true, message: `Datei "${filePath}" geloescht` };
        }
        case 'move': {
          const newPath = reqStr(args, 'new_path');
          await snapshotFileVersion(project, filePath, 'move', str(args, 'reason') ?? 'move', agentId ?? 'unknown', str(args, 'task_id'));
          await moveFileInPg(project, filePath, newPath);
          return { success: true, message: `Datei verschoben: "${filePath}" → "${newPath}"`, ...(await embeddingPendingHint(project, newPath)) };
        }
        case 'copy': {
          const newPath = reqStr(args, 'new_path');
          await copyFileInPg(project, filePath, newPath, agentId, taskId);
          return { success: true, message: `Datei kopiert: "${filePath}" → "${newPath}"`, ...(await embeddingPendingHint(project, newPath)) };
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
            ...(args.ref_vergleich===true?await refVergleich({project,file_path:filePath,content:rawContent,agent_id:agentId,name:str(args,'name')}):{}),
            ...(await embeddingPendingHint(project, filePath)),
          };
        }
        case 'replace_lines': {
          const currentContent = await envWeg.lese();
          if (currentContent === null) return { success: false, error: `Datei "${filePath}" nicht gefunden` };
          const lineStart = num(args, 'line_start');
          const lineEnd = num(args, 'line_end');
          const content = reqStr(args, 'content');
          if (lineStart === undefined || lineEnd === undefined) return { success: false, error: 'line_start und line_end erforderlich' };
          const newContent = replaceLines(currentContent, lineStart, lineEnd, content);
          const result = await updateFileInPg(project, filePath, await envWeg.schreibInhalt(newContent), agentId, 'replace_lines', undefined, str(args, 'reason'), enrichment, einzel);
          const response: Record<string, unknown> = { success: true, message: `Zeilen ${lineStart}-${lineEnd} in "${filePath}" ersetzt` };
          if (result.warnings?.length) {
            response.errorPatterns = {
              count: result.warnings.length,
              warnings: result.warnings,
              hint: `${result.warnings.length} bekannte Fehler-Patterns matchen deinen Code`,
            };
          }
          Object.assign(response, envWeg.felder(), await embeddingPendingHint(project, filePath));
          return response;
        }
        case 'insert_after': {
          const currentContent = await envWeg.lese();
          if (currentContent === null) return { success: false, error: `Datei "${filePath}" nicht gefunden` };
          const afterLine = num(args, 'after_line');
          const content = reqStr(args, 'content');
          if (afterLine === undefined) return { success: false, error: 'after_line erforderlich' };
          const newContent = insertAfterLine(currentContent, afterLine, content);
          const result = await updateFileInPg(project, filePath, await envWeg.schreibInhalt(newContent), agentId, 'insert_after', undefined, str(args, 'reason'), enrichment, einzel);
          const response: Record<string, unknown> = { success: true, message: `Inhalt nach Zeile ${afterLine} in "${filePath}" eingefuegt` };
          if (result.warnings?.length) {
            response.errorPatterns = {
              count: result.warnings.length,
              warnings: result.warnings,
              hint: `${result.warnings.length} bekannte Fehler-Patterns matchen deinen Code`,
            };
          }
          Object.assign(response, envWeg.felder(), await embeddingPendingHint(project, filePath));
          return response;
        }
        case 'delete_lines': {
          const currentContent = await envWeg.lese();
          if (currentContent === null) return { success: false, error: `Datei "${filePath}" nicht gefunden` };
          const lineStart = num(args, 'line_start');
          const lineEnd = num(args, 'line_end');
          if (lineStart === undefined || lineEnd === undefined) return { success: false, error: 'line_start und line_end erforderlich' };
          const newContent = deleteLines(currentContent, lineStart, lineEnd);
          const result = await updateFileInPg(project, filePath, await envWeg.schreibInhalt(newContent), agentId, 'delete_lines', undefined, str(args, 'reason'), enrichment, einzel);
          const response: Record<string, unknown> = { success: true, message: `Zeilen ${lineStart}-${lineEnd} in "${filePath}" geloescht` };
          if (result.warnings?.length) {
            response.errorPatterns = {
              count: result.warnings.length,
              warnings: result.warnings,
              hint: `${result.warnings.length} bekannte Fehler-Patterns matchen deinen Code`,
            };
          }
          Object.assign(response, envWeg.felder(), await embeddingPendingHint(project, filePath));
          return response;
        }
        case 'search_replace': {
          const currentContent = await envWeg.lese();
          if (currentContent === null) return { success: false, error: `Datei "${filePath}" nicht gefunden` };
          const searchStr = reqStr(args, 'search');
          const replaceStr = reqStr(args, 'replace');
          // P15-T10: ohne replace_all muss der Suchtext genau einmal vorkommen — sonst nichts schreiben
          // (vorher: alle Vorkommen ersetzt, 0 Treffer meldete success:true).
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
          const result = await updateFileInPg(project, filePath, await envWeg.schreibInhalt(sr.content), agentId, 'search_replace', undefined, str(args, 'reason'), enrichment, einzel);
          const response: Record<string, unknown> = { success: true, count: sr.count, lines: sr.lines, message: `${sr.count} Vorkommen ersetzt in "${filePath}"` };
          if (result.warnings?.length) {
            response.errorPatterns = {
              count: result.warnings.length,
              warnings: result.warnings,
              hint: `${result.warnings.length} bekannte Fehler-Patterns matchen deinen Code`,
            };
          }
          Object.assign(response, envWeg.felder(), await embeddingPendingHint(project, filePath));
          return response;
        }
        case 'search_replace_batch': {
          const currentContent = await envWeg.lese();
          if (currentContent === null) return { success: false, error: `Datei "${filePath}" nicht gefunden` };
          const rawEdits = args['edits'];
          if (!Array.isArray(rawEdits) || rawEdits.length === 0) {
            return { success: false, error: 'edits muss ein nicht-leeres Array sein' };
          }
          const { content: newContent, result: batchResult } = searchReplaceBatch(currentContent, rawEdits as Array<{ search: string; replace: string; replace_all?: boolean }>);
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
          const result = await updateFileInPg(project, filePath, await envWeg.schreibInhalt(newContent), agentId, 'search_replace_batch', undefined, str(args, 'reason'), enrichment, einzel);
          const response: Record<string, unknown> = {
            success: true,
            ...batchResult,
            message: `${batchResult.applied}/${batchResult.total} Edits angewendet in "${filePath}"`,
          };
          if (result.warnings?.length) {
            response.errorPatterns = {
              count: result.warnings.length,
              warnings: result.warnings,
              hint: `${result.warnings.length} bekannte Fehler-Patterns matchen deinen Code`,
            };
          }
          Object.assign(response, envWeg.felder(), await embeddingPendingHint(project, filePath));
          return response;
        }
        default:
          return { success: false, error: `Unbekannte files action: "${action}"` };
      }
    }

    // =================================================================
    // 15. SHELL — Queue-basiert via Daemon (REST-API-Pfad)
    // =================================================================
    case 'shell': {
      const shellAction = str(args, 'action') ?? 'exec';

      if (shellAction === 'get_stream') {
        // P22-T208/T243: neue Zeilen eines (auch laufenden) Jobs aus PG; Cursor seit_zeile, gedeckelt, mit Hinweis.
        const jobId = str(args, 'id');
        if (!jobId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(jobId)) {
          return { success: false, error: 'invalid_job_id', message: 'get_stream ueber die API braucht id = Job-UUID (aus der exec-Antwort bzw. shell(history)); stream_id gilt nur lokal (stdio).' };
        }
        const stand = await leseShellAusgabeNeu(jobId, { seit_zeile: num(args, 'seit_zeile'), tail_lines: num(args, 'tail_lines') });
        if (stand === null) return { success: false, error: 'unknown_job', message: `Job ${jobId} nicht gefunden` };
        if (stand === undefined) return { success: false, error: 'shell_ausgabe_funktion_aus', message: 'Produkt-Schalter shell_ausgabe_voll ist aus: Ausgabe laufender Jobs gibt es erst nach dem Ende per shell(get|log, id).' };
        return { success: true, ...stand };
      }

      if (shellAction === 'history') {
        const jobs = await getShellJobs({
          anzeige: 'kompakt',
          project: str(args, 'project'),
          limit: num(args, 'limit'),
          offset: num(args, 'offset'),
          status: str(args, 'status') as 'pending' | 'running' | 'done' | 'failed' | 'rejected' | 'timeout' | undefined,
        });
        return { success: true, count: jobs.length, jobs };
      }

      if (shellAction === 'get') {
        const jobId = reqStr(args, 'id');
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(jobId)) {
          return { success: false, error: 'invalid_job_id', message: `"${jobId}" ist keine Job-UUID${/^[0-9a-f]{16}$/i.test(jobId) ? ' (das ist eine stream_id)' : ''} — nutze das id-Feld der exec-Antwort oder shell(history).` };
        }
        const job = await getShellJobById(reqStr(args, 'id'), { anzeige: str(args, 'detail') === 'full' ? 'full' : 'kompakt', betrachter: resolveAgentId(str(args, 'agent_id')) });
        if (!job) {
          return { success: false, error: 'unknown_job', message: `Job ${reqStr(args, 'id')} nicht gefunden` };
        }
        return { success: true, job };
      }

      if (shellAction === 'log_loeschen') {
        return {success:true,...await entferneLogStrom(reqStr(args,'project'),reqStr(args,'log_strom'),resolveAgentId(effectiveAgentId??str(args,'agent_id'))??'')};
      }

      if (shellAction === 'log') {
        const strom=str(args,'log_strom');
        if(strom) {
          const project=reqStr(args,'project');
          const schalter=await logStromSchalter(project);
          if(!schalter.aktiv)return {success:false,error:'log_strom_funktion_aus',schalter};
          return {success:true,...await leseLogStromEnde(project,strom,num(args,'tail_lines'))};
        }
        const id = reqStr(args, 'id');
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
          return { success: false, error: 'invalid_job_id', message: `"${id}" ist keine Job-UUID${/^[0-9a-f]{16}$/i.test(id) ? ' (das ist eine stream_id)' : ''} — nutze das id-Feld der exec-Antwort oder shell(history).` };
        }
        const query = str(args, 'query');
        const filter = str(args, 'filter');
        if (query || filter) {
          const result = await searchShellJobLog(id, query ?? '', {
            regex: bool(args, 'regex') === true,
            case_sensitive: bool(args, 'case_sensitive') === true,
            max_matches: num(args, 'max_matches'),
            // P22-T243: Umgebung, Filter und Bereich der Suche (wirken mit Schalter shell_ausgabe_voll).
            kontext_zeilen: num(args, 'kontext_zeilen'),
            filter,
            from_line: num(args, 'from_line'),
            to_line: num(args, 'to_line'),
          });
          if (!result) return { success: false, error: 'unknown_job', message: `Job ${id} nicht gefunden` };
          return { success: !result.error, ...result };
        }
        const result = await getShellJobLogLines(id, num(args, 'from_line'), num(args, 'to_line'));
        if (!result) return { success: false, error: 'unknown_job', message: `Job ${id} nicht gefunden` };
        return { success: true, ...result };
      }

      if (shellAction === 'activity') {
        const a = args as Record<string, unknown>;
        const rows = await queryToolCalls({
          project: str(args, 'project'),
          agentId: strArray(a, 'agent_ids'),
          tool: strArray(a, 'tools'),
          status: (a.errors_only === true || a.errors_only === 'true') ? 'error' : undefined,
          mutationsOnly: a.mutations_only === true || a.mutations_only === 'true',
          since: str(args, 'since'),
          limit: num(args, 'limit'),
          detail: (str(args, 'detail') as 'meta' | 'summary' | 'full' | undefined) ?? 'meta',
        });
        return { success: true, count: rows.length, detail: str(args, 'detail') ?? 'meta', activity: rows };
      }

      if (shellAction === 'maskieren') {
        // P10-T73: bestaetigt demaskierten Job vor Fristende wieder maskieren (Liste shell_demaskierungen).
        const { maskiereFaelligeShellJobs } = await import('@synapse/core');
        const res = await maskiereFaelligeShellJobs({ job_id: reqStr(args, 'id') });
        return { success: true, ...res,
          ...(res.nachmaskiert ? {} : { hinweis: 'Job steht nicht in der Liste bestaetigt demaskierter Jobs (bereits maskiert).' }) };
      }

      if (shellAction === 'cancel') {
        // SH-2/E6: Die Berechtigung prueft cancelShellJob serverseitig gegen die
        // gespeicherte agent_id des Jobs. resolveAgentId leitet die eigene ID aus
        // dem Header ab — ein Agent kann sich hier nicht als jemand anderes ausgeben.
        const res = await cancelShellJob(reqStr(args, 'id'), resolveAgentId(str(args, 'agent_id')));
        // Siehe hide: ohne das steht der Abbruch mit project=NULL im Activity-Store.
        if (res.project && !args.project) args.project = res.project;
        return { success: res.ok, ...res };
      }

      if (shellAction === 'hide') {
        // Berechtigung serverseitig, wie bei cancel: die eigene ID kommt aus dem
        // Header, ein Agent kann sich hier nicht als jemand anderes ausgeben.
        // ⚠️ strArray STATT Array.isArray. Der Connector schickt Arrays als JSON-STRING:
        // gemessen kam for_agents als "[\"a\", \"b\"]" an, nicht als Array. Array.isArray war
        // damit false, der Handler fiel auf null zurueck und blendete fuer ALLE aus —
        // unter einer Erfolgsmeldung, die das Gegenteil dessen tat, was verlangt war.
        // strArray kennt alle drei Formen und wird aus demselben Grund schon bei
        // agent_ids/tools benutzt. Wer hier einen neuen Listen-Parameter ergaenzt,
        // nimmt strArray — nicht die eigene Pruefung.
        const res = await hideShellJobHints(
          reqStr(args, 'id'),
          resolveAgentId(str(args, 'agent_id')),
          strArray(args, 'for_agents') ?? null,
        );
        // Projekt nachtragen, damit der Eintrag im Activity-Store auffindbar ist:
        // die Log-Zeile am Ende liest toolArgs.project, und hide kennt nur eine
        // Job-ID. Dasselbe Muster, mit dem weiter oben schon agent_id nachgetragen
        // wird. Ohne das ist ausgerechnet die Aktion, die Hinweise fuer andere
        // unterdrueckt, ueber activity(project:"...") nicht auffindbar.
        if (res.project && !args.project) args.project = res.project;
        return { success: res.ok, ...res };
      }

      if (shellAction !== 'exec') {
        return { success: false, error: `Unbekannte shell action: "${shellAction}"` };
      }

      const project = reqStr(args, 'project');
      const command = reqStr(args, 'command');
      // E2: Die Vorschau bleibt vollständig im API-Prozess. Nur der feste Abruf gelangt in die lokale Queue.
      const auszug = await bereiteTeilprojektVor(project, command, args);
      if (auszug && 'antwort' in auszug) return auszug.antwort;
      const strom = str(args, 'log_strom');
      if(strom !== undefined){
        try{pruefeLogStromName(strom);}catch{return {success:false,error:'log_strom_name_ungueltig'};}
        const s=await logStromSchalter(project);
        if(!s.aktiv)return {success:false,error:'log_strom_funktion_aus',schalter:s};
      }
      const cwdRel = str(args, 'cwd_relative');
      const tailLines = num(args, 'tail_lines');
      // SH-1: timeout_ms ist kein Tool-Parameter mehr. Es wurde von Agenten
      // routinemaessig hochgesetzt, weil der Rueckgabestatus 'timeout' wie ein
      // Fehlschlag aussah. Stattdessen feste Werte: nach DETACH_AFTER_MS kehrt
      // der Call zurueck, der Job laeuft bis HARD_LIMIT_MS weiter.
      const timeoutMs = HARD_LIMIT_MS;

      // Auto-Routing: target=auto|local|workspace (Default auto). isolated=true ist
      // Kurzform fuer target=workspace. Auto entscheidet anhand daemon_heartbeats:
      // frischer Heartbeat (<30s) → local (shell-queue), sonst → workspace (Docker).
      const targetArg = (str(args, 'target') ?? 'auto').toLowerCase();
      const isolated = bool(args, 'isolated') === true;
      const angefragterHost = args.hostname;
      if (angefragterHost !== undefined && typeof angefragterHost !== 'string') {
        return { success: false, error: 'hostname_ungueltig' };
      }
      if (angefragterHost !== undefined && (isolated || targetArg === 'workspace')) {
        return { success: false, error: 'zielhost_widerspruch' };
      }
      const target = isolated || targetArg === 'workspace' ? 'workspace' : 'local';

      if (target === 'workspace') {
        const { getWorkspaceOrchestrator } = await import('../services/workspace-orchestrator.js');
        const orch = getWorkspaceOrchestrator();
        if (!orch || !orch.isAvailable()) {
          return {
            success: false,
            executed_via: 'workspace',
            error: 'workspace_unavailable',
            message: 'Workspace-Orchestrator nicht verfuegbar (Docker-Socket fehlt oder deaktiviert) UND kein lokaler Daemon aktiv.',
          };
        }
        try {
          // BEKANNTE LUECKE (SH-1): der Workspace-Pfad fuehrt synchron aus und
          // kennt keine Job-Queue — es gibt hier nichts, woran man sich spaeter
          // wieder anhaengen koennte. Er kann daher NICHT abgeloest werden und
          // behaelt eine echte Abbruchgrenze. Fuer lange Laeufe target:"local".
          // Die Ablaufmeldung sagt das ausdruecklich, statt nur 'timeout' zu melden.
          const r = await orch.exec(project, command, {
            timeoutMs: WORKSPACE_EXEC_TIMEOUT_MS,
            agent_id:resolveAgentId(str(args,'agent_id')),
            ...shellSicherungsParameter(args),
            workingDir: cwdRel ? `/workspace/${cwdRel.replace(/^\/+/, '')}` : undefined,
            workspace: str(args, 'workspace'),
            log_strom: strom,
          });
          const tail = tailLines && r.stdout
            ? r.stdout.split('\n').slice(-tailLines)
            : r.stdout.split('\n');
          // P23-T3: stufe rueckfrage ohne Lage-Baum (Schalter tool_antworten_schlank).
          return await schlankeShellRueckfrageWennAktiv(project, {
            success: r.exitCode === 0 && !r.timedOut && !r.log_strom_unvollstaendig,
            ...(r.log_strom_unvollstaendig ? {log_strom_unvollstaendig:true,message:'Log-Strom-Uebertragung unvollstaendig.'} : {}),
            executed_via: 'workspace',
            status: r.status??(r.timedOut ? 'timeout' : (r.exitCode === 0 ? 'done' : 'failed')),
            ...shellSicherungsAntwortAus(r as unknown as Record<string,unknown>),
            // P10-T71: Warnhinweis (Stufe hinweis) wie im lokalen Pfad mitliefern, sonst sieht der Agent ihn nie.
            ...(()=>{const h=(r as unknown as {sicherung_hinweis?:{risiko?:string;danach?:string}}).sicherung_hinweis;
              return h?{sicherung_hinweis:h,message:'Hinweis: '+(h.risiko??'')+' '+(h.danach??'')}:{};})(),
            exit_code: r.exitCode,
            ...(r.quellen_pruefung_ausstehend?{quellen_pruefung_ausstehend:true,...(r.id?{id:r.id}:{})}:{}),
            ...(r.quellen_wiederhergestellt?.length?{quellen_wiederhergestellt:r.quellen_wiederhergestellt,...(r.id?{id:r.id}:{})}:{}),
            // P22-T243: ohne tail_lines war tail bisher die ganze stdout - jetzt gedeckelt (Schalter shell_ausgabe_voll).
            ...await begrenzeShellTail(project, tail, tailLines),
            stderr_tail: r.stderr ? r.stderr.split('\n').slice(-20) : undefined,
            duration_ms: r.durationMs,
            ...(r.timedOut
              ? {
                  message:
                    `Abgebrochen nach ${Math.round(WORKSPACE_EXEC_TIMEOUT_MS / 1000)} s. Der Workspace-Container ` +
                    `fuehrt synchron aus und kann NICHT im Hintergrund weiterlaufen. Fuer lange Laeufe ` +
                    `target:"local" verwenden — dort loest sich der Aufruf ab und der Job laeuft zu Ende.`,
                }
              : {}),
          });
        } catch (err) {
          return {
            success: false,
            executed_via: 'workspace',
            error: 'workspace_exec_failed',
            message: (err as Error).message,
          };
        }
      }

      // target === 'local' — bestehender Queue-Pfad
      const einreihung = await enqueueShellJob({
        project,
        command,
        ...(auszug ? {teilprojekt: auszug.teilprojekt} : {}),
        ...shellSicherungsParameter(args),
        cwd_relative: cwdRel,
        hostname: angefragterHost,
        heartbeatPruefen: true,
        timeout_ms: timeoutMs,
        tail_lines: await begrenzeShellTailLines(project, tailLines),
        // SH-4: gehoert in den Schluessel — derselbe Build im Container und auf
        // dem Daemon sind zwei Ergebnisse, nicht eines.
        target,
        workspace: str(args, 'workspace'),
        force: bool(args, 'force') === true,
        log_strom: str(args, 'log_strom'),
        // Attribution: args.agent_id ist im Cloud-Pfad bereits aus dem Header
        // befuellt (deriveAgentIdFromHeaders) bzw. vom Caller gesetzt; Spezialist
        // faellt ueber resolveAgentId auf SYNAPSE_AGENT_NAME zurueck.
        agent_id: resolveAgentId(str(args, 'agent_id')),
      }).catch((error: unknown) => {
        if (error instanceof DaemonZielhostFehler || error instanceof TeilprojektFreigabeFehler) return { fehler: error } as const;
        throw error;
      });
      if ('fehler' in einreihung) return { success: false, error: einreihung.fehler.code, message: einreihung.fehler.message };
      const { id, hostname, stream_id, attached, attached_to, reused, message: anhaengMeldung } = einreihung;

      // SH-1: Wir warten nur bis zur Abloesegrenze. Danach kehrt der Call mit
      // status 'running_background' zurueck — der Job laeuft weiter und das
      // Ergebnis wird vollstaendig nach PG geschrieben (shell(get)/shell(log)).
      // Task b5b5304a: eine neue Nachricht in einem Channel des Agenten beendet das Warten
      // sofort (status 'running', unterbrochen_durch) — der Job laeuft weiter.
      const result = await waitForShellJob(id, DETACH_AFTER_MS, { agentId: resolveAgentId(str(args, 'agent_id')) });

      // P23-T3: stufe rueckfrage ohne Lage-Baum (Schalter tool_antworten_schlank).
      return await schlankeShellRueckfrageWennAktiv(project, {
        success: !result.error,
        executed_via: 'local',
        ...(hostname ? { hostname } : {}),
        ...shellSicherungsAntwortAus(result as unknown as Record<string,unknown>),
        id, // Job-UUID fuer shell(get)/shell(log) — DX-Befund 2
        status: result.status,
        stream_id: result.stream_id,
        exit_code: result.exit_code,
        // P22-T243: tail gedeckelt (Schalter shell_ausgabe_voll), volle Ausgabe per shell(log, id).
        ...await begrenzeShellTail(project, result.tail, tailLines),
        error: result.error,
        // Beim Anhaengen erklaert die Meldung aus enqueue, WARUM kein eigener
        // Lauf gestartet wurde — die haette das Job-Ergebnis sonst ueberschrieben.
        // Bei attached/reused erklaert die Meldung aus enqueue, WARUM kein
        // eigener Lauf stattfand — sonst haelt der Agent das Ergebnis fuer seines.
        message: result.unterbrochen_durch
          ? [result.message, (attached || reused) ? anhaengMeldung : undefined].filter(Boolean).join(' ')
          : (attached || reused) ? anhaengMeldung : result.message,
        ...(attached ? { attached: true, attached_to } : {}),
        ...(reused ? { reused: true } : {}),
        ...(result.unterbrochen_durch ? { unterbrochen_durch: result.unterbrochen_durch } : {}),
        // P23-T3 Punkt 6b (Schalter shell_fremde_ergebnisse): gleicher beendeter Lauf eines anderen Agenten -> Abrufweg.
        ...(attached || reused ? {} : await fremderLaufFeld({ project, command, cwd_relative: cwdRel, hostname, agent_id: resolveAgentId(str(args, 'agent_id')), ausser_job_id: id })),
      });
    }

    // =================================================================
    // 17. CODE_CHECK
    // =================================================================
    // P15-T37: Dispatcher aus core, derselbe wie im lokalen MCP-Server.
    case 'code_check':
      return fuehreCodeCheckAus(args, effectiveAgentId);

    // =================================================================
    // 19. IGNORE — welche Dateien Synapse sieht (IGN-2)
    // =================================================================
    case 'ignore': {
      const igAktion = reqStr(args, 'action');
      const igProjekt = reqStr(args, 'project');
      switch (igAktion) {
        case 'list': {
          const regeln = await listeIgnoreRegeln(igProjekt);
          return {
            success: true,
            count: regeln.length,
            rules: regeln,
            hinweis:
              'Reihenfolge zaehlt: die spaetere Regel gewinnt. Gesperrte Regeln (locked) lassen sich nicht abschalten — ' +
              'sie halten Paket- und Build-Verzeichnisse aus dem Index.',
          };
        }
        case 'einblenden': {
          const muster = reqStr(args, 'pattern');
          const dauer = str(args, 'dauer');
          if (!dauer) throw new Error("dauer erforderlich, z.B. '5m', '2h', '1d'");
          const ergebnis = await blendeVoruebergehendEin(igProjekt, muster, dauer);
          if (!ergebnis.ok) return { success: false, error: ergebnis.grund, pattern: muster };
          return {
            success: true,
            pattern: muster,
            eingeblendet_bis: ergebnis.bis,
            sekunden: ergebnis.sekunden,
            message:
              `"${muster}" ist fuer ${ergebnis.sekunden} Sekunden eingeblendet (bis ${ergebnis.bis}). ` +
              'Danach greift die Regel von selbst wieder — du musst nichts zuruecksetzen.',
          };
        }

        case 'add': {
          const einzeln = str(args, 'pattern');
          const mehrere = Array.isArray(args.patterns) ? (args.patterns as string[]) : [];
          const liste = mehrere.length ? mehrere : einzeln ? [einzeln] : [];
          if (!liste.length) throw new Error('pattern oder patterns[] erforderlich');
          const ergebnis = await fuegeIgnoreRegelnHinzu(
            igProjekt,
            liste.map((muster) => ({
              pattern: muster,
              scope: str(args, 'scope'),
              kommentar: str(args, 'kommentar'),
              modus: str(args, 'modus') === 'gesperrt' ? ('gesperrt' as const) : ('ausgeblendet' as const),
            })),
            resolveAgentId(str(args, 'agent_id')) ?? undefined,
          );
          return {
            success: true,
            ...ergebnis,
            message:
              `${ergebnis.hinzugefuegt.length} Regel(n) angelegt` +
              (ergebnis.uebersprungen.length ? `, ${ergebnis.uebersprungen.length} gab es schon` : ''),
          };
        }
        case 'remove': {
          const ergebnis = await entferneIgnoreRegel(igProjekt, reqStr(args, 'pattern'), resolveAgentId(str(args, 'agent_id')));
          return { success: ergebnis.entfernt, ...ergebnis };
        }
        case 'enable':
        case 'disable': {
          const ergebnis = await schalteIgnoreRegel(igProjekt, reqStr(args, 'pattern'), igAktion === 'enable', resolveAgentId(str(args, 'agent_id')));
          return { success: ergebnis.geschaltet, ...ergebnis };
        }
        case 'test': {
          const ergebnis = await pruefeIgnorePfad(igProjekt, reqStr(args, 'file_path'));
          return { success: true, ...ergebnis };
        }
        default:
          return { success: false, error: `Unbekannte ignore action: "${igAktion}"` };
      }
    }

    // =================================================================
    // 18. GUIDE — Web-KI-Onboarding + Tool-Dokumentation
    // =================================================================
    // =================================================================
    // ARTEFAKT (Hauptagent) — Orchestrierung in services/agent-runtime/artefakt-tool.ts
    // =================================================================
    case 'artefakt': {
      // P22-T141: zeigen (Main-Session) plus vorlieben/vorbild/versuch (Design-Gedaechtnis, jede Identitaet).
      return fuehreArtefaktAus(args, effectiveAgentId);
    }

    case 'guide': {
      const toolName = str(args, 'tool_name');
      const actionName = str(args, 'action_name');

      if (!toolName) {
        return {
          success: true,
          scope: 'overview',
          content: GUIDE_OVERVIEW,
          available_tools: Object.keys(TOOL_GUIDES),
          tip: 'Rufe guide({ tool_name: "<name>" }) fuer Detail-Doku zu einem einzelnen Tool auf.',
        };
      }

      // P22-T131: Ausweis-Parameter im Guide als agent_kennung bei Schalter agent_kennung_werbung EIN (global).
      const toolGuide = await guideFuerKennung(TOOL_GUIDES[toolName]);
      if (!toolGuide) {
        return {
          success: false,
          error: `Kein Guide fuer Tool "${toolName}" gefunden.`,
          available_tools: Object.keys(TOOL_GUIDES),
        };
      }

      if (actionName) {
        const action = toolGuide.actions?.[actionName];
        if (!action) {
          return {
            success: false,
            error: `Kein Guide fuer Action "${actionName}" in Tool "${toolName}" gefunden.`,
            available_actions: toolGuide.actions ? Object.keys(toolGuide.actions) : [],
          };
        }
        return {
          success: true,
          scope: 'action',
          tool: toolName,
          action: actionName,
          guide: action,
        };
      }

      return {
        success: true,
        scope: 'tool',
        tool: toolName,
        guide: toolGuide,
        tip: toolGuide.actions
          ? `Dieses Tool hat mehrere Actions: ${Object.keys(toolGuide.actions).join(', ')}. Rufe guide({ tool_name: "${toolName}", action_name: "<action>" }) fuer Detail-Doku.`
          : undefined,
      };
    }

    case 'workspace': {
      const { getWorkspaceOrchestrator } = await import('../services/workspace-orchestrator.js');
      const orch = getWorkspaceOrchestrator();
      if (!orch || !orch.isAvailable()) {
        return { success: false, error: 'Workspace-Orchestrator nicht verfuegbar (Docker-Socket fehlt oder ausgeschaltet)' };
      }
      // Helper: jede workspace-Response bekommt dns_name damit ki-browser
      // den DNS-Namen statt der wechselnden IP nutzt. WS3: pro (project, name).
      const dnsForProject = (p: string, ws = 'main'): string => orch.internalUrl(p, 0, ws).replace(/:0$/, '').replace(/^http:\/\//, '');
      const wsArg = str(args, 'name') ?? 'main';
      switch (action) {
        case 'list': {
          const workspaces = await orch.listWorkspaces();
          const enriched = workspaces.map((w) => ({ ...w, dns_name: dnsForProject(w.project, w.name) }));
          return { success: true, workspaces: enriched, count: enriched.length };
        }
        case 'start': {
          const project = reqStr(args, 'project');
          const containerId = await orch.ensureProjectRunning(project, wsArg, str(args, 'role'));
          return { success: true, project, workspace: wsArg, container_id: containerId, dns_name: dnsForProject(project, wsArg), dns_hint: `Andere proxynet-Container (z.B. ki-browser oder andere Workspaces dieses Projekts) erreichen diesen Workspace via http://${dnsForProject(project, wsArg)}:<port>. Niemals IP verwenden — die wechselt bei Restart.` };
        }
        case 'stop': {
          const project = reqStr(args, 'project');
          await orch.stopProject(project, 'mcp-manual', wsArg);
          return { success: true, project, workspace: wsArg, stopped: true };
        }
        case 'pin': {
          const project = reqStr(args, 'project');
          await orch.pin(project, true, wsArg);
          return { success: true, project, workspace: wsArg, pinned: true };
        }
        case 'unpin': {
          const project = reqStr(args, 'project');
          await orch.pin(project, false, wsArg);
          return { success: true, project, workspace: wsArg, pinned: false };
        }
        case 'exec': {
          const project = reqStr(args, 'project');
          const command = reqStr(args, 'command');
          const exposePorts = Array.isArray((args as Record<string, unknown>).expose_ports)
            ? ((args as Record<string, unknown>).expose_ports as unknown[]).map(Number).filter(Number.isFinite)
            : undefined;
          const result = await orch.exec(project, command, {
            timeoutMs: num(args, 'timeout_ms'),
            agent_id:resolveAgentId(str(args,'agent_id')),
            ...shellSicherungsParameter(args),
            workingDir: str(args, 'working_dir'),
            exposePorts,
            workspace: wsArg,
            role: str(args, 'role'),
          });
          return { success: result.ausgefuehrt!==false, project, workspace: wsArg, dns_name: dnsForProject(project, wsArg), ...result };
        }
        case 'materialize': {
          const project = reqStr(args, 'project');
          const ignorePatterns = Array.isArray((args as Record<string, unknown>).ignore_patterns)
            ? (args as Record<string, unknown>).ignore_patterns as string[] : undefined;
          const r = await orch.materialize(project, { ignorePatterns });
          return { success: true, project, ...r };
        }
        case 'commit': {
          const project = reqStr(args, 'project');
          const ignorePatterns = Array.isArray((args as Record<string, unknown>).ignore_patterns)
            ? (args as Record<string, unknown>).ignore_patterns as string[] : undefined;
          const r = await orch.commit(project, { ignorePatterns });
          return { success: true, project, ...r };
        }
        case 'configure': {
          const project = reqStr(args, 'project');
          const r = await orch.configure(project, {
            cpuLimit: num(args, 'cpu_limit'),
            memLimitMb: num(args, 'mem_limit_mb'),
            pidsLimit: num(args, 'pids_limit'),
            tmpfsMb: num(args, 'tmpfs_mb'),
            image: str(args, 'image'),
          }, wsArg);
          return {
            success: true,
            project,
            workspace: wsArg,
            ...r,
            hint: r.requiresRestart
              ? 'Workspace ist aktiv — Aenderungen greifen nach workspace(stop) + start/exec.'
              : 'Aenderungen greifen beim naechsten Container-Start.',
          };
        }
        case 'reset_home': {
          const project = reqStr(args, 'project');
          const r = await orch.resetHome(project, wsArg);
          return {
            success: true,
            project,
            workspace: wsArg,
            ...r,
            hint: 'Container gestoppt + HOME-Volume entfernt. Naechster workspace-Zugriff startet mit frischem /home/synapse (Caches/Toolchains im Home sind weg, /workspace unveraendert).',
          };
        }
        case 'make_writable': {
          const project = reqStr(args, 'project');
          const r = await orch.makeWritable(project, reqStr(args, 'path'), wsArg);
          return {
            success: true,
            project,
            workspace: wsArg,
            ...r,
            hint: 'Pfad gehoert jetzt synapse (u+rwX) — gedacht fuer Build-Artefakte (target/, build/, dist/). Source-Edits weiter via files-Tool: der PG-Sync setzt synchronisierte Dateien wieder auf root/0444.',
          };
        }
        case 'role_set': {
          const role = await orch.roleSet({
            project: str(args, 'project') ?? null,   // weggelassen = globale Rolle
            role: reqStr(args, 'role'),
            image: str(args, 'image'),
            cpuLimit: num(args, 'cpu_limit'),
            memLimitMb: num(args, 'mem_limit_mb'),
            pidsLimit: num(args, 'pids_limit'),
            tmpfsMb: num(args, 'tmpfs_mb'),
            initCommand: str(args, 'init_command'),
            description: str(args, 'description'),
            devices: strArray(args, 'devices'),
            securityOpts: strArray(args, 'security_opts'),
            capAdd: strArray(args, 'cap_add'),
          });
          return { success: true, role, hint: 'Rolle = Template. Instanziieren: workspace(start|exec, name: "<instanz>", role: "<rolle>") — beliebig oft (db-1, db-2, ...). Template-Aenderungen wirken ab dem naechsten Container-Start der Instanzen.' };
        }
        case 'role_list': {
          const roles = await orch.roleList(str(args, 'project'));
          return { success: true, count: roles.length, roles, hint: 'project-Param zeigt globale + projekt-scoped Rollen; projekt-scoped schlaegt global bei gleichem Namen.' };
        }
        case 'role_delete': {
          const deleted = await orch.roleDelete(reqStr(args, 'role'), str(args, 'project') ?? null);
          return { success: true, deleted, hint: deleted ? 'Rolle entfernt — bestehende Instanzen behalten ihre Row-Konfiguration, nur der init_command-Lookup laeuft kuenftig ins Leere.' : 'Keine Rolle mit diesem Namen im angegebenen Scope (project weglassen = global).' };
        }
        default:
          return { success: false, error: `Unbekannte workspace action: "${action}"` };
      }
    }

    case 'skills': {
      const {
        searchSkills, listSkills, getSkillSection, getSkillFull, holeOffeneSkillVorschlaege,
        speichereSkillSection, loescheSkillSection, loescheSkill, ersetzeSkill,
      } = await import('@synapse/core');
      // P12-T13: Tags als Array oder Komma-Liste
      const tagsAus = (wert: unknown): string[] | undefined =>
        Array.isArray(wert) ? wert.map(String)
          : typeof wert === 'string' ? wert.split(',').map((t) => t.trim()).filter(Boolean)
          : undefined;
      const scopeAus = (wert: unknown): 'global' | 'project' | 'agent' | undefined =>
        wert === 'global' || wert === 'project' || wert === 'agent' ? wert : undefined;
      const EMBED_HINWEIS = 'In PostgreSQL gespeichert und sofort ueber list/get_section/get_full lesbar. ' +
        'Die semantische Suche (search) spiegelt die Aenderung erst, wenn der Vektor nachgereicht ist.';
      // Erwartete Schreibfehler (Section schon da / fehlt) als klare Antwort statt Exception
      const alsSchreibfehler = (fehler: unknown) => {
        const f = fehler as { name?: string; code?: string; message?: string };
        if (f?.name === 'SkillSchreibFehler') return { success: false, error: f.code, message: f.message };
        throw fehler;
      };
      // Wer das Skill-Tool ueberhaupt anfasst, interessiert sich fuer Skills. Genau dann ist
      // der Rest des Vorrats nuetzlich: alles ab dem vierten Treffer bliebe sonst fuer immer
      // verborgen, weil jeder Skill einem Agenten nur EINMAL gezeigt wird.
      // ⚠️ AN JEDER skills-ACTION, nicht nur beim Lesen (Korrektur 02.08.2026). Vorher hing es
      // nur an get_full/get_section mit der Begruendung, bei search/list waere es Rauschen.
      // Gemessen im Betrieb: zwei GPT-Agenten riefen AUSSCHLIESSLICH skills.search auf, bekamen
      // nie einen Nachschlag, und fuer einen von ihnen lagen fuenf vorberechnete Kandidaten
      // unangetastet im Vorrat. Ein Vorschlag, den der Aufrufer nie zu sehen bekommt, ist
      // teurer als jedes Rauschen — die Auswahl trifft ohnehin die KI, der Score steht dabei.
      const naechsteVorschlaege = async () => {
        if (!effectiveAgentId) return {};
        const weitere = await holeOffeneSkillVorschlaege(effectiveAgentId);
        return weitere.suggestions.length > 0
          ? { skill_suggestions: weitere.suggestions, skill_hook_metrics: weitere.metrics }
          : {};
      };
      // P23-T1 (2b): 99%-Kette beim Skill-Abruf - im gelesenen Skill woertlich genannte Skills kommen ohne
      // Embedding in den Vorrat, der gelesene Skill gilt als gesehen. Vor naechsteVorschlaege, damit sie
      // sofort nachruecken. Fehler bleiben im Hook (bereiteVerknuepfteSkillsVor wirft nie).
      const verknuepfteSkills = async (skillName: string, inhalt: string) => {
        if (!effectiveAgentId || !skillName) return;
        const { bereiteVerknuepfteSkillsVor, aktuellerAgentPrincipal } = await import('@synapse/core');
        await bereiteVerknuepfteSkillsVor(
          str(args, 'project') ?? aktuellerAgentPrincipal()?.project ?? '', skillName, inhalt, effectiveAgentId,
        );
      };
      switch (action) {
        case 'search': {
          const query = reqStr(args, 'query');
          const limit = Math.min(num(args, 'limit') ?? 5, 20);
          const skillNameFilter = str(args, 'skill_name'); // optional: nur innerhalb 1 Skill
          const hits = await searchSkills(query, limit, skillNameFilter);
          // P15-T8: Mindest-Score der Claude-Code-Hooks (skill-suggest*.sh) aus dem Modellprofil, Zweck hook.
          // null = Modell nicht kalibriert -> die Hooks zeigen nichts (kein Altwert).
          const hookSchwelle = await scoreSchwelleOderHinweis('hook');
          return {
            success: true, experimental: true, count: hits.length, scope: skillNameFilter ? 'skill:' + skillNameFilter : 'all', hits,
            score_schwelle: hookSchwelle.schwelle,
            ...(hookSchwelle.hinweis ? { score_schwelle_hinweis: hookSchwelle.hinweis } : {}),
            ...(await naechsteVorschlaege()),
          };
        }
        case 'list': {
          const skillName = str(args, 'skill_name');
          const skills = await listSkills(skillName);
          return { success: true, experimental: true, count: skills.length, skills, ...(await naechsteVorschlaege()) };
        }
        case 'get_section': {
          const sec = await getSkillSection(reqStr(args, 'skill_name'), reqStr(args, 'section'));
          if (!sec) return { success: false, experimental: true, error: 'not_found', message: 'skill_name + section nicht gefunden' };
          await verknuepfteSkills(sec.skill_name || reqStr(args, 'skill_name'), sec.content ?? '');
          return { success: true, experimental: true, ...sec, ...(await naechsteVorschlaege()) };
        }
        case 'get_full': {
          const sections = await getSkillFull(reqStr(args, 'skill_name'));
          if (sections.length === 0) return { success: false, experimental: true, error: 'not_found', message: 'skill_name nicht gefunden' };
          await verknuepfteSkills(sections[0].skill_name, sections.map((s) => s.content ?? '').join('\n\n'));
          return {
            success: true, experimental: true,
            skill_name: sections[0].skill_name,
            section_count: sections.length,
            sections,
            ...(await naechsteVorschlaege()),
          };
        }
        case 'add_section':
        case 'update_section': {
          try {
            const r = await speichereSkillSection({
              skill_name: reqStr(args, 'skill_name'),
              section: reqStr(args, 'section'),
              content: reqStr(args, 'content'),
              tags: tagsAus((args as Record<string, unknown>).tags),
              scope: scopeAus(str(args, 'scope')),
              project: str(args, 'skill_project') ?? null,
              agent: str(args, 'skill_agent') ?? null,
            }, { modus: action === 'add_section' ? 'anlegen' : 'aendern' });
            return { success: true, ...r, ...(r.embeddings_pending ? { embeddings_hint: EMBED_HINWEIS } : {}), ...(await naechsteVorschlaege()) };
          } catch (fehler) {
            return alsSchreibfehler(fehler);
          }
        }
        case 'delete_section': {
          const r = await loescheSkillSection(reqStr(args, 'skill_name'), reqStr(args, 'section'), {
            scope: scopeAus(str(args, 'scope')),
            project: str(args, 'skill_project') ?? null,
            agent: str(args, 'skill_agent') ?? null,
          });
          if (r.geloescht === 0) return { success: false, error: 'not_found', message: 'skill_name + section (+ Sicht) nicht gefunden' };
          return { success: true, ...r };
        }
        case 'delete_skill': {
          const r = await loescheSkill(reqStr(args, 'skill_name'));
          return { success: true, ...r };
        }
        case 'replace_skill': {
          const roh = (args as Record<string, unknown>).sections;
          if (!Array.isArray(roh) || roh.length === 0) {
            return { success: false, error: 'invalid_sections', message: 'sections[] muss mindestens eine Section enthalten (zum Entfernen delete_skill)' };
          }
          const sections = roh.map((s) => {
            const o = (s ?? {}) as Record<string, unknown>;
            return {
              section: String(o.section ?? ''),
              content: String(o.content ?? ''),
              tags: tagsAus(o.tags),
              scope: scopeAus(o.scope),
              project: typeof o.project === 'string' ? o.project : null,
              agent: typeof o.agent === 'string' ? o.agent : null,
            };
          });
          const r = await ersetzeSkill(reqStr(args, 'skill_name'), sections);
          return { success: true, ...r, ...(r.embeddings_pending ? { embeddings_hint: EMBED_HINWEIS + ' Massenweg: der Backlog bettet gedrosselt nach.' } : {}) };
        }
        default:
          return { success: false, error: `Unbekannte skills action: "${action}"` };
      }
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

/**
 * EIN tools/list-Weg fuer POST / und POST /mcp/messages (vorher zweimal in den Routen).
 * Hauptagenten-Aufrufer sehen GENAU EIN Werkzeug (Auflage 26.08.2026).
 * P15-T33 E0.5: bei GLOBAL abgeschaltetem Jev fehlt das Tool jev.
 * P22-T56: die Variante (ausweis/legacy/gemeinsam) haengt an der Verbindung; Debug unter _meta nur bei Schalter EIN.
 */
async function toolsListeErgebnis(
  headers: Record<string, unknown>,
  mainAccess: MainToolAccess,
  internMcpUser = false,
): Promise<Record<string, unknown>> {
  const ausweis = typeof headers['x-synapse-agent-token'] === 'string' ? headers['x-synapse-agent-token'] as string : undefined;
  const verbindung = await entscheideToolListeVerbindung({
    transport: 'rest', transportToken: ausweis,
    userAgent: typeof headers['user-agent'] === 'string' ? headers['user-agent'] as string : undefined,
  });
  const basis = mainAccess.profile === 'artefakt-only' && mainAccess.sessionId ? MCP_TOOLS : await filtereJevTool(MCP_TOOLS);
  return {
    tools: await mainToolListeMitProfil(await beworbeneAgentTools(basis, { mitAusweis: ausweis !== undefined, verbindung }), mainAccess, ausweis, internMcpUser),
    ...toolListeMeta(verbindung),
  };
}

/**
 * P22-T155 (R4): Abweisung VOR mitAgentToolAufruf (Hauptagenten-Profil, Sessionbindung) protokollieren. Absender nur lesend aus
 * dem Ausweis (absenderFuerAbweisung, keine Rechte, kein Lauf); identity_id nur im Heimatprojekt des Ausweises. args_preview
 * ohne Ausweisfelder, logToolCall schwaerzt wie bei jedem Aufruf. Best-effort.
 */
async function protokolliereFruehAbweisung(toolName: string, args: Record<string, unknown>, transportToken: string | undefined,
  agentId: string | null, antwort: { error: string } & Record<string, unknown>): Promise<void> {
  try {
    const a = await absenderFuerAbweisung(args, transportToken);
    const { token: _token, agent_kennung: _kennung, ...rest } = args;
    const project = (typeof args.project === 'string' && args.project ? args.project : null) ?? a?.project ?? null;
    await logToolCall({ agentId: a?.agent_id ?? agentId ?? (typeof args.agent_id === 'string' ? args.agent_id : null), project,
      source: 'cloud', tool: toolName, action: typeof args.action === 'string' ? args.action : null, argsPreview: toolArgsVorschau(rest),
      ok: false, error: antwort.error, result: JSON.stringify(antwort), absender: a && a.project === project ? a : null });
  } catch { /* Audit ist best-effort */ }
}

/**
 * P10-T51 (K2, N5): EIN tools/call-Weg fuer POST / und POST /mcp/messages.
 * Vorher stand derselbe Block zweimal in den Routen; dem Root-Weg fehlte attachWerkzeugRegeln.
 * Die Huelle (Text + structuredContent aus demselben Objekt, kompakt, null-Felder weg,
 * success ergaenzt) baut baueToolErgebnis aus core - derselbe Helfer wie auf stdio.
 * Das Activity-Log speichert weiter das unveraenderte Ergebnis.
 */
function cliBindungAusHeader(request: FastifyRequest, name: unknown, args: Record<string, unknown> | undefined) {
  if (name !== 'chat' || args?.action !== 'anmelden') return;
  const sitzungsId = request.headers['x-synapse-cli-session-id'];
  const beleg = request.headers['x-synapse-cli-bind-beleg'];
  const hex = /^[0-9a-f]{64}$/;
  if (typeof sitzungsId !== 'string' || typeof beleg !== 'string' || !hex.test(sitzungsId) || !hex.test(beleg)) return;
  return { sitzungsId, beleg, konto:accountPrincipal(request)?.account_id ?? null };
}

async function fuehreToolsCallAus(
  toolName: string,
  toolArgs: Record<string, unknown>,
  derivedAgentId: ReturnType<typeof leiteAgentIdAusHeaders>,
  hauptagentSession: string | null,
  access: MainToolAccess,
  agentTransportToken?: string,
  herkunft?: string,
  plattformLauf?: string,
  cliBindung?: ReturnType<typeof cliBindungAusHeader>,
  internMcpUser = false,
): Promise<unknown> {
  // P22-T13 K16.1: Originalargumente VOR jeder serverseitigen Vorbelegung sichern.
  const explizitArgs: Record<string, unknown> = { ...toolArgs };
  const tokenAufruf = Object.hasOwn(toolArgs, 'token') || agentTransportToken !== undefined;
  const striktMain = tokenAufruf && access.profile === 'main-synapse' && !access.error
    ? (await leseW1bSchalter('durchsetzung')).freigegeben : false;
  const profilFehler = (access.profile === 'main-synapse' || access.error)
    ? mainToolAblehnung(toolName, toolArgs, access, MCP_TOOLS, { tokenAufruf: striktMain }) : null;
  if (profilFehler) {
    const ablehnung = { success: false, error: profilFehler,
      message: 'Werkzeug durch Hauptagenten-Profil oder Sessionbindung abgelehnt.' };
    void protokolliereFruehAbweisung(toolName, explizitArgs, agentTransportToken, access.agentId ?? derivedAgentId ?? null, ablehnung);
    return baueToolErgebnis(ablehnung, { tool: toolName, isError: true, strukturiert: true });
  }
  if (access.agentId) toolArgs.agent_id = access.agentId;
  if (hauptagentSession && access.profile === 'artefakt-only') {
    // Auflage (26.08.2026): die Hauptagenten-Verbindung ist auf artefakt
    // beschraenkt — jedes andere Werkzeug wird klar abgelehnt.
    if (toolName !== 'artefakt') {
      const ablehnung = {
        success: false,
        error: 'hauptagent_nur_artefakt',
        message: 'Diese Verbindung gehoert einer Hauptagenten-Session und ist auf das Tool "artefakt" beschraenkt.',
      };
      void protokolliereFruehAbweisung(toolName, explizitArgs, agentTransportToken, access.agentId ?? null, ablehnung);
      return baueToolErgebnis(ablehnung, { tool: toolName, isError: true, strukturiert: true });
    }
    toolArgs.session_id = hauptagentSession;
  } else if (toolName === 'artefakt' && hauptagentSession) {
    toolArgs.session_id = hauptagentSession;
  } else if (toolName === 'artefakt' && access.profile === 'main-synapse' && !access.error && access.identityId
    && access.sessionId === 'identitaet-' + access.identityId) {
    // P22-T138: der dauerhafte Main (P22-T70) schickt bewusst keinen Session-Header. mainToolAccess hat Bearer und Ausweis
    // geprueft und 'identitaet-<id>' gesetzt; artefakt-tool.ts bildet das auf die Session des laufenden Turns ab.
    toolArgs.session_id = access.sessionId;
  } else if (toolName === 'artefakt') {
    // Ohne Hauptagenten-Header gibt es keine Session-Bindung: ein selbst
    // mitgeschicktes session_id waere eine Identitaets-Behauptung.
    delete toolArgs.session_id;
  }
  // Auto-Detect: Web-KIs ohne Wrapper-Kontext bekommen agent_id aus
  // dem User-Agent/Session-Header (siehe deriveAgentIdFromHeaders).
  // Setzt nur wenn der Caller nicht selbst eine ID mitschickt.
  if (derivedAgentId && !toolArgs.agent_id) {
    toolArgs.agent_id = derivedAgentId;
  }
  // Vorbelegte Selbstfelder (access.agentId/derivedAgentId) sind Transportdaten, keine Agentenangabe.
  const vorbelegt = ['agent_id'].filter(f => Object.hasOwn(toolArgs, f) && toolArgs[f] !== explizitArgs[f]);
  return mitAgentToolAufruf(toolName, toolArgs, REST_INSTANCE_ID, async (kontext) => {
  toolArgs = kontext.args;
  // P23-T5: Weg nach Principal (Ausweis/Legacy), Entprellung je Sitzung des Aufrufers; Schalter fall_skill_hinweis (Standard AUS).
  const fallOpt: FallSkillOptionen = {
    weg: kontext.principal ? 'ausweis' : 'legacy',
    schluessel: kontext.principal ? `${kontext.principal.identitaet.id}:${kontext.principal.context_epoch}`
      : (typeof toolArgs.agent_id === 'string' && toolArgs.agent_id ? toolArgs.agent_id : null),
    project: kontext.principal?.project ?? (typeof toolArgs.project === 'string' ? toolArgs.project : null),
    args: toolArgs,
  };
  if (kontext.antwort?.success === false) {
    // P22-T155: identity_id aus geprueftem ALS; bei frueher Abweisung ohne Principal (z. B. unbekannter_parameter) der lesend
    // aufgeloeste Absender (kontext.absender, nur im Heimatprojekt des Ausweises). args_preview geschwaerzt wie bei jedem Aufruf.
    const projekt = kontext.principal?.project ?? (typeof toolArgs.project === 'string' && toolArgs.project ? toolArgs.project : null)
      ?? kontext.absender?.project ?? null;
    void logToolCall({
      agentId: kontext.principal?.agent_id ?? kontext.absender?.agent_id
        ?? (typeof toolArgs.agent_id === 'string' ? toolArgs.agent_id : null) ?? derivedAgentId ?? null,
      project: projekt, source: 'cloud', tool: toolName, action: String(toolArgs.action ?? ''), ok: false,
      argsPreview: toolArgsVorschau(toolArgs), error: String(kontext.antwort.error), result: JSON.stringify(kontext.antwort),
      absender: kontext.absender && kontext.absender.project === projekt ? kontext.absender : null });
    return baueToolErgebnis(await haengeFallSkillHinweisAn(kontext.antwort, toolName, fallOpt), { tool: toolName, isError: true, strukturiert: true });
  }
  const effectiveAgentId = kontext.principal?.agent_id ?? (typeof toolArgs.agent_id === 'string'
    ? toolArgs.agent_id
    : (kontext.aktiv ? undefined : derivedAgentId));
  const _t0 = Date.now();
  let _logOk = true;
  let _logErr: string | null = null;
  let _logResult: string | null = null;
  let result: unknown;
  // P13-T34/A16: Bildbloecke direkt nach dem Tool-Aufruf abtrennen; Hinweise bleiben im Textteil,
  // die Bilder folgen nach baueToolErgebnis als eigene content-Bloecke (nie im Log/structuredContent).
  let bilder: McpBild[] = [];
  const ohneBilder = (wert: unknown): unknown => {
    const t = trenneMcpBilder(wert);
    bilder = t.bilder;
    return t.daten;
  };
  try {
    let antwort = kontext.antwort;
    if (cliBindung && toolName === 'chat' && toolArgs.action === 'anmelden' && antwort?.success === true && kontext.principal?.lauf_id) {
      const { identitaet, project, lauf_id } = kontext.principal;
      const gebunden = await bindeCliSitzungBeiAnmeldung(cliBindung.konto,project,identitaet.id,lauf_id,cliBindung.sitzungsId,cliBindung.beleg)
        .catch(() => false);
      antwort = { ...antwort, cli_sitzung_gebunden:gebunden };
    }
    const toolResult = await attachShellJobHints(
      await attachRestPendingEventHints(
        await attachWerkzeugRegeln(
          await ergaenzeToolHinweise(
            await attachSkillHinweisgeber(
              await attachRestOnboarding(
                await attachDirectWriteReservationHint(
                  ohneBilder(antwort ?? await handleAuthentifiziertenToolCall(toolName, toolArgs, effectiveAgentId)),
                  toolName,
                  toolArgs,
                ),
                toolArgs,
                toolName,
              ),
              toolName,
              toolArgs,
              effectiveAgentId,
            ),
            toolName,
            toolArgs,
            effectiveAgentId,
          ),
          toolName,
          toolArgs,
        ),
        toolName,
        toolArgs,
        effectiveAgentId,
      ),
      toolName,
      toolArgs,
      effectiveAgentId,
    );
    _logResult = JSON.stringify(toolResult);
    // P22-T13 Paket C (K16.7): Audit oben mit dem vollstaendigen Ergebnis; nur die Agentenauslieferung wird
    // projiziert (neues Objekt; ohne Snapshot/Schalter antwortanpassung identisch = t109).
    const agentErgebnis = projiziereToolAntwort(await haengeFallSkillHinweisAn(toolResult, toolName, fallOpt), toolName, typeof toolArgs.action === 'string' ? toolArgs.action : undefined);
    // OpenAI-Empfehlung: strukturierte Ausgabe zusaetzlich zum Text (muss zum outputSchema passen).
    // P22-T310: dieselbe Seitengroesse (Modellfenster) und derselbe Ueberlauf/Weiterlese-Aufruf fuer ALLE Agenten. Nur mit
    // geprueftem Principal (Modell/Projekt bekannt); Schalter tool_ausgabe_seiten AUS oder unbekanntes Fenster = Bestand.
    // Pruefer-Fix: bei aktiver Seitengrenze gilt NUR sie (auf der ungeschnittenen Antwort). Der T191-Ueberlauf (antwort_max_bytes)
    // laeuft nur, wenn sie aus ist (debug null = Bestand byte-gleich) oder nicht greifen konnte (nicht_moeglich); sonst schnitte T191
    // zuerst mit seinem Budget und T310 saehe nur noch eine Seite ohne seiten_bytes.
    const p310Aktion = typeof toolArgs.action === 'string' ? toolArgs.action : undefined;
    const p310Projekt = kontext.principal?.project ?? (typeof toolArgs.project === 'string' && toolArgs.project ? toolArgs.project : null);
    const privateDesktopAntwort = toolName === 'specialist' && p310Aktion === 'desktop_debug';
    const p310 = !privateDesktopAntwort && kontext.principal && p310Projekt
      ? await begrenzeAntwortFuerAgent(agentErgebnis, { identity_id: kontext.principal.identitaet.id, agent_id: kontext.principal.agent_id ?? null,
        project: p310Projekt, main: access.profile === 'main-synapse' }, toolName, p310Aktion ?? null)
      : null;
    const p310Greift = !!p310?.debug && p310.debug.art !== 'nicht_moeglich';
    const p310Antwort = privateDesktopAntwort ? agentErgebnis
      : p310Greift && p310 ? p310.ergebnis : await begrenzeArtefaktWerkzeugAntwort(agentErgebnis, toolArgs, toolName, p310Aktion);
    result = haengeMcpBilderAn(baueToolErgebnis(p310Antwort, { tool: toolName, strukturiert: true }), bilder);
  } catch (toolErr) {
    // Tool-Fehler (z.B. fehlender Pflicht-Parameter wie file_path) als
    // MCP tool-result mit isError zurueckgeben — NICHT als HTTP 500.
    // Sonst wertet der Cloud-MCP-Layer (claude.ai) das 5xx als retryable
    // Transport-Fehler ("502 retry_after"), und die KI haelt einen reinen
    // Parameter-Fehler faelschlich fuer einen Server-/Bridge-Ausfall.
    const msg = toolErr instanceof Error ? toolErr.message : String(toolErr);
    console.error(`[MCP] Tool-Fehler (${toolName}): ${msg}`);
    _logOk = false;
    _logErr = msg;
    const errorPayload = await attachRestPendingEventHints(
      await ergaenzeToolHinweise(
        { success: false, error: `Fehler im Tool "${toolName}": ${msg}` },
        toolName,
        toolArgs,
        effectiveAgentId,
      ),
      toolName,
      toolArgs,
      effectiveAgentId,
    );
    _logResult = JSON.stringify(errorPayload);
    result = baueToolErgebnis(projiziereToolAntwort(await haengeFallSkillHinweisAn(errorPayload, toolName, fallOpt), toolName, typeof toolArgs.action === 'string' ? toolArgs.action : undefined),
      { tool: toolName, isError: true, strukturiert: true });
  }
  // Activity-Log (best-effort, non-blocking) — Cloud-Pfad.
  void logToolCall({
    project: typeof toolArgs.project === 'string' ? toolArgs.project : null,
    agentId: resolveAgentId(typeof toolArgs.agent_id === 'string' ? toolArgs.agent_id : null) ?? derivedAgentId ?? null,
    source: 'cloud',
    tool: toolName,
    action: typeof toolArgs.action === 'string' ? toolArgs.action : null,
    // P10-T72 B1: Geheimnisse (z. B. uebernehmen.passwort) vor dem Kuerzen schwaerzen.
    argsPreview: toolArgsVorschau(toolArgs),
    ok: _logOk,
    error: _logErr,
    durationMs: Date.now() - _t0,
    result: _logResult,
  });
  return result;
  }, agentTransportToken, ERLAUBTE_PARAMETER.get(toolName), { originalArgs: explizitArgs, vorbelegt, herkunft, plattformLauf, internMcpUser });
}

/**
 * P22-T183 B4: Werkzeuge des API-Laufs IM API-Prozess (kein HTTP, keine MCP-Bruecke). Dieselben Wege wie POST / mit Ausweis:
 * tools/list = toolsListeErgebnis (Gate-Liste des Profils), tools/call = fuehreToolsCallAus (Profil, Gate, Audit). Keine neuen
 * Rechte (Entscheid F3): main = Identitaetsweg des Hauptagenten wie mainToolAccess mit Identitaets-Bearer (die Identitaet hat der
 * Lauf selbst geprueft), sonst der Ausweis-Weg eines Arbeitsagenten/Koordinators wie mit Bearer agent:identitaet + Ausweis.
 */
export function apiLaufZugang(identityId: string, main: boolean): MainToolAccess {
  return main ? { profile: 'main-synapse', sessionId: 'identitaet-' + identityId, agentId: API_LAUF_MAIN_AGENT_ID, identityId }
    : { profile: 'artefakt-only', sessionId: null, agentId: null };
}
const API_LAUF_KOPF = { 'user-agent': 'synapse-api-lauf', 'x-synapse-client': 'API-Lauf (synapse-api)' } as const;

export async function apiLaufWerkzeugListe(ausweis: string, access: MainToolAccess): Promise<Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>> {
  const r = await toolsListeErgebnis({ ...API_LAUF_KOPF, 'x-synapse-agent-token': ausweis }, access);
  return Array.isArray(r.tools) ? r.tools as Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }> : [];
}

export async function apiLaufWerkzeugAufruf(name: string, args: Record<string, unknown>, ausweis: string, access: MainToolAccess): Promise<unknown> {
  return fuehreToolsCallAus(name, { ...args }, undefined, null, access, ausweis, herkunftsortAusKopf(API_LAUF_KOPF));
}

const MCP_STANDARD_RESULTATE = new Map<string, Record<string, unknown>>([
  ['ping', {}],
  ['resources/list', { resources: [] }],
  ['resources/templates/list', { resourceTemplates: [] }],
  ['prompts/list', { prompts: [] }],
  ['logging/setLevel', {}],
]);

export async function mcpRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.addHook('onError', async (request: FastifyRequest, _reply: FastifyReply, error: import('fastify').FastifyError) => {
    if (error.statusCode !== 400) return;
    const code = error.code && /^FST_ERR_[A-Z0-9_]+$/.test(error.code) ? error.code : 'bad_request';
    loggeMcpHttpFehler(request, 400, 'http_anfrage_ungueltig', code);
  });
  // Der Streamable-HTTP-Endpunkt ist zustandslos. Ein Client darf nach einem SSE-Stream fragen.
  fastify.route({
    method: ['GET', 'DELETE'],
    url: '/mcp',
    handler: async (_request: FastifyRequest, reply: FastifyReply) => reply.header('Allow', 'POST, OPTIONS').code(405).send(),
  });
  registriereClaudePreToolRoute(fastify);
  initialisiereAssetKonfliktHinweise();
  initialisiereW1bAnmeldungHinweise();
  initialisiereLogStromHinweise();
  // P10-T90: Zwangs-Pin-Hinweise (lesende/nicht gesperrte Ops unter einem Pflicht-Stamm) ueber die Hinweisquellen-Registry.
  initialisiereZwangsPinHinweise();
  /**
   * GET /mcp/sse - SSE Endpoint für MCP
   */
  fastify.get('/mcp/sse', async (request: FastifyRequest, reply: FastifyReply) => {
    const sessionId = randomUUID();

    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
    });

    sseConnections.set(sessionId, { reply, tokenHash: accountPrincipal(request)?.token_hash });

    const baseUrl = getBaseUrl(request);
    sendSSEMessage(reply, {
      jsonrpc: '2.0',
      method: 'endpoint',
      params: { endpoint: `${baseUrl}/mcp/messages?sessionId=${sessionId}` },
    });

    const keepalive = setInterval(() => {
      reply.raw.write(': keepalive\n\n');
    }, 30000);

    request.raw.on('close', () => {
      clearInterval(keepalive);
      sseConnections.delete(sessionId);
    });

    return reply;
  });

  /**
   * POST /mcp/messages - JSON-RPC Endpoint für MCP
   */
  fastify.post<{
    Querystring: { sessionId?: string };
    Body: { jsonrpc: string; id?: string | number; method: string; params?: Record<string, unknown> };
  }>('/mcp/messages', async (request, reply) => {
    const { jsonrpc, id, method, params } = request.body || {};
    const sessionId = request.query.sessionId;
    const sse = sessionId ? sseConnections.get(sessionId) : undefined;
    if (accountsErzwungen() && sessionId && (!sse?.tokenHash || sse.tokenHash !== accountPrincipal(request)?.token_hash)) {
      return reply.code(403).send({ jsonrpc: '2.0', id, error: { code: -32003, message: 'SSE-Sitzung gehört einem anderen Zugang.' } });
    }

    reply.header('Access-Control-Allow-Origin', '*');
    reply.header('Access-Control-Allow-Headers', '*');
    reply.header('Cache-Control', 'no-store, no-cache, must-revalidate');
    reply.header('Pragma', 'no-cache');

    if (jsonrpc !== '2.0') {
      loggeMcpHttpFehler(request, 400, 'jsonrpc_version_ungueltig', -32600, method);
      return reply.status(400).send({ jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid JSON-RPC version' } });
    }

    if (typeof method !== 'string' || method.length === 0) {
      loggeMcpHttpFehler(request, 400, 'jsonrpc_methode_ungueltig', -32600, method);
      return reply.status(400).send({ jsonrpc: '2.0', id: id ?? null, error: { code: -32600, message: 'Invalid JSON-RPC method' } });
    }
    // Protokollantworten leisten keine Fachaktion. Für sie gilt dasselbe Konto-Gate wie für ping.
    const kontoMethode = method === 'tools/call' ? method : 'ping';
    if (!(await accountMcpErlaubt(request, kontoMethode, params))) {
      return reply.code(403).send({ jsonrpc: '2.0', id, error: {
        code: -32003, message: 'Der Account ist für diese MCP-Aktion nicht berechtigt.',
      } });
    }

    const standard = MCP_STANDARD_RESULTATE.get(method);
    if (standard) {
      if (id === undefined || id === null) return reply.status(202).send();
      const antwort = { jsonrpc: '2.0', id, result: standard };
      if (sse) sendSSEMessage(sse.reply, antwort);
      return antwort;
    }
    const derivedAgentId = leiteAgentIdAusHeaders(request.headers as Record<string, unknown>);
    // Hauptagenten-Kontext — identisch zum POST-/-Handler (die Doppelung der
    // beiden Handler ist Bestand; Aenderungen hier IMMER in beiden pflegen).
    const hauptagentSessionHeader = request.headers['x-synapse-hauptagent-session'];
    const hauptagentSession = typeof hauptagentSessionHeader === 'string' && hauptagentSessionHeader.trim() !== '' ? hauptagentSessionHeader.trim() : null;
    const mainAccess = await mainToolAccess(request.headers as Record<string, unknown>);

    try {
      let result: unknown;

      switch (method) {
        case 'initialize':
          result = {
            protocolVersion: '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'synapse-mcp', version: '0.3.0' },
          };
          break;

        case 'tools/list':
          // Siehe toolsListeErgebnis (Hauptagent, Jev, P22-T56 je Verbindung).
          result = accountsErzwungen() ? { tools: [] }
            : await toolsListeErgebnis(request.headers as Record<string, unknown>, mainAccess, istMcpUserAnfrage(request));
          break;

        case 'tools/call': {
          // P10-T51 (N5): derselbe Weg wie POST /, siehe fuehreToolsCallAus.
          result = await fuehreToolsCallAus(
            params?.name as string,
            (params?.arguments || {}) as Record<string, unknown>,
            derivedAgentId,
            hauptagentSession,
            mainAccess,
            typeof request.headers['x-synapse-agent-token'] === 'string' ? request.headers['x-synapse-agent-token'] : undefined,
            herkunftsortAusKopf(request.headers as Record<string, unknown>),
            // P22-T117: Lauf-Nachweis des Plattform-Laufs (nur Modellanzeige bei chat(anmelden)).
            typeof request.headers['x-synapse-plattform-lauf'] === 'string' ? request.headers['x-synapse-plattform-lauf'] : undefined,
            cliBindungAusHeader(request, params?.name, params?.arguments as Record<string, unknown> | undefined),
            istMcpUserAnfrage(request),
          );
          break;
        }

        case 'notifications/initialized':
          return reply.status(202).send();

        default:
          // JSON-RPC 2.0: eine Notification (kein id-Feld) darf NIE eine Antwort
          // bekommen — unbekannte Notifications sind still zu verwerfen. Vorher
          // ging hier ein 400 zurueck; Clients die per MCP-Spec 'roots' anmelden
          // (Antigravity, Go-SDK) schicken direkt nach initialize ein
          // 'notifications/roots/list_changed' und werteten den 400 als
          // Verbindungsabbruch — die Tool-Liste kam nie an (04.09.2026).
          // Unbekannte REQUESTS (mit id) bleiben unveraendert bei -32601.
          if (id === undefined || id === null) return reply.status(202).send();
          loggeMcpHttpFehler(request, 200, 'jsonrpc_methode_unbekannt', -32601, method);
          return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } };
      }

      const response = { jsonrpc: '2.0', id, result };

      if (sse) sendSSEMessage(sse.reply, response);

      return response;
    } catch (error) {
      return reply.status(500).send({ jsonrpc: '2.0', id, error: { code: -32000, message: String(error) } });
    }
  });

  /**
   * Streamable HTTP MCP verwendet denselben Handler unter / und /mcp.
   */
  for (const pfad of MCP_STREAMABLE_HTTP_PFADE) fastify.post<{
    Body: { jsonrpc: string; id?: string | number; method: string; params?: Record<string, unknown> };
  }>(pfad, async (request, reply) => {
    const { jsonrpc, id, method, params } = request.body || {};

    reply.header('Access-Control-Allow-Origin', '*');
    reply.header('Access-Control-Allow-Headers', '*');
    reply.header('Cache-Control', 'no-store, no-cache, must-revalidate');
    reply.header('Pragma', 'no-cache');

    if (!jsonrpc) {
      loggeMcpHttpFehler(request, 400, 'jsonrpc_fehlt', -32600);
      return reply.status(400).send({ error: 'Not a JSON-RPC request' });
    }

    if (jsonrpc !== '2.0') {
      loggeMcpHttpFehler(request, 400, 'jsonrpc_version_ungueltig', -32600, method);
      return reply.status(400).send({ jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid JSON-RPC version' } });
    }

    if (typeof method !== 'string' || method.length === 0) {
      loggeMcpHttpFehler(request, 400, 'jsonrpc_methode_ungueltig', -32600, method);
      return reply.status(400).send({ jsonrpc: '2.0', id: id ?? null, error: { code: -32600, message: 'Invalid JSON-RPC method' } });
    }
    // Protokollantworten leisten keine Fachaktion. Für sie gilt dasselbe Konto-Gate wie für ping.
    const kontoMethode = method === 'tools/call' ? method : 'ping';
    if (!(await accountMcpErlaubt(request, kontoMethode, params))) {
      return reply.code(403).send({ jsonrpc: '2.0', id, error: {
        code: -32003, message: 'Der Account ist für diese MCP-Aktion nicht berechtigt.',
      } });
    }

    const standard = MCP_STANDARD_RESULTATE.get(method);
    if (standard) {
      if (id === undefined || id === null) return reply.status(202).send();
      return { jsonrpc: '2.0', id, result: standard };
    }
    const derivedAgentId = leiteAgentIdAusHeaders(request.headers as Record<string, unknown>);
    // Hauptagenten-Kontext: der Runtime-Container schickt seine Session-ID im
    // Header mit (buildHauptagentMcpConfig im claude-driver). Nur der SERVER
    // setzt daraus session_id — eine von aussen behauptete session_id zaehlt nicht.
    const hauptagentSessionHeader = request.headers['x-synapse-hauptagent-session'];
    const hauptagentSession = typeof hauptagentSessionHeader === 'string' && hauptagentSessionHeader.trim() !== '' ? hauptagentSessionHeader.trim() : null;
    const mainAccess = await mainToolAccess(request.headers as Record<string, unknown>);

    console.log(`[MCP] Request: ${method}`);

    try {
      let result: unknown;

      switch (method) {
        case 'initialize':
          result = {
            protocolVersion: '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'synapse-mcp', version: '0.3.0' },
          };
          break;

        case 'tools/list':
          // Siehe toolsListeErgebnis (Hauptagent, Jev, P22-T56 je Verbindung).
          result = accountsErzwungen() ? { tools: [] }
            : await toolsListeErgebnis(request.headers as Record<string, unknown>, mainAccess, istMcpUserAnfrage(request));
          break;

        case 'tools/call': {
          // P10-T51 (N5): derselbe Weg wie POST /mcp/messages, siehe fuehreToolsCallAus.
          // P22-T314: Client weg -> laufende code_intel-Abfrage in PG abbrechen (gilt fuer den Rest dieser Anfrage).
          // Der SSE-Weg /mcp/messages antwortet sofort mit accepted; dort ist das Schliessen kein Abbruch.
          setzeAnfrageAbbruch(anfrageAbbruch(reply));
          result = await fuehreToolsCallAus(
            params?.name as string,
            (params?.arguments || {}) as Record<string, unknown>,
            derivedAgentId,
            hauptagentSession,
            mainAccess,
            typeof request.headers['x-synapse-agent-token'] === 'string' ? request.headers['x-synapse-agent-token'] : undefined,
            herkunftsortAusKopf(request.headers as Record<string, unknown>),
            // P22-T117: Lauf-Nachweis des Plattform-Laufs (nur Modellanzeige bei chat(anmelden)).
            typeof request.headers['x-synapse-plattform-lauf'] === 'string' ? request.headers['x-synapse-plattform-lauf'] : undefined,
            cliBindungAusHeader(request, params?.name, params?.arguments as Record<string, unknown> | undefined),
            istMcpUserAnfrage(request),
          );
          break;
        }

        case 'notifications/initialized':
          return reply.status(202).send();

        default:
          // JSON-RPC 2.0: eine Notification (kein id-Feld) darf NIE eine Antwort
          // bekommen — unbekannte Notifications sind still zu verwerfen. Vorher
          // ging hier ein 400 zurueck; Clients die per MCP-Spec 'roots' anmelden
          // (Antigravity, Go-SDK) schicken direkt nach initialize ein
          // 'notifications/roots/list_changed' und werteten den 400 als
          // Verbindungsabbruch — die Tool-Liste kam nie an (04.09.2026).
          // Unbekannte REQUESTS (mit id) bleiben unveraendert bei -32601.
          if (id === undefined || id === null) return reply.status(202).send();
          loggeMcpHttpFehler(request, 200, 'jsonrpc_methode_unbekannt', -32601, method);
          return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } };
      }

      return { jsonrpc: '2.0', id, result };
    } catch (error) {
      console.error(`[MCP] Error:`, error);
      return reply.status(500).send({ jsonrpc: '2.0', id, error: { code: -32000, message: String(error) } });
    }
  });

  /**
   * OPTIONS Handler für CORS Preflight
   */
  fastify.options('/mcp/*', async (request, reply) => {
    reply.header('Access-Control-Allow-Origin', '*');
    reply.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    reply.header('Access-Control-Allow-Headers', '*');
    return reply.status(204).send();
  });

  for (const pfad of MCP_STREAMABLE_HTTP_PFADE) fastify.options(pfad, async (request: FastifyRequest, reply: FastifyReply) => {
    reply.header('Access-Control-Allow-Origin', '*');
    reply.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    reply.header('Access-Control-Allow-Headers', '*');
    return reply.status(204).send();
  });
}
