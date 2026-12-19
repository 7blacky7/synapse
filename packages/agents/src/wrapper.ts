#!/usr/bin/env node

/**
 * MODUL: Agent-Wrapper (Standalone Binary)
 * ZWECK: Detached Node.js Prozess der einen Claude CLI Subprocess steuert,
 *        einen Unix Domain Socket fuer MCP-Server Kommunikation oeffnet,
 *        und einen Mini-Heartbeat (DB Polling) betreibt.
 *
 * ARCHITEKTUR:
 *   MCP-Server <-- Unix Socket (reconnectable!) --> Agent-Wrapper (detached)
 *                                                     +-- stdin/stdout PIPE -> claude CLI
 *
 * KONFIGURATION: Alle Parameter kommen aus Umgebungsvariablen (gesetzt vom Spawner).
 *
 * NEBENEFFEKTE:
 *   - Haelt Claude CLI Subprocess am Leben
 *   - Pollt DB fuer Channel/Inbox-Nachrichten
 *   - Aktualisiert status.json im Projekt
 *   - Erstellt und verwaltet Unix Domain Socket
 */

import { createServer, type Server, type Socket } from 'node:net'
import process from 'node:process'
import { agentLaufSchluessel } from './agent-lauf.js'
import { setzeDbProzess, resetZeitMs } from '@synapse/core'
import { unlinkSync, chmodSync, existsSync } from 'node:fs'
import { readFile, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { ProcessManager } from './process.js'
import { CacheStreamBeobachter, type CacheStreamMeldung } from './cache-waechter-stream.js'
import { starteCacheModBruecke } from './cache-waechter-mod-bruecke.js'
import { uebernimmFrischenRuntimeModStand } from './runtime-mod-stand-frisch.js'
import { runtimeModStartStand, providerHatRuntimeMods } from '@synapse/core'
import { dirname } from 'node:path'
import { readStatus, updateSpecialist } from './status.js'
import { erzeugeTransport } from './transport/index.js'
import { erzeugeWissen, gewaehlteWissensQuelle } from './wissen/index.js'
import type { WissensZugriff } from './wissen/typen.js'
import { BilanzWaechter } from './transport/zaehler.js'
import type {
  ChannelNachricht,
  HeartbeatKonfiguration,
  InboxNachricht,
  LiveEreignis,
  SammelErgebnis,
  SynapseItems,
  WrapperTransport,
} from './transport/typen.js'
import {
  type WrapperMessage,
  type WrapperResponse,
  type SendMessageResult,
  type SpecialistStatus,
} from './types.js'
import { resolveModel, kontextSchwellen, loadFromDb, setzeModellQuelle } from './models.js'
import { modellQuelleUeberApi } from './modelle-api.js'
import { merkeStartFehler } from './start-fehler.js'
import { berechneContainerKontext, berechneTokenStand, verbrauchAusZeilen } from './token-stand.js'
import { sitzungsEintraegeAus } from './verlauf-melden.js'
import {
  createState as createHeartbeatState,
  onEvent as onHeartbeatEvent,
  onWarmEvent as onHeartbeatWarmEvent,
  onIdleStep as onHeartbeatIdleStep,
  nextDelayMs as nextHeartbeatDelay,
  describeInterval,
  type HeartbeatState,
} from './heartbeat-state.js'
import { entscheideAbgeschaltet } from './heartbeat-entscheidung.js'
import { baueChannelPush, MAX_VORSCHAUEN } from './channel-push.js'
import {
  neuerLeerlaufZustand,
  leseLeerlaufSchwelle,
  istInPause,
  nachLeerlaufWake,
  merkeDateiAenderungen,
  pauseNochNichtGemeldet,
  beiEchtemAnlass,
} from './leerlauf-entscheidung.js'
import { rotationsMarkerAktion, MARKER_PRUEF_MS } from './rotations-marker.js'
import { baueWerkzeugHinweisKurz } from './werkzeuge-laden.js'

// ---------------------------------------------------------------------------
// Configuration from environment
// ---------------------------------------------------------------------------
const AGENT_NAME = process.env.SYNAPSE_AGENT_NAME!
const AGENT_MODEL = process.env.SYNAPSE_AGENT_MODEL!
// Stufe fuer claude --effort, gesetzt vom Spawn (leer = default_effort des Modells).
// Konstante wie AGENT_MODEL: Rotation und keep_alive-Neustart laufen ueber
// startAgentProcess und bekommen damit dieselbe Stufe wie der erste Start.
const AGENT_EFFORT = process.env.SYNAPSE_AGENT_EFFORT || undefined
const PROJECT_NAME = process.env.SYNAPSE_PROJECT_NAME || ''
const PROJECT_PATH = process.env.SYNAPSE_PROJECT_PATH!
const SOCKET_PATH = process.env.SYNAPSE_SOCKET_PATH!
// Nur noch im Vorgabe-Weg ('datei') gebraucht. Im api-Weg holt der Wrapper den
// Prompt ueber die Wissensschicht; die Variable darf dann fehlen (siehe validateEnv).
const SYSTEM_PROMPT_FILE = process.env.SYNAPSE_SYSTEM_PROMPT_FILE ?? ''
const POLL_INTERVAL = parseInt(process.env.SYNAPSE_POLL_INTERVAL || '15000', 10)
const KEEP_ALIVE = process.env.SYNAPSE_KEEP_ALIVE === '1'
// P22-T6: im Runtime-Container stellt der Daemon Inbox/Chat/Channel/Event-Nachrichten selbst zu (Ledger in der API).
// Der Wrapper verarbeitet diese Inhalte dann nicht noch einmal: er rueckt nur die Wasserstaende vor, quittiert nichts.
const ZUSTELLUNG_DAEMON = process.env.SYNAPSE_ZUSTELLUNG_DAEMON === '1'
// P22-T194: container infrastructure selection; the product release remains API/PG default OFF.
// t223-Nachbesserung (D0 2445a89d): nur wenn beim Start freigegeben. cache_waechter EIN im API-Startstand
// (SYNAPSE_CACHE_WAECHTER_START=1) schaltet die wrapper_stream-Meldung frei, runtime_synapse_mods EIN die Mod-Bruecke.
// Beides AUS (Standard): kein Beobachter, kein Abruf von /cache-waechter, der Wrapper verhaelt sich wie live.
const CACHE_WAECHTER_START = process.env.SYNAPSE_CACHE_WAECHTER_START === '1'
// P29-T20: der Mod-Stand wird vor jedem CLI-Start frisch gelesen (aktualisiereRuntimeModStand); deshalb hier eine Funktion statt
// eines festen Werts beim Modulstart, und cacheStream darf spaeter entstehen, wenn runtime_synapse_mods erst danach EIN wird.
const cacheModStart = (nurAnmeldung = false): boolean => process.env.SYNAPSE_RUNTIME_MOD_POLICY === '1' && (nurAnmeldung || runtimeModStartStand(process.env).aktiv)
function neuerCacheStream(nurAnmeldung = false): CacheStreamBeobachter | null {
  return (CACHE_WAECHTER_START || cacheModStart(nurAnmeldung))
    && process.env.SYNAPSE_CLI_RECHTE === 'container' && providerHatRuntimeMods(resolveModel(AGENT_MODEL)?.provider)
    && process.env.SYNAPSE_AGENT_IDENTITY_ID && process.env.SYNAPSE_AGENT_TOKEN
    ? new CacheStreamBeobachter(process.env.SYNAPSE_AGENT_IDENTITY_ID, process.env.SYNAPSE_AGENT_TOKEN) : null
}
let cacheStream: CacheStreamBeobachter | null = neuerCacheStream()
const cacheAnmeldung = cacheStream ?? neuerCacheStream(true)
let offeneCacheMeldung: CacheStreamMeldung | null = null
let cacheSendend = false
let cacheModBruecke: Awaited<ReturnType<typeof starteCacheModBruecke>> | null = null
async function sendeCacheMetadaten(meldung: CacheStreamMeldung): Promise<void> {
  if (!transport.meldeCacheWaechter) return
  offeneCacheMeldung = meldung
  if (cacheSendend) return
  cacheSendend = true
  try {
    // One pending snapshot, no timer/retry/model request. Existing stream events alone trigger this.
    while (offeneCacheMeldung) {
      const m = offeneCacheMeldung; offeneCacheMeldung = null
      try {
        const r = await transport.meldeCacheWaechter(m)
        log('cache-waechter: wrapper_stream session=%s lauf=%s angenommen=%s grund=%s', m.sitzung, m.lauf_id, r.angenommen, r.grund ?? 'ok')
      } catch (err) {
        log('cache-waechter: wrapper_stream Meldung fehlgeschlagen (kein Keepalive): %s', err instanceof Error ? err.message : String(err))
      }
    }
  } finally { cacheSendend = false }
}
// P7-T18: nach so vielen Leer-Antworten (HEARTBEAT_OK) auf Leer-Weckrufe hintereinander
// gibt es keinen Leer-Weckruf mehr, bis ein echter Anlass kommt. 0 = wie bisher (nie Pause).
const LEERLAUF_SCHWELLE = leseLeerlaufSchwelle()
const leerlauf = neuerLeerlaufZustand()

// ---------------------------------------------------------------------------
// State tracking
// ---------------------------------------------------------------------------
let lastChannelMsgId = 0
let crashTimestamps: number[] = []
let lastInboxMsgId = 0
const containerKontextAktiv = Boolean(process.env.SYNAPSE_RUNTIME_NAME) || process.env.SYNAPSE_CLI_RECHTE === 'container'
let containerKontext: ReturnType<typeof berechneContainerKontext> = null
let totalInputTokens = 0
// P7-T29: output_tokens NUR des letzten Turns (gehoert zur Kontextgroesse). Der Output frueherer
// Turns steckt schon im Eingabe-Kontext des naechsten Turns; kumuliert gerechnet wurde er doppelt
// gezaehlt und loeste die Rotation bei ~55 % statt 97 % des echten Fensters aus.
let totalOutputTokens = 0

// Nur Statistik (Log), NIE fuer Schwellen
let cumulativeOutputTokens = 0
let lastActivityTs = new Date().toISOString()
let lastEventTs = 0 // Timestamp des letzten ProcessManager-Events (fuer Stuck-Detection)
let lastEventCount = 0 // Anzahl Events seit letztem wakeAgent
let agentBusy = false
let agentBusySince = 0
let tokensAtBusyStart = 0
let shuttingDown = false
let shutdownStarted = false
let stopDeadline: ReturnType<typeof setTimeout> | null = null
const STOP_FRIST_MS = Math.min(120_000, Math.max(1000, Number(process.env.SYNAPSE_WRAPPER_STOP_MS) || 60_000))
let processAlive = true
// P22-T66: letzte stderr-Zeile der CLI und ob sie seit ihrem Start schon ein Stream-Ereignis geliefert hat. Stirbt sie
// davor (Rechte als root, Login, Projektordner ...), ist das ein Startfehler: kein Neustart im Kreis, der Wrapper beendet
// sich mit Grund (start-fehler.txt). Der erste Weckruf kommt erst nach 30 s, eine gesunde CLI schweigt bis dahin.
let letzteCliMeldung = ''
let cliGestartetUm = 0
let cliHatGeantwortet = false
const STARTFEHLER_FENSTER_MS = 30_000

const STUCK_TIMEOUT_MS = 120_000 // 2 Minuten ohne Event-Aktivitaet = stuck

// PG-Status: min-write-interval unabhaengig vom adaptiven Heartbeat-Ladder
// (Ladder geht bis 60min — ohne eigenen Timer veraltet last_activity in PG)
const WRAPPER_STATUS_PG_WRITE_INTERVAL_MS = 90_000
let lastPgWriteTs = 0
// P7-T32: erst wenn die PG-Zeile steht, schreibt ein Prozessstart (Rotation/Neustart) die neue PID sofort.
let pgStatusInitialisiert = false
let pgWriteTimerId: ReturnType<typeof setInterval> | null = null

/** Gecachte Channel-Liste des Agenten (einmalig beim Start aus DB geladen) */
let cachedChannels: string[] = []

/** Vorschauen fremder Channel-Nachrichten, die keinen Wake ausgeloest haben (P7-T17) */
let stilleVorschauen: string[] = []

/** Namen bekannter Agenten des Projekts (aus status.json), hoechstens einmal je Minute erneuert */
let bekannteAgenten = new Set<string>()
let bekannteAgentenStand = 0
async function aktualisiereBekannteAgenten(): Promise<void> {
  if (Date.now() - bekannteAgentenStand < 60_000) return
  bekannteAgentenStand = Date.now()
  try {
    const status = await readStatus(PROJECT_PATH)
    bekannteAgenten = new Set(Object.keys(status.specialists ?? {}))
  } catch {
    // best effort: ohne Liste gilt nur die Koordinator-/agent--Erkennung
  }
}

/** Wake-Nachrichten aus NOTIFY synapse_specialist_wake_<name> — naechster Heartbeat verarbeitet sie */
const pendingNotifyWakes: string[] = []
let startAufgabeEingereiht = false

/**
 * Stand der vom Server gemeldeten Loecher im Live-Kanal beim letzten Takt.
 * Steigt die Zahl, war der Kanal zwischendurch blind — dann darf auch ein
 * abgeschalteter Wrapper einmal nachsehen (siehe nachholPoll).
 */
let zuletztGesehenLuecken = 0

// ---------------------------------------------------------------------------
// Instances
// ---------------------------------------------------------------------------
const processManager = new ProcessManager()
let socketServer: Server | null = null
const connectedClients: Set<Socket> = new Set()
let heartbeatIntervalId: ReturnType<typeof setInterval> | null = null
let heartbeatTimeoutId: ReturnType<typeof setTimeout> | null = null
let heartbeatState: HeartbeatState | null = null

// --- Zugriffsschicht (seit 02.08.2026) ---------------------------------------
// Alles, was frueher unmittelbar an der Datenbank hing, laeuft ab hier ueber EINE
// Schnittstelle mit zwei Umsetzungen. Welche es ist, entscheidet
// SYNAPSE_WRAPPER_TRANSPORT — Vorgabe 'pg', also das bisherige Verhalten.
// Unterhalb dieser Zeile weiss der Wrapper nicht mehr, welcher Weg benutzt wird.
const transport: WrapperTransport = erzeugeTransport({
  agentName: AGENT_NAME,
  projekt: PROJECT_NAME,
  log: (msg, ...args) => log(msg, ...args),
})
// Macht stille Fehlschlaege der Zugriffsschicht sichtbar (transport/zaehler.ts).
const bilanzWaechter = new BilanzWaechter()

// --- Wissensschicht (seit 02.08.2026) ----------------------------------------
// Woher kommt der System-Prompt? SYNAPSE_WISSEN_QUELLE entscheidet es, Vorgabe
// 'datei' — dann wird genau die Datei aus SYNAPSE_SYSTEM_PROMPT_FILE gelesen wie
// bisher. 'api' holt ihn ueber HTTP, damit ein Wrapper nicht mehr an die Platte
// des Daemons gebunden ist.
const wissen: WissensZugriff = erzeugeWissen({
  projekt: PROJECT_NAME,
  projektPfad: PROJECT_PATH,
  promptPfad: SYSTEM_PROMPT_FILE || undefined,
  log: (msg, ...args) => log(msg, ...args),
})

/**
 * Der zuletzt erfolgreich geholte System-Prompt.
 *
 * Er ist die Rueckfallebene fuer die Context-Rotation und NUR dafuer: schlaegt
 * das Holen dort fehl, wird der alte Text erneut benutzt statt mit leerem Prompt
 * neu zu starten. Das verliert nichts, es friert nur den Stand ein — waehrend
 * ein leerer Prompt einen Agenten erzeugt, der nicht mehr weiss wer er ist, und
 * das im Log wie ein normaler Neustart aussieht.
 * Fuer den ERSTEN Start gibt es diesen Rueckfall bewusst nicht: dort ist ein
 * Fehlschlag ein Abbruch.
 */
let letzterSystemPrompt: string | null = null

/**
 * Holt den System-Prompt und prueft, dass ueberhaupt etwas Brauchbares ankam.
 *
 * WORAN MAN ES MERKEN WUERDE, WENN ES KAPUTT WAERE: an der Zeichenzahl und der
 * Quelle in dieser einen Logzeile. Ohne sie ist ein leerer Prompt von einem
 * vollen nicht zu unterscheiden — beide starten fehlerfrei.
 */
async function holeSystemPromptGeprueft(): Promise<string> {
  const text = await wissen.holeSystemPrompt(AGENT_NAME)
  if (text.trim().length === 0) {
    throw new Error(
      `System-Prompt ist leer (Quelle=${wissen.art}). Ich starte den Agenten NICHT — ein leerer ` +
        'Prompt wirft keinen Fehler, er erzeugt nur einen Agenten ohne Auftrag und ohne Regeln.',
    )
  }
  log('System prompt loaded (%d chars, Quelle=%s)', text.length, wissen.art)
  letzterSystemPrompt = text
  return text
}

// --- Heartbeat-Konfiguration aus wrapper_status (seit 02.08.2026) --------------
// Vorher war der Takt fest verdrahtet: ein Spezialist, der nur auf Zuruf arbeiten
// soll, pollte im selben Rhythmus wie einer mitten in der Arbeit.
//   heartbeatAktiv = false  → keine eigenen Polls mehr. wake und LISTEN wirken weiter,
//                             der Agent ist also weiterhin erreichbar, nur still.
//   festerTaktMs   = null   → adaptive Ladder wie bisher. Zahl → genau dieser Takt.
// Gelesen wird bei jedem eigenen Tick — bewusst KEIN LISTEN auf
// synapse_specialist_status_change: dieser Kanal feuert bei JEDEM wrapper_status-
// UPDATE, also bei jedem Heartbeat jedes Wrappers im Projekt. Daraus wuerde ein
// Sturm, der genau das Gegenteil dessen bewirkt, was die Abschaltung erreichen soll.
let heartbeatAktiv = true
let festerTaktMs: number | null = null

/** Takt, in dem ein abgeschalteter Wrapper nachsieht, ob er wieder anfangen darf. */
const WAECHTER_TAKT_MS = 60_000

/**
 * Uebernimmt die eigene Heartbeat-Konfiguration aus dem Sammelabruf.
 *
 * GEHOLT wird sie nicht mehr hier, sondern zusammen mit allem anderen in EINER
 * Anfrage (Schritt 3, 02.08.2026). Uebrig bleibt genau das, was diese Funktion
 * immer schon war: die Auswertung.
 *
 * null heisst "keine Auskunft" — Ausfall, oder noch keine wrapper_status-Zeile.
 * Dann bleibt die letzte bekannte Einstellung stehen. Das ist Absicht: ein
 * Ausfall darf einen arbeitenden Spezialisten nicht verstummen lassen, und einen
 * abgeschalteten nicht aufwecken.
 */
function uebernehmeHeartbeatKonfiguration(zeile: HeartbeatKonfiguration | null): void {
  if (!PROJECT_NAME) return
  if (!zeile) return
  const vorherAktiv = heartbeatAktiv
  const vorherTakt = festerTaktMs
  heartbeatAktiv = zeile.heartbeatEnabled
  festerTaktMs = zeile.heartbeatIntervalMs
  if (vorherAktiv !== heartbeatAktiv) {
    log('Heartbeat %s (durch Konfiguration)', heartbeatAktiv ? 'EINGESCHALTET' : 'ABGESCHALTET')
  }
  if (vorherTakt !== festerTaktMs) {
    log('Heartbeat-Takt: %s', festerTaktMs === null ? 'adaptiv' : describeInterval(festerTaktMs))
  }
}

/** Buffered file-change events fuer naechsten Wake-Prompt. Cap 20 + 5min Alter. */
interface FileChangeEvent { path: string; action: string; agent: string; ts: number }
let recentFileChanges: FileChangeEvent[] = []

function pruneFileChanges(): void {
  const fiveMinAgo = Date.now() - 5 * 60_000
  recentFileChanges = recentFileChanges.filter(c => c.ts >= fiveMinAgo).slice(-20)
}

function consumeFileChangesText(): string | null {
  pruneFileChanges()
  if (recentFileChanges.length === 0) return null
  const lines = recentFileChanges.map(c => {
    const by = c.agent ? `by ${c.agent}` : 'by unbekannt'
    return `- ${c.path} (${c.action} ${by})`
  })
  recentFileChanges = []
  return `FILE-CHANGES seit letztem Wake:\n${lines.join('\n')}`
}

/**
 * Plant den naechsten Heartbeat. DIE EINZIGE STELLE, die das tut.
 *
 * Drei Faelle, in dieser Reihenfolge:
 *   abgeschaltet → nur der Waechter-Takt, damit ein Wiedereinschalten ankommt.
 *                  heartbeatPoll steigt dann sofort wieder aus, es wird also nur
 *                  die Konfigurationszeile gelesen, nichts geweckt.
 *   fester Takt  → genau dieser Wert, ohne Backoff und ohne Phasenversatz.
 *                  Wer einen Takt vorgibt, will ihn genau so haben.
 *   sonst        → adaptive Ladder, mit Phasenversatz gegen gleichzeitiges Pollen
 *                  mehrerer Wrapper.
 *
 * ⚠️ WARUM DIESE FUNKTION HIER STEHT UND NICHT MEHR IN main() (Fix 02.08.2026):
 * Sie stand bis heute INNERHALB der Closure von main() und war von aussen nicht
 * erreichbar. triggerImmediateHeartbeat baute deshalb einen eigenen Ersatz nach —
 * und dessen letzter Timer plante nichts mehr nach. Der Takt des Wrappers endete
 * damit beim ERSTEN LISTEN-Trigger, den er je bekam; danach pollte er nur noch
 * zweimal je eingehendem NOTIFY.
 * Der Fehler war seit dem adaptiven Heartbeat (138e8ab) da, konnte aber nicht
 * zuschlagen: LISTEN scheiterte bei jedem Namen mit Bindestrich an einem
 * Syntaxfehler, es kam also nie ein NOTIFY an und der Trigger lief nie. Erst die
 * Reparatur von LISTEN (6ac1d26) hat den schlafenden Fehler geweckt.
 * GEMESSEN am 02.08.2026: nach einem Weckruf kam bei Ladder-Stand 10s ueber drei
 * Minuten kein einziger Poll mehr; eine Konfigurationsaenderung wurde erst gelesen,
 * als ein zweiter Weckruf einen Poll erzwang. Der Prozess lebte, last_activity blieb
 * frisch (das schreibt der unabhaengige 90-Sekunden-Timer) — nicht kaputt, nur taub.
 * Aufgefallen ist es nie, weil synapse_file und synapse_channel bei jeder
 * Dateiaenderung im Projekt feuern: in einer belebten Session wird jeder Wrapper
 * dauernd von aussen angestossen. Er verstummt genau dann, wenn es ruhig ist.
 */
function scheduleNextHeartbeat(): void {
  if (shuttingDown || !processAlive) return
  const delay = aboLimitBis > Date.now() ? Math.min(aboLimitBis - Date.now(), 2_147_000_000) : !heartbeatAktiv
    ? WAECHTER_TAKT_MS
    : festerTaktMs !== null
      ? festerTaktMs
      : heartbeatState ? nextHeartbeatDelay(heartbeatState, AGENT_NAME) : 30_000
  heartbeatTimeoutId = setTimeout(async () => {
    try {
      await heartbeatPoll()
    } catch (err) {
      log('Heartbeat poll uncaught error: %s', err)
    }
    scheduleNextHeartbeat()
  }, delay)
}

/**
 * Trigger sofortigen Heartbeat (z.B. nach einem Ereignis des Live-Kanals).
 * level='hot': Reset auf 10s (file-change, echte Aktivitaet)
 * level='warm': Reset auf max 30s (Default; nur ein Tick, evtl. nichts Konkretes)
 */
function triggerImmediateHeartbeat(reason: string, level: 'hot' | 'warm' = 'hot'): void {
  if (!heartbeatState || shuttingDown || !processAlive || aboLimitBis > Date.now()) return
  log('LISTEN-Trigger (%s, %s) → sofortiger Heartbeat', reason, level)
  if (level === 'hot') onHeartbeatEvent(heartbeatState)
  else onHeartbeatWarmEvent(heartbeatState)
  if (heartbeatTimeoutId) {
    clearTimeout(heartbeatTimeoutId)
    heartbeatTimeoutId = null
  }
  // Sofortiger Poll (0ms), danach ZURUECK IN DIE EINE wiederkehrende Planung.
  // Hier stand frueher ein nachgebauter Ersatz-Timer, der nach einem einzigen
  // weiteren Durchgang endete — und damit den Takt des Wrappers dauerhaft beendete.
  // Der Kommentar an dieser Stelle behauptete, der Poll-Loop plane sich selbst neu.
  // Er tat das Gegenteil, und genau deshalb hat jahrelang niemand hingesehen.
  heartbeatTimeoutId = setTimeout(async () => {
    try { await heartbeatPoll() } catch (err) { log('Trigger-Heartbeat error: %s', err) }
    scheduleNextHeartbeat()
  }, 0)
}

/**
 * Verbindet den Live-Kanal und uebersetzt seine Ereignisse in das, was der
 * Wrapper bisher bei einem NOTIFY getan hat.
 *
 * Der Kanal ist ein BESCHLEUNIGER, kein Fundament: faellt er aus, arbeitet der
 * Wrapper mit seinem Poll-Takt weiter. Genau diese Rolle hatte LISTEN schon immer.
 * WOHER die Ereignisse kommen — LISTEN/NOTIFY oder ein SSE-Strom — entscheidet die
 * Zugriffsschicht. Hier unten ist es nicht mehr zu erkennen, und das ist der Sinn.
 *
 * Die Sonderfaelle (Anfuehrungszeichen um den LISTEN-Bezeichner, Echo-Schutz bei
 * Dateiaenderungen, Projekt-Filter beim Wake) stehen jetzt in transport/pg.ts —
 * unveraendert, nur verschoben.
 */
async function verbindeLiveKanal(): Promise<void> {
  await transport.starteLiveKanal((ereignis: LiveEreignis) => {
    if (ereignis.art === 'wake') {
      log('Wake ueber Live-Kanal empfangen: %s', ereignis.nachricht.slice(0, 100))
      pendingNotifyWakes.push(ereignis.nachricht)
      triggerImmediateHeartbeat(`wake_${AGENT_NAME}`, 'hot')
      return
    }

    if (ereignis.art === 'datei') {
      recentFileChanges.push({
        path: ereignis.pfad,
        action: ereignis.aktion,
        agent: ereignis.agent,
        ts: Date.now(),
      })
      pruneFileChanges()
      return
    }

    triggerImmediateHeartbeat(ereignis.kanal, ereignis.stufe)
  })
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function log(msg: string, ...args: unknown[]) {
  console.error(`[Wrapper:${AGENT_NAME}] ${msg}`, ...args)
}

/**
 * Liefert das Context-Ceiling fuer das aktuelle Modell.
 * Alle Schwellen des Wrappers kommen aus kontextSchwellen (models.ts) — dieselbe
 * Rechnung wie der Respawn-Check in core (services/kontext-korridor.ts).
 * Unbekanntes Modell: Rueckfall aus core fallbackKorridor.
 */
function getContextCeiling(): number {
  return containerKontext?.fenster ?? kontextSchwellen(AGENT_MODEL).ceiling
}

/**
 * Liefert die Warn-Schwelle in absoluten Tokens (= Handoff-Schwelle:
 * corridorMin, aber mindestens 30k Tokens vor der Rotation).
 */
function getWarnThreshold(): number {
  return kontextSchwellen(AGENT_MODEL).handoffTokens
}

function getContextPercent(): number {
  const total = totalInputTokens + totalOutputTokens
  const ceiling = getContextCeiling()
  return ceiling > 0 ? Math.round((total / ceiling) * 100) : 0
}

function kontextStatuswerte() {
  const bekannt = !containerKontextAktiv || containerKontext !== null
  return {
    input: bekannt ? totalInputTokens : null,
    output: bekannt ? totalOutputTokens : null,
    percent: bekannt ? getContextPercent() : null,
    fenster: bekannt ? getContextCeiling() : null,
  }
}

function kontextHinweisText(): string {
  const {input, output, percent} = kontextStatuswerte()
  return input === null || output === null || percent === null
    ? '[Context: unbekannt]'
    : `[Context: ${Math.round((input + output) / 1000)}k tokens, ${percent}%]`
}

/**
 * Liest echte Token-Counts aus der Claude CLI Session-JSONL.
 * Die JSONL-Datei hat message.usage pro Assistant-Turn mit input_tokens,
 * cache_read_input_tokens, cache_creation_input_tokens und output_tokens.
 * Der letzte Turn's Input = aktuelle Context-Groesse (weil jeder Turn
 * die gesamte Konversation sendet).
 */
async function syncTokensFromHistory(): Promise<void> {
  const status = processManager.getStatus().get(agentLaufSchluessel(AGENT_NAME))
  if (!status) {
    log('syncTokens: processManager hat keinen Status fuer "%s"', AGENT_NAME)
    return
  }

  // Pfad: ~/.claude/projects/<cwd-mit-dashes>/<session-id>.jsonl
  const projectDir = PROJECT_PATH.replace(/\//g, '-')
  const jsonlPath = join(homedir(), '.claude', 'projects', projectDir, `${status.sessionId}.jsonl`)

  try {
    const content = await readFile(jsonlPath, 'utf-8')
    const lines = content.trimEnd().split('\n')

    const stand = berechneTokenStand(lines)
    void meldeVerbrauch(lines)
    void meldeVerlauf(lines)

    if (containerKontextAktiv) {
      const modell = resolveModel(AGENT_MODEL)
      containerKontext = berechneContainerKontext(lines, modell?.provider, modell?.contextWindow)
      totalInputTokens = containerKontext?.input ?? 0
      totalOutputTokens = containerKontext?.output ?? 0
      cumulativeOutputTokens = stand.kumulierterOutput
      log('syncTokens: %s', kontextHinweisText())
      return
    }

    if (stand.kontextInput > 0 || stand.kumulierterOutput > 0) {
      // Kontext = Eingabe des letzten Turns + NUR dessen Output (siehe token-stand.ts, P7-T29)
      totalInputTokens = stand.kontextInput
      totalOutputTokens = stand.letzterOutput
      cumulativeOutputTokens = stand.kumulierterOutput
      log('syncTokens: %d turns, context=%dk (%d%%), output letzter Turn=%dk, output kumuliert=%dk (nur Statistik)', stand.turns, Math.round((stand.kontextInput + stand.letzterOutput) / 1000), getContextPercent(), Math.round(stand.letzterOutput / 1000), Math.round(stand.kumulierterOutput / 1000))
    }
  } catch (err) {
    log('syncTokens: Fehler beim Lesen von %s: %s', jsonlPath, err instanceof Error ? err.message : String(err))
  }
}

/**
 * P22-T7: Abo-Verbrauch (nur Claude-CLI, provider anthropic) je Modellantwort aus derselben JSONL melden. Bereits
 * gemeldete Antworten merkt sich der Wrapper; nach einem Neustart meldet er erneut, der Server bucht jede Referenz aber
 * nur einmal. Schlaegt das Melden fehl, bleibt die Antwort offen und geht mit dem naechsten Abgleich wieder mit.
 * Produkt-Schalter verbrauch AUS (grund funktion_aus): die Antworten gelten als erledigt, es wird nichts nachgebucht.
 */
const gemeldeteVerbrauche = new Set<string>()
let verbrauchMeldungLaeuft = false
async function meldeVerbrauch(zeilen: readonly string[]): Promise<void> {
  // P22-T6b: Codex-Runtime (provider openai) schreibt dieselbe JSONL-Form und bucht als runtime 'codex'.
  const anbieter = resolveModel(AGENT_MODEL)?.provider
  const runtimeArt = anbieter === 'anthropic' ? 'claude' : anbieter === 'openai' ? 'codex' : null
  if (!PROJECT_NAME || verbrauchMeldungLaeuft || !runtimeArt) return
  const offen = verbrauchAusZeilen(zeilen).filter(v => !gemeldeteVerbrauche.has(v.id))
  if (!offen.length) return
  verbrauchMeldungLaeuft = true
  try {
    for (let i = 0; i < offen.length; i += 200) {
      const teil = offen.slice(i, i + 200)
      const r = await transport.bucheVerbrauch(runtimeArt, teil.map(v => ({
        referenz: runtimeArt + ':' + v.id, modell: v.modell, input_tokens: v.input_tokens, output_tokens: v.output_tokens,
        cache_read_tokens: v.cache_read_tokens, cache_creation_tokens: v.cache_creation_tokens,
      })))
      for (const v of teil) gemeldeteVerbrauche.add(v.id)
      if (r.gebucht) log('verbrauch: %d Antwort(en) gebucht', r.gebucht)
      if (r.grund === 'funktion_aus') { for (const v of offen) gemeldeteVerbrauche.add(v.id); break }
    }
  } catch (err) {
    log('verbrauch: Melden fehlgeschlagen, naechster Abgleich versucht es erneut: %s', err instanceof Error ? err.message : String(err))
  } finally {
    verbrauchMeldungLaeuft = false
  }
}

/**
 * P22-T63: vollstaendige Sitzung (Eingaben, Texte, Werkzeug-Aufrufe/-Ergebnisse) an den Verlauf des Hauptagenten melden,
 * aus derselben JSONL wie syncTokensFromHistory. Gemeldete refs merkt sich der Wrapper; der Server nimmt jede ref genau
 * einmal auf. Transportfehler: naechster Abgleich versucht es erneut.
 * P22-T288 W3: grund nicht_main (Identitaet fehlt/inaktiv, Schalter agent_verlauf_alle AUS) bzw. funktion_aus (Main, Schalter AUS)
 * pausiert das Melden nur VERLAUF_PAUSE_MS lang (vorher: bis zum Prozessende bzw. Eintraege verworfen). Gebucht als gemeldet wird
 * ein Stapel erst, wenn der Server ihn ohne grund angenommen hat - nach dem Einschalten kommt der Bestand ohne Neustart nach.
 */
const gemeldeteVerlaufsEintraege = new Set<string>()
let verlaufMeldungLaeuft = false
const VERLAUF_PAUSE_MS = 15 * 60_000
let verlaufPauseBis = 0
async function meldeVerlauf(zeilen: readonly string[]): Promise<void> {
  if (Date.now() < verlaufPauseBis || verlaufMeldungLaeuft || !transport.meldeVerlauf || !PROJECT_NAME) return
  const offen = sitzungsEintraegeAus(zeilen).filter(e => !gemeldeteVerlaufsEintraege.has(e.ref))
  if (!offen.length) return
  const anbieter = resolveModel(AGENT_MODEL)?.provider
  const runtimeArt = anbieter === 'anthropic' ? 'claude' : anbieter === 'openai' ? 'codex' : (anbieter ?? '')
  verlaufMeldungLaeuft = true
  try {
    for (let i = 0; i < offen.length; i += 200) {
      const teil = offen.slice(i, i + 200)
      const r = await transport.meldeVerlauf(runtimeArt, teil)
      if (r.grund === 'nicht_main' || r.grund === 'funktion_aus') {
        verlaufPauseBis = Date.now() + VERLAUF_PAUSE_MS
        log('verlauf: Server meldet %s, neuer Versuch in %d min', r.grund, Math.round(VERLAUF_PAUSE_MS / 60_000))
        break
      }
      for (const e of teil) gemeldeteVerlaufsEintraege.add(e.ref)
      if (r.aufgenommen) log('verlauf: %d Eintrag/Eintraege aufgenommen', r.aufgenommen)
    }
  } catch (err) {
    log('verlauf: Melden fehlgeschlagen, naechster Abgleich versucht es erneut: %s', err instanceof Error ? err.message : String(err))
  } finally {
    verlaufMeldungLaeuft = false
  }
}

/**
 * P22-T58: Abo-Kontingent der Runtime an die API melden (Claude rate_limit_event, Codex Usage-Limit ueber codex-runtime). Nur
 * Zustandswechsel gehen raus: rejected, und allowed erst nach einem rejected, nicht jedes 'allowed' eines Turns. Die Runtime-
 * Ueberwachung der API entscheidet daraus ueber den Wechsel aller Agenten (Kette) und die Rueckkehr nach der Reset-Zeit.
 */
/** P30-T9: Ablehnung melden; Fehler bleiben im Log (die API-Seite ist je Anlass idempotent). */
async function meldeAblehnung(info: { grund?: string; anfrage?: string }): Promise<void> {
  if (!PROJECT_NAME || !transport.meldeAblehnung) return
  try {
    await transport.meldeAblehnung({ grund: info.grund ?? 'refusal', anfrage: info.anfrage ?? null })
    log('ablehnung gemeldet: %s', info.grund ?? 'refusal')
  } catch (err) {
    log('ablehnung: Melden fehlgeschlagen: %s', err instanceof Error ? err.message : String(err))
  }
}

let letzterKontingentStatus = 'allowed'
let aboLimitBis = 0
async function meldeKontingent(info: Record<string, unknown> | undefined): Promise<void> {
  const status = typeof info?.status === 'string' ? info.status : null
  const anbieter = resolveModel(AGENT_MODEL)?.provider
  const runtimeArt = anbieter === 'anthropic' ? 'claude' : anbieter === 'openai' ? 'codex' : anbieter === 'antigravity' ? 'agy' : null
  if ((status !== 'rejected' && status !== 'allowed') || !runtimeArt || !PROJECT_NAME || !transport.meldeKontingent) return
  const reset = info?.resetsAt
  if (status === letzterKontingentStatus && (status === 'allowed' || aboLimitBis > Date.now())) return
  letzterKontingentStatus = status
  if (process.env.SYNAPSE_CLI_RECHTE === 'container') {
    const jetzt = Date.now()
    const ende = resetZeitMs(reset)
    aboLimitBis = status === 'allowed' ? 0 : (ende && ende > jetzt ? Math.min(ende, jetzt + 31 * 86400_000) : jetzt + 60 * 60_000)
  }
  try {
    await transport.meldeKontingent(runtimeArt, {
      status, resets_at: typeof reset === 'number' || typeof reset === 'string' ? reset : null,
      art: typeof info?.rateLimitType === 'string' ? info.rateLimitType : null,
    })
    log('kontingent: %s fuer %s gemeldet', status, runtimeArt)
  } catch (err) {
    // Beim naechsten Ereignis erneut melden.
    letzterKontingentStatus = status === 'rejected' ? 'allowed' : 'rejected'
    log('kontingent: Melden fehlgeschlagen: %s', err instanceof Error ? err.message : String(err))
  }
}

// ---------------------------------------------------------------------------
// Part 1: Unix Socket Server (JSON-RPC, newline-delimited)
// ---------------------------------------------------------------------------

function sendToClient(client: Socket, response: WrapperResponse) {
  try {
    if (!client.destroyed) {
      client.write(JSON.stringify(response) + '\n')
    }
  } catch {
    // Client gone, will be cleaned up
  }
}

function broadcast(notification: WrapperResponse) {
  for (const client of connectedClients) {
    sendToClient(client, notification)
  }
}

function broadcastNotification(method: string, params: Record<string, unknown>) {
  broadcast({
    jsonrpc: '2.0',
    result: { method, ...params },
  })
}

async function handleRpcRequest(msg: WrapperMessage): Promise<WrapperResponse> {
  const id = msg.id
  try {
    switch (msg.method) {
      case 'wake':
        return await handleWake(msg.params?.message as string, id)
      case 'stop':
        return await handleStop(id)
      case 'status':
        return handleStatus(id)
      case 'save_and_pause':
        return await handleSaveAndPause(id)
      default:
        return {
          jsonrpc: '2.0',
          error: { code: -32601, message: `Unknown method: ${msg.method}` },
          id,
        }
    }
  } catch (err) {
    return {
      jsonrpc: '2.0',
      error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
      id,
    }
  }
}

async function handleWake(message: string | undefined, id?: number): Promise<WrapperResponse> {
  if (!message) {
    return {
      jsonrpc: '2.0',
      error: { code: -32602, message: 'Missing "message" parameter' },
      id,
    }
  }

  if (!processAlive) {
    return {
      jsonrpc: '2.0',
      error: { code: -32000, message: `Agent process is not running${letzteCliMeldung ? ` (letzte CLI-Meldung: ${letzteCliMeldung})` : ''}` },
      id,
    }
  }

  if (!startAufgabeEingereiht || agentBusy) {
    return {
      jsonrpc: '2.0',
      error: { code: -32001, message: 'Agent is busy' },
      id,
    }
  }

  const startHinweis = message.match(/\[Inbox-Neustart\] (\d+) ältere Nachrichten\.[^\n]*?Mindestabstand zum Start: (\d+) s/)
  if (startHinweis) log('Inbox-Neustart: gebündelt=%s, Mindestabstand=%s s, Startaufgabe bereits eingereiht', startHinweis[1], startHinweis[2])
  const result = await wakeAgent(message)
  // P22-T70: result.inputTokens ist die CLI-usage ohne Cache (Kontext sonst ~0 %); der Kontext kommt aus syncTokensFromHistory.
  const kontextTokens = totalInputTokens > 0 ? totalInputTokens + totalOutputTokens : 0
  return {
    jsonrpc: '2.0',
    result: {
      content: result.content,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      ...(kontextTokens > 0 ? { kontextTokens } : {}),
    },
    id,
  }
}

/**
 * P22-T71: ohneSicherung (SIGUSR2) = sofort beenden, ohne den Agenten vorher 'Wissen sichern' zu lassen. Beim Runtime-Wechsel des
 * Main kommt die Uebergabe aus dem Verlauf (P22-T63 D); die Speicher-Runde kostete bis zu STOP_FRIST_MS und hielt den Wechsel auf.
 */
async function handleStop(id?: number, o: { ohneSicherung?: boolean } = {}): Promise<WrapperResponse> {
  if (shuttingDown) return { jsonrpc: '2.0', result: { stopping: true }, id }
  log(o.ohneSicherung ? 'Stop requested (ohne Sicherung) — shutting down' : 'Stop requested — asking agent to save and shutting down')
  stopDeadline = setTimeout(() => {
    processManager.forceStop(AGENT_NAME)
    process.exit(1)
  }, STOP_FRIST_MS)

  // SOFORT shuttingDown setzen — verhindert dass der Exit-Handler den Inner-Claude-
  // Exit als "Crash" interpretiert + KEEP_ALIVE-Auto-Respawn ausloest. Sonst Race:
  // Agent saved, Inner-Claude exit, Exit-Handler sieht !shuttingDown → respawn,
  // Wrapper lebt weiter obwohl explizit gestoppt wurde.
  shuttingDown = true

  // Ask agent to save before stopping
  // User 14.12.2026 (Kontingent): Antigravity kostet jeder Turn aus dem Pro-Kontingent; der Stand steht im Verlauf/der Uebergabe,
  // deshalb keine Speicherrunde vor dem Stopp.
  if (processAlive && !agentBusy && !o.ohneSicherung && resolveModel(AGENT_MODEL)?.provider !== 'antigravity') {
    try {
      let saveTimer: ReturnType<typeof setTimeout> | undefined
      try { await Promise.race([wakeAgent(
        `Du wirst gleich gestoppt. PFLICHT-AKTION JETZT:
1. Sichere deinen kompletten Wissensstand in MEMORY.md
2. Update deinen SKILL.md falls noetig
3. Antworte mit MEMORY_SAVED wenn fertig

Alles was du NICHT speicherst geht verloren.`,
      ), new Promise<void>(resolve => { saveTimer = setTimeout(resolve, Math.max(100, STOP_FRIST_MS - 6000)) })]) }
      finally { if (saveTimer) clearTimeout(saveTimer) }
    } catch (err) {
      log('Could not ask agent to save before stop: %s', err)
    }
  }

  // Schedule shutdown after response is sent
  setTimeout(() => gracefulShutdown('stop_requested'), 100)

  return {
    jsonrpc: '2.0',
    result: { stopped: true },
    id,
  }
}

function handleStatus(id?: number): WrapperResponse {
  const kontext = kontextStatuswerte()
  return {
    jsonrpc: '2.0',
    result: {
      name: AGENT_NAME,
      model: AGENT_MODEL,
      busy: agentBusy,
      processAlive,
      tokens: {
        input: kontext.input,
        output: kontext.output,
        total: kontext.input === null || kontext.output === null ? null : kontext.input + kontext.output,
        percent: kontext.percent,
      },
      contextCeiling: kontext.fenster,
      lastActivity: lastActivityTs,
      pid: process.pid,
    },
    id,
  }
}

async function handleSaveAndPause(id?: number): Promise<WrapperResponse> {
  log('Save-and-pause requested — asking agent to save MEMORY + SKILL')

  if (processAlive && !agentBusy) {
    try {
      await wakeAgent(
        `PAUSE-SIGNAL: Sichere deinen aktuellen Stand.
1. Sichere deinen kompletten Wissensstand in MEMORY.md
2. Update deinen SKILL.md falls noetig
3. Antworte mit MEMORY_SAVED wenn fertig

Der Wrapper laeuft weiter — du bekommst spaeter neue Nachrichten.`,
      )
    } catch (err) {
      log('Could not ask agent to save during pause: %s', err)
    }
  }

  return {
    jsonrpc: '2.0',
    result: { saved: true },
    id,
  }
}

function startSocketServer(): Promise<void> {
  return new Promise((resolve, reject) => {
    // Clean up leftover socket from previous run
    if (existsSync(SOCKET_PATH)) {
      try {
        unlinkSync(SOCKET_PATH)
      } catch {
        // ignore
      }
    }

    socketServer = createServer((client: Socket) => {
      connectedClients.add(client)
      log('Socket client connected (total: %d)', connectedClients.size)

      let buffer = ''

      client.on('data', (data: Buffer) => {
        buffer += data.toString()

        // Process newline-delimited JSON-RPC messages
        let newlineIdx: number
        while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, newlineIdx).trim()
          buffer = buffer.slice(newlineIdx + 1)

          if (!line) continue

          let msg: WrapperMessage
          try {
            msg = JSON.parse(line)
          } catch {
            sendToClient(client, {
              jsonrpc: '2.0',
              error: { code: -32700, message: 'Parse error' },
            })
            continue
          }

          // Handle request asynchronously
          handleRpcRequest(msg).then(
            (response) => sendToClient(client, response),
            (err) =>
              sendToClient(client, {
                jsonrpc: '2.0',
                error: { code: -32000, message: String(err) },
                id: msg.id,
              }),
          )
        }
      })

      client.on('close', () => {
        connectedClients.delete(client)
        log('Socket client disconnected (remaining: %d)', connectedClients.size)
      })

      client.on('error', (err) => {
        connectedClients.delete(client)
        log('Socket client error: %s', err.message)
      })
    })

    socketServer.on('error', (err) => {
      log('Socket server error: %s', err.message)
      reject(err)
    })

    socketServer.listen(SOCKET_PATH, () => {
      // Restrict socket to owner only
      try {
        chmodSync(SOCKET_PATH, 0o600)
      } catch {
        // ignore chmod errors
      }
      log('Socket server listening on %s', SOCKET_PATH)
      resolve()
    })
  })
}

// ---------------------------------------------------------------------------
// Part 2: ProcessManager Integration
// ---------------------------------------------------------------------------

/**
 * P29-T20: Vor jedem CLI-Start (erster Start, Crash-Neustart, Rotation) den Stand von runtime_synapse_mods frisch ueber den
 * vorhandenen Weg GET /cache-waechter lesen (Feld runtime_synapse_mods = voller RuntimeModStand, PG je Projekt). Vorher galt nur der
 * Stand aus agent_start beim Wrapper-Start, ein spaeter umgelegter Schalter wirkte erst nach einem kompletten Wrapper-Neustart.
 * Nur API-Transport und nur im verwalteten Image; ein Lesefehler laesst den bisherigen Stand stehen (nie ein Startabbruch).
 */
async function aktualisiereRuntimeModStand(): Promise<void> {
  // Beim ersten Start ist nur der Startstand aus agent_start verfügbar.
  // Der Leseweg der Telemetrie verlangt bereits eine laufende und angemeldete CLI.
  if (!pgStatusInitialisiert || !cacheAnmeldung?.bindungsStand().lauf_id) return
  const lese = transport.leseCacheModFreigabe ? () => transport.leseCacheModFreigabe!() : undefined
  // Befund t107 (14.12.): Mods und /cache-waechter gibt es nur fuer Claude-Wrapper (Route prueft provider 'anthropic' -> sonst 403,
  // im Log faelschlich als 'TOKEN ABGELEHNT'). Andere Provider (antigravity, codex) lesen den Stand nicht.
  if (!providerHatRuntimeMods(resolveModel(AGENT_MODEL)?.provider)) return
  await uebernimmFrischenRuntimeModStand({ env: process.env, apiTransport: transport.art === 'api', lese, log: s => log('%s', s) })
  if (!cacheStream && cacheModStart()) cacheStream = cacheAnmeldung
}

async function startAgentProcess(systemPrompt: string): Promise<void> {
  // P22-T66: fehlt der Arbeitsordner, meldet Node nur "spawn claude ENOENT" - als fehle die CLI. Grund klar benennen.
  if (!existsSync(PROJECT_PATH)) throw new Error(`Projektordner fehlt: ${PROJECT_PATH}`)
  letzteCliMeldung = ''
  cliHatGeantwortet = false
  cliGestartetUm = Date.now()
  await aktualisiereRuntimeModStand()
  const strom = cacheStream
  if (strom && transport.art === 'api' && process.env.SYNAPSE_RUNTIME_MOD_POLICY === '1'
    && runtimeModStartStand(process.env).aktiv && !cacheModBruecke) {
    const socket = join(dirname(SOCKET_PATH), 'cache-' + process.pid + '.sock')
    cacheModBruecke = await starteCacheModBruecke(socket, {
      bindung: () => strom.bindungsStand(),
      freigabe: () => transport.leseCacheModFreigabe ? transport.leseCacheModFreigabe() : Promise.resolve({ aktiv: false }),
      melden: m => transport.meldeCacheWaechterMod ? transport.meldeCacheWaechterMod(m) : Promise.reject(Error('cache_mod_transport_fehlt')),
      // P29-T17 Teil D: Kontingent-Zahlen der Mod; ein Fehler der Freigabe heisst 'nicht frei', nie ein Abbruch des Wrappers.
      kontingentFreigabe: () => transport.leseKontingentModFreigabe ? transport.leseKontingentModFreigabe().catch(() => ({ aktiv: false })) : Promise.resolve({ aktiv: false }),
      meldeKontingent: m => transport.meldeKontingentMod ? transport.meldeKontingentMod(m) : Promise.reject(Error('kontingent_transport_fehlt')),
      log: s => log('%s', s),
    })
    process.env.SYNAPSE_CACHE_MOD_SOCKET = socket
  }
  await processManager.start(AGENT_NAME, AGENT_MODEL, systemPrompt, {
    cwd: PROJECT_PATH,
    effort: AGENT_EFFORT,
  })
  processAlive = true
  log('CLI subprocess started')
  // P7-T32: neue innere PID sofort nach PG (sonst steht bis zum naechsten 90-s-Write die alte).
  if (pgStatusInitialisiert) await updateStatusPg('running')
}

async function wakeAgent(message: string, optionen: { leerlaufWake?: boolean } = {}): Promise<SendMessageResult> {
  const leerlaufWake = optionen.leerlaufWake === true
  if (!leerlaufWake) {
    // Echter Anlass (Nachricht, Inbox, Items, wake/NOTIFY, Rotation, Handoff ...): Leerlauf-Pause
    // beenden. Waehrend der Pause angefallene Datei-Aenderungen kommen als EINE Zeile dazu.
    const anlass = beiEchtemAnlass(leerlauf, LEERLAUF_SCHWELLE)
    if (anlass.warPause) log('Leerlauf-Pause beendet (echter Anlass)')
    if (anlass.hinweis) message += `\n\n${anlass.hinweis}`
  }
  agentBusy = true
  agentBusySince = Date.now()
  lastEventTs = Date.now() // Reset fuer Stuck-Detection
  lastEventCount = 0
  tokensAtBusyStart = totalInputTokens + totalOutputTokens
  lastActivityTs = new Date().toISOString()

  try {
    const result = await processManager.sendMessage(AGENT_NAME, message)

    // Token-Sync nach Turn-Ende: JSONL hat die echten Werte
    await syncTokensFromHistory()
    lastActivityTs = new Date().toISOString()
    if (leerlaufWake) nachLeerlaufWake(leerlauf, result.content)

    // Broadcast output to all connected socket clients
    broadcastNotification('agent_output', {
      content: result.content,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
    })

    return result
  } catch (err) {
    broadcastNotification('agent_error', {
      error: err instanceof Error ? err.message : String(err),
    })
    throw err
  } finally {
    agentBusy = false
    // P7-T13: ein waehrend des Turns angekommener Marker greift sofort danach, nicht erst beim naechsten Heartbeat.
    void pruefeRotationsMarker('turn-ende').catch(err => {
      log('Marker-Pruefung am Turn-Ende fehlgeschlagen: %s', err)
    })
  }
}

// ---------------------------------------------------------------------------
// Part 3: Mini-Heartbeat (DB Polling)
// ---------------------------------------------------------------------------

const RESPAWN_MARKER_PATH = `/tmp/.specialist-rotate-pending-${AGENT_NAME}`
const respawnIdentityId = process.env.SYNAPSE_AGENT_IDENTITY_ID
const RESPAWN_IDENTITY_MARKER_PATH = respawnIdentityId ? `/tmp/.specialist-rotate-identity-${respawnIdentityId}` : null

// Pre-Rotation Auto-Handoff Hinweis: einmal pro Wrapper-Lauf, sobald der
// Agent in den Korridor-Bereich kommt. Verhindert Spam bei jedem Heartbeat.
let handoffWarningSent = false

// Laeuft gerade eine Rotation? Sperrt zweite Aufrufe (Heartbeat feuert die
// Hard-Rotation sonst mehrfach) und sagt dem Exit-Handler, dass das Prozessende
// von der Rotation selbst kommt (SIGTERM, code 143) und KEIN Crash ist. Ohne
// die Sperre startete der Exit-Handler eine zweite Rotation, zaehlte jede
// Rotation als Crash und beendete bei 3 davon in 60 s den ganzen Wrapper.
let rotationLaeuft = false
// Nur waehrend processManager.stop() in der Rotation: dieses Prozessende ist gewollt.
let stoppeFuerRotation = false
// Ein Crash kam, waehrend die Rotation lief (z. B. der NEUE Prozess starb) —
// nach deren Ende einmal nachholen, sonst bliebe der Agent trotz KEEP_ALIVE tot.
let rotationNachholen = false
// P7-T13: leichter Timer, der den Rotations-Marker zwischen den Heartbeats prueft (nur existsSync).
let markerTimerId: ReturnType<typeof setInterval> | null = null

/**
 * Prueft den Rotations-Marker und rotiert, wenn er da ist und der Agent frei ist (P7-T13).
 * Aufrufer: heartbeatPoll, der 10-s-Timer und das Turn-Ende (wakeAgent finally) — so kommt eine
 * angeforderte Rotation nicht mehr erst beim naechsten Heartbeat (Takt bis 60 min). Die Sperre
 * rotationLaeuft verhindert Doppelstarts; busy laesst den Marker liegen, das Turn-Ende holt ihn ab.
 * Liefert true, wenn rotiert wurde.
 */
async function pruefeRotationsMarker(quelle: 'heartbeat' | 'timer' | 'turn-ende'): Promise<boolean> {
  const marker = RESPAWN_IDENTITY_MARKER_PATH && existsSync(RESPAWN_IDENTITY_MARKER_PATH)
    ? RESPAWN_IDENTITY_MARKER_PATH : RESPAWN_MARKER_PATH
  const aktion = rotationsMarkerAktion({
    vorhanden: existsSync(marker),
    busy: agentBusy,
    rotationLaeuft,
    beendet: shuttingDown || !processAlive,
  })
  if (aktion !== 'rotieren') return false
  log('RESPAWN-MARKER erkannt (%s) → Rotation', quelle)
  try {
    await unlink(marker)
  } catch {
    // Marker schon weg → ok
  }
  await rotateAgent()
  return true
}

/**
 * EIN einzelner Poll fuer den abgeschalteten Wrapper — nur nach einer
 * NACHGEWIESENEN Luecke im Live-Kanal. Freigabe des Koordinators, 02.08.2026.
 *
 * ABGESCHALTET HEISST STILL, NICHT TAUB.
 * Der Sinn der Abschaltung ist, keine Tokens fuers Nachsehen zu verbrennen, wenn
 * nichts anliegt — nicht, unerreichbar zu sein. Findet dieser Poll nichts, weckt er
 * auch niemanden; er kostet eine Abfrage. Findet er einen Weckruf, war genau das
 * sein Zweck. Ein verlorener Weckruf ist der Fehler, gegen den diese ganze Bruecke
 * abgesichert wird; ihn durch die Hintertuer wieder einzubauen waere absurd.
 *
 * BEWUSST NICHT enthalten: der keepAlive-Wake (der weckt OHNE Anlass und kostet
 * Tokens), Rotation und Stuck-Erkennung. Der Takt wird NICHT wieder eingeschaltet —
 * es bleibt bei diesem einen Durchgang, bis die naechste Luecke gemeldet wird.
 */
async function nachholPoll(): Promise<void> {
  if (agentBusy) return
  try {
    // Ein wartender Weckruf hat Vorrang — er ist der Grund, warum es diesen
    // Durchgang ueberhaupt gibt.
    if (pendingNotifyWakes.length > 0) {
      const wakeMsg = pendingNotifyWakes.shift()!
      log('Nachhol-Poll: verarbeite wartenden Weckruf: %s', wakeMsg.slice(0, 80))
      await wakeAgent(wakeMsg)
      return
    }
    // Auch hier EIN Abruf statt dreier — derselbe Weg wie im normalen Takt.
    const sammel = await transport.holeAlles({
      channelSeitId: lastChannelMsgId,
      inboxSeitId: lastInboxMsgId,
      mitInhalt: true,
      mitItems: PROJECT_NAME !== '',
    })
    if (sammel.channels) cachedChannels = sammel.channels
    await pollChannelMessages(sammel.channelNachrichten)
    await pollInboxMessages(sammel.inbox)
    await pollSynapseItems(sammel.items)
  } catch (err) {
    log('Nachhol-Poll fehlgeschlagen: %s', err)
  }
}

async function heartbeatPoll() {
  if (shuttingDown || !processAlive || aboLimitBis > Date.now()) return

  // EIN Sammelabruf fuer den ganzen Tick (Schritt 3, 02.08.2026).
  // Vorher fragte der Tick nacheinander: Konfiguration, Channel-Nachrichten,
  // Inbox, Items. Ueber PG war das eine Runde ueber eine offene Verbindung, ueber
  // HTTP waren es vier Aufrufe — womit der api-Weg LANGSAMER war als der Weg, den
  // er ersetzen soll. Wie der Abruf erfuellt wird, entscheidet jetzt die
  // Zugriffsschicht; hier steht nur noch EINE Frage.
  //
  // Die Konfiguration kommt IMMER, alles andere nur, wenn der Wrapper damit auch
  // etwas anfangen darf: ein abgeschalteter weckt niemanden, ein beschaeftigter
  // verwirft die Nachrichten ohnehin. Der Wasserstand rueckt dann nicht vor, es
  // geht also nichts verloren — der naechste Takt holt dieselben Nachrichten.
  const wollteInhalt = heartbeatAktiv && !agentBusy
  let sammel: SammelErgebnis | null = null
  try {
    sammel = await transport.holeAlles({
      channelSeitId: lastChannelMsgId,
      inboxSeitId: lastInboxMsgId,
      mitInhalt: wollteInhalt,
      mitItems: wollteInhalt && PROJECT_NAME !== '',
    })
    uebernehmeHeartbeatKonfiguration(sammel.config)
    // Frisch aus derselben Antwort — kostet keinen eigenen Aufruf.
    if (sammel.channels) cachedChannels = sammel.channels
  } catch (err) {
    // Wie bisher bei einem Ausfall: letzte bekannte Einstellung behalten und
    // ohne Daten weitermachen.
    log('Sammelabruf fehlgeschlagen, bleibe bei der letzten Konfiguration: %s', err)
  }

  // Der Wrapper war zu Beginn des Takts abgeschaltet und ist es jetzt nicht mehr:
  // im SELBEN Takt nachholen, damit das Einschalten sofort greift und nicht erst
  // eine Waechter-Runde spaeter. Genau so verhielt es sich vor dem Umbau auch,
  // weil die Konfiguration damals VOR den Abfragen gelesen wurde.
  if (sammel && !wollteInhalt && heartbeatAktiv && !agentBusy) {
    try {
      sammel = await transport.holeAlles({
        channelSeitId: lastChannelMsgId,
        inboxSeitId: lastInboxMsgId,
        mitInhalt: true,
        mitItems: PROJECT_NAME !== '',
      })
      if (sammel.channels) cachedChannels = sammel.channels
    } catch (err) {
      log('Nachziehender Sammelabruf nach dem Einschalten fehlgeschlagen: %s', err)
    }
  }

  // EINZIGE Ausnahme davon, ausdruecklich freigegeben: hatte der Live-Kanal
  // nachweislich ein Loch (der Server meldet, dass sein LISTEN-Client neu verbinden
  // musste), dann darf auch ein abgeschalteter Wrapper GENAU EINMAL nachsehen.
  // Sonst haengt er vollstaendig am Live-Kanal und ein Weckruf, der in die Luecke
  // fiel, waere fuer ihn endgueltig verloren.
  const luecken = transport.bilanz().liveServerLuecken
  const luecheSeitLetztemTakt = luecken > zuletztGesehenLuecken
  zuletztGesehenLuecken = luecken

  if (!heartbeatAktiv) {
    // P7-T19 (29.09.2026): abgeschaltet heisst still, nicht taub. Ein wartender Weckruf
    // (wake / LISTEN hot) wird auch jetzt zugestellt — vorher blieb er hier liegen.
    // Ist der Agent busy, bleibt der Weckruf in der Queue (naechster Waechter-Takt).
    // Der Takt wird NICHT wieder eingeschaltet.
    const entscheidung = entscheideAbgeschaltet({
      luecke: luecheSeitLetztemTakt,
      wartendeWakes: pendingNotifyWakes.length,
      busy: agentBusy,
    })
    if (entscheidung.aktion === 'nichts') return
    if (entscheidung.grund === 'wake') {
      log('Nachhol-Poll: wartender Weckruf trotz abgeschaltetem Heartbeat. Genau EIN Durchgang, der Takt bleibt aus.')
    } else {
      log('Nachhol-Poll: der Live-Kanal hatte eine nachgewiesene Luecke, obwohl der Heartbeat abgeschaltet ist. Genau EIN Durchgang, der Takt bleibt aus.')
    }
    await nachholPoll()
    return
  }

  try {
    // Token-Sync: Echte Werte aus der Claude CLI Session-JSONL lesen
    await syncTokensFromHistory()

    // Externer Respawn-Trigger: Spezialist hat per thought(trigger_respawn)
    // sein Auto-Handoff signalisiert UND der MCP-Server hat den Korridor-Check
    // bereits bestanden (sonst waere kein Marker geschrieben worden). Hier nur
    // noch Marker konsumieren + Rotation triggern.
    if (await pruefeRotationsMarker('heartbeat')) return

    // Pre-Rotation Auto-Handoff-Hinweis: sobald Agent in den Korridor-Bereich
    // kommt (corridorMin aus der Modell-Registry), einmalig wakeAgent mit der Bitte
    // den Handoff selbst zu machen. So bekommt der Agent die Chance MEMORY
    // sauber zu sichern bevor die Rotation greift.
    if (!agentBusy && !handoffWarningSent) {
      const ctxPct = getContextPercent()
      const korridor = kontextSchwellen(AGENT_MODEL)
      const rotationProzent = Math.round((korridor.rotationTokens / korridor.ceiling) * 100)
      // Schwelle in ABSOLUTEN Tokens: corridorMin der Registry, aber immer
      // mindestens 30k Tokens vor der Rotation — Platz fuer einen einzelnen
      // grossen Tool-Call (z.B. code_intel tree ueber ein riesiges Projekt),
      // damit nicht ein Turn den Context direkt ueber die Rotationsschwelle
      // schiebt. Der Respawn-Check in core rechnet mit derselben Funktion.
      if (totalInputTokens + totalOutputTokens >= korridor.handoffTokens) {
        handoffWarningSent = true
        log('AUTO-HANDOFF-HINWEIS: Context %d%% — sende Wake an Agent', ctxPct)
        // Frischen Token-Stand sofort nach PG: der Korridor-Check von
        // trigger_respawn liest wrapper_status, und der wird sonst nur alle
        // 90 s geschrieben — er saehe einen alten Stand und lehnte ab.
        lastPgWriteTs = 0
        await updateStatusPg()
        const handoffMessage = `CONTEXT-WARNUNG: Dein Kontext ist fast voll (${ctxPct}%). Mache JETZT deinen Auto-Handoff. Stoppe laufende Tool-Calls SOFORT.

PFLICHT-SCHRITTE — exakt in dieser Reihenfolge:

1. Sichere kompletten Wissensstand in MEMORY.md (Lehren, offene Themen, letzter Stand)
2. Update SKILL.md falls noetig

3. Rufe EXAKT diesen Tool-Call auf — KOPIERE die Argumente, der trigger_respawn Flag ist PFLICHT:

mcp__synapse__thought({
  "action": "add",
  "project": "<dein-projekt-name>",
  "source": "${AGENT_NAME}",
  "content": "AUTO-HANDOFF: <kurze Zusammenfassung deines Stands>",
  "tags": ["auto-handoff", "session-uebergabe"],
  "trigger_respawn": true
})

⚠️ OHNE den Flag "trigger_respawn": true wird KEIN Respawn ausgeloest.
⚠️ Die Tool-Response enthaelt ein "respawn"-Feld:
   - { "triggered": true, ... } → du wirst gleich neugestartet, mache nichts mehr
   - { "triggered": false, ... } → arbeite weiter, Schwelle nicht erreicht

4. Falls Respawn akzeptiert: kurzer Channel-Post "Handoff in Arbeit", dann IDLE.

Wenn du weiterarbeitest ohne den trigger_respawn Flag, rotiert der Wrapper dich erst bei ${rotationProzent}% — und ein einzelner grosser Tool-Call kann den Context vorher in einem Turn ueber ${rotationProzent}% schieben → Crash, kein sauberes MEMORY-Save.`
        try {
          await wakeAgent(handoffMessage)
        } catch (err) {
          log('Auto-Handoff-Wake fehlgeschlagen: %s', err)
        }
        return
      }
    }

    // Auto-Rotation: Context fast voll → Agent speichern + neustarten
    const contextTotal = totalInputTokens + totalOutputTokens
    const ceiling = getContextCeiling()
    const rotation = kontextSchwellen(AGENT_MODEL)
    if (!agentBusy && contextTotal >= rotation.rotationTokens) {
      log('CONTEXT-ROTATION: %dk/%dk (%d%%) — starte Rotation', Math.round(contextTotal / 1000), Math.round(ceiling / 1000), getContextPercent())
      await rotateAgent()
      return
    }
    // Hard-Rotation: ab corridorMax IMMER rotieren, auch wenn busy. Sonst rennt
    // ein Agent in Dauer-Tool-Calls am Limit vorbei und crashed (kein Idle = kein Trigger).
    if (contextTotal >= rotation.hardRotationTokens) {
      log('HARD-ROTATION: %dk/%dk (%d%%) — busy-skip ueberbrueckt', Math.round(contextTotal / 1000), Math.round(ceiling / 1000), getContextPercent())
      await rotateAgent()
      return
    }

    // Stuck-Detection: Agent busy aber keine Event-Aktivitaet seit STUCK_TIMEOUT_MS
    // Alte Logik (nur Token-Count) produzierte false positives beim ersten Turn (Tokens=0 bis result-Event).
    // Neue Logik: Events fliessen = Agent arbeitet, auch wenn kein result-Event kam.
    if (agentBusy && agentBusySince > 0) {
      const sinceLastEvent = lastEventTs > 0 ? Date.now() - lastEventTs : Date.now() - agentBusySince
      if (sinceLastEvent > STUCK_TIMEOUT_MS) {
        log('STUCK erkannt: kein Event seit %ds (%d Events total) — starte Recovery', Math.round(sinceLastEvent / 1000), lastEventCount)
        await recoverStuckAgent()
        return // Nach Recovery normalen Heartbeat beim naechsten Intervall
      }
    }

    // NOTIFY-Wake Fast-Path: direkt aus Queue wecken (vor normalen Polls)
    if (!agentBusy && pendingNotifyWakes.length > 0) {
      const wakeMsg = pendingNotifyWakes.shift()!
      log('Verarbeite NOTIFY-Wake: %s', wakeMsg.slice(0, 80))
      try { await wakeAgent(wakeMsg) } catch (err) { log('NOTIFY-Wake wakeAgent fehlgeschlagen: %s', err) }
      await updateStatusFile()
      return
    }

    // Die Daten stehen schon da — hier wird nur noch verarbeitet. Der Wortlaut
    // der Wake-Prompts ist unveraendert, es faellt allein das Abfragen weg.
    const hadChannelMessages = await pollChannelMessages(sammel?.channelNachrichten ?? [])
    const hadInboxMessages = await pollInboxMessages(sammel?.inbox ?? [])
    const hadSynapseItems = await pollSynapseItems(sammel?.items ?? null)
    await updateStatusFile()

    // Adaptive Heartbeat-State: bei Aktivitaet auf 10s reset, sonst eskalieren.
    // Bei festem Takt bleibt die Ladder unberuehrt: sie bestimmt den Takt dann nicht,
    // und wuerde man sie trotzdem weiterlaufen lassen, staende sie beim Zurueckstellen
    // auf adaptiv irgendwo weit oben statt beim Default. Im Test am 02.08.2026 lief sie
    // bei festem 8s-Takt bis auf 5min hoch — der Takt stimmte, der Zustand nicht.
    if (heartbeatState && festerTaktMs === null) {
      const hadActivity = hadChannelMessages || hadInboxMessages || hadSynapseItems
      if (hadActivity) {
        onHeartbeatEvent(heartbeatState)
        log('Heartbeat-Aktivitaet erkannt → reset auf %s', describeInterval(heartbeatState.currentIntervalMs))
      } else {
        const prevIdx = heartbeatState.ladderIdx
        onHeartbeatIdleStep(heartbeatState)
        if (heartbeatState.ladderIdx !== prevIdx) {
          log('Heartbeat idle-Eskalation → %s', describeInterval(heartbeatState.currentIntervalMs))
        }
      }
    }

    // keepAlive: Wake agent even when no new messages arrived (oder wenn nur File-Changes da sind).
    const fileChangeText = consumeFileChangesText()
    if ((KEEP_ALIVE || fileChangeText) && !hadChannelMessages && !hadInboxMessages && !hadSynapseItems && !agentBusy
        && istInPause(leerlauf, LEERLAUF_SCHWELLE)) {
      // P7-T18: Leerlauf-Pause — kein Leer-Weckruf. Datei-Aenderungen wecken nicht einzeln;
      // ihre Anzahl haengt am naechsten echten Wake (eine Zeile).
      if (fileChangeText) merkeDateiAenderungen(leerlauf, fileChangeText.split('\n').length - 1, LEERLAUF_SCHWELLE)
      if (pauseNochNichtGemeldet(leerlauf)) {
        log('Leerlauf-Pause: %d Leer-Antworten in Folge — keine Leer-Weckrufe mehr, bis ein echter Anlass kommt', leerlauf.leerAntworten)
      }
    } else if ((KEEP_ALIVE || fileChangeText) && !hadChannelMessages && !hadInboxMessages && !hadSynapseItems && !agentBusy) {
      const tokenInfo = kontextHinweisText()
      let prompt = `${tokenInfo} HEARTBEAT — Keine neuen Nachrichten. Fuehre deinen laufenden Task fort oder poste einen Status-Update in deinen Channel.`
      if (fileChangeText) prompt += `\n\n${fileChangeText}`
      try {
        await wakeAgent(prompt, { leerlaufWake: true })
      } catch (err) {
        log('keepAlive wake failed: %s', err)
      }
    }

    // Post-Turn Rotation-Check: wakeAgent() hat Tokens aktualisiert (syncTokensFromHistory),
    // daher koennte der Context jetzt ueber 95% liegen obwohl der Check am Anfang
    // des Heartbeats noch unter 95% war.
    if (!agentBusy && processAlive) {
      const postTotal = totalInputTokens + totalOutputTokens
      const postCeiling = getContextCeiling()
      if (postTotal >= kontextSchwellen(AGENT_MODEL).rotationTokens) {
        log('POST-TURN ROTATION: %dk/%dk (%d%%) — Agent-Turn hat Context ueber die Rotationsschwelle geschoben', Math.round(postTotal / 1000), Math.round(postCeiling / 1000), getContextPercent())
        await rotateAgent()
        return
      }
    }
  } catch (err) {
    log('Heartbeat poll error: %s', err)
  }
}

/**
 * Recovery bei stuck Agent: Busy-Status zuruecksetzen.
 * Der writeAndCollect-Timeout rejected den Promise, wakeAgent setzt agentBusy
 * im finally-Block zurueck. Der naechste Heartbeat kann dann normal neue
 * Nachrichten/Items pollen und den Agent erneut anschreiben.
 */
async function recoverStuckAgent(): Promise<void> {
  log('Recovery: Setze busy-Status zurueck — naechster Heartbeat weckt den Agent normal')
  agentBusy = false
  agentBusySince = 0

  broadcastNotification('agent_error', {
    error: `Agent stuck — kein Event seit ${STUCK_TIMEOUT_MS / 1000}s (${lastEventCount} Events gesamt). Busy-Status zurueckgesetzt.`,
  })
}

/**
 * Verarbeitet die Channel-Nachrichten, die der Sammelabruf schon geholt hat.
 * Das Abfragen ist hier herausgewandert (Schritt 3) — der Prompt-Bau nicht.
 */
async function pollChannelMessages(newMsgs: ChannelNachricht[]): Promise<boolean> {
  if (ZUSTELLUNG_DAEMON) { if (newMsgs.length) lastChannelMsgId = newMsgs[newMsgs.length - 1].id; return false }
  if (agentBusy) return false
  if (newMsgs.length === 0) return false

  // Update watermark
  lastChannelMsgId = newMsgs[newMsgs.length - 1].id

  // P7-T17 (29.09.2026): adressierte Nachrichten im Volltext, fremde nur als Vorschau,
  // und ein Push nur, wenn etwas an DIESEN Agenten adressiert ist (channel-push.ts).
  // Sind alle fremd, rueckt nur der Wasserstand vor; die Vorschauen (hoechstens die
  // letzten 10 Bloecke) werden an den naechsten Push angehaengt.
  await aktualisiereBekannteAgenten()
  const push = baueChannelPush(newMsgs, {
    agentName: AGENT_NAME,
    istBekannterAgent: (name) => bekannteAgenten.has(name),
  })
  if (!push.wecken) {
    if (push.text) {
      stilleVorschauen.push(push.text)
      if (stilleVorschauen.length > MAX_VORSCHAUEN) stilleVorschauen = stilleVorschauen.slice(-MAX_VORSCHAUEN)
    }
    return false
  }
  const hasHumanMsg = push.hatMensch
  const summary = (stilleVorschauen.length > 0
    ? `Fruehere Nachrichten anderer (nur Vorschau):\n${stilleVorschauen.join('\n\n')}\n\nNeu:\n\n`
    : '') + push.text
  stilleVorschauen = []

  // Context status
  const total = totalInputTokens + totalOutputTokens
  const percent = getContextPercent()
  const tokenInfo = kontextHinweisText()

  let prompt = `${tokenInfo} Neue Channel-Nachrichten fuer dich:\n\n${summary}\n\nWenn du fachlich beitragen kannst, antworte im Channel mit mcp__synapse__post_to_channel. Wenn nichts fuer dich dabei ist, antworte nur mit HEARTBEAT_OK.`

  if (hasHumanMsg) {
    prompt += `\n\n[PRAXIS-FEEDBACK] ERKANNT: Eine oder mehrere Nachrichten kommen von einem Menschen (nicht von einem Agenten). Pruefe ob dein Fachwissen korrigiert oder ergaenzt wird. Wenn ja: Update deinen SKILL.md mit dem neuen Praxis-Wissen.`
  }

  // Context warning
  const warnThreshold = getWarnThreshold()
  if (total >= warnThreshold) {
    prompt += `\n\nCONTEXT-WARNUNG (${percent}%): Dein Kontext ist fast voll.

PFLICHT-AKTIONEN — beende laufende Tool-Calls SOFORT und mache:
1. Sichere deinen kompletten Wissensstand in MEMORY.md (Lehren, offene Themen, letzter Stand)
2. Update SKILL.md falls noetig
3. Poste kurzen Status im Channel ("Context-Limit erreicht, Handoff in Arbeit")
4. Werde dann IDLE — der Wrapper rotiert dich danach automatisch

Wenn du weiterarbeitest und keine Pause machst, kann der Wrapper dich nicht rechtzeitig rotieren — du crashst und alles nicht-gespeicherte ist weg.`
  }

  try {
    await wakeAgent(prompt)
  } catch (err) {
    log('Failed to wake agent for channel messages: %s', err)
  }

  return true
}

/** Wie pollChannelMessages: geholt wurde schon, hier wird nur verarbeitet und quittiert. */
async function pollInboxMessages(newMsgs: InboxNachricht[]): Promise<boolean> {
  if (ZUSTELLUNG_DAEMON) { if (newMsgs.length) lastInboxMsgId = newMsgs[newMsgs.length - 1].id; return false }
  if (agentBusy) return false
  if (newMsgs.length === 0) return false

  // Update watermark
  lastInboxMsgId = newMsgs[newMsgs.length - 1].id

  // Quittieren ueber die Zugriffsschicht statt per rohem UPDATE.
  await transport.quittiereInbox(newMsgs.map((m) => m.id))

  const summary = newMsgs
    .map((m) => `[DM von ${m.fromAgent}]: ${m.content}`)
    .join('\n\n')

  const prompt = `Neue Inbox-Nachrichten:\n\n${summary}\n\nBearbeite sie und antworte ueber mcp__synapse__post_to_inbox.`

  try {
    await wakeAgent(prompt)
  } catch (err) {
    log('Failed to wake agent for inbox messages: %s', err)
  }

  return true
}

async function pollSynapseItems(geholt: SynapseItems | null): Promise<boolean> {
  if (agentBusy || !PROJECT_NAME) return false
  // null = in diesem Takt nicht abgefragt (abgeschaltet oder beschaeftigt).
  if (!geholt) return false
  // P22-T6: Events stellt im Container der Daemon zu.
  if (ZUSTELLUNG_DAEMON) geholt = { ...geholt, events: [] }

  const items: string[] = []

  try {
    // Die vier Item-Arten kommen aus dem Sammelabruf, bereits auf diesen Agenten
    // gefiltert. Der WORTLAUT bleibt hier — er gehoert nicht in eine API, sonst
    // laesst er sich nicht mehr aendern, ohne zu deployen.
    for (const m of geholt.memories) {
      const truncated = m.content.length > 800 ? m.content.slice(0, 800) + '...' : m.content
      items.push(`[MEMORY:${m.name}] ${truncated}`)
    }

    for (const t of geholt.thoughts) {
      const truncated = t.content.length > 800 ? t.content.slice(0, 800) + '...' : t.content
      items.push(`[THOUGHT:${t.id}] ${truncated}`)
    }

    for (const t of geholt.tasks) {
      items.push(`[TASK:${t.id}] "${t.title}" (${t.status}, ${t.priority}): ${t.description}`)
    }

    for (const e of geholt.events) {
      items.push(`[EVENT:${e.id}:${e.eventType}] (${e.priority}) ${e.payload || ''}`)
    }
  } catch (err) {
    log('pollSynapseItems error: %s', err)
    return false
  }

  if (items.length === 0) return false

  const tokenInfo = kontextHinweisText()

  const prompt = `${tokenInfo} SYNAPSE-ITEMS fuer dich (${items.length} offen):

${items.join('\n\n')}

REAKTION (PFLICHT fuer jedes Item):
- [MEMORY:name] → Inhalt in SKILL.md integrieren (specialist(action: "update_skill", section: "fehler"/"patterns"/"regeln")), dann memory(action: "delete", name: "<name>")
- [THOUGHT:id] → Verarbeiten, dann thought(action: "delete", id: "<id>")
- [TASK:id] → Abarbeiten, dann plan(action: "add_task", taskId: "<id>", status: "done")
- [EVENT:id:typ] → Je nach Typ reagieren, dann event(action: "ack", event_id: <id>)

Arbeite diese Items jetzt ab.`

  try {
    await wakeAgent(prompt)
  } catch (err) {
    log('Failed to wake agent for synapse items: %s', err)
  }

  return true
}

/**
 * Liest die Channel-Mitgliedschaft des Agenten aus der DB (pro 90s-Flush).
 * Wird nicht gecacht — pro Flush neu gelesen damit JOIN/LEAVE widergespiegelt wird.
 * Non-fatal: bei Fehler leeres Array zurueck.
 */
async function fetchCurrentChannels(): Promise<string[]> {
  if (!PROJECT_NAME) return []
  try {
    return await transport.leseChannels()
  } catch (err) {
    // Wie bisher: letzter bekannter Wert. Neu ist, dass der Fehlschlag gezaehlt
    // wird und im Log steht — vorher war das ein voellig stilles catch.
    log('Channel-Liste nicht lesbar, nehme die letzte bekannte: %s', err instanceof Error ? err.message : String(err))
    return cachedChannels
  }
}

/** Initialisiert den Channel-Cache beim Start (einmaliger Warm-up). */
async function initCachedChannels(): Promise<void> {
  cachedChannels = await fetchCurrentChannels()
  log('Channel-Cache initialisiert: [%s]', cachedChannels.join(', '))
}

/**
 * Baut den vollstaendigen PG-Status-Record aus dem aktuellen Wrapper-State.
 * IMMER alle transient-Felder mitliefern (skeptiker-pg: Hard-Overwrite-Bug).
 * channels wird frisch aus DB gelesen (async) damit JOIN/LEAVE widergespiegelt wird.
 */
async function buildFullPgStatus(
  statusOverride?: 'running' | 'idle' | 'crashed' | 'stopped',
  channelsSnapshot?: string[],
) {
  const effectiveStatus = statusOverride ?? (
    processAlive ? (agentBusy ? 'running' : 'idle') : 'crashed'
  )
  // Fix skeptiker-pg #5: bei terminal-Status busy immer false
  const effectiveBusy = (effectiveStatus === 'crashed' || effectiveStatus === 'stopped')
    ? false
    : agentBusy

  // Fix skeptiker-pg #2: modelFullId + provider aus resolveModel()
  const modelEntry = resolveModel(AGENT_MODEL)

  // Fix skeptiker-pg #3: channels live lesen (Snapshot falls bereits geholt)
  const channels = channelsSnapshot ?? await fetchCurrentChannels()
  cachedChannels = channels // Cache aktualisieren
  const kontext = kontextStatuswerte()

  return {
    agentName: AGENT_NAME,
    project: PROJECT_NAME,
    wrapperPid: process.pid,
    // Fix skeptiker-pg #1: innerPid = Claude-CLI-PID aus processManager
    innerPid: processManager.getStatus().get(agentLaufSchluessel(AGENT_NAME))?.pid ?? null,
    socketPath: SOCKET_PATH,
    model: AGENT_MODEL,
    // Fix skeptiker-pg #2: modelFullId + provider
    modelFullId: modelEntry?.fullId ?? null,
    provider: modelEntry?.provider ?? null,
    status: effectiveStatus,
    busy: effectiveBusy,
    // Null bleibt bei einem partiellen Status-Upsert unverändert. Fenster 0
    // ist hier der explizite Zustand „unbekannt“, auch nach altem Wrapperstand.
    tokensInput: kontext.input ?? 0,
    tokensOutput: kontext.output ?? 0,
    tokensPercent: kontext.percent ?? 0,
    contextCeiling: kontext.fenster ?? 0,
    connectedMcp: connectedClients.size > 0,
    channels,
    currentTask: null as string | null,
  }
}

/**
 * Schreibt den aktuellen Wrapper-Status in PG (gedrosselt auf 90s).
 * Bei explizitem statusOverride (crash/stop) immer sofort schreiben.
 * Non-fatal: PG-Fehler loggen, nie werfen.
 */
async function updateStatusPg(statusOverride?: 'running' | 'idle' | 'crashed' | 'stopped'): Promise<void> {
  if (!PROJECT_NAME) return
  const isForced = statusOverride !== undefined
  const now = Date.now()
  if (!isForced && now - lastPgWriteTs < WRAPPER_STATUS_PG_WRITE_INTERVAL_MS) return
  // Fix skeptiker-pg #4: lastPgWriteTs erst nach erfolgreichem Write setzen (nur fuer nicht-forced)
  try {
    await transport.schreibeStatus(await buildFullPgStatus(statusOverride))
    if (!isForced) lastPgWriteTs = now
  } catch (err) {
    log('PG-Status-Schreiben fehlgeschlagen (non-fatal): %s', err)
  }
}

async function updateStatusFile() {
  try {
    await updateSpecialist(PROJECT_PATH, AGENT_NAME, {
      status: processAlive ? (agentBusy ? 'running' : 'idle') : 'crashed',
      tokens: {
        input: totalInputTokens,
        output: totalOutputTokens,
        percent: getContextPercent(),
      },
      contextCeiling: kontextStatuswerte().fenster ?? 0,
      lastActivity: lastActivityTs,
      pid: processManager.isRunning(AGENT_NAME)
        ? (processManager.getStatus().get(agentLaufSchluessel(AGENT_NAME))?.pid ?? 0)
        : 0,
      wrapperPid: process.pid,
    } as Partial<SpecialistStatus>)
  } catch (err) {
    log('Failed to update status file: %s', err)
  }
  // Parallel: Status aktualisieren (gedrosselt auf 90s, non-fatal)
  void updateStatusPg()

  // Sichtbarkeit: die Zugriffsschicht meldet sich von selbst, wenn etwas nicht
  // stimmt. Ohne das sieht ein Wrapper, dessen Aufrufe alle scheitern, genauso
  // aus wie einer, an den gerade niemand schreibt.
  const meldung = bilanzWaechter.pruefe(transport.bilanz())
  if (meldung) log('%s', meldung)
}

// ---------------------------------------------------------------------------
// Auto-rotation when context ceiling is reached
// ---------------------------------------------------------------------------

async function rotateAgent(fromCrash = false) {
  if (rotationLaeuft) {
    log('CONTEXT-ROTATION uebersprungen — es laeuft bereits eine (fromCrash=%s)', fromCrash)
    if (fromCrash) rotationNachholen = true
    return
  }
  rotationLaeuft = true
  log('CONTEXT-ROTATION — saving memory and restarting (fromCrash=%s)', fromCrash)
  // Reset Auto-Handoff-Hinweis-Flag, damit er nach Respawn wieder feuert
  handoffWarningSent = false

  try {
    // Ask agent to save — but only if Claude process is still alive.
    // When called from the exit handler, the process is already gone
    // and wakeAgent would hang/fail and abort the whole rotation.
    if (!fromCrash && processAlive && !agentBusy) {
      await wakeAgent(
        `CONTEXT-RESET STEHT BEVOR. Dein Kontext ist voll. Du wirst gleich neu gestartet.

PFLICHT-AKTION JETZT:
1. Sichere deinen kompletten Wissensstand in MEMORY.md
   - Was hast du in dieser Session gelernt?
   - Welche Diskussionen laufen gerade?
   - Was sind offene Punkte / TODOs?
2. Update deinen SKILL.md falls noetig
3. Antworte mit MEMORY_SAVED wenn fertig

Alles was du NICHT speicherst geht verloren.`,
      )
    }

    // Stop current process (no-op if already dead)
    if (processAlive) {
      stoppeFuerRotation = true
      try {
        await processManager.stop(AGENT_NAME)
      } finally {
        stoppeFuerRotation = false
      }
    }
    processAlive = false

    // Reset token counters (keep message watermarks!)
    totalInputTokens = 0
    totalOutputTokens = 0
    cumulativeOutputTokens = 0

    // System-Prompt erneut holen. Schlaegt das fehl, wird der zuletzt benutzte
    // Text wiederverwendet — siehe letzterSystemPrompt. Ohne diesen Rueckfall
    // wuerde eine kurze Stoerung der Datenquelle einen laufenden Spezialisten
    // beim naechsten Context-Reset in einen Agenten ohne Wissen verwandeln.
    let systemPrompt: string
    try {
      systemPrompt = await holeSystemPromptGeprueft()
    } catch (err) {
      if (!letzterSystemPrompt) throw err
      log(
        'ROTATION: System-Prompt konnte nicht geholt werden (%s) — ich nehme den zuletzt benutzten ' +
          '(%d Zeichen). Der Agent friert damit auf dem alten Stand ein, statt ohne Prompt zu starten.',
        err instanceof Error ? err.message : String(err),
        letzterSystemPrompt.length,
      )
      systemPrompt = letzterSystemPrompt
    }
    await startAgentProcess(systemPrompt)

    // Onboarding: tell agent to load its memory
    const onboardingPrompt = `${baueWerkzeugHinweisKurz()}

Du wurdest nach einem Context-Reset neu gestartet.

ERSTE AKTION: Lies deine gesicherten Daten:
1. SKILL.md — dein Praxis-Wissen
2. MEMORY.md — dein letzter Wissensstand vor dem Reset

Danach: Check Channels und Inbox fuer neue Nachrichten — channel(action: "feed", preview: true, limit: 5), Volltext nur der Nachricht, die dich betrifft (channel(feed, since_id: <id-1>, limit: 1)).`

    await wakeAgent(process.env.SYNAPSE_AGENT_TOKEN
      ? 'Melde dich mit dem Token bei Synapse an: chat(action: "anmelden").'
      : onboardingPrompt)
    log('Context rotation completed successfully')
  } catch (err) {
    log('Context rotation failed: %s', err)
  } finally {
    rotationLaeuft = false
    if (rotationNachholen) {
      rotationNachholen = false
      if (!processAlive && KEEP_ALIVE && !shuttingDown) {
        log('Crash waehrend der Rotation — hole die Rotation jetzt nach')
        void rotateAgent(true)
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Part 4: Crash Handling & Cleanup
// ---------------------------------------------------------------------------

function setupProcessManagerEvents() {
  processManager.on('exit', (agentName: string, code: number | null, signal: string | null) => {
    if (agentName !== AGENT_NAME) return
    log('Claude CLI process exited (code: %s, signal: %s)', code, signal)
    processAlive = false
    agentBusy = false

    // Von der Rotation selbst beendet: kein Crash, kein Status 'crashed',
    // keine zweite Rotation und kein Eintrag in die Crash-Rate.
    if (stoppeFuerRotation) {
      log('Prozessende durch laufende Rotation — kein Crash')
      return
    }

    // P22-T66: vor dem ersten Ereignis kurz nach dem Start gestorben = Startfehler, nicht Crash-Rotation (die startet
    // dieselbe CLI mit denselben Argumenten nur erneut in den Fehler).
    if (!shuttingDown && !cliHatGeantwortet && Date.now() - cliGestartetUm < STARTFEHLER_FENSTER_MS) {
      void beendeWegenStartfehler(`CLI beendet sich beim Start (code: ${code}, signal: ${signal})${letzteCliMeldung ? ': ' + letzteCliMeldung : ''}`)
      return
    }

    broadcastNotification('agent_error', {
      error: `Agent process exited (code: ${code}, signal: ${signal})`,
    })

    void updateSpecialist(PROJECT_PATH, AGENT_NAME, {
      status: 'crashed',
      lastActivity: new Date().toISOString(),
    } as Partial<SpecialistStatus>).catch(() => {})
    // PG: status='crashed' sofort setzen (fire-and-forget, non-fatal)
    if (PROJECT_NAME) void updateStatusPg('crashed')

    // If not shutting down, this is a crash
    if (!shuttingDown) {
      if (KEEP_ALIVE) {
        // Auto-Respawn: Wrapper bleibt am Leben, startet neue Claude-Instanz.
        // fromCrash=true → ueberspringt wakeAgent() weil Inner-Claude bereits tot ist.
        log('Agent process crashed — KEEP_ALIVE aktiv, starte Rotation...')
        const now = Date.now();
        crashTimestamps = crashTimestamps.filter(t => now - t < 60000);
        crashTimestamps.push(now);

        // User 14.12.2026 (Kontingent): Antigravity kostet je Neustart den vollen Startprompt aus dem Pro-Kontingent. Dort kein
        // Auto-Respawn nach einem Crash: Wrapper endet nach dem ersten, Grund steht im Log (agy_acp_*). Andere Provider wie bisher (3/60 s).
        const crashGrenze = resolveModel(AGENT_MODEL)?.provider === 'antigravity' ? 1 : 3
        if (crashTimestamps.length >= crashGrenze) {
          log('Kritische Crash-Rate — Abbruch nach %d Crash(es) innerhalb 60s', crashGrenze);
          void cleanup().then(() => process.exit(1));
          return;
        }
        void rotateAgent(true).catch((err) => {
          log('Auto-Respawn fehlgeschlagen: %s — Wrapper beendet sich', err)
          void cleanup().then(() => process.exit(1))
        })
      } else {
        log('Agent process crashed — wrapper will exit')
        void cleanup().then(() => process.exit(1))
      }
    }
  })

  processManager.on('kontingent', (agentName: string, info: Record<string, unknown> | undefined) => {
    if (agentName !== AGENT_NAME) return
    void meldeKontingent(info)
  })

  // P30-T9: abgelehnte Anfrage an die API melden (Koordinator-Impuls, Aufgabe blockieren). Kein Modellsprung.
  processManager.on('ablehnung', (agentName: string, info: { grund?: string; anfrage?: string }) => {
    if (agentName !== AGENT_NAME) return
    void meldeAblehnung(info)
  })

  processManager.on('modell-startfehler', (agentName: string, grund: string) => {
    if (agentName === AGENT_NAME) void beendeWegenStartfehler(grund)
  })

  processManager.on('error', (agentName: string, err: Error) => {
    if (agentName !== AGENT_NAME) return
    log('Claude CLI process error: %s', err.message)
    processAlive = false
    agentBusy = false

    broadcastNotification('agent_error', {
      error: `Agent process error: ${err.message}`,
    })

    void updateSpecialist(PROJECT_PATH, AGENT_NAME, {
      status: 'crashed',
      lastActivity: new Date().toISOString(),
    } as Partial<SpecialistStatus>).catch(() => {})
    // PG: status='crashed' sofort setzen (fire-and-forget, non-fatal)
    if (PROJECT_NAME) void updateStatusPg('crashed')
    // P22-T66: der Prozess liess sich gar nicht starten (ENOENT/EACCES). Ohne Ende blieb der Wrapper als Leiche stehen,
    // und jeder neue Spawn derselben Identitaet startete einen weiteren daneben.
    if (!shuttingDown) void beendeWegenStartfehler(`CLI-Prozess nicht startbar: ${err.message}`)
  })

  processManager.on('stderr', (_agentName: string, data: string) => {
    // Forward stderr output for debugging (write to wrapper's stderr)
    if (data.trim()) {
      log('CLI stderr: %s', data.trim())
      letzteCliMeldung = (data.trim().split('\n').pop() ?? '').slice(0, 300)
    }
  })

  // P22-T194: Sitzungsbindung vor Mod-session.start, auch vor dem ersten Prompt.
  processManager.on('sitzung-start', (name: string, sitzung: string) => {
    if (name === AGENT_NAME) cacheAnmeldung?.begin(sitzung, Date.now())
  })
  // P22-T194: passive stream metadata bleibt zusaetzliche Quelle; Zustellung beim Daemon.
  processManager.on('turn-beginn', (name: string, sitzung: string, at: number) => {
    if (name === AGENT_NAME) cacheAnmeldung?.begin(sitzung, at)
  })
  processManager.on('cli-stream', (name: string, event: unknown, sitzung: string, at: number) => {
    if (name !== AGENT_NAME || !cacheAnmeldung || transport.art !== 'api') return
    const m = cacheAnmeldung.event(event, sitzung, at)
    if (m && CACHE_WAECHTER_START) void sendeCacheMetadaten(m)
  })

  // Activity-Events: ProcessManager meldet jeden Stream-Event (assistant, user, etc.)
  processManager.on('activity', (agentName: string, _eventType: string, eventCount: number) => {
    if (agentName !== AGENT_NAME) return
    lastEventTs = Date.now()
    lastEventCount = eventCount
    cliHatGeantwortet = true
  })
}

/** P22-T66: Startfehler der CLI - Grund ablegen (Spawn/Wake melden ihn weiter) und den Wrapper beenden. */
async function beendeWegenStartfehler(grund: string): Promise<void> {
  if (shutdownStarted) return
  shutdownStarted = true
  shuttingDown = true
  log('CLI-Start fehlgeschlagen: %s — Wrapper beendet sich (kein Neustart im Kreis)', grund)
  broadcastNotification('agent_error', { error: `CLI-Start fehlgeschlagen: ${grund}` })
  await merkeStartFehler(PROJECT_PATH, AGENT_NAME, `CLI-Start fehlgeschlagen: ${grund}`)
  processManager.forceStop(AGENT_NAME)
  processAlive = false
  await cleanup()
  process.exit(1)
}

async function cleanup() {
  log('Cleaning up...')
  if (cacheModBruecke) { await cacheModBruecke.stop(); cacheModBruecke = null }

  if (markerTimerId) {
    clearInterval(markerTimerId)
    markerTimerId = null
  }
  // Stop heartbeat (legacy interval und neuer adaptive timeout)
  if (heartbeatTimeoutId) {
    clearTimeout(heartbeatTimeoutId)
    heartbeatTimeoutId = null
  }
  // Live-Kanal schliessen (LISTEN-Verbindung bzw. SSE-Strom)
  try { await transport.beendeLiveKanal() } catch { /* ignore */ }
  if (heartbeatIntervalId) {
    clearInterval(heartbeatIntervalId)
    heartbeatIntervalId = null
  }

  // Close all socket clients
  for (const client of connectedClients) {
    try {
      client.destroy()
    } catch {
      // ignore
    }
  }
  connectedClients.clear()

  // Close socket server
  if (socketServer) {
    socketServer.close()
    socketServer = null
  }

  // Remove socket file
  try {
    if (existsSync(SOCKET_PATH)) {
      unlinkSync(SOCKET_PATH)
    }
  } catch {
    // ignore
  }

  // Update status: status.json (Backward-Compat)
  try {
    await updateSpecialist(PROJECT_PATH, AGENT_NAME, {
      status: 'stopped',
      lastActivity: new Date().toISOString(),
    } as Partial<SpecialistStatus>)
  } catch {
    // ignore
  }
  // PG: status='stopped' setzen (non-fatal)
  if (PROJECT_NAME) {
    try { await updateStatusPg('stopped') } catch { /* ignore */ }
  }
  // 90s-Timer stoppen
  if (pgWriteTimerId) {
    clearInterval(pgWriteTimerId)
    pgWriteTimerId = null
  }

  log('Cleanup complete')
}

async function gracefulShutdown(reason: string) {
  if (shutdownStarted) return
  shutdownStarted = true
  shuttingDown = true
  if (!stopDeadline) stopDeadline = setTimeout(() => {
    processManager.forceStop(AGENT_NAME)
    process.exit(1)
  }, STOP_FRIST_MS)
  log('Graceful shutdown initiated (reason: %s)', reason)

  // Stop agent process
  if (processAlive) {
    try {
      await processManager.stop(AGENT_NAME)
    } catch {
      // ignore
    }
    processAlive = false
  }

  await cleanup()
  if (stopDeadline) clearTimeout(stopDeadline)
  process.exit(0)
}

function setupSignalHandlers() {
  process.on('SIGTERM', () => void handleStop())
  process.on('SIGINT', () => void handleStop())
  process.on('SIGUSR2', () => void handleStop(undefined, { ohneSicherung: true }))

  process.on('uncaughtException', (err) => {
    log('Uncaught exception: %s', err.message)
    void gracefulShutdown('uncaughtException')
  })

  process.on('unhandledRejection', (reason) => {
    log('Unhandled rejection: %s', reason)
    // Don't exit for unhandled rejections, just log
  })
}

// ---------------------------------------------------------------------------
// Part 5: Initialize message watermarks from DB
// ---------------------------------------------------------------------------

async function initializeWatermarks() {
  try {
    const stand = await transport.leseWasserstaende()
    lastChannelMsgId = stand.channel
    lastInboxMsgId = stand.inbox

    log('Watermarks initialized (channel: %d, inbox: %d)', lastChannelMsgId, lastInboxMsgId)
  } catch (err) {
    log('Warning: Could not initialize watermarks from DB: %s', err)
    // Start from 0 — will pick up all messages, which is ok for a fresh start
  }
}

// ---------------------------------------------------------------------------
// Part 6: Startup
// ---------------------------------------------------------------------------

function validateEnv() {
  const required = [
    'SYNAPSE_AGENT_NAME',
    'SYNAPSE_AGENT_MODEL',
    'SYNAPSE_PROJECT_PATH',
    'SYNAPSE_SOCKET_PATH',
  ]
  // Der Pfad zur Prompt-Datei ist nur im Vorgabe-Weg Pflicht. Im api-Weg gibt es
  // die Datei nicht mehr — sie zu verlangen wuerde genau den Fall verbieten, um
  // den es geht: einen Wrapper ohne das Verzeichnis des Daemons.
  if (gewaehlteWissensQuelle() === 'datei') required.push('SYNAPSE_SYSTEM_PROMPT_FILE')
  const missing = required.filter((key) => !process.env[key])
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`)
  }
}

async function main() {
  setzeDbProzess('wrapper')
  validateEnv()

  log('Starting wrapper...')
  log('  Agent: %s', AGENT_NAME)
  log('  Model: %s', AGENT_MODEL)
  log('  Effort: %s', AGENT_EFFORT ?? '(Standard des Modells)')
  log('  Project: %s', PROJECT_PATH)
  log('  Socket: %s', SOCKET_PATH)
  log('  Poll interval: %dms', POLL_INTERVAL)
  log('  Keep alive: %s', KEEP_ALIVE)
  log('  Transport: %s (SYNAPSE_WRAPPER_TRANSPORT=%s)', transport.art, process.env.SYNAPSE_WRAPPER_TRANSPORT ?? '<nicht gesetzt, Vorgabe pg>')
  log('  Wissensquelle: %s (SYNAPSE_WISSEN_QUELLE=%s)', wissen.art, process.env.SYNAPSE_WISSEN_QUELLE ?? '<nicht gesetzt, Vorgabe datei>')
  log('  PID: %d', process.pid)

  // 1. Setup signal handlers early
  setupSignalHandlers()

  // 1b. Modell-Registry aus der DB laden (einmal; bei Fehler/Timeout bleibt
  //     STATIC_FALLBACK mit Log). Danach rechnen Ceiling und Korridor mit
  //     denselben Werten wie der Respawn-Check in core.
  // P22-T66: ohne Datenbank (Transport api, z. B. im Runtime-Container) die Registry ueber die API lesen; sonst versucht
  //          loadFromDb eine lokale PG und rechnet mit STATIC_FALLBACK.
  if (transport.art === 'api') {
    const quelle = modellQuelleUeberApi()
    if (quelle) setzeModellQuelle(quelle)
  }
  await loadFromDb()
  log('  Korridor: %j', kontextSchwellen(AGENT_MODEL))

  // 2. System-Prompt holen (Datei oder API — siehe Wissensschicht)
  const systemPrompt = await holeSystemPromptGeprueft()

  // 3. Setup ProcessManager event handlers
  setupProcessManagerEvents()

  // 4. Start Claude CLI subprocess
  await startAgentProcess(systemPrompt)

  // 5. Start Unix Socket server
  await startSocketServer()

  // 6. Initialize watermarks from DB
  await initializeWatermarks()

  // 7. Start adaptive heartbeat polling (mit Startup-Delay damit Claude's MCP-Server bereit sind)
  // Iter Heartbeat-Refactor: rekursives setTimeout mit Backoff-Ladder statt fixem setInterval.
  // P7-T13: Marker-Timer sofort (nur existsSync, keine DB/Tokens); unref = haelt den Prozess nicht am Leben.
  markerTimerId = setInterval(() => {
    void pruefeRotationsMarker('timer').catch(err => {
      log('Marker-Timer: Pruefung fehlgeschlagen: %s', err)
    })
  }, MARKER_PRUEF_MS)
  markerTimerId.unref()

  const STARTUP_DELAY_MS = 30_000
  log('Heartbeat startet in %ds (MCP-Server Startup-Delay)', STARTUP_DELAY_MS / 1000)
  setTimeout(() => {
    if (shuttingDown) return
    // Der erste Turn setzt agentBusy synchron, bevor Live-Kanal und Socket-Wakes an den Zug kommen.
    startAufgabeEingereiht = true
    log('Initial Wake: Starte Agent mit Aufgabe')
    wakeAgent(process.env.SYNAPSE_AGENT_TOKEN
      ? 'Melde dich mit dem Token bei Synapse an: chat(action: "anmelden"). Danach arbeite deinen Task ab.'
      : 'Starte jetzt mit deiner Aufgabe. Fuehre zuerst das Onboarding durch, dann arbeite deinen Task ab.')
      .catch((err) => log('Initial Wake fehlgeschlagen: %s', err))

    // Initialize adaptive heartbeat state
    heartbeatState = createHeartbeatState({ agentName: AGENT_NAME })
    // Die Planung selbst steht auf Modul-Ebene (siehe scheduleNextHeartbeat).
    // Sie MUSS von aussen erreichbar sein, sonst baut sich jeder Ausloeser seinen
    // eigenen Ersatz — genau daran ist der Takt bis heute gestorben.
    scheduleNextHeartbeat()
    log('Heartbeat gestartet (adaptive, start: %s)', describeInterval(heartbeatState.currentIntervalMs))
    // Live-Kanal parallel: triggert sofortigen Heartbeat bei einem Ereignis.
    // Faellt er aus, bleibt der Poll-Takt das Fundament.
    void verbindeLiveKanal()

  }, STARTUP_DELAY_MS)

  // 8. Update status file: running (Backward-Compat status.json)
  await updateSpecialist(PROJECT_PATH, AGENT_NAME, {
    status: 'running',
    model: AGENT_MODEL,
    wrapperPid: process.pid,
    socket: SOCKET_PATH,
    tokens: { input: 0, output: 0, percent: 0 },
    contextCeiling: kontextStatuswerte().fenster ?? 0,
    lastActivity: lastActivityTs,
  } as Partial<SpecialistStatus>)

  // 9. Zugriffsschicht anmelden (pg: Schema sicherstellen, api: registrieren)
  if (PROJECT_NAME) {
    try {
      await transport.starte()
      log('Zugriffsschicht bereit (%s)', transport.art)
    } catch (err) {
      log('Zugriffsschicht-Start fehlgeschlagen (non-fatal, Datenquelle evtl. nicht erreichbar): %s', err)
    }
  }

  // 10. Channel-Cache initialisieren (fuer vollstaendigen PG-Status-Row)
  await initCachedChannels()

  // 11. Initiale PG-Zeile schreiben (status='running', tokens=0)
  if (PROJECT_NAME) {
    try {
      const spawnModelEntry = resolveModel(AGENT_MODEL)
      await transport.schreibeStatus({
        agentName: AGENT_NAME,
        project: PROJECT_NAME,
        wrapperPid: process.pid,
        // P7-T32: echte PID (der Prozess laeuft hier meist schon) oder NULL — und die tote PID der
        // alten Session in PG ausdruecklich ueberschreiben (COALESCE haette sie behalten). Nie 0.
        innerPid: processManager.getStatus().get(agentLaufSchluessel(AGENT_NAME))?.pid ?? null,
        innerPidZuruecksetzen: true,
        socketPath: SOCKET_PATH,
        model: AGENT_MODEL,
        modelFullId: spawnModelEntry?.fullId ?? null,
        provider: spawnModelEntry?.provider ?? null,
        status: 'running',
        busy: false,
        tokensInput: 0,
        tokensOutput: 0,
        tokensPercent: 0,
        contextCeiling: getContextCeiling(),
        connectedMcp: false,
        channels: cachedChannels,
        currentTask: null,
      })
      lastPgWriteTs = Date.now()
      pgStatusInitialisiert = true
      log('PG-Status-Zeile initialisiert (running)')
    } catch (err) {
      log('Initiale PG-Status-Zeile fehlgeschlagen (non-fatal): %s', err)
    }
  }

  // 12. 90s min-write-interval Timer (unabhaengig vom adaptiven Heartbeat-Ladder)
  // Sichert last_activity auch wenn Ladder auf 60min steht (Idle-Agent).
  if (PROJECT_NAME) {
    pgWriteTimerId = setInterval(() => {
      void (async () => {
        // P7-T32: waehrend eines langen Turns (z. B. Initial-Wake) laufen weder wakeAgent-Ende noch Heartbeat-Sync;
        // ohne das steht tokens 0, obwohl die JSONL schon Werte hat. Non-fatal.
        if (agentBusy) {
          try { await syncTokensFromHistory() } catch { /* Tokens bleiben beim letzten Stand */ }
        }
        await updateStatusPg()
      })()
    }, WRAPPER_STATUS_PG_WRITE_INTERVAL_MS)
  }

  log('Wrapper fully started and ready')
}

main().catch((err) => {
  log('Fatal: %s', err)
  // P22-T66: Grund fuer Spawn/Wake ablegen (z. B. "Projektordner fehlt"), dann wie bisher beenden.
  void merkeStartFehler(PROJECT_PATH, AGENT_NAME, `Wrapper-Start fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`)
    .then(() => cleanup())
    .then(() => process.exit(1))
})
