/**
 * Modell-Chips eines Anbieters. Bis MODELL_GRENZE Modelle wie bisher; darueber Suchfeld, Filter (Alle/Frei/Gesperrt/Neu/Weggefallen) und
 * „mehr anzeigen“. Weggefallene Modelle sind sichtbar markiert, API-Modelle ohne Preis tragen „Preis fehlt“. Nur Anzeige: Freigeben und
 * Sperren macht weiter die uebergebene Funktion `umschalten` der Seite (mit Bestaetigung bei kostenpflichtigen Modellen).
 */
import { useState } from 'react';
import type { AnbindungAnbieter, AnbindungModell } from './anbindungen-logik';
import {
  FILTER_TEXT, MODELL_GRENZE, MODELL_SCHRITT, PREIS_HINWEIS, PREIS_MARKE, ausschnitt, brauchtSuche, filtereModelle, istNeu, istWeggefallen, preisStatus, sichtbareFilter,
  weggefallenText, zaehleFilter, zaehlText, type ModellFilter,
} from './modell-liste-logik';
import './modell-liste.css';

export function ModellListe({ anbieter, an, busy, umschalten }: {
  anbieter: AnbindungAnbieter; an: (m: AnbindungModell) => boolean; busy: boolean; umschalten: (m: AnbindungModell) => void;
}) {
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<ModellFilter>('alle');
  const [limit, setLimit] = useState(MODELL_GRENZE);
  const modelle = anbieter.modelle;
  const mitSuche = brauchtSuche(modelle.length);

  const chip = (m: AnbindungModell) => {
    const aus = istWeggefallen(m);
    const preis = preisStatus(m, anbieter.art, anbieter.id);
    const titel = aus ? weggefallenText(m) : preis !== 'ok' ? PREIS_HINWEIS[preis] : m.grund_code && m.abhilfe ? m.abhilfe : m.name;
    return <button key={m.modell} type="button" className={'an-chip' + (an(m) ? ' an' : '') + (aus ? ' weg' : '')} disabled={busy}
      aria-pressed={an(m)} title={titel} onClick={() => umschalten(m)}>
      {anbieter.art === 'api' ? m.modell : m.name}
      {istNeu(m) && <i className="ml-marke neu">neu</i>}
      {aus && <i className="ml-marke weg">weggefallen</i>}
      {preis !== 'ok' && !aus && <i className="ml-marke preis">{PREIS_MARKE[preis]}</i>}
    </button>;
  };

  if (!mitSuche) return <>{modelle.map(chip)}</>;

  const treffer = filtereModelle(modelle, { q, filter, an });
  const { sichtbar, rest } = ausschnitt(treffer, limit);
  const zaehler = zaehleFilter(modelle, an);
  return <div className="ml-wurzel" data-anbieter-modelle={anbieter.id}>
    <div className="ml-leiste">
      <input type="search" className="ml-suche" value={q} placeholder={'Modelle von ' + anbieter.name + ' suchen'} aria-label={'Modelle von ' + anbieter.name + ' suchen'}
        onChange={(e) => { setQ(e.target.value); setLimit(MODELL_GRENZE); }}
        onKeyDown={(e) => { if (e.key === 'Escape' && q) { e.stopPropagation(); setQ(''); } }} />
      <div className="ml-filter" role="group" aria-label="Filter">
        {sichtbareFilter(zaehler, filter).map((f) => <button key={f} type="button" className={'ml-knopf' + (filter === f ? ' auf' : '')} aria-pressed={filter === f}
          onClick={() => { setFilter(f); setLimit(MODELL_GRENZE); }}>{FILTER_TEXT[f]} <small>{zaehler[f]}</small></button>)}
      </div>
    </div>
    <p className="ml-zaehler" role="status">{zaehlText(sichtbar.length, treffer.length, modelle.length)}</p>
    {!treffer.length && <p className="ml-leer">Kein Modell passt zu Suche und Filter.</p>}
    <div className="ml-chips">{sichtbar.map(chip)}</div>
    {rest > 0 && <button type="button" className="secondary-action ml-mehr" onClick={() => setLimit((l) => l + MODELL_SCHRITT)}>Mehr anzeigen ({Math.min(rest, MODELL_SCHRITT)} von {rest} weiteren)</button>}
  </div>;
}
