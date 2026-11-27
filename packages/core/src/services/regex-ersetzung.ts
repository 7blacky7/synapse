/**
 * P6-T54 Schritt 1 (User 26.11.2026 "Dann mach das doch einfach mit Regex"): Regex-Ersetzung fuer files search_replace und
 * search_replace_batch (Op-/Edit-Feld regex:true, optional flags).
 * - Ausfuehrung in node:vm mit Zeitlimit: katastrophale Rueckverfolgung bricht mit regex_zeitlimit ab, statt den Prozess zu blockieren.
 *   Grenze: Env SYNAPSE_FILES_REGEX_MS (Standard 2000 ms).
 * - Ersatz mit Gruppen ($1, $<name>, $&) NUR bei regex:true; bei regex:false bleibt der Ersatz woertlich (P2-T265, unveraendert).
 * - Eindeutigkeit wie P15-T10: ohne replace_all genau ein Treffer, mit replace_all mindestens einer; sonst ok:false und nichts
 *   ersetzt. Leere Treffer (Laenge 0) werden abgewiesen (regex_leerer_treffer), Treffer ueber REGEX_MAX_TREFFER ebenso.
 * - Flags: i, m, s, u, y erlaubt; g setzt files selbst.
 * - vorschau: je Treffer Zeile und Zeilentext vorher (max. 20) fuer die Plan-Vorschau.
 */
import vm from 'node:vm';

const envMs = Number(process.env.SYNAPSE_FILES_REGEX_MS);
export const REGEX_ZEITLIMIT_MS = Number.isFinite(envMs) && envMs > 0 ? Math.floor(envMs) : 2000;
export const REGEX_MAX_TREFFER = 5000;
const ERLAUBTE_FLAGS = /^[imsuy]*$/;
const VORSCHAU_MAX = 20;

export type RegexFehlerCode = 'regex_ungueltig' | 'regex_flags_ungueltig' | 'regex_zeitlimit' | 'regex_leerer_treffer' | 'regex_zu_viele_treffer'
  | 'no_match' | 'multiple_matches';

export interface RegexErgebnis {
  ok: boolean;
  content: string;
  count: number;
  lines: number[];
  code?: RegexFehlerCode;
  error?: string;
  vorschau?: Array<{ line: number; vorher: string }>;
}

function zeilenStarts(content: string): number[] {
  const s = [0];
  for (let i = content.indexOf('\n'); i !== -1; i = content.indexOf('\n', i + 1)) s.push(i + 1);
  return s;
}
function zeileZu(starts: number[], index: number): number {
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= index) lo = mid; else hi = mid - 1; }
  return lo + 1;
}
const fehl = (content: string, code: RegexFehlerCode, error: string, count = 0, lines: number[] = []): RegexErgebnis =>
  ({ ok: false, content, count, lines, code, error });

export function regexErsetzen(content: string, muster: string, replace: string,
  o: { flags?: string; replaceAll?: boolean; zeitlimitMs?: number; maxTreffer?: number } = {}): RegexErgebnis {
  const flags = (o.flags ?? '').replace(/g/g, '');
  if (!ERLAUBTE_FLAGS.test(flags)) return fehl(content, 'regex_flags_ungueltig', `Regex-Flags "${o.flags}" nicht erlaubt (nur i, m, s, u, y; g setzt files selbst) - nichts geschrieben.`);
  let re: RegExp;
  try { re = new RegExp(muster, flags + 'g'); } catch (e) {
    return fehl(content, 'regex_ungueltig', `Regex ungueltig: ${e instanceof Error ? e.message : String(e)} - nichts geschrieben.`);
  }
  const limit = o.zeitlimitMs ?? REGEX_ZEITLIMIT_MS;
  const max = o.maxTreffer ?? REGEX_MAX_TREFFER;
  let lauf: { starts: number[]; leer: boolean; out: string };
  try {
    lauf = vm.runInNewContext(
      `(() => { const starts = []; let leer = false; let m; re.lastIndex = 0;
        while ((m = re.exec(s)) !== null) { if (m[0] === '') { leer = true; break; } starts.push(m.index); if (starts.length > max) break; }
        re.lastIndex = 0;
        const out = !leer && starts.length > 0 && starts.length <= max && (alle || starts.length === 1) ? s.replace(re, r) : s;
        return { starts, leer, out }; })()`,
      { re, s: content, r: replace, max, alle: o.replaceAll === true }, { timeout: limit });
  } catch (e) {
    const code = (e as { code?: string } | null)?.code;
    if (code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') {
      return fehl(content, 'regex_zeitlimit', `Regex hat das Zeitlimit von ${limit} ms ueberschritten (Rueckverfolgung?) - nichts geschrieben. Muster enger fassen (z. B. ohne verschachtelte Quantoren).`);
    }
    return fehl(content, 'regex_ungueltig', `Regex-Ausfuehrung fehlgeschlagen: ${e instanceof Error ? e.message : String(e)} - nichts geschrieben.`);
  }
  if (lauf.leer) return fehl(content, 'regex_leerer_treffer', `Regex /${muster}/ trifft eine leere Stelle (Laenge 0) - nichts geschrieben. Muster so fassen, dass jeder Treffer mindestens ein Zeichen umfasst.`);
  const st = zeilenStarts(content);
  const lines = [...new Set(lauf.starts.map((i) => zeileZu(st, i)))];
  const count = lauf.starts.length;
  if (count > max) return fehl(content, 'regex_zu_viele_treffer', `Regex /${muster}/ hat mehr als ${max} Treffer - nichts geschrieben. Muster enger fassen.`, count, lines.slice(0, 30));
  if (count === 0) return fehl(content, 'no_match', `Regex /${muster}/${flags} trifft 0-mal - nichts geschrieben. Muster gegen den aktuellen Dateiinhalt pruefen (code_intel file / files read).`);
  if (count > 1 && o.replaceAll !== true) {
    const z = lines.length > 30 ? `${lines.slice(0, 30).join(', ')}, ...` : lines.join(', ');
    return fehl(content, 'multiple_matches', `Regex /${muster}/${flags} trifft ${count}-mal (Zeilen ${z}) - nichts geschrieben. Muster eindeutig machen oder replace_all:true setzen, wenn alle ${count} Stellen ersetzt werden sollen.`, count, lines);
  }
  const alleZeilen = content.split('\n');
  const vorschau = lines.slice(0, VORSCHAU_MAX).map((line) => ({ line, vorher: (alleZeilen[line - 1] ?? '').slice(0, 300) }));
  return { ok: true, content: lauf.out, count, lines, vorschau };
}
