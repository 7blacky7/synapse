import { leseApiLaufWahl, leseWirksameApiLaufWahl, mitApiWahlSperre, type ApiLaufWahl } from '@synapse/core';
import { fuehreAboApiWechselTakt, uebernehmeKostenlosenAboLauf } from '../api-agent-auswahl.js';
import { AgentRuntimeRepository } from './repository.js';
import { CodexRuntimeDriver } from './codex-driver.js';
import { ClaudeRuntimeDriver } from './claude-driver.js';
import { FreeModelPoolDriver } from './free-pool-driver.js';
import { TerminalSessionRegistry } from './terminal-sessions.js';
import { istMainRuntimeDaemonFehler, mainRuntimeDaemonFehlt } from './dauerhafter-main.js';
import { starteRuntimeKnotenVermittler } from '../runtime-knoten-vermittler.js';
import type { AgentRuntimeDriver, MainAgentSession, RuntimeName, RuntimeStatus } from './types.js';
import { leseHauptagentSchalter, stelleMainIdentitaetSicher, fuehreRuntimeWechselAus, fuehreZustellungAus, hauptagentIdentitaetsId, istMainLaufRuntime, CLI_CONTAINER_STANDARD, leseMainLauf, runtimeDaemonAngemeldet, AGY_MODELL_SCHLUESSEL, leseMainProfilModell, stelleMainLaufSicher, MainLaufFehler, type MainLaufStand } from '@synapse/core';
import { fuehreMainWarteschlangeAus, warteschlangeAktiv } from '@synapse/core';
import { fuehreStartOrtZustellungenAus, fuehreModInboxZustellungenAus, pruefeVerwaisteSpezialistenJobs } from '@synapse/core';
import { registriereCliModellKatalog, standardModellFuerRuntime, type CliModellRuntime, type StandardModellWahl } from '@synapse/core';
import {
  fuehreUeberwachungsTaktAus, leseRuntimeUeberwachungWerte, registriereUeberwachungsDienste, registriereFreeAusfuehrer, fuehreCliUpdatesAus, type UeberwachungsDienste, type UeberwachungTaktBericht,
} from '@synapse/core';

/**
 * P22-T58 F5: Pruefraster fuer faellige CLI-Updates; ob eins faellig ist, entscheidet die Einstellung cli_update_stunden.
 * P22-T60: laeuft unabhaengig vom Schalter runtime_ueberwachung (abschaltbar nur ueber cli_update_automatisch).
 */
const CLI_UPDATE_PRUEF_MS = 10 * 60_000;

/** P22-T58: erster Ueberwachungstakt nach dem Start; danach Einstellung takt_sekunden (Schalter runtime_ueberwachung, Standard AUS). */
const UEBERWACHUNG_START_MS = 15_000;

/** P22-T6: Takt der Nachrichten-Zustellung an den Hauptagenten im Container (Ledger agent_zustellungen). */
const ZUSTELL_TAKT_MS = Math.max(500, Number(process.env.SYNAPSE_HAUPTAGENT_ZUSTELL_MS) || 2_000);

/** P22-T6c: Takt des Runtime-Wechsel-Ausfuehrers (runtime_wechsel-Auftraege des Hauptagenten). */
const RUNTIME_WECHSEL_TAKT_MS = 10_000;

/** P22-T73: Takt der Warteschlange des Main-Chats (Schalter main_warteschlange; ohne wartende Zeile nur eine Abfrage). */
const WARTESCHLANGE_TAKT_MS = Math.max(1_000, Number(process.env.SYNAPSE_HAUPTAGENT_WARTESCHLANGE_MS) || 3_000);

/** Ein neuer Containerstart ist ein Zeitbeleg. Der Rohbefund über das Prozessende bleibt unverändert. */
export function mainContainerWechsel(status: RuntimeStatus, lauf: MainLaufStand) {
  const wrapper = lauf.wrapper;
  const start = status.container.gestartetAm;
  if (status.container.name !== CLI_CONTAINER_STANDARD || status.container.status !== 'running' ||
      status.pruefung?.quelle === 'letzter_guter_stand' || lauf.zustand !== 'aus' ||
      wrapper?.status !== 'crashed' || wrapper.runtime !== status.runtime || !wrapper.last_activity || !start) return null;
  const gestartet = Date.parse(start);
  const zuletztAktiv = Date.parse(wrapper.last_activity);
  if (!Number.isFinite(gestartet) || !Number.isFinite(zuletztAktiv) || gestartet <= zuletztAktiv) return null;
  return { container_gestartet_am: start, wrapper_zuletzt_aktiv: wrapper.last_activity };
}

export class AgentRuntimeManager {
  readonly terminals = new TerminalSessionRegistry();
  private readonly repository = new AgentRuntimeRepository();
  private readonly drivers = new Map<RuntimeName, AgentRuntimeDriver>();

  constructor() {
    const codex = new CodexRuntimeDriver(this.repository);
    const claude = new ClaudeRuntimeDriver(this.repository);
    // Dritte Runtime ohne Container: reine HTTP-Aufrufe gegen den Modell-Pool.
    const freePool = new FreeModelPoolDriver(this.repository);
    this.drivers.set(codex.runtime, codex);
    this.drivers.set(claude.runtime, claude);
    this.drivers.set(freePool.runtime, freePool);
    // P22-T6c: runtime_wechsel braucht beide Container-Daemons (alte Runtime stoppt, neue startet) - die API fuehrt ihn aus.
    this.wechselTimer = setInterval(() => { void this.runtimeWechselTakt(); }, RUNTIME_WECHSEL_TAKT_MS);
    this.wechselTimer.unref();
    this.zustellTimer = setInterval(() => { void this.zustellTakt(); }, ZUSTELL_TAKT_MS);
    this.zustellTimer.unref();
    this.warteschlangeTimer = setInterval(() => { void this.warteschlangeTakt(); }, WARTESCHLANGE_TAKT_MS);
    this.warteschlangeTimer.unref();
    // P22-T58: Ueberwachung der Runtime-Container (Container nur Prozesshalter, Entscheidungen hier in der API).
    registriereUeberwachungsDienste(this.ueberwachungsDienste);
    registriereFreeAusfuehrer({
      abo: uebernehmeKostenlosenAboLauf,
      verfuegbar: async () => ({ ja: false, grund: 'nur_abo_kette_mit_kostenbeleg' }),
      uebernehme: async () => { throw new Error('free_abo_modellbeleg_fehlt'); },
      beende: async () => { throw new Error('free_abo_rueckkehr_ueber_abo_kette'); },
    });
    // P24-T23: Hooks der Knoten-Runtime-Auftraege (work_jobs runtime_auftrag) in diesem Prozess anmelden.
    void starteRuntimeKnotenVermittler().catch((e) => console.error('[agent-runtime] runtime-knoten-vermittler:', (e as Error).message));
    // P22-T62: core prueft/waehlt Main-Modelle an den ausgelesenen CLI-Listen (Schalter hauptagent_cli_modelle).
    registriereCliModellKatalog(async (runtime) => {
      const l = await this.driver(runtime).modelle!();
      return { grund: l.grund, alias_ziele: l.alias_ziele, modelle: l.modelle.map((m) => ({ id: m.id, name: m.name, beschreibung: m.beschreibung, sichtbar: m.sichtbar,
        gruppe: m.gruppe, familie: m.familie, standard: m.standard, effort_stufen: m.effort_stufen, standard_effort: m.standard_effort })) };
    });
    this.planeUeberwachung(UEBERWACHUNG_START_MS);
    this.cliUpdateTimer = setInterval(() => { void fuehreCliUpdatesAus(this.ueberwachungsDienste).catch(() => undefined); }, CLI_UPDATE_PRUEF_MS);
    this.cliUpdateTimer.unref();
  }

  private cliUpdateTimer: NodeJS.Timeout | null = null;

  private ueberwachungTimer: NodeJS.Timeout | null = null;
  private beendet = false;

  /** P22-T58: Docker-Seite der Runtime-Ueberwachung (core fuehrt Bewertung, Stand und Ereignisse). */
  private readonly ueberwachungsDienste: UeberwachungsDienste = {
    beobachte: (runtime, o) => {
      const d = this.driver(runtime);
      if (!d.beobachte) throw new Error('Runtime ohne Container: ' + runtime);
      return d.beobachte(o);
    },
    starteContainer: async (runtime) => { await this.nurAusdruecklichAufKnoten(runtime, 'container_start'); await this.driver(runtime).start(); },
    neustartContainer: async (runtime) => {
      const d = this.driver(runtime);
      if (!d.neustart) throw new Error('Runtime ohne Container: ' + runtime);
      await this.nurAusdruecklichAufKnoten(runtime, 'container_restart');
      await d.neustart();
    },
    mainRuntime: async () => (await this.repository.getAssignedMain())?.runtime ?? null,
    standardModell: (runtime) => this.standardModell(runtime),
    stoppeContainer: async (runtime) => { await this.driver(runtime).stop(); },
    cliUpdate: async (runtime, o) => {
      const d = this.driver(runtime);
      if (!d.cliUpdate) throw new Error('Runtime ohne Container: ' + runtime);
      const r = await d.cliUpdate(o);
      // Vorrang-Auftrag 11.12.: nach dem Update die Modellliste der CLI sofort neu lesen (veralteter CLI-Cache wird verworfen).
      if (r.ok && d.modelle) void d.modelle({ neu: true }).catch(() => undefined);
      return r;
    },
  };

  /** P24-T23: Runtimes auf einem Tray-Knoten startet/restartet nur ein ausdruecklicher Auftrag (User), nie die Ueberwachung. */
  private async nurAusdruecklichAufKnoten(runtime: string, massnahme: string): Promise<void> {
    const ort = await (this.driver(runtime) as { ort?: () => Promise<string> }).ort?.().catch(() => 'lokal');
    if (ort === 'knoten') throw new Error(`runtime_knoten_nur_ausdruecklich: ${massnahme} fuer '${runtime}' auf einem Tray-Knoten nur auf ausdruecklichen Auftrag`);
  }

  private planeUeberwachung(ms: number): void {
    if (this.beendet) return;
    this.ueberwachungTimer = setTimeout(() => { void this.ueberwachungTakt(); }, ms);
    this.ueberwachungTimer.unref();
  }

  private async ueberwachungTakt(): Promise<void> {
    let naechster = UEBERWACHUNG_START_MS;
    try {
      await fuehreUeberwachungsTaktAus(this.ueberwachungsDienste);
      // P29-T20: Claude-Kontingent per /usage nach der Taktregel (eigene Pruefung von Schalter, Abstand und Aktivitaet; wirft nie).
      const { fuehreClaudeUsageTaktAus, fuehreAgyUsageTaktAus } = await import('./cli-kontingent-probe.js');
      const { runtimeZugriff } = await import('./container-zugriff.js');
      await fuehreClaudeUsageTaktAus(runtimeZugriff('claude') ?? null);
      // P29-T24: Antigravity im selben Container, gleiche Regel (wartet nie auf die Abfrage).
      await fuehreAgyUsageTaktAus(runtimeZugriff('claude') ?? null);
      const { fuehreAgyModelleTaktAus } = await import('./cli-agy-modelle.js');
      await fuehreAgyModelleTaktAus(runtimeZugriff('claude') ?? null);
      naechster = (await leseRuntimeUeberwachungWerte()).takt_sekunden * 1000;
    } catch (error) {
      console.error('[agent-runtime] Runtime-Ueberwachung:', (error as Error).message);
    } finally {
      this.planeUeberwachung(naechster);
    }
  }

  /** P22-T58: Takt sofort (REST/Web-UI); trocken = nur bewerten. */
  ueberwachungJetzt(trocken: boolean): Promise<UeberwachungTaktBericht> {
    return fuehreUeberwachungsTaktAus(this.ueberwachungsDienste, { trocken });
  }

  /** Altstandard (Schalter hauptagent_cli_modelle AUS): codex = CLI-Standard, claude = Runtime-Modell bzw. 'sonnet'. */
  private async altStandardModell(runtime: string): Promise<string> {
    return runtime === 'codex' ? 'codex' : ((await this.repository.get('claude'))?.model ?? 'sonnet');
  }

  /** P22-T62: Standard ohne ausdrueckliches Modell; EIN = User-Wahl der Runtime bzw. kleinstes Modell der CLI-Liste. */
  standardModellWahl(runtime: CliModellRuntime): Promise<StandardModellWahl> {
    return standardModellFuerRuntime(runtime, () => this.altStandardModell(runtime));
  }

  private async standardModell(runtime: string): Promise<string> {
    if (runtime !== 'claude' && runtime !== 'codex') return this.altStandardModell(runtime);
    const w = await this.standardModellWahl(runtime);
    if (!w.modell) throw new Error('standardmodell_unbestimmt: ' + (w.grund ?? runtime));
    return w.modell;
  }

  private zustellTimer: NodeJS.Timeout | null = null;
  private zustellLaeuft = false;

  /** P22-T6: Nachrichten an den Main (inbox/chat/channel/event) ueber den Container-Daemon zustellen. */
  private async zustellTakt(): Promise<void> {
    // P22-T113 Stufe 2: alle uebrigen Agenten ueber den Daemon ihres Startorts (Schalter agent_start_ort, eigene Drossel,
    // je Identitaet nie parallel). Ohne await: lange Modell-Zuege halten die Main-Zustellung nicht auf. Wirft nie.
    void pruefeVerwaisteSpezialistenJobs();
    void fuehreStartOrtZustellungenAus();
    // P22-T134: interaktive Sitzungen ohne Wrapper ueber die Mod-Inbox ihres PC-Daemons (Schalter mod_inbox). Wirft nie.
    void fuehreModInboxZustellungenAus();
    if (this.zustellLaeuft) return;
    this.zustellLaeuft = true;
    try {
      if (!(await leseHauptagentSchalter()).aktiv) return;
      const identityId = await hauptagentIdentitaetsId();
      const runtime = (await this.repository.getAssignedMain())?.runtime;
      if (!identityId || !istMainLaufRuntime(runtime)) return;
      await fuehreZustellungAus({ identity_id: identityId, runtime });
    } catch (error) {
      console.error('[agent-runtime] Zustellung:', (error as Error).message);
    } finally {
      this.zustellLaeuft = false;
    }
  }

  private warteschlangeTimer: NodeJS.Timeout | null = null;
  private warteschlangeLaeuft = false;

  /** P22-T73: wartende Main-Chat-Nachrichten nach der Wiederherstellung zustellen (einzeln bzw. als Buendel). */
  private async warteschlangeTakt(): Promise<void> {
    if (this.warteschlangeLaeuft) return;
    this.warteschlangeLaeuft = true;
    try {
      if (!(await leseHauptagentSchalter()).aktiv) return;
      const identityId = await hauptagentIdentitaetsId();
      if (!identityId) return;
      await fuehreMainWarteschlangeAus({
        identity_id: identityId, runtime: (await this.repository.getAssignedMain())?.runtime ?? null,
        dienste: { standardModell: (runtime) => this.standardModell(runtime) },
      });
    } catch (error) {
      console.error('[agent-runtime] Warteschlange:', (error as Error).message);
    } finally {
      this.warteschlangeLaeuft = false;
    }
  }

  /** P22-T71: zugewiesene Main-Runtime ohne Container-Status (fuer die Chat-Route). */
  async zugewieseneMainRuntime(): Promise<RuntimeName | null> {
    return (await this.repository.getAssignedMain())?.runtime ?? null;
  }

  private wechselTimer: NodeJS.Timeout | null = null;
  private wechselLaeuft = false;

  private async runtimeWechselTakt(): Promise<void> {
    if (this.wechselLaeuft) return;
    this.wechselLaeuft = true;
    try {
      void fuehreAboApiWechselTakt({ status: runtime => this.driver(runtime).status(), modell: runtime => this.standardModell(runtime) }).catch((error: unknown) => console.error('[abo-api-wechsel]', String(error)));
      if (!(await leseHauptagentSchalter()).aktiv) return;
      await fuehreRuntimeWechselAus({
        weiseMainZu: (runtime) => this.repository.assignMain(runtime),
        zugewiesen: async () => (await this.repository.getAssignedMain())?.runtime ?? null,
        standardModell: (runtime) => this.standardModell(runtime),
        // P22-T71: ueberlebt der alte Wrapper den Stop (Prozesstod nicht nachweisbar), wird sein Container neu gestartet.
        erzwingeStop: (runtime) => this.ueberwachungsDienste.neustartContainer(runtime),
      });
    } catch (error) {
      console.error('[agent-runtime] Runtime-Wechsel-Ausfuehrer:', (error as Error).message);
    } finally {
      this.wechselLaeuft = false;
    }
  }

  driver(runtime: string): AgentRuntimeDriver {
    const driver = this.drivers.get(runtime as RuntimeName);
    if (!driver) throw new Error('Unbekannte Agent-Runtime: ' + runtime);
    return driver;
  }

  listDrivers(): Array<{ runtime: RuntimeName; label: string }> {
    return [...this.drivers.values()].map((driver) => ({ runtime: driver.runtime, label: driver.label }));
  }

  async listStatuses(): Promise<RuntimeStatus[]> {
    return Promise.all([...this.drivers.values()].map((driver) => driver.status()));
  }

  async assignMain(runtime: RuntimeName | null): Promise<{ runtime: RuntimeName | null; status: RuntimeStatus | null }> {
    if (runtime) await this.assertMainRuntimeReady(runtime, false);
    await this.repository.assignMain(runtime);
    return this.mainAssignment();
  }

  async mainApiWahl(): Promise<{ identity_id: string; wahl: ApiLaufWahl } | null> {
    const id = await hauptagentIdentitaetsId();
    // P29-T2: gescheiterte Wahl wird bei api_laufwahl_robust aufgeloest -> CLI-Weg.
    const wahl = id ? await leseWirksameApiLaufWahl(id) : null;
    return id && wahl ? {identity_id:id,wahl} : null;
  }

  async mainAssignment(): Promise<{ runtime: RuntimeName | null; status: RuntimeStatus | null; api_lauf?: { identity_id: string; wahl: ApiLaufWahl };
    container_wechsel?: NonNullable<ReturnType<typeof mainContainerWechsel>> & { daemon_bereit: boolean; neustart_bereit: boolean } }> {
    const api = await this.mainApiWahl();
    if (api) return {runtime:null,status:null,api_lauf:api};
    const config = await this.repository.getAssignedMain();
    if (!config) return { runtime: null, status: null };
    const status = await this.driver(config.runtime).status();
    const ergebnis = { runtime: config.runtime, status };
    if (!istMainLaufRuntime(config.runtime) || status.container.name !== CLI_CONTAINER_STANDARD ||
        status.container.status !== 'running' || !status.container.gestartetAm) return ergebnis;
    const hauptagent = await leseHauptagentSchalter().catch(() => null);
    if (!hauptagent?.aktiv) return ergebnis;
    const id = await hauptagentIdentitaetsId().catch(() => null);
    const lauf = id ? await leseMainLauf(id).catch(() => null) : null;
    const wechsel = lauf ? mainContainerWechsel(status, lauf) : null;
    if (!wechsel || !id) return ergebnis;
    const daemon_bereit = await runtimeDaemonAngemeldet(config.runtime);
    const profil = await leseMainProfilModell(id).catch(() => null);
    const cliBereit = !!(profil && AGY_MODELL_SCHLUESSEL.test(profil)) ||
      (status.installed && status.authentication.status === 'authenticated');
    return { ...ergebnis, container_wechsel: { ...wechsel, daemon_bereit, neustart_bereit: daemon_bereit && cliBereit } };
  }

  async starteMainNachContainerwechsel(e: { runtime: 'claude' | 'codex'; container_gestartet_am: string; wrapper_zuletzt_aktiv: string }) {
    const schalter = await leseHauptagentSchalter();
    if (!schalter.aktiv) throw new MainLaufFehler('funktion_aus', { funktion: 'hauptagent', quelle: schalter.quelle });
    const id = await hauptagentIdentitaetsId();
    const stand = await this.mainAssignment();
    const wechsel = stand.container_wechsel;
    if (!id || stand.runtime !== e.runtime || !wechsel ||
        wechsel.container_gestartet_am !== e.container_gestartet_am || wechsel.wrapper_zuletzt_aktiv !== e.wrapper_zuletzt_aktiv) {
      throw new MainLaufFehler('main_neustart_veraltet');
    }
    if (!wechsel.neustart_bereit) throw new MainLaufFehler('main_neustart_nicht_bereit');
    const profil = await leseMainProfilModell(id);
    const modell = profil && AGY_MODELL_SCHLUESSEL.test(profil) ? profil : (await this.standardModellWahl(e.runtime)).modell;
    if (!modell) throw new MainLaufFehler('main_neustart_modell_fehlt');
    if ((await this.repository.getAssignedMain())?.runtime !== e.runtime || await hauptagentIdentitaetsId() !== id) {
      throw new MainLaufFehler('main_neustart_veraltet');
    }
    return stelleMainLaufSicher({
      identity_id: id, runtime: e.runtime, modell, warte_ms: 0,
      absturz_letzte_aktivitaet: wechsel.wrapper_zuletzt_aktiv,
    });
  }

  async createMainSession(runtime?: RuntimeName): Promise<MainAgentSession> {
    const api = await this.mainApiWahl();
    if (api) {
      if (api.wahl.phase!=='aktiv') throw new Error('api_wechsel_nicht_bereit');
      // Bestehende Session-Tabelle hat CLI-Runtime als Transport-Schluessel. Keine CLI-Readiness, kein Containerstart:
      // context.laufart/api-Modell + Identitaetswahl steuern den separaten API-Ausfuehrungsweg.
      const carrier = (await this.repository.getAssignedMain())?.runtime ?? 'claude';
      if (!(await this.repository.get(carrier))) await this.repository.ensureClaude();
      const session = await this.repository.createSession(carrier,api.identity_id);
      await this.repository.updateSession(session.id,{runtimeSessionId:null,context:{laufart:'api',modell:api.wahl.modell}});
      return {...session,runtimeSessionId:null,context:{laufart:'api',modell:api.wahl.modell}};
    }
    const assigned = (await this.repository.getAssignedMain())?.runtime;
    if (!assigned) throw new Error('Dem Main-Agenten ist noch keine Runtime zugewiesen');
    if (runtime && runtime !== assigned) throw new Error('Nur die aktuell zugewiesene Main-Agent-Runtime darf Sessions starten');
    try {
      await this.assertMainRuntimeReady(assigned);
    } catch (error) {
      // P22-T73: mit Warteschlange darf der Chat auch ohne bereite Runtime beginnen (die erste Nachricht wartet dann).
      const hauptagent = await leseHauptagentSchalter().then((s) => s.aktiv, () => false);
      if (!hauptagent || (istMainRuntimeDaemonFehler(error) && error.details?.warteschlange === false) || !(await warteschlangeAktiv())) throw error;
    }
    // P22-T36: Schalter hauptagent EIN -> Erstkontakt legt die Main-Identitaet an bzw. findet sie (Akteur User: diese
    // Route ist nur fuer den interaktiven User offen). AUS -> unveraendert.
    const haupt = await this.hauptagentFuerSession(assigned);
    const session = await this.repository.createSession(assigned, haupt.identityId);
    return haupt.info ? { ...session, hauptagent: haupt.info } : session;
  }

  private async hauptagentFuerSession(runtime: RuntimeName): Promise<{ identityId: string | null; info?: MainAgentSession['hauptagent'] }> {
    const schalter = await leseHauptagentSchalter();
    if (schalter.quelle === 'standard' && schalter.letzter_fehler) {
      throw new MainLaufFehler('hauptagent_schalter_nicht_lesbar', {
        grund: 'Der Zustand des Hauptagent-Schalters konnte nicht gelesen werden.',
        abhilfe: 'Server-Verbindung prüfen und die Chat-Sitzung erneut öffnen.',
      });
    }
    if (!schalter.aktiv) return { identityId: null };
    if (!istMainLaufRuntime(runtime)) return { identityId: null, info: { weg: 'altweg', fehler: 'runtime_nicht_umgestellt' } };
    try {
      const cfg = await this.repository.get(runtime);
      const r = await stelleMainIdentitaetSicher({ art: 'user' }, { modell: cfg?.model ?? null, runtime });
      return { identityId: r.identity_id, info: { weg: 'identitaet', identity_id: r.identity_id, outcome: r.outcome } };
    } catch (error) {
      switch ((error as { code?: string })?.code) {
        case 'ausweis_kern_aus':
          throw new MainLaufFehler('ausweis_kern_aus', {
            grund: 'Der Ausweis-Kern ist im virtuellen Projekt des Hauptagenten ausgeschaltet.',
            abhilfe: 'Den Produkt-Schalter agenten_ausweis für synapse-hauptagent einschalten und die Chat-Sitzung erneut öffnen.',
          });
        case 'agent_bezug_modus_nicht_beide':
          throw new MainLaufFehler('agent_bezug_modus_nicht_beide', {
            grund: 'Der aktuelle Agent-Bezug erlaubt die Main-Ausweis-Anlage nicht.',
            abhilfe: 'Den Agent-Bezug der Instanz prüfen. Für den Ausweis-Kern ist der Modus beide erforderlich.',
          });
        case 'identitaet_nicht_aktiv':
          throw new MainLaufFehler('identitaet_nicht_aktiv', {
            grund: 'Die vorhandene Hauptagent-Identität ist deaktiviert.',
            abhilfe: 'Die Hauptagent-Identität reaktivieren und die Chat-Sitzung erneut öffnen.',
          });
        default:
          throw new MainLaufFehler('hauptagent_ausweis_anlage_fehlgeschlagen', {
            grund: 'Der Ausweis des Hauptagenten konnte nicht bereitgestellt werden.',
            abhilfe: 'Hauptagent-Identität und Ausweisstatus prüfen. Bei einem vorübergehenden Fehler die Chat-Sitzung erneut öffnen.',
          });
      }
    }
  }

  async assertMainRuntimeReady(runtime: RuntimeName, requireAssigned = true, zielModell?: string | null): Promise<RuntimeStatus> {
    const assigned = (await this.repository.getAssignedMain())?.runtime;
    if (requireAssigned && assigned !== runtime) throw new Error('Runtime ist dem Main-Agenten nicht zugewiesen');
    const status = await this.driver(runtime).status();
    if (istMainLaufRuntime(runtime)) {
      const id = requireAssigned && zielModell === undefined && (await leseHauptagentSchalter()).aktiv ? await hauptagentIdentitaetsId() : null;
      const modell = id ? await leseMainProfilModell(id) : zielModell;
      if (modell && AGY_MODELL_SCHLUESSEL.test(modell)) {
        // Claude/Codex transportieren den Auftrag. Die Antigravity-Anmeldung prüft der vorhandene Runtime-Worker beim Start.
        if (status.container.name !== CLI_CONTAINER_STANDARD || status.container.status !== 'running')
          throw new Error('agy_container_nicht_bereit: Starte den gemeinsamen CLI-Container und prüfe Antigravity unter Anbindungen.');
        if (!await runtimeDaemonAngemeldet(runtime)) throw mainRuntimeDaemonFehlt(runtime);
        return { ...status, model: modell };
      }
    }
    if (!status.installed || status.container.status !== 'running' || status.authentication.status !== 'authenticated') {
      throw new Error('Main-Agent-Runtime ist nicht installiert, laufend und authentifiziert');
    }
    return status;
  }

  async getMainSession(id: string): Promise<MainAgentSession> {
    const session = await this.repository.getSession(id);
    if (!session) throw new Error('Main-Agent-Sitzung nicht gefunden');
    return session;
  }

  async markSessionRunning(id: string): Promise<void> {
    const session = await this.getMainSession(id);
    const claim = async () => {
      const w = session.identityId ? await leseApiLaufWahl(session.identityId) : null;
      if(w && w.phase!=='aktiv') throw new Error('api_wechsel_nicht_bereit');
      if (!await this.repository.claimSession(id)) throw new Error('Main-Agent-Sitzung verarbeitet bereits eine Nachricht');
    };
    if(session.identityId) await mitApiWahlSperre([session.identityId],claim);
    else await claim();
  }

  async completeSession(id: string, runtimeSessionId: string | null, context: Record<string, unknown> | null): Promise<void> {
    await this.repository.updateSession(id, { runtimeSessionId, context, status: 'completed', lastError: null });
  }

  async failSession(id: string, error: Error): Promise<void> {
    await this.repository.updateSession(id, { status: 'error', lastError: error.message });
  }

  shutdown(): void {
    if (this.wechselTimer) clearInterval(this.wechselTimer);
    if (this.zustellTimer) clearInterval(this.zustellTimer);
    if (this.warteschlangeTimer) clearInterval(this.warteschlangeTimer);
    this.beendet = true;
    if (this.ueberwachungTimer) clearTimeout(this.ueberwachungTimer);
    if (this.cliUpdateTimer) clearInterval(this.cliUpdateTimer);
    registriereUeberwachungsDienste(null);
    registriereCliModellKatalog(null);
    this.terminals.closeAll();
  }
}

let singleton: AgentRuntimeManager | null = null;

export function getAgentRuntimeManager(): AgentRuntimeManager {
  if (!singleton) singleton = new AgentRuntimeManager();
  return singleton;
}

export function shutdownAgentRuntimeManager(): void {
  singleton?.shutdown();
  singleton = null;
}
