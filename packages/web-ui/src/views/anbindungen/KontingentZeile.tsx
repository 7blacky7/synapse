/**
 * P29-T17 Plan C: Kontingent-Zeile unter einer CLI im gemeinsamen Container (Dialog 'Container hinzufuegen'). Rein darstellend: alle Werte und Texte
 * kommen aus kontingent-logik.ts; die Komponente rechnet nichts. Ruhige Mono-Metazeile mit schmalen Balken (Theme-Variablen, hell und dunkel),
 * Warnton ab 80 %, Fehlerton ab 95 %. DEBUG: data-kontingent, data-kontingent-status, data-ton je Zeile; die Debug-Zeile steht nur bei debug.
 */
import { kontingentAnsicht, kontingentDebugText, zeitzoneText, type KontingentAntwort, type KontingentRuntime } from './kontingent-logik';

export function KontingentZeile({ k, runtime, debug }: { k: KontingentAntwort | undefined; runtime: KontingentRuntime; debug?: boolean }) {
  const a = kontingentAnsicht(k, runtime);
  if (!a) return null;
  const dbg = debug ? kontingentDebugText(k) : null;
  return <span className="cd2-k" data-kontingent={runtime} data-kontingent-status={a.status} data-ton={a.ton}>
    {a.fenster.map((f, i) => <span className="cd2-k-fenster" data-ton={f.ton} key={f.label + i}>
      <span className="cd2-k-label">{f.label}</span>
      <span className="cd2-k-balken" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={f.prozent} aria-label={f.ariaText}>
        <i style={{ width: Math.max(0, Math.min(100, f.prozent)) + '%' }} />
      </span>
      <b className="cd2-k-prozent">{f.prozentText}</b>
      {f.resetText && <small title={zeitzoneText() ? 'Zeitzone: ' + zeitzoneText() : undefined}>{f.resetText}</small>}
    </span>)}
    {a.tagText && <small className="cd2-k-leer">{a.tagText}</small>}
    {a.hinweis && <small className="cd2-k-leer">{a.hinweis}</small>}
    {a.meta && <small className="cd2-k-meta">{a.meta}</small>}
    {dbg && <small className="cd2-k-debug">{dbg}</small>}
  </span>;
}
