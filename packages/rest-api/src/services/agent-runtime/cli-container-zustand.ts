/**
 * P29-T12: Zustand des gemeinsamen CLI-Containers (synapse-runtime-cli) fuer GET /api/projects/:name/cli-container-zustand. NUR LESEND:
 * kein Anlegen, kein Pull, kein Build. Container-Stand aus den Runtime-Staenden (claude/codex mit diesem Containernamen), sonst direkt
 * am Docker des Zielhosts; Image per inspect am Zielhost (404 = bestaetigt fehlend, jeder andere Fehler = unbekannt).
 * Die agy-Bereitschaft kommt aus core leseAgyContainerZustand (DIESELBE Quelle wie spawn-optionen). Keine Pfade, Tokens oder Anmeldedaten.
 */
import { CLI_CONTAINER_STANDARD } from '@synapse/core';
import { getAgentRuntimeManager } from './manager.js';
import { runtimeZugriff } from './container-zugriff.js';
import { leseRuntimeOrt } from './knoten-zugriff.js';
import { bewerteCliContainer, waehleCliImageName, type CliAnmeldung, type CliContainerStatus, type ImageZustand } from './cli-container-bewertung.js';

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

export async function ermittleCliContainerZustand(basis: CliContainerBasis) {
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
  const b = bewerteCliContainer({ schalter: basis.schalter, container, image, clis });
  return {
    success: true, name: CLI_CONTAINER_STANDARD, schalter: basis.schalter, container, image, clis, agy: basis.agy,
    zustand: b.zustand, aktionen: b.aktionen, hinweis: b.hinweis,
    debug: { container_quelle: quelle, laufende_status_eintraege: eigene.length },
  };
}
