/**
 * P32-T4 Teil 2 (Entwurf a9b4aba5, ahorn C1/C2/C8 + Pruefung 5c2f5595 R1-R10, Probe C2): Runner des Blender-Dienstes (Stufe 1, Server). Je AUFTRAG ein eigener
 * Container aus dem Image synapse-blender (strengste Trennung, unabhaengig von U1/U2): --network none, Wurzel read-only, nicht-root, CapDrop ALL, no-new-privileges,
 * pids/Speicher/CPU begrenzt, KEINE Restart-Policy, KEIN Container-Log (LogConfig none: stdout ist das Ergebnis-Tar), kein docker.sock, kein Secret, kein Bind-Mount.
 * Eingabe und Ergebnis laufen als Tar ueber stdin/stdout (blender-tar.ts): putArchive/docker cp geht bei read-only Wurzel nicht (Probe C2). Der feste Einstieg ist
 * /opt/synapse/lauf.sh (docker/synapse-blender), die Kommandozeile entsteht nur aus geprueften Werten (core blender-bruecke.ts), nie aus Agententext.
 *
 * Dieser Runner kennt WEDER Datenbank-Auftraege (Status wartet/laeuft/fertig) NOCH das Ablegen als Asset (T10) NOCH die Kapazitaetsregeln (T5); er fuehrt GENAU EINEN
 * geprueften Auftrag aus und liefert die Ergebnisdateien in einem Verzeichnis, das der Aufrufer nach der Ablage mit aufraeumen() entfernt.
 * Nach einem API-Neustart raeumt raeumeBlenderAltlastenAuf() verwaiste Container dieser Instanz (Label synapse.blender=1 + synapse.blender.instanz) und offene Auftraege (C8) auf.
 *
 * Verhalten des echten docker-modem (ahorn R1/R4): demuxStream ruft nur write() auf und beendet die Ausgabestroeme NICHT, es beachtet auch keinen Rueckstau.
 * Deshalb beenden wir aus/err selbst bei end/close/error des attach-Stroms und halten den attach-Strom an, solange aus voll ist.
 */
import Docker from 'dockerode';
import { Buffer } from 'node:buffer';
import process from 'node:process';
import { setTimeout, clearTimeout } from 'node:timers';
import { PassThrough } from 'node:stream';
import type { Readable, Writable } from 'node:stream';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BLENDER_LIMITS, blenderAuftragJson, blenderBefehl, blenderThreads, type BlenderAuftrag } from '@synapse/core';
import { baueEingabeTar, leseErgebnisTar, BlenderTarFehler, type BlenderEingabeDatei, type BlenderErgebnisDatei } from './blender-tar.js';

export const BLENDER_CONTAINER_LABEL = 'synapse.blender';
/** R8: Label mit Instanzkennung; Aufraeumen trifft nur Container der eigenen Instanz (eine Test-API auf demselben Docker bricht keine fremden Auftraege ab). */
export const BLENDER_INSTANZ_LABEL = 'synapse.blender.instanz';
/** R7: Pflichtdatei im Ergebnis; fehlt sie, ist der Lauf fehlgeschlagen, auch bei Exit-Code 0. */
export const BLENDER_ERGEBNIS_JSON = 'ergebnis.json';
const MIB = 1024 * 1024;
const UID = '10001:10001';
const AUSGABE_FRIST_MS = 10_000;
const ENTFERNEN_FRIST_MS = 20_000;

/** Instanzkennung aus BLENDER_INSTANZ (Test-API setzt eine andere); nur einfache Zeichen. */
export function blenderInstanz(): string {
  const roh = String(process.env.BLENDER_INSTANZ ?? '').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 64);
  return roh || 'standard';
}

/** Minimaler Abbruch-Signal-Typ (kompatibel zu AbortSignal), damit der Runner keine globalen DOM-/Node-Typen braucht. */
export interface BlenderAbbruchSignal {
  readonly aborted: boolean;
  addEventListener(typ: 'abort', fn: () => void, opt?: { once?: boolean }): void;
  removeEventListener(typ: 'abort', fn: () => void): void;
}

export interface BlenderLaufOptionen {
  /** Image-Name inkl. Tag, z. B. synapse-blender:5.1.1 (kommt aus dem Katalog, nie vom Agenten). */
  image: string;
  docker?: Docker;
  cpus?: number;
  speicherMb?: number;
  /** Instanzkennung fuers Label (R8); Standard: blenderInstanz(). */
  instanz?: string;
  /** Uebergeordnetes Arbeitsverzeichnis fuer das Ergebnis; Standard: os.tmpdir(). */
  arbeitsVerz?: string;
  /** Zusaetzliche Obergrenze der Dateizahl der Eingabe (Standard 5000). */
  eingabeMaxDateien?: number;
  /** R10: Reserve ueber das Zeitlimit hinaus, bis container.wait() aufgegeben wird (Standard 30 s). */
  waitReserveSekunden?: number;
  signal?: BlenderAbbruchSignal;
}

export interface BlenderLaufErgebnis {
  ok: boolean;
  exitCode: number | null;
  dauer_ms: number;
  dateien: BlenderErgebnisDatei[];
  verzeichnis: string;
  /** Letzte Bytes des Blender-Logs (stderr), hoechstens BLENDER_LIMITS.stderrMaxBytes. */
  stderr: string;
  abbruch: 'zeit' | 'abbruch' | null;
  fehler: string | null;
  aufraeumen: () => Promise<void>;
}

type Strom = Awaited<ReturnType<Docker.Container['attach']>>;

function dockerStandard(): Docker { return new Docker({ socketPath: process.env.DOCKER_SOCKET || '/var/run/docker.sock' }); }

/** Container-Optionen: einziger Ort, an dem die Haertung steht (tmpfs zaehlt zum Speicherlimit, Probe C2). */
export function blenderContainerOptionen(a: BlenderAuftrag, o: Pick<BlenderLaufOptionen, 'image' | 'cpus' | 'speicherMb' | 'instanz'>): Docker.ContainerCreateOptions {
  const cpus = o.cpus ?? BLENDER_LIMITS.cpus;
  const mem = (o.speicherMb ?? BLENDER_LIMITS.speicherMb) * MIB;
  const tmpfs = (mb: number) => 'rw,size=' + mb + 'm,mode=0700,uid=10001,gid=10001,nosuid,nodev';
  return {
    name: 'synapse-blender-' + a.job_id,
    Image: o.image,
    Cmd: blenderBefehl(),
    Labels: { [BLENDER_CONTAINER_LABEL]: '1', [BLENDER_INSTANZ_LABEL]: o.instanz ?? blenderInstanz(), 'synapse.blender.auftrag': a.job_id },
    Env: ['BLENDER_THREADS=' + blenderThreads(cpus)],
    User: UID,
    Tty: false,
    OpenStdin: true,
    StdinOnce: true,
    AttachStdin: true,
    AttachStdout: true,
    AttachStderr: true,
    NetworkDisabled: true,
    HostConfig: {
      NetworkMode: 'none',
      ReadonlyRootfs: true,
      // R2: stdout ist das Ergebnis-Tar (bis 512 MB Binaerdaten); mit json-file landete es im Container-Log auf der Platte. attach bleibt auch ohne Log nutzbar.
      LogConfig: { Type: 'none', Config: {} },
      Tmpfs: {
        '/arbeit': tmpfs(Math.ceil(BLENDER_LIMITS.eingabeMaxBytes / MIB) + 8) + ',noexec',
        '/ausgabe': tmpfs(Math.ceil(BLENDER_LIMITS.ausgabeMaxBytes / MIB)) + ',noexec',
        '/tmp': tmpfs(BLENDER_LIMITS.tmpfsTmpMb),
      },
      Memory: mem,
      MemorySwap: mem,
      NanoCpus: Math.round(cpus * 1e9),
      PidsLimit: BLENDER_LIMITS.pids,
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges'],
      AutoRemove: false,
      RestartPolicy: { Name: 'no' },
      Init: true,
    },
  };
}

/** Wartet hoechstens ms auf p; danach (oder bei Ablehnung) liefert bei() den Ersatzwert. Der Timer wird immer geloescht. */
function mitFrist<T>(p: Promise<T>, ms: number, bei: () => T): Promise<T> {
  return new Promise<T>((resolve) => {
    const t = setTimeout(() => resolve(bei()), Math.max(0, ms));
    p.then((v) => { clearTimeout(t); resolve(v); }, () => { clearTimeout(t); resolve(bei()); });
  });
}

function schliesse(s: Strom | null): void {
  if (!s) return;
  try { (s as unknown as { destroy?: () => void }).destroy?.(); } catch { /* schon zu */ }
}

/**
 * Fuehrt einen geprueften Auftrag aus. dateien = Eingabebaum (aus dem Index, mit sha256) - die Hauptdatei MUSS enthalten sein.
 * Wirft nicht bei Blender-/Container-Fehlern, sondern liefert ok:false mit fehler/abbruch; wirft nur bei ungueltigen Aufrufargumenten.
 */
export async function fuehreBlenderAuftragAus(a: BlenderAuftrag, dateien: readonly BlenderEingabeDatei[], o: BlenderLaufOptionen): Promise<BlenderLaufErgebnis> {
  if (!o.image) throw new Error('blender_image_fehlt');
  if (!dateien.some((d) => d.pfad === a.file_path)) throw new Error('hauptdatei_fehlt_im_eingabebaum');
  const docker = o.docker ?? dockerStandard();
  const start = Date.now();
  const verzeichnis = await mkdtemp(path.join(o.arbeitsVerz ?? os.tmpdir(), 'blender-' + a.job_id + '-'));
  const aufraeumen = async () => { await rm(verzeichnis, { recursive: true, force: true }).catch(() => undefined); };
  const ergebnis = (teil: Partial<BlenderLaufErgebnis>): BlenderLaufErgebnis => ({
    ok: false, exitCode: null, dauer_ms: Date.now() - start, dateien: [], verzeichnis, stderr: '', abbruch: null, fehler: null, aufraeumen, ...teil,
  });
  const z = { abbruch: null as 'zeit' | 'abbruch' | null, fehlerEingabe: null as string | null, fehlerStrom: null as string | null };
  let container: Docker.Container | null = null;
  let stream: Strom | null = null;
  let eingabe: Readable | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const toeten = () => { if (container) void container.kill().catch(() => undefined); };
  const onAbort = () => { z.abbruch = z.abbruch ?? 'abbruch'; toeten(); };
  try {
    container = await docker.createContainer(blenderContainerOptionen(a, o));
    const s = await container.attach({ stream: true, stdin: true, stdout: true, stderr: true, hijack: true });
    stream = s;
    const aus = new PassThrough();
    const err = new PassThrough();
    aus.on('error', () => undefined);
    err.on('error', () => undefined);
    // R1: demuxStream beendet aus/err nicht; ohne Ende wartet leseErgebnisTar immer bis zur Frist.
    const beendeAus = () => { aus.end(); err.end(); };
    s.on('end', beendeAus);
    s.on('close', beendeAus);
    s.on('error', (e: Error) => { z.fehlerStrom = 'attach: ' + e.message; beendeAus(); });
    // R4: demuxStream ruft nur write(); kommt aus nicht nach, den attach-Strom anhalten, bis aus wieder frei ist.
    const ausSchreiber = {
      write: (c: Buffer): boolean => {
        const frei = aus.write(c);
        if (!frei) { s.pause(); aus.once('drain', () => { s.resume(); }); }
        return frei;
      },
    };
    docker.modem.demuxStream(s, ausSchreiber as unknown as Writable, err);
    let log = Buffer.alloc(0);
    err.on('data', (c: Buffer) => { log = Buffer.concat([log, c]); if (log.length > BLENDER_LIMITS.stderrMaxBytes) log = log.subarray(log.length - BLENDER_LIMITS.stderrMaxBytes); });
    // R6: scheitert das Lesen (Link, zu gross, Name), sofort beenden statt bis zum Zeitlimit weiterlaufen zu lassen.
    const lesen = leseErgebnisTar(aus, path.join(verzeichnis, 'ausgabe'), { maxBytes: BLENDER_LIMITS.ausgabeMaxBytes, maxDateien: BLENDER_LIMITS.ausgabeMaxDateien })
      .then((d) => ({ d, e: null as Error | null }), (e: Error) => { toeten(); schliesse(s); return { d: [] as BlenderErgebnisDatei[], e }; });
    await container.start();
    timer = setTimeout(() => { z.abbruch = z.abbruch ?? 'zeit'; toeten(); }, a.sekunden * 1000);
    if (o.signal) { if (o.signal.aborted) onAbort(); else o.signal.addEventListener('abort', onAbort, { once: true }); }
    const tarEingabe = baueEingabeTar(dateien, blenderAuftragJson(a), { maxBytes: BLENDER_LIMITS.eingabeMaxBytes, maxDateien: o.eingabeMaxDateien ?? 5000, signal: o.signal });
    eingabe = tarEingabe;
    tarEingabe.on('error', (e: Error) => { z.fehlerEingabe = e instanceof BlenderTarFehler ? e.code + ': ' + e.message : e.message; toeten(); });
    tarEingabe.pipe(s);
    // R10: container.wait() nie unbegrenzt (Docker antwortet nach kill u. U. nicht): Zeitlimit + Reserve.
    const reserveMs = (o.waitReserveSekunden ?? 30) * 1000;
    const ende = await mitFrist(
      container.wait().then((r: { StatusCode?: number }) => ({ StatusCode: typeof r.StatusCode === 'number' ? r.StatusCode : -1, zeit: false }), () => ({ StatusCode: -1, zeit: false })),
      a.sekunden * 1000 + reserveMs,
      () => ({ StatusCode: -1, zeit: true }),
    );
    if (timer) { clearTimeout(timer); timer = null; }
    if (ende.zeit) { z.abbruch = z.abbruch ?? 'zeit'; toeten(); }
    const gelesen = await mitFrist(lesen, AUSGABE_FRIST_MS, () => ({ d: [] as BlenderErgebnisDatei[], e: new Error('ausgabe_zeitueberschreitung') as Error | null }));
    try { s.end(); } catch { /* Strom schon zu */ }
    const exitCode = ende.zeit ? null : ende.StatusCode;
    const hatJson = gelesen.d.some((d) => d.pfad === BLENDER_ERGEBNIS_JSON);
    const fehler = z.fehlerEingabe ? 'eingabe: ' + z.fehlerEingabe
      : gelesen.e ? 'ergebnis: ' + gelesen.e.message
        : z.abbruch ? 'abgebrochen: ' + z.abbruch
          : exitCode !== 0 ? 'blender_exit_' + String(exitCode)
            : z.fehlerStrom ? z.fehlerStrom
              : !hatJson ? 'ergebnis_json_fehlt' : null;
    return ergebnis({
      ok: fehler === null, exitCode, dauer_ms: Date.now() - start, dateien: gelesen.d, stderr: log.toString('utf8'), abbruch: z.abbruch, fehler,
    });
  } catch (e) {
    return ergebnis({ fehler: 'container: ' + (e as Error).message, abbruch: z.abbruch });
  } finally {
    if (timer) clearTimeout(timer);
    if (o.signal) o.signal.removeEventListener('abort', onAbort);
    // R5: Eingabe und Quellen (Share-Dateien) schliessen, auch bei Zeitlimit, Abbruch und Fehler.
    if (eingabe && !eingabe.destroyed) eingabe.destroy();
    schliesse(stream);
    if (container) {
      const c = container;
      await mitFrist(c.remove({ force: true, v: true }).then(() => true, () => false), ENTFERNEN_FRIST_MS, () => false);
    }
  }
}

/** A3 (ahorn): ein beim Neustart abgebrochener Auftrag; seine Ergebnisordner-Dateien OHNE Datensatz (behalte = Pfade MIT Datensatz) sind verwaist und muessen ueber den Asset-Loeschweg weg. */
export interface BlenderVerwaisterAuftrag { auftrag_id: string; project: string; praefix: string; behalte: string[]; }

/** Minimale DB-Schnittstelle (Pool/Client) fuer die Aufraeumarbeit nach einem Neustart. */
export interface BlenderLaufDb { query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }>; }

/**
 * C8 (ahorn): Nach einem API-Neustart (a) alle Container DIESER Instanz (Label synapse.blender=1 und synapse.blender.instanz=<instanz>, R8) entfernen,
 * (b) T7c1 (ahorn A3): Auftraege in 'laeuft' (der Lauf starb mit der API) als fehler/abgebrochen_neustart markieren und im Ergebnis (unterbrochen) nennen, damit der Ausloeser eine Meldung bekommt; Auftraege in 'wartet'
 * BLEIBEN (aufnehmen() startet sie, aeltere als maxAlterMin als zu_alt). Die DB gehoert der Instanz, eine Test-API nutzt synapse_test.
 * Aufruf einmal beim Start des Dienstes; wiederholbar. Liefert die Zahlen fuer das Debug des Schalters.
 */
export async function raeumeBlenderAltlastenAuf(
  db: BlenderLaufDb | null, docker: Docker = dockerStandard(), instanz: string = blenderInstanz(),
  o: { loescheVerwaiste?: (v: BlenderVerwaisterAuftrag) => Promise<number>; /** ISO-Zeit des API-Starts: nur Auftraege/Container, die bis dahin entstanden sind, werden aufgeraeumt (Z2). */ vor?: string } = {},
): Promise<{ container: number; auftraege: number; verwaiste: BlenderVerwaisterAuftrag[]; fehler: string[]; unterbrochen: Array<{ auftrag_id: string; project: string; agent: string | null; identity_id: string | null; account_id: string | null; operation: string | null }> }> {
  const unterbrochen: Array<{ auftrag_id: string; project: string; agent: string | null; identity_id: string | null; account_id: string | null; operation: string | null }> = [];
  const verwaiste: BlenderVerwaisterAuftrag[] = [];
  const fehler: string[] = [];
  let container = 0;
  try {
    const liste = await docker.listContainers({ all: true, filters: { label: [BLENDER_CONTAINER_LABEL + '=1', BLENDER_INSTANZ_LABEL + '=' + instanz] } });
    const vorMs = o.vor ? Date.parse(o.vor) : NaN;
    for (const c of liste) {
      if (Number.isFinite(vorMs) && typeof c.Created === 'number' && c.Created * 1000 > vorMs) continue;
      try { await docker.getContainer(c.Id).remove({ force: true, v: true }); container++; } catch (e) { fehler.push('container ' + c.Id.slice(0, 12) + ': ' + (e as Error).message); }
    }
  } catch (e) { fehler.push('docker: ' + (e as Error).message); }
  let auftraege = 0;
  if (db) {
    try {
      const r = await db.query("UPDATE blender_auftraege SET status='fehler', fehler_code='abgebrochen_neustart', fehler_text='API-Neustart: der Lauf wurde unterbrochen', beendet_at=clock_timestamp() WHERE status='laeuft' AND ($1::timestamptz IS NULL OR erstellt_at <= $1::timestamptz) RETURNING id::text AS id, project, ausloeser_agent, ausloeser_identity_id::text AS ausloeser_identity_id, ausloeser_account, operation", [o.vor ?? null]);
      auftraege = r.rows.length;
      for (const x of r.rows) unterbrochen.push({ auftrag_id: String(x.id), project: String(x.project), agent: x.ausloeser_agent == null ? null : String(x.ausloeser_agent), identity_id: x.ausloeser_identity_id == null ? null : String(x.ausloeser_identity_id), account_id: x.ausloeser_account == null ? null : String(x.ausloeser_account), operation: x.operation == null ? null : String(x.operation) });
      if (r.rows.length > 0) {
        const ids = r.rows.map((x) => String(x.id));
        const mit = await db.query('SELECT auftrag_id::text AS id, pfad FROM blender_ergebnisse WHERE auftrag_id = ANY($1::uuid[])', [ids]);
        for (const x of r.rows) {
          const id = String(x.id);
          verwaiste.push({ auftrag_id: id, project: String(x.project), praefix: 'assets/_blender/' + id.toLowerCase() + '/', behalte: mit.rows.filter((m) => String(m.id) === id).map((m) => String(m.pfad)) });
        }
        // A3: der Absturz kann zwischen Ablage der Datei und Datensatz passiert sein; B3 greift nur, solange der Auftrag laeuft. Die Dateien ohne Datensatz entfernt der Aufrufer ueber den Asset-Weg.
        if (o.loescheVerwaiste) for (const v of verwaiste) { try { await o.loescheVerwaiste(v); } catch (e) { fehler.push('verwaist ' + v.auftrag_id.slice(0, 8) + ': ' + (e as Error).message); } }
      }
    } catch (e) { fehler.push('db: ' + (e as Error).message); }
  }
  return { container, auftraege, verwaiste, fehler, unterbrochen };
}
