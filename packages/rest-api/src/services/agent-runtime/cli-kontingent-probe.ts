/**
 * P29-T17: Kontingent-Probe fuer GET /api/projects/:name/cli-container-zustand (Feld kontingent). Aus cli-container-zustand.ts ausgelagert, damit sie
 * ohne Docker und ohne Datenbank testbar ist (Zugriff und Zeit werden uebergeben). Verhalten unveraendert: nur bei Schalter EIN, laufendem Container
 * und vorhandenem Zugriff wird gelesen (execCapture im Container, feste node-Vorlage aus core); Zwischenspeicher 60 s, 'neu' liest live; eine Probe fuer
 * alle gleichzeitigen Aufrufe; wirft nie, Fehler = 'unbekannt' ohne Fehlertext nach aussen.
 */
import { KONTINGENT_VERALTET_MS } from '@synapse/core';
import { CLI_CONTAINER_STANDARD, baueCodexKontingentBefehl, parseCodexKontingent, baueKontingentAntwort, kontingentCacheGueltig, KONTINGENT_ZEITLIMIT_MS, type KontingentAntwort, type KontingentEintrag } from '@synapse/core';
import { baueAgyKontingentBefehl, parseAgyKontingent } from '@synapse/core';
import { baueClaudeKontingentBefehl, parseClaudeKontingent, claudeUsageAlsModMessung, claudeUsageFaellig, speichereModKontingent, leseRuntimeUeberwachungWerte, leseCliKontingentSchalter } from '@synapse/core';
import { getPool } from '@synapse/core';

/**
 * P29-T20: EINE /usage-Abfrage im Container (Zeitlimit KONTINGENT_ZEITLIMIT_MS), Ergebnis als gespeicherte Claude-Messung (runtime_ueberwachung_stand),
 * die Anzeige liest nur diesen Wert. Eine Abfrage fuer alle gleichzeitigen Ausloeser. Wirft nie.
 */
let usageLaeuft: Promise<KontingentEintrag> | null = null;
export function fuehreClaudeUsageAus(zugriff: KontingentZugriff, speichere: (m: NonNullable<ReturnType<typeof claudeUsageAlsModMessung>>) => Promise<unknown> = (m) => speichereModKontingent('claude', m)): Promise<KontingentEintrag> {
  if (!usageLaeuft) {
    const t0 = Date.now();
    usageLaeuft = zugriff.execCapture(CLI_CONTAINER_STANDARD, baueClaudeKontingentBefehl(), [], KONTINGENT_ZEITLIMIT_MS)
      .then((r): KontingentEintrag => parseClaudeKontingent(r.stdout ?? '', Date.now(), { exitCode: r.exitCode ?? null, dauerMs: Date.now() - t0 }),
        (): KontingentEintrag => parseClaudeKontingent('', Date.now(), { fehler: 'exec_fehlgeschlagen', dauerMs: Date.now() - t0 }))
      .then(async (e) => { const m = claudeUsageAlsModMessung(e); if (m) await speichere(m).catch(() => undefined); return e; })
      .finally(() => { usageLaeuft = null; });
  }
  return usageLaeuft;
}

/**
 * Letzte gespeicherte Messung und letzte Agenten-Aktivitaet (Wrapper-Status running/idle). Bewusst ueber ALLE Wrapper aller Projekte und Container:
 * die Regel fragt 'arbeitet Synapse gerade', nicht nur der Claude-Container (ahorn a). Lesefehler -> null.
 */
async function usageLage(): Promise<{ letzteMessungMs: number | null; letzteAktivitaetMs: number | null }> {
  try {
    const r = await getPool().query<{ m: Date | null; a: Date | null }>(
      `SELECT (SELECT kontingent_messung_am FROM runtime_ueberwachung_stand WHERE runtime = 'claude') AS m,
              (SELECT max(last_activity) FROM agent_identitaet_wrapper_status WHERE status IN ('running','idle')) AS a`);
    const z = r.rows[0];
    return { letzteMessungMs: z?.m ? new Date(z.m).getTime() : null, letzteAktivitaetMs: z?.a ? new Date(z.a).getTime() : null };
  } catch { return { letzteMessungMs: null, letzteAktivitaetMs: null }; }
}

/**
 * P29-T24: Antigravity per 'agy usage' (Zeitlimit KONTINGENT_ZEITLIMIT_MS, eine Abfrage zugleich). Ablage NUR im Speicher dieses API-Prozesses
 * (Gruppen x Fenster passen nicht in die Claude-Spalte); nach einem API-Neustart bis zum naechsten Takt bzw. Klick 'nicht geliefert'.
 * Taktregel und Einstellwerte wie Claude (claude_usage_bedingung/_abstand_min/_aktiv_min), eigener Versuchszeitpunkt (Backoff F1).
 */
let agyStand: { zeit: number; wert: KontingentEintrag } | null = null;
let agyLaeuft: Promise<KontingentEintrag> | null = null;
let letzterAgyVersuchMs: number | null = null;
export function leereAgyUsageStand(): void { agyStand = null; agyLaeuft = null; letzterAgyVersuchMs = null; }
export function fuehreAgyUsageAus(zugriff: KontingentZugriff): Promise<KontingentEintrag> {
  if (!agyLaeuft) {
    const t0 = Date.now();
    agyLaeuft = zugriff.execCapture(CLI_CONTAINER_STANDARD, baueAgyKontingentBefehl(), [], KONTINGENT_ZEITLIMIT_MS)
      .then((r): KontingentEintrag => parseAgyKontingent(r.stdout ?? '', Date.now(), { exitCode: r.exitCode ?? null, dauerMs: Date.now() - t0 }),
        (): KontingentEintrag => parseAgyKontingent('', Date.now(), { fehler: 'exec_fehlgeschlagen', dauerMs: Date.now() - t0 }))
      .then((e) => { if (e.status === 'gemessen') agyStand = { zeit: Date.now(), wert: e }; return e; })
      .finally(() => { agyLaeuft = null; });
  }
  return agyLaeuft;
}
/** Gespeicherter agy-Stand (oder null). Hinweis 2 ahorn: aelter als KONTINGENT_VERALTET_MS (24 h) bzw. alle Fenster abgelaufen -> status 'veraltet'. */
type KontingentFensterStand = KontingentEintrag['fenster'][number];
export function leseAgyStand(jetzt: number = Date.now()): KontingentEintrag | null {
  const w = agyStand?.wert;
  if (!w) return null;
  const ms = w.gemessen_am ? Date.parse(w.gemessen_am) : NaN;
  const fenster = w.fenster.map((f: KontingentFensterStand): KontingentFensterStand => ({ ...f, abgelaufen: f.reset_am !== null && Date.parse(f.reset_am) < jetzt }));
  const veraltet = !Number.isFinite(ms) || jetzt - ms > KONTINGENT_VERALTET_MS || fenster.every((f: KontingentFensterStand) => f.abgelaufen);
  return { ...w, fenster, status: veraltet ? 'veraltet' : w.status };
}
export async function fuehreAgyUsageTaktAus(zugriff: KontingentZugriff | null, jetzt: number = Date.now()): Promise<'gestartet' | 'laeuft_schon' | 'nicht_faellig' | 'aus'> {
  try {
    if (!zugriff || !(await leseCliKontingentSchalter(null)).aktiv) return 'aus';
    if (agyLaeuft) return 'laeuft_schon';
    const w = await leseRuntimeUeberwachungWerte();
    const lage = await usageLage();
    if (!claudeUsageFaellig({ bedingung: w.claude_usage_bedingung[0] ?? 'aktiver_agent', abstandMin: w.claude_usage_abstand_min, aktivMin: w.claude_usage_aktiv_min,
      letzteMessungMs: agyStand?.zeit ?? null, letzteAktivitaetMs: lage.letzteAktivitaetMs, letzterVersuchMs: letzterAgyVersuchMs, jetzt })) return 'nicht_faellig';
    letzterAgyVersuchMs = jetzt;
    void fuehreAgyUsageAus(zugriff).catch(() => undefined);
    return 'gestartet';
  } catch { return 'aus'; }
}

/** F1 ahorn: Zeitpunkt des letzten Takt-Versuchs (Erfolg oder Fehler) dieses Prozesses; nach einem Fehlschlag erst wieder nach dem Abstand. */
let letzterUsageVersuchMs: number | null = null;
/** Nur fuer Tests. */
export function leereClaudeUsageStand(): void { letzterUsageVersuchMs = null; usageLaeuft = null; }

/**
 * P29-T20: Takt-Schritt (aus dem bestehenden Runtime-Ueberwachungstakt der API). Fragt nur bei Schalter cli_kontingent_anzeige EIN und erfuellter
 * Taktregel ab. F2 ahorn: die Abfrage wird NICHT abgewartet (der Ueberwachungstakt haengt nie daran), es laeuft hoechstens eine zugleich. Wirft nie.
 */
export async function fuehreClaudeUsageTaktAus(zugriff: KontingentZugriff | null, jetzt: number = Date.now()): Promise<'gestartet' | 'laeuft_schon' | 'nicht_faellig' | 'aus'> {
  try {
    if (!zugriff || !(await leseCliKontingentSchalter(null)).aktiv) return 'aus';
    if (usageLaeuft) return 'laeuft_schon';
    const w = await leseRuntimeUeberwachungWerte();
    const lage = await usageLage();
    if (!claudeUsageFaellig({ bedingung: w.claude_usage_bedingung[0] ?? 'aktiver_agent', abstandMin: w.claude_usage_abstand_min, aktivMin: w.claude_usage_aktiv_min, ...lage, letzterVersuchMs: letzterUsageVersuchMs, jetzt })) return 'nicht_faellig';
    letzterUsageVersuchMs = jetzt;
    void fuehreClaudeUsageAus(zugriff).catch(() => undefined);
    return 'gestartet';
  } catch { return 'aus'; }
}

export interface KontingentZugriff {
  execCapture(name: string, command: string[], env: string[], timeoutMs: number): Promise<{ exitCode?: number | null; stdout?: string }>;
}

let cache: { zeit: number; wert: KontingentEintrag } | null = null;
let laeuft: Promise<KontingentEintrag> | null = null;

/** Nur fuer Tests: Zwischenspeicher und laufende Probe vergessen. */
export function leereKontingentCache(): void { cache = null; laeuft = null; }

function probe(zugriff: KontingentZugriff): Promise<KontingentEintrag> {
  if (!laeuft) {
    const t0 = Date.now();
    laeuft = zugriff.execCapture(CLI_CONTAINER_STANDARD, baueCodexKontingentBefehl(), [], KONTINGENT_ZEITLIMIT_MS)
      .then((r): KontingentEintrag => parseCodexKontingent(r.stdout ?? '', Date.now(), { exitCode: r.exitCode ?? null, dauerMs: Date.now() - t0 }),
        (): KontingentEintrag => parseCodexKontingent('', Date.now(), { fehler: 'exec_fehlgeschlagen', dauerMs: Date.now() - t0 }))
      .finally(() => { laeuft = null; });
  }
  return laeuft;
}

export async function ermittleKontingent(e: {
  schalter: { aktiv: boolean; quelle: string | null };
  /** Container laeuft und ist lokal erreichbar (kein Knoten). */
  containerLaeuft: boolean;
  zugriff: KontingentZugriff | null;
  neu?: boolean;
  /** P29-T17 Teil D2: liest die gespeicherte Messung der Claude-Mod (Statuszeile); fehlt sie oder wirft sie, bleibt claude wie bisher nicht_verfuegbar. */
  leseClaude?: () => Promise<KontingentEintrag>;
  /** Nur fuer Tests: Uhr fuer den Zwischenspeicher. */
  jetzt?: () => number;
}): Promise<KontingentAntwort> {
  let codex: KontingentEintrag | null = null;
  let geprueft: string | null = null;
  if (e.schalter.aktiv && e.containerLaeuft && e.zugriff) {
    const jetzt = (e.jetzt ?? Date.now)();
    if (cache && kontingentCacheGueltig(cache.zeit, jetzt, e.neu === true)) codex = cache.wert;
    else {
      codex = await probe(e.zugriff).catch((): KontingentEintrag => parseCodexKontingent('', Date.now(), { fehler: 'probe_fehlgeschlagen' }));
      cache = { zeit: jetzt, wert: codex };
    }
    geprueft = new Date(cache.zeit).toISOString();
  }
  let claude: KontingentEintrag | null = null;
  // P29-T20: Klick 'Erneut pruefen' (neu) fragt immer live ab (kostet nichts) und speichert; sonst nur der gespeicherte Wert (Takt im Hintergrund).
  if (e.schalter.aktiv && e.neu === true && e.containerLaeuft && e.zugriff) await fuehreClaudeUsageAus(e.zugriff).catch(() => undefined);
  if (e.schalter.aktiv && e.leseClaude) claude = await e.leseClaude().catch((): null => null);
  // P29-T24: Antigravity - Klick (neu) fragt live ab, sonst der gespeicherte Stand (Takt).
  if (e.schalter.aktiv && e.neu === true && e.containerLaeuft && e.zugriff) await fuehreAgyUsageAus(e.zugriff).catch(() => undefined);
  const agy = e.schalter.aktiv ? leseAgyStand() : null;
  return baueKontingentAntwort({ schalter: e.schalter, codex, claude, agy, geprueftAm: geprueft, containerLaeuft: e.containerLaeuft });
}
