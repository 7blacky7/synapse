/**
 * P29-T3 S3: Abschnitt „CLI-Katalog“ der Seite Anbindungen. Erscheint nur mit Produkt-Schalter cli_katalog (Standard AUS).
 * Auswahl und Installation weiterer Coding-Agent-CLIs je Runtime-Container; installiert wird nur über die Allow-List im Daemon.
 * Proprietäre CLIs sind installierbar, Lizenz-/Konto-Hinweis steht sichtbar daneben (Nutzung entscheidet der User).
 * Schlüssel werden hier NICHT eingegeben (Tresor-Weg ist ein eigener Schritt).
 */
import { useCallback, useEffect, useState } from 'react';
import { fuehreKatalogAktion, ladeKatalog, setzeKatalogAuswahl } from '../../api/anbindungen';
import { aktionsArt, authText, belegText, ergebnisText, kuerzel, lizenzText, statusText, stufeText, type KatalogStand, type KatalogZeile } from './cli-katalog-logik';

const text = (e: unknown): string => (e instanceof Error ? e.message : String(e));
type Aktion = 'install' | 'update' | 'rollback';

export function CliKatalogAbschnitt() {
  const [stand, setStand] = useState<KatalogStand | null>(null);
  const [container, setContainer] = useState<string | null>(null);
  const [meldung, setMeldung] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [ziele, setZiele] = useState<Record<string, string>>({});

  const laden = useCallback(async (c: string | null) => {
    try { setStand(await ladeKatalog(c)); } catch { setStand(null); }
  }, []);
  useEffect(() => { void laden(container); }, [container, laden]);

  if (!stand || !stand.schalter.aktiv) return null;
  const aktuell = container ?? stand.gewaehlt ?? stand.container[0] ?? null;

  const fuehre = async (z: KatalogZeile, aktion: Aktion) => {
    if (!aktuell || busy) return;
    if (aktion === 'install' && z.lizenz_hinweis && !window.confirm(z.anzeige + ': ' + z.lizenz_hinweis + '\nTrotzdem installieren?')) return;
    setBusy(z.id + ':' + aktion);
    setMeldung(z.anzeige + ': ' + (aktion === 'rollback' ? 'Rollback läuft …' : 'wird installiert … (kann einige Minuten dauern)'));
    try {
      const ziel = (ziele[z.id] ?? '').trim() || null;
      if (aktion !== 'rollback') await setzeKatalogAuswahl({ container: aktuell, cli_id: z.id, installieren: true, version_wunsch: ziel });
      const r = await fuehreKatalogAktion({ container: aktuell, cli_id: z.id, aktion, ziel });
      setMeldung(z.anzeige + ': ' + (r.ok ? 'fertig.' : 'fehlgeschlagen – ' + (r.fehler ?? 'unbekannter Fehler')));
      await laden(aktuell);
    } catch (e) { setMeldung(z.anzeige + ': ' + text(e)); }
    finally { setBusy(null); }
  };

  const zeile = (z: KatalogZeile) => {
    const art = aktionsArt(z);
    const a = stand.auswahl.find((x) => x.cli_id === z.id);
    const laeuft = busy !== null && busy.startsWith(z.id + ':');
    return <div key={z.id} className="an-kat-zeile" data-cli={z.id}>
      <span className="an-kuerzel" aria-hidden="true">{kuerzel(z)}</span>
      <div>
        <strong>{z.anzeige}</strong>
        <small>{z.bin_name}{z.paket ? ' · ' + z.paket : ''} · {stufeText(z.treiber_stufe)}</small>
        {z.hinweis && <small className="an-kat-hinweis">{z.hinweis}</small>}
      </div>
      <div>
        <small>{lizenzText(z)}</small>
        {z.lizenz_hinweis && <small className="an-warnung">{z.lizenz_hinweis}</small>}
        <small>Anmeldung: {authText(z.auth_arten)}</small>
        <small>Status: {statusText(z.status)} · Angaben {belegText(z.quelle_beleg)}</small>
      </div>
      <div>
        {art === 'ok' && <>
          <label className="an-kat-ziel">Version<input value={ziele[z.id] ?? a?.version_wunsch ?? ''} placeholder="neueste (latest)" disabled={busy !== null}
            onChange={(e) => setZiele((p) => ({ ...p, [z.id]: e.target.value }))} aria-label={'Version für ' + z.anzeige} /></label>
          <small>{ergebnisText(a)}</small>
        </>}
        {art === 'bestand' && <small>Bestand: wird vom Runtime-Daemon des Containers verwaltet.</small>}
        {art === 'nicht_installierbar' && <small>Noch nicht installierbar: Installer ist nicht freigegeben (Probelauf steht aus).</small>}
      </div>
      <div className="an-kat-knoepfe">
        {art === 'ok' && <>
          <button type="button" className="primary-action" disabled={busy !== null || !aktuell} onClick={() => void fuehre(z, 'install')}>{laeuft && busy?.endsWith(':install') ? 'Läuft …' : 'Installieren'}</button>
          <button type="button" className="secondary-action" disabled={busy !== null || !aktuell} onClick={() => void fuehre(z, 'update')}>Aktualisieren</button>
          <button type="button" className="secondary-action" disabled={busy !== null || !aktuell} onClick={() => void fuehre(z, 'rollback')}>Zurück</button>
        </>}
      </div>
    </div>;
  };

  return <section className="an-kat" aria-label="CLI-Katalog">
    <div className="an-abschnitt">
      <div><h2>CLI-Katalog</h2><p>Weitere Coding-Agent-CLIs in einem Container installieren. Installiert wird nur, was im Daemon freigegeben ist; Schlüssel kommen später aus dem Tresor.</p></div>
      <label className="an-kat-container">Container
        <select value={aktuell ?? ''} onChange={(e) => setContainer(e.target.value)} disabled={busy !== null} aria-label="Container für den CLI-Katalog">
          {stand.container.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </label>
    </div>
    {meldung && <div className="an-hinweis" role="status">{meldung}</div>}
    <div className="an-kat-liste">{stand.katalog.map(zeile)}</div>
  </section>;
}
