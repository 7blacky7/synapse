/**
 * P29-T27 (Phase 2 der Antigravity-Zeile): Modellliste von Antigravity ('agy models') fuer GET /api/projects/:name/cli-container-zustand (Feld agy_modelle).
 * NUR LESEND und rein anzeigend: keine Freigabe, kein Preis, kein Router. Schalter wie die Kontingent-Probe (cli_kontingent_anzeige, AUS = keine Probe).
 * Ablage NUR im Speicher dieses API-Prozesses; nach einem API-Neustart bis zur naechsten Lesung 'nicht gelesen'. Lesezeitpunkte (Koordinator 14.12.2026,
 * 'Takt wie die usage-Regel'; Entscheidung 14.12.: der Klick wartet NIE, die Modellliste aendert sich selten): gelesen wird nur bei leerem Cache oder ab 24 h Alter, immer im Hintergrund.
 * (1) Klick 'Aktualisieren'/'Erneut pruefen' (neu) startet diese Lesung, wenn sie faellig ist (Pause AGY_MODELLE_KLICK_PAUSE_MS nach einem Versuch); (2) sonst nur, wenn claudeUsageFaellig es erlaubt:
 * Bedingung und Aktivfenster aus den usage-Einstellwerten (aus | immer | aktiver_agent), aber eigener Mindestabstand AGY_MODELLE_ABSTAND_MIN (Modelllisten aendern
 * sich selten); diese Lesung laeuft im Hintergrund (die Antwort wartet nie darauf) und hoechstens eine zugleich. Wirft nie; Fehler = 'nicht_gelesen' mit Grund.
 */
import { CLI_CONTAINER_STANDARD, baueAgyModelleBefehl, parseAgyModelle, claudeUsageFaellig, leseCliKontingentSchalter, leseRuntimeUeberwachungWerte, getPool, type AgyModell } from '@synapse/core';
import type { KontingentZugriff } from './cli-kontingent-probe.js';
import type { RuntimeContainerZugriff } from './container-zugriff.js';
import { Buffer } from 'node:buffer';

export const AGY_MODELLE_ZEITLIMIT_MS = 20_000;
/** Mindestalter des Stands in Minuten, ab dem neu gelesen wird (24 h); bei leerem Cache sofort faellig. */
export const AGY_MODELLE_ABSTAND_MIN = 1440;
/** Pause nach einem Versuch, in der ein Klick keine neue Lesung startet (5 min), damit ein dauerhaft fehlschlagender Aufruf nicht bei jedem Klick laeuft. */
export const AGY_MODELLE_KLICK_PAUSE_MS = 5 * 60_000;
/** Ab diesem Alter gilt der Stand als 'veraltet'. */
export const AGY_MODELLE_VERALTET_MS = 24 * 60 * 60_000;

export interface AgyModelleAntwort {
  status: 'gelesen' | 'veraltet' | 'nicht_gelesen' | 'unbekannt' | 'funktion_aus';
  modelle: AgyModell[];
  gelesen_am: string | null;
  grund: string | null;
  debug: { ausgabe_bytes: number; exit_code: number | null; dauer_ms: number | null; fehler: string | null } | null;
}

let stand: { zeit: number; modelle: AgyModell[] } | null = null;
let laeuft: Promise<void> | null = null;
let letzterVersuchMs: number | null = null;
let letzterGrund: string | null = null;
let letztesDebug: AgyModelleAntwort['debug'] = null;
/** P29-T30 (C2): gespeicherte Modellliste nur LESEN (kein Exec, keine Probe) fuer die Anbieterzeile Antigravity unter /api/anbindungen/modelle. */
export function leseAgyModelleStand(): { modelle: AgyModell[]; gelesen_am: string | null } {
  return { modelle: stand?.modelle ?? [], gelesen_am: stand ? new Date(stand.zeit).toISOString() : null };
}
/** Nur fuer Tests. */
export function leereAgyModelleStand(): void { stand = null; laeuft = null; letzterVersuchMs = null; letzterGrund = null; letztesDebug = null; }

function lese(zugriff: KontingentZugriff, jetzt: number): Promise<void> {
  if (!laeuft) {
    const t0 = Date.now();
    laeuft = Promise.resolve()
      .then(() => zugriff.execCapture(CLI_CONTAINER_STANDARD, baueAgyModelleBefehl(), [], AGY_MODELLE_ZEITLIMIT_MS))
      .then(({ stdout = '', exitCode = null }) => {
        const erg = exitCode === 0 ? parseAgyModelle(stdout) : { modelle: [], grund: 'agy_models_exit_fehler' };
        letztesDebug = { ausgabe_bytes: Buffer.byteLength(stdout), exit_code: exitCode, dauer_ms: Date.now() - t0, fehler: erg.grund };
        if (erg.modelle.length) stand = { zeit: jetzt, modelle: erg.modelle };
        letzterGrund = erg.grund;
      })
      .catch(() => {
        letzterGrund = 'exec_fehlgeschlagen';
        letztesDebug = { ausgabe_bytes: 0, exit_code: null, dauer_ms: Date.now() - t0, fehler: letzterGrund };
      })
      .finally(() => { laeuft = null; });
  }
  return laeuft;
}

/** P35-T45: der Abo-Wechsel wartet auf die Liste, bevor er zur nächsten Stufe geht. */
export async function leseAgyModelleFuerAbo(zugriff: KontingentZugriff): Promise<AgyModell[]> {
  const jetzt = Date.now();
  if (stand && jetzt - stand.zeit < AGY_MODELLE_VERALTET_MS) return stand.modelle;
  if (laeuft) await laeuft;
  else if (letzterVersuchMs === null || jetzt - letzterVersuchMs >= AGY_MODELLE_KLICK_PAUSE_MS) {
    letzterVersuchMs = jetzt;
    await lese(zugriff, jetzt);
  }
  return stand && jetzt - stand.zeit < AGY_MODELLE_VERALTET_MS ? stand.modelle : [];
}

async function ladeEinstellung(): Promise<{ bedingung: string; aktivMin: number }> {
  const w = await leseRuntimeUeberwachungWerte();
  return { bedingung: w.claude_usage_bedingung[0] ?? 'aktiver_agent', aktivMin: w.claude_usage_aktiv_min };
}
/** Letzte Aktivitaet eines Agenten (Wrapper running/idle) ueber alle Projekte und Container, wie die usage-Regel. */
async function ladeLage(): Promise<number | null> {
  const r = await getPool().query<{ a: Date | null }>("SELECT max(last_activity) AS a FROM agent_identitaet_wrapper_status WHERE status IN ('running','idle')");
  return r.rows[0]?.a ? new Date(r.rows[0].a).getTime() : null;
}

export interface AgyModelleOptionen {
  schalter: { aktiv: boolean; quelle: string | null };
  /** Container laeuft und ist lokal erreichbar (kein Knoten). */
  containerLaeuft: boolean;
  zugriff: KontingentZugriff | null;
  neu?: boolean;
  /** Nur fuer Tests. */
  jetzt?: () => number;
  einstellung?: () => Promise<{ bedingung: string; aktivMin: number }>;
  lage?: () => Promise<number | null>;
}

type AgyModelleTaktOptionen = Pick<AgyModelleOptionen, 'jetzt' | 'einstellung' | 'lage'>;
type AgyModelleTaktZugriff = KontingentZugriff & Pick<RuntimeContainerZugriff, 'art' | 'aufloesen' | 'inspiziere'>;

function modellstandFaellig(jetzt: number): boolean {
  return !stand || jetzt - stand.zeit >= AGY_MODELLE_ABSTAND_MIN * 60_000;
}

async function planeAgyLesung(zugriff: KontingentZugriff, jetzt: number,
  e: AgyModelleTaktOptionen & { neu?: boolean }, pruefeContainer?: () => Promise<boolean>): Promise<void> {
  if (laeuft || !modellstandFaellig(jetzt)) return;
  const vorherigerVersuch = letzterVersuchMs;
  try {
    let faellig: boolean;
    if (e.neu === true) {
      faellig = letzterVersuchMs === null || jetzt - letzterVersuchMs >= AGY_MODELLE_KLICK_PAUSE_MS;
    } else {
      const w = await (e.einstellung ?? ladeEinstellung)();
      const aktiv = await (e.lage ?? ladeLage)();
      faellig = claudeUsageFaellig({ bedingung: w.bedingung, abstandMin: AGY_MODELLE_ABSTAND_MIN, aktivMin: w.aktivMin,
        letzteMessungMs: stand?.zeit ?? null, letzteAktivitaetMs: aktiv, letzterVersuchMs, jetzt });
    }
    if (!faellig || (pruefeContainer && !await pruefeContainer())) return;
    if (laeuft || letzterVersuchMs !== vorherigerVersuch || !modellstandFaellig(jetzt)) return;
    letzterVersuchMs = jetzt;
    void lese(zugriff, jetzt);
  } catch { /* Einstellungs- oder Containerfehler lösen keine Probe aus. */ }
}

/** Runtime-Takt für den gemeinsamen Bestandscontainer auf demselben Docker-Host wie die API. */
export async function fuehreAgyModelleTaktAus(zugriff: AgyModelleTaktZugriff | null,
  e: AgyModelleTaktOptionen & { leseSchalter?: () => Promise<AgyModelleOptionen['schalter']> } = {}): Promise<void> {
  const jetzt = (e.jetzt ?? Date.now)();
  if (!zugriff || laeuft || !modellstandFaellig(jetzt)) return;
  try {
    const schalter = await (e.leseSchalter ?? (() => leseCliKontingentSchalter(null)))();
    if (!schalter.aktiv) return;
    await planeAgyLesung(zugriff, jetzt, e, async () => {
      if ((await zugriff.aufloesen?.() ?? zugriff.art) !== 'lokal') return false;
      return (await zugriff.inspiziere(CLI_CONTAINER_STANDARD)).State.Running === true;
    });
  } catch { /* Wie bei usage blockiert ein Fehler den Überwachungstakt nicht. */ }
}

export async function ermittleAgyModelle(e: AgyModelleOptionen): Promise<AgyModelleAntwort> {
  const jetzt = (e.jetzt ?? Date.now)();
  if (!e.schalter.aktiv) return { status: 'funktion_aus', modelle: [], gelesen_am: null, grund: null, debug: null };
  if (e.containerLaeuft && e.zugriff) await planeAgyLesung(e.zugriff, jetzt, e);
  if (!stand) {
    const grund = laeuft ? 'wird_gelesen' : !e.containerLaeuft ? 'container_laeuft_nicht' : (letzterGrund ?? 'noch_nicht_gelesen');
    return { status: e.containerLaeuft ? 'nicht_gelesen' : 'unbekannt', modelle: [], gelesen_am: null, grund, debug: letztesDebug };
  }
  const veraltet = jetzt - stand.zeit > AGY_MODELLE_VERALTET_MS;
  return { status: veraltet ? 'veraltet' : 'gelesen', modelle: stand.modelle, gelesen_am: new Date(stand.zeit).toISOString(), grund: laeuft ? 'wird_gelesen' : null, debug: letztesDebug };
}
