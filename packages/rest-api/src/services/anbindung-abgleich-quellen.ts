/**
 * P30-T4: Anbieter-Abfragen fuer den taeglichen Abgleich (core anbindung-abgleich.ts). Nur lesende, kostenlose Aufrufe
 * (Modellliste, Guthaben); kein Modellaufruf. Schluessel verlassen diese Funktion nie, Fehler nennen nur den HTTP-Status.
 *   Anthropic  GET <basis>/v1/models            (keine Preise, kein Guthaben)
 *   OpenRouter Katalog ohne Key, GET <basis>/credits
 *   DeepSeek   GET <basis>/models, <basis>/user/balance (keine Preise)
 *   CLI        Modellliste aus dem Runtime-Container (P22-T61); ein Abo-Kontingent in Prozent ist nicht abrufbar.
 */
import {
  aktuellerApiKey, anthropicKopfzeilen, aktualisiereOpenRouterPreise, ladeOpenRouterKatalog, leseApiModelle, ANBINDUNG_CLI_RUNTIMES,
  ladeVeniceModelle, aktualisiereVenicePreise, aktuellerVeniceKey, ladeGoogleModelle, aktuellerGoogleKey, leseGoogleSchalter,
  type AbgleichAnbieter, type AbgleichQuellen, type AbgleichKataloge, type AbgleichKatalogModell,
} from '@synapse/core';
import { openRouterSchluessel, openRouterBasis, deepseekSchluessel, deepseekBasis, veniceBasis } from './api-agent-transport.js';
import type { getAgentRuntimeManager } from './agent-runtime/manager.js';

const ZEITLIMIT_MS = 15_000;
const NEU_MAX = 20;

export interface AbgleichOptionen {
  manager?: ReturnType<typeof getAgentRuntimeManager>;
  /** Nur Tests: Ersatz fuer fetch (Netz 0). */
  holen?: typeof fetch;
  modellMetadaten?: AbgleichQuellen['modellMetadaten'];
}

async function json(holen: typeof fetch, url: string, headers: Record<string, string>): Promise<Record<string, unknown>> {
  const r = await holen(url, { headers: { Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(ZEITLIMIT_MS) });
  if (!r.ok) throw new Error('http_' + r.status);
  return await r.json() as Record<string, unknown>;
}
type KatalogZeile = {
  id: string;
  max_input_tokens?: number | null;
  max_tokens?: number | null;
  context_window?: number | null;
  max_output_tokens?: number | null;
};

function katalogZeilen(d: Record<string, unknown>): KatalogZeile[] {
  if (!Array.isArray(d?.data) || d.data.some(m => typeof m?.id !== 'string' || !m.id.trim())) {
    throw new Error('katalog_format');
  }
  return d.data as KatalogZeile[];
}

async function anthropicKatalog(holen: typeof fetch, basis: string, kopf: Record<string, string>): Promise<AbgleichKatalogModell[]> {
  const url = new URL(basis + '/v1/models');
  url.searchParams.set('limit', '100');
  const modelle: AbgleichKatalogModell[] = [];
  const cursor = new Set<string>();
  for (;;) {
    const d = await json(holen, url.href, kopf);
    modelle.push(...katalogZeilen(d).map(m => ({ id: m.id, kontext: m.max_input_tokens, ausgabelimit: m.max_tokens })));
    if (d.has_more !== true) return modelle;
    if (typeof d.last_id !== 'string' || !d.last_id || cursor.has(d.last_id)) throw new Error('katalog_cursor');
    cursor.add(d.last_id);
    url.searchParams.set('after_id', d.last_id);
  }
}
const leer = (anbieter: string, art: 'cli' | 'api'): AbgleichAnbieter => ({ anbieter, art, status: 'ok', fehler: null, modelle_beim_anbieter: null, neu: [], fehlen: [], guthaben_usd: null, hinweis: null });
const fehlschlag = (z: AbgleichAnbieter, e: unknown): AbgleichAnbieter => ({ ...z, status: 'fehler', fehler: (e instanceof Error ? e.message : String(e)).slice(0, 200) });

function vergleiche(z: AbgleichAnbieter, dort: string[], registriert: string[], neueNennen: boolean): AbgleichAnbieter {
  return { ...z, modelle_beim_anbieter: dort.length,
    neu: neueNennen ? dort.filter((m) => !registriert.includes(m)).slice(0, NEU_MAX) : [],
    // Anthropic fuehrt Aliase (ohne Datum) nicht in der Liste: ein Praefix-Treffer gilt als vorhanden.
    fehlen: registriert.filter((m) => !dort.some((d) => d === m || d.startsWith(m + '-'))) };
}

export async function pruefeAnbieter(o: AbgleichOptionen = {}, kataloge?: AbgleichKataloge, beobachtet?: Record<string, string[]>): Promise<AbgleichAnbieter[]> {
  const holen = o.holen ?? fetch;
  const merke = (anbieter: string, modelle: string[]) => { if (beobachtet) beobachtet[anbieter] = modelle; };
  const registry = await leseApiModelle();
  const registriert = (anbieter: string) => registry.filter((m) => m.anbieter === anbieter).map((m) => m.anbieter_modell);

  const anthropic = async (): Promise<AbgleichAnbieter> => {
    let z = { ...leer('anthropic-api', 'api'), hinweis: 'Guthaben nicht abrufbar (mit normalem Schlüssel gibt es keinen Kontostand) – siehe Konsole; Preise aus der Registry.' };
    try {
      const { key } = await aktuellerApiKey();
      if (!key) return { ...z, status: 'ohne_zugang' };
      const basis = (process.env.ANTHROPIC_BASE_URL?.trim() || 'https://api.anthropic.com').replace(/\/+$/, '');
      const katalog = await anthropicKatalog(holen, basis, { 'x-api-key': key, 'anthropic-version': '2023-06-01', ...anthropicKopfzeilen() });
      merke(z.anbieter, katalog.map(m => m.id));
      if (kataloge) kataloge['anthropic-api'] = katalog;
      z = vergleiche(z, katalog.map(m => m.id), registriert('anthropic-api'), true) as typeof z;
      return z;
    } catch (e) { return fehlschlag(z, e); }
  };

  const openrouter = async (): Promise<AbgleichAnbieter> => {
    let z = leer('openrouter-api', 'api');
    try {
      const katalog = await ladeOpenRouterKatalog({ holen });
      merke(z.anbieter, [...katalog.keys()]);
      if (kataloge) kataloge['openrouter-api'] = [...katalog].map(([id, m]) => ({
        id, kontext: m.contextLength, ausgabelimit: m.maxOutputTokens, eingabe: m.priceInPerMTok, ausgabe: m.priceOutPerMTok,
      }));
      z = vergleiche(z, [...katalog.keys()], registriert('openrouter-api'), !!kataloge);
      const { key } = openRouterSchluessel();
      if (!key) return { ...z, status: 'ohne_zugang' };
      const d = (await json(holen, openRouterBasis() + '/credits', { Authorization: 'Bearer ' + key })).data as { total_credits?: unknown; total_usage?: unknown } | undefined;
      const guthaben = Number(d?.total_credits) - Number(d?.total_usage);
      // P30-T11: Limit des Schluessels (GET /key), falls gesetzt; Fehler dabei sind kein Abgleichfehler.
      const k = await json(holen, openRouterBasis() + '/key', { Authorization: 'Bearer ' + key }).then((r) => r.data as { limit?: unknown; usage?: unknown } | undefined).catch(() => undefined);
      const limit = k?.limit === null || k?.limit === undefined ? NaN : Number(k.limit);
      const rest = Number.isFinite(limit) ? Math.round((limit - Number(k?.usage ?? 0)) * 100) / 100 : null;
      return { ...z, guthaben_usd: Number.isFinite(guthaben) ? Math.round(guthaben * 100) / 100 : null,
        hinweis: rest !== null ? 'Schlüssel-Limit: noch ' + rest + ' $ von ' + limit + ' $' : null };
    } catch (e) { return fehlschlag(z, e); }
  };

  const deepseek = async (): Promise<AbgleichAnbieter> => {
    let z = { ...leer('deepseek-api', 'api'), hinweis: 'Keine Preisschnittstelle; Preise aus der Registry.' as string | null };
    try {
      const { key } = deepseekSchluessel();
      if (!key) return { ...z, status: 'ohne_zugang' };
      const kopf = { Authorization: 'Bearer ' + key };
      const modelle = katalogZeilen(await json(holen, deepseekBasis() + '/models', kopf));
      merke(z.anbieter, modelle.map(m => m.id));
      if (kataloge) kataloge['deepseek-api'] = modelle.map(m => ({ id: m.id, kontext: m.context_window, ausgabelimit: m.max_output_tokens }));
      z = vergleiche(z, modelle.map(m => m.id), registriert('deepseek-api'), true) as typeof z;
      const b = (await json(holen, deepseekBasis() + '/user/balance', kopf)).balance_infos as Array<{ currency?: string; total_balance?: unknown }> | undefined;
      const usd = b?.find((x) => x.currency === 'USD');
      const betrag = Number(usd?.total_balance);
      return { ...z, guthaben_usd: usd && Number.isFinite(betrag) ? betrag : null,
        hinweis: usd || !b?.length ? z.hinweis : 'Guthaben nur in ' + b.map((x) => x.currency).join(', ') + '.' };
    } catch (e) { return fehlschlag(z, e); }
  };

  // P29-T10: Venice - Textmodelle aus GET /models (neu/fehlen wie bei den anderen), Guthaben aus GET /api_keys/rate_limits (balances.USD), falls vorhanden.
  const venice = async (): Promise<AbgleichAnbieter> => {
    let z = { ...leer('venice-api', 'api'), hinweis: 'Preise je Modell aus GET /models (model_spec.pricing).' as string | null };
    try {
      const { key } = await aktuellerVeniceKey();
      if (!key) return { ...z, status: 'ohne_zugang' };
      const modelle = await ladeVeniceModelle({ basis: veniceBasis(), key, holen });
      merke(z.anbieter, modelle.map((m: { id: string }) => m.id));
      if (kataloge) kataloge['venice-api'] = modelle;
      z = vergleiche(z, modelle.map(m => m.id), registriert('venice-api'), true) as typeof z;
      const b = await json(holen, veniceBasis() + '/api_keys/rate_limits', { Authorization: 'Bearer ' + key })
        .then((r) => r.data as { balances?: { USD?: unknown } } | undefined).catch(() => undefined);
      const usd = Number(b?.balances?.USD);
      return { ...z, guthaben_usd: b?.balances && Number.isFinite(usd) ? Math.round(usd * 100) / 100 : null,
        hinweis: b?.balances ? z.hinweis : 'Guthaben nicht abrufbar (kein Wert in GET /api_keys/rate_limits); Preise je Modell aus GET /models.' };
    } catch (e) { return fehlschlag(z, e); }
  };

  const google = async (): Promise<AbgleichAnbieter> => {
    const z = { ...leer('google-api', 'api'), hinweis: 'Gemini-Preise nach Anbieter-Tarif unter Anbindungen hinterlegen.' };
    try {
      if (!(await leseGoogleSchalter(null)).aktiv) return { ...z, status: 'ohne_zugang', hinweis: 'Gemini-API ist ausgeschaltet.' };
      const { key } = await aktuellerGoogleKey();
      if (!key) return { ...z, status: 'ohne_zugang', hinweis: 'Gemini-API-Schlüssel unter Anbindungen hinterlegen.' };
      const modelle = await ladeGoogleModelle(key, holen);
      merke(z.anbieter, modelle.map(m => m.id));
      if (kataloge && modelle.length) kataloge['google-api'] = modelle;
      return vergleiche(z, modelle.map(m => m.id), registriert('google-api'), true);
    } catch (e) { return fehlschlag(z, e); }
  };

  // P29-T28 (MUSS ahorn): nur CLIs mit eigenem Driver; agy hat keinen manager.driver und lieferte sonst taeglich eine Fehlerzeile.
  const cli = o.manager ? await Promise.all(ANBINDUNG_CLI_RUNTIMES.map(async (rt): Promise<AbgleichAnbieter> => {
    const z = { ...leer(rt, 'cli'), hinweis: 'Abo: kein Kontingent in Prozent abrufbar.' };
    try {
      const s = await o.manager!.driver(rt).status();
      if (s.container.status !== 'running' || s.authentication.status !== 'authenticated') return { ...z, status: 'ohne_zugang' };
      const liste = await o.manager!.driver(rt).modelle?.({ neu: true });
      if (liste) merke(rt, liste.modelle.map(m => liste.alias_ziele?.[m.id] ?? m.id));
      return { ...z, modelle_beim_anbieter: liste?.modelle.length ?? null, ...(liste?.modelle.length ? {} : { status: 'fehler' as const, fehler: liste?.grund ?? 'keine_modelle' }) };
    } catch (e) { return fehlschlag(z, e); }
  })) : [];

  return [...cli, ...(await Promise.all([anthropic(), openrouter(), deepseek(), venice(), google()]))];
}

export const abgleichQuellen = (o: AbgleichOptionen = {}): AbgleichQuellen => ({
  preise: async () => {
    const r = await aktualisiereOpenRouterPreise({ holen: o.holen });
    // P29-T10: Venice-Preise nur mit Key (ohne Key kein Netzaufruf); ein Fehler dort bricht den Lauf nicht ab (letzter guter Preis bleibt).
    const { key } = await aktuellerVeniceKey();
    if (key) await aktualisiereVenicePreise({ basis: veniceBasis(), key, holen: o.holen }).catch(() => undefined);
    return r;
  },
  anbieter: (kataloge?: AbgleichKataloge, beobachtet?: Record<string, string[]>) => pruefeAnbieter(o, kataloge, beobachtet),
  modellMetadaten: o.modellMetadaten,
});
