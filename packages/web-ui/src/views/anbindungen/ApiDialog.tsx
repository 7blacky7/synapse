/**
 * Dialog „API hinzufuegen“ (Produkt-Schalter anbindungen_container_ansicht; AUS = alte Ansicht in AnbindungenView).
 * Aufbau: nur die Anbieterliste. Ein Klick auf einen Anbieter klappt GENAU dessen Bereich auf (Akkordeon, immer nur einer offen).
 * Im Bereich: Schluesselstatus, ein Eingabefeld mit den Aktionen direkt daneben, Testergebnis inline, Erweitert (nur Anthropic).
 * Anbieter mit Schluessel aus der Server-Umgebung zeigen nur ihren Status, keine Eingabe.
 * Schluesselwerte gehen genau einmal an den Server und werden danach aus dem Feld geloescht; die Oberflaeche bekommt sie nie zurueck.
 * Routen wie bisher (Anthropic /api/main-agent/api/key*, Venice /api/anbindungen/venice-key*).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '../../api/auth';
import { ladeVeniceKey, sendeVeniceKey, testeVeniceKey, ladeGoogleKey, sendeGoogleKey, testeGoogleKey, type GoogleKeyStand } from '../../api/anbindungen';
import { apiKeyFormOk, apiKeyTestText, type ApiKeyStand, type ApiKeyTest } from '../../components/api-budget-logik';
import { veniceKeyFormOk, veniceKeyTestText, type VeniceKeyStand } from './venice-key-logik';
import { API_ANBIETER_INFO, hinzufuegenListe, sortiereApiAnbieter, type AngebundenStand, type ApiAnbieterInfo } from './api-dialog-logik';
import type { AnbindungAnbieter } from './anbindungen-logik';
import './api-dialog.css';

/** Liefert null bei Erfolg, sonst den Fehlertext (wird im Dialog angezeigt). */
type Senden = (pfad: string, methode: string, body: Record<string, unknown>, erfolg: string) => Promise<string | null>;
type Ton = 'ok' | 'warn' | 'aus';
interface Rueckmeldung { ton: 'ok' | 'fehler'; text: string }

const text = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const KUERZEL: Record<string, string> = { 'anthropic-api': 'AN', 'venice-api': 'VN', 'openrouter-api': 'OR', 'deepseek-api': 'DS' };

/** Einheitlicher Stand eines Schluessels, egal von welchem Anbieter. */
interface Stand {
  vorhanden: boolean; quelle: 'webui' | 'env' | null; letzte4: string | null;
  eingabeAn: boolean; tresorDa: boolean; gespeichert: boolean;
}

function statusVon(info: ApiAnbieterInfo, s: Stand | null, anmeldung: string): { text: string; ton: Ton } {
  if (info.art === 'umgebung') return anmeldung === 'authenticated' ? { text: 'Verbunden', ton: 'ok' } : { text: 'Kein Schlüssel', ton: 'aus' };
  if (!s) return { text: '…', ton: 'aus' };
  if (!s.vorhanden) return { text: 'Kein Schlüssel', ton: 'aus' };
  return { text: 'Verbunden', ton: 'ok' };
}

function Schluesselbereich({ info, stand, anmeldung, ladefehler, formOk, speichern, testen, entfernen, eingabeSchalten, erweitert }: {
  info: ApiAnbieterInfo; stand: Stand | null; anmeldung: string; ladefehler?: boolean;
  formOk: (v: string) => boolean;
  speichern: (key: string) => Promise<string | null>;
  testen: () => Promise<Rueckmeldung>;
  entfernen: () => Promise<string | null>;
  eingabeSchalten: (an: boolean) => Promise<string | null>;
  erweitert?: React.ReactNode;
}) {
  const [wert, setWert] = useState('');
  const [arbeitet, setArbeitet] = useState<null | 'speichern' | 'testen' | 'entfernen' | 'schalter'>(null);
  const [rueck, setRueck] = useState<Rueckmeldung | null>(null);
  const [sicher, setSicher] = useState(false);
  const feld = useRef<HTMLInputElement>(null);
  useEffect(() => { feld.current?.focus(); }, []);

  const lauf = async (art: NonNullable<typeof arbeitet>, f: () => Promise<Rueckmeldung>) => {
    setArbeitet(art); setRueck(null);
    try { setRueck(await f()); } catch (e) { setRueck({ ton: 'fehler', text: text(e) }); } finally { setArbeitet(null); }
  };
  const alsRueck = (fehler: string | null, ok: string): Rueckmeldung => (fehler ? { ton: 'fehler', text: fehler } : { ton: 'ok', text: ok });

  if (info.art === 'umgebung') {
    return <div className="ad2-inhalt">
      <p className="ad2-zeile">{anmeldung === 'authenticated' ? 'Der Schlüssel kommt aus der Server-Umgebung und ist aktiv.' : 'Kein Schlüssel in der Server-Umgebung gefunden.'}</p>
      <p className="ad2-klein">Ändern auf dem Server über die Variable <code>{info.env}</code>.</p>
    </div>;
  }
  if (!stand) {
    return <div className="ad2-inhalt">{ladefehler
      ? <p className="ad2-rueck fehler" role="alert">Der Schlüsselstand konnte nicht gelesen werden. Bitte später erneut versuchen.</p>
      : <p className="ad2-klein">Stand wird gelesen …</p>}</div>;
  }

  const gueltig = formOk(wert.trim());
  const speichernKnopf = async () => {
    const key = wert.trim(); setWert('');
    await lauf('speichern', async () => alsRueck(await speichern(key), stand.gespeichert ? 'Schlüssel ersetzt.' : 'Schlüssel gespeichert.'));
  };

  return <div className="ad2-inhalt">
    <div className="ad2-status">
      {stand.vorhanden
        ? <span>Schlüssel <code>••••{stand.letzte4 ?? ''}</code> · {stand.quelle === 'env' ? 'aus der Server-Umgebung' : 'hier hinterlegt'}</span>
        : <span>Noch kein Schlüssel hinterlegt.</span>}
      {stand.vorhanden && <button type="button" className="ad2-link" disabled={arbeitet !== null} onClick={() => void lauf('testen', testen)}>
        {arbeitet === 'testen' ? 'Teste …' : 'Verbindung testen'}</button>}
    </div>

    {stand.eingabeAn && stand.tresorDa && <form className="ad2-eingabe" onSubmit={(e) => { e.preventDefault(); if (gueltig && arbeitet === null) void speichernKnopf(); }}>
      <input ref={feld} type="password" autoComplete="new-password" spellCheck={false} aria-label={info.name + '-Schlüssel'}
        placeholder={stand.vorhanden ? 'Neuen Schlüssel einfügen, um ihn zu ersetzen' : info.platzhalter || 'Schlüssel einfügen'}
        value={wert} onChange={(e) => { setWert(e.target.value); setRueck(null); }} />
      <button type="submit" className="ad2-primaer" disabled={!gueltig || arbeitet !== null}>
        {arbeitet === 'speichern' ? 'Speichert …' : stand.vorhanden ? 'Ersetzen' : 'Speichern'}</button>
    </form>}
    {wert && !gueltig && <p className="ad2-klein ad2-warn">Das sieht nicht nach einem gültigen {info.name}-Schlüssel aus.</p>}
    {!stand.eingabeAn && <p className="ad2-klein">Die Eingabe in der Oberfläche ist ausgeschaltet. <button type="button" className="ad2-link" disabled={arbeitet !== null}
      onClick={() => void lauf('schalter', async () => alsRueck(await eingabeSchalten(true), 'Eingabe eingeschaltet.'))}>Einschalten</button></p>}
    {stand.eingabeAn && !stand.tresorDa && <p className="ad2-klein ad2-warn">Der Server-Tresor fehlt – Schlüssel können gerade nicht gespeichert werden.</p>}

    {rueck && <p className={'ad2-rueck ' + rueck.ton} role="status">{rueck.text}</p>}

    {(erweitert || stand.gespeichert || stand.eingabeAn) && <details className="ad2-erweitert">
      <summary>Erweitert</summary>
      <div className="ad2-erweitert-inhalt">
        {erweitert}
        {stand.gespeichert && <div className="ad2-reihe">
          <span>Hinterlegten Schlüssel löschen</span>
          {sicher
            ? <span className="ad2-knoepfe"><button type="button" className="ad2-gefahr" disabled={arbeitet !== null}
                onClick={() => { setSicher(false); void lauf('entfernen', async () => alsRueck(await entfernen(), 'Schlüssel entfernt.')); }}>Wirklich löschen</button>
                <button type="button" className="ad2-link" onClick={() => setSicher(false)}>Abbrechen</button></span>
            : <button type="button" className="ad2-link ad2-gefahr-text" disabled={arbeitet !== null} onClick={() => setSicher(true)}>Löschen</button>}
        </div>}
        {stand.eingabeAn && <div className="ad2-reihe">
          <span>Schlüsseleingabe in der Oberfläche</span>
          <button type="button" className="ad2-link" disabled={arbeitet !== null}
            onClick={() => void lauf('schalter', async () => alsRueck(await eingabeSchalten(false), 'Eingabe ausgeschaltet.'))}>Ausschalten</button>
        </div>}
      </div>
    </details>}
  </div>;
}

function Workspace({ k, senden }: { k: ApiKeyStand; senden: Senden }) {
  const [ws, setWs] = useState('');
  const [rueck, setRueck] = useState<Rueckmeldung | null>(null);
  const ok = /^wrkspc_[A-Za-z0-9_-]{4,200}$/.test(ws.trim());
  if (!k.schalter.aktiv || k.workspace_quelle === undefined) return null;
  return <div className="ad2-reihe ad2-spalte">
    <span>Workspace-ID <small>({k.workspace_quelle === 'webui' ? 'hier eingetragen' : k.workspace_quelle === 'env' ? 'aus der Server-Umgebung' : 'nicht gesetzt'}) – nur für Schlüssel ohne eigenen Workspace</small></span>
    <form className="ad2-eingabe" onSubmit={(e) => { e.preventDefault(); if (ok) void senden('/api/main-agent/api/key/workspace', 'PUT', { workspace_id: ws.trim() }, 'Workspace-ID gespeichert.').then((r) => { if (r === null) { setWs(''); setRueck({ ton: 'ok', text: 'Workspace-ID gespeichert.' }); } else setRueck({ ton: 'fehler', text: r }); }); }}>
      <input type="text" autoComplete="off" spellCheck={false} aria-label="Anthropic-Workspace-ID" placeholder="wrkspc_…" value={ws} onChange={(e) => { setWs(e.target.value); setRueck(null); }} />
      <button type="submit" className="ad2-zweit" disabled={!ok}>Speichern</button>
    </form>
    {rueck && <p className={'ad2-rueck ' + rueck.ton} role="status">{rueck.text}</p>}
  </div>;
}

/**
 * modus 'hinzufuegen': nur Anbieter ohne Schluessel; nach erfolgreichem Speichern onFertig(name) (Dialog schliesst, Anbieter verschwindet hier).
 * modus 'einstellungen': genau ein Anbieter (nur), sofort offen, ohne Akkordeon-Kopf.
 */
export function ApiDialog({ anbieter, apiKey, senden, onGeaendert, modus = 'hinzufuegen', nur, onFertig }: {
  anbieter: AnbindungAnbieter[]; apiKey: ApiKeyStand | null; senden: Senden; onGeaendert?: () => void;
  modus?: 'hinzufuegen' | 'einstellungen'; nur?: string; onFertig?: (name: string) => void;
}) {
  const [offen, setOffen] = useState<string | null>(modus === 'einstellungen' ? (nur ?? null) : null);
  const [venice, setVenice] = useState<VeniceKeyStand | null>(null);
  const [veniceFehler, setVeniceFehler] = useState(false);
  const ladeVenice = useCallback(async () => { try { setVenice((await ladeVeniceKey()).venice_key); setVeniceFehler(false); } catch { setVeniceFehler(true); } }, []);
  useEffect(() => { void ladeVenice(); }, [ladeVenice]);
  const [google, setGoogle] = useState<GoogleKeyStand | null>(null);
  const [googleFehler, setGoogleFehler] = useState(false);
  const ladeGoogle = useCallback(async () => { try { setGoogle((await ladeGoogleKey()).google_key); setGoogleFehler(false); } catch { setGoogleFehler(true); } }, []);
  useEffect(() => { void ladeGoogle(); }, [ladeGoogle]);

  /** senden() liefert null bei Erfolg, sonst den echten Fehlertext; der Bereich zeigt ihn direkt im Dialog. */
  const sende = (pfad: string, methode: string, body: Record<string, unknown>, erfolg: string): Promise<string | null> => senden(pfad, methode, body, erfolg);
  const veniceTue = async (f: () => Promise<unknown>): Promise<string | null> => {
    try { await f(); await ladeVenice(); onGeaendert?.(); return null; } catch (e) { return text(e); }
  };

  const googleTue = async (f: () => Promise<{ google_key: GoogleKeyStand }>): Promise<string | null> => {
    try { setGoogle((await f()).google_key); setGoogleFehler(false); onGeaendert?.(); return null; } catch (e) { return text(e); }
  };
  const googleStand: Stand | null = google ? {
    vorhanden: google.vorhanden, quelle: google.quelle, letzte4: google.letzte4,
    eingabeAn: google.schalter.aktiv, tresorDa: google.tresor.vorhanden, gespeichert: google.gespeichert,
  } : null;
  const anthropicStand: Stand | null = apiKey ? {
    vorhanden: apiKey.vorhanden, quelle: apiKey.quelle, letzte4: apiKey.letzte4 ?? apiKey.webui.letzte4 ?? apiKey.env.letzte4,
    eingabeAn: apiKey.schalter.aktiv, tresorDa: apiKey.tresor.vorhanden, gespeichert: apiKey.webui.gespeichert,
  } : null;
  const veniceStand: Stand | null = venice ? {
    vorhanden: venice.vorhanden, quelle: venice.quelle, letzte4: venice.letzte4,
    eingabeAn: venice.schalter.aktiv, tresorDa: venice.tresor.vorhanden, gespeichert: venice.webui.gespeichert,
  } : null;
  const eingabeSchalten = (an: boolean) => sende('/api/main-agent/api/key/schalter', 'PUT', { aktiv: an }, an ? 'Eingabe eingeschaltet.' : 'Eingabe ausgeschaltet.')
    .then(async (r) => { await Promise.all([ladeVenice(), ladeGoogle()]); return r; });

  const staende: Record<string, AngebundenStand> = {
    'anthropic-api': anthropicStand ? anthropicStand.vorhanden : 'fehler',
    'venice-api': veniceStand ? veniceStand.vorhanden : veniceFehler ? 'fehler' : 'laedt',
    'google-api': googleStand ? googleStand.vorhanden : googleFehler ? 'fehler' : 'laedt',
  };
  const hinzu = hinzufuegenListe<AnbindungAnbieter>(anbieter, staende);
  const liste = modus === 'einstellungen' ? sortiereApiAnbieter(anbieter).filter((a) => a.id === nur) : hinzu.anbieter;
  /** Im Hinzufuegen-Modus: nach erfolgreichem Speichern melden, damit der Dialog schliesst. */
  const fertig = (name: string) => async (r: string | null): Promise<string | null> => { if (r === null && modus === 'hinzufuegen') onFertig?.(name); return r; };

  if (modus === 'hinzufuegen' && hinzu.status === 'laedt') return <div className="ad2"><p className="ad2-leer" role="status">Stand wird gelesen …</p></div>;
  if (modus === 'hinzufuegen' && liste.length === 0 && hinzu.fehler.length === 0) {
    return <div className="ad2"><p className="ad2-leer">Alle Anbieter mit Schlüsseleingabe sind bereits angebunden. Ändern kannst du sie über „Einstellungen“ in der Liste.</p></div>;
  }
  return <div className={'ad2' + (modus === 'einstellungen' ? ' ad2-einzeln' : '')} onKeyDown={(e) => { if (e.key === 'Escape' && offen && modus === 'hinzufuegen') { e.stopPropagation(); setOffen(null); } }}>
    {modus === 'hinzufuegen' && hinzu.fehler.map((a) => <p key={'fehler-' + a.id} className="ad2-leer ad2-warn" role="alert">{API_ANBIETER_INFO[a.id]?.name ?? a.name}: Der Schlüsselstand konnte nicht gelesen werden.</p>)}
    {liste.map((a) => {
      const info = API_ANBIETER_INFO[a.id] ?? { id: a.id, name: a.name, art: 'umgebung' as const, env: '', platzhalter: '' };
      const stand = a.id === 'anthropic-api' ? anthropicStand : a.id === 'venice-api' ? veniceStand : a.id === 'google-api' ? googleStand : null;
      const st = statusVon(info, stand, a.anmeldung);
      const auf = offen === a.id;
      return <section key={a.id} className={'ad2-anbieter' + (auf ? ' auf' : '')}>
        {modus === 'hinzufuegen' && <button type="button" className="ad2-kopf" aria-expanded={auf} aria-controls={'ad2-' + a.id} onClick={() => setOffen(auf ? null : a.id)}>
          <span className="ad2-kuerzel" aria-hidden="true">{KUERZEL[a.id] ?? a.name.slice(0, 2).toUpperCase()}</span>
          <span className="ad2-name"><strong>{info.name}</strong><small>{a.modelle.length} Modelle{info.art === 'umgebung' ? ' · Server-Umgebung' : ''}</small></span>
          <span className={'ad2-punkt ' + st.ton}>{st.text}</span>
          <span className="ad2-pfeil" aria-hidden="true" />
        </button>}
        <div id={'ad2-' + a.id} className="ad2-klappe" aria-hidden={!auf}>
          <div className="ad2-klappe-innen">
            {auf && (a.id === 'anthropic-api'
              ? <Schluesselbereich info={info} stand={stand} anmeldung={a.anmeldung} ladefehler={!apiKey} formOk={apiKeyFormOk}
                  speichern={async (key) => fertig(info.name)(await sende('/api/main-agent/api/key', 'PUT', { key }, 'Schlüssel gespeichert.'))}
                  entfernen={() => sende('/api/main-agent/api/key', 'DELETE', {}, 'Schlüssel entfernt.')}
                  testen={async () => {
                    const r = await apiFetch('/api/main-agent/api/key/testen', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
                    const d = await r.json().catch(() => null) as { test?: ApiKeyTest } | null;
                    return r.ok && d?.test ? { ton: d.test.ok ? 'ok' : 'fehler', text: apiKeyTestText(d.test) } : { ton: 'fehler', text: 'Test fehlgeschlagen (HTTP ' + r.status + ').' };
                  }}
                  eingabeSchalten={eingabeSchalten}
                  erweitert={apiKey ? <Workspace k={apiKey} senden={senden} /> : undefined} />
              : a.id === 'venice-api'
                ? <Schluesselbereich info={info} stand={stand} anmeldung={a.anmeldung} ladefehler={veniceFehler} formOk={veniceKeyFormOk}
                    speichern={async (key) => fertig(info.name)(await veniceTue(() => sendeVeniceKey('PUT', { key })))}
                    entfernen={() => veniceTue(() => sendeVeniceKey('DELETE', {}))}
                    testen={async () => { const t = (await testeVeniceKey()).test; return { ton: t.ok ? 'ok' : 'fehler', text: veniceKeyTestText(t) }; }}
                    eingabeSchalten={eingabeSchalten} />
                : a.id === 'google-api'
                  ? <Schluesselbereich info={info} stand={stand} anmeldung={a.anmeldung} ladefehler={googleFehler} formOk={v => /^[A-Za-z0-9_.-]{16,300}$/.test(v)}
                      speichern={async key => fertig(info.name)(await googleTue(() => sendeGoogleKey('PUT', { key })))}
                      entfernen={() => googleTue(() => sendeGoogleKey('DELETE', {}))}
                      testen={async () => { const { test } = await testeGoogleKey(); return { ton: test.ok ? 'ok' : 'fehler', text: test.text }; }}
                      eingabeSchalten={eingabeSchalten} />
                  : <Schluesselbereich info={info} stand={null} anmeldung={a.anmeldung} formOk={() => false}
                    speichern={async () => null} entfernen={async () => null} testen={async () => ({ ton: 'ok', text: '' })} eingabeSchalten={async () => null} />)}
          </div>
        </div>
      </section>;
    })}
  </div>;
}
