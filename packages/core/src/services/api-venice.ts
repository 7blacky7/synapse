/**
 * P29-T10 (User 11.12.2026): Venice.ai als vierter API-Anbieter 'venice-api' neben Anthropic, OpenRouter und DeepSeek.
 * TRANSPORT (rest-api api-agent-transport.ts rufeVenice): OpenAI-Format POST <basis>/chat/completions, Basis https://api.venice.ai/api/v1
 *   (NICHT venice.ai - das ist die Web-App), Bearer-Key NUR serverseitig (Env SYNAPSE_VENICE_API_KEY), nie an die UI.
 * MODELLE/PREISE: GET <basis>/models?type=text; Preis je 1 Mio. Tokens in model_spec.pricing.input.usd / output.usd, Kontext in
 *   model_spec.availableContextTokens. Nur Text-/Chat-Modelle. aktualisiereVenicePreise traegt Preis und Kontext der REGISTRIERTEN
 *   Venice-Modelle ein (api_modell_preisstand); weitere Modelle des Anbieters erscheinen nur als "neu" im Abgleich (nie stille Anlage).
 *   Ohne Preis kein Aufruf (preis_unbekannt). Websuche/Werkzeuge des Anbieters kosten extra und werden nicht genutzt.
 * SCHALTER 'api_venice_direkt' (Produkt-Schalter, projekt > global, Standard AUS, nur ausdruecklich): AUS = Modelle sichtbar, aber nicht
 *   startbar (Blocker venice_aus) und nicht aufrufbar (Transport funktion_aus).
 * DEBUG: PreisAbgleich.katalog (URL, Anzahl, Fehler, Dauer); apiAuswahlStand().anbieter['venice-api'] (Key vorhanden, Schalter).
 */
import { getPool } from '../db/client.js';
import { leseProfilProduktSchalter } from './agent-profil-schalter.js';
import { API_ANBIETER_VENICE } from './api-agent-dienst.js';
import type { PreisAbgleich, PreisAbgleichZeile } from './api-anbieter-preise.js';

export const API_VENICE_FUNKTION = 'api_venice_direkt' as const;
const ZEITLIMIT_MS = 15_000;

export interface VeniceModell { id: string; eingabe: number | null; ausgabe: number | null; kontext: number | null }

/** Frisch je Aufruf. Lesefehler -> AUS (letzter_fehler sichtbar). */
export async function leseVeniceSchalter(project: string | null) {
  const produkt = await leseProfilProduktSchalter(API_VENICE_FUNKTION, project);
  return { ...produkt, aktiv: produkt.aktiv && !produkt.letzter_fehler };
}

const preis = (x: unknown): number | null => {
  const roh = x !== null && typeof x === 'object' ? (x as { usd?: unknown }).usd : x;
  const n = typeof roh === 'string' || typeof roh === 'number' ? Number(roh) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};
const ganz = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? Math.round(x) : null);

/** Rein: Text-Modelle aus der Antwort von GET /models (id, Preise je 1 Mio. Tokens, Kontext). Nicht-Text-Modelle fallen weg. */
export function veniceModelleAus(daten: unknown): VeniceModell[] {
  const liste = (daten as { data?: unknown } | null)?.data;
  if (!Array.isArray(liste)) throw new Error('katalog_format');
  return liste.flatMap((m: { id?: unknown; type?: unknown; model_spec?: { pricing?: { input?: unknown; output?: unknown }; availableContextTokens?: unknown } }) => {
    if (typeof m?.id !== 'string' || (m.type !== undefined && m.type !== 'text')) return [];
    return [{ id: m.id, eingabe: preis(m.model_spec?.pricing?.input), ausgabe: preis(m.model_spec?.pricing?.output), kontext: ganz(m.model_spec?.availableContextTokens) }];
  });
}

/** GET <basis>/models?type=text (Key, falls vorhanden). Wirft bei HTTP-/Formatfehler (Aufrufer: nur Debug). */
export async function ladeVeniceModelle(o: { basis: string; key?: string | null; holen?: typeof fetch; timeoutMs?: number }): Promise<VeniceModell[]> {
  const kopf: Record<string, string> = { Accept: 'application/json', ...(o.key ? { Authorization: 'Bearer ' + o.key } : {}) };
  const r = await (o.holen ?? fetch)(o.basis.replace(/\/+$/, '') + '/models?type=text', { headers: kopf, signal: AbortSignal.timeout(o.timeoutMs ?? ZEITLIMIT_MS) });
  if (!r.ok) throw new Error('katalog_http_' + r.status);
  return veniceModelleAus(await r.json());
}

/** Gleicht alle Registry-Zeilen mit provider 'venice-api' ab; ein fehlgeschlagener Abruf aendert nichts (letzter guter Preis bleibt). */
export async function aktualisiereVenicePreise(o: { basis: string; key?: string | null; holen?: typeof fetch }): Promise<PreisAbgleich> {
  const start = Date.now();
  const url = o.basis.replace(/\/+$/, '') + '/models?type=text';
  let katalog: Map<string, VeniceModell> | null = null;
  let katalogFehler: string | null = null;
  try { katalog = new Map((await ladeVeniceModelle(o)).map((m) => [m.id, m])); } catch (err) { katalogFehler = (err instanceof Error ? err.message : String(err)).slice(0, 200); }
  const debug = { url, modelle: katalog?.size ?? null, fehler: katalogFehler, dauer_ms: Date.now() - start };
  const pool = getPool();
  const r = await pool.query<{ alias: string; full_id: string }>('SELECT alias, full_id FROM model_registry WHERE provider = $1 ORDER BY alias', [API_ANBIETER_VENICE]);
  const zeilen: PreisAbgleichZeile[] = [];
  for (const z of r.rows) {
    const basis = { alias: z.alias, anbieter_modell: z.full_id, eingabe: null, ausgabe: null, context_window: null, quelle: null };
    if (!katalog) { zeilen.push({ ...basis, status: 'fehler', fehler: katalogFehler ?? 'katalog_nicht_lesbar' }); continue; }
    const m = katalog.get(z.full_id);
    if (!m) { zeilen.push({ ...basis, status: 'nicht_im_katalog' }); continue; }
    const quelle = 'venice-katalog:models';
    if (!m.eingabe || !m.ausgabe) { zeilen.push({ ...basis, status: 'ohne_preis', context_window: m.kontext, quelle }); continue; }
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(
        `UPDATE model_registry SET pricing_input_usd_per_mtok = $2, pricing_output_usd_per_mtok = $3,
                context_window = COALESCE($4, context_window), updated_at = NOW() WHERE alias = $1 AND provider = $5`,
        [z.alias, m.eingabe, m.ausgabe, m.kontext, API_ANBIETER_VENICE]);
      await c.query(
        `INSERT INTO api_modell_preisstand (alias, quelle, eingabe_usd_mtok, ausgabe_usd_mtok, context_window, stand) VALUES ($1,$2,$3,$4,$5,NOW())
         ON CONFLICT (alias) DO UPDATE SET quelle=EXCLUDED.quelle, eingabe_usd_mtok=EXCLUDED.eingabe_usd_mtok,
           ausgabe_usd_mtok=EXCLUDED.ausgabe_usd_mtok, context_window=EXCLUDED.context_window, stand=EXCLUDED.stand`,
        [z.alias, quelle, m.eingabe, m.ausgabe, m.kontext]);
      await c.query('COMMIT');
      zeilen.push({ ...basis, status: 'aktualisiert', eingabe: m.eingabe, ausgabe: m.ausgabe, context_window: m.kontext, quelle });
    } catch (err) {
      await c.query('ROLLBACK').catch(() => undefined);
      zeilen.push({ ...basis, status: 'fehler', fehler: (err instanceof Error ? err.message : String(err)).slice(0, 300) });
    } finally {
      c.release();
    }
  }
  return { zeitpunkt: new Date().toISOString(), zeilen, katalog: debug };
}
