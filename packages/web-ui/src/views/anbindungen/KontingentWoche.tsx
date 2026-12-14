/**
 * P29-T23: Wochenlimit in der CLI-Zeile der Seite Anbindungen (Abschnitt 'Modelle in den CLI-Containern', rechts beim 'Im Abo'-Block).
 * Rein darstellend: alle Werte und Texte kommen aus kontingent-logik.ts (kontingentWoche), die Komponente rechnet nichts. Ruhige Mono-Kopfzeile,
 * schmaler Hairline-Balken, nur Theme-Variablen (hell und dunkel); Akzent, ab 80 % Warnton, ab 95 % Fehlerton. Ohne Wert nichts sichtbar.
 * DEBUG: data-woche (Runtime), data-ton; der Tooltip nennt Anbieter und Alter des Stands.
 */
import { kontingentWoche, zeitzoneText, type KontingentAntwort, type KontingentRuntime } from './kontingent-logik';

export function KontingentWoche({ k, runtime }: { k: KontingentAntwort | null; runtime: KontingentRuntime }) {
  const w = kontingentWoche(k, runtime);
  if (!w) return null;
  return <span className="an-woche" data-woche={runtime} data-ton={w.ton} title={w.meta + (zeitzoneText() ? ' · Zeiten in ' + zeitzoneText() : '')}>
    <span className="an-woche-kopf"><span>{w.label}</span><b>{w.prozentText}</b></span>
    <span className="an-woche-balken" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={w.prozent} aria-label={w.ariaText}>
      <i style={{ width: Math.max(0, Math.min(100, w.prozent)) + '%' }} />
    </span>
    {w.resetText && <small>{w.resetText}</small>}
  </span>;
}
