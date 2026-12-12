/**
 * Neuer Inhalt des Dialogs „API hinzufuegen“ (Produkt-Schalter anbindungen_container_ansicht, Standard AUS; AUS = alte Ansicht).
 * Je Anbieter eine aufklappbare Zeile mit EINEM einheitlichen Schluesselblock (Status, Eingabe, Speichern/Testen/Entfernen gleich gestylt).
 * Anbieter mit Schluessel nur aus der Server-Umgebung sind so markiert. Die Schluesselwerte gehen genau einmal an den Server und
 * werden danach aus dem Feld geloescht; die Oberflaeche bekommt sie nie zurueck. Routen wie bisher (Anthropic /api/main-agent/api/key*,
 * Venice /api/anbindungen/venice-key*), keine neue API.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { apiFetch } from '../../api/auth';
import { ladeVeniceKey, sendeVeniceKey, testeVeniceKey } from '../../api/anbindungen';
import { apiKeyFormOk, apiKeyTestText, type ApiKeyStand, type ApiKeyTest } from '../../components/api-budget-logik';
import { veniceKeyFormOk, veniceKeyTestText, type VeniceKeyStand } from './venice-key-logik';
import {
  API_ANBIETER_INFO, SCHLUESSEL_EINGABE_TEXT, schluesselKurzstatus, schluesselStatusZeile, schluesselWarnung, sortiereApiAnbieter,
  type ApiAnbieterInfo, type SchluesselStand,
} from './api-dialog-logik';
import type { AnbindungAnbieter } from './anbindungen-logik';
import './container-dialog.css';
import './api-dialog.css';

const text = (e: unknown): string => (e instanceof Error ? e.message : String(e));

interface BlockProps {
  info: ApiAnbieterInfo; stand: SchluesselStand | null; anmeldung?: string; busy: boolean;
  formOk: (eingabe: string) => boolean;
  speichern: (key: string) => Promise<boolean>;
  testen?: () => Promise<string>;
  entfernen?: () => Promise<boolean>;
  extra?: ReactNode;
}

/** Der einheitliche Schluesselblock: gleiche Reihenfolge, gleiche Knoepfe, gleiche Stile fuer jeden Anbieter. */
function SchluesselBlock({ info, stand, anmeldung, busy, formOk, speichern, testen, entfernen, extra }: BlockProps) {
  const [eingabe, setEingabe] = useState('');
  const [test, setTest] = useState('');
  const [prueft, setPrueft] = useState(false);
  const umgebung = info.art === 'umgebung';
  const warnung = schluesselWarnung(stand);

  const pruefen = async () => {
    if (!testen) return;
    setPrueft(true); setTest('');
    try { setTest(await testen()); } catch (e) { setTest('Test fehlgeschlagen: ' + text(e)); } finally { setPrueft(false); }
  };
  const sichern = async () => { const key = eingabe.trim(); setEingabe(''); await speichern(key); };

  return <div className="ad-block" data-schluessel={info.id} data-art={info.art}>
    <p className="ad-status">{schluesselStatusZeile(info, stand, anmeldung)}</p>
    {umgebung && <p className="ad-env"><span className="ad-kennung">Schlüssel aus Server-Umgebung</span><code>{info.env}</code></p>}
    {warnung && <p className="ad-warnung" role="status">{warnung}</p>}
    {!umgebung && stand?.eingabeMoeglich && <div className="ad-eingabe">
      <input type="password" autoComplete="new-password" spellCheck={false} aria-label={info.name + '-Schlüssel'} placeholder={info.platzhalter}
        value={eingabe} onChange={(e) => setEingabe(e.target.value)} />
    </div>}
    {!umgebung && <div className="ad-knoepfe">
      {stand?.eingabeMoeglich && <button type="button" className="primary-action" disabled={busy || !formOk(eingabe)} onClick={() => void sichern()}>{stand.gespeichert ? 'Schlüssel ersetzen' : 'Schlüssel speichern'}</button>}
      {testen && <button type="button" className="secondary-action" disabled={busy || prueft || !stand?.vorhanden} onClick={() => void pruefen()}>{prueft ? 'Teste …' : 'Testen'}</button>}
      {entfernen && stand?.gespeichert && <button type="button" className="secondary-action" disabled={busy} onClick={() => void entfernen()}>Entfernen</button>}
    </div>}
    {test && <p className="ad-test" role="status" data-key-test="">{test}</p>}
    {extra}
  </div>;
}

function AnthropicBlock({ info, k, busy, senden }: { info: ApiAnbieterInfo; k: ApiKeyStand | null; busy: boolean; senden: Senden }) {
  const [workspace, setWorkspace] = useState('');
  if (!k) return <div className="ad-block"><p className="ad-status">Schlüsselstand wird gelesen …</p></div>;
  const stand: SchluesselStand = {
    vorhanden: k.vorhanden, quelle: k.quelle, letzte4: k.letzte4 ?? k.webui.letzte4 ?? k.env.letzte4,
    eingabeMoeglich: k.schalter.aktiv && k.tresor.vorhanden, eingabeAus: !k.schalter.aktiv, tresorFehlt: k.schalter.aktiv && !k.tresor.vorhanden, gespeichert: k.webui.gespeichert,
  };
  const testen = async () => {
    const r = await apiFetch('/api/main-agent/api/key/testen', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const d = await r.json().catch(() => null) as { test?: ApiKeyTest } | null;
    return r.ok && d?.test ? apiKeyTestText(d.test) : 'Test fehlgeschlagen (HTTP ' + r.status + ').';
  };
  const wsOk = /^wrkspc_[A-Za-z0-9_-]{4,200}$/.test(workspace.trim());
  const extra = k.schalter.aktiv && k.workspace_quelle !== undefined
    ? <details className="ad-erweitert"><summary>Erweitert · Workspace-ID ({k.workspace_quelle === 'webui' ? 'hier eingetragen' : k.workspace_quelle === 'env' ? 'aus der Server-Umgebung' : 'nicht gesetzt'})</summary>
      <p className="ad-status">Nur nötig für Schlüssel ohne eigenen Anthropic-Workspace.</p>
      <div className="ad-eingabe"><input type="text" autoComplete="off" spellCheck={false} aria-label="Anthropic-Workspace-ID" placeholder="wrkspc_…" value={workspace} onChange={(e) => setWorkspace(e.target.value)} /></div>
      <div className="ad-knoepfe">
        <button type="button" className="primary-action" disabled={busy || !wsOk} onClick={() => void senden('/api/main-agent/api/key/workspace', 'PUT', { workspace_id: workspace }, 'Workspace-ID gespeichert.').then((ok) => { if (ok) setWorkspace(''); })}>Speichern</button>
        {k.workspace_quelle === 'webui' && <button type="button" className="secondary-action" disabled={busy} onClick={() => void senden('/api/main-agent/api/key/workspace', 'PUT', { workspace_id: '' }, 'Workspace-ID entfernt.')}>Entfernen</button>}
      </div></details>
    : null;
  return <SchluesselBlock info={info} stand={stand} busy={busy} formOk={apiKeyFormOk} testen={testen} extra={extra}
    speichern={(key) => senden('/api/main-agent/api/key', 'PUT', { key }, stand.gespeichert ? 'Schlüssel ersetzt.' : 'Schlüssel gespeichert.')}
    entfernen={() => senden('/api/main-agent/api/key', 'DELETE', {}, 'Schlüssel entfernt.')} />;
}

function VeniceBlock({ info, busy, onGeaendert }: { info: ApiAnbieterInfo; busy: boolean; onGeaendert?: () => void }) {
  const [v, setV] = useState<VeniceKeyStand | null>(null);
  const [aktiv, setAktiv] = useState(false);
  const [meldung, setMeldung] = useState('');
  const laden = useCallback(async () => { try { setV((await ladeVeniceKey()).venice_key); } catch (e) { setMeldung(text(e)); } }, []);
  useEffect(() => { void laden(); }, [laden]);
  const tue = async (f: () => Promise<unknown>, ok: string): Promise<boolean> => {
    setAktiv(true); setMeldung('');
    try { await f(); setMeldung(ok); await laden(); onGeaendert?.(); return true; } catch (e) { setMeldung(text(e)); return false; } finally { setAktiv(false); }
  };
  const stand: SchluesselStand | null = v ? {
    vorhanden: v.vorhanden, quelle: v.quelle, letzte4: v.letzte4,
    eingabeMoeglich: v.schalter.aktiv && v.tresor.vorhanden, eingabeAus: !v.schalter.aktiv, tresorFehlt: v.schalter.aktiv && !v.tresor.vorhanden, gespeichert: v.webui.gespeichert,
  } : null;
  return <>
    <SchluesselBlock info={info} stand={stand} busy={busy || aktiv} formOk={veniceKeyFormOk}
      speichern={(key) => tue(() => sendeVeniceKey('PUT', { key }), stand?.gespeichert ? 'Schlüssel ersetzt.' : 'Schlüssel gespeichert.')}
      testen={async () => veniceKeyTestText((await testeVeniceKey()).test)}
      entfernen={() => tue(() => sendeVeniceKey('DELETE', {}), 'Schlüssel entfernt.')} />
    {meldung && <p className="ad-test" role="status" data-venice-key-debug={v?.debug}>{meldung}</p>}
  </>;
}

type Senden = (pfad: string, methode: string, body: Record<string, unknown>, erfolg: string) => Promise<boolean>;

export function ApiDialog({ anbieter, apiKey, busy, meldung, senden, onGeaendert }: {
  anbieter: AnbindungAnbieter[]; apiKey: ApiKeyStand | null; busy: boolean; meldung: string; senden: Senden; onGeaendert?: () => void;
}) {
  const [offen, setOffen] = useState<string | null>(null);
  const liste = sortiereApiAnbieter(anbieter);
  const eingabeAn = apiKey?.schalter.aktiv === true;

  return <div className="ad-wurzel">
    <p className="cd-erklaerung">Je Anbieter ein Schlüssel. Schlüssel werden verschlüsselt auf dem Server gespeichert, nie im Chat und nie wieder angezeigt.</p>
    <div className="ad-liste">
      {liste.map((a) => {
        const info = API_ANBIETER_INFO[a.id] ?? { id: a.id, name: a.name, art: 'umgebung' as const, env: '', platzhalter: '' };
        const kurz = schluesselKurzstatus(info, a.id === 'anthropic-api' && apiKey ? { vorhanden: apiKey.vorhanden, quelle: apiKey.quelle } : null, a.anmeldung);
        const auf = offen === a.id;
        return <section key={a.id} className={'ad-zeile' + (auf ? ' auf' : '')} data-anbieter={a.id}>
          <button type="button" className="ad-kopf" aria-expanded={auf} onClick={() => setOffen(auf ? null : a.id)}>
            <span className="ad-name"><strong>{info.name}</strong><small>{a.modelle.length} Modelle{info.art === 'umgebung' ? ' · Schlüssel aus Server-Umgebung' : ''}</small></span>
            <span className={'cd-marke ' + (kurz.ton === 'ok' ? 'ok' : 'warn')}>{kurz.text}</span>
            <span className="ad-pfeil" aria-hidden="true">{auf ? '▾' : '▸'}</span>
          </button>
          {auf && (a.id === 'anthropic-api' ? <AnthropicBlock info={info} k={apiKey} busy={busy} senden={senden} />
            : a.id === 'venice-api' ? <VeniceBlock info={info} busy={busy} onGeaendert={onGeaendert} />
              : <SchluesselBlock info={info} stand={null} anmeldung={a.anmeldung} busy={busy} formOk={() => false} speichern={async () => false} />)}
        </section>;
      })}
    </div>
    {apiKey && <div className="ad-einstellung">
      <span><b>{SCHLUESSEL_EINGABE_TEXT}</b><small>Gilt für Anthropic und Venice. Ausgeschaltet zählen nur die Schlüssel aus der Server-Umgebung.</small></span>
      <button type="button" className="secondary-action" disabled={busy}
        onClick={() => void senden('/api/main-agent/api/key/schalter', 'PUT', { aktiv: !eingabeAn }, 'Schlüsseleingabe ' + (eingabeAn ? 'ausgeschaltet.' : 'eingeschaltet.'))}>{eingabeAn ? 'Ausschalten' : 'Einschalten'}</button>
    </div>}
    {meldung && <p className="cd-meldung" role="status">{meldung}</p>}
  </div>;
}
