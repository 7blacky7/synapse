/**
 * P33-T2: Abschnitt „Eigene Endpunkte“ der Seite Anbindungen mit Dialog „Eigener Endpunkt“ (anlegen, ändern, testen, Modelle übernehmen, löschen).
 * Erscheint nur, wenn der Produkt-Schalter modell_endpunkte an ist (GET /api/anbindungen/endpunkte liefert schalter); sonst nichts.
 * Gestaltung im vorhandenen Thema der Seite: an-* (Liste, Formular, Dialog) und ad2-* (Rueckmeldung, Erweitert) aus api-dialog.css,
 * dazu nur Layout-Regeln .an-ep-* in anbindungen.css (Theme-Variablen, hell und dunkel).
 * Schluessel gehen genau einmal an den Server und kommen nie zurueck (Anzeige nur „hinterlegt“).
 */
import { useCallback, useEffect, useState } from 'react';
import { importiereEndpunktModelle, ladeEndpunkte, loescheEndpunkt, speichereEndpunkt, testeEndpunkt } from '../../api/anbindungen';
import {
  fehlerText, formularAus, formularFehler, leeresFormular, PARAM_NAMEN, platzhalter, sendeKoerper, testModelle, testText, WERT_NAMEN,
  type EndpunkteAntwort, type EndpunktFormular, type EndpunktSicht,
} from './endpunkt-logik';
import './api-dialog.css';

interface Rueck { ton: 'ok' | 'fehler'; text: string }
const ART_TEXT: Record<string, string> = { lan: 'LAN', extern: 'Extern' };

function EndpunktDialog({ daten, e, onGespeichert, onGeloescht }: {
  daten: EndpunkteAntwort; e: EndpunktSicht | null; onGespeichert: (e: EndpunktSicht) => void; onGeloescht: () => void;
}) {
  const [f, setF] = useState<EndpunktFormular>(() => (e ? formularAus(e) : leeresFormular()));
  const [arbeitet, setArbeitet] = useState<null | 'speichern' | 'testen' | 'importieren' | 'loeschen'>(null);
  const [rueck, setRueck] = useState<Rueck | null>(null);
  const [wahl, setWahl] = useState<Record<string, boolean>>({});
  const [sicher, setSicher] = useState(false);
  const katalog = daten.parameter_katalog;
  const setze = (teil: Partial<EndpunktFormular>) => { setF((alt) => ({ ...alt, ...teil })); setRueck(null); };
  const setzeParam = (k: string, v: string) => setF((alt) => ({ ...alt, parameter: { ...alt.parameter, [k]: v } }));

  const lauf = async (art: NonNullable<typeof arbeitet>, fn: () => Promise<Rueck>) => {
    setArbeitet(art); setRueck(null);
    try { setRueck(await fn()); } catch (err) { setRueck({ ton: 'fehler', text: fehlerText(err) }); } finally { setArbeitet(null); }
  };
  const speichern = () => lauf('speichern', async () => {
    const fehler = formularFehler(f, katalog);
    if (fehler) return { ton: 'fehler', text: fehler };
    const r = await speichereEndpunkt(e?.id ?? null, sendeKoerper(f, katalog));
    setF((alt) => ({ ...alt, schluessel: '', schluessel_entfernen: false }));
    onGespeichert(r.endpunkt);
    return { ton: 'ok', text: e ? 'Gespeichert.' : 'Angelegt. Jetzt „Verbindung testen“.' };
  });
  const testen = () => lauf('testen', async () => {
    if (!e) return { ton: 'fehler', text: 'Erst speichern.' };
    const t = (await testeEndpunkt(e.id)).test;
    const neu = (await ladeEndpunkte()).endpunkte.find((x) => x.id === e.id);
    if (neu) { onGespeichert(neu); setWahl(Object.fromEntries(testModelle(neu).map((m) => [m.id, !m.uebernommen]))); }
    const tt = testText(t);
    return { ton: tt.ton === 'ok' ? 'ok' : 'fehler', text: tt.text + (t.chat_antwort ? ' · „' + t.chat_antwort + '“' : '') };
  });
  const importieren = () => lauf('importieren', async () => {
    if (!e) return { ton: 'fehler', text: 'Erst speichern.' };
    const ids = Object.entries(wahl).filter(([, an]) => an).map(([id]) => id);
    if (!ids.length) return { ton: 'fehler', text: 'Kein Modell ausgewählt.' };
    const r = await importiereEndpunktModelle(e.id, ids);
    const neu = (await ladeEndpunkte()).endpunkte.find((x) => x.id === e.id);
    if (neu) onGespeichert(neu);
    setWahl({});
    return { ton: 'ok', text: r.importiert.length + ' übernommen, ' + r.aktualisiert.length + ' aktualisiert. Freischalten unter „Modelle“ wie bei jeder API.' };
  });
  const loeschen = () => lauf('loeschen', async () => { await loescheEndpunkt(e!.id); onGeloescht(); return { ton: 'ok', text: 'Gelöscht.' }; });

  const test = e?.letzter_test ?? null;
  const modelle = e ? testModelle(e) : [];
  const tt = testText(test);

  return <div className="an-ep">
    <form className="an-ep-felder" onSubmit={(ev) => { ev.preventDefault(); if (arbeitet === null) void speichern(); }}>
      <div className="an-formular an-ep-raster">
        <label>Kurzname<input value={f.name} onChange={(ev) => setze({ name: ev.target.value })} placeholder="mac" spellCheck={false} autoFocus={!e} /></label>
        <label>Anzeigename<input value={f.anzeige_name} onChange={(ev) => setze({ anzeige_name: ev.target.value })} placeholder="Qwen4 auf dem Mac" /></label>
        <label className="an-ep-breit">Adresse (OpenAI-kompatibel)<input value={f.basis_url} onChange={(ev) => setze({ basis_url: ev.target.value })}
          placeholder="http://192.168.50.20:8094/v1" spellCheck={false} inputMode="url" /></label>
        <label>Ort<select value={f.art} onChange={(ev) => setze({ art: ev.target.value as 'lan' | 'extern' })}>
          <option value="lan">LAN (Preis 0)</option><option value="extern">Extern</option></select></label>
        <label>Typ<select value={f.typ} onChange={(ev) => setze({ typ: ev.target.value })}>
          {daten.typen.map((t) => <option key={t} value={t}>{t}</option>)}</select></label>
        <label>Rechner<input value={f.rechner} onChange={(ev) => setze({ rechner: ev.target.value })} placeholder="optional, z. B. Mac" /></label>
        <label className="an-ep-breit">Schlüssel<input type="password" autoComplete="new-password" spellCheck={false} value={f.schluessel} disabled={f.schluessel_entfernen}
          onChange={(ev) => setze({ schluessel: ev.target.value })}
          placeholder={e?.hat_schluessel ? '•••• hinterlegt – neu eingeben zum Ersetzen' : 'leer lassen, wenn der Dienst keinen braucht'} /></label>
      </div>
      <div className="an-ep-zeile">
        <label className="an-ep-haken"><input type="checkbox" checked={f.aktiv} onChange={(ev) => setze({ aktiv: ev.target.checked })} /> Aktiv</label>
        {e?.hat_schluessel && <label className="an-ep-haken"><input type="checkbox" checked={f.schluessel_entfernen}
          onChange={(ev) => setze({ schluessel_entfernen: ev.target.checked, schluessel: '' })} /> Schlüssel entfernen</label>}
      </div>

      <details className="ad2-erweitert">
        <summary>Parameter</summary>
        <div className="ad2-erweitert-inhalt">
          <p className="ad2-klein">Leere Felder: Wert vom Dienst (ausgelesen) oder Standard, steht grau im Feld. Gesetzte Werte gehen vor.</p>
          <div className="an-formular an-ep-raster">
            {Object.entries(katalog).map(([k, d]) => {
              const wirksam = e?.parameter[k];
              const titel = d.beschreibung + (d.min !== undefined ? ' (' + d.min + '–' + d.max + ')' : '');
              if (d.art === 'bool' || d.art === 'text') {
                const werte = d.art === 'bool' ? ['true', 'false'] : [...(d.werte ?? [])];
                return <label key={k} title={titel}>{PARAM_NAMEN[k] ?? k}<select value={f.parameter[k] ?? ''} onChange={(ev) => setzeParam(k, ev.target.value)}>
                  <option value="">{platzhalter(wirksam ?? { wert: d.standard, quelle: 'standard' })}</option>
                  {werte.map((w) => <option key={w} value={w}>{WERT_NAMEN[w] ?? w}</option>)}</select></label>;
              }
              return <label key={k} title={titel}>{PARAM_NAMEN[k] ?? k}<input inputMode="decimal" value={f.parameter[k] ?? ''} onChange={(ev) => setzeParam(k, ev.target.value)}
                placeholder={platzhalter(wirksam ?? (d.standard === null ? undefined : { wert: d.standard, quelle: 'standard' }))} /></label>;
            })}
          </div>
        </div>
      </details>

      <div className="an-ep-knoepfe">
        <button type="submit" className="primary-action" disabled={arbeitet !== null}>{arbeitet === 'speichern' ? 'Speichert …' : e ? 'Speichern' : 'Anlegen'}</button>
        {e && <button type="button" className="secondary-action" disabled={arbeitet !== null} onClick={() => void testen()}>{arbeitet === 'testen' ? 'Teste …' : 'Verbindung testen'}</button>}
      </div>
    </form>

    {rueck && <p className={'ad2-rueck ' + rueck.ton} role="status">{rueck.text}</p>}

    {e && <section className="an-ep-modelle" aria-label="Modelle des Endpunkts">
      <div className="an-ep-zeile"><strong>Modelle</strong><span className={'ad2-punkt ' + (tt.ton === 'ok' ? 'ok' : tt.ton === 'fehler' ? 'warn' : 'aus')}>{tt.text}</span></div>
      {modelle.length === 0
        ? <p className="ad2-klein">{test ? 'Der Dienst meldet keine Modelle.' : 'Nach dem Test stehen hier die Modelle des Dienstes.'}</p>
        : <>
          <ul className="an-ep-liste">{modelle.map((m) => <li key={m.id}>
            <label className="an-ep-haken"><input type="checkbox" checked={wahl[m.id] ?? false} onChange={(ev) => setWahl({ ...wahl, [m.id]: ev.target.checked })} />
              <code>{m.id}</code></label>
            <small>{m.kontext ? m.kontext.toLocaleString('de-DE') + ' Tokens' : 'Kontext unbekannt'}{m.uebernommen ? ' · übernommen' : ''}</small>
          </li>)}</ul>
          <button type="button" className="secondary-action" disabled={arbeitet !== null || !Object.values(wahl).some(Boolean)} onClick={() => void importieren()}>
            {arbeitet === 'importieren' ? 'Übernimmt …' : 'Ausgewählte übernehmen'}</button>
        </>}
    </section>}

    {e && <details className="ad2-erweitert">
      <summary>Löschen</summary>
      <div className="ad2-erweitert-inhalt"><div className="ad2-reihe">
        <span>Endpunkt und seine {e.modelle.length} übernommenen Modelle entfernen</span>
        {sicher
          ? <span className="ad2-knoepfe"><button type="button" className="ad2-gefahr" disabled={arbeitet !== null} onClick={() => { setSicher(false); void loeschen(); }}>Wirklich löschen</button>
            <button type="button" className="ad2-link" onClick={() => setSicher(false)}>Abbrechen</button></span>
          : <button type="button" className="ad2-link ad2-gefahr-text" disabled={arbeitet !== null} onClick={() => setSicher(true)}>Löschen</button>}
      </div></div>
    </details>}
  </div>;
}

/** Abschnitt fuer die Seite Anbindungen; laedt selbst und ist unsichtbar, solange der Schalter aus ist oder der Stand nicht lesbar ist. */
export function EndpunktAbschnitt() {
  const [daten, setDaten] = useState<EndpunkteAntwort | null>(null);
  /** sitzung: je Oeffnen neu, bleibt beim Anlegen/Testen gleich (Formular und Meldung bleiben stehen). */
  const [dialog, setDialog] = useState<{ id: string | null; sitzung: number } | null>(null);
  const laden = useCallback(async () => { try { setDaten(await ladeEndpunkte()); } catch { setDaten(null); } }, []);
  useEffect(() => { void laden(); }, [laden]);
  if (!daten?.schalter.aktiv) return null;

  const offen = dialog?.id ? daten.endpunkte.find((x) => x.id === dialog.id) ?? null : null;
  const schliessen = () => { setDialog(null); void laden(); };
  const ersetze = (neu: EndpunktSicht) => {
    setDaten((alt) => alt && ({ ...alt, endpunkte: alt.endpunkte.some((x) => x.id === neu.id) ? alt.endpunkte.map((x) => (x.id === neu.id ? neu : x)) : [...alt.endpunkte, neu] }));
    setDialog((d) => ({ id: neu.id, sitzung: d?.sitzung ?? Date.now() }));
  };

  return <>
    <div className="an-abschnitt"><div><h2>Eigene Endpunkte</h2><p>Modelle auf deinen Rechnern oder bei anderen OpenAI-kompatiblen Diensten. Sie laufen über die Synapse-API.</p></div>
      <button type="button" className="secondary-action" onClick={() => setDialog({ id: null, sitzung: Date.now() })}>+ Eigener Endpunkt</button></div>
    <div className="an-liste">
      {daten.endpunkte.length === 0 && <div className="an-anbieter"><span className="an-kuerzel" aria-hidden="true">EP</span>
        <div><strong>Noch kein Endpunkt</strong><small>z. B. ein Modell im LAN</small></div><div /><div /><span className="switch an-schalter-platz" aria-hidden="true" /></div>}
      {daten.endpunkte.map((e) => {
        const t = testText(e.letzter_test);
        return <div key={e.id} className={'an-anbieter' + (e.aktiv ? '' : ' aus')} data-endpunkt={e.name}>
          <span className="an-kuerzel" aria-hidden="true">{e.name.slice(0, 2).toUpperCase()}</span>
          <div><strong>{e.anzeige_name ?? e.name}</strong><small>{ART_TEXT[e.art] ?? e.art} · {e.typ}{e.rechner ? ' · ' + e.rechner : ''}</small></div>
          <div className="an-chips">{e.modelle.length
            ? e.modelle.map((m) => <span key={m.alias} className="an-chip-lesen" title={m.alias}>{m.modell}</span>)
            : <small>Noch keine Modelle übernommen</small>}</div>
          <div className="an-kosten"><span className={'ad2-punkt ' + (t.ton === 'ok' ? 'ok' : t.ton === 'fehler' ? 'warn' : 'aus')}>{t.text}</span><small><code>{e.basis_url}</code></small></div>
          <button type="button" className="secondary-action" onClick={() => setDialog({ id: e.id, sitzung: Date.now() })}>Einstellungen</button>
        </div>;
      })}
    </div>

    {dialog && <div className="an-schleier" onPointerDown={(ev) => { if (ev.target === ev.currentTarget) schliessen(); }}>
      <div className="an-dialog breit" role="dialog" aria-modal="true" aria-label={offen ? 'Endpunkt · ' + (offen.anzeige_name ?? offen.name) : 'Eigener Endpunkt'}
        onKeyDown={(ev) => { if (ev.key === 'Escape') schliessen(); }}>
        <header><strong>{offen ? 'Endpunkt · ' + (offen.anzeige_name ?? offen.name) : 'Eigener Endpunkt'}</strong>
          <button type="button" aria-label="Schließen" onClick={schliessen}>×</button></header>
        <div className="an-dialog-inhalt">
          {!offen && <p>Trage die Adresse eines OpenAI-kompatiblen Dienstes ein (llama.cpp, vLLM, Ollama, LM Studio …). Danach testest du die Verbindung und übernimmst die Modelle.</p>}
          <EndpunktDialog key={dialog.sitzung} daten={daten} e={offen} onGespeichert={ersetze} onGeloescht={schliessen} />
        </div>
      </div>
    </div>}
  </>;
}
