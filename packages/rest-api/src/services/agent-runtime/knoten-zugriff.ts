/**
 * P24-T23 Schritt 2b (Entwurf thought 8620f3ee, User 26.11.2026): Agenten-Runtime auf einem Tray-Knoten.
 *
 * KnotenZugriff = RuntimeContainerZugriff ueber work_jobs (kind 'runtime_auftrag', capability 'agent_runtime',
 *   rest-api runtime-knoten-vermittler.ts). Der Knoten (compute-node-agent runtimeknoten.ts) fuehrt jede Operation mit seinem
 *   lokalen docker aus; kein Docker-Socket uebers Netz, keine neue Netzfreigabe. stdin-Inhalte (Daemon-Zugang, CA-Bundle) gehen
 *   NIE in die Nutzlast, sondern einmalig ueber die Geheimnis-Route (claimToken).
 * OrtZugriff = der Zugriff, den die Driver im Betrieb benutzen: Spalte agent_runtime_instances.ort ('server' Bestand | 'knoten'
 *   + knoten_id, Schema 184). Ort 'knoten' wirkt nur mit Produkt-Schalter runtime_knoten AN; sonst klare Ablehnung
 *   (runtime_knoten_aus), nie stiller Rueckfall auf den Server. Lesefehler (Spalte fehlt) -> lokal (Bestand). 5 s Puffer.
 * Ort setzen nur ausdruecklich (setzeRuntimeOrt, User-Route POST /api/agent-runtimes/:runtime/ort), nie automatisch; die
 *   Runtime-Ueberwachung startet/restartet Knoten-Runtimes nie selbst (manager.ts).
 * GRENZEN: Speicher/CPU der Knoten-Container aus den PG-Einstellwerten knoten_container_memory_mb (1536) und
 *   knoten_container_cpu_kerne (4); der Knoten deckelt zusaetzlich auf sein Tray-Maximum.
 */
import type Docker from 'dockerode';
import { getPool, leseRuntimeUeberwachungWerte, type ContainerBeobachtung } from '@synapse/core';
import { buildRuntimeProbeCommand, RuntimeProbeError, runtimeProbeDiagnostic, type ProbeMessung } from './probe.js';
import { istAgentRuntimeImage, AGENT_RUNTIME_IMAGE_LABEL } from './runtime-container-spez.js';
import {
  leseRuntimeKnotenSchalter, merkeRuntimeZugriff, runtimeZugriff,
  type ExecEingabeOptionen, type ExecErgebnis, type RuntimeContainerZugriff, type RuntimeZugriffArt, type TerminalOptionen, type TerminalVerbindung,
} from './container-zugriff.js';
import { runtimeAuftrag, knotenStand, starteTerminalRelais, RuntimeKnotenFehler, type RuntimeAuftrag, type KnotenStand, type TerminalRelaisAuftrag } from '../runtime-knoten-vermittler.js';
import type { RuntimeConfiguration } from './types.js';

export class RuntimeKnotenAusError extends Error {
  readonly code = 'runtime_knoten_aus';
  constructor(runtime: string, grund: string) {
    super(`runtime_knoten_aus: Runtime '${runtime}' ist einem Tray-Knoten zugeordnet, aber ${grund}. Kein Rueckfall auf den Server; Ort mit POST /api/agent-runtimes/${runtime}/ort aendern.`);
    this.name = 'RuntimeKnotenAusError';
  }
}

type Ergebnis = Record<string, unknown>;
function pflicht(r: Ergebnis): Ergebnis {
  if (r.ok !== true) throw new Error(String(r.fehler ?? 'runtime_knoten: Knoten meldet Fehler ohne Text'));
  return r;
}

export interface KnotenWerte {
  knoten_container_memory_mb: number; knoten_container_cpu_kerne: number; container_pids_limit: number; container_tmpfs_mb: number;
  cli_behalten: number; knoten_op_frist_ms: number;
}
export interface KnotenZugriffDeps {
  auftrag?: (a: RuntimeAuftrag) => Promise<Ergebnis>;
  stand?: (nodeId: string) => Promise<KnotenStand | null>;
  werte?: () => Promise<KnotenWerte>;
  terminal?: (a: TerminalRelaisAuftrag) => Promise<TerminalVerbindung>;
}

export class KnotenZugriff implements RuntimeContainerZugriff {
  readonly art = 'knoten' as const;
  constructor(readonly nodeId: string, readonly runtime: 'claude' | 'codex', private readonly deps: KnotenZugriffDeps = {}) {}

  private op(nachricht: Ergebnis, o: { lang?: boolean; geheimnis?: Buffer; fristMs?: number } = {}): Promise<Ergebnis> {
    return (this.deps.auftrag ?? runtimeAuftrag)({ nodeId: this.nodeId, runtime: this.runtime, nachricht, ...o });
  }

  private werte(): Promise<KnotenWerte> {
    return this.deps.werte ? this.deps.werte() : leseRuntimeUeberwachungWerte();
  }

  async ping(): Promise<void> { pflicht(await this.op({ op: 'ping' })); }

  async inspiziere(name: string): Promise<Docker.ContainerInspectInfo> {
    const r = await this.op({ op: 'zustand', name });
    if (r.fehlt === true) throw new Error(`No such container: ${name}`);
    return pflicht(r).info as Docker.ContainerInspectInfo;
  }

  async stelleImageSicher(image: string): Promise<void> { pflicht(await this.op({ op: 'image', image }, { lang: true })); }

  async legeAn(spez: Docker.ContainerCreateOptions): Promise<{ id: string }> {
    const labels = spez.Labels ?? {};
    const name = spez.name;
    if (!name || labels['synapse.runtime-image'] !== AGENT_RUNTIME_IMAGE_LABEL || !istAgentRuntimeImage(spez.Image)) {
      throw new Error('runtime_knoten: auf einem Tray-Knoten laeuft nur das Agent-Runtime-Image (synapse-agent-runtime)');
    }
    const w = await this.werte();
    const cliRoh = (spez.Env ?? []).find((e) => e.startsWith('SYNAPSE_RUNTIME_CLI_BEHALTEN='))?.split('=')[1];
    const tmpfs = Number(/size=(\d+)m/.exec(String(spez.HostConfig?.Tmpfs?.['/tmp'] ?? ''))?.[1]);
    const r = pflicht(await this.op({
      op: 'anlegen', name,
      parameter: {
        runtime: this.runtime, name, image: spez.Image, logische_root: labels['synapse.runtime-root'],
        memory_mb: w.knoten_container_memory_mb, cpu: w.knoten_container_cpu_kerne,
        pids: spez.HostConfig?.PidsLimit ?? w.container_pids_limit, tmpfs_mb: tmpfs || w.container_tmpfs_mb,
        cli_behalten: cliRoh !== undefined && Number.isFinite(Number(cliRoh)) ? Number(cliRoh) : w.cli_behalten,
      },
    }, { lang: true }));
    return { id: String(r.id || name) };
  }

  async starte(name: string): Promise<void> { pflicht(await this.op({ op: 'starten', name })); }
  async stoppe(name: string, sekunden: number): Promise<void> { pflicht(await this.op({ op: 'stoppen', name, sekunden })); }
  async neustart(name: string, sekunden: number): Promise<void> { pflicht(await this.op({ op: 'neustart', name, sekunden })); }
  async entferne(name: string): Promise<void> { pflicht(await this.op({ op: 'entfernen', name })); }

  async pruefePidKapazitaet(name: string, limit: number | undefined): Promise<void> {
    if (!limit || limit < 0) return;
    const r = await this.op({ op: 'pids', name }).catch(() => null);
    const current = r?.aktuell;
    if (typeof current === 'number' && current >= limit) {
      throw new RuntimeProbeError('pid_limit', 'Container kann nicht forken: PID-/Thread-Limit erreicht (' + current + '/' + limit + '). Betrieb muss laufende Prozesse prüfen; Installation nicht erneut starten.');
    }
  }

  /** Wie captureRuntimeProbe: Watchdog IM Container (buildRuntimeProbeCommand), Exit 124 -> probe_timeout, PID-Diagnose. */
  async execCapture(name: string, command: string[], env: string[], timeoutMs: number, _mess?: ProbeMessung): Promise<ExecErgebnis> {
    let r: Ergebnis;
    try {
      const w = await this.werte().catch(() => ({ knoten_op_frist_ms: 120_000 }));
      r = pflicht(await this.op({ op: 'exec', name, cmd: buildRuntimeProbeCommand(command, timeoutMs), env, workingDir: '/projects', zeitlimit_ms: timeoutMs + 750 },
        { fristMs: Math.max(w.knoten_op_frist_ms, timeoutMs + 30_000) }));
    } catch (error) {
      if (error instanceof RuntimeKnotenFehler && (error.code === 'runtime_knoten_frist' || error.code === 'runtime_knoten_nicht_erreichbar')) {
        throw new RuntimeProbeError('probe_timeout', 'Runtime-Prüfung ohne Antwort des Knotens ' + this.nodeId + ' (' + error.code + ').', 'transport');
      }
      throw error;
    }
    const result = { stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? ''), exitCode: typeof r.exitCode === 'number' ? r.exitCode : null };
    if (result.exitCode === 124) throw new RuntimeProbeError('probe_timeout', 'Runtime-Prüfung nach ' + timeoutMs + 'ms abgebrochen; eigene Prozessgruppe im Container beendet.', 'container_watchdog');
    const diagnostic = runtimeProbeDiagnostic(result.stderr + '\n' + result.stdout);
    if (diagnostic.code === 'pid_limit') throw new RuntimeProbeError('pid_limit', diagnostic.message);
    return result;
  }

  async execMitEingabe(name: string, o: ExecEingabeOptionen): Promise<{ exitCode: number | null }> {
    const r = pflicht(await this.op({ op: 'exec_eingabe', name, cmd: o.cmd, env: o.env, workingDir: o.workingDir, api_basis_ersetzen: o.apiBasisErsetzen === true, zeitlimit_ms: 60_000 },
      { geheimnis: o.eingabe }));
    return { exitCode: typeof r.exitCode === 'number' ? r.exitCode : null };
  }

  /** Der Knoten legt sein Runtime-Verzeichnis lokal an (Platte des PCs); eine Server-Pruefung gibt es dort nicht. */
  async pruefeRootPersistenz(): Promise<void> { /* Knoten */ }

  lokalerDocker(): null { return null; }

  /** Terminal ueber das Long-Poll-Relais (runtime-knoten-vermittler.ts starteTerminalRelais). */
  terminal(name: string, o: TerminalOptionen): Promise<TerminalVerbindung> {
    return (this.deps.terminal ?? starteTerminalRelais)({ nodeId: this.nodeId, runtime: this.runtime, name, ...o });
  }

  async beobachteAusHeartbeat(config: RuntimeConfiguration | null): Promise<ContainerBeobachtung> {
    const basis: ContainerBeobachtung = { container: 'nicht_konfiguriert', prozess: 'unbekannt', status_alter_s: null, image: null, agent_runtime_image: false, fehler: null };
    if (!config) return basis;
    const s = await (this.deps.stand ?? knotenStand)(this.nodeId).catch(() => null);
    if (!s) return { ...basis, container: 'fehler', fehler: `Knoten ${this.nodeId} unbekannt oder gesperrt` };
    if (!s.frisch) return { ...basis, container: 'fehler', fehler: `Knoten ${this.nodeId} ohne frischen Heartbeat` };
    if (!s.faehig) return { ...basis, container: 'fehler', fehler: `Knoten ${this.nodeId} meldet keine Faehigkeit agent_runtime (Haken Agenten-Runtime)` };
    const c = s.container;
    const stand: ContainerBeobachtung = { ...basis, image: config.image, agent_runtime_image: true };
    if (!c || c.vorhanden === false) return { ...stand, container: 'fehlt' };
    if (typeof c.name === 'string' && c.name && c.name !== config.containerName) return { ...stand, container: 'fremd' };
    if (c.fehler) return { ...stand, container: 'fehler', fehler: String(c.fehler) };
    return { ...stand, container: c.running === true ? 'laeuft' : 'gestoppt' };
  }
}

/** Fester Zugriff, der jede Operation klar ablehnt (Ort knoten, aber Schalter AUS bzw. kein Knoten gesetzt). */
export class GesperrtZugriff implements RuntimeContainerZugriff {
  readonly art = 'knoten' as const;
  constructor(private readonly runtime: string, private readonly grund: string) {}
  private nein(): never { throw new RuntimeKnotenAusError(this.runtime, this.grund); }
  async ping(): Promise<void> { this.nein(); }
  async inspiziere(): Promise<Docker.ContainerInspectInfo> { return this.nein(); }
  async stelleImageSicher(): Promise<void> { this.nein(); }
  async legeAn(): Promise<{ id: string }> { return this.nein(); }
  async starte(): Promise<void> { this.nein(); }
  async stoppe(): Promise<void> { this.nein(); }
  async neustart(): Promise<void> { this.nein(); }
  async entferne(): Promise<void> { this.nein(); }
  async pruefePidKapazitaet(): Promise<void> { this.nein(); }
  async execCapture(): Promise<ExecErgebnis> { return this.nein(); }
  async execMitEingabe(): Promise<{ exitCode: number | null }> { return this.nein(); }
  async pruefeRootPersistenz(): Promise<void> { this.nein(); }
  lokalerDocker(): null { return null; }
  async beobachteAusHeartbeat(config: RuntimeConfiguration | null): Promise<ContainerBeobachtung> {
    return { container: config ? 'fehler' : 'nicht_konfiguriert', prozess: 'unbekannt', status_alter_s: null, image: config?.image ?? null, agent_runtime_image: false,
      fehler: config ? new RuntimeKnotenAusError(this.runtime, this.grund).message.slice(0, 300) : null };
  }
}

export interface RuntimeOrt { ort: string; knoten_id: string | null }

/** Ort aus PG (Schema 184). Spalte fehlt / Lesefehler -> Fehler, OrtZugriff nimmt dann lokal (Bestand). */
export async function leseRuntimeOrt(runtime: string): Promise<RuntimeOrt | null> {
  const r = await getPool().query<RuntimeOrt>('SELECT ort, knoten_id FROM agent_runtime_instances WHERE runtime=$1', [runtime]);
  return r.rows[0] ?? null;
}

export interface OrtZugriffOptionen {
  leseOrt?: (runtime: string) => Promise<RuntimeOrt | null>;
  schalter?: () => Promise<boolean>;
  knoten?: (nodeId: string, runtime: 'claude' | 'codex') => RuntimeContainerZugriff;
  pufferMs?: number;
}

/** Betriebs-Zugriff der Driver: lokal (Bestand) oder Knoten, je nach agent_runtime_instances.ort. */
export class OrtZugriff implements RuntimeContainerZugriff {
  private aktuell: RuntimeContainerZugriff;
  private gelesen = 0;
  private knoten: { nodeId: string; z: RuntimeContainerZugriff } | null = null;
  constructor(private readonly runtime: 'claude' | 'codex', private readonly lokal: RuntimeContainerZugriff, private readonly o: OrtZugriffOptionen = {}) {
    this.aktuell = lokal;
  }
  get art(): RuntimeZugriffArt { return this.aktuell.art; }
  /** Puffer verwerfen (nach setzeRuntimeOrt). */
  vergiss(): void { this.gelesen = 0; }

  async aufloesen(): Promise<RuntimeZugriffArt> {
    if (this.gelesen && Date.now() - this.gelesen < (this.o.pufferMs ?? 5_000)) return this.aktuell.art;
    let ort: RuntimeOrt | null = null;
    try { ort = await (this.o.leseOrt ?? leseRuntimeOrt)(this.runtime); } catch { ort = null; }
    if (ort?.ort === 'knoten') {
      if (!(await leseRuntimeKnotenSchalter(this.o.schalter))) this.aktuell = new GesperrtZugriff(this.runtime, 'der Produkt-Schalter runtime_knoten ist AUS');
      else if (!ort.knoten_id) this.aktuell = new GesperrtZugriff(this.runtime, 'kein knoten_id gesetzt');
      else {
        if (this.knoten?.nodeId !== ort.knoten_id) {
          this.knoten = { nodeId: ort.knoten_id, z: (this.o.knoten ?? ((id, r) => new KnotenZugriff(id, r)))(ort.knoten_id, this.runtime) };
        }
        this.aktuell = this.knoten.z;
      }
    } else {
      this.aktuell = this.lokal;
    }
    this.gelesen = Date.now();
    merkeRuntimeZugriff(this.runtime, this.aktuell.art);
    return this.aktuell.art;
  }

  private async z(): Promise<RuntimeContainerZugriff> { await this.aufloesen(); return this.aktuell; }
  async ping(): Promise<void> { return (await this.z()).ping(); }
  async inspiziere(name: string): Promise<Docker.ContainerInspectInfo> { return (await this.z()).inspiziere(name); }
  async stelleImageSicher(image: string): Promise<void> { return (await this.z()).stelleImageSicher(image); }
  async legeAn(spez: Docker.ContainerCreateOptions): Promise<{ id: string }> { return (await this.z()).legeAn(spez); }
  async starte(name: string): Promise<void> { return (await this.z()).starte(name); }
  async stoppe(name: string, sekunden: number): Promise<void> { return (await this.z()).stoppe(name, sekunden); }
  async neustart(name: string, sekunden: number): Promise<void> { return (await this.z()).neustart(name, sekunden); }
  async entferne(name: string): Promise<void> { return (await this.z()).entferne(name); }
  async pruefePidKapazitaet(name: string, limit: number | undefined): Promise<void> { return (await this.z()).pruefePidKapazitaet(name, limit); }
  async execCapture(name: string, command: string[], env: string[], timeoutMs: number, mess?: ProbeMessung): Promise<ExecErgebnis> {
    return (await this.z()).execCapture(name, command, env, timeoutMs, mess);
  }
  async execMitEingabe(name: string, o: ExecEingabeOptionen): Promise<{ exitCode: number | null }> { return (await this.z()).execMitEingabe(name, o); }
  async pruefeRootPersistenz(image: string, root: string): Promise<void> { return (await this.z()).pruefeRootPersistenz(image, root); }
  lokalerDocker(): Docker | null { return this.aktuell.lokalerDocker(); }
  async terminal(name: string, o: TerminalOptionen): Promise<TerminalVerbindung> {
    const z = await this.z();
    if (!z.terminal) throw new Error('terminal ueber den Zugriff nur fuer Knoten-Runtimes');
    return z.terminal(name, o);
  }
  async beobachteAusHeartbeat(config: RuntimeConfiguration | null): Promise<ContainerBeobachtung> {
    const z = await this.z();
    if (!z.beobachteAusHeartbeat) throw new Error('beobachteAusHeartbeat nur fuer Knoten-Runtimes');
    return z.beobachteAusHeartbeat(config);
  }
}

/**
 * Ort einer Runtime setzen (nur ausdruecklich, User-Route). knoten: Schalter runtime_knoten AN und Knoten mit Faehigkeit
 * agent_runtime und frischem Heartbeat. Ein vorhandener Container am alten Ort wird NICHT angefasst (vorher stoppen).
 */
export async function setzeRuntimeOrt(runtime: 'claude' | 'codex', ort: 'server' | 'knoten', knotenId: string | null,
  o: { schalter?: () => Promise<boolean>; stand?: (nodeId: string) => Promise<KnotenStand | null> } = {}): Promise<{ runtime: string; ort: string; knoten_id: string | null }> {
  if (ort === 'knoten') {
    if (!knotenId || typeof knotenId !== 'string' || knotenId.length > 255) throw new Error('knoten_id fehlt');
    if (!(await leseRuntimeKnotenSchalter(o.schalter))) throw new RuntimeKnotenAusError(runtime, 'der Produkt-Schalter runtime_knoten ist AUS');
    const s = await (o.stand ?? knotenStand)(knotenId);
    if (!s) throw new Error(`Knoten ${knotenId} unbekannt oder gesperrt`);
    if (!s.faehig) throw new Error(`Knoten ${knotenId} meldet keine Faehigkeit agent_runtime (Tray-Haken Agenten-Runtime)`);
    if (!s.frisch) throw new Error(`Knoten ${knotenId} ohne frischen Heartbeat`);
  }
  const r = await getPool().query('UPDATE agent_runtime_instances SET ort=$2, knoten_id=$3, updated_at=NOW() WHERE runtime=$1',
    [runtime, ort, ort === 'knoten' ? knotenId : null]);
  if (!r.rowCount) throw new Error(`Runtime '${runtime}' ist nicht konfiguriert`);
  (runtimeZugriff(runtime) as { vergiss?: () => void } | null)?.vergiss?.();
  console.error(`[runtime_knoten] Ort ${runtime} -> ${ort}${ort === 'knoten' ? ' ' + knotenId : ''}`);
  return { runtime, ort, knoten_id: ort === 'knoten' ? knotenId : null };
}
