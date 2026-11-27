/**
 * P24-T17 (User 26.11.2026): Pruefknoten - dieser Knoten fuehrt Pruefauftraege (work_jobs kind 'pruefjob', capability
 * 'pruefcontainer') in seinem LOKALEN Pruefcontainer aus. Alles laeuft ueber die API dieses Agenten (apiFetch mit der
 * vorhandenen URL-Kette: LAN bevorzugt laut Tray, sonst Tunnel); der Server steuert diesen Rechner nie direkt.
 *
 * ABLAUF je Auftrag: POST .../work/claims -> POST .../work/jobs/:id/nutzlast/lesen (Nachricht) -> JSON-Zeile {id, ...nachricht}
 *   an den WARMEN Pruefcontainer -> Antwortzeile mit derselben id -> POST .../nutzlast (Ausgabe) -> stage -> complete.
 *   Waehrenddessen renew; bei Fehler oder Zeitlimit release (der Server faellt dann auf seinen Rueckfall zurueck).
 * P24-T20 (User 26.11.2026, vorher je Auftrag `docker run --rm` + SIGKILL = jede Pruefung kalt, ~55 s): EIN langlebiger
 *   Container je Knoten (Name synapse-pruefknoten, docker run -i --init, gleiche Sicherheitsoptionen), Start beim Start des
 *   Loops bzw. beim ersten Bedarf, ein verwaister gleichnamiger Container wird vorher entfernt. Alle Nachrichten ueber
 *   denselben stdin/stdout-Strom mit fortlaufender id (offen-Map wie PruefContainer in rest-api pruef-container.ts, nicht
 *   importiert). Zeitlimit je Nachricht ohne Kill. Stirbt der Container, scheitern die offenen Auftraege (release) und der
 *   naechste startet neu; mehr als PRUEFCONTAINER_MAX_STARTS (3) Starts in 5 min -> Pause PRUEFCONTAINER_PAUSE_MS (60000),
 *   in der Auftraege sofort scheitern (release). Beim Beenden (SIGTERM/SIGINT, exit, stopped()) wird der Container gestoppt.
 *   Zaehler starts/warm/kalt in pruefknotenZaehler().
 * EIN/AUS: Env SYNAPSE_PRUEFKNOTEN=1 setzt der Tray (Haken 'Pruefknoten', Standard AUS). Server-seitig zusaetzlich
 *   Produkt-Schalter pruefknoten (PG). Image: PRUEFCONTAINER_IMAGE (Standard synapse-pruefcontainer:latest);
 *   tmpfs PRUEFKNOTEN_TMPFS_MB (Standard 1024), Speichergrenze PRUEFKNOTEN_MEM_MB (Standard 0 = keine).
 */
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';

export const PRUEFKNOTEN_AN = process.env.SYNAPSE_PRUEFKNOTEN === '1';
const IMAGE = process.env.PRUEFCONTAINER_IMAGE?.trim() || 'synapse-pruefcontainer:latest';
const zahl = (name: string, std: number): number => { const n = Number(process.env[name]); return Number.isFinite(n) && n >= 0 ? n : std; };

/** Faehigkeit fuer Registrierung/Heartbeat (ComputeCapability). */
export function pruefFaehigkeit(): { id: string; profileRef: { scope: string; id: string; revision: string; sha256: string }; parameters: Record<string, unknown> } {
  return { id: 'pruefcontainer', profileRef: { scope: 'pruefcontainer', id: 'image', revision: '1', sha256: createHash('sha256').update(IMAGE).digest('hex') },
    // P24-T22: quellen_hash = dieser Knoten kann Quellen aus seinem sha256-Cache fuellen (sonst schickt die API immer alles).
    parameters: { image: IMAGE, quellen_hash: true } };
}

/** Haengt die Faehigkeit 'pruefcontainer' an (nur mit SYNAPSE_PRUEFKNOTEN=1). */
export function mitPruefFaehigkeit<T extends object>(input: T): T {
  if (!PRUEFKNOTEN_AN) return input;
  const roh = input as Record<string, unknown>;
  const vorhanden = Array.isArray(roh.capabilities) ? (roh.capabilities as Array<{ id?: unknown }>).filter((c) => c?.id !== 'pruefcontainer') : [];
  return { ...input, capabilities: [...vorhanden, pruefFaehigkeit()] };
}

type Api = <T>(path: string, body: unknown) => Promise<T>;
interface Claim { id: string; kind: string; capability: string; claimToken: string; inputRef: unknown }

const zaehler = { auftraege: 0, fertig: 0, fehler: 0, starts: 0, warm: 0, kalt: 0, pausiert: 0, zeitlimit: 0 };
export function pruefknotenZaehler(): Record<string, number> { return { ...zaehler }; }
/**
 * P24-T22 (a): Quellen-Cache nach sha256 (nur wenn die Nachricht typen.quellen_hash traegt, d. h. Schalter
 * pruefknoten_quellen_cache an der API AN). Inhalte mit content werden gemerkt, Eintraege ohne content aus dem Cache
 * gefuellt. Fehlt etwas: KEIN Containerlauf, Antwort _fehlende_quellen (die API reicht alles nach). Grenze
 * PRUEFKNOTEN_QUELLEN_CACHE_MB (Standard 512), aelteste zuerst raus (Map-Reihenfolge, Treffer rueckt nach hinten).
 */
const quellenCache = new Map<string, string>();
let quellenCacheBytes = 0;
const quellenZaehler = { treffer: 0, neu: 0, fehlend: 0, verdraengt: 0 };
export function quellenCacheZustandKnoten(): Record<string, number> { return { ...quellenZaehler, eintraege: quellenCache.size, bytes: quellenCacheBytes }; }
function merke(sha: string, inhalt: string): void {
  const alt = quellenCache.get(sha);
  if (alt !== undefined) { quellenCache.delete(sha); quellenCacheBytes -= alt.length; }
  quellenCache.set(sha, inhalt);
  quellenCacheBytes += inhalt.length;
  const max = zahl('PRUEFKNOTEN_QUELLEN_CACHE_MB', 512) * 1024 * 1024;
  for (const [k, v] of quellenCache) {
    if (quellenCacheBytes <= max) break;
    quellenCache.delete(k); quellenCacheBytes -= v.length; quellenZaehler.verdraengt++;
  }
}
/** Fuellt auftrag.quellen aus dem Cache (in place); liefert die fehlenden sha256. Ohne quellen_hash: nichts zu tun. */
export function loeseQuellen(nachricht: Record<string, unknown>): string[] {
  const typen = nachricht.typen as { quellen_hash?: boolean; auftrag?: { quellen?: Array<{ file_path: string; sha256?: string; content?: string }> } } | undefined;
  if (!typen?.quellen_hash || !Array.isArray(typen.auftrag?.quellen)) return [];
  const fehlend: string[] = [];
  for (const q of typen.auftrag!.quellen!) {
    if (!q.sha256) continue;
    if (typeof q.content === 'string') { merke(q.sha256, q.content); quellenZaehler.neu++; continue; }
    const c = quellenCache.get(q.sha256);
    if (c === undefined) { fehlend.push(q.sha256); continue; }
    quellenCache.delete(q.sha256); quellenCache.set(q.sha256, c); // zuletzt benutzt nach hinten
    q.content = c; quellenZaehler.treffer++;
  }
  quellenZaehler.fehlend += fehlend.length;
  return fehlend;
}

/** P24-T22 (Debug): Phasen des letzten Auftrags am Knoten (lesen, container, schreiben, stage, complete in ms). */
let letzteKnotenPhasen: Record<string, number> | null = null;
export function pruefknotenLetztePhasen(): Record<string, number> | null { return letzteKnotenPhasen ? { ...letzteKnotenPhasen } : null; }

export const PRUEFKNOTEN_CONTAINER_NAME = 'synapse-pruefknoten';

/** docker-Argumente des warmen Containers (gleiche Sicherheitsoptionen wie bisher, fester Name, ohne --rm-Kill je Auftrag). */
export function warmContainerArgs(name = PRUEFKNOTEN_CONTAINER_NAME): string[] {
  const mem = zahl('PRUEFKNOTEN_MEM_MB', 0);
  return ['run', '-i', '--rm', '--init', '--name', name, '--network', 'none', '--read-only', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--user', '65532:65532', '--pids-limit', String(zahl('PRUEFKNOTEN_PIDS', 256)),
    '--tmpfs', `/tmp:rw,size=${zahl('PRUEFKNOTEN_TMPFS_MB', 1024)}m`, ...(mem > 0 ? ['--memory', `${mem}m`, '--memory-swap', `${mem}m`] : []), IMAGE];
}

type Prozess = Pick<ChildProcessWithoutNullStreams, 'stdin' | 'stdout' | 'stderr' | 'on' | 'kill'>;
export interface WarmOptionen {
  name?: string;
  /** startet den Containerprozess (Standard: docker run ...). */
  starte?: (name: string) => Prozess;
  /** entfernt einen (verwaisten) Container gleichen Namens, synchron (Standard: docker rm -f). */
  entferne?: (name: string) => void;
  jetzt?: () => number;
  maxStarts?: number;
  pauseMs?: number;
  fensterMs?: number;
}

/**
 * P24-T20: EIN langlebiger Pruefcontainer. sende() schickt {id, ...nachricht} und wartet auf die Antwortzeile mit derselben id.
 * Zeitlimit je Nachricht ohne Kill (der Container bleibt warm; eine spaete Antwort wird verworfen).
 */
export class WarmerPruefContainer {
  private p: Prozess | null = null;
  private naechsteId = 1;
  private offen = new Map<number, { resolve: (o: Record<string, unknown>) => void; reject: (e: Error) => void; uhr: NodeJS.Timeout }>();
  private rest = '';
  private startZeiten: number[] = [];
  private pauseBis = 0;
  private erstAntwortOffen = false;
  private readonly o: Required<WarmOptionen>;
  constructor(o: WarmOptionen = {}) {
    this.o = {
      name: o.name ?? PRUEFKNOTEN_CONTAINER_NAME,
      starte: o.starte ?? ((n) => spawn('docker', warmContainerArgs(n), { stdio: ['pipe', 'pipe', 'pipe'] }) as ChildProcessWithoutNullStreams),
      entferne: o.entferne ?? ((n) => { try { spawnSync('docker', ['rm', '-f', n], { stdio: 'ignore', timeout: 15_000 }); } catch { /* kein Docker */ } }),
      jetzt: o.jetzt ?? Date.now,
      maxStarts: o.maxStarts ?? zahl('PRUEFCONTAINER_MAX_STARTS', 3),
      pauseMs: o.pauseMs ?? zahl('PRUEFCONTAINER_PAUSE_MS', 60_000),
      fensterMs: o.fensterMs ?? 5 * 60_000,
    };
  }
  laeuft(): boolean { return this.p !== null; }
  zustand(): Record<string, unknown> {
    return { laeuft: this.laeuft(), offen: this.offen.size, pause_bis: this.pauseBis > this.o.jetzt() ? new Date(this.pauseBis).toISOString() : null, starts_im_fenster: this.startZeiten.length };
  }
  /** Startet den Container, falls nicht laufend. Wirft in der Pause. */
  starte(): void {
    if (this.p) return;
    const t = this.o.jetzt();
    if (t < this.pauseBis) { zaehler.pausiert++; throw new Error(`Pruefcontainer pausiert bis ${new Date(this.pauseBis).toISOString()} (zu viele Neustarts)`); }
    this.startZeiten = this.startZeiten.filter((s) => t - s < this.o.fensterMs);
    if (this.startZeiten.length >= this.o.maxStarts) {
      this.pauseBis = t + this.o.pauseMs;
      this.startZeiten = [];
      zaehler.pausiert++;
      console.error(`[Pruefknoten] mehr als ${this.o.maxStarts} Starts in ${Math.round(this.o.fensterMs / 60000)} min - Pause ${this.o.pauseMs} ms`);
      throw new Error('Pruefcontainer pausiert (zu viele Neustarts)');
    }
    this.o.entferne(this.o.name);
    const p = this.o.starte(this.o.name);
    this.p = p;
    this.rest = '';
    this.startZeiten.push(t);
    this.erstAntwortOffen = true;
    zaehler.starts++;
    const tot = (grund: string): void => {
      if (this.p !== p) return;
      this.p = null;
      for (const [, w] of this.offen) { clearTimeout(w.uhr); w.reject(new Error(`Pruefcontainer beendet (${grund}) ohne Antwort`)); }
      this.offen.clear();
    };
    p.on('exit', (code: number | null) => tot(`Code ${code}`));
    p.on('error', (e: Error) => tot(e.message));
    p.stdout.on('end', () => tot('Stream-Ende'));
    p.stderr.on('data', () => undefined);
    p.stdout.on('data', (d: Buffer) => this.lies(d.toString('utf8')));
  }
  private lies(text: string): void {
    this.rest += text;
    let i: number;
    while ((i = this.rest.indexOf('\n')) >= 0) {
      const zeile = this.rest.slice(0, i).trim();
      this.rest = this.rest.slice(i + 1);
      if (!zeile) continue;
      let o: Record<string, unknown>;
      try { o = JSON.parse(zeile) as Record<string, unknown>; } catch { continue; }
      const w = typeof o.id === 'number' ? this.offen.get(o.id) : undefined;
      if (!w) continue; // spaete Antwort nach Zeitlimit: verwerfen
      this.offen.delete(o.id as number);
      clearTimeout(w.uhr);
      w.resolve(o);
    }
  }
  sende(nachricht: Record<string, unknown>, zeitlimitMs: number): Promise<Record<string, unknown>> {
    try { this.starte(); } catch (e) { return Promise.reject(e); }
    const kalt = this.erstAntwortOffen;
    this.erstAntwortOffen = false;
    if (kalt) zaehler.kalt++; else zaehler.warm++;
    const id = this.naechsteId++;
    return new Promise((resolve, reject) => {
      const uhr = setTimeout(() => { this.offen.delete(id); zaehler.zeitlimit++; reject(new Error(`Zeitlimit ${zeitlimitMs} ms`)); }, zeitlimitMs);
      this.offen.set(id, { resolve, reject, uhr });
      try { this.p!.stdin.write(JSON.stringify({ ...nachricht, id }) + '\n'); } catch (e) { clearTimeout(uhr); this.offen.delete(id); reject(e as Error); }
    });
  }
  /** Stoppt den Container (Beenden des Agenten). synchron=true fuer process 'exit'. */
  stoppe(synchron = false): void {
    const p = this.p;
    this.p = null;
    for (const [, w] of this.offen) { clearTimeout(w.uhr); w.reject(new Error('Pruefknoten beendet')); }
    this.offen.clear();
    if (p) { try { p.stdin.end(); } catch { /* zu */ } }
    if (p || synchron) this.o.entferne(this.o.name);
  }
}

let warm: WarmerPruefContainer | null = null;
let stoppAngemeldet = false;
function warmerContainer(): WarmerPruefContainer {
  if (!warm) warm = new WarmerPruefContainer();
  if (!stoppAngemeldet) {
    stoppAngemeldet = true;
    // Der Haupt-Handler (index.ts) beendet per process.exit; 'exit' raeumt synchron ab, die Signale vorher geordnet.
    process.on('exit', () => warm?.stoppe(true));
    process.on('SIGTERM', () => warm?.stoppe());
    process.on('SIGINT', () => warm?.stoppe());
  }
  return warm;
}

/** Eine Nachricht an den warmen lokalen Pruefcontainer; Antwortzeile mit gleicher id. */
function imContainer(nachricht: Record<string, unknown>, zeitlimitMs: number): Promise<Record<string, unknown>> {
  return warmerContainer().sende(nachricht, zeitlimitMs);
}

async function fuehreAus(api: Api, basis: string, bootId: string, job: Claim): Promise<void> {
  zaehler.auftraege++;
  const lease = { bootGeneration: bootId, claimToken: job.claimToken };
  const pfad = `${basis}/work/jobs/${encodeURIComponent(job.id)}`;
  const renew = setInterval(() => { void api(`${pfad}/renew`, { ...lease, leaseSeconds: 300 }).catch(() => undefined); }, 60_000);
  try {
    // P24-T22 (Debug): Phasen je Auftrag; lesen/container stehen in der Antwort (_knoten_phasen), alles in letztePhasen.
    const t0 = Date.now();
    const ph: Record<string, number> = {};
    letzteKnotenPhasen = ph;
    const n = await api<{ inputRef: unknown; daten: { nachricht?: Record<string, unknown>; zeitlimit_ms?: number } }>(`${pfad}/nutzlast/lesen`, lease);
    ph.lesen_ms = Date.now() - t0;
    if (!n.daten?.nachricht) throw new Error('Nutzlast ohne nachricht');
    const tq = Date.now();
    const fehlend = loeseQuellen(n.daten.nachricht);
    ph.quellen_loesen_ms = Date.now() - tq;
    ph.quellen_fehlend = fehlend.length;
    let antwort: Record<string, unknown>;
    if (fehlend.length) {
      // P24-T22 (a): kein Containerlauf mit Luecken - die API reicht die Inhalte nach.
      antwort = { id: 1, ok: true, _fehlende_quellen: fehlend.slice(0, 50), _fehlende_anzahl: fehlend.length, _knoten_phasen: { ...ph } };
    } else {
      const tc = Date.now();
      const roh = await imContainer(n.daten.nachricht, Math.max(10_000, Number(n.daten.zeitlimit_ms) || 600_000));
      ph.container_ms = Date.now() - tc;
      // Antwort wie bisher mit id 1 an den Server (die interne fortlaufende id bleibt im Knoten).
      antwort = { ...roh, id: 1, _knoten_phasen: { ...ph } };
    }
    const ts = Date.now();
    const aus = await api<{ outputRef: unknown }>(`${pfad}/nutzlast`, { ...lease, daten: { antwort } });
    ph.schreiben_ms = Date.now() - ts;
    const tg = Date.now();
    await api(`${pfad}/stage`, { ...lease, outputRef: aus.outputRef });
    ph.stage_ms = Date.now() - tg;
    const tf = Date.now();
    const c = await api<{ completed?: boolean }>(`${pfad}/complete`, { ...lease, inputRef: n.inputRef });
    ph.complete_ms = Date.now() - tf;
    ph.gesamt_ms = Date.now() - t0;
    if (!c.completed) throw new Error('complete abgelehnt');
    zaehler.fertig++;
    if (process.env.PRUEFKNOTEN_PHASEN_LOG === '1' || zaehler.fertig <= 3) console.error(`[Pruefknoten] Phasen ${job.id}: ${JSON.stringify(letzteKnotenPhasen)}`);
  } catch (err) {
    zaehler.fehler++;
    console.error(`[Pruefknoten] Auftrag ${job.id} gescheitert:`, err instanceof Error ? err.message : err);
    await api(`${pfad}/release`, lease).catch(() => undefined);
  } finally {
    clearInterval(renew);
  }
}

/** Claim-Schleife fuer Pruefauftraege (eine gleichzeitig). Fremde Auftragsarten werden sofort zurueckgegeben. */
export async function pruefknotenLoop(o: { api: Api; nodeId: string; bootId: string; stopped: () => boolean; sleep: (ms: number) => Promise<void> }): Promise<void> {
  if (!PRUEFKNOTEN_AN) return;
  const basis = `/api/embedding-nodes/${encodeURIComponent(o.nodeId)}`;
  console.error(`[Pruefknoten] aktiv (Image ${IMAGE}, warmer Container ${PRUEFKNOTEN_CONTAINER_NAME})`);
  // P24-T20: Container gleich beim Start vorwaermen (Fehler hier sind nicht fatal, der erste Auftrag startet neu).
  try { warmerContainer().starte(); } catch (e) { console.error('[Pruefknoten] Vorwaermen fehlgeschlagen:', e instanceof Error ? e.message : e); }
  while (!o.stopped()) {
    try {
      const r = await o.api<{ claims?: Claim[] }>(`${basis}/work/claims`, { bootGeneration: o.bootId, limit: 1, leaseSeconds: 300, kinds: ['pruefjob'] });
      const claims = r.claims ?? [];
      for (const j of claims.filter((x) => x.kind !== 'pruefjob')) {
        await o.api(`${basis}/work/jobs/${encodeURIComponent(j.id)}/release`, { bootGeneration: o.bootId, claimToken: j.claimToken }).catch(() => undefined);
      }
      const job = claims.find((x) => x.kind === 'pruefjob');
      // P24-T17 Phase 2: kurzer Takt, damit Plan-Typpruefungen (Frist wenige Sekunden) rechtzeitig uebernommen werden.
      if (!job) { await o.sleep(zahl('PRUEFKNOTEN_TAKT_MS', 1000)); continue; }
      await fuehreAus(o.api, basis, o.bootId, job);
    } catch (err) {
      console.error('[Pruefknoten] Claim fehlgeschlagen, neuer Versuch:', err instanceof Error ? err.message : err);
      await o.sleep(15_000);
    }
  }
  warm?.stoppe();
}
