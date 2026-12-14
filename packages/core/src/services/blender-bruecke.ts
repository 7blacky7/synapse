/**
 * BLENDER-BRUECKE Stufe 0, Teil 1 (Entwurf thought c49965ae, Koordinator 44878): REINE Regeln, keine Ausfuehrung, kein Docker.
 * Ein Blender-Auftrag ist eine FESTE Operation (info | vorschau | export) auf eine Datei im assets-Ordner EINES Projekts; die Kommandozeile
 * entsteht nur aus geprueften Werten, nie aus Text eines Agenten. Skripte (blender_skript) sind NICHT Teil dieser Stufe.
 * SCHALTER blender_bruecke (global/projekt, Standard AUS, nur ausdruecklich): AUS = keine Ausfuehrung, kein Docker-Zugriff.
 * AUSGABE (C11/E4, ahorn): NICHTS wird inline in die Agentenantwort eingebettet (kein Bild, keine volle Info); Ergebnisse liegen als Asset unter <assets>/_blender/<job_id>/ (Entscheid E3), die Antwort nennt nur Pfad, Groesse und sha256.
 */
import { ProfilVerwaltungFehler } from './agent-profil-verwalter.js';
import { BLENDER_ERGEBNIS_PRAEFIX } from './blender-pfade.js';

export const BLENDER_BRUECKE_FUNKTION = 'blender_bruecke' as const;
export const BLENDER_OPERATIONEN = ['info', 'vorschau', 'export', 'abhaengigkeiten'] as const;
export type BlenderOperation = typeof BLENDER_OPERATIONEN[number];
export const BLENDER_EINGABE_ENDUNGEN = ['.blend', '.fbx', '.glb', '.gltf', '.obj', '.usd', '.usda', '.usdc', '.usdz', '.dae', '.stl', '.ply'] as const;
export const BLENDER_EXPORT_FORMATE = ['glb', 'fbx', 'obj', 'usd'] as const;
export type BlenderExportFormat = typeof BLENDER_EXPORT_FORMATE[number];
export const BLENDER_RENDER_ENGINES = ['cycles_cpu', 'workbench'] as const;
export type BlenderRenderEngine = typeof BLENDER_RENDER_ENGINES[number];
/** P32-T4: Name des Auftrags-JSON im Eingabe-Tar (Wurzel von /arbeit). Eine Eingabedatei mit diesem Namen wird vom Runner abgewiesen. */
export const BLENDER_AUFTRAG_DATEI = '.auftrag.json';
/** P32-T4: fester Einstieg im Image; er startet Blender mit der festen Kommandozeile (-b --factory-startup --disable-autoexec --threads N --python blender_lauf.py). */
export const BLENDER_WRAPPER = '/opt/synapse/lauf.sh';

const MIB = 1024 * 1024;
/** Grenzen je Lauf. Zeitlimit je Operation in Sekunden; danach wird der Container beendet. */
export const BLENDER_LIMITS = {
  sekunden: { info: 60, export: 180, vorschau: 300, abhaengigkeiten: 60 } as Record<BlenderOperation, number>,
  eingabeMaxBytes: 512 * MIB,
  ausgabeMaxBytes: 512 * MIB,
  vorschauMaxBreite: 1280, vorschauMaxHoehe: 720, vorschauMinKante: 16, vorschauMaxSamples: 64,
  speicherMb: 4096, pids: 256, cpus: 2,
  /** P32-T4: tmpfs /tmp (HOME, Blender-Konfiguration), Obergrenze fuer das Blender-Log (stderr) und fuer die Dateizahl des Ergebnis-Tars. tmpfs zaehlt zum Speicherlimit (Probe C2). */
  tmpfsTmpMb: 64, stderrMaxBytes: 256 * 1024, ausgabeMaxDateien: 200,
  /** C11/E4: Obergrenze der GESAMTEN schlanken Agentenantwort (blender-dienst-auftrag.ts); es wird nie etwas inline eingebettet, Ergebnisse gehen als Asset-Verweis. */
  antwortMaxBytes: 8 * 1024,
} as const;

export interface BlenderAuftragEingang {
  operation?: unknown; file_path?: unknown;
  kamera?: unknown; frame?: unknown; breite?: unknown; hoehe?: unknown; samples?: unknown; engine?: unknown;
  format?: unknown; nur_auswahl?: unknown;
}
export interface BlenderAuftrag {
  job_id: string; operation: BlenderOperation; file_path: string; endung: string;
  kamera: string | null; frame: number | null; breite: number; hoehe: number; samples: number; engine: BlenderRenderEngine;
  format: BlenderExportFormat | null; nur_auswahl: boolean; sekunden: number;
}

function fehler(code: string, details?: Record<string, unknown>): never { throw new ProfilVerwaltungFehler(code, details); }

/** Projektrelativer Pfad (wie asset_files.file_path): keine Absolutpfade, kein .., keine Backslashes/Steuerzeichen, erlaubte Endung. Liefert den bereinigten Pfad. */
export function pruefeBlenderPfad(pfad: unknown): { pfad: string; endung: string } {
  if (typeof pfad !== 'string' || !pfad.trim()) fehler('file_path_fehlt');
  const p = pfad.trim();
  if (p.length > 500 || /[\u0000-\u001f\\]/.test(p) || p.startsWith('/') || /^[A-Za-z]:/.test(p)) fehler('pfad_ungueltig', { file_path: p.slice(0, 200) });
  const teile = p.split('/');
  if (teile.some((t) => t === '' || t === '.' || t === '..')) fehler('pfad_ungueltig', { file_path: p.slice(0, 200) });
  const punkt = p.lastIndexOf('.');
  const endung = punkt > p.lastIndexOf('/') ? p.slice(punkt).toLowerCase() : '';
  if (!(BLENDER_EINGABE_ENDUNGEN as readonly string[]).includes(endung)) fehler('endung_nicht_erlaubt', { endung, erlaubt: [...BLENDER_EINGABE_ENDUNGEN] });
  return { pfad: p, endung };
}

const ganzZahl = (v: unknown, name: string, min: number, max: number, standard: number): number => {
  if (v === undefined || v === null || v === '') return standard;
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isInteger(n) || n < min || n > max) fehler('parameter_ungueltig', { parameter: name, min, max });
  return n;
};

/** Prueft einen Eingang und liefert den normalisierten Auftrag. Unbekannte Operationen, Formate und Namen werden abgewiesen. */
export function baueBlenderAuftrag(e: BlenderAuftragEingang, jobId: string): BlenderAuftrag {
  if (typeof jobId !== 'string' || !/^[a-f0-9-]{8,64}$/i.test(jobId)) fehler('job_id_ungueltig');
  if (!(BLENDER_OPERATIONEN as readonly unknown[]).includes(e.operation)) fehler('operation_unbekannt', { erlaubt: [...BLENDER_OPERATIONEN] });
  const operation = e.operation as BlenderOperation;
  const { pfad, endung } = pruefeBlenderPfad(e.file_path);
  if (operation === 'abhaengigkeiten' && endung !== '.blend') fehler('abhaengigkeiten_nur_blend', { endung });
  let kamera: string | null = null;
  if (e.kamera !== undefined && e.kamera !== null && e.kamera !== '') {
    if (typeof e.kamera !== 'string' || !/^[\p{L}\p{N}_ .\-]{1,64}$/u.test(e.kamera)) fehler('parameter_ungueltig', { parameter: 'kamera' });
    kamera = e.kamera;
  }
  const frameRoh = e.frame === undefined || e.frame === null || e.frame === '' ? null : ganzZahl(e.frame, 'frame', 0, 1_000_000, 0);
  const engine = (e.engine === undefined || e.engine === null || e.engine === '' ? 'cycles_cpu' : e.engine) as BlenderRenderEngine;
  if (!(BLENDER_RENDER_ENGINES as readonly unknown[]).includes(engine)) fehler('parameter_ungueltig', { parameter: 'engine', erlaubt: [...BLENDER_RENDER_ENGINES] });
  let format: BlenderExportFormat | null = null;
  if (operation === 'export') {
    if (!(BLENDER_EXPORT_FORMATE as readonly unknown[]).includes(e.format)) fehler('format_unbekannt', { erlaubt: [...BLENDER_EXPORT_FORMATE] });
    format = e.format as BlenderExportFormat;
  }
  return {
    job_id: jobId, operation, file_path: pfad, endung, kamera, frame: frameRoh,
    breite: ganzZahl(e.breite, 'breite', BLENDER_LIMITS.vorschauMinKante, BLENDER_LIMITS.vorschauMaxBreite, 960),
    hoehe: ganzZahl(e.hoehe, 'hoehe', BLENDER_LIMITS.vorschauMinKante, BLENDER_LIMITS.vorschauMaxHoehe, 540),
    samples: ganzZahl(e.samples, 'samples', 1, BLENDER_LIMITS.vorschauMaxSamples, 16),
    engine, format, nur_auswahl: e.nur_auswahl === true, sekunden: BLENDER_LIMITS.sekunden[operation],
  };
}

/** Ablageort einer Ausgabedatei als Asset: assets/_blender/<job_id>/<name> (Praefix nur in blender-pfade.ts, P32-T9/A2); der Name wird auf einfache Zeichen bereinigt. */
export function blenderAusgabePfad(jobId: string, name: string): string {
  const sauber = name.replace(/[^\p{L}\p{N}_.\-]/gu, '_').replace(/^\.+/, '_').slice(0, 120) || 'ausgabe';
  return BLENDER_ERGEBNIS_PRAEFIX + jobId + '/' + sauber;
}

/** Ziel der Eingabedatei im Container: UNTER IHREM GEPRUEFTEN PROJEKTPFAD (C3), damit relative Verweise (//../texturen/x.png) aufloesbar bleiben. */
export const blenderEingabeImContainer = (a: Pick<BlenderAuftrag, 'file_path'>): string => '/arbeit/' + a.file_path;

/** Anzahl Blender-Threads passend zum CPU-Limit des Containers (ahorn C5): ganze Zahl >= 1, hoechstens das Limit. */
export const blenderThreads = (cpus: number): number => Math.max(1, Math.min(64, Math.floor(Number.isFinite(cpus) ? cpus : 1)));

/** FESTE Kommandozeile des Containers: nur der Wrapper; er startet Blender mit -b, Werkseinstellungen und OHNE Auto-Skripte aus der Datei. Der Auftrag steht als JSON in /arbeit/.auftrag.json im Eingabe-Tar. */
export function blenderBefehl(): string[] {
  return [BLENDER_WRAPPER];
}

/** Auftrags-JSON fuer das Skript im Container (nur geprueftes). */
export function blenderAuftragJson(a: BlenderAuftrag): string {
  return JSON.stringify({
    operation: a.operation, eingabe: blenderEingabeImContainer(a), endung: a.endung, kamera: a.kamera, frame: a.frame,
    breite: a.breite, hoehe: a.hoehe, samples: a.samples, engine: a.engine, format: a.format, nur_auswahl: a.nur_auswahl, ausgabe: '/ausgabe',
  });
}
