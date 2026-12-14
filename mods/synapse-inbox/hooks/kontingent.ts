/**
 * P29-T17 Teil D4 (Koordinator 14.12.2026, Thought c09e399e): die Container-Mod meldet das Claude-Kontingent, NUR ZAHLEN.
 * Quelle: session.measure (feuert nach jedem Turn der Hauptschleife und wenn ein Rate-Limit-Fenster um einen ganzen Punkt wandert) mit rateLimits = $.session.usage().rateLimits
 * (kind five_hour | seven_day | spend_limit, percentUsed 0-100, resetsAt ISO) - das, was die letzte API-Antwort gemeldet hat; leer ausserhalb eines Abos und vor der ersten Antwort.
 * Weg: wie die Cache-Telemetrie ueber die Wrapper-Bruecke (Unix-Socket SYNAPSE_CACHE_MOD_SOCKET, nur im Container-Modus). Die Mod traegt KEINE Ausweise oder Geheimnisse;
 * GET /kontingent?sitzung=... liefert Freigabe (Schalter) und generation (Lauf), POST /kontingent sendet { sitzung, generation, messung: { gemessen_ms, fenster: [{ kind, prozent, reset_am }] } }.
 * Gemeldet wird NUR kind five_hour und seven_day (spend_limit ist eine Gateway-Schaetzung, kein Abo-Kontingent) und nur diese Felder: keine Konto-ID, kein Token, keine weiteren Schluessel.
 * Drosselung: hoechstens ein Versuch je 30 s; unveraenderte Werte werden je Lauf nicht erneut gesendet. Kein Modellaufruf, keine Wiederholschleife: ein Fehlschlag wartet auf das naechste Ereignis.
 * Ausserhalb des Containers (kein SYNAPSE_CLI_RECHTE=container und keine Runtime-Policy) tut dieses Modul nichts.
 */
import type { EngineInterface } from 'claude-code'

export interface KontingentFenster { kind: 'five_hour' | 'seven_day'; prozent: number; reset_am: string | null }
export interface KontingentMeldung { gemessen_ms: number; fenster: KontingentFenster[] }
interface Limit { kind?: unknown; percentUsed?: unknown; resetsAt?: unknown }

/** So selten wird versucht (Freigabe lesen und senden). */
export const KONTINGENT_MIN_ABSTAND_MS = 30_000

let container = false
let socket: string | null = null
let generation: string | null = null
let letzterVersuchMs = 0
let letzteMeldung: string | null = null
let sendend = false

/** rateLimits der Sitzung -> Meldung. null = nichts Meldbares. Nur five_hour/seven_day, Prozent 0-100 (eine Nachkommastelle), Reset nur als gueltiger ISO-Text. */
export function baueKontingentMeldung(limits: ReadonlyArray<Limit> | null | undefined, jetzt: number): KontingentMeldung | null {
  if (!Array.isArray(limits)) return null
  const fenster: KontingentFenster[] = []
  for (const l of limits.slice(0, 8)) {
    if (!l || typeof l !== 'object') continue
    const kind = l.kind
    if (kind !== 'five_hour' && kind !== 'seven_day') continue
    if (fenster.some((f) => f.kind === kind)) continue
    const p = l.percentUsed
    if (typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 100) continue
    const r = l.resetsAt
    fenster.push({ kind, prozent: Math.round(p * 10) / 10, reset_am: typeof r === 'string' && r.length <= 40 && Number.isFinite(Date.parse(r)) ? r : null })
  }
  return fenster.length ? { gemessen_ms: Math.floor(jetzt), fenster } : null
}

/** In session.start: Container-Modus und Socket merken, Stand zuruecksetzen. Wirft nie. */
export async function kontingentStart($: EngineInterface): Promise<void> {
  container = false; socket = null; generation = null; letzterVersuchMs = 0; letzteMeldung = null; sendend = false
  try {
    container = (await $.env.get('SYNAPSE_CLI_RECHTE')) === 'container' || (await $.env.get('SYNAPSE_RUNTIME_MOD_POLICY')) === '1'
    socket = container ? ((await $.env.get('SYNAPSE_CACHE_MOD_SOCKET')) ?? null) : null
  } catch { container = false; socket = null }
}

async function freigabe($: EngineInterface): Promise<boolean> {
  if (!socket) return false
  try {
    const r = await $.http.fetch('http://localhost/kontingent?sitzung=' + encodeURIComponent(await $.session.id()), { socketPath: socket })
    if (!r.ok) return false
    const j = JSON.parse(r.text) as { aktiv?: unknown; generation?: unknown }
    if (j.aktiv !== true || typeof j.generation !== 'string' || !j.generation) return false
    // Neuer Lauf: bereits Gemeldetes gilt dort nicht.
    if (j.generation !== generation) { generation = j.generation; letzteMeldung = null }
    return true
  } catch { return false }
}

/** In session.measure (changed rateLimits): meldet, wenn der Container-Modus gilt, die Freigabe da ist und sich etwas geaendert hat. Wirft nie, wartet auf nichts. */
export async function kontingentMelden($: EngineInterface, limits: ReadonlyArray<Limit> | null | undefined): Promise<void> {
  if (!container || !socket || sendend) return
  try {
    const jetzt = await $.clock.now()
    const m = baueKontingentMeldung(limits, jetzt)
    if (!m) return
    if (jetzt - letzterVersuchMs < KONTINGENT_MIN_ABSTAND_MS) return
    sendend = true
    letzterVersuchMs = jetzt
    if (!(await freigabe($))) return
    const schluessel = JSON.stringify(m.fenster)
    if (schluessel === letzteMeldung) return
    const r = await $.http.fetch('http://localhost/kontingent', {
      method: 'POST', headers: { 'content-type': 'application/json' }, socketPath: socket,
      body: JSON.stringify({ sitzung: await $.session.id(), generation, messung: m }),
    })
    if (r.ok) letzteMeldung = schluessel
  } catch { /* naechstes Ereignis */ } finally { sendend = false }
}
