/** P30-T12: reine Entscheidung der automatischen Wiederverbindung des Login-Terminals (CodexTerminal.tsx), ohne React und DOM. */
export const MAX_NEUVERBINDUNGEN = 2;
export const STABIL_NACH_MS = 15_000;

export type WiederverbindungsPlan =
  | { aktion: 'neu'; versuch: number; wartenMs: number }
  | { aktion: 'aufgeben'; versuche: number };

/**
 * Nach einem Streamabbruch: bis zu MAX_NEUVERBINDUNGEN Versuche mit wachsender Wartezeit. Eine Verbindung, die länger als
 * STABIL_NACH_MS stand, zählt als stabil und setzt die Versuche zurück (kein Endlos-Flackern bei sofort abbrechenden Verbindungen).
 */
export function planeWiederverbindung(e: { versuche: number; verbundenSeit: number | null; jetzt: number }): WiederverbindungsPlan {
  const stabil = e.verbundenSeit !== null && e.jetzt - e.verbundenSeit > STABIL_NACH_MS;
  const bisher = stabil ? 0 : e.versuche;
  if (bisher >= MAX_NEUVERBINDUNGEN) return { aktion: 'aufgeben', versuche: bisher };
  return { aktion: 'neu', versuch: bisher + 1, wartenMs: 1000 * (bisher + 1) };
}

/** Der Server kennt die Sitzung nicht mehr (Stream abgerissen, Sitzung entfernt). */
export const sitzungFehlt = (text: string): boolean => /nicht gefunden/i.test(text);
