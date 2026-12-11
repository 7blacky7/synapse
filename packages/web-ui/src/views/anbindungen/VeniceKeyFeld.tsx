/**
 * P29-T10 Nachtrag (Koordinator 44510): Venice-Schluessel in der Oberflaeche hinterlegen, ersetzen, entfernen und testen (nur User).
 * Der Wert geht genau einmal per PUT /api/anbindungen/venice-key an den Server (verschluesselt im Server-Tresor) und wird danach aus dem Feld
 * geloescht; die Oberflaeche bekommt ihn nie zurueck (nur vorhanden, Quelle, letzte 4 Zeichen). Kein Browser-Speicher.
 * Schalter hauptagent_api_key_webui (derselbe wie beim Anthropic-Schluessel, dort „Eingabe einschalten“). DEBUG: data-venice-key-debug.
 */
import { useCallback, useEffect, useState } from 'react';
import { ladeVeniceKey, sendeVeniceKey, testeVeniceKey } from '../../api/anbindungen';
import { veniceKeyFormOk, veniceKeyStatusText, veniceKeyTestText, type VeniceKeyStand } from './venice-key-logik';

const meldungVon = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function VeniceKeyFeld({ onGeaendert }: { onGeaendert?: () => void }) {
  const [stand, setStand] = useState<VeniceKeyStand | null>(null);
  const [fehler, setFehler] = useState('');
  const [eingabe, setEingabe] = useState('');
  const [busy, setBusy] = useState(false);
  const [meldung, setMeldung] = useState('');
  const [test, setTest] = useState('');

  const laden = useCallback(async () => {
    try { setStand((await ladeVeniceKey()).venice_key); setFehler(''); } catch (e) { setFehler(meldungVon(e)); }
  }, []);
  useEffect(() => { void laden(); }, [laden]);

  const tue = async (aktion: () => Promise<unknown>, erfolg: string): Promise<boolean> => {
    setBusy(true); setMeldung(''); setTest('');
    try { await aktion(); setMeldung(erfolg); await laden(); onGeaendert?.(); return true; }
    catch (e) { setMeldung(meldungVon(e)); return false; }
    finally { setBusy(false); }
  };
  const hinterlegen = async () => {
    const key = eingabe.trim();
    setEingabe('');
    await tue(() => sendeVeniceKey('PUT', { key }), stand?.webui.gespeichert ? 'Venice-Schlüssel ersetzt.' : 'Venice-Schlüssel hinterlegt.');
  };
  const testen = async () => {
    setBusy(true); setTest('');
    try { setTest(veniceKeyTestText((await testeVeniceKey()).test)); } catch (e) { setTest('Test fehlgeschlagen: ' + meldungVon(e)); } finally { setBusy(false); }
  };

  if (!stand) return <div className="an-venice-key"><small>{fehler ? 'Venice-Schlüssel nicht lesbar: ' + fehler : 'Venice-Schlüssel wird gelesen …'}</small></div>;
  const eingabeMoeglich = stand.schalter.aktiv && stand.tresor.vorhanden;
  return <div className="an-venice-key" data-venice-key-debug={stand.debug}>
    <strong>Venice-Schlüssel</strong>
    <small>{veniceKeyStatusText(stand)}</small>
    {!stand.schalter.aktiv && <small className="an-warnung">Die Eingabe in der Oberfläche ist aus; oben „Eingabe einschalten“ gilt auch für Venice. Bis dahin zählt nur SYNAPSE_VENICE_API_KEY aus der Server-Umgebung.</small>}
    {stand.schalter.aktiv && !stand.tresor.vorhanden && <small className="an-warnung">Der Server-Tresor fehlt (SYNAPSE_AGENT_TOKEN_SCHLUESSEL): Hinterlegen ist nicht möglich.</small>}
    <div className="an-formular">
      {eingabeMoeglich && <input type="password" autoComplete="new-password" spellCheck={false} aria-label="Venice-API-Schlüssel" placeholder="Venice-API-Schlüssel"
        value={eingabe} onChange={(e) => setEingabe(e.target.value)} />}
      {eingabeMoeglich && <button type="button" className="primary-action" disabled={busy || !veniceKeyFormOk(eingabe)} onClick={() => void hinterlegen()}>{stand.webui.gespeichert ? 'Schlüssel ersetzen' : 'Schlüssel hinterlegen'}</button>}
      {stand.webui.gespeichert && <button type="button" className="secondary-action" disabled={busy} onClick={() => void tue(() => sendeVeniceKey('DELETE', {}), 'Venice-Schlüssel entfernt.')}>Schlüssel entfernen</button>}
      <button type="button" className="secondary-action" disabled={busy || !stand.vorhanden} onClick={() => void testen()}>Schlüssel testen</button>
    </div>
    {(meldung || test) && <small role="status" data-venice-key-test={test ? '' : undefined}>{test || meldung}</small>}
  </div>;
}
