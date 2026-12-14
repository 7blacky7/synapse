/**
 * P29-T17 Teil D1 (Koordinator 14.12.2026, Thought c09e399e): Claude-Kontingent aus der Container-Mod (synapse-inbox), NUR ZAHLEN.
 * Die Mod liest $.session.usage().rateLimits (kind five_hour | seven_day | spend_limit, percentUsed 0-100, resetsAt ISO) und meldet ueber die Wrapper-Bruecke
 * { gemessen_ms, fenster: [{ kind, prozent, reset_am }] }. Dieser Normalisierer ist die ZWEITE Schranke (Bruecke und API): er kennt nur diese Felder, uebernimmt nie fremde Schluessel
 * (keine Konto-ID, kein Token, keine Sitzungs-ID) und verwirft Unplausibles, statt zu raten.
 *  - spend_limit (Schaetzung des Gateways aus Tokenzahlen) ist KEIN Abo-Kontingent und wird nicht uebernommen; unbekannte kinds ebenso.
 *  - Messzeit Pflicht (keine Zahl ohne Messzeit); eine Messzeit mehr als 5 Minuten in der Zukunft ist unplausibel.
 *  - Reset weiter als ein volles Fenster in der Zukunft: Fenster verworfen; ungueltiger Reset-Text: Fenster ohne Reset.
 * Reine Funktionen, ohne Datenbank und ohne Zeitquelle ausser dem Parameter jetzt.
 */
import { fensterLabel, KONTINGENT_VERALTET_MS } from './cli-kontingent.js';
import type { KontingentEintrag, KontingentFenster } from './cli-kontingent.js';

export const MOD_KONTINGENT_KINDS = ['five_hour', 'seven_day'] as const;
export type ModKontingentKind = typeof MOD_KONTINGENT_KINDS[number];
/** Fensterlaenge je kind in Minuten (die Mod nennt sie nicht; sie folgt aus dem kind). */
export const MOD_KONTINGENT_MINUTEN: Record<ModKontingentKind, number> = { five_hour: 300, seven_day: 10080 };
export interface ModKontingentFenster { kind: ModKontingentKind; prozent: number; reset_am: string | null }
export interface ModKontingentMessung { gemessen_ms: number; fenster: ModKontingentFenster[] }
export const MOD_KONTINGENT_QUELLE = 'mod' as const;

const istObjekt = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** Prueft und kuerzt eine Meldung der Mod. null = nichts Brauchbares (kein Fenster, keine Messzeit, falsche Form). Wirft nie. */
export function normalisiereModKontingent(roh: unknown, jetzt: number = Date.now()): ModKontingentMessung | null {
  if (!istObjekt(roh)) return null;
  const t = roh.gemessen_ms;
  if (typeof t !== 'number' || !Number.isFinite(t) || !Number.isInteger(t) || t <= 0 || t > jetzt + 5 * 60_000) return null;
  if (!Array.isArray(roh.fenster)) return null;
  const gesehen = new Set<string>();
  const fenster: ModKontingentFenster[] = [];
  for (const w of roh.fenster.slice(0, 8)) {
    if (!istObjekt(w)) continue;
    const kind = w.kind;
    if (kind !== 'five_hour' && kind !== 'seven_day') continue;
    if (gesehen.has(kind)) continue;
    const p = w.prozent;
    if (typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 100) continue;
    let reset: string | null = null;
    if (w.reset_am !== undefined && w.reset_am !== null) {
      const ms = typeof w.reset_am === 'string' && w.reset_am.length <= 40 ? Date.parse(w.reset_am) : NaN;
      if (Number.isFinite(ms)) {
        // Unplausibel: der Reset liegt weiter als ein volles Fenster in der Zukunft -> Fenster verwerfen, nichts raten.
        if (ms > jetzt + MOD_KONTINGENT_MINUTEN[kind] * 60_000 * 1.01) continue;
        reset = new Date(ms).toISOString();
      }
    }
    gesehen.add(kind);
    fenster.push({ kind, prozent: Math.round(p * 10) / 10, reset_am: reset });
  }
  if (!fenster.length) return null;
  fenster.sort((a, b) => MOD_KONTINGENT_MINUTEN[a.kind] - MOD_KONTINGENT_MINUTEN[b.kind]);
  return { gemessen_ms: t, fenster };
}

/**
 * Eintrag im Format von cli-container-zustand (wie Codex): status gemessen | veraltet | nicht_verfuegbar, Quelle 'mod', Messzeit, Fenster mit Label aus der Laenge.
 * veraltet = Messung aelter als KONTINGENT_VERALTET_MS oder alle Fenster schon zurueckgesetzt. Ohne Messung nie eine Zahl (grund nennt, warum).
 */
export function baueModKontingentEintrag(m: ModKontingentMessung | null, jetzt: number = Date.now(), grundOhneMessung: string = 'keine_messung'): KontingentEintrag {
  if (!m) return { status: 'nicht_verfuegbar', quelle: MOD_KONTINGENT_QUELLE, grund: grundOhneMessung, plan: null, gemessen_am: null, fenster: [], tag_geliefert: null, erreicht_text: null };
  const fenster: KontingentFenster[] = m.fenster.map((f) => {
    const resetMs = f.reset_am === null ? null : Date.parse(f.reset_am);
    const minuten = MOD_KONTINGENT_MINUTEN[f.kind];
    return { label: fensterLabel(minuten), fenster_minuten: minuten, prozent: f.prozent, reset_am: f.reset_am, abgelaufen: resetMs !== null && Number.isFinite(resetMs) && resetMs < jetzt };
  });
  const veraltet = jetzt - m.gemessen_ms > KONTINGENT_VERALTET_MS || fenster.every((f) => f.abgelaufen);
  return { status: veraltet ? 'veraltet' : 'gemessen', quelle: MOD_KONTINGENT_QUELLE, grund: null, plan: null, gemessen_am: new Date(m.gemessen_ms).toISOString(), fenster, tag_geliefert: fenster.some((f) => f.fenster_minuten <= 1440), erreicht_text: null };
}
