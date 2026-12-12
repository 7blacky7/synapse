/**
 * P16-T15: Code-Intel als erste Stufe, danach gezielte TypeScript-Diagnosen im Worker.
 * PG und Plan-Schatten sind die Quelle; Platte liefert nur installierte Abhängigkeiten.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { getPool } from '../db/client.js';
import { getParserForFile } from '../parser/index.js';
import { getReferences } from './code-intel.js';
import { mitProjektCodeLeser, type CodeLeserDb } from './intel-bereich.js';
import type { QueryConfig, QueryResultRow } from 'pg';
import type { PruefDatei, PruefDateiOp } from './plan-befunde.js';
import type { FehlerBefund } from './fehlermuster-pruefung.js';
import { lesePlanPruefEinstellungen } from './plan-pruef-einstellungen.js';

export interface TypRohBefund extends FehlerBefund {
  op_index: number | null;
  agent_id: string | null;
  beteiligt?: number[];
}
export interface TypPruefung {
  status: 'fertig' | 'zeitlimit' | 'nicht_verfuegbar' | 'aus';
  pruefstand?: 'ungeprueft';
  dauer_ms: number;
  befunde: TypRohBefund[];
  altlasten: number;
  dateien: string[];
  hinweis?: string;
  vollstaendig: boolean;
  fehlende_module: string[];
  betroffene_aufrufer: string[];
  /** P16-T24 Debug: wo die TS-Stufe lief (nur noch der Pruef-Container). */
  ort?: 'pruefcontainer';
  /** P16-T24 Debug: Dauer am Ausfuehrungsort inkl. Transport (ms). */
  ort_ms?: number;
  /** P22-T314 Debug: Typstufe ausgelassen, weil der Pruef-Container nicht bereit war (User-Vorgabe 7613eaee). */
  pruefung?: 'uebersprungen';
  grund?: 'pruefcontainer_nicht_bereit';
  /** P22-T314 Debug: Zustand des Pruef-Containers (aus, startet, pause: ..., typen_zeitlimit_in_folge). */
  pruefcontainer?: string;
}
export interface TypAuftrag {
  project: string;
  root: string;
  quellen: Array<{ file_path: string; content: string }>;
  dateien: PruefDatei[];
  ziele: string[];
  budget_ms: number;
  basisvergleich: boolean;
}
const istTs = (p: string) => /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/.test(p);
type ContainerPruefer = (auftrag: TypAuftrag) => Promise<TypPruefung>;
let containerPruefer: ContainerPruefer | null = null;
/** P22-T314: gepufferter Bereitschaftszustand des Pruef-Containers (kein Roundtrip), von der API mitangemeldet. */
type ContainerBereit = () => { bereit: boolean; grund?: string };
let containerBereit: ContainerBereit | null = null;
const TYPEN_PAUSE_MS = 60_000;
let typenZeitlimits = { anzahl: 0, zuletzt: 0 };
/**
 * P16-T24: Die API meldet den dauerhaften Pruef-Container als Ausfuehrungsort an (rest-api pruef-container.ts).
 * Nie ein Projekt-Workspace (Regel regel-container-pruefcontainer-ein-container-workspace-nur-auf-anweisung).
 * null = abmelden. Prueflogik bleibt derselbe Core-Worker (typen-pruefung-worker.ts).
 */
export function registriereTypContainerPruefer(pruefer: ContainerPruefer | null, bereit?: ContainerBereit): void {
  containerPruefer = pruefer;
  containerBereit = pruefer ? bereit ?? null : null;
  typenZeitlimits = { anzahl: 0, zuletzt: 0 };
}
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

function leeresErgebnis(status: TypPruefung['status'], hinweis?: string): TypPruefung {
  return { status, dauer_ms: 0, befunde: [], altlasten: 0, dateien: [], vollstaendig: status === 'fertig', fehlende_module: [], betroffene_aufrufer: [], ...(hinweis ? { hinweis } : {}) };
}

function merkeTypStatus(stand: typeof typenZeitlimits, status: TypPruefung['status']): void {
  if (status !== 'zeitlimit') {
    stand.anzahl = 0;
    return;
  }
  const jetzt = Date.now();
  stand.anzahl = jetzt - stand.zuletzt < TYPEN_PAUSE_MS ? stand.anzahl + 1 : 1;
  stand.zuletzt = jetzt;
}

function typPruefungUebersprungen(grund: string, start: number): TypPruefung {
  return { ...leeresErgebnis('nicht_verfuegbar', `Typen ungeprüft: Prüfcontainer oder Prüfknoten nicht bereit (${grund}).`),
    pruefstand: 'ungeprueft', pruefung: 'uebersprungen', grund: 'pruefcontainer_nicht_bereit',
    pruefcontainer: grund, dauer_ms: Date.now() - start };
}

function opFuer(datei: PruefDatei, zeile: number): PruefDateiOp | undefined {
  const passend = datei.ops.filter(o => o.spannen.some(([s,e]) => s < e ? zeile > s && zeile <= e : Math.abs(zeile - s) <= 1));
  return (passend.length ? passend : datei.ops).at(-1);
}

function aufrufAnzahlen(inhalt: string, pfad: string, name: string, zeile: number): number[] {
  const sf = ts.createSourceFile(pfad, inhalt, ts.ScriptTarget.Latest, true,
    pfad.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const zahlen: number[] = [];
  const gehe = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name
      && sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1 === zeile
      && !n.arguments.some(ts.isSpreadElement)) zahlen.push(n.arguments.length);
    ts.forEachChild(n, gehe);
  };
  gehe(sf);
  return zahlen;
}

function parameterbereiche(sf: ts.SourceFile, name: string): Array<{ min: number; max: number }> {
  const signaturen: ts.SignatureDeclaration[] = [];
  for (const statement of sf.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) signaturen.push(statement);
    if (!ts.isVariableStatement(statement)) continue;
    for (const variable of statement.declarationList.declarations) {
      const init = variable.initializer;
      if (ts.isIdentifier(variable.name) && variable.name.text === name && init &&
        (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) signaturen.push(init);
    }
  }
  // Überladungen sind die Aufrufsignaturen, die Implementierung ist nur der Fallback ohne Überladungen.
  const ueberladungen = signaturen.filter(s => ts.isFunctionDeclaration(s) && !s.body);
  return (ueberladungen.length ? ueberladungen : signaturen).map(s => {
    const parameter = s.parameters.filter(p => !ts.isIdentifier(p.name) || p.name.text !== 'this');
    let min = 0;
    for (const [i, p] of parameter.entries()) {
      if (!p.questionToken && !p.initializer && !p.dotDotDotToken) min = i + 1;
    }
    return { min, max: parameter.some(p => p.dotDotDotToken) ? Infinity : parameter.length };
  });
}

class TypZeitlimit extends Error {}

function typRestzeit(ende: number): number {
  const rest = ende - Date.now();
  if (rest <= 0) throw new TypZeitlimit();
  return rest;
}

async function innerhalbTypbudget<T>(ende: number, lauf: () => Promise<T>): Promise<T> {
  const rest = typRestzeit(ende);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const zeitlimit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new TypZeitlimit()), rest);
    });
    return await Promise.race([lauf(), zeitlimit]);
  } finally {
    clearTimeout(timer);
  }
}

type TypQuery = QueryConfig & { query_timeout: number };

async function mitTypLeser<T>(ende: number, arbeite: (leser: CodeLeserDb) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  let begonnen = false;
  let defekt = false;
  try {
    const begin: TypQuery = { text: 'BEGIN READ ONLY', query_timeout: typRestzeit(ende) };
    defekt = true;
    await client.query(begin);
    begonnen = true;
    defekt = false;
    const leser: CodeLeserDb = {
      async query<Row extends QueryResultRow>(text: string, values?: unknown[]) {
        const rest = typRestzeit(ende);
        const timeout: TypQuery = {
          text: "SELECT set_config('statement_timeout', $1, true)",
          values: [String(rest)],
          query_timeout: rest,
        };
        await client.query(timeout);
        const abfrage: TypQuery = { text, values, query_timeout: typRestzeit(ende) + 100 };
        return client.query<Row>(abfrage);
      },
    };
    return await arbeite(leser);
  } finally {
    if (begonnen) {
      const rollback: TypQuery = { text: 'ROLLBACK', query_timeout: 1000 };
      await client.query(rollback).catch(() => { defekt = true; });
    }
    client.release(defekt);
  }
}

/** Gleicher Parser und derselbe Referenz-Leser wie code_intel; Schatten wird nur im Speicher geparst. */
async function intelStufe(project: string, dateien: PruefDatei[], quellen: Map<string,string>, leser: CodeLeserDb, ende: number) {
  const befunde: TypRohBefund[] = [];
  const callerCache = new Map<string, ReturnType<NonNullable<ReturnType<typeof getParserForFile>>['parse']> | undefined>();
  const ziele = new Set(dateien.filter(d => istTs(d.file_path)).map(d => d.file_path));
  for (const datei of dateien.filter(d => istTs(d.file_path))) {
    typRestzeit(ende);
    const parser = getParserForFile(datei.file_path, datei.basis || datei.ergebnis);
    if (!parser) continue;
    const alt = parser.parse(datei.basis, datei.file_path).symbols.filter(s => s.is_exported && s.name);
    const neu = datei.geloescht ? [] : parser.parse(datei.ergebnis, datei.file_path).symbols.filter(s => s.is_exported && s.name);
    const skriptart = datei.file_path.endsWith('.tsx') ? ts.ScriptKind.TSX : undefined;
    const basisAst = ts.createSourceFile(datei.file_path, datei.basis, ts.ScriptTarget.Latest, true, skriptart);
    const schattenAst = ts.createSourceFile(datei.file_path, datei.ergebnis, ts.ScriptTarget.Latest, true, skriptart);
    for (const sym of alt) {
      typRestzeit(ende);
      const nach = neu.find(s => s.name === sym.name && s.symbol_type === sym.symbol_type);
      const alterTyp = sym.symbol_type === 'function' ? '' : datei.basis.split('\n').slice(sym.line_start-1,sym.line_end??sym.line_start).join('\n');
      const neuerTyp = nach?.symbol_type === 'function' ? '' : nach ? datei.ergebnis.split('\n').slice(nach.line_start-1,nach.line_end??nach.line_start).join('\n') : '';
      if (nach && alterTyp === neuerTyp && JSON.stringify([sym.params,sym.return_type,sym.value]) === JSON.stringify([nach.params,nach.return_type,nach.value])) continue;
      const altParameter = sym.symbol_type === 'function' && nach ? parameterbereiche(basisAst, sym.name!) : [];
      const neuParameter = sym.symbol_type === 'function' && nach ? parameterbereiche(schattenAst, sym.name!) : [];
      const parameterGeaendert = altParameter.length > 0 && neuParameter.length > 0 &&
        JSON.stringify(altParameter) !== JSON.stringify(neuParameter);
      const passt = (n: number, grenzen: Array<{ min: number; max: number }>) =>
        grenzen.some(({ min, max }) => n >= min && n <= max);
      const ids = (await leser.query<{id:string}>(
        'SELECT id::text FROM code_symbols WHERE project=$1 AND file_path=$2 AND name=$3',
        [project,datei.file_path,sym.name])).rows.map(r => r.id);
      const refs = await getReferences(project, sym.name!, false, 0);
      for (const ref of refs.references.filter(r => r.file_path !== datei.file_path && r.symbol_id && ids.includes(String(r.symbol_id)))) {
        typRestzeit(ende);
        ziele.add(ref.file_path);
        const caller = dateien.find(d => d.file_path === ref.file_path);
        if (caller?.geloescht) continue;
        const text = caller?.ergebnis ?? quellen.get(ref.file_path);
        if (text === undefined) continue;
        const name = ref.via_alias ?? sym.name!;
        // Bereits im selben Plan angepasste Aufrufer/Importe erzeugen keinen veralteten Hinweis.
        if (!callerCache.has(ref.file_path)) callerCache.set(ref.file_path,getParserForFile(ref.file_path,text)?.parse(text,ref.file_path));
        const parsed = callerCache.get(ref.file_path);
        const verwendung = parsed?.references.find(r => r.symbol_name === name && r.line_number === ref.line_number)
          ?? parsed?.symbols.find(s => s.symbol_type === 'import' && s.line_start === ref.line_number
            && (s.name === name || s.params?.includes(name)));
        const aufrufe = parameterGeaendert ? aufrufAnzahlen(text,ref.file_path,name,ref.line_number) : [];
        const entfernt = !nach && !!verwendung;
        const anzahl = aufrufe.some(n => passt(n, altParameter) && !passt(n, neuParameter));
        if (!entfernt && !anzahl) continue;
        const op = opFuer(datei,nach?.line_start ?? sym.line_start);
        if (!op) continue;
        befunde.push({
          quelle:'typen', pruefer:'code_intel:signaturen@1', severity:'warning',
          datei:ref.file_path, zeilen:[ref.line_number,ref.line_number],
          code:entfernt ? 'INTEL_EXPORT_ENTFERNT' : 'INTEL_PARAMETERZAHL',
          was:entfernt ? 'Entfernter Export ' + sym.name + ' wird hier noch verwendet.'
            : 'Aufruf von ' + sym.name + ' passt nicht zur geänderten Parameterzahl.',
          warum:'Vergleich der Code-Intel-Symbole im Basis- und Plan-Schattenstand mit den verknüpften Referenzen.',
          wie:'Import beziehungsweise Aufruf zusammen mit der geänderten Signatur anpassen.',
          wo:[], op_index:op.op_index, agent_id:op.agent_id,
          entstanden_bei:{op_index:op.op_index,zeilen:[Math.max(1,(op.spannen[0]?.[0] ?? 0)+1),Math.max(1,op.spannen[0]?.[1] ?? 1)]},
        });
      }
    }
  }
  return { befunde, ziele:[...ziele] };
}


/** checkJs folgt relativen extends aus demselben PG-Snapshot; keine Dateien vom Rechner. */
export function checkJsAusPg(file:string,quellen:Map<string,string>):boolean {
  const lies=(p:string,besucht=new Set<string>()):boolean=>{
    if(besucht.has(p)) return false;besucht.add(p);
    const text=quellen.get(p);if(text===undefined)return false;
    const c=ts.parseConfigFileTextToJson(p,text).config;
    if(!c || c.compilerOptions?.checkJs!==undefined) return c?.compilerOptions?.checkJs===true;
    const parents=Array.isArray(c.extends)?c.extends:[c.extends];
    return parents.filter((x:unknown):x is string=>typeof x==='string' && x.startsWith('.')).some((x:string)=>{
      const rel=path.posix.normalize(path.posix.join(path.posix.dirname(p),x));
      return lies(rel.endsWith('.json')?rel:rel+'.json',besucht);
    });
  };
  for(let dir=path.posix.dirname(file);;dir=path.posix.dirname(dir)){
    const config=dir==='.'?'tsconfig.json':dir+'/tsconfig.json';
    if(quellen.has(config))return lies(config);
    if(dir==='.')return false;
  }
}

/** Typprüfung ergänzt vorhandene Befunde. Abschalten betrifft nur Stufe 2; Code-Intel bleibt aktiv. */
export async function pruefePlanTypen(project: string, dateien: PruefDatei[], basisvergleich = true, opt: { budget_ms?: number } = {}): Promise<TypPruefung | null> {
  if (!dateien.some(d => istTs(d.file_path))) return null;
  const start = Date.now();
  const aktiv = process.env.FEHLERPRUEFUNG_TYPEN !== '0';
  const zeitlimits = typenZeitlimits;
  if (aktiv && containerPruefer) {
    // Der gemeinsame Prüfpfad erfasst auch Zeitlimits des Prüfknotens und der Vorbereitung.
    if (zeitlimits.anzahl >= 2 && start - zeitlimits.zuletzt < TYPEN_PAUSE_MS) {
      return typPruefungUebersprungen('typen_zeitlimit_in_folge', start);
    }
    let b: { bereit: boolean; grund?: string };
    try { b = containerBereit?.() ?? { bereit: true }; }
    catch (err) { b = { bereit: false, grund: (err as Error).message }; }
    if (!b.bereit) return typPruefungUebersprungen(b.grund ?? 'unbekannt', start);
  }
  // P22-T199: Budget aus der Einstellung typen_ms (projekt > global > Env FEHLERPRUEFUNG_TYPEN_MS > Standard 5000).
  // P22-T314: opt.budget_ms kappt es (code_intel: code_intel_typen_ms), die files-Plan-Pruefung behaelt typen_ms.
  const eingestellt = (await lesePlanPruefEinstellungen(project)).typen_ms.wert;
  const ms = typeof opt.budget_ms === 'number' && opt.budget_ms > 0 ? Math.min(eingestellt, opt.budget_ms) : eingestellt;
  const ende = start + ms;
  let intel: Awaited<ReturnType<typeof intelStufe>> = { befunde:[],ziele:[] };
  try {
    const resultat = await innerhalbTypbudget(ende, async () => {
      const daten = await mitTypLeser(ende, async leser => {
        // Keine Quelltexte aus dem FS: gleiches Ergebnis im API- und Daemon-Schreibweg.
        const rows = (await leser.query<{file_path:string;content:string;file_type:string}>(
          "SELECT file_path, content, file_type FROM code_files WHERE project=$1 AND deleted_at IS NULL AND ignored=false AND content IS NOT NULL AND file_path ~ '\\.(json|[cm]?[jt]sx?)$' ORDER BY file_path",
          [project])).rows;
        const quellen = new Map(rows.map(r => [r.file_path,r.content]));
        for (const d of dateien) if (/\.json$/.test(d.file_path)) {
          if (d.geloescht) quellen.delete(d.file_path); else quellen.set(d.file_path,d.ergebnis);
        }
        // JS nur bei checkJs des nächstgelegenen Paket-tsconfig (einschließlich extends).
        const unterstuetzt = dateien.filter(d => {
          // P16-T15/26209: ohne indexierten Paketkontext wird keine Typstufe versucht.
          // Syntax-/Musterantworten solcher Dateien bleiben dadurch bytegleich.
          let paketKontext = false;
          for (let dir = path.posix.dirname(d.file_path);; dir = path.posix.dirname(dir)) {
            const config = dir === '.' ? 'tsconfig.json' : dir + '/tsconfig.json';
            if (quellen.has(config)) { paketKontext = true; break; }
            if (dir === '.') break;
          }
          if (!paketKontext) return false;
          const typ = rows.find(r=>r.file_path===d.file_path)?.file_type ?? path.extname(d.file_path).slice(1);
          return ['ts','tsx','mts','cts'].includes(typ) || ['js','mjs','cjs'].includes(typ) && checkJsAusPg(d.file_path,quellen);
        });
        if (!unterstuetzt.length) return null;
        const merkmale = basisvergleich
          ? await mitProjektCodeLeser(leser, () => intelStufe(project, unterstuetzt, quellen, leser, ende))
          : { befunde: [], ziele: unterstuetzt.map(d => d.file_path) };
        const roots = aktiv && containerPruefer
          ? (await leser.query<{ path: string }>('SELECT path FROM projects WHERE name=$1 AND path IS NOT NULL', [project])).rows
          : [];
        return { rows, unterstuetzt, merkmale, roots };
      });
      if (!daten) return null;
      intel = daten.merkmale;
      const betroffene = (dateien: PruefDatei[]) => intel.ziele.filter(p => !dateien.some(d => d.file_path === p));
      if (!aktiv) return { ...leeresErgebnis('aus'), befunde: intel.befunde, dateien: intel.ziele,
        betroffene_aufrufer: betroffene(dateien), dauer_ms: Date.now() - start };
      const root = daten.roots.map(r => r.path).find(p => path.isAbsolute(p) && existsSync(path.join(p, 'node_modules')))
        ?? path.resolve('/__synapse_typen__', sha(project).slice(0, 16));
      const auftrag = { project, root, quellen: daten.rows, dateien, ziele: intel.ziele, budget_ms: typRestzeit(ende), basisvergleich };
      const ergebnis = containerPruefer ? await containerPruefer(auftrag)
        : leeresErgebnis('nicht_verfuegbar', 'Pruef-Container nicht angemeldet; Typstufe ausgelassen (kein Ersatzweg, keine Sperre).');
      return { ...ergebnis,
        ...(ergebnis.status === 'zeitlimit' || ergebnis.status === 'nicht_verfuegbar' ? { pruefstand: 'ungeprueft' as const } : {}),
        dateien: intel.ziele, befunde: [...intel.befunde, ...ergebnis.befunde], dauer_ms: Date.now() - start,
        betroffene_aufrufer: betroffene(daten.unterstuetzt) };
    });
    if (aktiv && resultat) merkeTypStatus(zeitlimits, resultat.status);
    return resultat;
  } catch (err) {
    const zeitlimit = err instanceof TypZeitlimit || (err as { code?: string })?.code === '57014';
    if (aktiv) merkeTypStatus(zeitlimits, zeitlimit ? 'zeitlimit' : 'nicht_verfuegbar');
    return { ...leeresErgebnis(zeitlimit ? 'zeitlimit' : 'nicht_verfuegbar',
      zeitlimit ? 'Typen ungeprüft: Zeitbudget der Typstufe erreicht.' : (err as Error).message),
      ...(zeitlimit ? { pruefstand: 'ungeprueft' as const } : {}),
      befunde: intel.befunde, dateien: intel.ziele, dauer_ms: Date.now() - start };
  }
}
