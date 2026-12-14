import { CLI_CONTAINER_NAME, agyZeile, cliContainerAnsicht, debugText, type CliLadeStand } from './cli-container-logik';

/**
 * P29-T12: Zeile 'synapse-runtime-cli' im Dialog 'Container hinzufuegen' (Schalter anbindungen_container_ansicht). Gleiche Formen und Klassen wie die
 * uebrigen Container-Karten (ad2-*, cd2-*, nur Theme-Variablen). Immer in der Liste, wenn der Zustand lesbar ist; genau EINE Hauptaktion je Zustand.
 * Kein Bauen: bei fehlendem Image nur Erklaerung und 'Erneut pruefen'.
 */
export function CliContainerZeile({ stand, offen, onToggle, pfad, onPfad, arbeitet, onAnlegen, onStarten, onErneut }: {
  stand: CliLadeStand; offen: boolean; onToggle: () => void; pfad: string; onPfad: (v: string) => void; arbeitet: boolean;
  onAnlegen: () => void; onStarten: () => void; onErneut: () => void;
}) {
  const a = cliContainerAnsicht(stand);
  if (!a.sichtbar) return null;
  const debug = debugText(stand);
  const aktuell = stand.antwort;
  return <section className={'ad2-anbieter' + (offen ? ' auf' : '')} data-container={CLI_CONTAINER_NAME} data-zustand={a.zustand}
    onKeyDown={(e) => { if (e.key === 'Escape' && offen) { e.stopPropagation(); onToggle(); } }}>
    <button type="button" className="ad2-kopf" aria-expanded={offen} aria-controls="cd2-cli-container" onClick={onToggle}>
      <span className="ad2-kuerzel" aria-hidden="true">CLI</span>
      <span className="ad2-name"><strong>{CLI_CONTAINER_NAME}</strong><small>Gemeinsamer CLI-Container · Claude Code · Codex CLI · Antigravity</small></span>
      <span className={'ad2-punkt ' + (a.ton === 'ok' ? 'ok' : a.ton === 'leer' ? '' : 'warn')}>{a.zustandText}</span>
      <span className="ad2-pfeil" aria-hidden="true" />
    </button>
    <div className="ad2-klappe" id="cd2-cli-container"><div className="ad2-klappe-innen">
      {offen && <div className="ad2-inhalt">
        <div className={'cd-block ' + a.ton} role="status"><b>{a.titel}</b><span>{a.text}</span></div>
        {a.haupt === 'anlegen' && <div className="cd2-feld"><label htmlFor="cd2-pfad-cli">Persistenter Speicherort</label>
          <div className="ad2-eingabe"><input id="cd2-pfad-cli" value={pfad} onChange={(e) => onPfad(e.target.value)} /></div></div>}
        {aktuell && <p className="ad2-klein">Image <code>{aktuell.image.name ?? '–'}</code> · Antigravity: {agyZeile(aktuell.agy)}</p>}
        <div className="ad2-reihe cd2-leiste">
          <span className="ad2-knoepfe">
            {a.haupt === 'anlegen' && <button type="button" className="ad2-primaer" disabled={arbeitet || !pfad.trim()} onClick={onAnlegen}>{arbeitet ? 'Läuft …' : a.hauptText}</button>}
            {a.haupt === 'starten' && <button type="button" className="ad2-primaer" disabled={arbeitet} onClick={onStarten}>{arbeitet ? 'Läuft …' : a.hauptText}</button>}
            <button type="button" className={a.haupt === 'erneut' ? 'ad2-primaer' : 'ad2-zweit'} disabled={arbeitet || stand.laedt} onClick={onErneut}>{stand.laedt ? 'Prüft …' : 'Erneut prüfen'}</button>
          </span>
        </div>
        {debug && <p className="ad2-klein cd2-debug">{debug}</p>}
      </div>}
    </div></div>
  </section>;
}
