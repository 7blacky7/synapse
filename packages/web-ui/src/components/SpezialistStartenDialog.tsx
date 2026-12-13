import { useEffect, useRef, useState } from 'react';
import { SpawnFehler, spawneSpezialist } from '../api/spezialist-starten';
import {
  LEERE_EINGABE, ORT_TEXT, effortStufen, fehlerZeile, modellOptionen, namensregelText, pruefeEingabe, spawnKoerper, zusammenfassung,
  type SpawnEingabe, type SpawnOptionen, type SpawnOrt,
} from './spezialist-starten-logik';

/**
 * P29-T3 (Entwurf 43eb547a): Dialog 'Spezialist starten', zweistufig wie der ModellDialog im RuntimeAgentenPanel (gleiche Klassen rap-*, gleiche Theme-Variablen).
 * Schritt 1: Eingaben + lokale Vorpruefung; Schritt 2: Zusammenfassung und 'Starten'. Der Server entscheidet allein; sein Fehlercode steht immer im Klartext dabei.
 * Nicht bereite Modelle (z. B. Antigravity ohne Anmeldung) bleiben sichtbar mit Grund, sind aber nicht waehlbar. Kein stiller Rueckfall, kein Umleiten auf den PC.
 */
export function SpezialistStartenDialog({ project, optionen, onAbbruch, onGestartet }: {
  project: string; optionen: SpawnOptionen; onAbbruch: () => void; onGestartet: (antwort: unknown) => void;
}) {
  const [e, setE] = useState<SpawnEingabe>(LEERE_EINGABE);
  const [pruefen, setPruefen] = useState(false);
  const [laeuft, setLaeuft] = useState(false);
  const [fehler, setFehler] = useState('');
  const aktiv = useRef(true);
  useEffect(() => { aktiv.current = true; return () => { aktiv.current = false; }; }, []);

  const setze = (teil: Partial<SpawnEingabe>) => { setE(v => ({ ...v, ...teil })); setPruefen(false); setFehler(''); };
  const modelle = modellOptionen(optionen, e.ort);
  const stufen = effortStufen(optionen, e.modell.trim());
  const meldung = pruefeEingabe(e, optionen);
  const angefangen = !!(e.name.trim() || e.modell || e.fachgebiet.trim() || e.aufgabe.trim());
  const ortInfo = (id: SpawnOrt) => (optionen.orte ?? []).find(o => o.id === id);
  const regel = namensregelText(optionen.namensregel);

  const starten = async () => {
    if (laeuft) return;
    const m = pruefeEingabe(e, optionen);
    if (m) { setFehler(m); setPruefen(false); return; }
    setLaeuft(true);
    setFehler('');
    try {
      const antwort = await spawneSpezialist(project, spawnKoerper(e));
      if (aktiv.current) onGestartet(antwort);
    } catch (err) {
      if (aktiv.current) setFehler(fehlerZeile(err instanceof SpawnFehler ? err.code : '', err instanceof Error ? err.message : String(err)));
    } finally {
      if (aktiv.current) setLaeuft(false);
    }
  };

  return <div className="rap-dialog" role="dialog" aria-modal="true" aria-label="Spezialist starten"
    onKeyDown={ev => { if (ev.key === 'Escape' && !laeuft) onAbbruch(); }}>
    <strong>Spezialist starten · {project}</strong>
    {!pruefen ? <>
      <label>Name <span className="rap-pflicht">*</span>
        <input value={e.name} autoFocus onChange={ev => setze({ name: ev.target.value })} />
        {regel && <small className="rap-hinweis">Namensregel: {regel}</small>}
      </label>
      <label>Ort <span className="rap-pflicht">*</span>
        <select value={e.ort} onChange={ev => setze({ ort: ev.target.value as SpawnOrt, modell: '', effort: '' })}>
          {(['container', 'pc'] as SpawnOrt[]).map(id => {
            const o = ortInfo(id);
            const frei = !o || o.verfuegbar !== false;
            return <option key={id} value={id} disabled={!frei}>{ORT_TEXT[id] + (!frei && o?.grund ? ' – ' + o.grund : '')}</option>;
          })}
        </select>
      </label>
      <label>Modell <span className="rap-pflicht">*</span>
        <select value={e.modell} disabled={!modelle.length} onChange={ev => setze({ modell: ev.target.value, effort: '' })}>
          <option value="">{modelle.length ? '– auswählen –' : 'keine Modellliste vom Server'}</option>
          {modelle.map(m => <option key={m.id} value={m.id} disabled={!m.waehlbar}>{m.label}</option>)}
        </select>
      </label>
      <label>Fachgebiet <span className="rap-pflicht">*</span>
        <input value={e.fachgebiet} onChange={ev => setze({ fachgebiet: ev.target.value })} />
      </label>
      <label>Aufgabe <span className="rap-pflicht">*</span>
        <textarea value={e.aufgabe} rows={4} onChange={ev => setze({ aufgabe: ev.target.value })} />
      </label>
      <details>
        <summary>Erweitert</summary>
        <label>Channel (optional)
          <input value={e.channel} onChange={ev => setze({ channel: ev.target.value })} />
        </label>
        {stufen.length > 0 && <label>Effort (optional)
          <select value={e.effort} onChange={ev => setze({ effort: ev.target.value })}>
            <option value="">Standard des Modells</option>
            {stufen.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>}
        <label className="rap-zeile"><input type="checkbox" checked={e.keepAlive} onChange={ev => setze({ keepAlive: ev.target.checked })} /> Dauerhaft halten (keep_alive)</label>
      </details>
      {meldung && angefangen && <small className="rap-fehler">{meldung}</small>}
      {fehler && <small className="rap-fehler" role="alert">{fehler}</small>}
      <div className="rap-aktionen">
        <button type="button" disabled={!!meldung} onClick={() => setPruefen(true)}>Weiter</button>
        <button type="button" onClick={onAbbruch}>Abbrechen</button>
      </div>
    </> : <div className="rap-bestaetigen">
      <ul>{zusammenfassung(e, optionen).map((z, i) => <li key={i}>{z}</li>)}</ul>
      {fehler && <small className="rap-fehler" role="alert">{fehler}</small>}
      <div className="rap-aktionen">
        <button type="button" disabled={laeuft || !!meldung} onClick={() => void starten()}>{laeuft ? 'läuft …' : 'Spezialist starten'}</button>
        <button type="button" disabled={laeuft} onClick={() => setPruefen(false)}>Zurück</button>
        <button type="button" disabled={laeuft} onClick={onAbbruch}>Abbrechen</button>
      </div>
    </div>}
  </div>;
}
