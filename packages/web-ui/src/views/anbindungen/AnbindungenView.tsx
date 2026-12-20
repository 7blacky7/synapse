/**
 * P30-T3: Seite „Anbindungen“ (Container & APIs) nach der abgenommenen Demo, account-weit. Produkt-Schalter anbindungen_seite
 * (Sidebar-Eintrag, Neustart, Logs). Modellfreigaben wirken mit anbindungen_freigaben; AUS wird angezeigt.
 * Abgleich-Leiste und Preisaenderungen: P30-T4 (anbindungen_abgleich). Noch nicht enthalten (kein Backend): Verschieben auf einen anderen Rechner.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { PageHeader } from '../../components/gemeinsam/PageHeader';
import { Switch } from '../../components/gemeinsam/Switch';
import { AgentRuntimeControl } from '../../components/CodexRuntimeControl';
import { ApiKeyFeld } from '../../components/ApiKeyFeld';
import type { ApiBudgetStand, ApiKeyStand } from '../../components/api-budget-logik';
import { ladeAbgleich, ladeApiStand, ladeCliContainerZustand, ladeContainer, ladeKosten, ladeLogs, ladeModelle, sendeApiKey, setzeGoogleModellpreis, setzeFreigabe, starteAbgleich, starteNeu, ladeBudgets, setzeBudget, setzeSchwelle } from '../../api/anbindungen';
import {
  anbieterKosten, agyAnbindungAnzeige, anmeldungText, chipAn, dauerText, eingerichtet, gruppiereKarten, kennzahlen, kontextText, rechnerText, speicherAnteil, speicherText,
  startartText, statusText, usdText, abgleichHinweise, guthabenText, schwelleEingabe, aenderungText, zeitText, budgetEingabe, budgetZeileAnbieter, type AbgleichStand, type BudgetStandAnbieter, type AnbindungAnbieter, type AnbindungContainer, type AnbindungModell, type ApiKosten,
} from './anbindungen-logik';
import { VeniceKeyFeld } from './VeniceKeyFeld';
import { CliKatalogAbschnitt } from './CliKatalogAbschnitt';
import { EndpunktAbschnitt } from './EndpunktAbschnitt';
import { ContainerDialog } from './ContainerDialog';
import { KontingentWoche } from './KontingentWoche';
import { KontingentWochen } from './KontingentWochen';
import { alterText, kontingentDebugText } from './kontingent-logik';
import type { CliLadeErgebnis } from './cli-container-logik';
import { agyModelleHinweis, gruppiereAgyModelle } from './agy-modelle-logik';
import { ApiDialog } from './ApiDialog';
import { ModellListe } from './ModellListe';
import { PREIS_HINWEIS, preisStatus } from './modell-liste-logik';
import './anbindungen.css';

type Dialog = { art: 'container' } | { art: 'api'; nur?: string; name?: string } | { art: 'logs'; name: string; text: string } | { art: 'budget'; anbieter: string; name: string; betrag: string; zeitraum: string } | null;
interface Stand {
  container: AnbindungContainer[]; anbieter: AnbindungAnbieter[]; freigabenWirken: boolean; freigabenQuelle: string; aktionenAn: boolean; containerAnsicht: boolean;
  kosten: ApiKosten | null; budget: ApiBudgetStand | null; apiKey: ApiKeyStand | null; abgleich: AbgleichStand | null; anbieterBudgets: BudgetStandAnbieter | null;
}

const KUERZEL: Record<string, string> = { claude: 'CC', codex: 'CX', agy: 'AG', 'anthropic-api': 'AN', 'openrouter-api': 'OR', 'deepseek-api': 'DS', 'venice-api': 'VN' };
const text = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function AnbindungenView({ project }: { project?: string }) {
  const [stand, setStand] = useState<Stand | null>(null);
  const [fehler, setFehler] = useState('');
  const [meldung, setMeldung] = useState('');
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);
  /** P33: Kopf-Knopf „+ Eigener Endpunkt“ (sichtbar nur mit Schalter modell_endpunkte; der Abschnitt meldet ihn) und Oeffnen-Zaehler. */
  const [endpunkteAn, setEndpunkteAn] = useState(false);
  const [endpunktNeu, setEndpunktNeu] = useState(0);
  const [preise, setPreise] = useState<Record<string, boolean>>({});
  const [preiseAlle, setPreiseAlle] = useState<Record<string, boolean>>({});
  const [cliStand, setCliStand] = useState<(CliLadeErgebnis & { project: string }) | null>(null);
  const anfragenNr = useRef(0);
  const seitenAnfragenNr = useRef(0);
  const letzteAktualisierung = useRef<string | null>(null);
  const agyAnbieter = stand?.anbieter.find((a) => a.art === 'cli' && a.id === 'agy');
  const cli = cliStand?.project === project ? cliStand : null;
  const kontingent = cli?.antwort?.kontingent ?? null;
  const agyModelle = cli?.antwort?.agy_modelle ?? null;

  /**
   * P29-T23: Wochenlimit je CLI aus dem vorhandenen Stand (cli-container-zustand, Feld kontingent, dieselbe Quelle wie die Kontingent-Zeile im Container-Dialog).
   * Nur lesen, nie mit 'neu' (keine neue Messung): einmal beim Oeffnen und nach dem Schliessen eines Dialogs, nicht im 30-s-Takt der Seite.
   */
  const ladeKontingent = useCallback(async () => {
    const nr = ++anfragenNr.current;
    if (!project) return;
    const r = await ladeCliContainerZustand(project);
    if (nr === anfragenNr.current) setCliStand({ ...r, project });
  }, [project]);
  useEffect(() => { void ladeKontingent(); }, [ladeKontingent]);
  // P29-T27: laeuft die Lesung der Modellliste gerade im Hintergrund, einmal spaeter nachsehen (endet, sobald sie fertig oder fehlgeschlagen ist).
  useEffect(() => {
    if (agyModelle?.grund !== 'wird_gelesen') return undefined;
    const t = window.setTimeout(() => void ladeKontingent(), 8000);
    return () => window.clearTimeout(t);
  }, [agyModelle, ladeKontingent]);

  const laden = useCallback(async () => {
    const nr = ++seitenAnfragenNr.current;
    try {
      const [c, m, kosten, api, abgleich, anbieterBudgets] = await Promise.all([ladeContainer(), ladeModelle(), ladeKosten().catch(() => null), ladeApiStand().catch(() => null), ladeAbgleich().catch(() => null), ladeBudgets().catch(() => null)]);
      if (nr !== seitenAnfragenNr.current) return;
      setStand({ container: c.container, anbieter: m.anbieter, freigabenWirken: m.schalter.aktiv, freigabenQuelle: m.schalter.quelle, aktionenAn: c.schalter.aktiv, containerAnsicht: c.container_ansicht?.aktiv === true,
        kosten, budget: api?.budget ?? null, apiKey: api?.api_key ?? null, abgleich, anbieterBudgets });
      setFehler('');
    } catch (e) { if (nr === seitenAnfragenNr.current) setFehler(text(e)); }
  }, []);
  useEffect(() => {
    void laden();
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') void laden(); }, 30_000);
    return () => window.clearInterval(t);
  }, [laden]);

  // Die Kontingentroute kennt den neuen Messzeitpunkt. Die Chips samt Freigaben kommen weiterhin aus dem accountweiten Katalog.
  const agyGelesenAm = agyModelle?.gelesen_am;
  useEffect(() => {
    if (!agyGelesenAm || !agyAnbieter || letzteAktualisierung.current === agyGelesenAm) return;
    if (agyAnbieter.stand && agyAnbieter.stand >= agyGelesenAm) return;
    letzteAktualisierung.current = agyGelesenAm;
    void laden();
  }, [agyGelesenAm, agyAnbieter, laden]);

  const tue = async (aktion: () => Promise<unknown>, erfolg: string): Promise<boolean> => {
    setBusy(true);
    setMeldung('');
    try { await aktion(); setMeldung(erfolg); await laden(); return true; }
    catch (e) { setMeldung(text(e)); return false; }
    finally { setBusy(false); }
  };

  const umschalten = (a: AnbindungAnbieter, m: AnbindungModell) => {
    const an = chipAn(m, stand?.freigabenWirken === true);
    const preis = preisStatus(m, a.art, a.id);
    const frage = preis !== 'ok'
      ? m.modell + ' für den ganzen Account freischalten?\n' + PREIS_HINWEIS[preis] + '\nDie Freigabe wirkt erst, wenn ein Preis vorliegt.'
      : m.modell + ' für den ganzen Account freischalten?\nKostenpflichtig: '
        + usdText(m.preis_ein) + ' Eingabe / ' + usdText(m.preis_aus) + ' Ausgabe je 1 Mio. Tokens, begrenzt durch das API-Budget.';
    if (!an && a.art === 'api' && a.id !== 'ollama-api' && !window.confirm(frage)) return;
    void tue(() => setzeFreigabe(a.id, m.modell, !an), m.name + (an ? ' gesperrt.' : ' freigeschaltet.'));
  };
  const googlePreis = (m: AnbindungModell) => {
    const eingabe = window.prompt('Gemini-Eingabepreis in USD je 1 Mio. Tokens. Bei gestaffelten Tarifen die höchste einschlägige Stufe eintragen.', String(m.preis_ein ?? ''));
    if (eingabe === null) return;
    const ausgabe = window.prompt('Gemini-Ausgabepreis in USD je 1 Mio. Tokens einschließlich Thinking-Tokens.', String(m.preis_aus ?? ''));
    if (ausgabe === null) return;
    const [ein, aus] = [eingabe, ausgabe].map(wert => Number(wert.trim().replace(',', '.')));
    if (![ein, aus].every(wert => Number.isFinite(wert) && wert >= 0.0001)) {
      setMeldung('Für Gemini zwei positive Preise je 1 Mio. Tokens eingeben.');
      return;
    }
    void tue(() => setzeGoogleModellpreis(m.modell, ein, aus), 'Gemini-Preise gespeichert.');
  };
  const logs = async (c: AnbindungContainer) => {
    if (!c.runtime) return;
    setDialog({ art: 'logs', name: c.name, text: 'Lädt …' });
    try { const r = await ladeLogs(c.runtime); setDialog({ art: 'logs', name: c.name, text: r.text || 'Keine Ausgabe.' }); }
    catch (e) { setDialog({ art: 'logs', name: c.name, text: text(e) }); }
  };
  const neustart = (c: AnbindungContainer) => {
    if (!c.runtime || !window.confirm(c.name + ' neu starten? Laufende Sitzungen in diesem Container werden unterbrochen.')) return;
    void tue(() => starteNeu(c.runtime!), c.name + ' neu gestartet.');
  };

  const budgetSpeichern = async () => {
    if (dialog?.art !== 'budget') return;
    const grenze = budgetEingabe(dialog.betrag);
    if (grenze === undefined) { setMeldung('Bitte einen Betrag ab 0,01 $ eingeben oder das Feld leeren.'); return; }
    if (await tue(() => setzeBudget(dialog.anbieter, grenze, dialog.zeitraum), grenze === null ? 'Anbieter-Budget entfernt.' : 'Anbieter-Budget gespeichert.')) setDialog(null);
  };
  /** Für den API-Dialog: null bei Erfolg, sonst der echte Fehlertext (der Dialog zeigt ihn selbst an). */
  const sendeMitText = async (pfad: string, methode: string, body: Record<string, unknown>, erfolg: string): Promise<string | null> => {
    setBusy(true); setMeldung('');
    try { await sendeApiKey(pfad, methode, body); setMeldung(erfolg); await laden(); return null; }
    catch (e) { const t = text(e); setMeldung(t); return t; }
    finally { setBusy(false); }
  };
  const dialogTitel = dialog?.art === 'container' ? 'Container hinzufügen' : dialog?.art === 'api' ? (dialog.nur ? 'Einstellungen · ' + (dialog.name ?? '') : 'API hinzufügen')
    : dialog?.art === 'budget' ? 'Budget · ' + dialog.name : dialog?.art === 'logs' ? 'Logs · ' + dialog.name : '';

  const kopf = <PageHeader eyebrow="Für alle Projekte" title="Anbindungen"
    description="Container und APIs: Container sind die Orte, an denen gerechnet wird – auf welchem Rechner, wie gestartet, wie ausgelastet. APIs sind Anbieter mit Schlüssel. Nur freigeschaltete Modelle erscheinen beim Modellwechsel."
    action={<div className="an-kopfknoepfe">
      <button type="button" className="secondary-action" onClick={() => setDialog({ art: 'container' })}>+ Container hinzufügen</button>
      <button type="button" className="primary-action" onClick={() => setDialog({ art: 'api' })}>+ API hinzufügen</button>
      {endpunkteAn && <button type="button" className="secondary-action" onClick={() => setEndpunktNeu((n) => n + 1)}>+ Eigener Endpunkt</button>}
    </div>} />;

  if (!stand) {
    return <div className="standard-page anbindungen-page">{kopf}<div className="an-hinweis" role="status">{fehler || 'Anbindungen werden geladen …'}</div></div>;
  }

  const z = kennzahlen(stand.container, stand.anbieter);
  const container = gruppiereKarten(stand.container.filter(eingerichtet));
  const hatCli = container.some((c) => c.art === 'cli');
  const gruppe = (art: 'cli' | 'api') => stand.anbieter.filter((a) => a.art === art);

  const agy = agyAnbindungAnzeige(!!project, cli?.antwort ?? null, agyAnbieter);
  const agyDebug = [
    'anbindungen_freigaben ' + (stand.freigabenWirken ? 'AN' : 'AUS') + ' (' + stand.freigabenQuelle + ')',
    agyAnbieter?.stand ? 'Modellkatalog ' + zeitText(agyAnbieter.stand) : 'Kein Zeitpunkt im Modellkatalog',
    agy.geprueftAm ? 'Anmeldung geprüft ' + zeitText(agy.geprueftAm) : 'Kein Zeitpunkt der Anmeldeprüfung',
    kontingentDebugText(agy.kontingent, 'agy') ?? (cli?.fehler ? 'Kontingent ' + cli.fehler.code : 'Kontingentstand fehlt'),
  ].join(' · ');
  const zeile = (a: AnbindungAnbieter) => {
    const an = a.eintrag !== false;
    const verbraucht = a.art === 'api' ? anbieterKosten(a, stand.kosten) : null;
    const eigenes = stand.anbieterBudgets?.budgets.find((x) => x.anbieter === a.id) ?? null;
    const wirksam = stand.anbieterBudgets?.schalter.aktiv === true;
    return <div key={a.id}>
      <div className={'an-anbieter' + (an ? '' : ' aus')} data-anbieter={a.id} title={a.id === 'agy' ? agyDebug : undefined}>
        <span className="an-kuerzel" aria-hidden="true">{KUERZEL[a.id] ?? a.name.slice(0, 2).toUpperCase()}</span>
        <div>
          <strong>{a.name}</strong>
          <small>{a.modelle.filter((m) => chipAn(m, stand.freigabenWirken)).length} von {a.modelle.length} Modellen · {a.art === 'cli' ? (a.id === 'agy' ? agy.anmeldung : anmeldungText(a.anmeldung)) : a.id === 'ollama-api' ? 'lokaler Modell-Endpunkt' : a.anmeldung === 'authenticated' ? 'Schlüssel vorhanden' : 'kein Schlüssel'}</small>
          {a.modelle.length > 0 && <button type="button" className="an-link" aria-expanded={!!preise[a.id]} onClick={() => setPreise((p) => ({ ...p, [a.id]: !p[a.id] }))}>{preise[a.id] ? '▾ Preise ausblenden' : '▸ Preise je Modell'}</button>}
        </div>
        <div className="an-chips">
          <ModellListe anbieter={a} an={(m) => chipAn(m, stand.freigabenWirken)} busy={busy} umschalten={(m) => umschalten(a, m)} />
          {!a.modelle.length && <small>{a.id === 'ollama-api' ? 'Unter Modell-Endpunkte den Typ Ollama wählen, testen und Modelle übernehmen.' : a.grund_code ? 'Keine Modellliste: ' + a.grund_code.replace(/_/g, ' ') + '.' : 'Keine Modelle.'}</small>}
          {a.id === 'agy' && <small>{agyModelleHinweis(agyModelle, alterText)}</small>}
        </div>
        <div className="an-kosten">
          {a.art === 'cli' ? <><span>Im Abo</span><small>keine Einzelabrechnung</small>{(a.id === 'claude' || a.id === 'codex') && <KontingentWoche k={kontingent} runtime={a.id} />}{a.id === 'agy' && <KontingentWochen k={agy.kontingent} runtime="agy" />}</>
            : <><span><b>{usdText(verbraucht)}</b> diesen Monat</span><small>{stand.budget?.gesetzt ? 'Budget ' + usdText(stand.budget.grenze_usd) + ' je ' + (stand.budget.zeitraum === 'tag' ? 'Tag' : stand.budget.zeitraum === 'woche' ? 'Woche' : 'Monat') + ' (alle APIs)' : 'kein Budget: keine kostenpflichtigen Aufrufe'}</small>{guthabenText(stand.abgleich, a.id) && <small className={guthabenText(stand.abgleich, a.id)?.warnung ? 'an-warnung' : undefined}>{guthabenText(stand.abgleich, a.id)?.text}</small>}
              {eigenes && <><span className={'an-balken ' + eigenes.stufe}><i style={{ width: Math.min(100, eigenes.prozent) + '%' }} /></span><small>{budgetZeileAnbieter(eigenes, wirksam)}</small></>}
              {a.id !== 'ollama-api' && <button type="button" className="an-link" onClick={() => setDialog({ art: 'api', nur: a.id, name: a.name })}>Einstellungen</button>}
              {stand.anbieterBudgets && <button type="button" className="an-link" onClick={() => setDialog({ art: 'budget', anbieter: a.id, name: a.name, betrag: eigenes ? String(eigenes.grenze_usd).replace('.', ',') : '', zeitraum: eigenes?.zeitraum ?? 'monat' })}>{eigenes ? 'Anbieter-Budget ändern' : '+ Anbieter-Budget'}</button>}</>}
          {abgleichHinweise(stand.abgleich, a.id).map((h) => <small key={h} className="an-warnung">{h}</small>)}
        </div>
        <Switch checked={an} label={a.name + ' für den ganzen Account ' + (an ? 'sperren' : 'zulassen')}
          onChange={(wert) => { if (!busy) void tue(() => setzeFreigabe(a.id, null, wert ? null : false), a.name + (wert ? ' wieder zugelassen.' : ' gesperrt.')); }} />
      </div>
      {preise[a.id] && <div className="an-preise">
        <div className="an-preiszeile kopf"><span>Modell</span><span>Eingabe</span><span>Ausgabe</span><span>Kontext</span><span>Seit letztem Abgleich</span><span>Status</span></div>
        {(preiseAlle[a.id] ? a.modelle : a.modelle.slice(0, 20)).map((m) => <div key={m.modell} className="an-preiszeile"><span><b>{m.modell}</b></span><span>{usdText(m.preis_ein)}</span><span>{usdText(m.preis_aus)}</span>
          <span>{kontextText(m.kontext)}</span><span className={'an-' + aenderungText(stand.abgleich, a.id, m.modell).richtung}>{aenderungText(stand.abgleich, a.id, m.modell).text}</span><span>{chipAn(m, stand.freigabenWirken) ? <em>frei</em> : 'gesperrt'}{a.id === 'google-api' && <button type="button" className="an-link" disabled={busy} onClick={() => googlePreis(m)}>Preis setzen</button>}</span></div>)}
        {!preiseAlle[a.id] && a.modelle.length > 20 && <button type="button" className="an-link" onClick={() => setPreiseAlle((p) => ({ ...p, [a.id]: true }))}>Alle {a.modelle.length} Modelle anzeigen</button>}
        <p>{a.art === 'cli' ? 'Im Abo ohne Einzelabrechnung; die CLI nennt keine Preise.' : 'Preise je 1 Mio. Tokens laut Modell-Registry. Abgerechnet wird über deinen Schlüssel.'}</p>
      </div>}
    </div>;
  };

  return <div className="standard-page anbindungen-page">
    {kopf}
    <div className="overview-strip">
      <div><span>Container</span><strong>{z.container}</strong><small>{z.laufen} laufen</small></div>
      <div><span>Rechner</span><strong>{z.rechner}</strong><small>mit Containern</small></div>
      <div><span>APIs</span><strong>{z.apis}</strong><small>angebunden</small></div>
      <div><span>API-Kosten diesen Monat</span><strong>{usdText(stand.kosten?.gesamt.usd ?? null)}</strong><small>{stand.budget?.gesetzt ? 'Budget ' + usdText(stand.budget.grenze_usd) : 'kein Budget gesetzt'}</small></div>
    </div>
    {stand.abgleich && <div className="an-abgleich">
      <span>Modelle, Preise und Guthaben abgeglichen: <b>{zeitText(stand.abgleich.zeitpunkt)}</b>
        {stand.abgleich.schalter.aktiv ? stand.abgleich.naechster_ab ? ' · nächster Abgleich ab ' + zeitText(stand.abgleich.naechster_ab) : ''
          : ' · automatischer Abgleich ist aus (Schalter anbindungen_abgleich)'}</span>
      {stand.abgleich.aenderungen.length > 0 && <em>{stand.abgleich.aenderungen.length} Preisänderung{stand.abgleich.aenderungen.length > 1 ? 'en' : ''} – bitte prüfen</em>}
      {stand.abgleich.preise_fehler && <em>Preisabruf fehlgeschlagen: {stand.abgleich.preise_fehler}</em>}
      <button type="button" className="secondary-action" disabled={busy || !stand.abgleich.schalter.aktiv} onClick={() => void tue(starteAbgleich, 'Abgleich abgeschlossen.')}>Jetzt abgleichen</button>
      {stand.abgleich.guthaben_schwelle_usd !== undefined && <label className="an-schwelle" title="Unter diesem Guthaben beim Anbieter kommt ein Hinweis in die Inbox (0 = aus). Wirkt mit dem Schalter anbindungen_budget.">Guthaben-Warnung unter
        <input type="number" min={0} max={100000} step={1} inputMode="numeric" key={stand.abgleich.guthaben_schwelle_usd} defaultValue={stand.abgleich.guthaben_schwelle_usd} disabled={busy}
          aria-label="Warnschwelle fürs Anbieter-Guthaben in Dollar"
          onBlur={(e) => { const n = schwelleEingabe(e.target.value); if (n !== undefined && n !== stand.abgleich?.guthaben_schwelle_usd) void tue(() => setzeSchwelle(n), 'Warnschwelle gespeichert.'); else if (n === undefined) e.target.value = String(stand.abgleich?.guthaben_schwelle_usd ?? 0); }} /> $
        {stand.anbieterBudgets?.schalter.aktiv !== true && <small>wirkt erst mit Schalter anbindungen_budget</small>}</label>}
    </div>}
    {fehler && <div className="an-hinweis fehler" role="status">Stand nicht aktuell: {fehler}</div>}
    {meldung && <div className="an-hinweis" role="status">{meldung}</div>}
    {!stand.freigabenWirken && <div className="an-hinweis">Freigaben werden gespeichert, wirken aber noch nicht (Schalter anbindungen_freigaben ist aus).</div>}

    <div className="an-abschnitt"><div><h2>Container</h2><p>Wo und wie gerechnet wird.</p></div></div>
    <div className="an-raster">
      {container.map((c) => {
        const anteil = speicherAnteil(c.ram_bytes, c.ram_grenze_bytes);
        return <article key={c.name} className={'an-container' + (c.status === 'running' ? '' : ' ruht')} data-container={c.runtime ?? 'api'}>
          <header><i className={c.status === 'running' ? 'an-punkt an' : 'an-punkt'} /><strong>{c.art === 'cli' && !c.geteilt ? 'CLI-Container · ' + c.name : c.name}</strong><span>{statusText(c.status)}</span></header>
          <div className="an-ort">Lebt auf <b>{rechnerText(c)}</b> · {startartText(c)}{c.geteilt ? ' · Gemeinsamer CLI-Container' : ''}</div>
          <dl className="an-werte">
            <div><dt>Laufzeit</dt><dd>{dauerText(c.laufzeit_s)}</dd></div>
            <div><dt>{c.art === 'cli' ? 'Besetzt von' : 'API-Läufe'}</dt><dd>{c.agenten ?? '–'}</dd></div>
            <div title={c.messung_grund ?? ''}><dt>Arbeitsspeicher</dt><dd>{speicherText(c.ram_bytes, c.ram_grenze_bytes)}</dd>{anteil !== null && <span className="an-balken"><i style={{ width: anteil + '%' }} /></span>}</div>
          </dl>
          <div className="an-clis">
            {c.clis.map((cli) => <div key={cli.runtime}>{cli.name}{cli.version ? ' ' + cli.version : ''}<span className={cli.anmeldung === 'authenticated' ? 'ok' : 'offen'}>{anmeldungText(cli.anmeldung)}</span></div>)}
            {c.art === 'api' && <div>Nutzt die angebundenen APIs<span className="ok">{z.apis} aktiv</span></div>}
          </div>
          <footer>
            {c.aktionen.includes('logs') && <button type="button" className="secondary-action" disabled={!stand.aktionenAn} onClick={() => void logs(c)}>Logs</button>}
            {c.aktionen.includes('neustart') && <button type="button" className="secondary-action" disabled={busy || !stand.aktionenAn} onClick={() => neustart(c)}>Neu starten</button>}
            <code>{c.image ?? ''}</code>
          </footer>
        </article>;
      })}
    </div>
    {!hatCli && <div className="an-leer"><span className="eyebrow">Noch kein CLI-Container</span><h3>Wo sollen die Abo-CLIs laufen?</h3>
      <p>Ein CLI-Container führt Claude Code oder Codex mit deinem Abo aus. Nach dem Einrichten meldest du dich einmal im Login-Terminal an.</p>
      <button type="button" className="secondary-action" onClick={() => setDialog({ art: 'container' })}>+ Container hinzufügen</button></div>}

    <div className="an-abschnitt"><div><h2>Modelle in den CLI-Containern</h2><p>Kommen aus deinen Abos. Ein Klick auf ein Modell schaltet es frei oder sperrt es.</p></div></div>
    <div className="an-liste">{gruppe('cli').map(zeile)}
      {cli?.antwort && !agyAnbieter && <div className="an-anbieter" data-anbieter="antigravity" title={agyDebug}>
        <span className="an-kuerzel" aria-hidden="true">AG</span>
        <div><strong>Antigravity</strong><small>{agy.anmeldung}</small></div>
        <div className="an-chips">
          {gruppiereAgyModelle(agyModelle?.modelle ?? []).map((g) => <span key={g.name} className="an-chip-lesen" data-agy-modell={g.ids[0]} title={g.varianten.length ? 'Varianten: ' + g.varianten.join(' · ') : undefined}>{g.name}</span>)}
          <small>{agyModelleHinweis(agyModelle, alterText)}</small>
        </div>
        <div className="an-kosten"><span>Im Abo</span><small>keine Einzelabrechnung</small><KontingentWochen k={agy.kontingent} runtime="agy" /></div>
        <span className="switch an-schalter-platz" aria-hidden="true" />
      </div>}
    </div>
    <div className="an-abschnitt"><div><h2>APIs</h2><p>Anbieter mit Schlüssel. Sie laufen über die Synapse-API.</p></div><button type="button" className="secondary-action" onClick={() => setDialog({ art: 'api' })}>+ API hinzufügen</button></div>
    <div className="an-liste">{gruppe('api').map(zeile)}</div>
    <EndpunktAbschnitt neu={endpunktNeu} onSchalter={setEndpunkteAn} />
    <CliKatalogAbschnitt />

    {dialog && <div className="an-schleier" onPointerDown={(e) => { if (e.target === e.currentTarget) { setDialog(null); if (dialog.art === 'container') { void laden(); void ladeKontingent(); } } }}>
      <div className={'an-dialog' + (dialog.art === 'logs' ? ' breit' : '')} role="dialog" aria-modal="true"
        aria-label={dialogTitel}>
        <header><strong>{dialogTitel}</strong>
          <button type="button" aria-label="Schließen" onClick={() => { setDialog(null); void laden(); void ladeKontingent(); }}>×</button></header>
        <div className="an-dialog-inhalt">
          {dialog.art === 'container' && (stand.containerAnsicht
            ? <ContainerDialog project={project} onGeaendert={() => void laden()} />
            : <>
              <p>Heute gibt es je CLI genau einen Container. Richte ihn ein, starte ihn und melde dich im Login-Terminal an.</p>
              <AgentRuntimeControl runtime="claude" compact />
              <AgentRuntimeControl runtime="codex" compact />
            </>)}
          {dialog.art === 'api' && (stand.containerAnsicht || dialog.nur === 'google-api') && <ApiDialog anbieter={gruppe('api')} apiKey={stand.apiKey}
            modus={dialog.nur ? 'einstellungen' : 'hinzufuegen'} nur={dialog.nur}
            onFertig={(name) => { setDialog(null); setMeldung('API hinzugefügt: ' + name + '.'); void laden(); }}
            senden={sendeMitText} onGeaendert={() => void laden()} />}
          {dialog.art === 'api' && !stand.containerAnsicht && dialog.nur !== 'google-api' && <>
            <p>Die Schlüssel für Anthropic und Venice werden hier hinterlegt und verschlüsselt auf dem Server gespeichert, nie im Chat. OpenRouter und DeepSeek lesen ihren Schlüssel aus der Server-Umgebung (SYNAPSE_OPENROUTER_API_KEY, SYNAPSE_DEEPSEEK_API_KEY).</p>
            {gruppe('api').map((a) => <div key={a.id} className="an-apizeile"><span className="an-kuerzel">{KUERZEL[a.id]}</span><strong>{a.name}</strong><small>{a.anmeldung === 'authenticated' ? 'angebunden' : 'kein Schlüssel'}</small></div>)}
            {stand.apiKey && <ApiKeyFeld stand={stand.apiKey} grundOk busy={busy} senden={(pfad, methode, body, erfolg) => tue(() => sendeApiKey(pfad, methode, body), erfolg)} />}
            <VeniceKeyFeld onGeaendert={() => void laden()} />
            <ApiDialog anbieter={gruppe('api')} apiKey={stand.apiKey} modus="einstellungen" nur="google-api" senden={sendeMitText} onGeaendert={() => void laden()} />
            {meldung && <p role="status">{meldung}</p>}
          </>}
          {dialog.art === 'logs' && <pre>{dialog.text}</pre>}
          {dialog.art === 'budget' && <>
            <p>Gilt zusätzlich zum API-Budget für alle Anbieter und kann es nur enger machen. Warnung ab 80 und 90 %, Sperre bei 100 %. Leeres Feld entfernt das Anbieter-Budget.</p>
            <div className="an-formular">
              <label>Betrag in $<input inputMode="decimal" value={dialog.betrag} onChange={(e) => setDialog({ ...dialog, betrag: e.target.value })} /></label>
              <label>je<select value={dialog.zeitraum} onChange={(e) => setDialog({ ...dialog, zeitraum: e.target.value })}><option value="tag">Tag</option><option value="woche">Woche</option><option value="monat">Monat</option></select></label>
              <button type="button" className="primary-action" disabled={busy} onClick={() => void budgetSpeichern()}>Speichern</button>
            </div>
            {meldung && <p role="status">{meldung}</p>}
          </>}
        </div>
      </div>
    </div>}
  </div>;
}
