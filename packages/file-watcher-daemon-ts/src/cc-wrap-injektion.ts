/**
 * Thought 920bf1b2 (User 12.12.2026) / Entscheidung 14.12.2026: cc-send ueber den Synapse-Server. Der Daemon des Rechners der Ziel-Sitzung
 * schreibt die Nachricht direkt in den Socket der cc-wrap-Sitzung, ohne das Skript cc-send. Vertrag des Wrappers (cc-wrap.py):
 * eine JSON-Zeile {"text": "...", "submit": true} auf /tmp/cc-inject-<WRAPPER_PID>.sock (Linux/macOS). Windows (Named Pipe) folgt.
 * Wirft nie. grund: ok | socket_fehlt | verbindung_fehler | zeitlimit | pid_ungueltig.
 */
import { connect } from 'node:net'
import { existsSync } from 'node:fs'

export function ccWrapSocketPfad(pid: number): string { return '/tmp/cc-inject-' + pid + '.sock' }

/** User 14.12.2026: im cc-send-Weg EINE Kopfzeile statt des langen Mod-Kopfs. Rein. */
export function kurzText(z: { weg?: string; message_id?: number | string; channel?: string | null; event_typ?: string | null;
  absender?: { agent_id?: string | null } | null; inhalt?: string | null }): string {
  const von = z.absender?.agent_id || 'unbekannt'
  const id = (z.weg ?? '?') + ':' + (z.message_id ?? '?')
  const art = z.weg === 'channel' ? 'Channel #' + (z.channel ?? '?') + ' von ' + von
    : z.weg === 'event' ? 'Event ' + (z.event_typ ?? '') + ' von ' + von
    : 'PN von ' + von
  return '[synapse] ' + art + ' (' + id + '): ' + String(z.inhalt ?? '').trim()
}

export function injiziereCcWrap(pid: number, text: string, zeitMs = 5_000): Promise<{ ok: boolean; grund: string; meldung: string }> {
  if (!Number.isSafeInteger(pid) || pid <= 1) return Promise.resolve({ ok: false, grund: 'pid_ungueltig', meldung: '' })
  if (process.platform === 'win32') return Promise.resolve({ ok: false, grund: 'socket_fehlt', meldung: 'Windows: Named Pipe noch nicht' })
  const pfad = ccWrapSocketPfad(pid)
  if (!existsSync(pfad)) return Promise.resolve({ ok: false, grund: 'socket_fehlt', meldung: pfad })
  return new Promise((resolve) => {
    let fertig = false
    const ende = (ok: boolean, grund: string, meldung = '') => { if (fertig) return; fertig = true; clearTimeout(t); s.destroy(); resolve({ ok, grund, meldung }) }
    const s = connect(pfad)
    const t = setTimeout(() => ende(false, 'zeitlimit', pfad), zeitMs)
    s.on('error', (e: Error) => ende(false, 'verbindung_fehler', e.message.slice(0, 200)))
    s.on('connect', () => { s.end(JSON.stringify({ text, submit: true }) + '\n', () => ende(true, 'ok', pfad)) })
  })
}
