/**
 * P22-T183 B3: Provider-Transport der API-Agenten als Funktion - genutzt von der Route POST /api/agent-api/messages (Altweg: Worker im
 * Runtime-Container, Anthropic-Format) und vom Lauf IM API-Prozess (api-agent-lauf.ts, internes Format, Anthropic UND OpenRouter).
 * ABLAUF je Aufruf: Anbieter aus model_registry (provider anthropic-api | openrouter-api) -> Key vorhanden? -> Budget reservieren
 *   (core reserviereApiAufruf: Schalter, Freigabe je Identitaet, Restbudget, atomar) -> Anbieter rufen -> echte Kosten buchen
 *   (schliesseApiAufrufAb: Reservierung + agent_verbrauch in einer Transaktion) -> Antwort. Kein Ersatzmodell, kein Ersatzanbieter.
 *   HTTP-Fehler des Anbieters (Status vorhanden) = nichts berechnet (usd 0); Abbruch/Verbindung = unbekannt -> volle Reservierung.
 * ANTHROPIC: offizielles SDK, wirksamer Key (aktuellerApiKey: Web-UI vor Env), Header anthropic-workspace-id (anthropicKopfzeilen).
 * OPENROUTER (Koordinator-Entscheid O1, thought dd072217): POST <basis>/chat/completions im OpenAI-Format, Key aus
 *   SYNAPSE_OPENROUTER_API_KEY, Rueckfall NUR lesend auf JEV_OPENROUTER_API_KEY. body usage.include = true -> usage.cost (USD) wird
 *   gebucht (Quelle antwort). Budget/Buchung in api_agent_reservierungen/agent_verbrauch, NIE in jev_budget_stand (Jev-Bremse getrennt).
 *   Basis-URL: SYNAPSE_OPENROUTER_BASE_URL (Tests: lokaler Fake-Server), sonst https://openrouter.ai/api/v1.
 * DEEPSEEK DIREKT (P22-T278): derselbe OpenAI-Format-Ablauf (rufeOpenAiFormat) gegen <SYNAPSE_DEEPSEEK_BASE_URL|https://api.deepseek.com>
 *   /chat/completions, Key nur SYNAPSE_DEEPSEEK_API_KEY, nur bei Schalter api_deepseek_direkt EIN. Kosten aus usage (Cache-Treffer/
 *   -Fehlschuss) mit Tarif-Faktor (core), reasoning_content der laufenden Runde geht zurueck (Thinking-Modus mit Werkzeugen).
 * Der Key steht nie in einer Antwort oder Meldung (Text wird maskiert); die Debugzeile nennt nur die Key-Quelle.
 */
import { randomUUID } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { anthropicWerkzeuge } from './api-anthropic-schema.js';
import { antwortAusGoogle, googleBody, googleVerlauf } from './api-google-format.js';
import { pruefeFreiesAboModell, rufeFreiesAboZiel } from './abo-kette-free.js';
import {
  bucheAgentVerbrauch, reserviereApiAufruf, schliesseApiAufrufAb, leseApiModelle, aktuellerApiKey, ausweichApiKey, anthropicKopfzeilenAktuell, istWorkspaceFehlt, API_WORKSPACE_HINWEIS,
  API_ANBIETER, API_ANBIETER_OPENROUTER, API_ANBIETER_DEEPSEEK, API_DEEPSEEK_FUNKTION, leseDeepseekSchalter, API_ANBIETER_VENICE, API_VENICE_FUNKTION, API_ANBIETER_ENDPUNKT, endpunktZugang, EndpunktFehler, anfrageZusatz, leseVeniceSchalter, aktuellerVeniceKey, nachAnthropic, vonAnthropic, stopAusAnthropic, nachOpenAi, werkzeugeNachOpenAi, antwortAusOpenAi,
  nutzungAusOpenAi, API_ANBIETER_GOOGLE, API_ANBIETER_OLLAMA, GOOGLE_API_BASIS, GOOGLE_MODELL_ID,
  aktuellerGoogleKey, leseGoogleSchalter, pruefeOllamaModell, belegeModell, gibModellFrei,
  type ApiAnbieter, type ApiNachricht, type ApiWerkzeugDef, type ApiAnbieterAntwort, type ApiUsage, type ApiNutzung,
} from '@synapse/core';

import { registrierePersonaGenerator, leseProfilProduktSchalter } from '@synapse/core';

/**
 * P22-T312: der kurzlebige Persona-Generator-Lauf ist EIN Aufruf ueber diesen Transport (Schalter api_agenten, Freigabe der
 * Kostentraeger-Identitaet, Budget-Reservierung und Buchung wie jeder API-Agent; keine neue Kostenquelle).
 */
registrierePersonaGenerator(async (g) => {
  // Koordinator 08.11.2026: die Registrierung beim Import wirkt nie ohne Schalter - jede Ausfuehrung prueft persona im Projekt
  // des Auftrags selbst (zusaetzlich zur Pruefung in generierePersona), vor Reservierung und Anbieteraufruf.
  if (!(await leseProfilProduktSchalter('persona', g.schalter_project)).aktiv) {
    throw new TransportFehler('funktion_aus', 403, 'Persona-Generator: Schalter persona im Projekt ist AUS');
  }
  const e = await rufeApiTransport({ kontext: { ...g.kontext, zugang: 'agent' }, modell: g.modell, system: g.system, max_tokens: g.max_tokens,
    verlauf: [{ rolle: 'user', inhalt: [{ typ: 'text', text: g.nachricht }] }], werkzeuge: [] });
  const text = e.antwort.inhalt.map((b) => (b.typ === 'text' ? b.text : '')).join('\n');
  return { text, kosten_usd: typeof e.kosten?.usd === 'number' ? e.kosten.usd : null };
});

/** Ein Bild zaehlt fuer die Reservierung pauschal so viele Zeichen (statt seiner Base64-Laenge). */
const BILD_ZEICHEN = 5_000;
const ZEITLIMIT_MS = 30 * 60_000;
export const OPENROUTER_KEY_ENV = 'SYNAPSE_OPENROUTER_API_KEY' as const;
export const OPENROUTER_KEY_RUECKFALL_ENV = 'JEV_OPENROUTER_API_KEY' as const;
export const OPENROUTER_BASIS_ENV = 'SYNAPSE_OPENROUTER_BASE_URL' as const;
const OPENROUTER_BASIS = 'https://openrouter.ai/api/v1';

export class TransportFehler extends Error {
  constructor(readonly code: string, readonly status: number, message?: string, readonly details?: unknown, readonly retryAfter?: number | null) {
    super(message ?? code);
  }
}

export interface TransportKontext { identity_id: string; agent_id: string; project: string; zugang: 'main' | 'agent' }

/** Zeichen fuer die konservative Kostenschaetzung; Bilder pauschal statt Base64-Laenge. */
export function eingabeZeichen(teile: unknown): number {
  let bilder = 0;
  const text = JSON.stringify(teile, (k, v) => {
    // 'data' = Anthropic base64; 'url' nur als data:-URL (OpenAI-Format image_url) - Anthropic-Schaetzung damit unveraendert.
    if (typeof v === 'string' && v.length > 1_000 && (k === 'data' || (k === 'url' && v.startsWith('data:')))) { bilder += 1; return ''; }
    return v;
  }) ?? '';
  return text.length + bilder * BILD_ZEICHEN;
}

function retryAfter(headers: unknown): number | null {
  const h = headers as { get?: (n: string) => string | null } | Record<string, string> | undefined;
  const roh = typeof (h as { get?: unknown })?.get === 'function' ? (h as { get: (n: string) => string | null }).get('retry-after') : (h as Record<string, string> | undefined)?.['retry-after'];
  const n = roh ? Number(roh) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** OpenRouter-Key: eigener Env-Name, sonst lesend der Jev-Key. Liefert nur die Quelle fuer Debug, nie den Wert nach aussen. */
export function openRouterSchluessel(env: NodeJS.ProcessEnv = process.env): { key: string | null; quelle: typeof OPENROUTER_KEY_ENV | typeof OPENROUTER_KEY_RUECKFALL_ENV | null } {
  const eigen = env[OPENROUTER_KEY_ENV]?.trim();
  if (eigen) return { key: eigen, quelle: OPENROUTER_KEY_ENV };
  const jev = env[OPENROUTER_KEY_RUECKFALL_ENV]?.trim();
  if (jev) return { key: jev, quelle: OPENROUTER_KEY_RUECKFALL_ENV };
  return { key: null, quelle: null };
}

export function openRouterBasis(env: NodeJS.ProcessEnv = process.env): string {
  return (env[OPENROUTER_BASIS_ENV]?.trim() || OPENROUTER_BASIS).replace(/\/+$/, '');
}

/** P22-T278: DeepSeek direkt - Key nur aus der Server-Umgebung: SYNAPSE_DEEPSEEK_API_KEY bevorzugt, sonst DEEPSEEK_API_KEY (Nachauftrag A,
 *  so steht er in der .env des Users). Basis-URL (Tests: lokaler Fake-Server). Nach aussen nur die Quelle, nie der Wert. */
export const DEEPSEEK_KEY_ENV = 'SYNAPSE_DEEPSEEK_API_KEY' as const;
export const DEEPSEEK_KEY_RUECKFALL_ENV = 'DEEPSEEK_API_KEY' as const;
export const DEEPSEEK_BASIS_ENV = 'SYNAPSE_DEEPSEEK_BASE_URL' as const;
const DEEPSEEK_BASIS = 'https://api.deepseek.com';

export function deepseekSchluessel(env: NodeJS.ProcessEnv = process.env): { key: string | null; quelle: typeof DEEPSEEK_KEY_ENV | typeof DEEPSEEK_KEY_RUECKFALL_ENV | null } {
  const k = env[DEEPSEEK_KEY_ENV]?.trim();
  if (k) return { key: k, quelle: DEEPSEEK_KEY_ENV };
  const r = env[DEEPSEEK_KEY_RUECKFALL_ENV]?.trim();
  return r ? { key: r, quelle: DEEPSEEK_KEY_RUECKFALL_ENV } : { key: null, quelle: null };
}

export function deepseekBasis(env: NodeJS.ProcessEnv = process.env): string {
  return (env[DEEPSEEK_BASIS_ENV]?.trim() || DEEPSEEK_BASIS).replace(/\/+$/, '');
}

/** P29-T10: Venice.ai - Key nur aus der Server-Umgebung (SYNAPSE_VENICE_API_KEY bevorzugt, sonst VENICE_API_KEY), Basis-URL der API (NICHT venice.ai,
 *  das ist die Web-App). Nach aussen nur die Quelle, nie der Wert. */
export const VENICE_KEY_ENV = 'SYNAPSE_VENICE_API_KEY' as const;
export const VENICE_KEY_RUECKFALL_ENV = 'VENICE_API_KEY' as const;
export const VENICE_BASIS_ENV = 'SYNAPSE_VENICE_BASE_URL' as const;
const VENICE_BASIS = 'https://api.venice.ai/api/v1';

export function veniceSchluessel(env: NodeJS.ProcessEnv = process.env): { key: string | null; quelle: typeof VENICE_KEY_ENV | typeof VENICE_KEY_RUECKFALL_ENV | null } {
  const k = env[VENICE_KEY_ENV]?.trim();
  if (k) return { key: k, quelle: VENICE_KEY_ENV };
  const r = env[VENICE_KEY_RUECKFALL_ENV]?.trim();
  return r ? { key: r, quelle: VENICE_KEY_RUECKFALL_ENV } : { key: null, quelle: null };
}

export function veniceBasis(env: NodeJS.ProcessEnv = process.env): string {
  return (env[VENICE_BASIS_ENV]?.trim() || VENICE_BASIS).replace(/\/+$/, '');
}

export interface TransportAnfrage {
  kontext: TransportKontext;
  /** Registry-Alias (api-sonnet, or-deepseek-chat, ...) */
  modell: string;
  system?: string;
  max_tokens: number;
  /** Altweg-Route: Nachrichten/Werkzeuge schon im Anthropic-Format (nur Anthropic-Modelle). */
  anthropic?: { messages: unknown[]; tools: unknown[] };
  /** Lauf in der API: internes Format (beide Anbieter). */
  verlauf?: ApiNachricht[];
  werkzeuge?: ApiWerkzeugDef[];
  signal?: AbortSignal;
  /** Nur Tests: fetch fuer OpenRouter, Fabrik fuer den Anthropic-Client. */
  holen?: typeof fetch;
  anthropicFabrik?: (o: ConstructorParameters<typeof Anthropic>[0]) => Anthropic;
}

/** Ausschließlich für den serverseitig gebundenen Free-Pool-Lauf. */
export async function rufeKostenlosenAboTransport(a: TransportAnfrage): Promise<Omit<TransportErgebnis, 'anbieter'> & { anbieter: 'free-pool' }> {
  const schalter = await leseProfilProduktSchalter('abo_kette', a.kontext.project);
  if (!schalter.aktiv || schalter.letzter_fehler) throw new TransportFehler('abo_kette_aus', 403);
  const ziel = await pruefeFreiesAboModell(a.modell);
  if (!ziel) throw new TransportFehler('free_kostenbeleg_fehlt', 503);
  const werkzeuge = werkzeugeNachOpenAi(a.werkzeuge ?? []);
  const frist = AbortSignal.timeout(ZEITLIMIT_MS);
  const signal = a.signal ? AbortSignal.any([a.signal, frist]) : frist;
  const daten = await rufeFreiesAboZiel(ziel, {
    messages: nachOpenAi(a.system ?? '', a.verlauf ?? []),
    max_tokens: a.max_tokens,
    ...(werkzeuge.length ? { tools: werkzeuge } : {}),
  }, signal).catch(() => null);
  if (!daten) throw new TransportFehler('free_antwort_ohne_kostenbeleg', 503);
  const teil = antwortAusOpenAi((daten.choices as unknown[])[0]);
  const nutzung = nutzungAusOpenAi(daten.usage);
  const k = a.kontext;
  const buchung = await bucheAgentVerbrauch({
    project: k.project, identity_id: k.identity_id, agent_id: k.agent_id, runtime: 'free-pool', zugang: 'api', modell: ziel.ref,
    input_tokens: nutzung?.input, output_tokens: nutzung?.output,
    cache_read_tokens: nutzung?.cache_read, cache_creation_tokens: nutzung?.cache_creation,
    usd: 0, usd_quelle: 'antwort', quelle: 'api_worker', referenz: 'free-pool:' + randomUUID(),
  });
  if (!buchung.gebucht) console.warn('[api-agent] Free-Pool-Verbrauch konnte nicht gebucht werden:', buchung.grund);
  return {
    anbieter: 'free-pool', anthropic_nachricht: null,
    antwort: { inhalt: teil.inhalt, stop: teil.stop, stop_roh: teil.stop_roh, nutzung, kosten_usd: 0 },
    kosten: { usd: 0, usd_quelle: 'modellprobe_und_antwort' },
    rest_usd: 0, kontext_tokens: kontextAus(nutzung),
  };
}

export interface TransportErgebnis {
  anbieter: ApiAnbieter;
  /** Original-Nachricht bei Anthropic (fuer die Altweg-Route unveraendert), sonst null. */
  anthropic_nachricht: { id: string; model: string; content: unknown; stop_reason: unknown; stop_details: unknown; usage: unknown } | null;
  /** Antwort im internen Format (Toolschleife), kosten_usd/rest_usd gesetzt. */
  antwort: ApiAnbieterAntwort;
  kosten: { usd: number; usd_quelle: string };
  rest_usd: number;
  /** Tokens im Kontextfenster dieses Aufrufs (Eingabe inkl. Cache) - Grundlage der Kontextmessung je Lauf. */
  kontext_tokens: number | null;
  /** P29-T2: Hinweis fuer den Chat, z. B. dass der Ersatzschluessel genutzt wurde. */
  hinweis?: string;
}

/**
 * P29-T2 (User-Freigabe ueber Koordinator 44447, beide Schluessel gehoeren dem User): lehnt Anthropic den Web-UI-Schluessel ab
 * (401/403), genau EIN weiterer Versuch mit dem Schluessel aus der Server-Umgebung. Notbremse: SYNAPSE_API_KEY_AUSWEICHEN=0.
 */
export const KEY_AUSWEICH_HINWEIS = 'Der in der Web-UI hinterlegte Anthropic-Schlüssel wurde abgelehnt; genutzt wurde der Schlüssel aus der Server-Umgebung. Bitte unter Einstellungen › API-Agenten neu eintragen.';
export const apiKeyAusweich = { versuche: 0, erfolgreich: 0, abgelehnt: 0, zuletzt: null as string | null };

const n = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
const kontextAus = (u: ApiNutzung | null): number | null => (u ? u.input + u.cache_read + u.cache_creation : null);

/**
 * Ein Anbieteraufruf mit Reservierung und Buchung. Wirft TransportFehler (Transportcodes) bzw. die Fachfehler der Reservierung
 * (funktion_aus, budget_erschoepft, api_freigabe_fehlt, preis_unbekannt, ...).
 */
export async function rufeApiTransport(a: TransportAnfrage): Promise<TransportErgebnis> {
  const modellZeile = (await leseApiModelle()).find(m => m.alias === a.modell);
  const anbieter: ApiAnbieter = modellZeile?.anbieter ?? API_ANBIETER;
  if (anbieter === API_ANBIETER_OPENROUTER) return rufeOpenRouter(a);
  if (anbieter === API_ANBIETER_DEEPSEEK) return rufeDeepSeek(a);
  if (anbieter === API_ANBIETER_VENICE) return rufeVenice(a);
  if (anbieter === API_ANBIETER_GOOGLE) return rufeGoogle(a);
  if (anbieter === API_ANBIETER_ENDPUNKT || anbieter === API_ANBIETER_OLLAMA) return rufeEndpunkt(a, anbieter);
  return rufeAnthropic(a);
}

/** P29-T8: zweite Cache-Marke auf dem letzten Block der letzten Nachricht (Verlauf bis dahin kommt ab dem naechsten Schritt aus dem Cache). */
export function mitCacheMarke(messages: unknown): unknown {
  if (!Array.isArray(messages) || !messages.length) return messages;
  const letzte = messages[messages.length - 1] as { content?: unknown };
  const inhalt: unknown[] | null = typeof letzte.content === 'string' ? [{ type: 'text', text: letzte.content }] : Array.isArray(letzte.content) ? [...letzte.content] : null;
  const b = inhalt?.[inhalt.length - 1] as { type?: string } | undefined;
  if (!inhalt || !b || typeof b !== 'object' || b.type === 'thinking' || b.type === 'redacted_thinking') return messages;
  inhalt[inhalt.length - 1] = { ...b, cache_control: { type: 'ephemeral' } };
  return [...messages.slice(0, -1), { ...letzte, content: inhalt }];
}

async function rufeAnthropic(a: TransportAnfrage): Promise<TransportErgebnis> {
  const messages = a.anthropic ? a.anthropic.messages : nachAnthropic(a.verlauf ?? []);
  // P29-T2: Anthropic erlaubt keine Kombinatoren auf oberster Ebene des input_schema (nur dieser Anbieter).
  const tools = anthropicWerkzeuge(a.anthropic ? a.anthropic.tools : (a.werkzeuge ?? []).map(w => ({ name: w.name, description: w.beschreibung, input_schema: w.schema })));
  const key = (await aktuellerApiKey()).key;
  const ersatz = ausweichApiKey(key);
  const cacheAn = process.env.SYNAPSE_API_CACHE !== '0';
  let ersatzVersucht = false, hinweis: string | null = null;
  const kopfzeilen = await anthropicKopfzeilenAktuell();
  if (!key) throw new TransportFehler('api_zugang_fehlt', 503, 'Kein Anthropic-API-Key: weder in der Web-UI hinterlegt noch in der Umgebung der synapse-api (SYNAPSE_ANTHROPIC_API_KEY)');
  const k = a.kontext;
  let reservierung: Awaited<ReturnType<typeof reserviereApiAufruf>> | null = await reserviereApiAufruf({
    identity_id: k.identity_id, project: k.project, agent_id: k.agent_id, modell: a.modell,
    eingabe_zeichen: eingabeZeichen({ system: a.system, messages, tools }), max_tokens: a.max_tokens, zugang: k.zugang,
    erwarteter_anbieter: API_ANBIETER,
  });
  try {
    let nachricht: Awaited<ReturnType<ReturnType<Anthropic['messages']['stream']>['finalMessage']>>;
    try {
      const params = {
        model: reservierung.anbieter_modell, max_tokens: reservierung.max_tokens, messages: cacheAn ? mitCacheMarke(messages) : messages,
        // P29-T8: Prompt-Caching (System + Werkzeuge vorn); gleiche Praefixe kosten ab dem zweiten Schritt nur den Lesepreis. SYNAPSE_API_CACHE=0 = aus.
        ...(a.system ? { system: cacheAn ? [{ type: 'text', text: a.system, cache_control: { type: 'ephemeral' } }] : a.system } : {}),
        ...(tools.length ? { tools: cacheAn && !a.system ? (tools as Array<Record<string, unknown>>).map((t, i) => (i === tools.length - 1 ? { ...t, cache_control: { type: 'ephemeral' } } : t)) : tools } : {}),
      } as unknown as Parameters<Anthropic['messages']['stream']>[0];
      const mitSchluessel = (apiKey: string) => {
        const optionen = { apiKey, defaultHeaders: kopfzeilen, maxRetries: 0 };
        const client = a.anthropicFabrik ? a.anthropicFabrik(optionen) : new Anthropic(optionen);
        return client.messages.stream(params, { signal: a.signal }).finalMessage();
      };
      try {
        nachricht = await mitSchluessel(key);
      } catch (erster) {
        const abgelehnt = erster instanceof Anthropic.APIError && (erster.status === 401 || erster.status === 403);
        if (!abgelehnt || !ersatz) throw erster;
        ersatzVersucht = true;
        apiKeyAusweich.versuche += 1; apiKeyAusweich.zuletzt = new Date().toISOString();
        try {
          nachricht = await mitSchluessel(ersatz);
        } catch (zweiter) {
          apiKeyAusweich.abgelehnt += 1;
          console.warn('[api-agent] Anthropic: Web-UI-Schluessel abgelehnt, Versuch mit Umgebungs-Schluessel gescheitert (HTTP ' + ((zweiter as { status?: unknown }).status ?? '?') + ')');
          throw zweiter;
        }
        apiKeyAusweich.erfolgreich += 1;
        hinweis = KEY_AUSWEICH_HINWEIS;
        console.warn('[api-agent] Anthropic: Web-UI-Schluessel abgelehnt, Umgebungs-Schluessel genutzt');
      }
    } catch (err) {
      // HTTP-Fehler der API (Status vorhanden) = nichts berechnet; Abbruch/Verbindung = unbekannt -> volle Reservierung.
      const status = err instanceof Anthropic.APIError && typeof err.status === 'number' ? err.status : null;
      let text = err instanceof Error ? err.message.split(key).join('***') : 'unbekannt';
      if (ersatz) text = text.split(ersatz).join('***');
      text = text.slice(0, 400);
      await schliesseApiAufrufAb({ reservierung_id: reservierung.reservierung_id, agent_id: k.agent_id, usage: null,
        nichts_berechnet: status !== null, fehler: status !== null ? `HTTP ${status}: ${text}` : `ohne Antwort: ${text}` }).catch(() => undefined);
      reservierung = null;
      if (status === 401 || status === 403) throw new TransportFehler('api_zugang_ungueltig', 502, 'Der Anthropic-API-Key wurde abgelehnt'
        + (ersatzVersucht ? ' (Web-UI-Schluessel und Umgebungs-Schluessel)' : ''));
      // P22-T179 Nachtrag: Key ohne Workspace und keine (passende) Workspace-ID -> klarer Code statt anfrage_abgelehnt.
      if (status === 400 && istWorkspaceFehlt(text)) throw new TransportFehler('api_workspace_fehlt', 503, API_WORKSPACE_HINWEIS
        + (ersatzVersucht ? ' (Der Web-UI-Schluessel wurde abgelehnt; die Meldung gilt dem Umgebungs-Schluessel.)' : ''));
      if (status === 429 || status === 529 || (status !== null && status >= 500)) {
        throw new TransportFehler('ueberlastet', 503, `Anthropic HTTP ${status}`, undefined, retryAfter((err as { headers?: unknown }).headers));
      }
      if (status !== null) throw new TransportFehler('anfrage_abgelehnt', 400, text);
      throw new TransportFehler('anbieter_nicht_erreichbar', 502, text);
    }
    const abschluss = await schliesseApiAufrufAb({
      reservierung_id: reservierung.reservierung_id, agent_id: k.agent_id,
      usage: (nachricht.usage ?? null) as unknown as ApiUsage | null,
      stop_reason: nachricht.stop_reason ?? null,
    });
    const rest = Math.max(0, Math.round((reservierung.rest_usd_vorher - abschluss.usd) * 1e8) / 1e8);
    reservierung = null;
    const u = (nachricht.usage ?? null) as unknown as Record<string, unknown> | null;
    const nutzung: ApiNutzung | null = u ? { input: n(u.input_tokens), output: n(u.output_tokens), cache_read: n(u.cache_read_input_tokens), cache_creation: n(u.cache_creation_input_tokens) } : null;
    const stopDetails = (nachricht as unknown as { stop_details?: unknown }).stop_details ?? null;
    return {
      ...(hinweis ? { hinweis } : {}),
      anbieter: API_ANBIETER,
      anthropic_nachricht: { id: nachricht.id, model: nachricht.model, content: nachricht.content, stop_reason: nachricht.stop_reason, stop_details: stopDetails, usage: nachricht.usage },
      antwort: {
        inhalt: vonAnthropic(nachricht.content), stop: stopAusAnthropic(nachricht.stop_reason),
        stop_roh: typeof nachricht.stop_reason === 'string' ? nachricht.stop_reason : null, stop_details: stopDetails,
        nutzung, kosten_usd: abschluss.usd, rest_usd: rest,
      },
      kosten: { usd: abschluss.usd, usd_quelle: abschluss.usd_quelle },
      rest_usd: rest,
      kontext_tokens: kontextAus(nutzung),
    };
  } catch (error) {
    if (reservierung) {
      // Fehler nach der Reservierung, aber vor bzw. nach dem Anbieter: konservativ volle Reservierung.
      await schliesseApiAufrufAb({ reservierung_id: reservierung.reservierung_id, agent_id: k.agent_id, usage: null, fehler: 'Abschluss im Transport fehlgeschlagen' }).catch(() => undefined);
    }
    throw error;
  }
}

/** P22-T278: Ziel eines Aufrufs im OpenAI-Format. OpenRouter und DeepSeek direkt teilen EINEN Ablauf (Reservierung -> Anbieter -> Buchung). */
interface OpenAiZiel {
  anbieter: ApiAnbieter;
  /** Anzeigename in Meldungen (OpenRouter, DeepSeek) */
  name: string;
  key: string;
  url: string;
  timeout_ms?: number;
  kopf: Record<string, string>;
  zusatz: Record<string, unknown>;
  /** DeepSeek Thinking-Modus: reasoning_content der laufenden Runde zuruecksenden (core nachOpenAi). */
  reasoning_zurueck: boolean;
  key_abgelehnt: (status: number, meldung: string) => string;
}

async function rufeOpenRouter(a: TransportAnfrage): Promise<TransportErgebnis> {
  if (a.anthropic) {
    throw new TransportFehler('anbieter_nur_api_lauf', 400, 'OpenRouter-Modelle laufen nur als API-Lauf in der synapse-api (P22-T183), nicht ueber den Worker im Runtime-Container');
  }
  const { key } = openRouterSchluessel();
  if (!key) throw new TransportFehler('api_zugang_fehlt', 503, `Kein OpenRouter-Key in der Umgebung der synapse-api (${OPENROUTER_KEY_ENV}, Rueckfall ${OPENROUTER_KEY_RUECKFALL_ENV})`);
  return rufeOpenAiFormat(a, {
    anbieter: API_ANBIETER_OPENROUTER, name: 'OpenRouter', key, url: `${openRouterBasis()}/chat/completions`,
    kopf: { 'HTTP-Referer': 'https://synapse.local', 'X-Title': 'Synapse' }, zusatz: { usage: { include: true } }, reasoning_zurueck: false,
    key_abgelehnt: () => 'Der OpenRouter-Key wurde abgelehnt',
  });
}

/**
 * P22-T278: DeepSeek direkt. Schalter api_deepseek_direkt (Standard AUS) -> Key (nur Env SYNAPSE_DEEPSEEK_API_KEY) -> gemeinsamer Ablauf.
 * 401/403 = api_zugang_ungueltig mit der Anbietermeldung (Lauf: Status fehler, KEINE Wiederholung), 402 = Guthaben fehlt.
 */
async function rufeDeepSeek(a: TransportAnfrage): Promise<TransportErgebnis> {
  if (a.anthropic) {
    throw new TransportFehler('anbieter_nur_api_lauf', 400, 'DeepSeek-Modelle laufen nur als API-Lauf in der synapse-api (P22-T278), nicht ueber den Worker im Runtime-Container');
  }
  const schalter = await leseDeepseekSchalter(a.kontext.project);
  if (!schalter.aktiv) {
    throw new TransportFehler('funktion_aus', 503, `DeepSeek direkt ist AUS (Produkt-Schalter ${API_DEEPSEEK_FUNKTION}, Quelle ${schalter.quelle})`);
  }
  const { key } = deepseekSchluessel();
  if (!key) throw new TransportFehler('api_zugang_fehlt', 503, `Kein DeepSeek-Key in der Umgebung der synapse-api (${DEEPSEEK_KEY_ENV}, Rueckfall ${DEEPSEEK_KEY_RUECKFALL_ENV})`);
  return rufeOpenAiFormat(a, {
    anbieter: API_ANBIETER_DEEPSEEK, name: 'DeepSeek', key, url: `${deepseekBasis()}/chat/completions`,
    // D-Befund 08.11.2026: ohne Parameter kam im echten Lauf keine Gedankenkette; daher wie in der Doku ausdruecklich einschalten.
    kopf: {}, zusatz: { stream: false, thinking: { type: 'enabled' } }, reasoning_zurueck: true,
    key_abgelehnt: (status, meldung) => `DeepSeek hat den API-Key abgelehnt (HTTP ${status}${meldung ? ': ' + meldung : ''})`,
  });
}

/**
 * P29-T10: Venice.ai. Schalter api_venice_direkt (Standard AUS) -> Key (nur Env SYNAPSE_VENICE_API_KEY) -> gemeinsamer OpenAI-Format-Ablauf.
 * Venice setzt sonst einen eigenen System-Prompt vor jede Anfrage: venice_parameters.include_venice_system_prompt = false, damit nur der
 * Synapse-Prompt gilt. Kosten aus usage x Registry-Preis (Venice meldet keine Kosten). Websuche/Anbieterwerkzeuge werden nie eingeschaltet.
 * 401/403 = api_zugang_ungueltig (Lauf: Status fehler, KEINE Wiederholung), 402 = Guthaben fehlt.
 */
async function rufeVenice(a: TransportAnfrage): Promise<TransportErgebnis> {
  if (a.anthropic) {
    throw new TransportFehler('anbieter_nur_api_lauf', 400, 'Venice-Modelle laufen nur als API-Lauf in der synapse-api (P29-T10), nicht ueber den Worker im Runtime-Container');
  }
  const schalter = await leseVeniceSchalter(a.kontext.project);
  if (!schalter.aktiv) {
    throw new TransportFehler('funktion_aus', 503, `Venice direkt ist AUS (Produkt-Schalter ${API_VENICE_FUNKTION}, Quelle ${schalter.quelle})`);
  }
  const { key } = await aktuellerVeniceKey();
  if (!key) throw new TransportFehler('api_zugang_fehlt', 503, `Kein Venice-Key: unter Anbindungen › API hinzufügen hinterlegen oder in der Umgebung der synapse-api setzen (${VENICE_KEY_ENV}, Rueckfall ${VENICE_KEY_RUECKFALL_ENV})`);
  return rufeOpenAiFormat(a, {
    anbieter: API_ANBIETER_VENICE, name: 'Venice', key, url: `${veniceBasis()}/chat/completions`,
    kopf: {}, zusatz: { stream: false, venice_parameters: { include_venice_system_prompt: false } }, reasoning_zurueck: false,
    key_abgelehnt: (status, meldung) => `Venice hat den API-Key abgelehnt (HTTP ${status}${meldung ? ': ' + meldung : ''})`,
  });
}

/**
 * P33: eigene Modell-Endpunkte (LAN/extern, vom User eingetragen). Basis-URL, Schluessel und Parameter je Modell aus
 * modell_endpunkte (core modell-endpunkte.ts endpunktZugang); derselbe OpenAI-Format-Ablauf wie DeepSeek/Venice. Ohne Schluessel
 * bleibt der Bearer leer (llama-server/Ollama/vLLM ohne Auth ignorieren ihn). Temperatur aus den Parametern, wenn gesetzt.
 */
async function rufeGoogle(a: TransportAnfrage): Promise<TransportErgebnis> {
  if (a.anthropic) throw new TransportFehler('anbieter_nur_api_lauf', 400, 'Gemini als API-Lauf in synapse-api starten.');
  const s = await leseGoogleSchalter(a.kontext.project);
  if (!s.aktiv) throw new TransportFehler('google_aus', 409, 'Gemini-API unter Anbindungen einschalten.', { quelle: s.quelle });
  const { key, fehler } = await aktuellerGoogleKey();
  if (!key) throw new TransportFehler('api_zugang_fehlt', 503, 'Unter Anbindungen einen gültigen Gemini-API-Schlüssel hinterlegen.', { anbieter: API_ANBIETER_GOOGLE, fehler });
  return rufeOpenAiFormat(a, {
    anbieter: API_ANBIETER_GOOGLE, name: 'Google Gemini', key, url: GOOGLE_API_BASIS,
    kopf: { 'x-goog-api-key': key }, zusatz: {}, reasoning_zurueck: false,
    key_abgelehnt: () => 'Google hat den Gemini-API-Schlüssel abgelehnt. Schlüssel unter Anbindungen prüfen oder ersetzen.',
  });
}

async function rufeEndpunkt(a: TransportAnfrage, anbieter: typeof API_ANBIETER_ENDPUNKT | typeof API_ANBIETER_OLLAMA): Promise<TransportErgebnis> {
  if (a.anthropic) {
    throw new TransportFehler('anbieter_nur_api_lauf', 400, 'Eigene Endpunkte laufen nur als API-Lauf in der synapse-api (P33), nicht ueber den Worker im Runtime-Container');
  }
  let z: Awaited<ReturnType<typeof endpunktZugang>>;
  let belegung: string | null = null;
  try {
    if (anbieter === API_ANBIETER_OLLAMA) await pruefeOllamaModell(a.modell, a.kontext.project, a.kontext.identity_id);
    z = await endpunktZugang(a.modell);
    if (anbieter === API_ANBIETER_OLLAMA) {
      const sekunden = Number(z.parameter.zeitlimit_s?.wert ?? 600);
      belegung = await belegeModell(z.endpunkt_id, z.modell, a.kontext.project, a.kontext.identity_id, sekunden + 30);
    }
  } catch (err) {
    if (err instanceof EndpunktFehler) {
      const hinweis = typeof err.details?.hinweis === 'string' ? err.details.hinweis : 'Konfiguration und Projektfreigabe unter Anbindungen prüfen.';
      throw new TransportFehler(err.code, err.code === 'funktion_aus' ? 503 : 409, hinweis, err.details);
    }
    throw err;
  }
  // Sampling-Parameter (temperature, top_p, stop, reasoning_effort ...), freie Anfrage-Felder und Kopfzeilen aus den Endpunkt-Parametern.
  const zusatz = anfrageZusatz(z.parameter, z.unterstuetzt);
  try {
    return await rufeOpenAiFormat(a, {
      anbieter, name: 'Endpunkt ' + z.name, key: z.key ?? '', url: z.basis + '/chat/completions',
      timeout_ms: anbieter === API_ANBIETER_OLLAMA ? Number(z.parameter.zeitlimit_s?.wert ?? 600) * 1_000 : undefined,
      kopf: zusatz.kopf, zusatz: { ...zusatz.body, stream: false }, reasoning_zurueck: false,
      key_abgelehnt: (status, meldung) => `Endpunkt ${z.name} hat den Zugang abgelehnt (HTTP ${status}${meldung ? ': ' + meldung : ''}) - Schluessel unter Anbindungen pruefen`,
    });
  } finally {
    if (belegung) await gibModellFrei(belegung).catch(() => undefined);
  }
}

/**
 * P22-T278 P3 a (Abnahme 1dbf6af2, Kanal 37424): Anbietertexte ohne Key UND ohne Key-Reste. DeepSeek nennt bei 401 die Endung
 * ('Your api key: ****c65c is invalid'); die landete sonst in letzter_fehler, Reservierung.fehler, Laufanzeige und Log.
 */
export function maskiereAnbieterText(t: string, key: string | null): string {
  const ohneKey = key ? t.split(key).join('***') : t;
  return ohneKey.replace(/(api[\s_-]*key\s*[:=]\s*)\S+/gi, '$1***').replace(/\*{2,}[A-Za-z0-9_-]+/g, '***').replace(/\bsk-[A-Za-z0-9_-]{4,}/g, 'sk-***');
}

async function rufeOpenAiFormat(a: TransportAnfrage, z: OpenAiZiel): Promise<TransportErgebnis> {
  const { key } = z;
  const k = a.kontext;
  const google = z.anbieter === API_ANBIETER_GOOGLE;
  const ollama = z.anbieter === API_ANBIETER_OLLAMA;
  const messages = google ? googleVerlauf(a.verlauf ?? []) : nachOpenAi(a.system ?? '', a.verlauf ?? [], { reasoning_zurueck: z.reasoning_zurueck });
  const tools = google ? (a.werkzeuge ?? []) : werkzeugeNachOpenAi(a.werkzeuge ?? []);
  let reservierung: Awaited<ReturnType<typeof reserviereApiAufruf>> | null = await reserviereApiAufruf({
    identity_id: k.identity_id, project: k.project, agent_id: k.agent_id, modell: a.modell,
    eingabe_zeichen: eingabeZeichen({ messages, tools, ...(google ? { system: a.system } : {}) }), max_tokens: a.max_tokens, zugang: k.zugang,
    erwarteter_anbieter: z.anbieter,
  });
  const maske = (t: string): string => maskiereAnbieterText(t, key);
  const holen = a.holen ?? fetch;
  try {
    let daten: Record<string, unknown>;
    try {
      const frist = AbortSignal.timeout(z.timeout_ms ?? ZEITLIMIT_MS);
      const signal = a.signal ? AbortSignal.any([a.signal, frist]) : frist;
      if (google && !GOOGLE_MODELL_ID.test(reservierung.anbieter_modell)) {
        await schliesseApiAufrufAb({ reservierung_id: reservierung.reservierung_id, agent_id: k.agent_id, usage: null, nichts_berechnet: true });
        reservierung = null;
        throw new TransportFehler('modell_unbekannt', 400, 'Ein registriertes Gemini-Modell unter Anbindungen wählen.');
      }
      const url = google ? z.url + '/models/' + encodeURIComponent(reservierung.anbieter_modell) + ':generateContent' : z.url;
      const body = google ? googleBody(a.system ?? '', messages as ReturnType<typeof googleVerlauf>, a.werkzeuge ?? [], reservierung.max_tokens)
        : { model: reservierung.anbieter_modell, max_tokens: reservierung.max_tokens, messages,
          ...(tools.length ? { tools } : {}), ...z.zusatz };
      const antwort = await holen(url, {
        method: 'POST',
        headers: { ...(!google && (!ollama || key) ? { Authorization: 'Bearer ' + key } : {}),
          'Content-Type': 'application/json', Accept: 'application/json', ...z.kopf },
        body: JSON.stringify(body), signal, ...(google || ollama ? { redirect: 'error' } : {}),
      });
      const text = await antwort.text();
      let roh: Record<string, unknown> = {};
      try { roh = JSON.parse(text) as Record<string, unknown>; } catch { /* unten */ }
      const fehlerObj = (roh.error && typeof roh.error === 'object' ? roh.error : null) as { code?: unknown; message?: unknown } | null;
      if (!antwort.ok || fehlerObj) {
        const status = !antwort.ok ? antwort.status : (typeof fehlerObj?.code === 'number' ? fehlerObj.code : 400);
        const meldung = maske(String(fehlerObj?.message ?? text)).slice(0, 400);
        await schliesseApiAufrufAb({ reservierung_id: reservierung.reservierung_id, agent_id: k.agent_id, usage: null,
          nichts_berechnet: true, fehler: `HTTP ${status}: ${meldung}` }).catch(() => undefined);
        reservierung = null;
        if (status === 401 || status === 403) throw new TransportFehler('api_zugang_ungueltig', 502, z.key_abgelehnt(status, meldung), { status });
        if (status === 402) throw new TransportFehler('anbieter_guthaben_fehlt', 402, `${z.name}: kein Guthaben fuer diesen Aufruf (HTTP 402)`);
        if (status === 429 || status >= 500) throw new TransportFehler('ueberlastet', 503, `${z.name} HTTP ${status}`, undefined, retryAfter(antwort.headers));
        if (ollama && status === 404) throw new TransportFehler('ollama_modell_nicht_installiert', 409, 'Das lokale Modell auf dem Ollama-Rechner installieren und den Endpunkt unter Anbindungen erneut testen.');
        throw new TransportFehler('anfrage_abgelehnt', 400, meldung);
      }
      daten = roh;
    } catch (err) {
      if (err instanceof TransportFehler) throw err;
      const text = maske(err instanceof Error ? err.message : 'unbekannt').slice(0, 400);
      await schliesseApiAufrufAb({ reservierung_id: reservierung!.reservierung_id, agent_id: k.agent_id, usage: null,
        fehler: `ohne Antwort: ${text}` }).catch(() => undefined);
      reservierung = null;
      throw new TransportFehler('anbieter_nicht_erreichbar', 502, text);
    }
    const choice = Array.isArray(daten.choices) ? daten.choices[0] : undefined;
    const googleAntwort = google ? antwortAusGoogle(daten) : null;
    const nutzung = googleAntwort ? googleAntwort.nutzung : nutzungAusOpenAi(daten.usage);
    const uRoh = (daten.usage && typeof daten.usage === 'object' ? daten.usage : null) as Record<string, unknown> | null;
    const usage: ApiUsage | null = nutzung ? {
      input_tokens: nutzung.input, output_tokens: nutzung.output, cache_read_input_tokens: nutzung.cache_read, cache_creation_input_tokens: 0,
      kosten_usd: ollama ? 0 : !google && typeof uRoh?.cost === 'number' ? uRoh.cost : null,
    } : null;
    const teil = googleAntwort ?? antwortAusOpenAi(choice);
    const vorhanden = googleAntwort?.vorhanden ?? !!choice;
    const abschluss = await schliesseApiAufrufAb({
      reservierung_id: reservierung.reservierung_id, agent_id: k.agent_id, usage, stop_reason: teil.stop_roh,
      fehler: vorhanden ? null : 'Antwort ohne Kandidat',
    });
    const rest = Math.max(0, Math.round((reservierung.rest_usd_vorher - abschluss.usd) * 1e8) / 1e8);
    reservierung = null;
    if (!vorhanden) throw new TransportFehler('anbieter_antwort_ungueltig', 502, `${z.name}-Antwort ohne verwertbaren Kandidaten`);
    return {
      anbieter: z.anbieter,
      anthropic_nachricht: null,
      antwort: { inhalt: teil.inhalt, stop: teil.stop, stop_roh: teil.stop_roh, nutzung, kosten_usd: abschluss.usd, rest_usd: rest },
      kosten: { usd: abschluss.usd, usd_quelle: abschluss.usd_quelle },
      rest_usd: rest,
      kontext_tokens: kontextAus(nutzung),
    };
  } catch (error) {
    if (reservierung) {
      await schliesseApiAufrufAb({ reservierung_id: reservierung.reservierung_id, agent_id: k.agent_id, usage: null, fehler: 'Abschluss im Transport fehlgeschlagen' }).catch(() => undefined);
    }
    throw error;
  }
}
