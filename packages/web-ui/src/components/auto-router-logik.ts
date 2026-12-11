/** P30-T8: reine Logik des Tabs „Auto-Router“ (ohne React und DOM), Vertrag aus core services/anbindung-router.ts. */
export interface RouterStufe {
  anbieter: string; modell: string;
  sperrgrund?: string | null; preis_ein?: number | null; preis_aus?: number | null; aktuell?: boolean;
}
export interface RouterRegeln { kontingent: boolean; preis: boolean; preis_prozent: number; budget: boolean; zurueck: boolean }
export interface RouterProtokoll { von: string | null; nach: string; anlass: string; erfolg: boolean; fehler: string | null; zeit: string }
export interface RouterStand {
  schalter: { aktiv: boolean; quelle: string };
  aktiv: boolean; kette: RouterStufe[]; regeln: RouterRegeln; protokoll: RouterProtokoll[];
}
export interface RouterModell { anbieter: string; modell: string; name: string; preis_ein: number | null; preis_aus: number | null }

export const MAX_STUFEN = 8;

export function verschiebe<T>(liste: readonly T[], i: number, richtung: -1 | 1): T[] {
  const ziel = i + richtung;
  const neu = [...liste];
  if (i < 0 || i >= neu.length || ziel < 0 || ziel >= neu.length) return neu;
  [neu[i], neu[ziel]] = [neu[ziel], neu[i]];
  return neu;
}

export const stufenSchluessel = (s: { anbieter: string; modell: string }): string => s.anbieter + '|' + s.modell;

/** Auswahl fuer „+ Ausweichstufe“: nur freigeschaltete Modelle, die noch nicht in der Reihenfolge stehen. */
export function waehlbareModelle(
  anbieter: ReadonlyArray<{ id: string; modelle: ReadonlyArray<{ modell: string; name: string; frei: boolean; preis_ein: number | null; preis_aus: number | null }> }>,
  kette: readonly RouterStufe[],
): RouterModell[] {
  const drin = new Set(kette.map(stufenSchluessel));
  return anbieter.flatMap((a) => a.modelle
    .filter((m) => m.frei && !drin.has(stufenSchluessel({ anbieter: a.id, modell: m.modell })))
    .map((m) => ({ anbieter: a.id, modell: m.modell, name: m.name, preis_ein: m.preis_ein, preis_aus: m.preis_aus })));
}

const CLI = new Set(['claude', 'codex']);
const zahl = (n: number) => n.toLocaleString('de-DE', { maximumFractionDigits: 4 });

/** Abo-CLI kostet nichts je Aufruf; ein fehlender API-Preis bleibt sichtbar fehlend. */
export function preisText(s: { anbieter: string; preis_ein?: number | null; preis_aus?: number | null }): string {
  if (CLI.has(s.anbieter)) return 'im Abo';
  return s.preis_ein && s.preis_aus ? '$' + zahl(s.preis_ein) + ' / $' + zahl(s.preis_aus) + ' je 1 Mio.' : 'Preis unbekannt';
}

const SPERRE: Record<string, string> = {
  gesperrt: 'nicht freigeschaltet', preis_unbekannt: 'Preis unbekannt', kontingent: 'Kontingent verbraucht', budget: 'Budget fast erreicht', preis: 'Preis gestiegen',
};
export const sperrText = (grund: string | null | undefined): string | null => (grund ? SPERRE[grund] ?? grund : null);

const FEHLER: Record<string, string> = {
  recht_fehlt: 'Kostenpflichtige Stufen dürfen nur User oder der Koordinator von synapse eintragen.',
  funktion_aus: 'Der Auto-Router ist ausgeschaltet (Schalter anbindungen_router).',
  kette_zu_kurz: 'Zum Einschalten mindestens zwei Stufen eintragen.',
  modell_nicht_erlaubt: 'Ein Modell der Reihenfolge ist nicht mehr freigeschaltet. Bitte entfernen.',
  modell_unbekannt: 'Ein Modell der Reihenfolge ist nicht mehr bekannt. Bitte entfernen.',
  preis_prozent_ungueltig: 'Preisschwelle: 1 bis 1000 %.',
  kette_ungueltig: 'Die Reihenfolge ist ungültig (höchstens 8 Stufen, keine doppelt).',
};
export const routerFehler = (code: string, sonst: string): string => FEHLER[code] ?? sonst;
