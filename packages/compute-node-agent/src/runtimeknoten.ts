/**
 * P24-T23 Schritt 2b (Entwurf thought 8620f3ee, User 26.11.2026): Runtime-Knoten - dieser Knoten betreibt EINEN Agenten-Runtime-
 * Container (Image synapse-agent-runtime) im Auftrag der API. Alles laeuft ueber die API dieses Agenten (apiFetch mit der
 * vorhandenen URL-Kette: LAN bevorzugt laut Tray, sonst Tunnel). Der Server steuert diesen Rechner nie direkt, es gibt keinen
 * Docker-Socket uebers Netz und keine neue Netzfreigabe.
 *
 * ABLAUF je Auftrag (work_jobs kind 'runtime_auftrag', capability 'agent_runtime'): Claim -> Nutzlast lesen {op, name, ...}
 *   -> op lokal per docker-CLI -> Ergebnis als Nutzlast ablegen ({ergebnis}) -> stage -> complete. Fehler einer op ->
 *   Ergebnis {ok:false, fehler} (der Server bekommt eine klare Meldung statt eines Fristablaufs).
 * GEHEIMNISSE: stdin-Inhalte (Daemon-Zugang, CA-Bundle) stehen NIE in der Nutzlast; der Knoten holt sie einmalig mit seinem
 *   claimToken (POST .../work/jobs/:id/geheimnis) und gibt sie nur ueber stdin an docker exec. Ausgaben solcher Aufrufe gehen
 *   nicht zurueck.
 * GRENZEN: Spezifikation baut der Knoten selbst (Image nur synapse-agent-runtime, Binds nur unter dem lokalen Runtime-Verzeichnis,
 *   read-only, CapDrop ALL, no-new-privileges, Init, Netzwerk bridge). Speicher/CPU/PIDs kommen aus der Nutzlast (PG-Einstellwerte)
 *   und werden hart auf das Tray-Maximum gedeckelt (SYNAPSE_RUNTIME_KNOTEN_MAX_MB 1536, _MAX_CPU 4, _MAX_PIDS 512). Operationen nur
 *   an Containern mit Label synapse.runtime-knoten=1. Bis P22-T337 nur EIN Runtime-Container je Knoten.
 *   Container dauerhaft (restart no, kein --rm); Beenden des Knoten-Agents stoppt ihn NICHT.
 * EIN/AUS: Env SYNAPSE_RUNTIME_KNOTEN=1 setzt der Tray (Haken 'Agenten-Runtime', Standard AUS). Haken AUS (Agent ohne Env) stoppt
 *   beim Start einen laufenden eigenen Container (User 26.11.2026: System schonen). Server-seitig zusaetzlich Produkt-Schalter
 *   runtime_knoten (PG).
 * STATUS: Faehigkeit 'agent_runtime' im Heartbeat mit parameters.container (inspect alle 30 s), kein Job je Ueberwachungstakt.
 * DEBUG: runtimeknotenZaehler().
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { exportiereRuntimeShare, importiereRuntimeShare } from './runtime-instanz-share.js';

export const RUNTIME_KNOTEN_AN = process.env.SYNAPSE_RUNTIME_KNOTEN === '1';
const zahl = (name: string, std: number): number => { const n = Number(process.env[name]); return Number.isFinite(n) && n > 0 ? n : std; };
export const RUNTIME_KNOTEN_MAX_MB = zahl('SYNAPSE_RUNTIME_KNOTEN_MAX_MB', 1536);
export const RUNTIME_KNOTEN_MAX_CPU = zahl('SYNAPSE_RUNTIME_KNOTEN_MAX_CPU', 4);
const MAX_PIDS = zahl('SYNAPSE_RUNTIME_KNOTEN_MAX_PIDS', 512);
const MAX_TMPFS = zahl('SYNAPSE_RUNTIME_KNOTEN_MAX_TMPFS_MB', 1024);
export const RUNTIME_KNOTEN_ROOT = (process.env.SYNAPSE_RUNTIME_KNOTEN_ROOT?.trim() || join(homedir(), '.synapse', 'agent-runtime')).replace(/\/+$/, '');
const NETZ = process.env.SYNAPSE_RUNTIME_KNOTEN_NETZ?.trim() || 'bridge';
const KNOTEN_LABEL = 'synapse.runtime-knoten';
const INSTANZ_JOB_KIND = 'runtime_instanz_auftrag';
const INSTANZ_PROVISION_KIND = 'runtime_instanz_provision';
export const KNOTEN_API_PLATZHALTER = '${SYNAPSE_KNOTEN_API_BASIS}';

/** Nur das Agent-Runtime-Image (Registry-Praefix, Tag oder Digest erlaubt). */
export function imageErlaubt(image: unknown): image is string {
  if (typeof image !== 'string' || image.length > 255) return false;
  const letzter = image.split('/').pop() ?? '';
  return /^[a-zA-Z0-9][a-zA-Z0-9._/:@-]*$/.test(image) && letzter.split(/[:@]/)[0] === 'synapse-agent-runtime';
}
/** Nur eigene Containernamen (synapse-runtime-<x>). */
export function nameErlaubt(name: unknown): name is string {
  return typeof name === 'string' && /^synapse-runtime-[a-z0-9][a-z0-9-]{0,40}$/.test(name);
}
// P29-T3: 'cli' = gemeinsamer Container synapse-runtime-cli (Claude+Codex, ein HOME unter <root>/cli).
type KnotenRuntime = 'claude' | 'codex' | 'cli';
const runtimeErlaubt = (r: unknown): r is KnotenRuntime => r === 'claude' || r === 'codex' || r === 'cli';

let letzterStand: Record<string, unknown> | null = null;

/** Faehigkeit fuer Registrierung/Heartbeat; parameters.container = letzter beobachteter Stand. */
export function runtimeFaehigkeit(): { id: string; profileRef: { scope: string; id: string; revision: string; sha256: string }; parameters: Record<string, unknown> } {
  return {
    id: 'agent_runtime',
    profileRef: { scope: 'agent_runtime', id: 'knoten', revision: '1', sha256: createHash('sha256').update('agent_runtime:' + RUNTIME_KNOTEN_ROOT).digest('hex') },
    parameters: { max_mb: RUNTIME_KNOTEN_MAX_MB, max_cpu: RUNTIME_KNOTEN_MAX_CPU, container: letzterStand },
  };
}

/** Haengt die Faehigkeit 'agent_runtime' an (nur mit SYNAPSE_RUNTIME_KNOTEN=1). */
export function mitRuntimeFaehigkeit<T extends object>(input: T): T {
  if (!RUNTIME_KNOTEN_AN) return input;
  const roh = input as Record<string, unknown>;
  const vorhanden = Array.isArray(roh.capabilities) ? (roh.capabilities as Array<{ id?: unknown }>).filter((c) => c?.id !== 'agent_runtime') : [];
  return { ...input, capabilities: [...vorhanden, runtimeFaehigkeit()] };
}

const zaehler: Record<string, number> = { auftraege: 0, fertig: 0, fehler: 0, gestoppt_haken_aus: 0, terminal: 0 };
export function runtimeknotenZaehler(): Record<string, number> { return { ...zaehler }; }

// ---------------------------------------------------------------------------------------------
// docker-CLI
// ---------------------------------------------------------------------------------------------
export interface DockerErgebnis { code: number | null; stdout: string; stderr: string }
export type DockerAufruf = (args: string[], o?: { eingabe?: Buffer; zeitlimitMs?: number }) => Promise<DockerErgebnis>;

export const dockerCli: DockerAufruf = (args, o = {}) => new Promise((resolve) => {
  const p = spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'] });
  const out: Buffer[] = []; const err: Buffer[] = [];
  let fertig = false;
  const ende = (code: number | null, extra = ''): void => {
    if (fertig) return; fertig = true; clearTimeout(uhr);
    resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') + extra });
  };
  const uhr = setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* weg */ } ende(124, `\nZeitlimit ${o.zeitlimitMs} ms`); }, o.zeitlimitMs ?? 120_000);
  p.stdout.on('data', (d: Buffer) => out.push(d));
  p.stderr.on('data', (d: Buffer) => err.push(d));
  p.on('error', (e) => ende(127, e.message));
  p.on('close', (code) => ende(code));
  p.stdin.on('error', () => undefined);
  if (o.eingabe) p.stdin.end(o.eingabe); else p.stdin.end();
});

/** Lokale Binds des Containers; die API kennt nur ihre logische Root (Label synapse.runtime-root). */
export function lokaleRoot(runtime: KnotenRuntime): string { return RUNTIME_KNOTEN_ROOT + '/' + runtime; }
export function lokaleBinds(runtime: KnotenRuntime): string[] {
  const r = lokaleRoot(runtime);
  return [r + '/home:/root', r + '/projects:/projects', r + '/state:/state', r + '/attachments:/attachments'];
}

/** Inspect wie dockerode (ContainerInspectInfo); Binds auf die logische Root zurueckgeschrieben, damit die Besitzpruefung der API gleich bleibt. */
export function fuerApi(info: Record<string, unknown>): Record<string, unknown> {
  const cfg = (info.Config ?? {}) as { Labels?: Record<string, string> };
  const logisch = cfg.Labels?.['synapse.runtime-root'];
  const runtime = cfg.Labels?.['synapse.runtime'];
  const host = (info.HostConfig ?? {}) as { Binds?: string[] };
  if (!logisch || !runtimeErlaubt(runtime) || !Array.isArray(host.Binds)) return info;
  const lokal = lokaleRoot(runtime);
  return { ...info, HostConfig: { ...host, Binds: host.Binds.map((b) => (b.startsWith(lokal + '/') ? logisch + b.slice(lokal.length) : b)) } };
}

export interface AnlegeParameter {
  runtime: KnotenRuntime; name: string; image: string; logische_root: string;
  memory_mb: number; cpu: number; pids: number; tmpfs_mb: number; cli_behalten: number;
}

/** docker create-Argumente; Grenzen hart gedeckelt. */
export function anlegeArgs(p: AnlegeParameter): string[] {
  const mem = p.memory_mb === 0 ? 0 : Math.max(512, Math.min(RUNTIME_KNOTEN_MAX_MB, Math.trunc(p.memory_mb) || RUNTIME_KNOTEN_MAX_MB));
  const cpu = Math.max(0.5, Math.min(RUNTIME_KNOTEN_MAX_CPU, Number(p.cpu) || RUNTIME_KNOTEN_MAX_CPU));
  const pids = Math.max(64, Math.min(MAX_PIDS, Math.trunc(p.pids) || 256));
  const tmpfs = Math.max(64, Math.min(MAX_TMPFS, Math.trunc(p.tmpfs_mb) || 256));
  const env = ['HOME=/root', 'SSL_CERT_FILE=/root/.local/share/ca-certificates.crt',
    ...(p.runtime === 'cli'
      ? ['CLAUDE_CONFIG_DIR=/root/.claude', 'NODE_EXTRA_CA_CERTS=/root/.local/share/ca-certificates.crt', 'CODEX_HOME=/root/.codex', 'SYNAPSE_RUNTIME_NAMES=claude,codex', 'SYNAPSE_RUNTIME_HOST=' + p.name]
      : p.runtime === 'claude' ? ['CLAUDE_CONFIG_DIR=/root/.claude', 'NODE_EXTRA_CA_CERTS=/root/.local/share/ca-certificates.crt'] : ['CODEX_HOME=/root/.codex']),
    'SYNAPSE_DAEMON_PROFIL=runtime', ...(p.runtime === 'cli' ? [] : ['SYNAPSE_RUNTIME_NAME=' + p.runtime]), 'SYNAPSE_RUNTIME_CLI_AUTOUPDATE=0',
    'SYNAPSE_RUNTIME_CLI_BEHALTEN=' + String(Math.max(0, Math.min(50, Math.trunc(p.cli_behalten) || 0)))];
  const labels = { 'synapse.agent-runtime': 'true', 'synapse.runtime': p.runtime, 'synapse.agent-role': 'main',
    'synapse.runtime-root': p.logische_root, 'synapse.runtime-image': 'agent-runtime', [KNOTEN_LABEL]: '1' };
  return ['create', '--name', p.name, '--init', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
    '--restart', 'no', '--network', NETZ, '--workdir', '/projects',
    ...(mem > 0 ? ['--memory', `${mem}m`, '--memory-swap', `${mem}m`] : []), '--cpus', String(cpu), '--pids-limit', String(pids),
    '--tmpfs', `/tmp:size=${tmpfs}m,exec`, '--log-driver', 'json-file', '--log-opt', 'max-size=100m', '--log-opt', 'max-file=3',
    ...lokaleBinds(p.runtime).flatMap((b) => ['-v', b]),
    ...env.flatMap((e) => ['-e', e]),
    ...Object.entries(labels).flatMap(([k, v]) => ['--label', `${k}=${v}`]),
    p.image,
    // P29-T3: gemeinsamer Container startet den Launcher statt runtime-main.
    ...(p.runtime === 'cli' ? ['node', '/opt/synapse/current/dist/runtime-multi.js'] : [])];
}

/** Haken AUS: laufende eigene Container (Label synapse.runtime-knoten=1) stoppen. */
export async function stoppeEigeneContainer(docker: DockerAufruf = dockerCli): Promise<number> {
  const r = await docker(['ps', '-q', '--filter', `label=${KNOTEN_LABEL}=1`], { zeitlimitMs: 15_000 });
  const ids = r.code === 0 ? r.stdout.split(/\s+/).filter(Boolean) : [];
  for (const id of ids) await docker(['stop', '-t', '20', id], { zeitlimitMs: 60_000 });
  zaehler.gestoppt_haken_aus += ids.length;
  return ids.length;
}

/** Stand fuer den Heartbeat (erster eigener Container; nur EIN Runtime-Container je Knoten bis P22-T337). */
export async function beobachte(docker: DockerAufruf = dockerCli): Promise<Record<string, unknown> | null> {
  const ps = await docker(['ps', '-a', '-q', '--filter', `label=${KNOTEN_LABEL}=1`], { zeitlimitMs: 15_000 });
  const id = ps.code === 0 ? ps.stdout.split(/\s+/).filter(Boolean)[0] : undefined;
  if (!id) { letzterStand = { vorhanden: false, zeit: new Date().toISOString() }; return letzterStand; }
  const i = await docker(['inspect', id], { zeitlimitMs: 15_000 });
  try {
    const info = (JSON.parse(i.stdout) as Array<Record<string, unknown>>)[0] ?? {};
    const st = (info.State ?? {}) as { Running?: boolean; Status?: string; StartedAt?: string; ExitCode?: number };
    const labels = ((info.Config ?? {}) as { Labels?: Record<string, string> }).Labels ?? {};
    letzterStand = { vorhanden: true, name: String(info.Name ?? '').replace(/^\//, ''), id: info.Id, runtime: labels['synapse.runtime'] ?? null,
      running: st.Running === true, status: st.Status ?? null, started_at: st.StartedAt ?? null, exit_code: st.ExitCode ?? null, zeit: new Date().toISOString() };
  } catch { letzterStand = { vorhanden: true, fehler: 'inspect_unlesbar', zeit: new Date().toISOString() }; }
  return letzterStand;
}

// ---------------------------------------------------------------------------------------------
// Operationen
// ---------------------------------------------------------------------------------------------
type Api = <T>(path: string, body: unknown) => Promise<T>;
interface Claim { id: string; kind: string; capability: string; scope?: string; claimToken: string; inputRef: unknown }
export interface OpKontext { docker: DockerAufruf; geheimnis: () => Promise<Buffer>; apiBasis: () => string; bereitstellung?: boolean }

async function eigenerContainer(docker: DockerAufruf, name: string): Promise<Record<string, unknown>> {
  const i = await docker(['inspect', name], { zeitlimitMs: 20_000 });
  if (i.code !== 0) throw new Error(/no such/i.test(i.stderr) ? `No such container: ${name}` : `inspect: ${i.stderr.slice(0, 300)}`);
  const info = (JSON.parse(i.stdout) as Array<Record<string, unknown>>)[0] ?? {};
  const labels = ((info.Config ?? {}) as { Labels?: Record<string, string> }).Labels ?? {};
  if (labels[KNOTEN_LABEL] !== '1' || labels['synapse.agent-runtime'] !== 'true') throw new Error(`Container ${name} gehoert nicht zu diesem Runtime-Knoten`);
  return info;
}

function pruefe(r: DockerErgebnis, was: string): void {
  if (r.code !== 0) throw new Error(`${was}: ${(r.stderr || r.stdout).trim().slice(-500)}`);
}

/** Fuehrt eine Operation aus; Rueckgabe = Ergebnis-Nutzlast. Wirft nie (Fehler -> {ok:false}). */
export async function fuehreOpAus(n: Record<string, unknown>, k: OpKontext): Promise<Record<string, unknown>> {
  const op = String(n.op ?? '');
  const name = n.name;
  try {
    if (op === 'ping') { pruefe(await k.docker(['version', '--format', '{{.Server.Version}}'], { zeitlimitMs: 15_000 }), 'docker'); return { ok: true }; }
    if (op === 'image') {
      const image = n.image;
      if (!imageErlaubt(image)) throw new Error('Image nicht erlaubt (nur synapse-agent-runtime)');
      const i = await k.docker(['image', 'inspect', image], { zeitlimitMs: 20_000 });
      if (i.code !== 0) pruefe(await k.docker(['pull', image], { zeitlimitMs: 900_000 }), 'pull');
      return { ok: true };
    }
    if (!nameErlaubt(name)) throw new Error('Containername nicht erlaubt');
    if (op === 'bereitstellen') {
      const p=n.parameter as AnlegeParameter | undefined;
      if (!k.bereitstellung || name!=='synapse-runtime-cli' || p?.runtime!=='cli' || p.name!==name || !imageErlaubt(p.image))
        throw new Error('Instanzbereitstellung ungültig');
      const ps=await k.docker(['ps','-a','-q','--filter',`label=${KNOTEN_LABEL}=1`],{zeitlimitMs:15_000});
      pruefe(ps,'Runtime-Inventar');
      if (ps.stdout.trim()) throw new Error('Auf dem Knoten ist bereits ein Runtime-Container vorhanden');
      const image=await k.docker(['image','inspect',p.image],{zeitlimitMs:20_000});
      if (image.code!==0) throw new Error('Vorgesehenes Runtime-Image ist auf diesem Knoten nicht vorhanden');
      for (const dir of ['home','projects','state','attachments']) mkdirSync(join(lokaleRoot('cli'),dir),{recursive:true,mode:0o700});
      const c=await k.docker(anlegeArgs(p),{zeitlimitMs:120_000});
      pruefe(c,'create');
      const id=c.stdout.trim();
      if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Runtime-Container-ID ungültig');
      pruefe(await k.docker(['start',id],{zeitlimitMs:60_000}),'start');
      return {ok:true,id};
    }
    if (n.instanz !== undefined) {
      const b = n.instanz as { docker_id?: unknown } | null;
      if (typeof b?.docker_id !== 'string' || !/^[0-9a-f]{64}$/.test(b.docker_id))
        throw new Error('Instanzbindung ungültig');
      if (!['zustand', 'starten', 'stoppen', 'daemon_zugang', 'cli_status', 'share_export', 'share_import'].includes(op)) throw new Error('Instanzoperation nicht freigegeben');
      const info = await eigenerContainer(k.docker, b.docker_id);
      if (info.Id !== b.docker_id || info.Name !== '/' + name) throw new Error('Physischer Container passt nicht zur Instanz');
      if (op === 'zustand') return { ok:true, running:(info.State as { Running?: boolean } | undefined)?.Running === true };
      if (op === 'share_export' || op === 'share_import') {
        const runtime=(info.Config as {Labels?:Record<string,string>} | undefined)?.Labels?.['synapse.runtime'];
        if (!runtimeErlaubt(runtime)) throw new Error('Share-Container hat keine Runtime-Bindung');
        const root=join(lokaleRoot(runtime),'projects');
        if (op === 'share_export') return {ok:true,...await exportiereRuntimeShare(root,n.projekt,n.agent)};
        if (typeof n.revision !== 'string') throw new Error('Share-Revision fehlt');
        const eingabe=await k.geheimnis();
        if (eingabe.byteLength>3*1024*1024) throw new Error('Share zu groß');
        const revision=await importiereRuntimeShare(root,n.projekt,n.agent,JSON.parse(eingabe.toString('utf8')),n.revision);
        return {ok:true,revision};
      }
      if (op === 'cli_status') {
        if (n.runtime !== 'claude' && n.runtime !== 'codex') throw new Error('Unbekannte Runtime');
        const cmd = n.runtime === 'claude'
          ? ['/usr/bin/env','-u','ANTHROPIC_API_KEY','claude','auth','status','--json']
          : ['codex','login','status'];
        const result = await k.docker(['exec',b.docker_id,'timeout','--kill-after=1s','6s',...cmd],{zeitlimitMs:10_000});
        const text = (result.stdout || result.stderr).trim();
        if (n.runtime === 'claude') {
          try {
            const auth = JSON.parse(text) as {loggedIn?:boolean};
            if (auth.loggedIn === true) return {ok:true,stand:'bereit'};
            if (auth.loggedIn === false) return {ok:true,stand:'nicht_angemeldet'};
          } catch { /* unbekannt */ }
        } else {
          if (result.code === 0) return {ok:true,stand:'bereit'};
          if (/not logged in|logged out|please log in/i.test(text)) return {ok:true,stand:'nicht_angemeldet'};
        }
        return {ok:true,stand:'fehler'};
      }
      if (op === 'daemon_zugang') {
        if ((n.runtime !== 'claude' && n.runtime !== 'codex') || name !== 'synapse-runtime-cli' ||
            typeof n.script !== 'string' || n.script.length > 2000) throw new Error('Daemon-Konfiguration ungültig');
        const inhalt = await k.geheimnis();
        const felder = JSON.parse(inhalt.toString('utf8')) as Record<string, unknown>;
        if (felder.synapse_api_url !== KNOTEN_API_PLATZHALTER || typeof felder.synapse_api_token !== 'string')
          throw new Error('Daemon-Zugang ungültig');
        const eingabe = Buffer.from(JSON.stringify({synapse_api_url:k.apiBasis().replace(/\/+$/, ''),synapse_api_token:felder.synapse_api_token}));
        const r = await k.docker(['exec','-i',b.docker_id,'node','-e',n.script,'/root/.synapse/file-watcher/' + n.runtime + '/config.json'],
          { eingabe,zeitlimitMs:60_000 });
        return r.code === 0 ? {ok:true} : {ok:false,fehler:'container_config_nicht_geschrieben'};
      }
      // Docker-ID statt Name, damit ein Ersatz zwischen inspect und Operation unberührt bleibt.
      const cmd = op === 'starten' ? ['start', b.docker_id] : ['stop', '-t', '10', b.docker_id];
      pruefe(await k.docker(cmd, { zeitlimitMs:60_000 }), op);
      return { ok:true };
    }
    if (op === 'anlegen') {
      const p = n.parameter as AnlegeParameter;
      if (!p || !runtimeErlaubt(p.runtime) || p.name !== name || !imageErlaubt(p.image) || typeof p.logische_root !== 'string') throw new Error('Anlege-Parameter ungueltig');
      // Bis P22-T337 nur EIN Runtime-Container je Knoten.
      const ps = await k.docker(['ps', '-a', '--format', '{{.Names}}', '--filter', `label=${KNOTEN_LABEL}=1`], { zeitlimitMs: 15_000 });
      const andere = ps.stdout.split(/\s+/).filter((x) => x && x !== name);
      if (andere.length) throw new Error(`Auf diesem Knoten laeuft bereits ein Runtime-Container (${andere.join(', ')}); nur einer je Knoten`);
      for (const b of lokaleBinds(p.runtime)) mkdirSync(b.split(':')[0], { recursive: true, mode: 0o700 });
      const c = await k.docker(anlegeArgs(p), { zeitlimitMs: 120_000 });
      pruefe(c, 'create');
      return { ok: true, id: c.stdout.trim() };
    }
    if (op === 'zustand') {
      const i = await k.docker(['inspect', name], { zeitlimitMs: 20_000 });
      if (i.code !== 0) {
        if (/no such/i.test(i.stderr)) return { ok: false, fehler: `No such container: ${name}`, fehlt: true };
        throw new Error(`inspect: ${i.stderr.slice(0, 300)}`);
      }
      const info = (JSON.parse(i.stdout) as Array<Record<string, unknown>>)[0] ?? {};
      return { ok: true, info: fuerApi(info) };
    }
    await eigenerContainer(k.docker, name);
    if (op === 'starten') { pruefe(await k.docker(['start', name], { zeitlimitMs: 60_000 }), 'start'); return { ok: true }; }
    if (op === 'stoppen') { pruefe(await k.docker(['stop', '-t', String(Math.max(1, Math.min(120, Number(n.sekunden) || 10))), name], { zeitlimitMs: 180_000 }), 'stop'); return { ok: true }; }
    if (op === 'neustart') { pruefe(await k.docker(['restart', '-t', String(Math.max(1, Math.min(120, Number(n.sekunden) || 20))), name], { zeitlimitMs: 180_000 }), 'restart'); return { ok: true }; }
    if (op === 'entfernen') { pruefe(await k.docker(['rm', '-f', name], { zeitlimitMs: 60_000 }), 'rm'); return { ok: true }; }
    if (op === 'pids') {
      const s = await k.docker(['stats', '--no-stream', '--format', '{{.PIDs}}', name], { zeitlimitMs: 20_000 });
      const aktuell = Number(s.stdout.trim());
      return { ok: true, aktuell: Number.isFinite(aktuell) ? aktuell : null };
    }
    if (op === 'logs') {
      const z = Math.max(1, Math.min(2000, Number(n.zeilen) || 200));
      const l = await k.docker(['logs', '--tail', String(z), name], { zeitlimitMs: 30_000 });
      return { ok: true, ausgabe: (l.stdout + l.stderr).slice(-Math.max(1024, Math.min(262_144, Number(n.max_bytes) || 16_384))) };
    }
    if (op === 'exec' || op === 'exec_eingabe') {
      const cmd = n.cmd;
      if (!Array.isArray(cmd) || !cmd.length || !cmd.every((x) => typeof x === 'string')) throw new Error('cmd ungueltig');
      const env = Array.isArray(n.env) ? (n.env as unknown[]).filter((x): x is string => typeof x === 'string' && /^[A-Z_][A-Z0-9_]*=/.test(x)) : [];
      const args = ['exec', '-i', ...env.flatMap((e) => ['-e', e]), ...(typeof n.workingDir === 'string' ? ['-w', n.workingDir] : []), name, ...(cmd as string[])];
      let eingabe: Buffer | undefined;
      if (op === 'exec_eingabe') {
        eingabe = await k.geheimnis();
        if (n.api_basis_ersetzen === true) eingabe = Buffer.from(eingabe.toString('utf8').split(KNOTEN_API_PLATZHALTER).join(k.apiBasis().replace(/\/+$/, '')), 'utf8');
      }
      const zeit = Math.max(1_000, Math.min(1_800_000, Number(n.zeitlimit_ms) || 30_000));
      const r = await k.docker(args, { eingabe, zeitlimitMs: zeit + 5_000 });
      // Ausgaben von exec_eingabe nicht zurueckgeben: sie koennten Teile der Eingabe enthalten.
      return op === 'exec' ? { ok: true, exitCode: r.code, stdout: r.stdout.slice(-262_144), stderr: r.stderr.slice(-65_536) } : { ok: true, exitCode: r.code };
    }
    throw new Error(`unbekannte op '${op}'`);
  } catch (e) {
    return { ok: false, fehler: e instanceof Error ? e.message.slice(0, 1000) : String(e).slice(0, 1000) };
  }
}

// ---------------------------------------------------------------------------------------------
// Terminal (Long-Poll-Relais der API: POST .../runtime-terminal/:job/ausgabe und .../eingabe)
// ---------------------------------------------------------------------------------------------
export function shellQuote(s: string): string { return "'" + s.replace(/'/g, "'\\''") + "'"; }
const begrenze = (v: unknown, min: number, max: number, std: number): number => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.max(min, Math.min(max, n)) : std;
};

/** docker exec fuer ein interaktives Terminal: PTY im Container ueber script (util-linux), sonst ohne PTY. */
export function terminalArgs(name: string, n: Record<string, unknown>): string[] {
  const cmd = Array.isArray(n.cmd) && n.cmd.length && n.cmd.every((x) => typeof x === 'string') ? n.cmd as string[] : ['/bin/sh'];
  const env = Array.isArray(n.env) ? (n.env as unknown[]).filter((x): x is string => typeof x === 'string' && /^[A-Z_][A-Z0-9_]*=/.test(x)) : [];
  const cols = begrenze(n.cols, 20, 400, 120);
  const rows = begrenze(n.rows, 8, 200, 30);
  const innen = `stty cols ${cols} rows ${rows} 2>/dev/null; exec ${cmd.map(shellQuote).join(' ')}`;
  const huelle = 'if command -v script >/dev/null 2>&1; then exec script -qfec "$1" /dev/null; else exec /bin/sh -c "$1"; fi';
  return ['exec', '-i', '-e', 'TERM=xterm-256color', ...env.flatMap((e) => ['-e', e]), ...(typeof n.workingDir === 'string' ? ['-w', n.workingDir] : []),
    name, '/bin/sh', '-c', huelle, 'synapse-terminal', innen];
}

export type TerminalProzess = Pick<ChildProcessWithoutNullStreams, 'stdin' | 'stdout' | 'stderr' | 'on' | 'kill'>;
const schlafe = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Ein Terminal-Auftrag: Ausgabe -> API (ausgabe, laufend), Eingabe <- API (Long-Poll eingabe, 25 s), Ende mit Exit-Code.
 * Groessenaenderung nach dem Start wird in v1 nicht weitergegeben (Startgroesse per stty). Nur am eigenen Container.
 */
export async function fuehreTerminalAus(api: Api, pfad: string, lease: Record<string, unknown>, n: Record<string, unknown>, docker: DockerAufruf,
  starte: (args: string[]) => TerminalProzess = (args) => spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'] })): Promise<Record<string, unknown>> {
  const name = n.name;
  if (!nameErlaubt(name)) return { ok: false, fehler: 'Containername nicht erlaubt' };
  try { await eigenerContainer(docker, name); } catch (e) { return { ok: false, fehler: e instanceof Error ? e.message : String(e) }; }
  zaehler.terminal++;
  const p = starte(terminalArgs(name, n));
  const puffer: Buffer[] = [];
  let ende = false;
  let exitCode: number | null = null;
  const fertig = new Promise<void>((r) => {
    p.on('close', (code: number | null) => { exitCode = code; ende = true; r(); });
    p.on('error', () => { ende = true; r(); });
  });
  p.stdout.on('data', (d: Buffer) => puffer.push(d));
  p.stderr.on('data', (d: Buffer) => puffer.push(d));
  p.stdin.on('error', () => undefined);
  const beende = (): void => { try { p.kill('SIGKILL'); } catch { /* weg */ } };
  const senden = (async () => {
    while (!ende || puffer.length) {
      if (!puffer.length) { await schlafe(50); continue; }
      const daten = Buffer.concat(puffer.splice(0));
      try { await api(`${pfad}/ausgabe`, { ...lease, daten_b64: daten.toString('base64') }); } catch { beende(); break; }
    }
  })();
  void (async () => {
    while (!ende) {
      let r: { eingabe?: string[]; schliessen?: boolean };
      try { r = await api<{ eingabe?: string[]; schliessen?: boolean }>(`${pfad}/eingabe`, { ...lease, warte_ms: 25_000 }); } catch { beende(); break; }
      for (const e of r.eingabe ?? []) { try { p.stdin.write(Buffer.from(e, 'base64')); } catch { /* zu */ } }
      if (r.schliessen) { try { p.stdin.end(); } catch { /* zu */ } setTimeout(beende, 3_000).unref(); break; }
    }
  })();
  await fertig;
  await senden;
  await api(`${pfad}/ausgabe`, { ...lease, ende: { exitCode } }).catch(() => undefined);
  return { ok: true, exitCode };
}

// ---------------------------------------------------------------------------------------------
// Claim-Schleife
// ---------------------------------------------------------------------------------------------
const MAX_GLEICHZEITIG = Math.max(1, Math.trunc(zahl('SYNAPSE_RUNTIME_KNOTEN_PARALLEL', 3)));

async function fuehreAus(api: Api, basis: string, bootId: string, job: Claim, k: Omit<OpKontext, 'geheimnis'>): Promise<void> {
  zaehler.auftraege++;
  const lease = { bootGeneration: bootId, claimToken: job.claimToken };
  const pfad = `${basis}/work/jobs/${encodeURIComponent(job.id)}`;
  const renew = setInterval(() => { void api(`${pfad}/renew`, { ...lease, leaseSeconds: 300 }).catch(() => undefined); }, 60_000);
  try {
    const n = await api<{ inputRef: unknown; daten: { nachricht?: Record<string, unknown> } }>(`${pfad}/nutzlast/lesen`, lease);
    if (!n.daten?.nachricht) throw new Error('Nutzlast ohne nachricht');
    if (job.kind === INSTANZ_JOB_KIND) {
      const i = n.daten.nachricht.instanz as { id?: unknown; generation?: unknown } | null;
      if (typeof i?.id !== 'string' || !Number.isSafeInteger(i.generation) ||
          !job.scope?.endsWith(':runtime-instanz:' + i.id + ':' + i.generation)) throw new Error('Instanzbindung fehlt');
    }
    const ergebnis = n.daten.nachricht.op === 'terminal'
      ? await fuehreTerminalAus(api, `${basis}/runtime-terminal/${encodeURIComponent(job.id)}`, lease, n.daten.nachricht, k.docker)
      : await fuehreOpAus(n.daten.nachricht, {
      ...k,
      bereitstellung:job.kind === INSTANZ_PROVISION_KIND && job.scope?.endsWith(':runtime-provision'),
      geheimnis: async () => {
        const g = await api<{ inhalt_b64?: string }>(`${pfad}/geheimnis`, lease);
        if (typeof g.inhalt_b64 !== 'string') throw new Error('geheimnis_fehlt');
        return Buffer.from(g.inhalt_b64, 'base64');
      },
    });
    if (ergebnis.ok === true) zaehler.fertig++; else zaehler.fehler++;
    const aus = await api<{ outputRef: unknown }>(`${pfad}/nutzlast`, { ...lease, daten: { ergebnis } });
    await api(`${pfad}/stage`, { ...lease, outputRef: aus.outputRef });
    const c = await api<{ completed?: boolean }>(`${pfad}/complete`, { ...lease, inputRef: n.inputRef });
    if (!c.completed) throw new Error('complete abgelehnt');
    // Heartbeat-Stand nach einer Aenderung gleich auffrischen.
    if (['anlegen', 'starten', 'stoppen', 'neustart', 'entfernen', 'bereitstellen'].includes(String(n.daten.nachricht.op))) void beobachte(k.docker).catch(() => undefined);
  } catch (err) {
    zaehler.fehler++;
    console.error(`[Runtime-Knoten] Auftrag ${job.id} gescheitert:`, err instanceof Error ? err.message : err);
    await api(`${pfad}/release`, lease).catch(() => undefined);
  } finally {
    clearInterval(renew);
  }
}

/**
 * Claim-Schleife fuer Runtime-Auftraege (bis SYNAPSE_RUNTIME_KNOTEN_PARALLEL gleichzeitig, Standard 3).
 * Ohne Haken (SYNAPSE_RUNTIME_KNOTEN leer): einmal eigene laufende Runtime-Container stoppen und enden.
 */
export async function runtimeknotenLoop(o: {
  api: Api; nodeId: string; bootId: string; stopped: () => boolean; sleep: (ms: number) => Promise<void>; apiBasis: () => string; docker?: DockerAufruf;
}): Promise<void> {
  const docker = o.docker ?? dockerCli;
  if (!RUNTIME_KNOTEN_AN) {
    try {
      const n = await stoppeEigeneContainer(docker);
      if (n) console.error(`[Runtime-Knoten] Haken Agenten-Runtime AUS: ${n} eigener Runtime-Container gestoppt`);
    } catch (e) { console.error('[Runtime-Knoten] Stoppen bei Haken AUS fehlgeschlagen:', e instanceof Error ? e.message : e); }
    return;
  }
  const basis = `/api/embedding-nodes/${encodeURIComponent(o.nodeId)}`;
  console.error(`[Runtime-Knoten] aktiv (Root ${RUNTIME_KNOTEN_ROOT}, hoechstens ${RUNTIME_KNOTEN_MAX_MB} MB / ${RUNTIME_KNOTEN_MAX_CPU} CPU je Container)`);
  let laufend = 0;
  let naechsteBeobachtung = 0;
  let letzterFehler = '';
  while (!o.stopped()) {
    if (Date.now() >= naechsteBeobachtung) { naechsteBeobachtung = Date.now() + 30_000; void beobachte(docker).catch(() => undefined); }
    if (laufend >= MAX_GLEICHZEITIG) { await o.sleep(200); continue; }
    try {
      const r = await o.api<{ claims?: Claim[] }>(`${basis}/work/claims`, { bootGeneration: o.bootId, limit: 1, leaseSeconds: 300, kinds: ['runtime_auftrag', INSTANZ_JOB_KIND, INSTANZ_PROVISION_KIND] });
      letzterFehler = '';
      const claims = r.claims ?? [];
      for (const j of claims.filter((x) => x.kind !== 'runtime_auftrag' && x.kind !== INSTANZ_JOB_KIND && x.kind !== INSTANZ_PROVISION_KIND)) {
        await o.api(`${basis}/work/jobs/${encodeURIComponent(j.id)}/release`, { bootGeneration: o.bootId, claimToken: j.claimToken }).catch(() => undefined);
      }
      const job = claims.find((x) => x.kind === 'runtime_auftrag' || x.kind === INSTANZ_JOB_KIND || x.kind === INSTANZ_PROVISION_KIND);
      if (!job) { await o.sleep(zahl('SYNAPSE_RUNTIME_KNOTEN_TAKT_MS', 1000)); continue; }
      laufend++;
      void fuehreAus(o.api, basis, o.bootId, job, { docker, apiBasis: o.apiBasis }).finally(() => { laufend--; });
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      // Gleicher Fehler (z. B. Schalter runtime_knoten AUS -> 503) nur einmal melden.
      if (text !== letzterFehler) console.error('[Runtime-Knoten] Claim fehlgeschlagen, neuer Versuch:', text);
      letzterFehler = text;
      await o.sleep(15_000);
    }
  }
}
