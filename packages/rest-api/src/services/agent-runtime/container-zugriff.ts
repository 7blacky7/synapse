/**
 * P24-T23 Schritt 2a (Entwurf thought 8620f3ee, User 26.11.2026): EIN Zugriff auf den Agenten-Runtime-Container.
 *
 * Die Driver (claude-driver.ts, codex-driver.ts) und daemon-zugang.ts sprechen den Container nur noch ueber
 * RuntimeContainerZugriff an, nicht mehr direkt ueber dockerode. Heute gibt es genau eine Umsetzung:
 *   LokalDockerZugriff = der bisherige Code (lokaler Docker der API, DOCKER_SOCKET), 1:1 verschoben, Verhalten gleich.
 * Schritt 2b ergaenzt KnotenZugriff (work_jobs 'runtime_auftrag' an einen Tray-Knoten mit Faehigkeit agent_runtime).
 *
 * VERTRAG (gilt auch fuer spaetere Umsetzungen):
 *   - Container werden ueber ihren NAMEN angesprochen (agent_runtime_instances.container_name).
 *   - inspiziere() wirft bei fehlendem Container einen Fehler mit 'no such container' im Text (wie Docker), die Driver
 *     unterscheiden daran 'nicht angelegt' von echten Fehlern.
 *   - execCapture() liefert stdout/stderr/exitCode wie captureRuntimeProbe (inkl. Watchdog im Container, RuntimeProbeError).
 *   - execMitEingabe(): Inhalt (z. B. Geheimnisse, CA-Bundle) NUR ueber stdin, nie argv/Log.
 *   - lokalerDocker(): nur lokal ein Docker-Client fuer Wege, die (noch) keine Knoten-Umsetzung haben (Altweg-Turn,
 *     Terminal, Beobachtung, CLI-Update, Modellliste); andere Umsetzungen liefern null und der Driver lehnt klar ab
 *     (NurLokalError, code runtime_nur_lokal).
 * DEBUG: intern(status) Quelle runtime_knoten (runtimeKnotenZustand): Schalter runtime_knoten (zuletzt gelesen), Zugriffsart
 *   je Runtime, Zaehler je Operation.
 */
import Docker from 'dockerode';
import { PassThrough } from 'node:stream';
import { knotenAuftragSchalter, registriereInternQuelle } from '@synapse/core';
import { assertRuntimePidCapacity, captureRuntimeProbe, type ProbeMessung } from './probe.js';
import type { ContainerBeobachtung } from '@synapse/core';
import type { RuntimeConfiguration } from './types.js';
import { pruefeRuntimeRootPersistenz } from './runtime-root.js';

export type RuntimeZugriffArt = 'lokal' | 'knoten';

/** Verweis auf einen angelegten bzw. vorhandenen Container (id wie bisher: Docker-ID nach Anlage, sonst der Name). */
export interface ContainerRef { name: string; id: string }

export interface ExecErgebnis { stdout: string; stderr: string; exitCode: number | null }

export interface ExecEingabeOptionen {
  cmd: string[];
  env?: string[];
  workingDir?: string;
  /** stdin-Inhalt; danach wird stdin geschlossen. */
  eingabe: Buffer;
  /** true: stdout/stderr getrennt lesen und verwerfen (Muster daemon-zugang); false: Strom nur bis 'end' abwarten (Muster Trust-Store). */
  demux?: boolean;
  /** Knoten: Platzhalter KNOTEN_API_PLATZHALTER im Inhalt durch die API-Adresse des Knotens ersetzen (Daemon-Zugang). */
  apiBasisErsetzen?: boolean;
}

export interface RuntimeContainerZugriff {
  readonly art: RuntimeZugriffArt;
  ping(): Promise<void>;
  inspiziere(name: string): Promise<Docker.ContainerInspectInfo>;
  stelleImageSicher(image: string): Promise<void>;
  legeAn(spez: Docker.ContainerCreateOptions): Promise<{ id: string }>;
  starte(name: string): Promise<void>;
  stoppe(name: string, sekunden: number): Promise<void>;
  neustart(name: string, sekunden: number): Promise<void>;
  entferne(name: string): Promise<void>;
  pruefePidKapazitaet(name: string, limit: number | undefined): Promise<void>;
  execCapture(name: string, command: string[], env: string[], timeoutMs: number, mess?: ProbeMessung): Promise<ExecErgebnis>;
  execMitEingabe(name: string, o: ExecEingabeOptionen): Promise<{ exitCode: number | null }>;
  pruefeRootPersistenz(image: string, root: string): Promise<void>;
  lokalerDocker(): Docker | null;
  /** P24-T23: Ort neu bestimmen (OrtZugriff); feste Zugriffe haben es nicht. */
  aufloesen?(): Promise<RuntimeZugriffArt>;
  /** P24-T23: Knoten - leichte Beobachtung aus dem Heartbeat (kein Auftrag je Ueberwachungstakt). */
  beobachteAusHeartbeat?(config: RuntimeConfiguration | null): Promise<ContainerBeobachtung>;
  /** P24-T23: Knoten - interaktives Terminal ueber das Long-Poll-Relais (lokal bleibt der dockerode-TTY-Weg im Driver). */
  terminal?(name: string, o: TerminalOptionen): Promise<TerminalVerbindung>;
}

export interface TerminalOptionen { cmd: string[]; env: string[]; workingDir: string; cols: number; rows: number }

/** P29-T12 (M1): Image des gemeinsamen CLI-Containers am Zielhost nicht vorhanden bzw. nicht bestaetigbar. Der Code steht in der Meldung. */
export class CliImageFehler extends Error {
  constructor(readonly code: 'image_fehlt' | 'image_unbekannt', image: string) { super(code + ': ' + image); this.name = 'CliImageFehler'; }
}

/**
 * P29-T12 (M1, ahorn c4673b3c / astra 47129): Setup des gemeinsamen CLI-Containers OHNE Pull. Das Image wird am Zielhost per inspect geprueft:
 * 404 = image_fehlt, jeder andere Fehler (auch 403) und jeder Zugriff ohne lokalen Docker (Knoten) = image_unbekannt. Beides bricht ab, bevor
 * ein Container angelegt wird. Ein fehlendes Image baut der Deploy; stelleImageSicher (mit Pull) bleibt fuer Einzelcontainer unveraendert.
 */
export async function pruefeCliImageOhnePull(zugriff: Pick<RuntimeContainerZugriff, 'art' | 'lokalerDocker'>, image: string): Promise<void> {
  const docker = zugriff.lokalerDocker();
  if (!docker) throw new CliImageFehler('image_unbekannt', image);
  zaehle(zugriff.art, 'image-pruefen');
  try { await docker.getImage(image).inspect(); }
  catch (e) { throw new CliImageFehler((e as { statusCode?: number } | null)?.statusCode === 404 ? 'image_fehlt' : 'image_unbekannt', image); }
}
/** Gleiche Form wie TerminalSession.stream/exec (terminal-sessions.ts). */
export interface TerminalVerbindung {
  stream: NodeJS.ReadWriteStream;
  exec: { resize(options: { h: number; w: number }): Promise<unknown>; inspect(): Promise<{ ExitCode?: number | null }> };
}

/** P24-T23: Platzhalter fuer die API-Adresse aus Sicht des Knotens (Daemon-Zugang einer Knoten-Runtime). */
export const KNOTEN_API_PLATZHALTER = '${SYNAPSE_KNOTEN_API_BASIS}';

// ---------------------------------------------------------------------------------------------
// Debug
// ---------------------------------------------------------------------------------------------
const zaehler: Record<string, number> = {};
const zugriffJeRuntime: Record<string, RuntimeZugriffArt> = {};
let schalterStand: { an: boolean; gelesen: string } | null = null;
let quelleAngemeldet = false;

function zaehle(art: RuntimeZugriffArt, op: string): void {
  const k = art + ':' + op;
  zaehler[k] = (zaehler[k] ?? 0) + 1;
}

export function runtimeKnotenZustand(): Record<string, unknown> {
  return { schalter_runtime_knoten: schalterStand, zugriff: { ...zugriffJeRuntime }, zaehler: { ...zaehler } };
}

function meldeQuelleAn(): void {
  if (quelleAngemeldet) return;
  quelleAngemeldet = true;
  try { registriereInternQuelle('runtime_knoten', () => runtimeKnotenZustand()); } catch { /* Diagnose optional */ }
}

/** Driver melden ihre Zugriffsart (Debug). */
export function merkeRuntimeZugriff(runtime: string, art: RuntimeZugriffArt): void {
  meldeQuelleAn();
  zugriffJeRuntime[runtime] = art;
}

/** P24-T23: Zugriff je Runtime (die Driver melden ihn an; daemon-zugang und Routen lesen ihn). */
const zugriffRegistry = new Map<string, RuntimeContainerZugriff>();
export function setzeRuntimeZugriff(runtime: string, z: RuntimeContainerZugriff): void {
  zugriffRegistry.set(runtime, z);
  merkeRuntimeZugriff(runtime, z.art);
}
export function runtimeZugriff(runtime: string): RuntimeContainerZugriff | null { return zugriffRegistry.get(runtime) ?? null; }

/**
 * Produkt-Schalter runtime_knoten (global, Standard AUS, nur ausdruecklich): Agenten-Runtimes auf Tray-Knoten (Schritt 2b).
 * In 2a nur gelesen und im Debug gezeigt; es gibt noch keinen Knotenweg. Lesefehler -> AUS.
 */
export async function leseRuntimeKnotenSchalter(schalter: () => Promise<boolean> = () => knotenAuftragSchalter('runtime_knoten')): Promise<boolean> {
  meldeQuelleAn();
  let an = false;
  try { an = await schalter(); } catch { an = false; }
  schalterStand = { an, gelesen: new Date().toISOString() };
  return an;
}

// ---------------------------------------------------------------------------------------------
// Lokal: bisheriger Code der Driver (lokaler Docker der API)
// ---------------------------------------------------------------------------------------------
export class LokalDockerZugriff implements RuntimeContainerZugriff {
  readonly art = 'lokal' as const;
  constructor(private readonly docker: Docker) {}

  private c(name: string): Docker.Container { return this.docker.getContainer(name); }

  async ping(): Promise<void> { zaehle(this.art, 'ping'); await this.docker.ping(); }

  inspiziere(name: string): Promise<Docker.ContainerInspectInfo> { zaehle(this.art, 'inspiziere'); return this.c(name).inspect(); }

  async stelleImageSicher(image: string): Promise<void> {
    zaehle(this.art, 'image');
    try {
      await this.docker.getImage(image).inspect();
      return;
    } catch {
      const stream = await this.docker.pull(image);
      await new Promise<void>((resolve, reject) => {
        this.docker.modem.followProgress(stream, (error) => error ? reject(error) : resolve());
      });
    }
  }

  async legeAn(spez: Docker.ContainerCreateOptions): Promise<{ id: string }> {
    zaehle(this.art, 'anlegen');
    const c = await this.docker.createContainer(spez);
    return { id: c.id };
  }

  async starte(name: string): Promise<void> { zaehle(this.art, 'starten'); await this.c(name).start(); }

  async stoppe(name: string, sekunden: number): Promise<void> { zaehle(this.art, 'stoppen'); await this.c(name).stop({ t: sekunden }); }

  async neustart(name: string, sekunden: number): Promise<void> { zaehle(this.art, 'neustart'); await this.c(name).restart({ t: sekunden }); }

  async entferne(name: string): Promise<void> { zaehle(this.art, 'entfernen'); await this.c(name).remove({ force: true }); }

  pruefePidKapazitaet(name: string, limit: number | undefined): Promise<void> {
    return assertRuntimePidCapacity(this.c(name), limit);
  }

  execCapture(name: string, command: string[], env: string[], timeoutMs: number, mess?: ProbeMessung): Promise<ExecErgebnis> {
    zaehle(this.art, 'exec');
    return captureRuntimeProbe(this.docker, this.c(name), command, env, timeoutMs, mess);
  }

  async execMitEingabe(name: string, o: ExecEingabeOptionen): Promise<{ exitCode: number | null }> {
    zaehle(this.art, 'exec_eingabe');
    const exec = await this.c(name).exec({
      Cmd: o.cmd,
      AttachStdin: true,
      AttachStdout: true,
      AttachStderr: true,
      Tty: false,
      ...(o.env ? { Env: o.env } : {}),
      ...(o.workingDir ? { WorkingDir: o.workingDir } : {}),
    });
    const stream = await exec.start({ hijack: true, stdin: true }) as unknown as NodeJS.ReadWriteStream;
    if (o.demux) {
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      this.docker.modem.demuxStream(stream, stdout, stderr);
      stdout.resume();
      stderr.resume();
    }
    stream.end(o.eingabe);
    await new Promise<void>((resolve, reject) => {
      stream.once('end', resolve);
      stream.once('error', reject);
    });
    const info = await exec.inspect();
    return { exitCode: info.ExitCode ?? null };
  }

  pruefeRootPersistenz(image: string, root: string): Promise<void> {
    return pruefeRuntimeRootPersistenz(this.docker, image, root);
  }

  lokalerDocker(): Docker { return this.docker; }
}

/** Fehler fuer Wege, die nur der lokale Zugriff kann (Knotenweg folgt in 2b). */
export class NurLokalError extends Error {
  readonly code = 'runtime_nur_lokal';
  constructor(runtime: string, weg: string) {
    super(`runtime_nur_lokal: '${weg}' fuer Runtime '${runtime}' geht nur mit lokalem Docker der API.`
      + (weg === 'altweg_turn' ? ' Auf einem Tray-Knoten laufen Turns nur ueber den Daemon im Container (Daemon-Zugang ausstellen).' : ''));
    this.name = 'NurLokalError';
  }
}

/** Docker-Client fuer nur-lokale Wege; wirft NurLokalError bei anderem Zugriff. */
export function nurLokal(z: RuntimeContainerZugriff, runtime: string, weg: string): Docker {
  const d = z.lokalerDocker();
  if (!d) throw new NurLokalError(runtime, weg);
  return d;
}

/** P24-T23: Docker-Client (Bestand, Tests) oder Zugriff -> Zugriff. */
export function alsZugriff(x: Docker | RuntimeContainerZugriff): RuntimeContainerZugriff {
  return typeof (x as RuntimeContainerZugriff).execCapture === 'function' ? x as RuntimeContainerZugriff : new LokalDockerZugriff(x as Docker);
}
