/**
 * Reine Logik der Modellliste je Anbieter (Seite Anbindungen), ohne React und DOM. Bis ~20 Modelle bleiben die Chips wie bisher; darueber
 * Suchfeld + Filter (frei / gesperrt / neu / weggefallen) + „mehr anzeigen“. Weggefallene Modelle (anbieter_fehlt_seit) sind markiert,
 * API-Modelle ohne Preis tragen „Preis fehlt“. Serverseitige Suche (GET /api/anbindungen/modelle?q=) kann spaeter dieselbe Liste speisen.
 */
import type { AnbindungModell } from './anbindungen-logik';

export type ModellFilter = 'alle' | 'frei' | 'gesperrt' | 'neu' | 'weggefallen';
/** Ab dieser Anzahl erscheinen Suche und Filter statt der losen Chips. */
export const MODELL_GRENZE = 20;
/** So viele Modelle zeigt „mehr anzeigen“ je Klick. */
export const MODELL_SCHRITT = 40;

export const FILTER_TEXT: Record<ModellFilter, string> = { alle: 'Alle', frei: 'Frei', gesperrt: 'Gesperrt', neu: 'Neu', weggefallen: 'Weggefallen' };

export const istWeggefallen = (m: AnbindungModell): boolean => !!m.anbieter_fehlt_seit;
export const istNeu = (m: AnbindungModell): boolean => m.neu === true;
/** Preislage eines API-Modells. Der Server sperrt jeden Preis ohne positiven Eingabe- UND Ausgabepreis (preis_unbekannt); 0 gilt also auch als gesperrt. */
export type PreisStatus = 'ok' | 'fehlt' | 'kostenlos' | 'unvollstaendig';
export function preisStatus(m: AnbindungModell, art: 'cli' | 'api'): PreisStatus {
  if (art !== 'api') return 'ok';
  const e = m.preis_ein, a = m.preis_aus;
  if (e === null || e === undefined || a === null || a === undefined) return 'fehlt';
  if (e === 0 && a === 0) return 'kostenlos';
  return e > 0 && a > 0 ? 'ok' : 'unvollstaendig';
}
export const PREIS_MARKE: Record<Exclude<PreisStatus, 'ok'>, string> = { fehlt: 'Preis fehlt', kostenlos: 'kostenlos, gesperrt', unvollstaendig: 'Preis unvollständig' };
export const PREIS_HINWEIS: Record<Exclude<PreisStatus, 'ok'>, string> = {
  fehlt: 'Preis fehlt: Aufrufe scheitern (preis_unbekannt), bis ein Preis vorliegt.',
  kostenlos: 'Preis 0 (kostenlos): wird derzeit nicht aufgerufen, weil sich ohne Preis keine Kosten berechnen lassen.',
  unvollstaendig: 'Eingabe- oder Ausgabepreis fehlt: Aufrufe scheitern (preis_unbekannt), bis beide vorliegen.',
};
export const preisFehlt = (m: AnbindungModell, art: 'cli' | 'api'): boolean => preisStatus(m, art) !== 'ok';
export const brauchtSuche = (anzahl: number): boolean => anzahl > MODELL_GRENZE;

const norm = (s: string): string => s.toLocaleLowerCase('de-DE');

/** Treffer fuer Suchtext (Name oder Kennung, alle Woerter muessen vorkommen) und Filter; `an` sagt, ob das Modell gerade frei ist. */
export function filtereModelle(modelle: readonly AnbindungModell[], o: { q: string; filter: ModellFilter; an: (m: AnbindungModell) => boolean }): AnbindungModell[] {
  const woerter = norm(o.q.trim()).split(/\s+/).filter(Boolean);
  return modelle.filter((m) => {
    if (woerter.length) {
      const heu = norm(m.name + ' ' + m.modell);
      if (!woerter.every((w) => heu.includes(w))) return false;
    }
    switch (o.filter) {
      case 'frei': return o.an(m);
      case 'gesperrt': return !o.an(m);
      case 'neu': return istNeu(m);
      case 'weggefallen': return istWeggefallen(m);
      default: return true;
    }
  });
}

/** Anzahl je Filter (fuer die Zaehler an den Knoepfen), unabhaengig vom Suchtext. */
export function zaehleFilter(modelle: readonly AnbindungModell[], an: (m: AnbindungModell) => boolean): Record<ModellFilter, number> {
  return {
    alle: modelle.length,
    frei: modelle.filter(an).length,
    gesperrt: modelle.filter((m) => !an(m)).length,
    neu: modelle.filter(istNeu).length,
    weggefallen: modelle.filter(istWeggefallen).length,
  };
}

/** Filterknoepfe: Alle/Frei/Gesperrt immer, Neu und Weggefallen nur, wenn es solche Modelle gibt (oder der Filter gerade aktiv ist). */
export function sichtbareFilter(z: Record<ModellFilter, number>, aktiv: ModellFilter): ModellFilter[] {
  return (['alle', 'frei', 'gesperrt', 'neu', 'weggefallen'] as ModellFilter[]).filter((f) => f === 'alle' || f === 'frei' || f === 'gesperrt' || z[f] > 0 || f === aktiv);
}

export function ausschnitt<T>(liste: readonly T[], limit: number): { sichtbar: T[]; rest: number } {
  const sichtbar = liste.slice(0, Math.max(0, limit));
  return { sichtbar, rest: liste.length - sichtbar.length };
}

export function zaehlText(gezeigt: number, treffer: number, gesamt: number): string {
  return treffer === gesamt ? gezeigt + ' von ' + gesamt + ' Modellen' : gezeigt + ' von ' + treffer + ' Treffern (' + gesamt + ' Modelle)';
}

export function weggefallenText(m: AnbindungModell): string {
  const d = m.anbieter_fehlt_seit ? new Date(m.anbieter_fehlt_seit) : null;
  const datum = d && !Number.isNaN(d.getTime()) ? ' seit ' + d.toLocaleDateString('de-DE') : '';
  return 'Beim Anbieter nicht mehr gelistet' + datum + '. Die Freigabe bleibt bestehen.';
}
