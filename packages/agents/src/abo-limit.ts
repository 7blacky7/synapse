/** Erkennt die belegte Abokontingent-Meldung von Antigravity mit relativer Resetzeit. */
export function agyAboLimitReset(text: unknown, jetzt = Date.now()): number | null {
  if (typeof text !== 'string') return null
  const meldung = text.trim().replace(/^⚠\uFE0F?\s*/, '')
  if (!/^Individual quota reached\b/i.test(meldung)) return null
  const rest = /\bResets in\b\s*((?:\d+\s*[hms]\s*)+)[.!]?\s*$/i.exec(meldung)?.[1]
  if (!rest) return null
  let sekunden = 0
  for (const [, anzahl, einheit] of rest.matchAll(/(\d+)\s*([hms])/gi)) {
    const e = einheit.toLowerCase()
    sekunden += Number(anzahl) * (e === 'h' ? 3600 : e === 'm' ? 60 : 1)
  }
  return sekunden > 0 && sekunden <= 31 * 86400 ? jetzt + sekunden * 1000 : null
}

/** Erkennt belegte Codex-Abo-Sperren und liefert die Resetzeit in Unix-Sekunden. */
export function codexAboLimit(text: string, jetzt = Date.now()): { resetsAt: number | null } | null {
  if (!/^(?:You['’]ve hit your usage limit\b|Usage limit reached\b|usage_limit_reached\b)/i.test(text.trim())) return null
  const rel = /try again in ([^.]+)/i.exec(text)
  if (rel) {
    const faktor: Record<string, number> = { day: 86400, hour: 3600, minute: 60, min: 60, second: 1, sec: 1 }
    let sek = 0
    for (const [, menge, einheit] of rel[1].matchAll(/(\d+)\s*(day|hour|minute|min|second|sec)s?/gi)) {
      sek += Number(menge) * faktor[einheit.toLowerCase()]
    }
    return { resetsAt: sek > 0 && sek <= 31 * 86400 ? Math.round(jetzt / 1000) + sek : null }
  }
  const zeit = /try again at ([^.]+)\.?$/i.exec(text)?.[1]?.replace(/\b(\d+)(?:st|nd|rd|th)\b/gi, '$1')
  const ms = zeit ? Date.parse(zeit) : NaN
  return { resetsAt: ms > jetzt && ms <= jetzt + 31 * 86400_000 ? Math.round(ms / 1000) : null }
}

/** Text-Rückfall für ältere Claude-Code-CLIs neben dem strukturierten rate_limit_event. */
export function claudeAboLimit(text: string, jetzt = Date.now()): { resetsAt: number | null } | null {
  const alt = /^(?:Claude AI )?usage limit reached(?:\|(\d{9,13}))?$/i.exec(text.trim())
  if (alt) return { resetsAt: alt[1] ? Number(alt[1]) : null }
  const neu = /^You've hit your (?:session )?limit\s*·\s*resets\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*\(([\w/+.-]+)\)$/i.exec(text.trim())
  if (!neu) return null
  const [, stunde, minute, meridiem, zeitzone] = neu
  const zielStunde = Number(stunde) % 12 + (meridiem.toLowerCase() === 'pm' ? 12 : 0)
  const zielMinute = Number(minute ?? 0)
  if (Number(stunde) < 1 || Number(stunde) > 12 || zielMinute > 59) return { resetsAt: null }
  try {
    const uhr = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zeitzone })
    const ziel = String(zielStunde).padStart(2, '0') + ':' + String(zielMinute).padStart(2, '0')
    const start = Math.ceil(jetzt / 60000) * 60000
    for (let t = start; t <= start + 26 * 3600000; t += 60000) {
      if (uhr.format(t) === ziel) return { resetsAt: t }
    }
  } catch { /* unbekannte Zeitzone bleibt im Kontingent-Debug sichtbar */ }
  return { resetsAt: null }
}
