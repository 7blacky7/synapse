import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { werkzeugErgebnis } from '@synapse/core'

export interface RuntimePids {
  current: number
  max: number | 'max'
  quelle: 'cgroup-v1' | 'cgroup-v2'
  begrenzung?: 'eigene_cgroup' | 'uebergeordnete_cgroup'
  sichtbare_ebenen?: number
}

const START_RESERVE = 32
// Der Wrapper startet seinen ersten Modellturn erst nach dem MCP-Startfenster.
const RESERVIERUNG_MS = 120_000
const PID_RESERVIERUNGEN = '/tmp/synapse-runtime-pid-reservierungen'

function zahl(text: string): number | null {
  const wert = Number(text)
  return /^[0-9]+$/.test(text) && Number.isSafeInteger(wert) ? wert : null
}

/** Nur zur Klassifikation nutzen, nie den Originaltext der CLI weitergeben. */
export function istRuntimeForkFehler(error: { code?: unknown; message?: unknown }, stderr: string): boolean {
  return error.code === 'EAGAIN' || /resource temporarily unavailable|cannot fork|can't fork|fork system call failed|uv_thread_create/i
    .test((typeof error.message === 'string' ? error.message : '') + '\n' + stderr)
}

export function runtimePidsErschoepft(pids: RuntimePids | null): Record<string, unknown> {
  const belegung = pids ? ` (${pids.current}/${pids.max} belegt)` : ''
  return { success: false, error: 'runtime_pids_erschoepft',
    message: 'Runtime-Start abgelehnt: keine PID-/Threadplätze verfügbar' + belegung + '.', debug: { pids } }
}

async function lesePidsPaar(pfad: string, quelle: RuntimePids['quelle']): Promise<RuntimePids | null> {
  const [aktuell, grenze] = await Promise.all(['pids.current', 'pids.max'].map(datei =>
    readFile(join(pfad, datei), 'utf8').then((s: string) => s.trim()).catch(() => '')))
  const current = zahl(aktuell)
  const max = grenze === 'max' ? grenze : zahl(grenze)
  return current !== null && max !== null ? { current, max, quelle } : null
}

function freieTasks(pids: RuntimePids): number {
  return pids.max === 'max' ? Infinity : pids.max - pids.current
}

async function leseBegrenzendePids(eigene: RuntimePids | null, quelle: RuntimePids['quelle'], basis: string,
  pfadteile: string[]): Promise<RuntimePids | null> {
  const vorfahren = await Promise.all(pfadteile.map((_, i) => lesePidsPaar(join(basis, ...pfadteile.slice(0, i)), quelle)))
  let begrenzung = eigene
  let sichtbareEbenen = eigene ? 1 : 0
  for (const stand of vorfahren) {
    if (!stand) continue
    sichtbareEbenen++
    if (!begrenzung || freieTasks(stand) < freieTasks(begrenzung)) begrenzung = stand
  }
  return begrenzung ? { ...begrenzung, begrenzung: begrenzung === eigene ? 'eigene_cgroup' : 'uebergeordnete_cgroup',
    sichtbare_ebenen: sichtbareEbenen } : null
}

/** cgroup v2 sowie der pids-Controller unter cgroup v1. Keine zusätzlichen Prozesse starten. */
export async function leseRuntimePids(proc = '/proc/self/cgroup', wurzel = '/sys/fs/cgroup', hierarchie = false): Promise<RuntimePids | null> {
  const cgroups = (await readFile(proc, 'utf8').catch(() => '')).trim().split('\n')
  for (const zeile of cgroups) {
    const treffer = /^(\d+):([^:]*):(\/[^\n]*)$/.exec(zeile)
    if (!treffer) continue
    const [, id, controller, gruppe] = treffer
    const v2 = id === '0' && controller === ''
    if (!v2 && !controller.split(',').includes('pids')) continue
    const pfadteile = gruppe.split('/').filter(Boolean)
    if (pfadteile.includes('..')) continue
    const basis = v2 ? wurzel : join(wurzel, 'pids')
    const quelle = v2 ? 'cgroup-v2' : 'cgroup-v1'
    const eigene = await lesePidsPaar(join(basis, ...pfadteile), quelle)
    if (hierarchie) {
      const begrenzung = await leseBegrenzendePids(eigene, quelle, basis, pfadteile)
      if (begrenzung) return begrenzung
    } else {
      if (eigene) return eigene
      if (pfadteile.length) {
        const wurzelStand = await lesePidsPaar(basis, quelle)
        if (wurzelStand) return wurzelStand
      }
    }
  }
  return null
}

/**
 * Beide Daemons im gemeinsamen CLI-Container nutzen dasselbe private tmpfs-Verzeichnis.
 * Jeder Start veröffentlicht eine eigene Reservierung vor dem Lesen aller Reservierungen.
 * Damit können nicht zwei gleichzeitig prüfende Starts einander beide übersehen.
 */
export async function mitRuntimePidReserve(
  start: () => Promise<Record<string, unknown>>,
  lesePids: () => Promise<RuntimePids | null> = leseRuntimePids,
  ordner = PID_RESERVIERUNGEN,
): Promise<Record<string, unknown>> {
  const unbekannt = { success: false, error: 'runtime_pid_status_unbekannt',
    message: 'Runtime-Start abgelehnt: PID-/Threadbelegung oder Startreserve konnte nicht geprüft werden.' }
  let datei: string | null = null
  let behalten = false
  try {
    let pids: RuntimePids | null
    let reserviert: number
    try {
      await mkdir(ordner, { recursive: true, mode: 0o700 })
      const jetzt = Date.now()
      const name = `${jetzt}-${randomUUID()}`
      const marker = join(ordner, name)
      await writeFile(marker, '', { flag: 'wx', mode: 0o600 })
      datei = marker
      const eintraege: string[] = await readdir(ordner)
      const aktiv = eintraege.filter(e => /^\d{13}-[0-9a-f-]{36}$/.test(e))
      const [neu, alt] = [aktiv.filter(e => jetzt - Number(e.slice(0, 13)) < RESERVIERUNG_MS),
        aktiv.filter(e => jetzt - Number(e.slice(0, 13)) >= RESERVIERUNG_MS)]
      await Promise.all(alt.map(e => unlink(join(ordner, e)).catch(() => {})))
      reserviert = neu.length * START_RESERVE
      pids = await lesePids()
    } catch { return unbekannt }
    if (!pids) return unbekannt
    if (pids.max !== 'max' && pids.current >= pids.max) return runtimePidsErschoepft(pids)
    if (pids.max !== 'max' && pids.current + reserviert > pids.max) {
      return { success: false, error: 'runtime_pid_reserve_fehlt',
        message: `Runtime-Start abgelehnt: ${pids.current}/${pids.max} PID-/Threadplätze belegt, ${reserviert} für anlaufende Starts erforderlich.`,
        debug: { pids, reserviert, reserve_pro_start: START_RESERVE } }
    }
    const ergebnis = await start()
    behalten = pids.max !== 'max' && (werkzeugErgebnis(ergebnis) ?? ergebnis).success !== false
    return ergebnis
  } finally {
    if (datei && !behalten) await unlink(datei).catch(() => {})
  }
}
