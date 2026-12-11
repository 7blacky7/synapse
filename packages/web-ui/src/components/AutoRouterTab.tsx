/**
 * P30-T8: Tab „Auto-Router“ im Agentenfenster (Demo agenten-webui.html). Schalter anbindungen_router; AUS, Hauptagent oder
 * fehlendes Recht = kein Reiter. Jede Aenderung wird sofort gespeichert. DEBUG: data-router (an|aus), data-router-quelle, data-stufen.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { ladeModelle } from '../api/anbindungen';
import { ladeRouter, speichereRouter } from '../api/auto-router';
import { MAX_STUFEN, preisText, sperrText, stufenSchluessel, verschiebe, waehlbareModelle, type RouterModell, type RouterRegeln, type RouterStand, type RouterStufe } from './auto-router-logik';
import './auto-router.css';

/** stand null = Reiter nicht anzeigen (Schalter AUS, kein Recht, Hauptagent). */
export function useAutoRouter(identityId: string | null) {
  const [stand, setStand] = useState<RouterStand | null>(null);
  useEffect(() => {
    setStand(null);
    if (!identityId) return;
    let aktiv = true;
    void ladeRouter(identityId).then((s) => { if (aktiv) setStand(s); }).catch(() => { if (aktiv) setStand(null); });
    return () => { aktiv = false; };
  }, [identityId]);
  return { stand: stand?.schalter.aktiv ? stand : null, setStand };
}

export function AutoRouterTab({ identityId, name, stand, onStand }: { identityId: string; name: string; stand: RouterStand; onStand: (s: RouterStand) => void }) {
  const [modelle, setModelle] = useState<Parameters<typeof waehlbareModelle>[0]>([]);
  const [fehler, setFehler] = useState<string | null>(null);
  const [speichert, setSpeichert] = useState(false);
  const [prozent, setProzent] = useState(String(stand.regeln.preis_prozent));
  useEffect(() => { void ladeModelle().then((r) => setModelle(r.anbieter)).catch((e: unknown) => setFehler(e instanceof Error ? e.message : String(e))); }, []);
  // Protokoll und Sperrgruende aktualisieren sich, solange der Reiter offen ist.
  useEffect(() => {
    const takt = window.setInterval(() => void ladeRouter(identityId).then(onStand).catch(() => undefined), 30_000);
    return () => window.clearInterval(takt);
  }, [identityId, onStand]);

  const speichere = (e: { aktiv?: boolean; kette?: RouterStufe[]; regeln?: Partial<RouterRegeln> }) => {
    const kette = e.kette ?? stand.kette;
    setSpeichert(true); setFehler(null);
    // Unter zwei Stufen laesst sich der Router nicht eingeschaltet halten.
    void speichereRouter(identityId, { aktiv: (e.aktiv ?? stand.aktiv) && (e.aktiv === true || kette.length >= 2), kette, regeln: { ...stand.regeln, ...e.regeln } })
      .then(onStand)
      .catch((err: unknown) => setFehler(err instanceof Error ? err.message : String(err)))
      .finally(() => setSpeichert(false));
  };
  const auswahl: RouterModell[] = waehlbareModelle(modelle, stand.kette);
  const regel = (schluessel: 'kontingent' | 'preis' | 'budget' | 'zurueck', text: ReactNode) => (
    <label className="ar-regel"><input type="checkbox" checked={stand.regeln[schluessel]} disabled={speichert}
      onChange={(ev) => speichere({ regeln: { [schluessel]: ev.target.checked } })} /> <span>{text}</span></label>
  );

  return (
    <div className="auto-router" data-router={stand.aktiv ? 'an' : 'aus'} data-router-quelle={stand.schalter.quelle} data-stufen={stand.kette.length}>
      <div className="ar-kopf">
        <button type="button" role="switch" aria-checked={stand.aktiv} aria-label={'Auto-Router für ' + name} disabled={speichert}
          className={'ar-schalter' + (stand.aktiv ? ' an' : '')} onClick={() => speichere({ aktiv: !stand.aktiv })}><span /></button>
        <div><strong>Auto-Router für {name}</strong><small>Wechselt das Modell selbstständig – Kennung, Verlauf und Aufgabe bleiben.</small></div>
      </div>
      {fehler && <div role="alert" className="ar-fehler">{fehler}</div>}

      <h4>Reihenfolge</h4>
      <p>Oben zuerst. Fällt ein Modell unter eine Regel, nimmt der Router das nächste freie.</p>
      {stand.kette.map((s, i) => (
        <div className="ar-zeile" key={stufenSchluessel(s)}>
          <span className="ar-nr">{i + 1}</span>
          <div><b>{s.modell}</b><small>{s.anbieter} · {preisText(s)}{sperrText(s.sperrgrund) ? ' · ' + sperrText(s.sperrgrund) : ''}</small></div>
          <span className="ar-knoepfe">
            {s.aktuell && <em>aktiv</em>}
            <button type="button" aria-label="nach oben" disabled={speichert || i === 0} onClick={() => speichere({ kette: verschiebe(stand.kette, i, -1) })}>▲</button>
            <button type="button" aria-label="nach unten" disabled={speichert || i === stand.kette.length - 1} onClick={() => speichere({ kette: verschiebe(stand.kette, i, 1) })}>▼</button>
            <button type="button" aria-label="entfernen" disabled={speichert} onClick={() => speichere({ kette: stand.kette.filter((_, j) => j !== i) })}>×</button>
          </span>
        </div>
      ))}
      <select value="" aria-label="Stufe hinzufügen" disabled={speichert || stand.kette.length >= MAX_STUFEN}
        onChange={(ev) => { const m = auswahl.find((x) => stufenSchluessel(x) === ev.target.value); if (m) speichere({ kette: [...stand.kette, m] }); }}>
        <option value="">+ Modell als Stufe hinzufügen …</option>
        {auswahl.map((m) => <option key={stufenSchluessel(m)} value={stufenSchluessel(m)}>{m.modell} ({m.anbieter}, {preisText(m)})</option>)}
      </select>
      {stand.kette.length > 0 && !stand.kette.some((s) => s.aktuell) && <div className="ar-hinweis">Das laufende Modell steht nicht in der Reihenfolge – der Router greift deshalb nicht ein.</div>}

      <h4>Wann wechseln?</h4>
      {regel('kontingent', 'Abo-Kontingent des Tages oder der Woche verbraucht')}
      {regel('preis', <>Preis steigt seit dem Eintragen um mehr als <input className="ar-zahl" type="number" min={1} max={1000} value={prozent} aria-label="Preisschwelle in Prozent"
        onChange={(ev) => setProzent(ev.target.value)} onBlur={() => { const n = Number(prozent); if (n !== stand.regeln.preis_prozent) speichere({ regeln: { preis_prozent: n } }); }} /> %</>)}
      {regel('budget', 'Budget des Anbieters zu 90 % erreicht')}
      {regel('zurueck', 'Automatisch zurück zur ersten Stufe, sobald sie wieder verfügbar ist')}
      <div className="ar-hinweis">Gewechselt wird nur bei laufendem Agenten, höchstens alle 15 Minuten, nie wegen einer Ablehnung. Kostenpflichtige Stufen nutzt der Router nur, wenn sie oben stehen.</div>

      <h4>Protokoll</h4>
      {stand.protokoll.length === 0 && <p>Noch kein Wechsel.</p>}
      {stand.protokoll.map((p) => (
        <div className={'ar-eintrag' + (p.erfolg ? '' : ' fehlgeschlagen')} key={p.zeit + p.nach}>
          <small>{new Date(p.zeit).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}</small>
          <span>{p.anlass}: {p.von ?? '?'} → {p.nach}{p.erfolg ? '' : ' – nicht gewechselt (' + (p.fehler ?? 'unbekannt') + ')'}</span>
        </div>
      ))}
    </div>
  );
}
