import Docker from 'dockerode';
import { RuntimeStatusProbe, runtimeProbeDiagnostic } from './probe.js';
import { LokalDockerZugriff, setzeRuntimeZugriff, nurLokal, pruefeCliImageOhnePull, type ContainerRef, type RuntimeContainerZugriff, type RuntimeZugriffArt } from './container-zugriff.js';
import { OrtZugriff } from './knoten-zugriff.js';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { AgentRuntimeRepository } from './repository.js';
import { dauerhafterMainTurn } from './dauerhafter-main.js';
import { altwegStartkontext, mitStartkontext } from './altweg-startkontext.js';
import { istAgentRuntimeImage, leseRuntimeContainerGrenzen, runtimeContainerSpez, pruefeRuntimeServerFreigabe, CLI_CONTAINER_NAME } from './runtime-container-spez.js';
import { leseCliContainerSchalter } from '@synapse/core';
import { beobachteRuntimeContainer, fuehreCliUpdateImContainerAus } from './runtime-beobachtung.js';
import { leseCliModelleImContainer, type CliModellListe } from './cli-modelle.js';
import { StatusStabilisierer } from './status-stabil.js';
import { effortFuerStart, leseCliKatalog, synapseModellId, leseRuntimeToolAusgabe, toolAusgabeUmgebung, codexToolAusgabe, getModel } from '@synapse/core';
import type { ContainerBeobachtung } from '@synapse/core';
import type {
  AgentRuntimeDriver,
  MainAgentSession,
  RuntimeConfiguration,
  RuntimeMessageResult,
  RuntimeStatus,
  RuntimeStreamEvent,
  RuntimeWerkzeugSchritt,
  TerminalSession,
} from './types.js';

import { agentRuntimeBasisRoot } from './runtime-root.js';
import { pruefeContainerUebernahme, nurUebernahmeFehler } from './container-uebernahme.js';
import { bilderFeld, neuerBildVerweisMerker, ohneBilddaten } from './werkzeug-bilder.js';

const DEFAULT_IMAGE = 'node:22-bookworm-slim';
// EINE Quelle (runtime-root.ts) — /mnt/user war rootfs=RAM (Channel 19208).
const DEFAULT_ROOT = agentRuntimeBasisRoot() + '/codex';
const INSTALL_COMMAND = 'mkdir -p /root/.local && npm install --global --prefix /root/.local @openai/codex@latest';

export function validateRuntimeImage(image: string): string {
  const value = image.trim();
  if (!value || value.length > 255 || !/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]*$/.test(value)) {
    throw new Error('image ist keine gueltige Docker-Image-Referenz');
  }
  const allowed = (process.env.AGENT_RUNTIME_ALLOWED_IMAGES || DEFAULT_IMAGE)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (!allowed.includes(value)) {
    throw new Error('image ist nicht in AGENT_RUNTIME_ALLOWED_IMAGES freigegeben');
  }
  return value;
}

export function persistentRuntimeBinds(root: string): string[] {
  return [
    root + '/home:/root',
    root + '/projects:/projects',
    root + '/state:/state',
    root + '/attachments:/attachments',
  ];
}

export function cumulativeTextDelta(previous: string, current: string): string {
  if (!previous) return current;
  if (current === previous) return '';
  return current.startsWith(previous) ? current.slice(previous.length) : current;
}

export function validateRuntimeRoot(rootPath: string): string {
  const value = rootPath.trim().replace(/\/+$/, '');
  if (!value.startsWith('/') || value.includes('\0') || value.split('/').includes('..')) {
    throw new Error('rootPath muss ein absoluter Pfad ohne Traversal sein');
  }
  // /mnt/y und /mnt/z sind die echten ZFS-Pools. /mnt/user bleibt erlaubt,
  // damit BESTEHENDE root_path-Zeilen bis zur Migration starten koennen — vor
  // dem RAM-Fall schuetzt dort die Persistenz-Wache (runtime-root.ts), nicht
  // diese Positivliste.
  const allowed = (process.env.AGENT_RUNTIME_ALLOWED_ROOTS || '/mnt/user,/mnt/y,/mnt/z')
    .split(',')
    .map((item) => item.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  if (!allowed.some((base) => value === base || value.startsWith(base + '/'))) {
    throw new Error('rootPath liegt ausserhalb AGENT_RUNTIME_ALLOWED_ROOTS (' + allowed.join(', ') + ')');
  }
  return value;
}

export interface ParsedCodexEvent {
  runtimeSessionId?: string;
  messageId?: string;
  messageText?: string;
  tool?: RuntimeWerkzeugSchritt;
  thinking?: string;
  usage?: Record<string, unknown>;
  context?: Record<string, unknown>;
}

/** Obergrenze fuer ein Werkzeugergebnis im Strom; das vollstaendige Ergebnis steht in tool_calls. */
const WERKZEUG_AUSGABE_MAX = 20_000;

/** P8-T25: Werkzeugergebnis (Text, Textbloecke oder Objekt) als anzeigbarer Text, gekappt. */
export function werkzeugErgebnisText(content: unknown): string {
  // P22-T67: Bilddaten (Base64) gehoeren nicht in den Text; sie werden durch eine Zeile ersetzt, das Bild kommt ueber bilder.
  content = ohneBilddaten(content);
  let text = '';
  if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) {
    text = content.map((teil) => {
      const block = teil as Record<string, unknown>;
      if (block && typeof block.text === 'string') return block.text;
      return typeof teil === 'string' ? teil : JSON.stringify(teil);
    }).join('\n');
  } else if (content !== undefined && content !== null) text = JSON.stringify(content);
  return text.length > WERKZEUG_AUSGABE_MAX ? text.slice(0, WERKZEUG_AUSGABE_MAX) + '\n… (gekuerzt)' : text;
}

export function parseCodexJsonLine(line: string): ParsedCodexEvent {
  const value = JSON.parse(line) as Record<string, unknown>;
  const type = String(value.type || '');
  if (type === 'thread.started') {
    return { runtimeSessionId: String(value.thread_id || value.threadId || '') || undefined };
  }
  if (type === 'item.started' || type === 'item.completed') {
    // P8-T25: Werkzeugaufrufe und Denkphasen fuer die Chat-Anzeige.
    const item = value.item as Record<string, unknown> | undefined;
    const id = String(item?.id ?? '');
    const phase = type === 'item.started' ? 'start' : 'end';
    if (id && item?.type === 'mcp_tool_call') {
      const name = [item.server, item.tool].filter((teil) => typeof teil === 'string' && teil).join('__') || 'mcp';
      const fehler = item.error ?? (item.status === 'failed' ? 'fehlgeschlagen' : undefined);
      return { tool: phase === 'start'
        ? { phase, id, name, input: item.arguments }
        : { phase, id, name, output: werkzeugErgebnisText(fehler ?? item.result), isError: fehler !== undefined, ...bilderFeld(fehler === undefined ? item.result : undefined) } };
    }
    if (id && item?.type === 'command_execution') {
      const exitCode = typeof item.exit_code === 'number' ? item.exit_code : null;
      return { tool: phase === 'start'
        ? { phase, id, name: 'shell', input: { command: item.command } }
        : { phase, id, name: 'shell', output: werkzeugErgebnisText(item.aggregated_output), isError: item.status === 'failed' || (exitCode !== null && exitCode !== 0) } };
    }
    if (type === 'item.completed' && item?.type === 'reasoning' && typeof item.text === 'string' && item.text.trim()) {
      return { thinking: item.text.trim() };
    }
  }
  if (type === 'item.completed' || type === 'item.updated') {
    const item = value.item as Record<string, unknown> | undefined;
    if (item?.type === 'agent_message') {
      const text = item.text ?? item.content;
      if (typeof text === 'string') {
        return {
          messageId: String(item.id ?? 'agent-message'),
          messageText: text,
        };
      }
    }
  }
  if (type === 'turn.completed') {
    const usage = value.usage as Record<string, unknown> | undefined;
    if (usage) {
      return {
        usage: {
          inputTokens: usage.input_tokens ?? usage.inputTokens,
          outputTokens: usage.output_tokens ?? usage.outputTokens,
          cachedInputTokens: usage.cached_input_tokens ?? usage.cachedInputTokens,
        },
        context: { usage },
      };
    }
  }
  return {};
}

export function buildCodexCommand(runtimeSessionId: string | null, effort: string | null = null, toolOutputTokens: number | null = null): string[] {
  const common = ['codex', 'exec', '--json', '--skip-git-repo-check', '--sandbox', 'read-only', '-C', '/projects'];
  if (toolOutputTokens && Number.isSafeInteger(toolOutputTokens) && toolOutputTokens > 0) common.push('-c', 'tool_output_token_limit=' + toolOutputTokens);
  // P22-T65: codex-cli 0.163 hat kein exec-Flag fuer die Stufe, nur den config-Schluessel; ohne Stufe byte-gleich.
  if (effort && /^[a-z]{2,16}$/.test(effort)) common.push('-c', 'model_reasoning_effort=' + JSON.stringify(effort));
  return runtimeSessionId
    ? [...common, 'resume', runtimeSessionId, '-']
    : [...common, '-'];
}

export class CodexRuntimeDriver implements AgentRuntimeDriver {
  readonly runtime = 'codex' as const;
  readonly label = 'Codex CLI';
  private readonly zugriff: RuntimeContainerZugriff;
  private readonly statusProbe = new RuntimeStatusProbe<RuntimeStatus>();
  private readonly modellProbe = new RuntimeStatusProbe<CliModellListe>(60_000);

  constructor(
    private readonly repository: AgentRuntimeRepository,
    docker?: Docker,
    zugriff?: RuntimeContainerZugriff,
  ) {
    // P24-T23 (2a): Container nur ueber den Zugriff; ohne Angabe der bisherige lokale Docker (Verhalten gleich).
    // P24-T23 (2b): ohne Docker-Angabe (Betrieb) entscheidet der Ort der Runtime (agent_runtime_instances.ort) zwischen lokalem
    // Docker (Bestand) und Tray-Knoten; mit Docker-Angabe (Tests) bleibt es der lokale Zugriff.
    this.zugriff = zugriff ?? (docker
      ? new LokalDockerZugriff(docker)
      : new OrtZugriff(this.runtime, new LokalDockerZugriff(new Docker({ socketPath: process.env.DOCKER_SOCKET || '/var/run/docker.sock' }))));
    setzeRuntimeZugriff(this.runtime, this.zugriff);
  }

  /** P24-T23: Docker-Client fuer Wege ohne Knoten-Umsetzung (Altweg-Turn, Terminal-TTY). */
  private lokal(weg: string): Docker {
    return nurLokal(this.zugriff, this.runtime, weg);
  }

  /** P24-T23: aktueller Ort (lokal | knoten); die Runtime-Ueberwachung startet Knoten-Runtimes nie selbst. */
  async ort(): Promise<RuntimeZugriffArt> {
    return (await this.zugriff.aufloesen?.()) ?? this.zugriff.art;
  }

  async configure(input: { rootPath: string; image?: string; nurUebernahme?: boolean }): Promise<RuntimeStatus> {
    this.statusProbe.invalidate();
    // Die gesamte neue Konfiguration wird validiert, bevor die laufende Runtime
    // auch nur beruehrt wird. Ein Tippfehler darf keinen gesunden Container stoppen.
    const rootPath = validateRuntimeRoot(input.rootPath);
    let image = validateRuntimeImage(input.image || DEFAULT_IMAGE);
    const previous = await this.repository.get('codex');
    if (input.nurUebernahme && !previous) throw nurUebernahmeFehler(['keine_konfiguration']);
    if (previous && (previous.rootPath !== rootPath || previous.image !== image)) {
      // P29-T2: passt der vorhandene Container zum neuen Root, wird er uebernommen statt entfernt.
      const u = await pruefeContainerUebernahme(this.zugriff, { containerName: previous.containerName, runtime: 'codex', rootPath,
        binds: persistentRuntimeBinds(rootPath), vorherigesImage: previous.image, gewuenschtesImage: input.image })
        .catch((error: unknown) => { if (input.nurUebernahme) throw error; return null; });
      if (u?.passt) image = u.image;
      else if (input.nurUebernahme) throw nurUebernahmeFehler(u?.abweichungen ?? []);
      else await this.removeContainer(previous).catch(() => undefined);
    }
    await this.repository.configure('codex', rootPath, image);
    this.statusProbe.invalidate();
    return this.status();
  }

  async setup(): Promise<RuntimeStatus> {
    this.statusProbe.invalidate();
    const config = await this.ensureConfig();
    try {
      await this.ensureImage(config.image, config.containerName);
      const container = await this.ensureContainer(config);
      await this.ensureRunning(container);
      await this.ensureTrustStore(container);
      const installed = await this.execCapture(container, ['/bin/sh', '-lc', 'command -v codex >/dev/null 2>&1']);
      if (installed.exitCode !== 0) {
        const install = await this.execCapture(container, ['/bin/sh', '-lc', INSTALL_COMMAND], 300_000);
        if (install.exitCode !== 0) throw new Error('Codex-Installation fehlgeschlagen: ' + install.stderr.slice(-1000));
      }
      const version = await this.execCapture(container, ['codex', '--version']);
      await this.repository.updateObserved('codex', {
        containerId: container.id,
        status: 'running',
        installed: version.exitCode === 0,
        version: version.stdout.trim() || version.stderr.trim() || null,
        lastError: null,
      });
    } catch (error) {
      await this.repository.updateObserved('codex', { status: 'error', lastError: (error as Error).message });
      throw error;
    }
    this.statusProbe.invalidate();
    return this.status();
  }

  async start(): Promise<RuntimeStatus> {
    this.statusProbe.invalidate();
    const config = await this.ensureConfig();
    const container = await this.ensureContainer(config);
    await this.ensureRunning(container);
    await this.repository.updateObserved('codex', { containerId: container.id, status: 'running', lastError: null });
    this.statusProbe.invalidate();
    return this.status();
  }

  async stop(): Promise<RuntimeStatus> {
    this.statusProbe.invalidate();
    const config = await this.ensureConfig();
    try {
      const info = await this.zugriff.inspiziere(config.containerName);
      if (info.State?.Running) await this.zugriff.stoppe(config.containerName, 10).catch(() => undefined);
    } catch {
      // Ein noch nie erstellter oder bereits entfernter Container ist bereits gestoppt.
    }
    await this.repository.clearContainer('codex');
    this.statusProbe.invalidate();
    return this.status();
  }

  /**
   * P22-T65: Effort des Altwegs (ohne -m = Standardmodell der CLI): gespeicherte Stufe bzw. standard_effort des Modells, das
   * die CLI als Standard markiert. Schalter hauptagent_cli_modelle AUS oder keine Liste -> null (Befehl unveraendert).
   */
  private async altwegEffort(): Promise<string | null> {
    try {
      const k = await leseCliKatalog('codex');
      const std = k.modelle.find((m) => m.standard);
      return std ? (await effortFuerStart('codex', synapseModellId('codex', std.id))).effort : null;
    } catch { return null; }
  }

  /** P22-T64: ein haengender/fehlgeschlagener Lauf wirft den bestaetigten guten Stand nicht um (Schalter runtime_status_stabil). */
  private readonly stabil = new StatusStabilisierer();

  status(): Promise<RuntimeStatus> {
    return this.statusProbe.run(async () => {
      const start = Date.now();
      const { status, authEindeutig } = await this.probeStatus();
      return this.stabil.bewerte(status, authEindeutig, Date.now() - start);
    });
  }

  /** P22-T58: leichte Beobachtung fuer die Runtime-Ueberwachung (inspect + Status-Probe, ohne CLI-/Login-Proben). */
  async beobachte(o: { probe_timeout_ms: number; daemon_frisch_ms: number }): Promise<ContainerBeobachtung> {
    const config = await this.repository.get('codex');
    // P24-T23: Knoten-Runtime aus dem Heartbeat des Knotens (kein Auftrag je Ueberwachungstakt).
    if ((await this.ort()) === 'knoten' && this.zugriff.beobachteAusHeartbeat) return this.zugriff.beobachteAusHeartbeat(config);
    return beobachteRuntimeContainer(this.zugriff, config, {
      ...o, env: this.runtimeEnv(),
      istEigener: (info) => { try { this.assertOwnedContainer(config!, info); return true; } catch { return false; } },
    });
  }

  /** P22-T58 F5: CLI-Update aus der API (synapse-runtime cli update codex latest). */
  async cliUpdate(o: { timeout_ms: number }): Promise<{ ok: boolean; exit_code: number | null; ausgabe: string }> {
    const config = await this.repository.get('codex');
    return fuehreCliUpdateImContainerAus(this.zugriff, config, 'codex', {
      ...o, env: this.runtimeEnv(),
      istEigener: (info) => { try { this.assertOwnedContainer(config!, info); return true; } catch { return false; } },
    });
  }

  /** P22-T61: Modellliste der Codex-CLI im Container (app-server model/list, Rueckfall models_cache.json; 60 s zwischengespeichert). */
  modelle(o: { neu?: boolean } = {}): Promise<CliModellListe> {
    if (o.neu) this.modellProbe.invalidate();
    return this.modellProbe.run(async () => {
      const config = await this.repository.get('codex');
      return leseCliModelleImContainer(this.zugriff, config, 'codex', {
        env: this.runtimeEnv(), neu: o.neu === true,
        istEigener: (info) => { try { this.assertOwnedContainer(config!, info); return true; } catch { return false; } },
      });
    });
  }

  /** P22-T58: docker restart des eigenen Containers; die Spezifikation (Envs, Mounts, Rechte) bleibt erhalten. */
  async neustart(): Promise<void> {
    this.statusProbe.invalidate();
    const config = await this.ensureConfig();
    const info = await this.zugriff.inspiziere(config.containerName);
    this.assertOwnedContainer(config, info);
    await this.zugriff.neustart(config.containerName, 20);
    await this.repository.updateObserved('codex', { containerId: info.Id, status: 'running', lastError: null });
    this.statusProbe.invalidate();
  }

  private async probeStatus(): Promise<{ status: RuntimeStatus; authEindeutig: boolean }> {
    const stored = await this.repository.get('codex');
    let authEindeutig = false;
    if (!stored) {
      return { authEindeutig: true, status: {
        runtime: 'codex',
        role: 'main',
        configured: false,
        installed: false,
        rootPath: DEFAULT_ROOT,
        image: DEFAULT_IMAGE,
        model: null,
        container: { name: 'synapse-runtime-codex', id: null, status: 'not_created' },
        authentication: { status: 'unknown' },
        version: null,
        lastError: null,
        assignedToMain: false,
      } };
    }
    const config = stored;
    let containerState: RuntimeStatus['container']['status'] = 'not_created';
    let containerId: string | null = null;
    let gestartetAm: string | null = null;
    let installed = false;
    let version: string | null = null;
    let authStatus: RuntimeStatus['authentication']['status'] = 'unknown';
    let authMethod: string | undefined;
    let lastError: string | null = null;
    let diagnostic: RuntimeStatus['diagnostic'];

    try {
      await this.zugriff.ping();
      const container: ContainerRef = { name: config.containerName, id: config.containerName };
      const info = await this.zugriff.inspiziere(container.name);
      containerId = info.Id;
      containerState = info.State?.Running ? 'running' : info.State?.Status === 'created' ? 'created' : 'stopped';
      if (info.State?.Running) {
        gestartetAm = info.State.StartedAt ?? null;
        await this.zugriff.pruefePidKapazitaet(container.name, info.HostConfig?.PidsLimit);
        const versionResult = await this.execCapture(container, ['codex', '--version'], 5_000);
        installed = versionResult.exitCode === 0;
        version = installed ? (versionResult.stdout || versionResult.stderr).trim() : null;
        if (installed) {
          const login = await this.execCapture(container, ['codex', 'login', 'status'], 5_000);
          const loginText = (login.stdout + '\n' + login.stderr).trim();
          authStatus = login.exitCode === 0 ? 'authenticated' : 'not_authenticated';
          // P22-T64: nur Exit 0 oder eine lesbare Abmeldung ist eindeutig; ein unter Last abgebrochener Lauf nicht.
          authEindeutig = login.exitCode === 0 || /not logged in|logged out|please log in|codex login/i.test(loginText);
          if (login.exitCode === 0) authMethod = loginText.replace(/^Logged in using\s+/i, '').trim() || 'unknown';
        }
      }
    } catch (error) {
      const message = (error as Error).message;
      if (!/no such container/i.test(message)) {
        diagnostic = runtimeProbeDiagnostic(error);
        if (diagnostic.code !== 'pid_limit' && diagnostic.code !== 'probe_timeout') containerState = 'error';
        lastError = diagnostic.message;
      }
    }

    await this.repository.updateObserved('codex', {
      containerId,
      status: containerState,
      installed,
      authStatus,
      authMethod: authMethod ?? null,
      version,
      lastError,
    }).catch(() => undefined);

    return { authEindeutig, status: {
      runtime: 'codex',
      role: 'main',
      configured: Boolean(stored),
      installed,
      rootPath: config.rootPath || DEFAULT_ROOT,
      image: config.image || DEFAULT_IMAGE,
      model: config.model,
      container: { name: config.containerName, id: containerId, status: containerState, gestartetAm },
      authentication: { status: authStatus, ...(authMethod ? { method: authMethod } : {}) },
      ...(diagnostic ? { diagnostic } : {}),
      version,
      lastError,
      assignedToMain: config.assignedToMain,
    } };
  }

  async openTerminal(input: { cols?: number; rows?: number; command?: string } = {}): Promise<TerminalSession> {
    const config = await this.ensureConfig();
    const container = await this.ensureContainer(config);
    await this.ensureRunning(container);
    await this.ensureTrustStore(container);
    const command = input.command?.trim() || 'exec /bin/sh';
    // P24-T23: Knoten-Runtime -> Terminal-Relais ueber die Knoten-Verbindung (Long-Poll), kein Docker-Socket uebers Netz.
    if ((await this.ort()) === 'knoten' && this.zugriff.terminal) {
      const t = await this.zugriff.terminal(container.name, { cmd: ['/bin/sh', '-c', command], env: this.runtimeEnv(),
        workingDir: '/projects', cols: this.clamp(input.cols, 20, 400, 120), rows: this.clamp(input.rows, 8, 200, 30) });
      return { id: randomUUID(), runtime: 'codex', stream: t.stream, exec: t.exec, createdAt: new Date() };
    }
    const exec = await this.lokal('terminal').getContainer(container.name).exec({
      // Kein Login-Shell-Flag: -l würde den expliziten Runtime-PATH überschreiben
      // und /root/.local/bin/codex im interaktiven Terminal unsichtbar machen.
      Cmd: ['/bin/sh', '-c', command],
      AttachStdin: true,
      AttachStdout: true,
      AttachStderr: true,
      Tty: true,
      WorkingDir: '/projects',
      Env: this.runtimeEnv(),
    });
    const stream = await exec.start({
      hijack: true,
      stdin: true,
      Tty: true,
    }) as unknown as NodeJS.ReadWriteStream;
    await exec.resize({
      h: this.clamp(input.rows, 8, 200, 30),
      w: this.clamp(input.cols, 20, 400, 120),
    });
    return {
      id: randomUUID(),
      runtime: 'codex',
      stream,
      exec,
      createdAt: new Date(),
    };
  }

  async sendMessage(
    session: MainAgentSession,
    message: string,
    emit: (event: RuntimeStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<RuntimeMessageResult> {
    if (!message.trim()) throw new Error('message darf nicht leer sein');
    const config = await this.ensureConfig();
    // P22-T6b: dauerhafter Codex-Main im Container (Wrapper mit codex-runtime), sobald der Runtime-Daemon angemeldet ist.
    // Registry-Alias 'codex' = Codex-CLI-Standardmodell; ein konfiguriertes Profil-Modell der Identitaet geht vor.
    const dauerhaft = await dauerhafterMainTurn(this.runtime, session, message, 'codex', emit);
    if (dauerhaft) return dauerhaft;
    const container = await this.ensureContainer(config);
    await this.ensureRunning(container);
    await this.ensureTrustStore(container);

    const toolEnv = toolAusgabeUmgebung(await leseRuntimeToolAusgabe('synapse-hauptagent'));
    const kontext = (await getModel('codex').catch(() => null))?.contextWindow;
    const toolAusgabe = codexToolAusgabe(toolEnv, kontext);
    emit({ event: 'runtime', data: { tool_ausgabe: toolAusgabe.debug } });
    // P22-T288 W5: neue Sitzung der Main-Identitaet -> Startkontext aus dem Verlauf einmal vor die erste Nachricht (bei resume nie).
    const startkontext = await altwegStartkontext(session, emit);
    const exec = await this.lokal('altweg_turn').getContainer(container.name).exec({
      Cmd: buildCodexCommand(session.runtimeSessionId, await this.altwegEffort(), toolAusgabe.tokens),
      AttachStdin: true,
      AttachStdout: true,
      AttachStderr: true,
      Tty: false,
      WorkingDir: '/projects',
      Env: this.runtimeEnv(),
    });
    const stream = await exec.start({ hijack: true, stdin: true }) as unknown as NodeJS.ReadWriteStream;
    const abort = (): void => (stream as NodeJS.ReadWriteStream & { destroy(error?: Error): void }).destroy(new Error('Client hat den Chat-Stream geschlossen'));
    if (signal?.aborted) abort();
    signal?.addEventListener('abort', abort, { once: true });
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    this.lokal('altweg_turn').modem.demuxStream(stream, stdout, stderr);

    let runtimeSessionId = session.runtimeSessionId;
    let context: Record<string, unknown> | null = session.context;
    const messageSnapshots = new Map<string, string>();
    const merkeBildVerweis = neuerBildVerweisMerker();
    let pending = '';
    stdout.on('data', (chunk: Buffer) => {
      pending += chunk.toString('utf8');
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        emit({ event: 'runtime', data: { event: this.safeJson(line) } });
        try {
          const parsed = parseCodexJsonLine(line);
          if (parsed.runtimeSessionId) {
            runtimeSessionId = parsed.runtimeSessionId;
            void this.repository.updateSession(session.id, {
              runtimeSessionId,
              status: 'running',
            }).catch(() => undefined);
          }
          if (parsed.messageText !== undefined) {
            const key = parsed.messageId || 'agent-message';
            const delta = cumulativeTextDelta(messageSnapshots.get(key) ?? '', parsed.messageText);
            messageSnapshots.set(key, parsed.messageText);
            if (delta) emit({ event: 'delta', data: { content: delta } });
          }
          if (parsed.usage) emit({ event: 'usage', data: parsed.usage });
          if (parsed.tool) emit({ event: 'tool', data: { ...merkeBildVerweis(parsed.tool) } });
          if (parsed.thinking) emit({ event: 'thinking', data: { content: parsed.thinking } });
          if (parsed.context) context = parsed.context;
        } catch {
          // Nicht-JSON-Ausgabe wird als Runtime-Event sichtbar, aber bricht den Stream nicht.
        }
      }
    });
    stderr.on('data', (chunk: Buffer) => {
      emit({ event: 'runtime', data: { stream: 'stderr', content: chunk.toString('utf8') } });
    });

    try {
      stream.write(mitStartkontext(message, startkontext));
      stream.end();
      await new Promise<void>((resolve, reject) => {
        stream.once('end', resolve);
        stream.once('error', reject);
      });
      if (pending.trim()) emit({ event: 'runtime', data: { event: this.safeJson(pending) } });
    } finally {
      signal?.removeEventListener('abort', abort);
    }
    const info = await exec.inspect();
    if (info.ExitCode !== 0) throw new Error('Codex exec endete mit Exit-Code ' + String(info.ExitCode));
    return { runtimeSessionId, context };
  }

  private async ensureConfig(): Promise<RuntimeConfiguration> {
    return this.repository.ensureCodex();
  }

  private runtimeEnv(): string[] {
    return [
      'HOME=/root',
      'CODEX_HOME=/root/.codex',
      'SSL_CERT_FILE=/root/.local/share/ca-certificates.crt',
      'PATH=/root/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    ];
  }

  private async ensureImage(image: string, containerName?: string): Promise<void> {
    // P29-T12 (M1): der gemeinsame CLI-Container zieht NIE ein Image (kein Pull): inspect am Zielhost, bei Fehler Abbruch vor jedem Anlegeversuch.
    if (containerName === CLI_CONTAINER_NAME) { await pruefeCliImageOhnePull(this.zugriff, image); return; }
    await this.zugriff.stelleImageSicher(image);
  }

  private async ensureContainer(config: RuntimeConfiguration): Promise<ContainerRef> {
    // P24-T18 Schalter runtime_server_aus gilt nur fuer den lokalen Docker der API; Knoten-Runtimes (P24-T23) sind nicht betroffen.
    if ((await this.ort()) === 'lokal') await pruefeRuntimeServerFreigabe('codex');
    try {
      const info = await this.zugriff.inspiziere(config.containerName);
      this.assertOwnedContainer(config, info);
      // P29-T3 (Fix-Auftrag 3): der gemeinsame CLI-Container darf bei Schalter cli_container_gemeinsam AUS nicht gestartet werden.
      if (config.containerName === CLI_CONTAINER_NAME && !(await leseCliContainerSchalter()).aktiv) throw new Error('cli_container_gemeinsam AUS: gemeinsamer CLI-Container wird nicht gestartet');
      return { name: config.containerName, id: config.containerName };
    } catch (error) {
      if (!/no such container/i.test((error as Error).message)) throw error;
      const root = validateRuntimeRoot(config.rootPath);
      // ⭐ Persistenz-Wache: NIE wieder still eine Runtime ins RAM legen (19208).
      await this.zugriff.pruefeRootPersistenz(config.image, root);
      if (istAgentRuntimeImage(config.image)) {
        // P22-T58 (Nachtrag 5045840e): Agent-Runtime-Image wie U4 anlegen – sonst liefe im Container kein Daemon.
        // P29-T3: gemeinsamer CLI-Container nur bei Schalter cli_container_gemeinsam AN (siehe claude-driver).
        const gemeinsam = config.containerName === CLI_CONTAINER_NAME;
        if (gemeinsam && !(await leseCliContainerSchalter()).aktiv) throw new Error('cli_container_gemeinsam AUS: gemeinsamer CLI-Container wird nicht angelegt (Rollback: container_name zurueck auf synapse-runtime-<rt>)');
        const neu = await this.zugriff.legeAn(runtimeContainerSpez(gemeinsam ? 'cli' : 'codex',
          { containerName: config.containerName, image: config.image, root, binds: persistentRuntimeBinds(root) }, await leseRuntimeContainerGrenzen()));
        return { name: config.containerName, id: neu.id };
      }
      const grenzen = await leseRuntimeContainerGrenzen();
      const speicher = grenzen.container_memory_mb * 1024 * 1024;
      const neu = await this.zugriff.legeAn({
        name: config.containerName,
        Image: config.image,
        Labels: {
          'synapse.agent-runtime': 'true',
          'synapse.runtime': 'codex',
          'synapse.agent-role': 'main',
          'synapse.runtime-root': root,
        },
        Env: this.runtimeEnv(),
        WorkingDir: '/projects',
        Tty: false,
        OpenStdin: false,
        Cmd: ['/bin/sh', '-lc', 'mkdir -p /root/.local /root/.codex /projects /state /attachments; exec tail -f /dev/null'],
        HostConfig: {
          NetworkMode: process.env.AGENT_RUNTIME_DOCKER_NETWORK || 'proxynet',
          AutoRemove: false,
          Init: true,
          ReadonlyRootfs: true,
          CapDrop: ['ALL'],
          // Docker legt fehlende Bind-Source-Verzeichnisse auf dem Host an.
          // Der Container-Start initialisiert darin HOME sowie alle vier Runtime-Bereiche.
          Binds: persistentRuntimeBinds(root),
          ...(speicher > 0 ? { Memory: speicher, MemorySwap: speicher } : {}),
          PidsLimit: grenzen.container_pids_limit,
          SecurityOpt: ['no-new-privileges:true'],
          Tmpfs: { '/tmp': 'size=256m,exec' },
        },
      });
      return { name: config.containerName, id: neu.id };
    }
  }

  private assertOwnedContainer(config: RuntimeConfiguration, info: Docker.ContainerInspectInfo): void {
    const labels = info.Config?.Labels ?? {};
    const expectedBinds = persistentRuntimeBinds(validateRuntimeRoot(config.rootPath)).sort();
    const actualBinds = [...(info.HostConfig?.Binds ?? [])].sort();
    const owned = labels['synapse.agent-runtime'] === 'true'
      && labels['synapse.runtime'] === (config.containerName === CLI_CONTAINER_NAME ? 'cli' : this.runtime)
      && labels['synapse.agent-role'] === 'main'
      && labels['synapse.runtime-root'] === config.rootPath
      // P22-T4 U4: der auf synapse-agent-runtime umgestellte Container (gleiche Labels/Binds, Label
      // synapse.runtime-image=agent-runtime) bleibt eigener, auch solange agent_runtime_instances.image noch alt ist.
      && (info.Config?.Image === config.image || labels['synapse.runtime-image'] === 'agent-runtime')
      && JSON.stringify(actualBinds) === JSON.stringify(expectedBinds);
    if (!owned) throw new Error('Containername ist durch einen fremden oder abweichend konfigurierten Container belegt');
  }

  private async ensureRunning(container: ContainerRef): Promise<void> {
    const info = await this.zugriff.inspiziere(container.name);
    if (!info.State?.Running) await this.zugriff.starte(container.name);
  }

  private async removeContainer(config: RuntimeConfiguration): Promise<void> {
    try {
      const info = await this.zugriff.inspiziere(config.containerName);
      this.assertOwnedContainer(config, info);
      await this.zugriff.entferne(config.containerName);
    } catch (error) {
      if (!/no such container/i.test((error as Error).message)) throw error;
    }
    await this.repository.clearContainer('codex');
  }

  private async ensureTrustStore(container: ContainerRef): Promise<void> {
    const sourcePath = process.env.AGENT_RUNTIME_CA_BUNDLE || '/etc/ssl/certs/ca-certificates.crt';
    const certificateBundle = await readFile(sourcePath);
    if (certificateBundle.length === 0) {
      throw new Error('CA-Zertifikatsspeicher ist leer: ' + sourcePath);
    }

    const info = await this.zugriff.execMitEingabe(container.name, {
      cmd: ['/bin/sh', '-c', 'mkdir -p /root/.local/share && cat > /root/.local/share/ca-certificates.crt'],
      env: this.runtimeEnv(),
      workingDir: '/projects',
      eingabe: certificateBundle,
    });
    if (info.exitCode !== 0) {
      throw new Error('CA-Zertifikatsspeicher konnte nicht in das persistente Runtime-HOME geschrieben werden');
    }
  }

  private async execCapture(
    container: ContainerRef,
    command: string[],
    timeoutMs = 30_000,
  ): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
    return this.zugriff.execCapture(container.name, command, this.runtimeEnv(), timeoutMs);
  }

  private safeJson(line: string): unknown {
    try { return JSON.parse(line); } catch { return { type: 'raw', content: line }; }
  }

  private clamp(value: number | undefined, min: number, max: number, fallback: number): number {
    const numeric = Number(value ?? fallback);
    return Math.max(min, Math.min(max, Number.isFinite(numeric) ? Math.round(numeric) : fallback));
  }
}
