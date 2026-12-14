import { expect, test } from 'claude-code/testing'
import { baueKontingentMeldung, kontingentMelden, kontingentStart, KONTINGENT_MIN_ABSTAND_MS } from './kontingent'

// P29-T17 Teil D4: Kontingent-Meldung der Container-Mod gegen einen Fake-$ (Bruecke per http.fetch/socketPath). session.measure laesst sich im Testkit nicht ausloesen,
// darum werden die Funktionen von register.ts (kontingentStart in session.start, kontingentMelden in session.measure changed rateLimits) direkt aufgerufen.
//   claude plugin test mods/synapse-inbox
const JETZT = 1_800_000_000_000
const LIMITS = [
  { kind: 'five_hour', percentUsed: 7.04, resetsAt: '2026-12-14T15:00:00.000Z', accountId: 'acc-1', token: 'sk-geheim' },
  { kind: 'seven_day', percentUsed: 22, resetsAt: '2026-12-19T10:00:00.000Z' },
  { kind: 'spend_limit', percentUsed: 55, resetsAt: '2026-12-31T10:00:00.000Z' },
]
const LIMITS_NEU = [{ kind: 'five_hour', percentUsed: 9, resetsAt: '2026-12-14T15:00:00.000Z' }]

interface Aufruf { methode: string; url: string; socket: string | undefined; body: Record<string, unknown> | null }

function fake(opt: { env?: Record<string, string | undefined>; aktiv?: boolean; generation?: string; postStatus?: number; wirf?: boolean } = {}) {
  const env: Record<string, string | undefined> = { SYNAPSE_CLI_RECHTE: 'container', SYNAPSE_CACHE_MOD_SOCKET: '/run/cache.sock', ...opt.env }
  const aufrufe: Aufruf[] = []
  let jetzt = JETZT
  const z = { aktiv: opt.aktiv ?? true, generation: opt.generation ?? 'lauf-1', postStatus: opt.postStatus ?? 200, wirf: opt.wirf ?? false }
  const $ = {
    env: { get: async (k: string) => env[k] },
    session: { id: async () => 'sitz-1' },
    clock: { now: async () => jetzt },
    http: {
      fetch: async (url: string, init?: { method?: string; body?: string; socketPath?: string }) => {
        if (z.wirf) throw new Error('netz')
        const methode = init?.method ?? 'GET'
        aufrufe.push({ methode, url, socket: init?.socketPath, body: init?.body ? JSON.parse(init.body) as Record<string, unknown> : null })
        if (methode === 'GET') return { status: 200, ok: true, headers: {}, text: JSON.stringify({ success: true, aktiv: z.aktiv, generation: z.generation }) }
        return { status: z.postStatus, ok: z.postStatus < 300, headers: {}, text: '{}' }
      },
    },
  } as never
  return { $, aufrufe, z, weiter: (ms: number) => { jetzt += ms }, methoden: () => aufrufe.map((a) => a.methode) }
}

test('baueKontingentMeldung: nur five_hour/seven_day, gerundet, spend_limit und fremde Schluessel nie', async () => {
  const m = baueKontingentMeldung(LIMITS, JETZT)
  expect(m).toEqual({ gemessen_ms: JETZT, fenster: [
    { kind: 'five_hour', prozent: 7, reset_am: '2026-12-14T15:00:00.000Z' },
    { kind: 'seven_day', prozent: 22, reset_am: '2026-12-19T10:00:00.000Z' },
  ] })
  expect(/acc-1|geheim|token|spend/i.test(JSON.stringify(m))).toBe(false)
  expect(baueKontingentMeldung([{ kind: 'spend_limit', percentUsed: 5 }], JETZT)).toBe(null)
  expect(baueKontingentMeldung([], JETZT)).toBe(null)
  expect(baueKontingentMeldung(undefined, JETZT)).toBe(null)
  expect(baueKontingentMeldung([{ kind: 'five_hour', percentUsed: 101 }, { kind: 'five_hour', percentUsed: -1 }, { kind: 'five_hour', percentUsed: Number.NaN }, { kind: 'five_hour', percentUsed: '5' }], JETZT)).toBe(null)
  expect(baueKontingentMeldung([{ kind: 'five_hour', percentUsed: 5, resetsAt: 'morgen' }], JETZT)?.fenster[0]?.reset_am).toBe(null)
  expect(baueKontingentMeldung([{ kind: 'five_hour', percentUsed: 5 }, { kind: 'five_hour', percentUsed: 80 }], JETZT)?.fenster).toEqual([{ kind: 'five_hour', prozent: 5, reset_am: null }])
})

test('Container-Modus: Freigabe lesen, dann genau die Zahlen senden (Socket, Sitzung, Lauf)', async () => {
  const f = fake()
  await kontingentStart(f.$)
  await kontingentMelden(f.$, LIMITS)
  expect(f.methoden()).toEqual(['GET', 'POST'])
  expect(f.aufrufe[0]?.url).toBe('http://localhost/kontingent?sitzung=sitz-1')
  expect(f.aufrufe.every((a) => a.socket === '/run/cache.sock')).toBe(true)
  const body = f.aufrufe[1]?.body ?? {}
  expect(Object.keys(body).sort()).toEqual(['generation', 'messung', 'sitzung'])
  expect(body.sitzung).toBe('sitz-1')
  expect(body.generation).toBe('lauf-1')
  expect(Object.keys(body.messung as object).sort()).toEqual(['fenster', 'gemessen_ms'])
  expect(((body.messung as { fenster: Array<Record<string, unknown>> }).fenster).map((w) => Object.keys(w).sort().join())).toEqual(['kind,prozent,reset_am', 'kind,prozent,reset_am'])
  expect(/acc-1|geheim|token|spend/i.test(JSON.stringify(body))).toBe(false)
})

test('Drosselung: je 30 s ein Versuch; gleiche Werte nicht erneut; Aenderung wird gesendet', async () => {
  const f = fake()
  await kontingentStart(f.$)
  await kontingentMelden(f.$, LIMITS)
  f.weiter(10_000)
  await kontingentMelden(f.$, LIMITS_NEU)
  expect(f.methoden()).toEqual(['GET', 'POST'])
  f.weiter(KONTINGENT_MIN_ABSTAND_MS)
  await kontingentMelden(f.$, LIMITS)
  expect(f.methoden()).toEqual(['GET', 'POST', 'GET'])
  f.weiter(KONTINGENT_MIN_ABSTAND_MS + 1)
  await kontingentMelden(f.$, LIMITS_NEU)
  expect(f.methoden()).toEqual(['GET', 'POST', 'GET', 'GET', 'POST'])
})

test('neuer Lauf (generation) sendet gleiche Werte erneut', async () => {
  const f = fake()
  await kontingentStart(f.$)
  await kontingentMelden(f.$, LIMITS)
  f.z.generation = 'lauf-2'
  f.weiter(KONTINGENT_MIN_ABSTAND_MS + 1)
  await kontingentMelden(f.$, LIMITS)
  expect(f.methoden()).toEqual(['GET', 'POST', 'GET', 'POST'])
  expect(f.aufrufe[3]?.body?.generation).toBe('lauf-2')
})

test('ohne Container-Modus, ohne Socket, ohne Messung: kein Aufruf', async () => {
  const a = fake({ env: { SYNAPSE_CLI_RECHTE: undefined, SYNAPSE_RUNTIME_MOD_POLICY: undefined } })
  await kontingentStart(a.$); await kontingentMelden(a.$, LIMITS)
  expect(a.aufrufe.length).toBe(0)
  const b = fake({ env: { SYNAPSE_CACHE_MOD_SOCKET: undefined } })
  await kontingentStart(b.$); await kontingentMelden(b.$, LIMITS)
  expect(b.aufrufe.length).toBe(0)
  const c = fake()
  await kontingentStart(c.$); await kontingentMelden(c.$, []); await kontingentMelden(c.$, undefined)
  expect(c.aufrufe.length).toBe(0)
})

test('Freigabe AUS: nur die Abfrage, nichts gesendet', async () => {
  const f = fake({ aktiv: false })
  await kontingentStart(f.$)
  await kontingentMelden(f.$, LIMITS)
  expect(f.methoden()).toEqual(['GET'])
})

test('Fehler: Post 500 gilt nicht als gemeldet; Netzfehler wirft nie; danach geht es weiter', async () => {
  const f = fake({ postStatus: 500 })
  await kontingentStart(f.$)
  await kontingentMelden(f.$, LIMITS)
  f.weiter(KONTINGENT_MIN_ABSTAND_MS + 1)
  await kontingentMelden(f.$, LIMITS)
  expect(f.methoden()).toEqual(['GET', 'POST', 'GET', 'POST'])
  f.z.wirf = true
  f.weiter(KONTINGENT_MIN_ABSTAND_MS + 1)
  await kontingentMelden(f.$, LIMITS)
  expect(f.methoden().length).toBe(4)
  f.z.wirf = false; f.z.postStatus = 200
  f.weiter(KONTINGENT_MIN_ABSTAND_MS + 1)
  await kontingentMelden(f.$, LIMITS)
  expect(f.methoden()).toEqual(['GET', 'POST', 'GET', 'POST', 'GET', 'POST'])
})
