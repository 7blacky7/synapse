/**
 * P22-T58 (Nachtrag 5045840e, Befund P22-T4): EINE Lesestelle fuer das Neuanlegen eines Runtime-Containers aus dem
 * Agent-Runtime-Image (P22-T4, synapse-agent-runtime). Exakt wie der U4-Ablauf (thought 791212a9 Schritt 2c):
 *   kein Cmd (das Image startet runtime-main als CMD), kein Hostname, Init, read-only rootfs, /tmp als exec-tmpfs,
 *   CapDrop ALL, no-new-privileges, PID-/Speichergrenze, json-file-Log 1g x3, restart no, workdir /projects,
 *   Labels inkl. synapse.runtime-image=agent-runtime, Mounts <root>/{home,projects,state,attachments},
 *   Env HOME, SSL_CERT_FILE, je Runtime CLAUDE_CONFIG_DIR+NODE_EXTRA_CA_CERTS bzw. CODEX_HOME, SYNAPSE_DAEMON_PROFIL=runtime,
 *   SYNAPSE_RUNTIME_NAME, SYNAPSE_RUNTIME_CLI_AUTOUPDATE (immer 0: Update aus der API, Nachtrag 2), SYNAPSE_RUNTIME_CLI_BEHALTEN.
 * Grenzwerte und CLI-Verhalten kommen aus den Einstellungen der Runtime-Ueberwachung (Code-Standard = U4-Werte, Regel 7).
 * Netzwerk bleibt Infrastruktur (Env AGENT_RUNTIME_DOCKER_NETWORK wie bisher). Das alte Image node:22-bookworm-slim behaelt in
 * den Drivern seinen bisherigen Weg (tail -f, Installation per setup).
 */
import type Docker from 'dockerode';
import { leseRuntimeUeberwachungWerte, knotenAuftragSchalter, registriereInternQuelle, type RuntimeUeberwachungWerte } from '@synapse/core';

/**
 * P24-T18 (User 26.11.2026): Schalter runtime_server_aus (Produkt-Schalter, global, Standard AUS). AN = auf diesem Server
 * (API-Prozess, lokaler Docker) werden keine Agenten-Runtime-Container angelegt oder gestartet. Lesestelle: ensureContainer
 * der Driver (setup, start, Nachrichten, Terminal, Ueberwachungs-Neustart). Wirkt nur auf den lokalen Docker der API -
 * Pruefknoten und Runtimes auf Tray-Knoten laufen ueber work_jobs und sind nicht betroffen. Laufende Container werden nicht
 * gestoppt. Debug: intern(status) Quelle runtime_server (geprueft/gesperrt/letzter).
 */
export class RuntimeServerAusError extends Error {
  readonly code = 'runtime_server_aus';
  constructor(runtime: string) {
    super(`runtime_server_aus: Agenten-Runtime '${runtime}' auf dem Synapse-Server deaktiviert (Produkt-Schalter runtime_server_aus AN). Runtimes auf anderen Rechnern sind davon nicht betroffen.`);
    this.name = 'RuntimeServerAusError';
  }
}
const runtimeServerZaehler = { geprueft: 0, gesperrt: 0, letzter: null as null | { runtime: string; zeit: string; gesperrt: boolean } };
let runtimeServerQuelle = false;
export function runtimeServerZustand(): Record<string, unknown> { return { ...runtimeServerZaehler }; }

/** Wirft RuntimeServerAusError, wenn der Schalter AN ist. Lesefehler -> AUS (Bestand). */
export async function pruefeRuntimeServerFreigabe(runtime: string, schalter: () => Promise<boolean> = () => knotenAuftragSchalter('runtime_server_aus')): Promise<void> {
  if (!runtimeServerQuelle) {
    runtimeServerQuelle = true;
    try { registriereInternQuelle('runtime_server', () => runtimeServerZustand()); } catch { /* Diagnose optional */ }
  }
  runtimeServerZaehler.geprueft++;
  const aus = await schalter();
  runtimeServerZaehler.letzter = { runtime, zeit: new Date().toISOString(), gesperrt: aus };
  if (aus) {
    runtimeServerZaehler.gesperrt++;
    console.error(`[runtime_server_aus] ${runtime}: Start/Anlage auf dem Server abgelehnt (Schalter AN)`);
    throw new RuntimeServerAusError(runtime);
  }
}

export const AGENT_RUNTIME_IMAGE_NAME = 'synapse-agent-runtime';
export const AGENT_RUNTIME_IMAGE_LABEL = 'agent-runtime';

/** Image aus P22-T4 (Daemon im Container)? Registry-Praefix und Tag/Digest werden ignoriert. */
export function istAgentRuntimeImage(image: string | null | undefined): boolean {
  if (!image) return false;
  const letzter = image.split('/').pop() ?? '';
  return letzter.split(/[:@]/)[0] === AGENT_RUNTIME_IMAGE_NAME;
}

export type RuntimeContainerGrenzen = Pick<RuntimeUeberwachungWerte,
  'container_memory_mb' | 'container_pids_limit' | 'container_tmpfs_mb' | 'cli_behalten'> & { container_memory_mb_cli?: number };

export async function leseRuntimeContainerGrenzen(): Promise<RuntimeContainerGrenzen> {
  return leseRuntimeUeberwachungWerte();
}

/** P29-T3 (Variante A): Namen der Runtimes im gemeinsamen CLI-Container (ein Daemon-Prozess je Name, ein HOME). */
// P29-T19: Gemini CLI entfernt; agy hat keinen eigenen Daemon (Terminal ueber die claude-Runtime).
export const CLI_CONTAINER_RUNTIMES = ['claude', 'codex'] as const;
export const CLI_CONTAINER_NAME = 'synapse-runtime-cli';
export const CLI_CONTAINER_LAUNCHER = '/opt/synapse/current/dist/runtime-multi.js';

/**
 * P29-T3: 'cli' = EIN Container fuer Claude+Codex (+agy) (Schalter cli_container_gemeinsam). Gemeinsames, einstellbares
 * Speicherlimit: c.memoryMb (Einstellwert container_memory_mb_cli) statt je Runtime ein festes Limit. Alle Anmeldungen liegen
 * im selben persistenten HOME (.claude, .codex); die Daemons melden sich ueber SYNAPSE_RUNTIME_HOST als ein Host.
 */
export function runtimeContainerSpez(
  runtime: 'claude' | 'codex' | 'cli',
  c: { containerName: string; image: string; root: string; binds: string[]; memoryMb?: number },
  g: RuntimeContainerGrenzen,
): Docker.ContainerCreateOptions {
  const speicher = (runtime === 'cli' ? (c.memoryMb && c.memoryMb > 0 ? c.memoryMb : (g.container_memory_mb_cli ?? g.container_memory_mb)) : g.container_memory_mb) * 1024 * 1024;
  const cliEnv = runtime === 'cli'
    ? ['CLAUDE_CONFIG_DIR=/root/.claude', 'NODE_EXTRA_CA_CERTS=/root/.local/share/ca-certificates.crt', 'CODEX_HOME=/root/.codex',
      'SYNAPSE_RUNTIME_NAMES=' + CLI_CONTAINER_RUNTIMES.join(','), 'SYNAPSE_RUNTIME_HOST=' + c.containerName]
    : runtime === 'claude'
      ? ['CLAUDE_CONFIG_DIR=/root/.claude', 'NODE_EXTRA_CA_CERTS=/root/.local/share/ca-certificates.crt']
      : ['CODEX_HOME=/root/.codex'];
  return {
    name: c.containerName,
    Image: c.image,
    // P29-T3: das Image startet runtime-main (ein Daemon); der gemeinsame Container startet den Launcher (ein Daemon je Runtime).
    ...(runtime === 'cli' ? { Cmd: ['node', CLI_CONTAINER_LAUNCHER] } : {}),
    Labels: {
      'synapse.agent-runtime': 'true',
      'synapse.runtime': runtime,
      'synapse.agent-role': 'main',
      'synapse.runtime-root': c.root,
      'synapse.runtime-image': AGENT_RUNTIME_IMAGE_LABEL,
    },
    Env: [
      'HOME=/root',
      'SSL_CERT_FILE=/root/.local/share/ca-certificates.crt',
      ...cliEnv,
      'SYNAPSE_DAEMON_PROFIL=runtime',
      // Im gemeinsamen Container setzt der Launcher (runtime-multi) SYNAPSE_RUNTIME_NAME je Daemon-Prozess.
      ...(runtime === 'cli' ? [] : ['SYNAPSE_RUNTIME_NAME=' + runtime]),
      // F5 (User 9faa5c9f): das CLI-Update entscheidet die API (fuehreCliUpdatesAus), nicht der Daemon im Container.
      'SYNAPSE_RUNTIME_CLI_AUTOUPDATE=0',
      'SYNAPSE_RUNTIME_CLI_BEHALTEN=' + String(g.cli_behalten),
    ],
    WorkingDir: '/projects',
    Tty: false,
    OpenStdin: false,
    HostConfig: {
      NetworkMode: process.env.AGENT_RUNTIME_DOCKER_NETWORK || 'proxynet',
      AutoRemove: false,
      RestartPolicy: { Name: 'no' },
      Init: true,
      ReadonlyRootfs: true,
      CapDrop: ['ALL'],
      Binds: c.binds,
      Memory: speicher,
      MemorySwap: speicher,
      PidsLimit: g.container_pids_limit,
      SecurityOpt: ['no-new-privileges:true'],
      Tmpfs: { '/tmp': 'size=' + String(g.container_tmpfs_mb) + 'm,exec' },
      LogConfig: { Type: 'json-file', Config: { 'max-size': '1g', 'max-file': '3' } },
    },
  };
}
