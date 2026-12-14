/**
 * P29-T20 (Koordinator 14.12.2026, ahorn 4044): Stand von runtime_synapse_mods vor jedem CLI-Start frisch uebernehmen.
 * Aus wrapper.ts herausgeloest, damit er ohne Wrapper-Seiteneffekte testbar ist (Test runtime-mod-stand-frisch-p29-t20).
 * lese = transport.leseCacheModFreigabe (GET /cache-waechter, Feld runtime_synapse_mods = voller RuntimeModStand aus PG).
 * Nur API-Transport und verwaltetes Image (SYNAPSE_RUNTIME_MOD_POLICY=1). Ein Lesefehler oder eine unbrauchbare Antwort
 * laesst den bisherigen Stand stehen; der Aufrufer startet die CLI in jedem Fall weiter.
 */
export type FrischErgebnis = 'nicht_zustaendig' | 'gesetzt' | 'unbrauchbar' | 'fehler'

export async function uebernimmFrischenRuntimeModStand(o: {
  env: Record<string, string | undefined>
  apiTransport: boolean
  lese?: () => Promise<{ [key: string]: unknown }>
  log?: (s: string) => void
}): Promise<FrischErgebnis> {
  if (!o.apiTransport || o.env.SYNAPSE_RUNTIME_MOD_POLICY !== '1' || !o.lese) return 'nicht_zustaendig'
  try {
    const s = (await o.lese()).runtime_synapse_mods as { aktiv?: unknown } | null | undefined
    if (!s || typeof s !== 'object' || typeof s.aktiv !== 'boolean') {
      o.log?.('runtime-mods: Antwort ohne gueltigen Stand, bisheriger Stand bleibt')
      return 'unbrauchbar'
    }
    o.env.SYNAPSE_RUNTIME_SYNAPSE_MODS_STAND = JSON.stringify(s)
    o.log?.('runtime-mods: Startstand frisch gelesen (aktiv=' + s.aktiv + ')')
    return 'gesetzt'
  } catch (err) {
    o.log?.('runtime-mods: Startstand nicht lesbar, bisheriger Stand bleibt: ' + ((err as Error)?.message ?? String(err)))
    return 'fehler'
  }
}
