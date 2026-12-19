/**
 * MODUL: Ignore Handler
 * ZWECK: Filtert Dateipfade anhand von .gitignore, .synapseignore und fest codierten Standard-Ignores
 *
 * INPUT:
 *   - projectPath: string - Projektverzeichnis fuer .gitignore/.synapseignore Suche
 *   - filePath: string - Zu pruefender Dateipfad (relativ oder absolut)
 *   - ig: Ignore - Vorgeladene Ignore-Instanz fuer performante Batch-Pruefung
 *
 * OUTPUT:
 *   - Ignore: Instanz mit allen kombinierten Ignore-Regeln (loadGitignore)
 *   - boolean: Ob eine Datei ignoriert werden soll (shouldIgnore)
 *
 * NEBENEFFEKTE:
 *   - Filesystem: Liest .gitignore und .synapseignore aus projectPath (beim Laden)
 *
 * ABHAENGIGKEITEN:
 *   - ignore (npm) - Gitignore-kompatibles Pattern-Matching
 */

import * as fs from 'fs';
import * as path from 'path';
import ignoreLib from 'ignore';
import type { Ignore } from 'ignore';

const ignore = ignoreLib.default || ignoreLib;

// Lockdateien sind Projektmetadaten und können projektweise eingeblendet werden.
const ABSCHALTBARE_STANDARD_IGNORES = [
  'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'Gemfile.lock', 'poetry.lock', 'composer.lock',
];

export function istAbschaltbarerStandardIgnore(muster: string): boolean {
  return ABSCHALTBARE_STANDARD_IGNORES.includes(muster);
}

const DEFAULT_IGNORES = [
  // Versionskontrolle
  '.git',
  '.svn',
  '.hg',

  // Dependencies
  'node_modules',
  'vendor',
  'bower_components',
  '__pycache__',
  '.venv',
  'venv',
  'env',

  // Build Output
  'dist',
  // P4-T79 (25.10.2026): auch Build-Ordner mit Namenszusatz. Ein Vite-Bundle unter
  // packages/web-ui/dist-t124-fixture/ rutschte an 'dist' vorbei in den Index. Nur
  // Ordner (Schraegstrich) und nur dist-Praefix: build-*/ kann Quellcode sein
  // (z.B. build-scripts/), *.min.js waere zusaetzlich fuer files gesperrt.
  'dist-*/',
  'dist_*/',
  'build',
  'out',
  '.next',
  '.nuxt',
  '.output',
  'target',
  '.svelte-kit',
  '.astro',
  '.vercel',
  '.netlify',
  '.docusaurus',
  '.expo',
  '.serverless',
  '.serena',

  // Synapse-eigene Laufzeitdaten (P15-T40, 11.10.2026). Unter .synapse/ liegen
  // Spezialisten-Wissen, Wrapper-Status (agents/status.json, sekuendlich neu
  // geschrieben), Sockets, Logs, mcp-http.json mit Token und die Projekt-
  // status.json. Alle Schreiber schreiben DIREKT auf die Platte, keiner geht
  // ueber PG. Ohne diesen Eintrag zog der Daemon-Watcher alles in code_files
  // (121.233 fs_change-Versionen bis 08.10.2026). Der alte moo-Daemon hatte die
  // Regel (watcher.moo, "hart zusaetzlich"), beim Umbau auf TS ging sie verloren.
  // gitignore-Semantik: trifft den Ordner .synapse auf jeder Ebene, NICHT die
  // Datei .synapseignore.
  '.synapse',

  // IDE/Editor
  '.idea',
  '.vscode',
  '*.swp',
  '*.swo',
  '*~',
  '.DS_Store',
  'Thumbs.db',

  // Logs
  '*.log',
  'logs',
  'npm-debug.log*',
  'yarn-debug.log*',
  'yarn-error.log*',

  // Cache
  '.cache',
  '.eslintcache',
  '.parcel-cache',
  '.turbo',

  // Test Coverage
  'coverage',
  '.nyc_output',

  // Secrets/Config
  '.env',
  '.env.*',
  '*.pem',
  '*.key',

  // Cargo.lock ist ein Eingang der Rust-Projektprüfung (--locked).
  ...ABSCHALTBARE_STANDARD_IGNORES,
];

/**
 * Ausnahmen, die NUR in der Sperre gelten (ladeSperrRegeln/istGesperrt), nicht in der Sichtbarkeit.
 * P15-T36 (User 11.10.2026): '.env.example' ist eine Vorlage ohne Geheimnis und soll ueber files
 * schreibbar sein und zwischen Platte und Datenbank laufen. Sie bleibt durch '.env.*' AUSGEBLENDET
 * (nicht in Suche/Baum/Embeddings), weil die Werte nicht angezeigt werden sollen.
 * P15-T36 Teil 2 (User 11.10.2026, 58492366): ebenso .env.sample und .env.template. Ihre Werte zeigt
 * keine Ausgabe (services/env-maske.ts, NAME=[WERT]); echte .env/.env.* bleiben gesperrt.
 */
// P10-T68: Root-Lockfile bleibt ausgeblendet, läuft aber als Buildmetadatum durch den Sync.
const SPERR_AUSNAHMEN = ['!.env.example', '!.env.sample', '!.env.template', '!/pnpm-lock.yaml'];

/**
 * Laedt die geltenden Ignore-Regeln und erstellt eine Ignore-Instanz.
 *
 * Drei Quellen, in dieser Reihenfolge (spaetere Regel gewinnt, wie bei gitignore):
 *   1. DEFAULT_IGNORES aus dem Code, abzüglich abschaltbarer Projektstandards.
 *   2. .gitignore vom Dateisystem — bleibt bestehen, sonst muesste man
 *      node_modules/dist doppelt pflegen.
 *   3. Die aktiven Regeln aus project_ignore_rules (IGN-1), sofern der
 *      Projektname bekannt und der Zwischenspeicher gefuellt ist.
 *
 * Die Datei .synapseignore wird nur noch als NOTNAGEL gelesen: solange fuer das
 * Projekt keine Regeln in der Datenbank stehen. Damit laeuft ein noch nicht
 * migriertes Projekt unveraendert weiter — und es gibt keinen Zustand, in dem
 * ploetzlich gar nichts ignoriert wird.
 */
export function loadGitignore(projectPath: string, project?: string): Ignore {
  // P22-T347 (10.12.2026): EINE gemeinsame Quelle. Asset-Sync & Co. riefen diese Funktion PRO PFAD
  // auf; jedes Mal Dateien lesen, Instanz bauen, loggen -> 62 GB daemon.log in 477 Rotationen
  // (92 % '.gitignore geladen'). Jetzt: Instanz je (projectPath, project) wiederverwenden und nur
  // neu bauen, wenn sich .gitignore/.synapseignore (mtime/Groesse) oder die DB-Regeln geaendert haben.
  // Schalter: SYNAPSE_IGNORE_CACHE=0 baut wie frueher jedes Mal neu (nur zur Fehlersuche).
  if (process.env.SYNAPSE_IGNORE_CACHE === '0') return baueIgnoreInstanz(projectPath, project);
  const schluessel = `${projectPath}\u0000${project ?? ''}`;
  const signatur = ignoreSignatur(projectPath, project);
  const vorhanden = ignoreCache.get(schluessel);
  if (vorhanden && vorhanden.signatur === signatur) return vorhanden.ig;
  const ig = baueIgnoreInstanz(projectPath, project);
  ignoreCache.set(schluessel, { signatur, ig });
  return ig;
}

interface IgnoreCacheEintrag { signatur: string; ig: Ignore }
const ignoreCache = new Map<string, IgnoreCacheEintrag>();
let ignoreLadeZaehler = 0;

function dateiStempel(datei: string): string {
  try {
    const st = fs.statSync(datei);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return '-';
  }
}

/** Alles, wovon das Ergebnis von baueIgnoreInstanz abhaengt. Billig: zwei stat-Aufrufe, kein Lesen. */
function ignoreSignatur(projectPath: string, project?: string): string {
  const db = gepufferteIgnoreRegeln(project);
  return [
    dateiStempel(path.join(projectPath, '.gitignore')),
    dateiStempel(path.join(projectPath, '.synapseignore')),
    db === null ? 'null' : db.join('\n'),
    gepufferterStand(project)?.standardAus.join('\n') ?? '',
  ].join('\u0001');
}

/** P22-T347: Anzahl tatsaechlicher (Neu-)Ladevorgaenge seit Prozessstart (Test/Diagnose). */
export function ignoreLadevorgaenge(): number {
  return ignoreLadeZaehler;
}

/** P22-T347: gemeinsamen Ignore-Zwischenspeicher leeren (Tests, Pflege-Tool). */
export function verwirfIgnoreCache(): void {
  ignoreCache.clear();
}

/**
 * Baut die Instanz wirklich (Dateien lesen, loggen). NUR ueber loadGitignore aufrufen –
 * ein direkter Aufruf je Pfad war die Ursache von P22-T347.
 */
function baueIgnoreInstanz(projectPath: string, project?: string): Ignore {
  ignoreLadeZaehler++;
  const ig = ignore();

  ig.add(wirksameStandardIgnores(project));

  // .gitignore laden wenn vorhanden
  const gitignorePath = path.join(projectPath, '.gitignore');

  if (fs.existsSync(gitignorePath)) {
    try {
      const content = fs.readFileSync(gitignorePath, 'utf-8');
      ig.add(content);
      console.error(`[Synapse] .gitignore geladen: ${gitignorePath}`);
    } catch (error) {
      console.warn(`[Synapse] Fehler beim Laden von .gitignore:`, error);
    }
  }

  // Regeln aus der Datenbank (IGN-1) — die eigentliche Quelle.
  const ausDatenbank = gepufferteIgnoreRegeln(project);
  if (ausDatenbank && ausDatenbank.length > 0) {
    ig.add(ausDatenbank);
    return ig;
  }

  // NOTNAGEL: .synapseignore vom Dateisystem. Greift nur, solange fuer das
  // Projekt keine Regeln in der Datenbank stehen (nicht migriert, oder die
  // Datenbank war beim Start nicht erreichbar).
  const synapseignorePath = path.join(projectPath, '.synapseignore');

  if (fs.existsSync(synapseignorePath)) {
    try {
      const content = fs.readFileSync(synapseignorePath, 'utf-8');
      ig.add(content);
      console.error(`[Synapse] .synapseignore vom Dateisystem geladen (keine Regeln in der Datenbank): ${synapseignorePath}`);
    } catch (error) {
      console.warn(`[Synapse] Fehler beim Laden von .synapseignore:`, error);
    }
  }

  return ig;
}

/**
 * Prueft ob ein Pfad ignoriert werden soll.
 *
 * Wichtig: Die `ignore`-Library interpretiert einen Pfad OHNE Trailing-Slash als Datei.
 * Patterns wie "beispiele" gefolgt von Globs ignorieren dann auch Subdirectories, obwohl
 * Negations-Patterns wie "!beispiele" + Glob + "*.moo" die Dateien darin explizit
 * einschliessen sollten. Chokidar wuerde so den gesamten Unterbaum skippen — Dateien
 * in diesen Dirs werden nie gesehen.
 *
 * Fix: Pfad sowohl als File- als auch als Directory-Variante testen. Nur wenn beide
 * Varianten ignoriert sind, gilt der Pfad wirklich als ignoriert. Das entspricht der
 * gitignore-Semantik und erlaubt Chokidar in Subdirs zu descenden, deren Inhalte per
 * Negations-Patterns wieder eingeschlossen sind.
 */
export function shouldIgnore(ig: Ignore, relativePath: string): boolean {
  // Leere Pfade nicht ignorieren
  if (!relativePath) {
    return false;
  }

  // Normalisiere Pfad (Windows -> Unix), Trailing-Slash entfernen falls vorhanden
  const normalized = relativePath.replace(/\\/g, '/').replace(/\/$/, '');

  // Als Datei UND als Directory pruefen
  return ig.ignores(normalized) && ig.ignores(normalized + '/');
}

/** P22-T368: Ergebnis von ermittleRegelwirkung. Alle Pfade posix und relativ zur Projektwurzel. */
export interface RegelWirkung {
  /** Oberste Ordner, die vorher ausgeblendet waren und jetzt betreten werden duerfen (Teilbaum muss nachgelesen werden). */
  freigegeben: string[];
  /** Oberste Ordner, die vorher sichtbar waren und jetzt ausgeblendet sind (Teilbaum wird nicht mehr beobachtet). */
  neuAusgeblendet: string[];
  /** Gelesene Verzeichnisse (Kostenmass). */
  verzeichnisse: number;
  /** true = eine Grenze griff, das Ergebnis ist unvollstaendig. */
  abgebrochen: boolean;
}

export interface RegelWirkungGrenzen { maxVerzeichnisse: number; maxTiefe: number; maxMs: number; maxTreffer: number }

const REGELWIRKUNG_GRENZEN: RegelWirkungGrenzen = { maxVerzeichnisse: 20000, maxTiefe: 24, maxMs: 5000, maxTreffer: 2000 };

/**
 * P22-T368 (V2): Wo aendert eine Regelaenderung die Entscheidung fuer einen ORDNER? chokidar steigt nur in Ordner ein, die
 * shouldIgnore nicht ausblendet. Deshalb zaehlt nur der Uebergang eines Ordners (vorher/nachher) und es wird nur dort tiefer
 * gelesen, wo der Ordner in BEIDEN Staenden sichtbar ist (nur dort kann sich fuer Kinder etwas aendern). Ordner, die in beiden
 * Staenden ausgeblendet sind (node_modules, .git, Standard-Ignores), werden nie betreten. Symlinks werden nicht verfolgt.
 * Grenzen (Verzeichnisse, Tiefe, Zeit, Treffer): bei Ueberschreitung abgebrochen=true, bis dahin Gefundenes bleibt gueltig.
 */
export function ermittleRegelwirkung(alt: Ignore, neu: Ignore, projektWurzel: string, grenzen: Partial<RegelWirkungGrenzen> = {}): RegelWirkung {
  const g = { ...REGELWIRKUNG_GRENZEN, ...grenzen };
  const beginn = Date.now();
  const ergebnis: RegelWirkung = { freigegeben: [], neuAusgeblendet: [], verzeichnisse: 0, abgebrochen: false };
  const stapel: Array<{ rel: string; tiefe: number }> = [{ rel: '', tiefe: 0 }];
  while (stapel.length > 0) {
    if (ergebnis.verzeichnisse >= g.maxVerzeichnisse || Date.now() - beginn > g.maxMs
      || ergebnis.freigegeben.length + ergebnis.neuAusgeblendet.length >= g.maxTreffer) {
      ergebnis.abgebrochen = true;
      break;
    }
    const { rel, tiefe } = stapel.pop() as { rel: string; tiefe: number };
    let eintraege: fs.Dirent[];
    try {
      eintraege = fs.readdirSync(rel ? path.join(projektWurzel, ...rel.split('/')) : projektWurzel, { withFileTypes: true });
    } catch {
      continue; // Ordner verschwunden oder nicht lesbar: nichts nachzulesen
    }
    ergebnis.verzeichnisse++;
    for (const eintrag of eintraege) {
      if (!eintrag.isDirectory()) continue;
      const kind = rel ? rel + '/' + eintrag.name : eintrag.name;
      const vorher = shouldIgnore(alt, kind);
      const nachher = shouldIgnore(neu, kind);
      if (vorher && !nachher) ergebnis.freigegeben.push(kind);
      else if (!vorher && nachher) ergebnis.neuAusgeblendet.push(kind);
      else if (!vorher && !nachher) {
        if (tiefe + 1 > g.maxTiefe) ergebnis.abgebrochen = true;
        else stapel.push({ rel: kind, tiefe: tiefe + 1 });
      }
    }
  }
  ergebnis.freigegeben.sort();
  ergebnis.neuAusgeblendet.sort();
  return ergebnis;
}

/**
 * Erstellt Standard-Ignore Instanz (ohne .gitignore)
 */
export function createDefaultIgnore(): Ignore {
  const ig = ignore();
  ig.add(DEFAULT_IGNORES);
  return ig;
}

/**
 * Gibt die Standard-Ignores zurueck
 */
export function getDefaultIgnores(): string[] {
  return [...DEFAULT_IGNORES];
}

/**
 * Regeln, die den Weg zwischen Dateisystem und Datenbank BLOCKIEREN duerfen.
 * Das ist die kleine, scharfe Menge — nicht zu verwechseln mit dem Ausblenden.
 *
 * Enthalten sind:
 *   1. DEFAULT_IGNORES aus dem Code (Paketordner, .git, Secrets). Fest
 *      einprogrammiert, weil sie unter keinen Umstaenden in die Datenbank
 *      duerfen.
 *   2. Die DB-Regeln mit modus='gesperrt'. Dafuer da, dass ein neues Framework
 *      mit einem noch unbekannten Ordner nicht erst einen Code-Release braucht.
 *
 * AUSDRUECKLICH NICHT ENTHALTEN ist .gitignore. Was dort steht, ist meist
 * Aufraeum-Kram (Build-Ausgaben, Logdateien) und kein Schutzbeduerfnis; und die
 * Datei selbst will man aendern koennen. Ihre Muster wirken weiterhin ueber
 * loadGitignore auf die SICHTBARKEIT — nur eben nicht mehr auf die Existenz.
 *
 * NICHT enthalten sind die ausgeblendeten Regeln. Eine ausgeblendete Datei
 * laeuft voellig normal zwischen Platte und Datenbank hin und her; sie ist nur
 * in der Suche unsichtbar.
 */
export function ladeSperrRegeln(_projectPath: string, project?: string): Ignore {
  const ig = ignore();
  ig.add(wirksameStandardIgnores(project));
  ig.add(SPERR_AUSNAHMEN);

  const gesperrt = gepufferteSperrRegeln(project);
  if (gesperrt?.length) ig.add(gesperrt);
  return ig;
}

/**
 * Zwischenspeicher fuer die Sperr-Instanz, gekoppelt an die Regelliste.
 *
 * WARUM ES DAS BRAUCHT: eine einmal gebaute Ignore-Instanz ist ein Schnappschuss.
 * Wer sie beim Prozessstart erzeugt und in einer Variablen haelt, bekommt von
 * einer spaeter angelegten Regel nichts mit — eine frisch gesetzte Sperre wirkte
 * dadurch erst nach einem Daemon-Neustart. Am 28.07.2026 im Test aufgefallen:
 * die Datei landete trotz Sperre in der Datenbank. Eine Sperre, die erst nach
 * einem Neustart greift, ist keine Sperre.
 *
 * Verglichen wird die zusammengefuegte Regelliste. Die kommt aus
 * gepufferteSperrRegeln und wird dort ohnehin alle 30 Sekunden im Hintergrund
 * erneuert; hier entsteht also kein zusaetzlicher Datenbank-Zugriff.
 */
const sperrInstanzen = new Map<string, { schluessel: string; ig: Ignore }>();

/**
 * Prueft, ob ein Pfad GESPERRT ist — also weder in die Datenbank hinein noch aus
 * ihr heraus auf die Platte darf. Nicht zu verwechseln mit dem Ausblenden, das
 * ausschliesslich die Sichtbarkeit betrifft.
 */
export function istGesperrt(relativePath: string, projectPath: string, project?: string): boolean {
  const regeln = gepufferteSperrRegeln(project) ?? [];
  const schluessel = JSON.stringify([regeln, gepufferterStand(project)?.standardAus ?? []]);
  const merker = project ?? '';
  const stand = sperrInstanzen.get(merker);
  let ig: Ignore;
  if (stand && stand.schluessel === schluessel) {
    ig = stand.ig;
  } else {
    ig = ladeSperrRegeln(projectPath, project);
    sperrInstanzen.set(merker, { schluessel, ig });
  }
  return shouldIgnore(ig, relativePath);
}

// ─── IGN-3: Regeln aus PostgreSQL ────────────────────────────────────────────
//
// Der Watcher prueft die Regeln bei jedem Datei-Ereignis — ein Datenbank-Zugriff
// pro Ereignis waere zu teuer und im synchronen Pfad ohnehin nicht moeglich.
// Deshalb ein Zwischenspeicher je Projekt mit kurzer Gueltigkeit: ist sie
// abgelaufen, wird im Hintergrund nachgeladen, waehrend der Aufrufer mit dem
// letzten Stand weiterarbeitet. Die Gueltigkeit ist bewusst kuerzer als die dem
// Nutzer zugesagte Minute, damit ein Umschalten sicher innerhalb dieser Minute wirkt.

/** Gueltigkeit des Zwischenspeichers. Kuerzer als die zugesagte Minute. */
const REGEL_GUELTIGKEIT_MS = 30_000;

interface RegelStand {
  standardAus: string[];
  /** Alle aktiven Muster — fuer die Sichtbarkeit (Suche, Baum, Embeddings). */
  muster: string[];
  /**
   * Nur die Muster mit modus='gesperrt'. Diese und NUR diese duerfen den Weg
   * zwischen Dateisystem und Datenbank blockieren. Ausgeblendete Pfade laufen
   * normal durch — sie sind unsichtbar, nicht abwesend.
   */
  gesperrt: string[];
  geladenAm: number;
  /**
   * Zeitpunkt, ab dem neu geladen werden MUSS. Normalerweise geladenAm plus
   * REGEL_GUELTIGKEIT_MS, bei einer laufenden Einblendungsfrist aber deren Ende —
   * sonst bliebe eine Datei ueber das zugesagte Fristende hinaus sichtbar.
   */
  gueltigBis: number;
}

const regelSpeicher = new Map<string, RegelStand>();
const laufendeAbfragen = new Set<string>();

/**
 * Liefert die zwischengespeicherten Regeln eines Projekts, oder null wenn noch
 * nie welche geladen wurden. Stoesst bei abgelaufenem Stand ein Nachladen im
 * Hintergrund an, blockiert dabei aber nicht — der Aufrufer ist synchron.
 */
export function gepufferteIgnoreRegeln(project?: string): string[] | null {
  return gepufferterStand(project)?.muster ?? null;
}

/**
 * Liefert NUR die gesperrten Muster eines Projekts. Getrennt von den
 * ausgeblendeten, weil die beiden verschiedene Dinge tun:
 *
 *   gesperrt      darf den Weg zwischen Dateisystem und Datenbank blockieren
 *   ausgeblendet  darf das ausdruecklich NICHT — nur die Sichtbarkeit
 *
 * Bis zum 28.07.2026 galt beides als dasselbe. Eine Datei unter einer
 * Ausblend-Regel wurde in der Datenbank angelegt, kam aber nie auf die Platte;
 * der Daemon versuchte es nicht einmal. Wer das nicht wusste, bekam ein
 * erfolgreiches Ergebnis und eine Datei, die es nirgends gab.
 */
export function gepufferteSperrRegeln(project?: string): string[] | null {
  return gepufferterStand(project)?.gesperrt ?? null;
}

function wirksameStandardIgnores(project?: string): string[] {
  const ausgeschaltet = gepufferterStand(project)?.standardAus ?? [];
  return DEFAULT_IGNORES.filter(muster => !ausgeschaltet.includes(muster));
}

/** Gemeinsamer Zugriff samt Nachladen im Hintergrund. */
function gepufferterStand(project?: string): RegelStand | null {
  if (!project) return null;
  const stand = regelSpeicher.get(project);
  if (!stand) return null;
  if (Date.now() > stand.gueltigBis && !laufendeAbfragen.has(project)) {
    void aktualisiereIgnoreRegeln(project);
  }
  return stand;
}

/**
 * Laedt die aktiven Regeln eines Projekts aus project_ignore_rules in den
 * Zwischenspeicher. Liefert die Anzahl der Regeln, bei einem Fehler -1.
 *
 * WICHTIG bei einem Datenbank-Fehler: der bisherige Stand bleibt stehen. Auf
 * "nichts ignorieren" zurueckzufallen waere gefaehrlich — der naechste Scan
 * zoege dann heruntergeladene Pakete in den Index. Lieber kurz veraltet als
 * kurz blind.
 */
/** P9-T27: eine aktive Regelzeile aus project_ignore_rules (Form der Abfrage unten). */
export interface IgnoreRegelZeile {
  pattern: string;
  modus: string;
  enabled?: boolean;
  befristet_offen: boolean;
  restsekunden: number | string | null;
}

/**
 * P9-T27 (Daemon ohne DB): austauschbare Quelle der Regelzeilen. Vorgabe null = PG
 * (ladeIgnoreRegelZeilen). Der Daemon im API-Weg setzt eine Quelle, die dieselben Zeilen ueber die
 * Synapse-API holt (POST /api/daemon/sync, aktion ignore_regeln -> serverseitig ladeIgnoreRegelZeilen).
 */
let regelQuelle: ((project: string) => Promise<IgnoreRegelZeile[]>) | null = null;
export function setzeIgnoreRegelQuelle(quelle: ((project: string) => Promise<IgnoreRegelZeile[]>) | null): void {
  regelQuelle = quelle;
}

/** Aktive Projektregeln und explizit abgeschaltete Standardregeln. */
export async function ladeIgnoreRegelZeilen(project: string): Promise<IgnoreRegelZeile[]> {
  const { getPool } = await import('../db/client.js');
  // eingeblendet_bis hebt eine Ausblend-Regel voruebergehend auf. Die Pruefung
  // laeuft ueber NOW() in der Datenbank, damit die Zeitrechnung an EINER Stelle
  // stattfindet und nicht von der Uhr des jeweiligen Prozesses abhaengt.
  const ergebnis = await getPool().query<IgnoreRegelZeile>(
    `SELECT pattern,
            modus,
            enabled,
            (modus = 'ausgeblendet' AND eingeblendet_bis IS NOT NULL AND eingeblendet_bis > NOW()) AS befristet_offen,
            CASE WHEN eingeblendet_bis > NOW()
                 THEN EXTRACT(EPOCH FROM (eingeblendet_bis - NOW()))
            END AS restsekunden
       FROM project_ignore_rules
      WHERE project = $1 AND (enabled OR (NOT locked AND pattern = ANY($2::text[])))
      ORDER BY sort_order, id`,
    [project, ABSCHALTBARE_STANDARD_IGNORES],
  );
  return ergebnis.rows;
}

export async function aktualisiereIgnoreRegeln(project: string): Promise<number> {
  if (!project) return -1;
  laufendeAbfragen.add(project);
  try {
    const ergebnis = { rows: await (regelQuelle ?? ladeIgnoreRegelZeilen)(project) };
    // Eine Regel mit laufender Frist zaehlt nicht zur Sichtbarkeitsmenge — genau
    // das ist die Einblendung.
    const sichtbarkeit = ergebnis.rows.filter(zeile => zeile.enabled !== false && !zeile.befristet_offen);
    const standardAus = ergebnis.rows.filter(zeile => istAbschaltbarerStandardIgnore(zeile.pattern) &&
      (zeile.enabled === false || zeile.befristet_offen)).map(zeile => zeile.pattern);
    // Laeuft demnaechst eine Frist ab, muss der Zwischenspeicher SPAETESTENS dann
    // erneuert werden. Sonst bliebe die Datei ueber das Fristende hinaus sichtbar,
    // und eine Zusage "eine Stunde" waere in Wahrheit "eine Stunde plus was der
    // Puffer noch haelt".
    const naechsteFrist = ergebnis.rows
      .map((zeile) => (zeile.restsekunden === null ? null : Number(zeile.restsekunden)))
      .filter((sek): sek is number => sek !== null && sek > 0)
      .sort((a, b) => a - b)[0];
    regelSpeicher.set(project, {
      standardAus,
      muster: sichtbarkeit.map((zeile) => zeile.pattern),
      gesperrt: ergebnis.rows.filter(zeile => zeile.enabled !== false && zeile.modus === 'gesperrt').map(zeile => zeile.pattern),
      geladenAm: Date.now(),
      gueltigBis:
        naechsteFrist !== undefined
          ? Date.now() + Math.min(naechsteFrist * 1000, REGEL_GUELTIGKEIT_MS)
          : Date.now() + REGEL_GUELTIGKEIT_MS,
    });
    return ergebnis.rows.length;
  } catch (error) {
    console.error(
      `[Synapse] Ignore-Regeln fuer "${project}" nicht ladbar, bisheriger Stand bleibt gueltig:`,
      (error as Error).message,
    );
    return -1;
  } finally {
    laufendeAbfragen.delete(project);
  }
}

/**
 * Verwirft den zwischengespeicherten Stand. Das Pflege-Tool ruft das nach jeder
 * Regel-Aenderung auf, damit sie im eigenen Prozess sofort wirkt; andere
 * Prozesse ziehen spaetestens nach REGEL_GUELTIGKEIT_MS nach.
 */
export function verwirfIgnoreRegeln(project?: string): void {
  if (project) regelSpeicher.delete(project);
  else regelSpeicher.clear();
}

/**
 * Prueft einen Pfad und sagt, WELCHE Regel ihn ignoriert.
 *
 * Beantwortet die Frage "warum sehe ich diese Datei nicht", ohne dass jemand
 * Ignore-Dateien von Hand durchsuchen muss. Genau daran ist am 2026-07-25 Zeit
 * verloren gegangen: die entscheidende Zeile war beim Lesen abgeschnitten, und
 * der Fehler wurde deshalb erst im Code gesucht statt in den Regeln.
 */
export function erklaereIgnore(
  projectPath: string,
  relativePath: string,
  project?: string,
): { ignoriert: boolean; regel: string | null; herkunft: 'standard' | 'gitignore' | 'datenbank' | null } {
  const quellen: Array<{ herkunft: 'standard' | 'gitignore' | 'datenbank'; muster: string[] }> = [
    { herkunft: 'standard', muster: wirksameStandardIgnores(project) },
  ];

  const gitignorePfad = path.join(projectPath, '.gitignore');
  if (fs.existsSync(gitignorePfad)) {
    try {
      quellen.push({
        herkunft: 'gitignore',
        muster: fs.readFileSync(gitignorePfad, 'utf-8').split('\n')
          .map((zeile) => zeile.trim())
          .filter((zeile) => zeile && !zeile.startsWith('#')),
      });
    } catch { /* nicht lesbar — dann eben ohne */ }
  }

  const ausDatenbank = gepufferteIgnoreRegeln(project);
  if (ausDatenbank?.length) quellen.push({ herkunft: 'datenbank', muster: ausDatenbank });

  // Die zuletzt zutreffende Regel gewinnt (gitignore-Semantik), deshalb wird
  // ueber alle Quellen durchgelaufen und der letzte Treffer behalten.
  let treffer: { regel: string; herkunft: 'standard' | 'gitignore' | 'datenbank' } | null = null;
  for (const quelle of quellen) {
    for (const muster of quelle.muster) {
      if (shouldIgnore(ignore().add(muster), relativePath)) {
        treffer = { regel: muster, herkunft: quelle.herkunft };
      }
    }
  }

  const ignoriert = shouldIgnore(loadGitignore(projectPath, project), relativePath);
  return {
    ignoriert,
    regel: ignoriert ? treffer?.regel ?? null : null,
    herkunft: ignoriert ? treffer?.herkunft ?? null : null,
  };
}

/**
 * P15-T36 (F3): Ist der Pfad GESPERRT, und durch welche Regel? Gleiche Entscheidung wie istGesperrt
 * (DEFAULT_IGNORES + Ausnahmen + Projektregeln modus 'gesperrt'), dazu die zuletzt zutreffende Regel
 * (gitignore-Semantik) samt Herkunft fuer die Fehlermeldung von files. Erwartet einen normalisierten,
 * projekt-relativen Pfad (die ignore-Lib wirft bei '../x' und absoluten Pfaden).
 */
export function erklaereSperre(
  relativePath: string,
  project?: string,
): { gesperrt: boolean; regel: string | null; herkunft: 'standard' | 'datenbank' | null } {
  if (!istGesperrt(relativePath, '', project)) return { gesperrt: false, regel: null, herkunft: null };
  const quellen: Array<['standard' | 'datenbank', readonly string[]]> = [
    ['standard', wirksameStandardIgnores(project)],
    ['datenbank', gepufferteSperrRegeln(project) ?? []],
  ];
  let treffer: { regel: string; herkunft: 'standard' | 'datenbank' } | null = null;
  for (const [herkunft, liste] of quellen) {
    for (const muster of liste) {
      if (!muster.startsWith('!') && shouldIgnore(ignore().add(muster), relativePath)) treffer = { regel: muster, herkunft };
    }
  }
  return { gesperrt: true, regel: treffer?.regel ?? null, herkunft: treffer?.herkunft ?? null };
}
