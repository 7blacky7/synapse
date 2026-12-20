/** P29-T5: Gemini Developer API mit dem bestehenden Server-Tresor und Modellabgleich. */
import { getPool } from '../db/client.js';
import { ProfilVerwaltungFehler, pflichtText } from './agent-profil-verwalter.js';
import { leseProfilProduktSchalter } from './agent-profil-schalter.js';
import { entschluesseleAgentToken, verschluesseleAgentToken, tokenSchluesselStand, TokenTresorFehler } from './agent-token-tresor.js';
import { leseApiKeySchalter } from './api-schluessel-dienst.js';
import type { AusweisAkteur } from './agent-profil-vertrag.js';
import type { AbgleichKatalogModell } from './anbindung-modellimport.js';

export const API_GOOGLE_FUNKTION = 'api_google_direkt' as const;
export const GOOGLE_API_BASIS = 'https://generativelanguage.googleapis.com/v1beta';
const TRESOR_ID = 'server-geheimnis:google_api_key';
export const GOOGLE_MODELL_ID = /^gemini-[a-zA-Z0-9._-]{1,120}$/;
const SCHLUESSEL_FORM = /^[A-Za-z0-9_.-]{16,300}$/;
type Zeile = { chiffre: string; schluessel_id: string; letzte4: string };

export async function leseGoogleSchalter(project: string | null) {
  const s = await leseProfilProduktSchalter(API_GOOGLE_FUNKTION, project);
  return { ...s, aktiv: s.aktiv && !s.letzter_fehler };
}

async function leseZeile(): Promise<Zeile | null> {
  const r = await getPool().query<Zeile>('SELECT chiffre, schluessel_id, letzte4 FROM api_google_schluessel WHERE id=1');
  return r.rows[0] ?? null;
}

function entschluessle(z: Zeile | null): { key: string | null; fehler: string | null } {
  if (!z) return { key: null, fehler: null };
  try { return { key: entschluesseleAgentToken(z.chiffre, TRESOR_ID, z.schluessel_id), fehler: null }; }
  catch (e) { return { key: null, fehler: e instanceof TokenTresorFehler ? e.code : 'tresor_fehler' }; }
}

/** Klartext ausschließlich im Anbietertransport und Modellabruf verwenden. */
export async function aktuellerGoogleKey() {
  try { return entschluessle(await leseZeile()); }
  catch { return { key: null, fehler: 'google_schluessel_nicht_lesbar' }; }
}

export async function leseGoogleKeyStand() {
  const [z, schalter] = await Promise.all([leseZeile().catch(() => undefined), leseApiKeySchalter()]);
  const { key, fehler } = entschluessle(z ?? null);
  return { vorhanden: !!key, gespeichert: !!z, quelle: key ? 'webui' as const : null,
    letzte4: key ? z?.letzte4 ?? null : null, schalter, tresor: { vorhanden: tokenSchluesselStand().vorhanden },
    fehler: z === undefined ? 'google_schluessel_nicht_lesbar' : fehler };
}

export async function setzeGoogleKey(akteur: AusweisAkteur | null, keyRoh: unknown, grundRoh: unknown) {
  if (akteur?.art !== 'user') throw new ProfilVerwaltungFehler('recht_fehlt');
  if (!(await leseApiKeySchalter()).aktiv) throw new ProfilVerwaltungFehler('funktion_aus', { funktion: 'hauptagent_api_key_webui' });
  const key = typeof keyRoh === 'string' ? keyRoh.trim() : '';
  if (!SCHLUESSEL_FORM.test(key)) throw new ProfilVerwaltungFehler('api_key_ungueltig');
  const grund = pflichtText(grundRoh, 'grund_fehlt');
  let v: ReturnType<typeof verschluesseleAgentToken>;
  try { v = verschluesseleAgentToken(key, TRESOR_ID); }
  catch (e) { throw new ProfilVerwaltungFehler(e instanceof TokenTresorFehler ? e.code : 'tresor_fehler'); }
  await getPool().query(
    "INSERT INTO api_google_schluessel (id,chiffre,schluessel_id,letzte4,grund) VALUES (1,$1,$2,$3,$4) ON CONFLICT (id) DO UPDATE SET chiffre=EXCLUDED.chiffre,schluessel_id=EXCLUDED.schluessel_id,letzte4=EXCLUDED.letzte4,grund=EXCLUDED.grund,gesetzt_am=NOW()",
    [v.chiffre, v.schluessel_id, key.slice(-4), grund]);
  return leseGoogleKeyStand();
}

export async function entferneGoogleKey(akteur: AusweisAkteur | null, grund: unknown) {
  if (akteur?.art !== 'user') throw new ProfilVerwaltungFehler('recht_fehlt');
  pflichtText(grund, 'grund_fehlt');
  await getPool().query('DELETE FROM api_google_schluessel WHERE id=1');
  return leseGoogleKeyStand();
}

/** Google listet Methoden und Tokenlimits, aber keine Preise. Preise bleiben Aufgabe der Registry. */
export async function ladeGoogleModelle(key: string, holen: typeof fetch = fetch): Promise<AbgleichKatalogModell[]> {
  const url = new URL(GOOGLE_API_BASIS + '/models');
  url.searchParams.set('pageSize', '100');
  const besucht = new Set<string>();
  const modelle: AbgleichKatalogModell[] = [];
  const signal = AbortSignal.timeout(15_000);
  for (;;) {
    const r = await holen(url.href, { headers: { 'x-goog-api-key': key, Accept: 'application/json' }, redirect: 'error', signal });
    if (!r.ok) throw new Error('google_katalog_http_' + r.status);
    const d = await r.json() as { models?: Array<{ name?: string; supportedGenerationMethods?: string[]; inputTokenLimit?: number; outputTokenLimit?: number }>; nextPageToken?: string };
    if (!Array.isArray(d?.models)) throw new Error('katalog_format');
    for (const m of d.models) {
      const id = typeof m?.name === 'string' && m.name.startsWith('models/') ? m.name.slice(7) : '';
      // Produktgrenze: Chat-Modelle, keine spezialisierten Audio-, Bild- oder Dienstendpunkte.
      if (GOOGLE_MODELL_ID.test(id) && !/(?:^|-)(?:image|tts|audio|embedding|robotics|computer-use)(?:-|$)/i.test(id)
          && Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent')) {
        modelle.push({ id, kontext: m.inputTokenLimit, ausgabelimit: m.outputTokenLimit });
      }
    }
    const cursor = d.nextPageToken;
    if (!cursor) return modelle;
    if (typeof cursor !== 'string' || besucht.has(cursor) || besucht.size >= 30) throw new Error('katalog_cursor');
    besucht.add(cursor);
    url.searchParams.set('pageToken', cursor);
  }
}
