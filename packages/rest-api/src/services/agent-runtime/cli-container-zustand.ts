/**
 * P29-T12: Zustand des gemeinsamen CLI-Containers (synapse-runtime-cli) fuer GET /api/projects/:name/cli-container-zustand. NUR LESEND:
 * kein Anlegen, kein Pull, kein Build. Container-Stand aus den Runtime-Staenden (claude/codex mit diesem Containernamen), sonst direkt
 * am Docker des Zielhosts; Image per inspect am Zielhost (404 = bestaetigt fehlend, jeder andere Fehler = unbekannt).
 * Die agy-Bereitschaft kommt aus core leseAgyContainerZustand (DIESELBE Quelle wie spawn-optionen). Keine Pfade, Tokens oder Anmeldedaten.
 */
import { CLI_CONTAINER_STANDARD, baueAgyStatusBefehl, leseCliKontingentSchalter, leseModKontingent } from '@synapse/core';
import { ermittleKontingent } from './cli-kontingent-probe.js';
import { ermittleAgyModelle } from './cli-agy-modelle.js';
import { getAgentRuntimeManager } from './manager.js';
import { runtimeZugriff } from './container-zugriff.js';
import { leseRuntimeOrt } from './knoten-zugriff.js';
import { bewerteCliContainer, bewerteAgyAnmeldung, agyCacheNutzen, waehleCliImageName, type AgyAnmeldung, type CliAnmeldung, type CliContainerStatus, type ImageZustand } from './cli-container-bewertung.js';

// P29-T15: Statusprobe von Antigravity im gemeinsamen Container. Nur lesend (agy login --status, Exitcode), gleiche HOME-Umgebung wie das Login-Terminal
// (claude-Runtime-Terminal), Ergebnis zwischengespeichert (AGY_CACHE_MS, mit Zeitstempel), damit der 15-s-Takt der Web-UI nicht jedes Mal einen exec ausloest;
// 'Erneut pruefen' (neu: true) liest live.
let agyCache: { zeit: number; wert: AgyAnmeldung } | null = null;
let agyLaeuft: Promise<AgyAnmeldung> | null = null;
/** P29-T30 (C2): gespeicherter Stand der agy-Anmeldeprobe nur LESEN (keine Probe) fuer die Anbieterzeile Antigravity unter /api/anbindungen/modelle. */
export function leseAgyAnmeldungStand(): { agy_anmeldung: AgyAnmeldung; agy_anmeldung_geprueft_am: string } | null {
  return agyCache ? { agy_anmeldung: agyCache.wert, agy_anmeldung_geprueft_am: new Date(agyCache.zeit).toISOString() } : null;
}

/**
 * Eine Probe fuer alle gleichzeitigen Aufrufe (h1, ahorn). Wirft nie: Fehler/Zeitlimit = 'unbekannt'. Env-Liste bewusst leer: docker exec erbt das
 * Container-Env, der Befehl reduziert es auf dieselbe Whitelist wie der Spawn-Check des Daemons (core agy-status.ts).
 */
function probeAgy(zugriff: { execCapture(name: string, command: string[], env: string[], timeoutMs: number): Promise<{ exitCode?: number | null; stderr?: string }> }): Promise<AgyAnmeldung> {
  if (!agyLaeuft) {
    agyLaeuft = zugriff.execCapture(CLI_CONTAINER_STANDARD, baueAgyStatusBefehl(), [], 10_000)
      .then((r): AgyAnmeldung => bewerteAgyAnmeldung({ exitCode: r.exitCode ?? null, stderr: r.stderr }, true), (): AgyAnmeldung => 'unbekannt')
      .finally(() => { agyLaeuft = null; });
  }
  return agyLaeuft;
}

/** Liest die Anmeldung des lokalen gemeinsamen Containers für einen anstehenden Wechsel. */
export async function pruefeAgyAnmeldungFuerAbo(): Promise<AgyAnmeldung> {
  const zugriff = runtimeZugriff('claude');
  const ort = await leseRuntimeOrt('claude');
  if (!zugriff || !ort || ort.ort === 'knoten') return 'unbekannt';
  await zugriff.aufloesen?.();
  if (zugriff.art !== 'lokal') return 'unbekannt';
  return probeAgy(zugriff);
}

const STATI: readonly CliContainerStatus[] = ['not_created', 'created', 'running', 'stopped', 'error'];
const stand = (s: unknown): CliContainerStatus => (STATI as readonly string[]).includes(String(s)) ? s as CliContainerStatus : 'unbekannt';
const dockerStand = (s: unknown): CliContainerStatus =>
  s === 'running' || s === 'restarting' ? 'running' : s === 'created' ? 'created' : s === 'exited' || s === 'paused' || s === 'dead' ? 'stopped' : 'unbekannt';
const nichtGefunden = (e: unknown): boolean => (e as { statusCode?: number } | null)?.statusCode === 404;

interface DockerKurz {
  getContainer(name: string): { inspect(): Promise<{ State?: { Status?: string } }> };
  getImage(name: string): { inspect(): Promise<unknown> };
}

export interface CliContainerBasis {
  schalter: { an: boolean; quelle: string | null };
  agy: { bereit: boolean | null; grund: string | null; letzte_pruefung: { stand: string; zeit: string } | null };
}

export async function ermittleCliContainerZustand(basis: CliContainerBasis, opt: { neu?: boolean; project?: string } = {}) {
  const statuses = await getAgentRuntimeManager().listStatuses().catch(() => []);
  const eigene = statuses.filter((s) => s.container?.name === CLI_CONTAINER_STANDARD);
  const zugriff = runtimeZugriff('claude');
  await zugriff?.aufloesen?.().catch(() => undefined);
  const ort = await leseRuntimeOrt('claude').catch(() => null);
  const knoten = ort?.ort === 'knoten';
  const docker = (knoten ? null : zugriff?.lokalerDocker() ?? null) as DockerKurz | null;

  let quelle: 'status' | 'docker' | 'keine' = 'keine';
  let container: { status: CliContainerStatus; grund: string | null } = { status: 'unbekannt', grund: knoten ? 'zielhost_knoten' : 'runtime_nur_lokal' };
  if (eigene[0]) { container = { status: stand(eigene[0].container.status), grund: null }; quelle = 'status'; }
  else if (docker) {
    quelle = 'docker';
    try { container = { status: dockerStand((await docker.getContainer(CLI_CONTAINER_STANDARD).inspect()).State?.Status), grund: null }; }
    catch (e) { container = nichtGefunden(e) ? { status: 'not_created', grund: null } : { status: 'unbekannt', grund: 'docker_nicht_erreichbar' }; }
  }

  // M2: nur das fuer den gemeinsamen Container KONFIGURIERTE Image (Runtime-Konfiguration mit Containername synapse-runtime-cli), nie das eines Einzelcontainers.
  const imageName = waehleCliImageName(statuses, CLI_CONTAINER_STANDARD);
  let image: { name: string | null; zustand: ImageZustand; grund: string | null };
  if (container.status === 'created' || container.status === 'running' || container.status === 'stopped') image = { name: imageName, zustand: 'vorhanden', grund: 'container_vorhanden' };
  else if (!imageName) image = { name: null, zustand: 'unbekannt', grund: 'image_unbekannt' };
  else if (!docker) image = { name: imageName, zustand: 'unbekannt', grund: knoten ? 'zielhost_knoten' : 'runtime_nur_lokal' };
  else {
    try { await docker.getImage(imageName).inspect(); image = { name: imageName, zustand: 'vorhanden', grund: null }; }
    catch (e) { image = nichtGefunden(e) ? { name: imageName, zustand: 'fehlt', grund: null } : { name: imageName, zustand: 'unbekannt', grund: 'docker_nicht_erreichbar' }; }
  }

  const clis = eigene.map((s) => ({
    runtime: String(s.runtime),
    installiert: typeof s.installed === 'boolean' ? s.installed : null,
    angemeldet: (s.authentication?.status === 'authenticated' ? 'ja' : s.authentication?.status === 'not_authenticated' ? 'nein' : 'unbekannt') as CliAnmeldung,
  }));
  let agyAnm: AgyAnmeldung = 'unbekannt';
  // A1 (ahorn): bei ausgeschaltetem Schalter cli_container_gemeinsam kein exec, Ergebnis 'unbekannt'.
  if (container.status === 'running' && !knoten && zugriff && basis.schalter.an) {
    if (agyCache && agyCacheNutzen(agyCache.zeit, Date.now(), opt.neu === true, agyCache.wert)) agyAnm = agyCache.wert;
    else {
      try {
        agyAnm = await probeAgy(zugriff);
      } catch { agyAnm = 'unbekannt'; /* Docker/Zeitlimit: nicht geprueft, nie ein Fehler fuer die Route */ }
      agyCache = { zeit: Date.now(), wert: agyAnm };
    }
  }
  const agyZeit = container.status === 'running' && basis.schalter.an && agyCache ? new Date(agyCache.zeit).toISOString() : null;
  // P29-T17: Kontingent je CLI (Schalter cli_kontingent_anzeige, Standard AUS = keine Probe).
  const kontSchalter = await leseCliKontingentSchalter(opt.project ?? null);
  const kontingent = await ermittleKontingent({ schalter: kontSchalter, containerLaeuft: container.status === 'running' && !knoten, zugriff: zugriff ?? null, neu: opt.neu === true, leseClaude: () => leseModKontingent('claude') });
  // P29-T27: Modellliste von Antigravity ('agy models'), nur lesend und nur zur Anzeige; gleicher Schalter wie die Kontingent-Probe.
  const agyModelle = await ermittleAgyModelle({ schalter: kontSchalter, containerLaeuft: container.status === 'running' && !knoten, zugriff: zugriff ?? null, neu: opt.neu === true });
  const b = bewerteCliContainer({ schalter: basis.schalter, container, image, clis });
  return {
    success: true, name: CLI_CONTAINER_STANDARD, schalter: basis.schalter, container, image, clis, agy: basis.agy,
    zustand: b.zustand, aktionen: b.aktionen, hinweis: b.hinweis, agy_anmeldung: agyAnm, agy_anmeldung_geprueft_am: agyZeit, kontingent, agy_modelle: agyModelle,
    debug: { container_quelle: quelle, laufende_status_eintraege: eigene.length, projekt: opt.project ?? null },
  };
}
