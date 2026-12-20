/**
 * P30-T2: Routen der Seite „Anbindungen“ (Container & APIs) - account-weit, ohne Projektfilter (thought fe3f7771).
 * Registriert in agent-runtimes.ts (derselbe Guard, derselbe Runtime-Manager).
 *   GET  /api/anbindungen/modelle                      Anbieter (CLI-Runtimes und APIs) mit Modellen, Freigabe, Preis, Sperrgrund
 *   PUT  /api/anbindungen/freigaben                    {anbieter, modell|null, frei: true|false|null, grund}
 *   GET  /api/anbindungen/container                    je Runtime-Container Ort, Laufzeit, RAM, Image, Anmeldung; dazu synapse-api
 *   POST /api/anbindungen/container/:runtime/neustart  nur mit Produkt-Schalter anbindungen_seite
 *   GET  /api/anbindungen/container/:runtime/logs      nur mit Produkt-Schalter anbindungen_seite, Ausgabe maskiert
 *   GET|PUT /api/anbindungen/router/:identity_id       P30-T8: Auto-Router eines Agenten (Rechte wie die Agentensteuerung)
 *   GET /api/anbindungen/meldungen, POST …/:id/erledigt, PUT /api/anbindungen/waechter   P30-T9: Ablehnungen und Stillstand
 *   GET /api/anbindungen/cli-katalog[?container=], PUT …/cli-katalog/auswahl, POST …/cli-katalog/aktion   P29-T3: CLI-Katalog (Schalter cli_katalog, Standard AUS)
 *   GET|POST /api/anbindungen/endpunkte, PUT|DELETE …/:id, POST …/:id/test, POST …/:id/importieren   P33-T2: eigene Modell-Endpunkte (Schalter modell_endpunkte, Standard AUS; nur User)
 * RECHTE: User, Koordinator von synapse, Hauptagent ohne API-Freigaben (core pruefeAnbindungRecht).
 * DEBUG: Schalter mit Quelle in jeder Antwort; fehlende Werte stehen als null mit Grund da, nie geraten.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  ANBINDUNG_CLI_ANBIETER, ANBINDUNG_CLI_RUNTIMES, AGY_MODELL_PRAEFIX, ANBINDUNG_API_ANBIETER, ANBINDUNG_ALLE_MODELLE, ANBINDUNGEN_SEITE_FUNKTION, ANBINDUNGEN_CONTAINER_ANSICHT_FUNKTION, leseAssetPaket, setzeAssetPaket,
  leseAnbindungSchalter, leseAnbindungZeilen, bewerteAnbindung, setzeAnbindungFreigabe, setzeAnbindungModellpreis, pruefeAnbindungRecht, type AnbindungAkteur,
  apiModellPreisBekannt, leseGoogleKeyStand, setzeGoogleKey, entferneGoogleKey, aktuellerGoogleKey, ladeGoogleModelle, leseOllamaAliase,
  leseApiModelle, leseApiBudget, synapseModellId, getPool, WRAPPER_ZIEL_SQL, maskiereShellAntwort, ProfilVerwaltungFehler,
  leseAbgleichStand, leseAbgleichSchalter, fuehreAbgleichAus, abgleichTakt, ANBINDUNGEN_ABGLEICH_FUNKTION, registriereWorker, workerPausiert, meldeWorkerArbeit,
  leseAnbieterBudgets, leseBudgetSchalter, setzeAnbieterBudget, leseGuthabenSchwelle, setzeGuthabenSchwelle,
  leseRouter, setzeRouter, routerTakt,
  waechterTakt, leseMeldungen, erledigeMeldung, setzeStillstandMinuten,
  leseVeniceKeyStand, setzeVeniceKey, entferneVeniceKey,
  CliKatalogFehler, leseCliKatalogSchalter, stelleKatalogSicher, listeKatalog, leseAuswahl, setzeAuswahl, CLI_CONTAINER_STANDARD, normalisiereInstanz, gleicheInstanz, waehleInstanz,
  accountsErzwungen, BESTANDS_ACCOUNT_ID, RuntimeInstanzFehler, listeRuntimeInstanzen, listeRuntimeInstanzFreigaben,
  setzeRuntimeInstanzFreigabe, widerrufeRuntimeInstanzMitStopp, uebernehmeTrayRuntimeInstanz,
  pruefeRuntimeInstanzWorkZiel, pruefeRuntimeInstanz, spawneImContainer, mitAccountZugang,
  registriereProvisionierteRuntimeInstanz, pruefeRuntimeInstanzProvision, leseRuntimeUeberwachungWerte, leseCliContainerSchalter, leseCliKontingentSchalter, baueKontingentAntwort,
  aktuellerAccountZugang, pruefeEndpunktKonto, koordinatorSicht, gibProjektFrei, entzieheProjekt, sichtbareUserProjekte,
  EndpunktFehler, leseEndpunkteSchalter, listeEndpunkte, speichereEndpunkt, loescheEndpunkt, testeEndpunkt, importiereModelle, ENDPUNKT_PARAMETER, ENDPUNKT_TYPEN,
} from '@synapse/core';
import { trayEndpunktAuftrag, trayEndpunktKnoten } from '../services/tray-endpunkt-vermittler.js';
import { uebergibRuntimeInstanzShare } from '../services/runtime-instanz-share.js';
import { stelleRuntimeInstanzDaemonZugangAus } from '../services/agent-runtime/daemon-zugang.js';
import { istAgentRuntimeImage } from '../services/agent-runtime/runtime-container-spez.js';
import { runtimeAuftrag, RuntimeKnotenFehler } from '../services/runtime-knoten-vermittler.js';
import { testeVeniceKey } from '../services/venice-key-test.js';
import { accountPrincipal, RUNTIME_INSTANZEN_PFAD } from '../services/account-autorisation.js';
import { routerDienste } from '../services/anbindung-router-wechsel.js';
import { abgleichQuellen } from '../services/anbindung-abgleich-quellen.js';
import type { getAgentRuntimeManager } from '../services/agent-runtime/manager.js';
import { runtimeZugriff } from '../services/agent-runtime/container-zugriff.js';
import { leseRuntimeOrt } from '../services/agent-runtime/knoten-zugriff.js';
import { apiAnbieterStand } from '../services/api-agent-auswahl.js';
import { fuehreKatalogAktionAus } from '../services/agent-runtime/cli-katalog-ausfuehrung.js';
import { leseAgyModelleStand } from '../services/agent-runtime/cli-agy-modelle.js';
import { leseAgyAnmeldungStand } from '../services/agent-runtime/cli-container-zustand.js';
import { leseAgyStand } from '../services/agent-runtime/cli-kontingent-probe.js';

// P29-T30: CliRuntime = CLIs mit eigenem Driver/Status im Manager (claude, codex); Antigravity (agy) ist Anbieter, aber keine Runtime.
type CliRuntime = (typeof ANBINDUNG_CLI_RUNTIMES)[number];
export interface AnbindungenDeps {
  manager: ReturnType<typeof getAgentRuntimeManager>;
  akteur: (request: FastifyRequest) => Promise<AnbindungAkteur | null>;
  fehler: (reply: FastifyReply, error: unknown) => unknown;
}

const API_NAMEN: Record<string, string> = { 'anthropic-api': 'Anthropic API', 'openrouter-api': 'OpenRouter', 'deepseek-api': 'DeepSeek', 'venice-api': 'Venice', 'google-api': 'Google Gemini', 'ollama-api': 'Ollama' };
export const ABHILFE: Record<string, string> = {
  gesperrt: 'Auf der Seite Anbindungen freischalten.',
  nicht_freigeschaltet: 'Auf der Seite Anbindungen freischalten.',
  preis_unbekannt: 'Preis fehlt. Ein- und Ausgabepreis beim Anbieter prüfen und unter Anbindungen nachtragen.',
  api_zugang_fehlt: 'API-Schluessel des Anbieters hinterlegen.',
  budget_fehlt: 'API-Budget setzen.',
  budget_erschoepft: 'API-Budget ist fuer den Zeitraum verbraucht.',
  deepseek_aus: 'Produkt-Schalter api_deepseek_direkt einschalten.',
  venice_aus: 'Produkt-Schalter api_venice_direkt einschalten.',
  modell_beim_anbieter_weggefallen: 'Venice-Katalog abgleichen und ein verfügbares Modell freischalten.',
  google_aus: 'Produkt-Schalter api_google_direkt einschalten.',
  ollama_aus: 'Modell-Endpunkte einschalten und einen Ollama-Endpunkt je Rechner einrichten.',
  ollama_keine_modelle: 'Unter Modell-Endpunkte einen Ollama-Rechner hinzufügen, testen und lokale Modelle übernehmen.',
  nicht_konfiguriert: 'Runtime einrichten.',
  cli_nicht_installiert: 'Runtime einrichten (CLI fehlt im Container).',
  nicht_angemeldet: 'Im Login-Terminal mit dem Abo anmelden.',
  container_aus: 'Container starten.',
  keine_modelle: 'Modellliste der CLI ist leer.',
};

function cliRuntime(wert: string): CliRuntime {
  if (!(ANBINDUNG_CLI_RUNTIMES as readonly string[]).includes(wert)) throw new ProfilVerwaltungFehler('runtime_ungueltig', { erlaubt: [...ANBINDUNG_CLI_RUNTIMES] });
  return wert as CliRuntime;
}

/** Docker-Logs ohne TTY sind gerahmt (8 Byte Kopf je Block). */
export function dockerLogText(roh: Buffer): string {
  const teile: Buffer[] = [];
  let i = 0;
  while (i + 8 <= roh.length && roh[i] <= 2 && roh[i + 1] === 0 && roh[i + 2] === 0 && roh[i + 3] === 0) {
    const n = roh.readUInt32BE(i + 4);
    teile.push(roh.subarray(i + 8, i + 8 + n));
    i += 8 + n;
  }
  return (i === 0 ? roh : Buffer.concat(teile)).toString('utf8');
}

export async function anbindungenRoutes(fastify: FastifyInstance, deps: AnbindungenDeps): Promise<void> {
  const { manager } = deps;
  const recht = async (request: FastifyRequest) => pruefeAnbindungRecht(await deps.akteur(request));
  const seiteEin = async () => {
    const s = await leseAnbindungSchalter(ANBINDUNGEN_SEITE_FUNKTION);
    if (!s.aktiv) throw new ProfilVerwaltungFehler('funktion_aus', { funktion: ANBINDUNGEN_SEITE_FUNKTION, quelle: s.quelle });
  };

  // P30-T4: stuendlich pruefen, ob der taegliche Abgleich faellig ist (Schalter AUS = nichts). Pausierbar als Worker anbindung_abgleich.
  const quellen = abgleichQuellen({ manager });
  const takt = async () => {
    if (workerPausiert('anbindung_abgleich')) return { uebersprungen: 'pausiert' };
    const ergebnis = await abgleichTakt(quellen);
    if (ergebnis === 'gelaufen') meldeWorkerArbeit('anbindung_abgleich');
    return { ergebnis };
  };
  registriereWorker({ name: 'anbindung_abgleich', beschreibung: 'Taeglicher Abgleich Modelle/Preise/Guthaben der Anbieter', durchlauf: takt });
  const timer = setInterval(() => void takt().catch((error) => fastify.log.warn({ err: error }, 'anbindung_abgleich: Takt fehlgeschlagen')), 3_600_000);
  timer.unref();
  fastify.addHook('onClose', async () => clearInterval(timer));

  // P30-T8: Auto-Router - jede Minute pruefen (Schalter AUS = nichts). Pausierbar als Worker anbindung_router.
  const routerLauf = async () => {
    if (workerPausiert('anbindung_router')) return { uebersprungen: 'pausiert' };
    const ergebnisse = await routerTakt(routerDienste);
    if (ergebnisse.some((e) => e.ergebnis === 'gewechselt')) meldeWorkerArbeit('anbindung_router');
    return { ergebnisse };
  };
  registriereWorker({ name: 'anbindung_router', beschreibung: 'Auto-Router: Modellwechsel je Agent nach Kontingent, Preis und Budget', durchlauf: routerLauf });
  const routerTimer = setInterval(() => void routerLauf().catch((error) => fastify.log.warn({ err: error }, 'anbindung_router: Takt fehlgeschlagen')), 60_000);
  routerTimer.unref();
  fastify.addHook('onClose', async () => clearInterval(routerTimer));

  fastify.get<{ Params: { identity_id: string } }>('/api/anbindungen/router/:identity_id', async (request, reply) => {
    try {
      return { success: true, router: await leseRouter(await deps.akteur(request), request.params.identity_id) };
    } catch (error) { return deps.fehler(reply, error); }
  });

  fastify.put<{ Params: { identity_id: string }; Body: { aktiv?: unknown; kette?: unknown; regeln?: unknown } }>('/api/anbindungen/router/:identity_id', async (request, reply) => {
    try {
      const b = request.body ?? {};
      return { success: true, router: await setzeRouter(await deps.akteur(request), { identity_id: request.params.identity_id, aktiv: b.aktiv, kette: b.kette, regeln: b.regeln }) };
    } catch (error) { return deps.fehler(reply, error); }
  });

  // P30-T9: Ablehnungen/Stillstand - jede Minute pruefen (Schalter AUS = nichts). Pausierbar als Worker anbindung_waechter.
  const waechterLauf = async () => {
    if (workerPausiert('anbindung_waechter')) return { uebersprungen: 'pausiert' };
    const neu = await waechterTakt();
    if (neu.length) meldeWorkerArbeit('anbindung_waechter');
    return { neu };
  };
  registriereWorker({ name: 'anbindung_waechter', beschreibung: 'Ablehnungen und Stillstand an den Koordinator melden', durchlauf: waechterLauf });
  const waechterTimer = setInterval(() => void waechterLauf().catch((error) => fastify.log.warn({ err: error }, 'anbindung_waechter: Takt fehlgeschlagen')), 60_000);
  waechterTimer.unref();
  fastify.addHook('onClose', async () => clearInterval(waechterTimer));

  fastify.get<{ Querystring: { identity_id?: string } }>('/api/anbindungen/meldungen', async (request, reply) => {
    try {
      return { success: true, ...(await leseMeldungen(await deps.akteur(request), { identity_id: request.query.identity_id ?? null })) };
    } catch (error) { return deps.fehler(reply, error); }
  });

  fastify.post<{ Params: { id: string } }>('/api/anbindungen/meldungen/:id/erledigt', async (request, reply) => {
    try {
      return { success: true, ...(await erledigeMeldung(await deps.akteur(request), request.params.id)) };
    } catch (error) { return deps.fehler(reply, error); }
  });

  fastify.put<{ Body: { stillstand_minuten?: unknown } }>('/api/anbindungen/waechter', async (request, reply) => {
    try {
      return { success: true, stillstand_minuten: await setzeStillstandMinuten(await deps.akteur(request), request.body?.stillstand_minuten) };
    } catch (error) { return deps.fehler(reply, error); }
  });

  // P29-T10: Venice-Schluessel aus der Web-UI (nur User; Antworten nur Stand, nie der Wert). Schalter hauptagent_api_key_webui wie beim Anthropic-Key.
  const veniceKeyAkteur = async (request: FastifyRequest) => (await deps.akteur(request)) as Parameters<typeof setzeVeniceKey>[0];
  fastify.get('/api/anbindungen/venice-key', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    try { await recht(request); return { success: true, venice_key: await leseVeniceKeyStand() }; } catch (error) { return deps.fehler(reply, error); }
  });
  fastify.put<{ Body: { key?: unknown; grund?: unknown } }>('/api/anbindungen/venice-key', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    try { return { success: true, venice_key: await setzeVeniceKey(await veniceKeyAkteur(request), { key: request.body?.key, grund: request.body?.grund ?? 'Seite Anbindungen: Venice-Schluessel' }) }; } catch (error) { return deps.fehler(reply, error); }
  });
  fastify.delete('/api/anbindungen/venice-key', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    try { return { success: true, venice_key: await entferneVeniceKey(await veniceKeyAkteur(request), { grund: 'Seite Anbindungen: Venice-Schluessel entfernt' }) }; } catch (error) { return deps.fehler(reply, error); }
  });
  fastify.post('/api/anbindungen/venice-key/testen', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    try { await recht(request); return { success: true, test: await testeVeniceKey() }; } catch (error) { return deps.fehler(reply, error); }
  });

  fastify.get('/api/anbindungen/google-key', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    try { await recht(request); return { success:true, google_key:await leseGoogleKeyStand() }; } catch (error) { return deps.fehler(reply, error); }
  });
  fastify.put<{ Body: { key?: unknown; grund?: unknown } }>('/api/anbindungen/google-key', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    try {
      const a = await deps.akteur(request);
      return { success:true, google_key:await setzeGoogleKey(a?.art === 'user' ? a : null, request.body?.key, request.body?.grund) };
    } catch (error) { return deps.fehler(reply, error); }
  });
  fastify.delete<{ Body: { grund?: unknown } }>('/api/anbindungen/google-key', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    try {
      const a = await deps.akteur(request);
      return { success:true, google_key:await entferneGoogleKey(a?.art === 'user' ? a : null, request.body?.grund) };
    } catch (error) { return deps.fehler(reply, error); }
  });
  fastify.post('/api/anbindungen/google-key/testen', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    try {
      await recht(request);
      const { key } = await aktuellerGoogleKey();
      if (!key) return { success:true, test:{ok:false, text:'Gemini-API-Schlüssel hinterlegen.'} };
      try {
        const modelle = await ladeGoogleModelle(key);
        return { success:true, test:{ok:true, text:modelle.length + ' Gemini-Chatmodelle gefunden. Über Abgleich in die Anbindungen übernehmen.'} };
      } catch {
        return { success:true, test:{ok:false, text:'Gemini-Katalog nicht lesbar. Schlüssel und Zugang in Google AI Studio prüfen.'} };
      }
    } catch (error) { return deps.fehler(reply, error); }
  });

  // P30-T5: Budget je Anbieter.
  fastify.get('/api/anbindungen/budgets', async (request, reply) => {
    try {
      await recht(request);
      return { success: true, schalter: await leseBudgetSchalter(), budgets: await leseAnbieterBudgets() };
    } catch (error) { return deps.fehler(reply, error); }
  });

  fastify.put<{ Body: { anbieter?: unknown; grenze_usd?: unknown; zeitraum?: unknown; grund?: unknown } }>('/api/anbindungen/budgets', async (request, reply) => {
    try {
      const b = request.body ?? {};
      const gesetzt = await setzeAnbieterBudget(await deps.akteur(request), { anbieter: b.anbieter, grenze_usd: b.grenze_usd, zeitraum: b.zeitraum, grund: b.grund });
      return { success: true, budget: gesetzt, schalter: await leseBudgetSchalter(), budgets: await leseAnbieterBudgets() };
    } catch (error) { return deps.fehler(reply, error); }
  });

  fastify.get('/api/anbindungen/abgleich', async (request, reply) => {
    try {
      await recht(request);
      return { success: true, ...(await leseAbgleichStand()), guthaben_schwelle_usd: await leseGuthabenSchwelle() };
    } catch (error) { return deps.fehler(reply, error); }
  });

  // P30-T11: Warnschwelle fuers Anbieter-Guthaben (ganze USD, 0 = keine Warnung).
  fastify.put<{ Body: { guthaben_schwelle_usd?: unknown } }>('/api/anbindungen/guthaben-schwelle', async (request, reply) => {
    try {
      return { success: true, guthaben_schwelle_usd: await setzeGuthabenSchwelle(await deps.akteur(request), request.body?.guthaben_schwelle_usd) };
    } catch (error) { return deps.fehler(reply, error); }
  });

  fastify.post('/api/anbindungen/abgleich', async (request, reply) => {
    try {
      const von = await recht(request);
      const s = await leseAbgleichSchalter();
      if (!s.aktiv) throw new ProfilVerwaltungFehler('funktion_aus', { funktion: ANBINDUNGEN_ABGLEICH_FUNKTION, quelle: s.quelle });
      if (!(await fuehreAbgleichAus(quellen, von))) throw new ProfilVerwaltungFehler('abgleich_laeuft');
      return { success: true, ...(await leseAbgleichStand()) };
    } catch (error) { return deps.fehler(reply, error); }
  });

  fastify.get<{ Querystring: { anbieter?: string; q?: string; filter?: string; limit?: number; offset?: number } }>(
    '/api/anbindungen/modelle', { schema: { querystring: { type: 'object', properties: {
      anbieter: { enum: [...ANBINDUNG_CLI_ANBIETER, ...ANBINDUNG_API_ANBIETER] },
      q: { type: 'string', maxLength: 200 }, filter: { enum: ['alle', 'frei', 'gesperrt', 'neu', 'weggefallen'] },
      limit: { type: 'integer', minimum: 1, maximum: 200 }, offset: { type: 'integer', minimum: 0, maximum: 1000000 },
    } } } }, async (request, reply) => {
    try {
      await recht(request);
      const [schalter, zeilen, budget, apiModelle, zugang, statuses] = await Promise.all([
        leseAnbindungSchalter(), leseAnbindungZeilen(), leseApiBudget(), leseApiModelle(), apiAnbieterStand(null), manager.listStatuses(),
      ]);
      const bewerte = (anbieter: string, modell: string, standard: boolean) => ({
        ...(schalter.aktiv ? bewerteAnbindung(zeilen, anbieter, modell, standard) : { frei: standard, quelle: 'standard' as const }),
        eintrag: zeilen.find((z) => z.anbieter === anbieter && z.modell === modell)?.frei ?? null,
      });
      const anbieterAn = (anbieter: string) => zeilen.find((z) => z.anbieter === anbieter && z.modell === ANBINDUNG_ALLE_MODELLE)?.frei ?? null;
      const zeile = (grund: string | null) => ({ waehlbar: !grund, grund_code: grund, abhilfe: grund ? ABHILFE[grund] ?? null : null });
      const { anbieter: nurAnbieter, q, filter, limit, offset = 0 } = request.query;
      const suchwoerter = q?.trim().toLowerCase().split(/\s+/).filter(Boolean) ?? [];
      const cli = await Promise.all(ANBINDUNG_CLI_RUNTIMES.filter(rt => !nurAnbieter || nurAnbieter === rt).map(async (rt) => {
        const d = manager.driver(rt);
        const s = statuses.find((x) => x.runtime === rt);
        const grund = !s || !s.configured ? 'nicht_konfiguriert' : !s.installed ? 'cli_nicht_installiert'
          : s.container.status !== 'running' ? 'container_aus' : s.authentication.status !== 'authenticated' ? 'nicht_angemeldet' : null;
        const liste = grund || !d.modelle ? null : await d.modelle().catch(() => null);
        return {
          id: rt, art: 'cli' as const, name: d.label, eintrag: anbieterAn(rt), anmeldung: s?.authentication.status ?? 'unknown',
          grund_code: grund ?? (liste?.modelle.length ? null : 'keine_modelle'), stand: liste?.stand ?? null,
          modelle: (liste?.modelle ?? []).map((m) => {
            const modell = synapseModellId(rt, m.id);
            const f = bewerte(rt, modell, true);
            return { modell, name: m.name, kontext: m.kontext_ein, preis_ein: null, preis_aus: null, ...f, ...zeile(f.frei ? null : 'gesperrt') };
          }),
        };
      }));
      // P29-T30 (C2): Antigravity ist Anbieter ohne Driver. Anmeldung und Modellliste kommen aus dem Speicher der Zustandsroute (agy login --status, agy models; hier nur gelesen,
      // keine Probe); die Freigabe je Modell wird wie bei den anderen mit dem Schluessel agy/<id> bewertet; Preise gibt es nicht (Abo-CLI).
      const agyAnm = leseAgyAnmeldungStand();
      const agyStand = leseAgyModelleStand();
      const agyAnmeldung = agyAnm?.agy_anmeldung === 'ja' ? 'authenticated' : agyAnm?.agy_anmeldung === 'nein' ? 'not_authenticated' : 'unknown';
      const agyGrund = agyAnmeldung === 'not_authenticated' ? 'nicht_angemeldet' : agyStand.modelle.length ? null : 'keine_modelle';
      const mitAgy = !nurAnbieter || nurAnbieter === 'agy';
      // Der vorhandene Messcache gehört zum gemeinsamen Bestandscontainer.
      const darfAgyStandLesen = !accountsErzwungen() || accountPrincipal(request)?.account_id === BESTANDS_ACCOUNT_ID;
      const agyKontingent = mitAgy && darfAgyStandLesen ? await leseCliKontingentSchalter() : null;
      const agyStandFuerSeite = agyKontingent ? baueKontingentAntwort({ schalter: agyKontingent,
        agy: agyKontingent.aktiv ? leseAgyStand() : null, codex: null, geprueftAm: null, containerLaeuft: false }) : null;
      const agyListe = mitAgy ? [{
        id: 'agy', art: 'cli' as const, name: 'Antigravity', eintrag: anbieterAn('agy'), anmeldung: agyAnmeldung, grund_code: agyGrund, stand: agyStand.gelesen_am,
        ...(darfAgyStandLesen && agyAnm ? agyAnm : {}),
        ...(agyStandFuerSeite ? { agy_kontingent: { schalter: agyStandFuerSeite.schalter, status: agyStandFuerSeite.status, agy: agyStandFuerSeite.agy } } : {}),
        modelle: agyStand.modelle.map((m) => {
          const modell = AGY_MODELL_PRAEFIX + m.id;
          const f = bewerte('agy', modell, true);
          return { modell, name: m.name, kontext: null, preis_ein: null, preis_aus: null, ...f, ...zeile(f.frei ? null : 'gesperrt') };
        }),
      }] : [];
      const ollamaModelle = apiModelle.some(m => m.anbieter === 'ollama-api') ? new Set(await leseOllamaAliase(null)) : new Set<string>();
      const api = ANBINDUNG_API_ANBIETER.filter(a => !nurAnbieter || nurAnbieter === a).map((anbieter) => {
        const z = zugang[anbieter] as { vorhanden: boolean; quelle: string | null; schalter_aktiv?: boolean };
        return {
          id: anbieter, art: 'api' as const, name: API_NAMEN[anbieter], eintrag: anbieterAn(anbieter), anmeldung: z.vorhanden ? 'authenticated' : 'not_authenticated',
          grund_code: anbieter === 'ollama-api' ? (!z.schalter_aktiv ? 'ollama_aus' : !ollamaModelle.size ? 'ollama_keine_modelle' : null)
            : anbieter === 'venice-api' && !z.schalter_aktiv ? 'venice_aus' : z.vorhanden ? null : 'api_zugang_fehlt', stand: null,
          modelle: apiModelle.filter(m => m.anbieter === anbieter && (anbieter !== 'ollama-api' || ollamaModelle.has(m.alias))).map((m) => {
            const f = bewerte(anbieter, m.alias, budget.erlaubte_modelle.includes(m.alias));
            const neu = zeilen.some(z => z.anbieter === anbieter && z.modell === m.alias && !z.frei && z.gesetzt_von === 'anbindung-abgleich');
            const grund = anbieter === 'venice-api' && m.anbieter_fehlt_seit ? 'modell_beim_anbieter_weggefallen'
              : !apiModellPreisBekannt(m) ? 'preis_unbekannt' : !f.frei ? 'nicht_freigeschaltet' : !z.vorhanden ? 'api_zugang_fehlt'
              : anbieter === 'deepseek-api' && !z.schalter_aktiv ? 'deepseek_aus' : anbieter === 'venice-api' && !z.schalter_aktiv ? 'venice_aus'
              : anbieter === 'google-api' && !z.schalter_aktiv ? 'google_aus' : anbieter === 'ollama-api' && !z.schalter_aktiv ? 'ollama_aus' : !budget.gesetzt ? 'budget_fehlt' : budget.erschoepft ? 'budget_erschoepft' : null;
            return { modell: m.alias, name: m.anbieter_modell, kontext: m.context_window, preis_ein: m.eingabe, preis_aus: m.ausgabe,
              neu, anbieter_fehlt_seit: m.anbieter_fehlt_seit ?? null, ...f, ...zeile(grund) };
          }),
        };
      });
      const anbieter = [...cli, ...agyListe, ...api].map(a => {
        const modelle = a.modelle.filter(m => {
          const suchtext = (m.modell + ' ' + m.name).toLowerCase();
          if (!suchwoerter.every(wort => suchtext.includes(wort))) return false;
          switch (filter) {
            case 'frei': return m.frei;
            case 'gesperrt': return !m.frei;
            case 'neu': return 'neu' in m && m.neu;
            case 'weggefallen': return 'anbieter_fehlt_seit' in m && !!m.anbieter_fehlt_seit;
            default: return true;
          }
        });
        if (limit === undefined && request.query.offset === undefined) return { ...a, modelle };
        const groesse = limit ?? 20;
        return { ...a, modelle: modelle.slice(offset, offset + groesse),
          paging: { gesamt: modelle.length, limit: groesse, offset, naechster_offset: offset + groesse < modelle.length ? offset + groesse : null } };
      });
      return { success: true, schalter, anbieter };
    } catch (error) { return deps.fehler(reply, error); }
  });

  fastify.put<{ Params: { modell: string }; Body: { preis_ein?: unknown; preis_aus?: unknown; preis_cache?: unknown; grund?: unknown } }>(
    '/api/anbindungen/modelle/:modell/preis', async (request, reply) => {
      try {
        const preis = await setzeAnbindungModellpreis(await deps.akteur(request), { ...request.body, modell: request.params.modell });
        return { success: true, preis };
      } catch (error) { return deps.fehler(reply, error); }
    });

  // P30-T7: leichte Sicht fuer den Modell-Chip (ohne CLI-Listen).
  fastify.get('/api/anbindungen/freigaben', async (request, reply) => {
    try {
      await recht(request);
      const schalter = await leseAnbindungSchalter();
      return { success: true, schalter, seite: await leseAnbindungSchalter(ANBINDUNGEN_SEITE_FUNKTION), freigaben: schalter.aktiv ? await leseAnbindungZeilen() : [] };
    } catch (error) { return deps.fehler(reply, error); }
  });

  fastify.put<{ Body: { anbieter?: unknown; modell?: unknown; frei?: unknown; grund?: unknown } }>('/api/anbindungen/freigaben', async (request, reply) => {
    try {
      const b = request.body ?? {};
      const gesetzt = await setzeAnbindungFreigabe(await deps.akteur(request), { anbieter: b.anbieter, modell: b.modell, frei: b.frei, grund: b.grund });
      return { success: true, freigabe: gesetzt, schalter: await leseAnbindungSchalter() };
    } catch (error) { return deps.fehler(reply, error); }
  });

  // Asset-Paket: die vier Asset-Schalter eines Projekts gemeinsam lesen/setzen (Rechte wie setzeProfilProduktSchalter; Grund Pflicht).
  fastify.get<{ Params: { project: string } }>('/api/anbindungen/asset-paket/:project', async (request, reply) => {
    try {
      await recht(request);
      return { success: true, ...(await leseAssetPaket(request.params.project)) };
    } catch (error) { return deps.fehler(reply, error); }
  });

  fastify.put<{ Params: { project: string }; Body: { aktiv?: unknown; grund?: unknown } }>('/api/anbindungen/asset-paket/:project', async (request, reply) => {
    try {
      return { success: true, ...(await setzeAssetPaket(await deps.akteur(request), request.params.project, request.body?.aktiv, request.body?.grund)) };
    } catch (error) { return deps.fehler(reply, error); }
  });

  fastify.get('/api/anbindungen/container', async (request, reply) => {
    try {
      await recht(request);
      const statuses = await manager.listStatuses();
      const cli = await Promise.all(ANBINDUNG_CLI_RUNTIMES.map(async (rt) => {
        const s = statuses.find((x) => x.runtime === rt);
        const d = manager.driver(rt);
        const ort = await leseRuntimeOrt(rt).catch(() => null);
        let gestartet: string | null = null, ram: number | null = null, ramGrenze: number | null = null, messGrund: string | null = null;
        const z = runtimeZugriff(rt);
        await z?.aufloesen?.();
        const docker = z?.lokalerDocker() ?? null;
        if (!docker) messGrund = 'runtime_nur_lokal';
        else if (s?.container.status === 'running') {
          try {
            const c = docker.getContainer(s.container.name);
            const [info, stats] = await Promise.all([c.inspect(), c.stats({ stream: false })]);
            gestartet = info.State?.StartedAt ?? null;
            const m = stats.memory_stats as { usage?: number; limit?: number; stats?: { inactive_file?: number; cache?: number } } | undefined;
            ram = m?.usage === undefined ? null : m.usage - (m.stats?.inactive_file ?? m.stats?.cache ?? 0);
            ramGrenze = m?.limit ?? null;
          } catch (error) { messGrund = error instanceof Error ? error.message.slice(0, 200) : String(error); }
        }
        const agenten = await getPool().query<{ n: number }>(
          `SELECT count(*)::int AS n FROM agent_identitaet_wrapper_status w WHERE w.status IN ('running','idle') AND ${WRAPPER_ZIEL_SQL} = $1`, [rt])
          .then((r) => r.rows[0]?.n ?? 0).catch(() => null);
        const knoten = ort?.ort === 'knoten';
        return {
          art: 'cli' as const, runtime: rt, name: d.label, container_name: s?.container.name ?? null, ort: knoten ? 'knoten' : 'server', rechner: knoten ? ort?.knoten_id ?? null : 'server',
          status: s?.container.status ?? 'not_created', image: s?.image ?? null, gestartet_am: gestartet,
          laufzeit_s: gestartet ? Math.max(0, Math.round((Date.now() - Date.parse(gestartet)) / 1000)) : null,
          ram_bytes: ram, ram_grenze_bytes: ramGrenze, messung_grund: messGrund, agenten,
          clis: [{ runtime: rt, name: d.label, anmeldung: s?.authentication.status ?? 'unknown', version: s?.version ?? null }],
          aktionen: docker ? ['neustart', 'logs'] : ['neustart'],
        };
      }));
      const apiLaeufe = await getPool().query<{ n: number }>('SELECT count(*)::int AS n FROM api_agent_laeufe WHERE lease_token IS NOT NULL AND lease_bis > NOW()')
        .then((r) => r.rows[0]?.n ?? 0).catch(() => null);
      const api = {
        art: 'api' as const, runtime: null, name: 'synapse-api', ort: 'server', rechner: 'server', status: 'running', image: null,
        gestartet_am: new Date(Date.now() - process.uptime() * 1000).toISOString(), laufzeit_s: Math.round(process.uptime()),
        ram_bytes: process.memoryUsage().rss, ram_grenze_bytes: null, messung_grund: null, agenten: apiLaeufe, clis: [], aktionen: [],
      };
      // Neue Container-Ansicht (Schalter anbindungen_container_ansicht, Standard AUS); Lesefehler = AUS.
      const ansicht = await leseAnbindungSchalter(ANBINDUNGEN_CONTAINER_ANSICHT_FUNKTION).catch(() => ({ aktiv: false, quelle: 'fehler' }));
      return { success: true, schalter: await leseAnbindungSchalter(ANBINDUNGEN_SEITE_FUNKTION), container_ansicht: { aktiv: ansicht.aktiv === true, quelle: ansicht.quelle }, container: [...cli, api] };
    } catch (error) { return deps.fehler(reply, error); }
  });

  fastify.post<{ Params: { runtime: string } }>('/api/anbindungen/container/:runtime/neustart', async (request, reply) => {
    try {
      const von = await recht(request);
      await seiteEin();
      const rt = cliRuntime(request.params.runtime);
      const status = await manager.driver(rt).status();
      const z = runtimeZugriff(rt);
      if (!z || !status.configured || status.container.status === 'not_created') throw new ProfilVerwaltungFehler('nicht_konfiguriert', { runtime: rt });
      await z.aufloesen?.();
      await z.neustart(status.container.name, 10);
      request.log.info({ runtime: rt, von }, 'anbindungen: Container neu gestartet');
      return { success: true, status: await manager.driver(rt).status() };
    } catch (error) { return deps.fehler(reply, error); }
  });

  fastify.get<{ Params: { runtime: string }; Querystring: { tail?: string } }>('/api/anbindungen/container/:runtime/logs', async (request, reply) => {
    try {
      await recht(request);
      await seiteEin();
      const rt = cliRuntime(request.params.runtime);
      const status = await manager.driver(rt).status();
      const z = runtimeZugriff(rt);
      await z?.aufloesen?.();
      const docker = z?.lokalerDocker() ?? null;
      if (!docker) throw new ProfilVerwaltungFehler('runtime_nur_lokal', { runtime: rt });
      const tail = Math.min(1000, Math.max(1, Math.trunc(Number(request.query.tail)) || 200));
      const roh = await docker.getContainer(status.container.name).logs({ stdout: true, stderr: true, tail, timestamps: true });
      const maskiert = await maskiereShellAntwort(undefined, { output: dockerLogText(Buffer.from(roh)) });
      return { success: true, runtime: rt, tail, text: maskiert.output };
    } catch (error) { return deps.fehler(reply, error); }
  });

  // P29-T3 S2: CLI-Katalog (Schalter cli_katalog, Standard AUS). Rechte wie die uebrige Seite (pruefeAnbindungRecht).
  const katalogFehler = (error: unknown): unknown => (error instanceof CliKatalogFehler ? new ProfilVerwaltungFehler(error.code, { grund: error.message }) : error);
  const katalogEin = async () => {
    const s = await leseCliKatalogSchalter();
    if (!s.aktiv) throw new ProfilVerwaltungFehler('funktion_aus', { funktion: 'cli_katalog', quelle: s.quelle });
    return s;
  };
  const akteurName = (von: unknown): string => {
    const v = (von ?? {}) as { agent_id?: unknown; art?: unknown; label?: unknown };
    return String(v.agent_id ?? v.label ?? v.art ?? 'unbekannt').slice(0, 80);
  };

  fastify.get<{ Querystring: { container?: string; ort?: string; knoten_id?: string } }>('/api/anbindungen/cli-katalog', async (request, reply) => {
    try {
      await recht(request);
      const schalter = await leseCliKatalogSchalter();
      if (!schalter.aktiv) return { success: true, schalter, katalog: [], container: [], instanzen: [], auswahl: [], hinweis: 'Schalter cli_katalog ist AUS (Standard).' };
      await stelleKatalogSicher();
      // P29-T3 Y1: Instanz = ort + knoten_id + container. agent_runtime_instances ist keine Instanzliste (A2), die Liste hier ist abgeleitet; eigene Instanztabelle folgt vor Y2/Y4.
      const bekannt = await getPool().query<{ container_name: string; ort: string; knoten_id: string }>("SELECT DISTINCT container_name, COALESCE(ort, 'server') AS ort, COALESCE(knoten_id, '') AS knoten_id FROM agent_runtime_instances ORDER BY 2, 3, 1");
      const instanzen: Array<{ ort: 'server' | 'knoten'; knoten_id: string; container: string }> = [{ ort: 'server', knoten_id: '', container: CLI_CONTAINER_STANDARD }];
      for (const r of bekannt.rows) {
        const i = normalisiereInstanz(r.container_name, r.ort === 'knoten' ? { ort: 'knoten', knoten_id: r.knoten_id } : {});
        if (!instanzen.some((x) => gleicheInstanz(x, i))) instanzen.push(i);
      }
      const container = [...new Set(instanzen.map((i) => i.container))];
      const q = request.query;
      const angefragt = q.container !== undefined && q.container !== '' ? normalisiereInstanz(q.container, { ort: q.ort, knoten_id: q.knoten_id }) : null;
      const gewaehlt = waehleInstanz(instanzen, angefragt);
      return { success: true, schalter, katalog: await listeKatalog(), container, instanzen, gewaehlt: gewaehlt.container, gewaehlte_instanz: gewaehlt, auswahl: await leseAuswahl(gewaehlt) };
    } catch (error) { return deps.fehler(reply, katalogFehler(error)); }
  });

  fastify.put<{ Body: { container?: unknown; ort?: unknown; knoten_id?: unknown; cli_id?: unknown; installieren?: unknown; version_wunsch?: unknown; kanal?: unknown; autoupdate?: unknown } }>('/api/anbindungen/cli-katalog/auswahl', async (request, reply) => {
    try {
      const von = await recht(request);
      await katalogEin();
      const b = request.body ?? {};
      const zeile = await setzeAuswahl(b.container, b.cli_id, { installieren: b.installieren !== false, version_wunsch: b.version_wunsch, kanal: b.kanal, autoupdate: b.autoupdate === true }, akteurName(von), { ort: b.ort, knoten_id: b.knoten_id });
      request.log.info({ ort: zeile.ort, knoten_id: zeile.knoten_id, container: zeile.container_name, cli: zeile.cli_id, von: akteurName(von) }, 'cli-katalog: Auswahl gesetzt');
      return { success: true, auswahl: zeile };
    } catch (error) { return deps.fehler(reply, katalogFehler(error)); }
  });

  fastify.post<{ Body: { container?: unknown; ort?: unknown; knoten_id?: unknown; cli_id?: unknown; aktion?: unknown; ziel?: unknown } }>('/api/anbindungen/cli-katalog/aktion', async (request, reply) => {
    try {
      const von = await recht(request);
      await katalogEin();
      const b = request.body ?? {};
      const e = await fuehreKatalogAktionAus({ container: b.container, ort: b.ort, knoten_id: b.knoten_id, cli_id: b.cli_id, aktion: b.aktion, ziel: b.ziel, akteur: akteurName(von) });
      request.log.info({ container: e.container, cli: e.cli_id, aktion: e.aktion, ok: e.ok, von: akteurName(von) }, 'cli-katalog: Aktion ausgefuehrt');
      // success=true auch bei fehlgeschlagener Aktion (ok/fehler stehen im Koerper), damit die Web-UI Ausgabe und Fehlertext anzeigen kann.
      return { ...e, success: true };
    } catch (error) { return deps.fehler(reply, katalogFehler(error)); }
  });

  // P33-T2: eigene Modell-Endpunkte (OpenAI-kompatibel, LAN oder extern). Schalter modell_endpunkte (Standard AUS, prueft der core-Dienst).
  // Nur die interaktive User-Sitzung: Endpunkte tragen Schluessel und Kosten, Agenten verwalten sie nicht.
  const endpunktUser = async (request: FastifyRequest) => {
    const a = await deps.akteur(request);
    if (a?.art !== 'user') throw new ProfilVerwaltungFehler('recht_fehlt', { grund: 'Eigene Endpunkte verwaltet nur der User in der Web-Sitzung.' });
  };
  const endpunktFehler = async (reply: FastifyReply, error: unknown) => {
    if (!(error instanceof EndpunktFehler)) return deps.fehler(reply, error);
    const status = /nicht_gefunden|unbekannt$/.test(error.code) ? 404 : /funktion_aus|vergeben|existiert|konflikt/.test(error.code) ? 409 : 400;
    const schalter = await leseEndpunkteSchalter().catch(() => null);
    return reply.code(status).send({ success: false, error: { code: error.code, message: error.code, details: error.details ?? null }, schalter });
  };

  // P35-T46 Stufe 1: Konto-Freigaben für bereits bereitgestellte Container.
  const runtimeInstanzKonto = (request: FastifyRequest): string => {
    const konto = accountPrincipal(request)?.account_id;
    if (!konto && accountsErzwungen()) throw new ProfilVerwaltungFehler('recht_fehlt');
    return konto ?? BESTANDS_ACCOUNT_ID;
  };
  const runtimeInstanzFehler = (reply: FastifyReply, error: unknown) => {
    if (error instanceof RuntimeKnotenFehler) return reply.code(409).send({ success:false, error: { code:error.code, message:error.message } });
    if (!(error instanceof RuntimeInstanzFehler)) return deps.fehler(reply, error);
    const status = error.code === 'funktion_aus' ? 409
      : ['instanz_unbekannt', 'freigabe_abgelehnt'].includes(error.code) ? 404 : 400;
    return reply.code(status).send({ success: false, error: { code: error.code, message: error.code } });
  };

  const instanzPfad = RUNTIME_INSTANZEN_PFAD;
  fastify.get<{ Querystring:{recht?:string} }>(instanzPfad, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    try {
      const recht=request.query.recht ?? 'einsehen';
      if (recht!=='einsehen' && recht!=='nutzen') throw new RuntimeInstanzFehler('recht_ungueltig');
      return { success: true, instanzen: await listeRuntimeInstanzen(runtimeInstanzKonto(request),recht) };
    } catch (error) { return runtimeInstanzFehler(reply, error); }
  });

  fastify.post<{ Params: { knoten:string } }>(instanzPfad + '/knoten/:knoten/bereitstellen', async (request,reply) => {
    reply.header('Cache-Control','no-store');
    try {
      const konto=runtimeInstanzKonto(request), nodeId=request.params.knoten, name=CLI_CONTAINER_STANDARD;
      if (!(await leseCliContainerSchalter()).aktiv) throw new RuntimeInstanzFehler('funktion_aus');
      if (!await pruefeRuntimeInstanzProvision(konto,nodeId,getPool())) throw new RuntimeInstanzFehler('registrierung_abgelehnt');
      const image=(await getPool().query<{image:string}>(`SELECT image FROM agent_runtime_instances
        WHERE container_name=$1 AND runtime IN ('claude','codex') ORDER BY runtime='claude' DESC LIMIT 1`,[name])).rows[0]?.image;
      if (!image || !istAgentRuntimeImage(image)) throw new RuntimeInstanzFehler('runtime_image_unbekannt');
      const w=await leseRuntimeUeberwachungWerte();
      const r=await runtimeAuftrag({nodeId,runtime:'cli',bereitstellung:{konto},lang:true,
        nachricht:{op:'bereitstellen',name,parameter:{name,image,runtime:'cli',logische_root:'runtime-instanz',
          memory_mb:w.knoten_container_memory_mb || w.container_memory_mb_cli, cpu:w.knoten_container_cpu_kerne,
          pids:w.container_pids_limit,tmpfs_mb:w.container_tmpfs_mb,cli_behalten:w.cli_behalten}}});
      if (r.ok!==true || typeof r.id!=='string') throw new RuntimeInstanzFehler('runtime_instanz_provision_fehlgeschlagen');
      return reply.code(201).send({success:true,instanz:await registriereProvisionierteRuntimeInstanz(konto,nodeId,r.id)});
    } catch (error) { return runtimeInstanzFehler(reply,error); }
  });

  fastify.post<{ Params: { knoten: string }; Body: { container?: string } }>(instanzPfad + '/knoten/:knoten', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    try {
      if (typeof request.body?.container !== 'string') throw new RuntimeInstanzFehler('container_ungueltig');
      const instanz = await uebernehmeTrayRuntimeInstanz(runtimeInstanzKonto(request), request.params.knoten, request.body.container);
      return { success: true, instanz };
    } catch (error) { return runtimeInstanzFehler(reply, error); }
  });

  fastify.post<{ Params: { id: string }; Body: { generation?: number; aktion?: string } }>(
    instanzPfad + '/:id/aktionen', async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      try {
        const { generation, aktion } = request.body ?? {};
        if (typeof generation !== 'number' || !Number.isInteger(generation) || generation < 1 ||
            (aktion !== 'zustand' && aktion !== 'starten' && aktion !== 'stoppen'))
          throw new RuntimeInstanzFehler('aktion_ungueltig');
        const ziel = { id:request.params.id, generation, konto:runtimeInstanzKonto(request), recht:'steuern' as const };
        const i = await pruefeRuntimeInstanzWorkZiel(ziel, getPool());
        if (!i) throw new RuntimeInstanzFehler('instanz_unbekannt');
        const ergebnis = await runtimeAuftrag({ nodeId:i.knoten_id, runtime:'cli', instanz:ziel,
          nachricht:{ op:aktion, name:i.container_name } });
        if (ergebnis.ok !== true) throw new RuntimeInstanzFehler('runtime_instanz_aktion_fehlgeschlagen');
        const aktuell = await pruefeRuntimeInstanz(ziel.konto, ziel.recht, ziel);
        if (!aktuell) throw new RuntimeInstanzFehler('instanz_unbekannt');
        return { success:true, id:i.id, generation, aktion, ...(typeof ergebnis.running === 'boolean' ? { running:ergebnis.running } : {}) };
      } catch (error) { return runtimeInstanzFehler(reply, error); }
    });

  fastify.post<{ Params: { id:string; runtime:string }; Body: { generation?:number } }>(
    instanzPfad + '/:id/daemon/:runtime', async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      try {
        const {id,runtime} = request.params;
        const generation=request.body?.generation;
        if ((runtime !== 'claude' && runtime !== 'codex') || typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation<1)
          throw new RuntimeInstanzFehler('aktion_ungueltig');
        await stelleRuntimeInstanzDaemonZugangAus(id,generation,runtime,runtimeInstanzKonto(request));
        return {success:true,id,generation,runtime};
      } catch (error) { return runtimeInstanzFehler(reply,error); }
    });

  fastify.post<{ Params: { id:string }; Body: { generation?:number; project?:string; agent?:string } }>(
    instanzPfad + '/:id/share-uebergabe', async (request,reply) => {
      reply.header('Cache-Control','no-store');
      try {
        const { generation,project,agent }=request.body ?? {};
        if (typeof project!=='string' || typeof agent!=='string' || typeof generation!=='number' || !Number.isSafeInteger(generation) || generation<1)
          throw new RuntimeInstanzFehler('aktion_ungueltig');
        return {success:true,...await uebergibRuntimeInstanzShare({
          projekt:project,agent,konto:runtimeInstanzKonto(request),zielId:request.params.id,zielGeneration:generation,
        })};
      } catch (error) { return runtimeInstanzFehler(reply,error); }
    });

  fastify.post<{ Params: { id:string }; Body: { generation?:number; project:string; name:unknown; model:unknown; expertise:unknown; task:unknown; transfer_id?:string } }>(
    instanzPfad + '/:id/start', async (request,reply) => {
      reply.header('Cache-Control','no-store');
      try {
        const konto=runtimeInstanzKonto(request);
        const {generation,project,name,model,expertise,task,transfer_id}=request.body ?? {};
        if (typeof project !== 'string' || typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation<1)
          throw new RuntimeInstanzFehler('aktion_ungueltig');
        const rolle=accountPrincipal(request)?.account_rolle ?? 'instanz_admin';
        return await mitAccountZugang({accountId:konto,rolle}, () => spawneImContainer({
          project,name,model,expertise,task,runtime_instanz_id:request.params.id,runtime_instanz_generation:generation,runtime_share_uebergabe_id:transfer_id,
        },{art:'user'}));
      } catch (error) { return runtimeInstanzFehler(reply,error); }
    });

  fastify.get<{ Params: { id: string } }>(instanzPfad + '/:id/freigaben', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    try {
      return { success: true, freigaben: await listeRuntimeInstanzFreigaben(request.params.id, runtimeInstanzKonto(request)) };
    } catch (error) { return runtimeInstanzFehler(reply, error); }
  });

  type FreigabeParams = { id: string; konto: string };
  fastify.put<{ Params: FreigabeParams; Body: { rechte?: unknown; gueltig_bis?: unknown } }>(
    instanzPfad + '/:id/freigaben/:konto', async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      try {
        const { id, konto } = request.params;
        const freigabe = await setzeRuntimeInstanzFreigabe(id, runtimeInstanzKonto(request), konto,
          request.body?.rechte, request.body?.gueltig_bis);
        return { success: true, freigabe };
      } catch (error) { return runtimeInstanzFehler(reply, error); }
    });

  fastify.delete<{ Params: FreigabeParams }>(instanzPfad + '/:id/freigaben/:konto', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    try {
      const { id, konto } = request.params;
      return { success:true,...await widerrufeRuntimeInstanzMitStopp(id,runtimeInstanzKonto(request),konto) };
    } catch (error) { return runtimeInstanzFehler(reply, error); }
  });

  fastify.get('/api/anbindungen/endpunkte', async (request, reply) => {
    try {
      await endpunktUser(request);
      const schalter = await leseEndpunkteSchalter();
      if (!schalter.aktiv) return { success: true, schalter, endpunkte: [], parameter_katalog: ENDPUNKT_PARAMETER, typen: ENDPUNKT_TYPEN, hinweis: 'Schalter modell_endpunkte ist AUS (Standard).' };
      // P33 (16.12.): nur eigene + dem Konto geteilte Endpunkte (ohne Kontobetrieb: Bestand-Konto, alle).
      const konto = aktuellerAccountZugang()?.accountId ?? null;
      const [endpunkte, tray_knoten] = await Promise.all([listeEndpunkte(konto), trayEndpunktKnoten(konto)]);
      return { success: true, schalter, endpunkte, tray_knoten, parameter_katalog: ENDPUNKT_PARAMETER, typen: ENDPUNKT_TYPEN };
    } catch (error) { return endpunktFehler(reply, error); }
  });

  fastify.post<{ Body: Record<string, unknown> }>('/api/anbindungen/endpunkte', async (request, reply) => {
    try {
      await endpunktUser(request);
      const { id: _ohneId, ...b } = request.body ?? {};
      const e = await speichereEndpunkt(b, 'user', aktuellerAccountZugang()?.accountId ?? null);
      request.log.info({ endpunkt: e.id }, 'endpunkte: angelegt');
      return reply.code(201).send({ success: true, endpunkt: e, schalter: await leseEndpunkteSchalter() });
    } catch (error) { return endpunktFehler(reply, error); }
  });

  fastify.put<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/anbindungen/endpunkte/:id', async (request, reply) => {
    try {
      await endpunktUser(request);
      await pruefeEndpunktKonto(request.params.id, aktuellerAccountZugang()?.accountId ?? null, true);
      const e = await speichereEndpunkt({ ...(request.body ?? {}), id: request.params.id }, 'user');
      request.log.info({ endpunkt: e.id }, 'endpunkte: geaendert');
      return { success: true, endpunkt: e, schalter: await leseEndpunkteSchalter() };
    } catch (error) { return endpunktFehler(reply, error); }
  });

  fastify.delete<{ Params: { id: string } }>('/api/anbindungen/endpunkte/:id', async (request, reply) => {
    try {
      await endpunktUser(request);
      await pruefeEndpunktKonto(request.params.id, aktuellerAccountZugang()?.accountId ?? null, true);
      const r = await loescheEndpunkt(request.params.id);
      request.log.info({ endpunkt: request.params.id, ...r }, 'endpunkte: geloescht');
      return { success: true, ...r, schalter: await leseEndpunkteSchalter() };
    } catch (error) { return endpunktFehler(reply, error); }
  });

  fastify.post<{ Params: { id: string } }>('/api/anbindungen/endpunkte/:id/test', async (request, reply) => {
    try {
      await endpunktUser(request);
      // Ergebnis des Tests (auch fehlgeschlagen) steht im Koerper, success=true damit die Web-UI es zeigen kann.
      const konto = aktuellerAccountZugang()?.accountId ?? null;
      await pruefeEndpunktKonto(request.params.id, konto, false);
      const id = request.params.id;
      const trayModelle = konto ? () => trayEndpunktAuftrag(id, 'endpunkt-test', {konto}, 'GET', 'models') : undefined;
      return { success: true, test: await testeEndpunkt(id, undefined, trayModelle), schalter: await leseEndpunkteSchalter() };
    } catch (error) { return endpunktFehler(reply, error); }
  });

  // P33 Schritt 5: Verteilung, Last, letzte Nutzung je Endpunkt + Projektfreigabe durch den User selbst.
  const userAkteur = () => ({ art: 'user' as const, account_id: aktuellerAccountZugang()?.accountId ?? null });
  fastify.get<{ Querystring: { tage?: string } }>('/api/anbindungen/endpunkte/verteilung', async (request, reply) => {
    try {
      await endpunktUser(request);
      const sicht = await koordinatorSicht(userAkteur(), Math.trunc(Number(request.query.tage)) || 30);
      return { success: true, ...sicht, projekte: await sichtbareUserProjekte(), schalter: await leseEndpunkteSchalter() };
    } catch (error) { return endpunktFehler(reply, error); }
  });
  fastify.post<{ Params: { name: string }; Body: { project?: unknown } }>('/api/anbindungen/endpunkte/:name/projekte', async (request, reply) => {
    try {
      await endpunktUser(request);
      const r = await gibProjektFrei(userAkteur(), { name: request.params.name, project: typeof request.body?.project === 'string' ? request.body.project : '' });
      request.log.info({ endpunkt: r.endpunkt, project: r.project, neu: r.freigegeben }, 'endpunkte: Projekt freigegeben (User)');
      return { success: true, ...r };
    } catch (error) { return endpunktFehler(reply, error); }
  });
  fastify.delete<{ Params: { name: string; project: string } }>('/api/anbindungen/endpunkte/:name/projekte/:project', async (request, reply) => {
    try {
      await endpunktUser(request);
      const r = await entzieheProjekt(userAkteur(), { name: request.params.name, project: request.params.project });
      request.log.info({ endpunkt: request.params.name, project: request.params.project, ...r }, 'endpunkte: Projektfreigabe entzogen (User)');
      return { success: true, ...r };
    } catch (error) { return endpunktFehler(reply, error); }
  });

  fastify.post<{ Params: { id: string }; Body: { modelle?: unknown } }>('/api/anbindungen/endpunkte/:id/importieren', async (request, reply) => {
    try {
      await endpunktUser(request);
      const m = request.body?.modelle;
      const nur = Array.isArray(m) ? m.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : undefined;
      await pruefeEndpunktKonto(request.params.id, aktuellerAccountZugang()?.accountId ?? null, true);
      const r = await importiereModelle(request.params.id, nur);
      request.log.info({ endpunkt: request.params.id, importiert: r.importiert.length, aktualisiert: r.aktualisiert.length }, 'endpunkte: Modelle importiert');
      return { success: true, ...r, schalter: await leseEndpunkteSchalter() };
    } catch (error) { return endpunktFehler(reply, error); }
  });
}
