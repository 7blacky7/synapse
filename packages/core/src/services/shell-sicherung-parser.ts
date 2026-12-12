/**
 * P10-T35: lexikalische Shell-Struktur, KEINE Expansion/Evaluation/Ausführung.
 * Absichtlich begrenzte Grammatik: unauflösbare Konstrukte werden ausgewiesen.
 */
export type SicherungsShell = 'bash' | 'sh' | 'pwsh' | 'cmd';
export interface ShellWort { text: string; dynamisch: boolean; raw?: string; }
export interface ShellInlineSkript { workspace_testdatei?:boolean; testprojekt?:boolean;sprache:'node'|'python';text:string;expansion:boolean;argv_index?:number;cwd?:string; }
export interface ShellTextKommando { /** P10-T73: Zielargumente kommen aus stdin (xargs), statisch unbekannt. */ argumente_aus_stdin?: boolean; umgebungsquelle?:{pfad:string;sha256:string;testprojekt:boolean;port:string;datenbank:string};inline_skript?:ShellInlineSkript; skript_operation?:import('./shell-inline-pruefung.js').InlineOperation; argv: ShellWort[]; umleitungen: string[]; umleitungs_woerter?: ShellWort[]; zuweisungen?: ShellWort[]; shell?: SicherungsShell; nach?: string; }
export interface ShellTextBaum { kommandos: ShellTextKommando[]; ungeklart: string[]; komplex: boolean; }
import { parseShellText as parseShellTextCjs } from './shell-sicherung-parser.cjs';

export function parseShellText(text: string, shell: SicherungsShell = 'bash', tiefe = 0): ShellTextBaum {
  return parseShellTextCjs(text, shell, tiefe);
}
