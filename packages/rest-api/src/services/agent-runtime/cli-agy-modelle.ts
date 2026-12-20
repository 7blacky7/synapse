/**
 * P29-T27 (Phase 2 der Antigravity-Zeile): Modellliste von Antigravity ('agy models') fuer GET /api/projects/:name/cli-container-zustand (Feld agy_modelle).
 * NUR LESEND und rein anzeigend: keine Freigabe, kein Preis, kein Router. Schalter wie die Kontingent-Probe (cli_kontingent_anzeige, AUS = keine Probe).
 * Ablage NUR im Speicher dieses API-Prozesses; nach einem API-Neustart bis zur naechsten Lesung 'nicht gelesen'. Lesezeitpunkte (Koordinator 14.12.2026,
 * 'Takt wie die usage-Regel'; Entscheidung 14.12.: der Klick wartet NIE, die Modellliste aendert sich selten): gelesen wird nur bei leerem Cache oder ab 24 h Alter, immer im Hintergrund.
 * (1) Klick 'Aktualisieren'/'Erneut pruefen' (neu) startet diese Lesung, wenn sie faellig ist (Pause AGY_MODELLE_KLICK_PAUSE_MS nach einem Versuch); (2) sonst nur, wenn claudeUsageFaellig es erlaubt:
 * Bedingung und Aktivfenster aus den usage-Einstellwerten (aus | immer | aktiver_agent), aber eigener Mindestabstand AGY_MODELLE_ABSTAND_MIN (Modelllisten aendern
 * sich selten); diese Lesung laeuft im Hintergrund (die Antwort wartet nie darauf) und hoechstens eine zugleich. Wirft nie; Fehler = 'nicht_gelesen' mit Grund.
 */
import { CLI_CONTAINER_STANDARD, baueAgyModelleBefehl, parseAgyModelle, claudeUsageFaellig, leseRuntimeUeberwachungWerte, getPool, type AgyModell } from '@synapse/core';
import type { KontingentZugriff } from './cli-kontingent-probe.js';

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
    laeuft = zugriff.execCapture(CLI_CONTAINER_STANDARD, baueAgyModelleBefehl(), [], AGY_MODELLE_ZEITLIMIT_MS)
      .then((r) => ({ stdout: r.stdout ?? '', exit: r.exitCode ?? null, fehler: null as string | null }), () => ({ stdout: '', exit: null, fehler: 'exec_fehlgeschlagen' }))
      .then((r) => {
        const erg = r.fehler ? { modelle: [] as AgyModell[], grund: r.fehler } : parseAgyModelle(r.stdout);
        letztesDebug = { ausgabe_bytes: r.stdout.length, exit_code: r.exit, dauer_ms: Date.now() - t0, fehler: r.fehler };
        if (erg.modelle.length) { stand = { zeit: jetzt, modelle: erg.modelle }; letzterGrund = null; } else letzterGrund = erg.grund;
      })
      .catch(() => { letzterGrund = 'lesen_fehlgeschlagen'; })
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

export async function ermittleAgyModelle(e: AgyModelleOptionen): Promise<AgyModelleAntwort> {
  const jetzt = (e.jetzt ?? Date.now)();
  if (!e.schalter.aktiv) return { status: 'funktion_aus', modelle: [], gelesen_am: null, grund: null, debug: null };
  if (e.containerLaeuft && e.zugriff) {
    const alt = !stand || jetzt - stand.zeit >= AGY_MODELLE_ABSTAND_MIN * 60_000;
    if (alt && !laeuft) {
      let faellig = false;
      try {
        if (e.neu === true) faellig = letzterVersuchMs === null || jetzt - letzterVersuchMs >= AGY_MODELLE_KLICK_PAUSE_MS;
        else {
        const w = await (e.einstellung ?? ladeEinstellung)();
        const aktiv = await (e.lage ?? ladeLage)();
        faellig = claudeUsageFaellig({ bedingung: w.bedingung, abstandMin: AGY_MODELLE_ABSTAND_MIN, aktivMin: w.aktivMin, letzteMessungMs: stand?.zeit ?? null, letzteAktivitaetMs: aktiv, letzterVersuchMs, jetzt });
        }
      } catch { faellig = false; }
      if (faellig) { letzterVersuchMs = jetzt; void lese(e.zugriff, jetzt).catch(() => undefined); }
    }
  }
  if (!stand) {
    const grund = laeuft ? 'wird_gelesen' : !e.containerLaeuft ? 'container_laeuft_nicht' : (letzterGrund ?? 'noch_nicht_gelesen');
    return { status: e.containerLaeuft ? 'nicht_gelesen' : 'unbekannt', modelle: [], gelesen_am: null, grund, debug: letztesDebug };
  }
  const veraltet = jetzt - stand.zeit > AGY_MODELLE_VERALTET_MS;
  return { status: veraltet ? 'veraltet' : 'gelesen', modelle: stand.modelle, gelesen_am: new Date(stand.zeit).toISOString(), grund: laeuft ? 'wird_gelesen' : null, debug: letztesDebug };
}
