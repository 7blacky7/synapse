/**
 * P29-T26: Wochenlimits einer CLI mit mehreren Gruppen (Antigravity: Gemini und Claude/GPT) in ihrer Zeile auf der Seite Anbindungen. Gleiche Form wie
 * KontingentWoche (Klassen an-woche*, nur Theme-Variablen, hell und dunkel); alle Werte und Texte kommen aus kontingent-logik.ts (kontingentWochen),
 * die Komponente rechnet nichts. Ohne Wert nichts sichtbar. DEBUG: data-woche (Runtime), data-ton je Fenster; Tooltip nennt Stand und Zeitzone.
 */
import { kontingentWochen, zeitzoneText, type KontingentAntwort, type KontingentRuntime } from './kontingent-logik';

export function KontingentWochen({ k, runtime }: { k: KontingentAntwort | null; runtime: KontingentRuntime }) {
  const liste = kontingentWochen(k, runtime);
  if (!liste.length) return null;
  return <>
    {liste.map((w) => <span className="an-woche" key={w.label} data-woche={runtime} data-ton={w.ton} title={w.meta + (zeitzoneText() ? ' · Zeiten in ' + zeitzoneText() : '')}>
      <span className="an-woche-kopf"><span>{w.label}</span><b>{w.prozentText}</b></span>
      <span className="an-woche-balken" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={w.prozent} aria-label={w.ariaText}>
        <i style={{ width: Math.max(0, Math.min(100, w.prozent)) + '%' }} />
      </span>
      {w.resetText && <small>{w.resetText}</small>}
    </span>)}
  </>;
}
