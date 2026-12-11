/**
 * P29-T10 Nachtrag: "Key testen" fuer den Venice-Schluessel. GET <basis>/models?type=text (kein Token-Verbrauch) liest die Textmodelle;
 * GET <basis>/api_keys/rate_limits verlangt einen gueltigen Key und belegt ihn (401/403 = ungueltig; sonst unklar, weil /models oeffentlich sein kann).
 * Der Key steht nie in der Antwort; Fehlertexte werden maskiert. Nur User ueber die Route.
 */
import { aktuellerVeniceKey, ladeVeniceModelle } from '@synapse/core';
import { veniceBasis } from './api-agent-transport.js';

export interface VeniceKeyTest {
  ok: boolean; quelle: 'webui' | 'env' | null; http_status: number | null; fehler?: string; text?: string;
  modelle?: number; gueltig?: boolean | null; dauer_ms: number;
}

export async function testeVeniceKey(o: { holen?: typeof fetch; env?: Record<string, string | undefined> } = {}): Promise<VeniceKeyTest> {
  const start = Date.now();
  const z = await aktuellerVeniceKey(o.env);
  if (!z.key) return { ok: false, quelle: null, http_status: null, fehler: 'api_zugang_fehlt', dauer_ms: Date.now() - start };
  const key = z.key;
  const holen = o.holen ?? fetch;
  const basis = veniceBasis(o.env as NodeJS.ProcessEnv | undefined);
  const maske = (t: string): string => t.split(key).join('***').slice(0, 300);
  try {
    const modelle = await ladeVeniceModelle({ basis, key, holen });
    let gueltig: boolean | null = null;
    let status = 200;
    try {
      const r = await holen(basis + '/api_keys/rate_limits', { headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
      status = r.status;
      gueltig = r.ok ? true : r.status === 401 || r.status === 403 ? false : null;
    } catch { gueltig = null; }
    if (gueltig === false) return { ok: false, quelle: z.quelle, http_status: status, fehler: 'api_zugang_ungueltig', modelle: modelle.length, gueltig, dauer_ms: Date.now() - start };
    return { ok: true, quelle: z.quelle, http_status: 200, modelle: modelle.length, gueltig, dauer_ms: Date.now() - start };
  } catch (err) {
    const roh = err instanceof Error ? err.message : 'unbekannt';
    const m = /katalog_http_(\d+)/.exec(roh);
    const status = m ? Number(m[1]) : null;
    const fehler = status === 401 || status === 403 ? 'api_zugang_ungueltig' : status === null ? 'anbieter_nicht_erreichbar' : 'anbieter_fehler';
    return { ok: false, quelle: z.quelle, http_status: status, fehler, text: maske(roh), dauer_ms: Date.now() - start };
  }
}
