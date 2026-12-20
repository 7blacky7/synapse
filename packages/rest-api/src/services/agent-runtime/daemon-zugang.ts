/**
 * P22-T5 (W2b): Runtime-Daemon-Zugang ausstellen/widerrufen (Vertrag thought 462ccb13).
 *
 * WIE LOKAL: Der PC-Daemon liest seinen Zugang (synapse_api_url + synapse_api_token) aus ~/.synapse/file-watcher/config.json,
 *   die der Tray nach der TOTP-Anmeldung schreibt. Im Runtime-Container gibt es keinen Tray; deshalb schreibt die API dieselben
 *   Felder in dieselbe Datei im Container (/root/.synapse/file-watcher/config.json, Bind <root>/home, persistent), Rechte 0600,
 *   fremde Felder bleiben. Der Daemon braucht so keinen neuen API-Client.
 * GEHEIMNIS: Der Klartext geht NUR ueber stdin von docker exec in den Container (nie argv, Log, Antwort, Status, Modellkontext).
 * BINDUNG wie Tray: daemon_restore_host_bindings token_hash -> Container-Hostname (container_name, docker --hostname, T4).
 * REIHENFOLGE: Token ausstellen -> in den Container schreiben -> binden (alter Token faellt in derselben Transaktion weg).
 *   Scheitert das Schreiben, wird der neue Token verworfen und der alte Zugang bleibt unveraendert wirksam.
 * Nur der User (Routen hinter guardInteractiveRuntimeRequest). Ausstellen nur bei Produkt-Schalter hauptagent EIN;
 * Widerrufen geht immer.
 */
import Docker from 'dockerode';
import { createHash } from 'node:crypto';
import {
  getPool, leseHauptagentSchalter, runtimeDaemonScope, bindeRuntimeDaemonZugang, widerrufeRuntimeDaemonZugang, runtimeDaemonZugangStatus,
  verwerfeRuntimeDaemonToken, ProfilVerwaltungFehler, type RuntimeDaemonZugangStatus,
  RuntimeInstanzFehler, pruefeRuntimeInstanz, pruefeRuntimeInstanzWorkZiel, runtimeInstanzDaemonScope,
} from '@synapse/core';
import { issueServiceToken, SERVICE_TOKEN_TTL_MS } from '../auth.js';
import { LokalDockerZugriff, runtimeZugriff, KNOTEN_API_PLATZHALTER, type RuntimeContainerZugriff } from './container-zugriff.js';
import { CLI_CONTAINER_NAME } from './runtime-container-spez.js';
import { runtimeAuftrag } from '../runtime-knoten-vermittler.js';

/** Datei im Container, die der Daemon (config.ts loadConfig/leseApiZugang) liest. */
export const RUNTIME_DAEMON_CONFIG_PFAD = '/root/.synapse/file-watcher/config.json';

/**
 * P29-T3 (Pilot-Befund df0489e4): Im gemeinsamen CLI-Container laufen zwei Runtime-Daemons mit JE EIGENEM Token (Scope je Runtime) -
 * jeder liest sein config.json aus /root/.synapse/file-watcher/<runtime>/ (Env SYNAPSE_DAEMON_CONFIG_DIR, runtime-multi.ts).
 * Sonst ueberschreibt der zweite Zugang den ersten. Alle anderen Container: Pfad unveraendert.
 */
export function runtimeDaemonConfigPfad(containerName: string, runtime?: string): string {
  if (runtime && containerName === CLI_CONTAINER_NAME && /^[a-z]{2,16}$/.test(runtime)) return '/root/.synapse/file-watcher/' + runtime + '/config.json';
  return RUNTIME_DAEMON_CONFIG_PFAD;
}

/** Adresse der API aus Sicht des Containers (proxynet, wie claude-driver SYNAPSE_HAUPTAGENT_MCP_URL). */
export function runtimeDaemonApiUrl(): string {
  return (process.env.SYNAPSE_RUNTIME_DAEMON_API_URL || 'http://synapse-api:3456').replace(/\/+$/, '');
}

/**
 * Mischt die Felder von stdin in config.json (null loescht ein Feld). Kaputte/fremdartige Datei -> Exit 3, nichts geschrieben,
 * damit kein Fremdfeld (z. B. eines spaeteren Startprofils) verloren geht.
 */
export const CONFIG_SCHREIB_SKRIPT = [
  "const fs=require('fs'),path=require('path'),p=process.argv[1];let e='';",
  "process.stdin.on('data',d=>{e+=d;}).on('end',()=>{",
  "const n=JSON.parse(e);let c={};",
  "if(fs.existsSync(p)){try{c=JSON.parse(fs.readFileSync(p,'utf8'));}catch{process.exit(3);}if(!c||typeof c!=='object'||Array.isArray(c))process.exit(3);}",
  "for(const [k,v] of Object.entries(n)){if(v===null)delete c[k];else c[k]=v;}",
  "fs.mkdirSync(path.dirname(p),{recursive:true,mode:0o700});const t=p+'.tmp';",
  "fs.writeFileSync(t,JSON.stringify(c,null,2),{mode:0o600});fs.chmodSync(t,0o600);fs.renameSync(t,p);});",
].join('');

export type ContainerSchreiber = (containerName: string, felder: Record<string, string | null>) => Promise<void>;
export type ContainerPruefer = (containerName: string) => Promise<boolean>;

// P24-T23 (2a): Container-Zugriff ueber RuntimeContainerZugriff (lokal = bisheriger Docker der API, Verhalten gleich).
let zugriffLokal: RuntimeContainerZugriff | null = null;
function lokalerZugriff(): RuntimeContainerZugriff {
  if (!zugriffLokal) zugriffLokal = new LokalDockerZugriff(new Docker({ socketPath: process.env.DOCKER_SOCKET || '/var/run/docker.sock' }));
  return zugriffLokal;
}

/** P24-T23: Zugriff der Runtime (Driver-Registry; lokal = Bestand, Knoten = work_jobs). Ohne Anmeldung lokal. */
function zugriffFuer(runtime: string): RuntimeContainerZugriff { return runtimeZugriff(runtime) ?? lokalerZugriff(); }
async function artVon(z: RuntimeContainerZugriff): Promise<string> { return (await z.aufloesen?.()) ?? z.art; }

async function containerLaeuftDocker(containerName: string, runtime?: string): Promise<boolean> {
  try { return (await (runtime ? zugriffFuer(runtime) : lokalerZugriff()).inspiziere(containerName)).State?.Running === true; } catch { return false; }
}

/** Muster artefakt-tool schreibeContainerDatei: direktes Cmd, Inhalt nur ueber stdin. */
async function schreibeConfigDocker(containerName: string, felder: Record<string, string | null>, runtime?: string): Promise<void> {
  const z = runtime ? zugriffFuer(runtime) : lokalerZugriff();
  const info = await z.execMitEingabe(containerName, {
    cmd: ['node', '-e', CONFIG_SCHREIB_SKRIPT, runtimeDaemonConfigPfad(containerName, runtime)],
    eingabe: Buffer.from(JSON.stringify(felder), 'utf8'),
    demux: true,
    // P24-T23: der Knoten setzt seine eigene API-Adresse (LAN/Tunnel laut Tray) fuer den Platzhalter ein.
    apiBasisErsetzen: (await artVon(z)) === 'knoten',
  });
  // Kein stderr-Text in den Fehler: er koennte Teile der Eingabe enthalten.
  if (info.exitCode !== 0) throw new ProfilVerwaltungFehler(info.exitCode === 3 ? 'container_config_unlesbar' : 'container_config_nicht_geschrieben', { exit: info.exitCode });
}

export interface DaemonZugangDeps {
  schreibe?: ContainerSchreiber;
  laeuft?: ContainerPruefer;
  ausstellen?: (scope: string, label: string) => Promise<{ token: string }>;
}

const USER = { art: 'user' } as const;

async function containerName(runtime: string): Promise<string> {
  const r = await getPool().query<{ container_name: string }>('SELECT container_name FROM agent_runtime_instances WHERE runtime=$1', [runtime]);
  if (!r.rows[0]) throw new ProfilVerwaltungFehler('runtime_unbekannt');
  return r.rows[0].container_name;
}

export async function leseRuntimeDaemonZugang(runtime: string): Promise<RuntimeDaemonZugangStatus> {
  return runtimeDaemonZugangStatus(runtime);
}

export async function stelleRuntimeDaemonZugangAus(runtime: string, grund: unknown, deps: DaemonZugangDeps = {}): Promise<RuntimeDaemonZugangStatus> {
  const schalter = await leseHauptagentSchalter();
  if (!schalter.aktiv) throw new ProfilVerwaltungFehler('funktion_aus', { funktion: 'hauptagent', quelle: schalter.quelle });
  const scope = runtimeDaemonScope(runtime);
  if (typeof grund !== 'string' || grund.trim().length < 5) throw new ProfilVerwaltungFehler('grund_fehlt');
  const name = await containerName(runtime);
  if (!(await (deps.laeuft ?? ((n: string) => containerLaeuftDocker(n, runtime)))(name))) throw new ProfilVerwaltungFehler('container_nicht_bereit', { container: name });
  const neu = await (deps.ausstellen ?? ((s, l) => issueServiceToken(s, l, SERVICE_TOKEN_TTL_MS)))(scope, 'runtime-daemon ' + runtime);
  const hash = createHash('sha256').update(neu.token).digest('hex');
  try {
    // P24-T23: Knoten-Runtime -> Platzhalter, den der Knoten durch seine API-Adresse ersetzt (der Container erreicht synapse-api:3456 nicht).
    const url = !deps.schreibe && (await artVon(zugriffFuer(runtime))) === 'knoten' ? KNOTEN_API_PLATZHALTER : runtimeDaemonApiUrl();
    await (deps.schreibe ?? ((n: string, f: Record<string, string | null>) => schreibeConfigDocker(n, f, runtime)))(name, { synapse_api_url: url, synapse_api_token: neu.token });
    return await bindeRuntimeDaemonZugang(USER, { runtime, token_hash: hash, grund });
  } catch (err) {
    await verwerfeRuntimeDaemonToken(runtime, hash).catch(() => undefined);
    throw err;
  }
}

/** Schreibt den Container-Zugang ausschließlich in den authentifizierten Besitzer-Container. */
export async function stelleRuntimeInstanzDaemonZugangAus(id:string,generation:number,runtime:'claude'|'codex',konto:string): Promise<void> {
  const ziel={id,generation,konto,recht:'steuern' as const};
  const pool=getPool();
  const i=await pruefeRuntimeInstanz(konto,'steuern',ziel);
  if (!i || i.besitzer!==konto || i.container_name!==CLI_CONTAINER_NAME) throw new RuntimeInstanzFehler('instanz_unbekannt');
  const bound=await pruefeRuntimeInstanzWorkZiel(ziel,pool);
  if (!bound) throw new RuntimeInstanzFehler('instanz_unbekannt');
  const db=await pool.connect();
  const lock='runtime-instanz-zugang:'+id+':'+runtime;
  try {
    await db.query('SELECT pg_advisory_lock(hashtext($1))',[lock]);
    const standard=await db.query(`SELECT 1 FROM agent_runtime_instances
      WHERE ort='knoten' AND knoten_id=$1 AND container_name=$2`,[bound.knoten_id,bound.container_name]);
    if (standard.rows.length) throw new RuntimeInstanzFehler('runtime_instanz_ist_standard');
    const alt=(await db.query<{token_hash:string;generation:number;scope:string;gueltig:boolean}>(`SELECT z.token_hash,z.generation,t.scope,
      (t.expires_at IS NULL OR t.expires_at>statement_timestamp()) AS gueltig FROM runtime_instanz_daemon_zugaenge z
      JOIN auth_tokens t ON t.token_hash=z.token_hash WHERE z.instanz_id=$1 AND z.runtime=$2`,[id,runtime])).rows[0];
    const scope=runtimeInstanzDaemonScope(runtime,bound.id,bound.generation,bound.knoten_id);
    const pruefeCli=async () => {
      const probe = await runtimeAuftrag({nodeId:bound.knoten_id,runtime,instanz:ziel,
        nachricht:{op:'cli_status',name:i.container_name}}).catch(()=>null);
      const stand = probe?.stand === 'bereit' || probe?.stand === 'nicht_angemeldet' ? probe.stand : 'fehler';
      await db.query(`UPDATE runtime_container_instanzen SET
        clis=jsonb_set(clis,ARRAY[$4::text],to_jsonb($5::text)), geaendert_am=clock_timestamp()
        WHERE id=$1 AND generation=$2 AND besitzer=$3 AND docker_id=$6`,[id,generation,konto,runtime,stand,bound.docker_id]).catch(()=>undefined);
    };
    if (alt?.generation===generation && alt.scope===scope && alt.gueltig) { await pruefeCli(); return; }
    const neu=await issueServiceToken(scope,'runtime-instanz '+id+' '+runtime,SERVICE_TOKEN_TTL_MS,undefined,konto);
    const hash=createHash('sha256').update(neu.token).digest('hex');
    try {
      const r=await runtimeAuftrag({nodeId:bound.knoten_id,runtime,instanz:ziel,
        nachricht:{op:'daemon_zugang',name:i.container_name,script:CONFIG_SCHREIB_SKRIPT},
        geheimnis:Buffer.from(JSON.stringify({synapse_api_url:KNOTEN_API_PLATZHALTER,synapse_api_token:neu.token}))});
      if (r.ok!==true) throw new RuntimeInstanzFehler('container_config_nicht_geschrieben');
      const eingefuegt=await db.query(`INSERT INTO runtime_instanz_daemon_zugaenge (instanz_id,generation,runtime,token_hash)
          SELECT id,generation,$3,$4 FROM runtime_container_instanzen WHERE id=$1 AND generation=$2 AND besitzer=$5 AND docker_id=$6
          ON CONFLICT (instanz_id,runtime) DO UPDATE SET generation=EXCLUDED.generation,token_hash=EXCLUDED.token_hash,zuletzt_gesehen=NULL
          RETURNING instanz_id`,[id,generation,runtime,hash,konto,bound.docker_id]);
      if (!eingefuegt.rows.length) throw new RuntimeInstanzFehler('instanz_unbekannt');
      if (alt) await db.query("DELETE FROM auth_tokens WHERE token_hash=$1 AND kind='service'",[alt.token_hash]).catch(()=>undefined);
      // Fehlende oder mehrdeutige Login-Antwort macht die CLI nicht zu einem Kandidaten.
      await pruefeCli();
    } catch (error) {
      await db.query("DELETE FROM auth_tokens WHERE token_hash=$1 AND kind='service' AND scope=$2",[hash,scope]).catch(()=>undefined);
      throw error;
    }
  } finally {
    await db.query('SELECT pg_advisory_unlock(hashtext($1))',[lock]).catch(()=>undefined);
    db.release();
  }
}

/** Widerruf wirkt in PG sofort; das Entfernen aus der Container-Datei ist Nachpflege und darf scheitern (container_bereinigt). */
export async function widerrufeRuntimeDaemonZugangKomplett(runtime: string, grund: unknown, deps: DaemonZugangDeps = {}): Promise<RuntimeDaemonZugangStatus & { container_bereinigt: boolean }> {
  const status = await widerrufeRuntimeDaemonZugang(USER, { runtime, grund });
  let bereinigt = false;
  try {
    const name = await containerName(runtime);
    if (await (deps.laeuft ?? ((n: string) => containerLaeuftDocker(n, runtime)))(name)) {
      await (deps.schreibe ?? ((n: string, f: Record<string, string | null>) => schreibeConfigDocker(n, f, runtime)))(name, { synapse_api_token: null });
      bereinigt = true;
    }
  } catch { /* Token ist in PG bereits ungueltig */ }
  return { ...status, container_bereinigt: bereinigt };
}
