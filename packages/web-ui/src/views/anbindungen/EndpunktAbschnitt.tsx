/**
 * P33-T2: Abschnitt „Eigene Endpunkte“ der Seite Anbindungen mit Dialog „Eigener Endpunkt“ (anlegen, ändern, testen, Modelle übernehmen, Regeln, löschen).
 * Erscheint nur, wenn der Produkt-Schalter modell_endpunkte an ist (GET /api/anbindungen/endpunkte liefert schalter); sonst nichts.
 * Der Knopf „+ Eigener Endpunkt“ sitzt im Seitenkopf (AnbindungenView, User 16.12.): neu = Zaehler, jeder Anstieg oeffnet den Dialog; onSchalter meldet, ob er sichtbar sein soll.
 * Parameter (User 16.12.): nach Gruppen; meldet der Dienst supported_parameters, sind nur diese Sampling-Regler frei (Synapse schickt auch nur diese).
 * Regeln je Modell: wie oft gleichzeitig, welche anderen Modelle gesperrt sind, solange es laeuft (Parameter modell_regeln).
 * Gestaltung im vorhandenen Thema: an-* und ad2-* (api-dialog.css), Layout .an-ep-* in anbindungen.css (Theme-Variablen, hell und dunkel).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { entzieheEndpunkt, gibEndpunktFrei, importiereEndpunktModelle, ladeEndpunkte, ladeEndpunktVerteilung, loescheEndpunkt, speichereEndpunkt, testeEndpunkt } from '../../api/anbindungen';
import {
  EIGENE_ANZEIGE, GRUPPEN, fehlerText, formularAus, formularFehler, gemeldeteParameter, leeresFormular, PARAM_NAMEN, platzhalter, regelnAus, regelText, reglerFrei,
  sendeKoerper, setzeRegel, testModelle, testText, weitereGemeldete, WERT_NAMEN, freieProjekte, lastText, verteilungKurz, zuletztText,
  type EndpunkteAntwort, type EndpunktFormular, type EndpunktSicht, type ParamDef, type VerteilungAntwort, type VerteilungEintrag,
} from './endpunkt-logik';
import './api-dialog.css';

interface Rueck { ton: 'ok' | 'fehler'; text: string }
const ART_TEXT: Record<string, string> = { lan: 'LAN', extern: 'Extern' };

function ParamFeld({ k, d, wert, wirksam, frei, setze }: {
  k: string; d: ParamDef; wert: string; wirksam: EndpunktSicht['parameter'][string] | undefined; frei: boolean; setze: (v: string) => void;
}) {
  const titel = d.beschreibung + (d.min !== undefined && d.art !== 'liste' && d.art !== 'objekt' ? ' (' + d.min + '–' + d.max + ')' : '')
    + (frei ? '' : ' – vom Dienst nicht gemeldet, darum gesperrt');
  const name = <>{PARAM_NAMEN[k] ?? k}{!frei && <em className="an-ep-gesperrt"> · nicht gemeldet</em>}</>;
  if (d.art === 'liste' || d.art === 'objekt') {
    return <label className="an-ep-breit" title={titel}>{name}
      <textarea value={wert} disabled={!frei} spellCheck={false} rows={d.art === 'objekt' ? 4 : 3} onChange={(ev) => setze(ev.target.value)}
        placeholder={d.art === 'objekt' ? (k === 'kopfzeilen' ? '{"X-Moo-Modus": "kreativ"}' : '{"moo_modus": "kreativ"}') : 'eine Folge je Zeile'} /></label>;
  }
  if (d.art === 'bool' || d.art === 'text') {
    const werte = d.art === 'bool' ? ['true', 'false'] : [...(d.werte ?? [])];
    return <label title={titel}>{name}<select value={wert} disabled={!frei} onChange={(ev) => setze(ev.target.value)}>
      <option value="">{platzhalter(wirksam ?? (d.standard === null ? undefined : { wert: d.standard, quelle: 'standard' }))}</option>
      {werte.map((w) => <option key={w} value={w}>{WERT_NAMEN[w] ?? w}</option>)}</select></label>;
  }
  return <label title={titel}>{name}<input inputMode="decimal" value={wert} disabled={!frei} onChange={(ev) => setze(ev.target.value)}
    placeholder={platzhalter(wirksam ?? (d.standard === null ? undefined : { wert: d.standard, quelle: 'standard' }))} /></label>;
}

/** P33 Schritt 5: wo der Endpunkt freigegeben ist, Last je Projekt, letzte Nutzung, Variablen; Freigeben/Entziehen durch den User. */
function ProjekteUndLast({ v, alle, onGeaendert }: { v: VerteilungEintrag; alle: string[]; onGeaendert: () => Promise<void> }) {
  const [wahl, setWahl] = useState('');
  const [arbeitet, setArbeitet] = useState(false);
  const [rueck, setRueck] = useState<Rueck | null>(null);
  const tue = async (fn: () => Promise<unknown>, ok: string) => {
    setArbeitet(true); setRueck(null);
    try { await fn(); await onGeaendert(); setRueck({ ton: 'ok', text: ok }); } catch (err) { setRueck({ ton: 'fehler', text: fehlerText(err) }); } finally { setArbeitet(false); }
  };
  const frei = freieProjekte(v, alle);
  return <section className="an-ep-modelle" aria-label="Projekte und Last">
    <div className="an-ep-zeile"><strong>Projekte &amp; Last</strong><span className="ad2-klein">letzte 30 Tage · zuletzt genutzt {zuletztText(v.letzte_nutzung)}{v.laeuft_gerade ? ' · läuft gerade ' + v.laeuft_gerade + '×' : ''}</span></div>
    <p className="ad2-klein an-ep-gemeldet">Agenten im Projekt nutzen nur Variablen: <code>${v.variablen.url}</code> <code>${v.variablen.key}</code> <code>${v.variablen.modelle}</code> – Adresse und Schlüssel sehen sie nie.</p>
    {v.projekte.length === 0
      ? <p className="ad2-klein">Noch für kein Projekt freigegeben. Ein Koordinator kann dich fragen, oder du gibst hier frei.</p>
      : <ul className="an-ep-liste">{v.projekte.map((p) => {
        const l = v.last.find((x) => x.project === p.project);
        return <li key={p.project} className="an-ep-projekt">
          <div><code>{p.project}</code><small>{lastText(l)}{l?.letzte_am ? ' · ' + zuletztText(l.letzte_am) : ''}</small></div>
          <small title={'freigegeben am ' + new Date(p.freigegeben_am).toLocaleString('de-DE') + ' von ' + p.gesetzt_von}>{p.gesetzt_von.startsWith('koordinator') ? 'vom Koordinator' : 'von dir'}</small>
          <button type="button" className="ad2-link ad2-gefahr-text" disabled={arbeitet} onClick={() => void tue(() => entzieheEndpunkt(v.name, p.project), 'Freigabe für ' + p.project + ' entzogen.')}>Entziehen</button>
        </li>;
      })}</ul>}
    {frei.length > 0 && <div className="an-formular an-ep-freigabe">
      <label>Für Projekt freigeben<select value={wahl} onChange={(ev) => setWahl(ev.target.value)}>
        <option value="">Projekt wählen …</option>{frei.map((p) => <option key={p} value={p}>{p}</option>)}</select></label>
      <button type="button" className="secondary-action" disabled={arbeitet || !wahl} onClick={() => void tue(() => gibEndpunktFrei(v.name, wahl), 'Für ' + wahl + ' freigegeben.').then(() => setWahl(''))}>Freigeben</button>
    </div>}
    {rueck && <p className={'ad2-rueck ' + rueck.ton} role="status">{rueck.text}</p>}
  </section>;
}

function EndpunktDialog({ daten, e, onGespeichert, onGeloescht, verteilung, alleProjekte, onVerteilung }: {
  daten: EndpunkteAntwort; e: EndpunktSicht | null; onGespeichert: (e: EndpunktSicht) => void; onGeloescht: () => void;
  verteilung?: VerteilungEintrag; alleProjekte: string[]; onVerteilung: () => Promise<void>;
}) {
  const katalog = daten.parameter_katalog;
  const [f, setF] = useState<EndpunktFormular>(() => (e ? formularAus(e, katalog) : leeresFormular()));
  const [arbeitet, setArbeitet] = useState<null | 'speichern' | 'testen' | 'importieren' | 'loeschen'>(null);
  const [rueck, setRueck] = useState<Rueck | null>(null);
  const [wahl, setWahl] = useState<Record<string, boolean>>({});
  const [sicher, setSicher] = useState(false);
  const setze = (teil: Partial<EndpunktFormular>) => { setF((alt) => ({ ...alt, ...teil })); setRueck(null); };
  const setzeParam = (k: string, v: string) => { setF((alt) => ({ ...alt, parameter: { ...alt.parameter, [k]: v } })); setRueck(null); };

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
    if (neu) { onGespeichert(neu); setWahl({}); }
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
  const uebernommen = e?.modelle ?? [];
  const tt = testText(test);
  const gemeldet = gemeldeteParameter(e);
  const weitere = weitereGemeldete(gemeldet, katalog);
  const regeln = regelnAus(f.parameter.modell_regeln);
  const gruppen = GRUPPEN.map((g) => ({ ...g, felder: Object.entries(katalog).filter(([k, d]) => (d.gruppe ?? 'verhalten') === g.id && !EIGENE_ANZEIGE.includes(k)) }))
    .filter((g) => g.felder.length);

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
          <p className="ad2-klein an-ep-gemeldet">{gemeldet === null
            ? 'Der Dienst meldet keine eigenen Parameter (supported_parameters in /v1/models) – alle Regler sind frei.'
            : <>Der Dienst meldet: {gemeldet.map((p) => <code key={p}>{p}</code>)}. Nur diese Sampling-Regler sind frei; Synapse schickt nur sie mit.</>}
            {weitere.length > 0 && <> Ohne eigenen Regler: {weitere.map((p) => <code key={p}>{p}</code>)} – unter „Eigene Anfrage-Felder“ setzen.</>}</p>
          {gruppen.map((g) => <section key={g.id} className="an-ep-gruppe" aria-label={g.titel}>
            <h4>{g.titel}</h4>
            <div className="an-formular an-ep-raster">
              {g.felder.map(([k, d]) => <ParamFeld key={k} k={k} d={d} wert={f.parameter[k] ?? ''} wirksam={e?.parameter[k]} frei={reglerFrei(d, gemeldet)}
                setze={(v) => setzeParam(k, v)} />)}
            </div>
          </section>)}
        </div>
      </details>

      <div className="an-ep-knoepfe">
        <button type="submit" className="primary-action" disabled={arbeitet !== null}>{arbeitet === 'speichern' ? 'Speichert …' : e ? 'Speichern' : 'Anlegen'}</button>
        {e && <button type="button" className="secondary-action" disabled={arbeitet !== null} onClick={() => void testen()}>{arbeitet === 'testen' ? 'Teste …' : 'Verbindung testen'}</button>}
      </div>
    </form>

    {rueck && <p className={'ad2-rueck ' + rueck.ton} role="status">{rueck.text}</p>}

    {e && uebernommen.length > 0 && <section className="an-ep-modelle" aria-label="Regeln je Modell">
      <div className="an-ep-zeile"><strong>Regeln je Modell</strong><span className="ad2-klein">Wie oft gleichzeitig, und welche Modelle gesperrt sind, solange es läuft. Mit „Speichern“ übernehmen.</span></div>
      <ul className="an-ep-liste">{uebernommen.map((m) => {
        const r = regeln[m.modell];
        return <li key={m.alias} className="an-ep-regel">
          <div><code>{m.modell}</code><small>{regelText(r)}</small></div>
          <label className="an-ep-zahl">gleichzeitig
            <input inputMode="numeric" value={r?.max_parallel ?? ''} placeholder="beliebig" aria-label={'Gleichzeitig für ' + m.modell}
              onChange={(ev) => { const v = ev.target.value.trim(); setzeParam('modell_regeln', setzeRegel(f.parameter.modell_regeln, m.modell, { max_parallel: v === '' ? undefined : Number(v) })); }} /></label>
          {uebernommen.length > 1 && <div className="an-ep-sperrt" role="group" aria-label={'Sperrt, solange ' + m.modell + ' läuft'}>
            <span>sperrt</span>
            {uebernommen.filter((x) => x.modell !== m.modell).map((x) => {
              const an = r?.sperrt?.includes(x.modell) ?? false;
              return <button key={x.alias} type="button" className="an-chip-lesen an-ep-schalter" aria-pressed={an}
                onClick={() => setzeParam('modell_regeln', setzeRegel(f.parameter.modell_regeln, m.modell, { sperrt: an ? (r?.sperrt ?? []).filter((s) => s !== x.modell) : [...(r?.sperrt ?? []), x.modell] }))}>{x.modell}</button>;
            })}
          </div>}
        </li>;
      })}</ul>
      <p className="ad2-klein">0 = nie starten, 1 = nur einmal. Eine Sperre gilt in beide Richtungen.</p>
    </section>}

    {e && verteilung && <ProjekteUndLast v={verteilung} alle={alleProjekte} onGeaendert={onVerteilung} />}

    {e && <section className="an-ep-modelle" aria-label="Modelle des Endpunkts">
      <div className="an-ep-zeile"><strong>Modelle</strong><span className={'ad2-punkt ' + (tt.ton === 'ok' ? 'ok' : tt.ton === 'fehler' ? 'warn' : 'aus')}>{tt.text}</span></div>
      {modelle.length === 0
        ? <p className="ad2-klein">{test ? 'Der Dienst meldet keine Modelle.' : 'Nach dem Test stehen hier die Modelle des Dienstes.'}</p>
        : <>
          <ul className="an-ep-liste">{modelle.map((m) => <li key={m.id}>
            <label className="an-ep-haken"><input type="checkbox" checked={wahl[m.id] ?? false} onChange={(ev) => setWahl({ ...wahl, [m.id]: ev.target.checked })} />
              <code>{m.id}</code></label>
            <small>{m.kontext ? m.kontext.toLocaleString('de-DE') + ' Tokens' : 'Kontext unbekannt'}{m.parameter ? ' · ' + m.parameter.length + ' Parameter gemeldet' : ''}{m.uebernommen ? ' · übernommen' : ''}</small>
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

/**
 * Abschnitt fuer die Seite Anbindungen; laedt selbst und ist unsichtbar, solange der Schalter aus ist oder der Stand nicht lesbar ist.
 * neu: Zaehler aus dem Seitenkopf (jeder Anstieg oeffnet „Eigener Endpunkt“); onSchalter: ob der Kopf-Knopf sichtbar sein soll.
 */
export function EndpunktAbschnitt({ neu = 0, onSchalter }: { neu?: number; onSchalter?: (an: boolean) => void }) {
  const [daten, setDaten] = useState<EndpunkteAntwort | null>(null);
  const [verteilung, setVerteilung] = useState<VerteilungAntwort | null>(null);
  const ladeVerteilung = useCallback(async () => { try { setVerteilung(await ladeEndpunktVerteilung()); } catch { setVerteilung(null); } }, []);
  /** sitzung: je Oeffnen neu, bleibt beim Anlegen/Testen gleich (Formular und Meldung bleiben stehen). */
  const [dialog, setDialog] = useState<{ id: string | null; sitzung: number } | null>(null);
  const laden = useCallback(async () => { try { setDaten(await ladeEndpunkte()); } catch { setDaten(null); } void ladeVerteilung(); }, [ladeVerteilung]);
  useEffect(() => { void laden(); }, [laden]);
  const an = daten?.schalter.aktiv === true;
  useEffect(() => { onSchalter?.(an); }, [an, onSchalter]);
  const letztesNeu = useRef(neu);
  useEffect(() => { if (neu !== letztesNeu.current) { letztesNeu.current = neu; if (an) setDialog({ id: null, sitzung: Date.now() }); } }, [neu, an]);
  if (!daten || !an) return null;

  const offen = dialog?.id ? daten.endpunkte.find((x) => x.id === dialog.id) ?? null : null;
  const schliessen = () => { setDialog(null); void laden(); };
  const ersetze = (e: EndpunktSicht) => {
    setDaten((alt) => alt && ({ ...alt, endpunkte: alt.endpunkte.some((x) => x.id === e.id) ? alt.endpunkte.map((x) => (x.id === e.id ? e : x)) : [...alt.endpunkte, e] }));
    setDialog((d) => ({ id: e.id, sitzung: d?.sitzung ?? Date.now() }));
  };

  return <>
    <div className="an-abschnitt"><div><h2>Eigene Endpunkte</h2><p>Modelle auf deinen Rechnern oder bei anderen OpenAI-kompatiblen Diensten. Sie laufen über die Synapse-API. Neu über „+ Eigener Endpunkt“ oben.</p></div></div>
    <div className="an-liste">
      {daten.endpunkte.length === 0 && <div className="an-anbieter"><span className="an-kuerzel" aria-hidden="true">EP</span>
        <div><strong>Noch kein Endpunkt</strong><small>z. B. ein Modell im LAN</small></div><div /><div /><span className="switch an-schalter-platz" aria-hidden="true" /></div>}
      {daten.endpunkte.map((e) => {
        const t = testText(e.letzter_test);
        const regeln = (e.parameter.modell_regeln?.wert ?? {}) as Record<string, { max_parallel?: number; sperrt?: string[] }>;
        return <div key={e.id} className={'an-anbieter' + (e.aktiv ? '' : ' aus')} data-endpunkt={e.name}>
          <span className="an-kuerzel" aria-hidden="true">{e.name.slice(0, 2).toUpperCase()}</span>
          <div><strong>{e.anzeige_name ?? e.name}</strong><small>{ART_TEXT[e.art] ?? e.art} · {e.typ}{e.rechner ? ' · ' + e.rechner : ''}</small></div>
          <div className="an-chips">{e.modelle.length
            ? e.modelle.map((m) => <span key={m.alias} className="an-chip-lesen" title={m.alias + ' · ' + regelText(regeln[m.modell])}>{m.modell}</span>)
            : <small>Noch keine Modelle übernommen</small>}</div>
          <div className="an-kosten"><span className={'ad2-punkt ' + (t.ton === 'ok' ? 'ok' : t.ton === 'fehler' ? 'warn' : 'aus')}>{t.text}</span><small><code>{e.basis_url}</code></small>
            {verteilung && <small>{verteilungKurz(verteilung.endpunkte.find((x) => x.id === e.id))}</small>}</div>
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
          {!offen && <p>Trage die Adresse eines OpenAI-kompatiblen Dienstes ein (llama.cpp, vLLM, Ollama, LM Studio, eigenes moo-Programm …). Danach testest du die Verbindung und übernimmst die Modelle.</p>}
          <EndpunktDialog key={dialog.sitzung} daten={daten} e={offen} onGespeichert={ersetze} onGeloescht={schliessen}
            verteilung={verteilung?.endpunkte.find((x) => x.id === offen?.id)} alleProjekte={verteilung?.projekte ?? []} onVerteilung={ladeVerteilung} />
        </div>
      </div>
    </div>}
  </>;
}
