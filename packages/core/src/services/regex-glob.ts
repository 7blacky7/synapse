/**
 * P6-T54 Schritt 2/3: dateiuebergreifende Regex-Ersetzung in EINEM Plan.
 * Eine Op search_replace mit regex:true, deren file_path ein Glob ist (*, **, ?), wird beim plan() in konkrete Ops je Datei
 * aufgeloest (expandiereMusterOps, aufgerufen in file-batch.ts planBatch VOR normalisiereOps):
 *   - Kandidaten: Textdateien des Projekts aus code_files (content vorhanden, kein NUL-Byte). code_files enthaelt nur indexierte,
 *     also nicht ignorierte Dateien (Ignore-Regeln des FileWatchers).
 *   - Je Datei laeuft regexErsetzen trocken (Zeitlimit je Datei); nur Dateien mit mindestens einem Treffer werden zu Ops
 *     (search_replace, regex:true, replace_all:true, flags/task_id/reason uebernommen).
 *   - Obergrenze: mehr als REGEX_GLOB_MAX_TREFFER Treffer gesamt bzw. mehr als REGEX_GLOB_MAX_DATEIEN Dateien -> Fehler
 *     regex_glob_obergrenze mit Trefferliste je Datei; mit bestaetigt:true an der Op wird trotzdem geplant.
 *   - 0 Treffer in allen Dateien -> Fehler regex_glob_kein_treffer (nichts geplant).
 * Vorschau: Die aufgeloesten Ops erscheinen im Plan wie normale Ops; ihr context nennt Trefferzahl und Zeilen, der Plan-Diff zeigt
 * vorher/nachher. Ohne Glob-Zeichen oder ohne regex:true bleibt die Op unveraendert (Bestand).
 */
import { getPool } from '../db/client.js';
import { regexErsetzen } from './regex-ersetzung.js';

export const REGEX_GLOB_MAX_TREFFER = 500;
export const REGEX_GLOB_MAX_DATEIEN = 200;

export class RegexGlobFehler extends Error {
  constructor(public code: 'regex_glob_obergrenze' | 'regex_glob_kein_treffer' | 'regex_glob_fehler', message: string, public details: Record<string, unknown> = {}) { super(message); }
}

export function istGlob(pfad: unknown): pfad is string {
  return typeof pfad === 'string' && /[*?]/.test(pfad);
}

/** Glob -> RegExp: ** beliebig viele Ordner, * innerhalb eines Pfadteils, ? genau ein Zeichen. */
export function globZuRegex(glob: string): RegExp {
  let r = '';
  const g = glob.replace(/\\/g, '/').replace(/^\.?\//, '');
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') { r += g[i + 2] === '/' ? '(?:.*/)?' : '.*'; i += g[i + 2] === '/' ? 2 : 1; }
      else r += '[^/]*';
    } else if (c === '?') r += '[^/]';
    else r += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + r + '$');
}

interface MusterOp {
  file_path?: string; action?: string; regex?: boolean; flags?: string; search?: string; replace?: string;
  task_id?: string; reason?: string; bestaetigt?: boolean; replace_all?: boolean;
}

export async function expandiereMusterOps<T extends MusterOp>(project: string, ops: T[]): Promise<T[]> {
  if (!ops.some((o) => o.action === 'search_replace' && o.regex === true && istGlob(o.file_path))) return ops;
  const aus: T[] = [];
  for (const op of ops) {
    if (!(op.action === 'search_replace' && op.regex === true && istGlob(op.file_path))) { aus.push(op); continue; }
    if (typeof op.search !== 'string' || typeof op.replace !== 'string') throw new RegexGlobFehler('regex_glob_fehler', 'search_replace (regex, Glob): search und replace sind Pflicht.');
    const re = globZuRegex(op.file_path as string);
    const { rows } = await getPool().query<{ file_path: string; content: string }>(
      `SELECT file_path, content FROM code_files WHERE project = $1 AND content IS NOT NULL ORDER BY file_path`, [project]);
    const treffer: Array<{ file_path: string; count: number; lines: number[] }> = [];
    for (const z of rows) {
      if (!re.test(z.file_path) || z.content.includes('\u0000')) continue;
      const rx = regexErsetzen(z.content, op.search, op.replace, { flags: op.flags, replaceAll: true });
      if (rx.ok) treffer.push({ file_path: z.file_path, count: rx.count, lines: rx.lines.slice(0, 20) });
      else if (rx.code !== 'no_match') {
        throw new RegexGlobFehler('regex_glob_fehler', `search_replace (regex, Glob ${op.file_path}) in ${z.file_path}: ${rx.error}`, { file_path: z.file_path, code: rx.code });
      }
    }
    const gesamt = treffer.reduce((s, t) => s + t.count, 0);
    if (treffer.length === 0) {
      throw new RegexGlobFehler('regex_glob_kein_treffer', `search_replace (regex, Glob ${op.file_path}): kein Treffer in ${rows.filter((z) => re.test(z.file_path)).length} passenden Dateien - nichts geplant.`);
    }
    if ((gesamt > REGEX_GLOB_MAX_TREFFER || treffer.length > REGEX_GLOB_MAX_DATEIEN) && op.bestaetigt !== true) {
      throw new RegexGlobFehler('regex_glob_obergrenze',
        `search_replace (regex, Glob ${op.file_path}): ${gesamt} Treffer in ${treffer.length} Dateien ueber der Obergrenze (${REGEX_GLOB_MAX_TREFFER} Treffer / ${REGEX_GLOB_MAX_DATEIEN} Dateien) - nichts geplant. Trefferliste pruefen und die Op mit bestaetigt:true erneut planen oder das Muster enger fassen.`,
        { treffer: treffer.slice(0, 50), gesamt, dateien: treffer.length });
    }
    for (const t of treffer) {
      const rest: T = { ...op };
      delete rest.bestaetigt;
      aus.push({ ...rest, file_path: t.file_path, replace_all: true,
        reason: (op.reason ? op.reason + ' ' : '') + `[regex-glob ${op.file_path}: ${t.count} Treffer, Zeilen ${t.lines.join(', ')}]` } as unknown as T);
    }
  }
  return aus;
}
