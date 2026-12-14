/**
 * P29-T15: reine Logik fuer das Login-Terminal JE CLI im Dialog 'Container hinzufuegen' (Claude Code, Codex CLI, Antigravity).
 * Ohne Netz und Oberflaeche (node --experimental-strip-types testbar), daher nur Typ-Importe. Der Transport ist immer ein Runtime-Terminal
 * (POST /api/agent-runtimes/:runtime/terminal) im GEMEINSAMEN Container: Antigravity (agy) hat keine eigene Runtime und laeuft ueber das
 * Terminal der claude-Runtime im selben Container (exec mit denselben HOME-Bindungen).
 */
import type { AgentRuntimeName } from '../api/agent-runtime';

export type TerminalCli = AgentRuntimeName | 'agy';
/** Ergebnis von `agy login --status` im Container (Server, nur lesend): ja | nein | unbekannt | binary_fehlt. */
export type AgyAnmeldung = 'ja' | 'nein' | 'unbekannt' | 'binary_fehlt';

/** Wert von CLI_CONTAINER_NAME (cli-container-logik.ts); hier dupliziert, damit diese Datei ohne Importe testbar bleibt. */
const CLI_CONTAINER = 'synapse-runtime-cli';

export const TERMINAL_TRANSPORT: Record<TerminalCli, AgentRuntimeName> = { claude: 'claude', codex: 'codex', agy: 'claude' };
export const TERMINAL_NAME: Record<TerminalCli, string> = { claude: 'Claude Code', codex: 'Codex CLI', agy: 'Antigravity' };

/** Nachtrag (User 14.12.): ein Terminal im gemeinsamen Container reicht, wenn die Beschriftung stimmt; die Login-Vorschlaege je CLI sind eine Auswahl. */
export interface LoginOption { id: TerminalCli; label: string; befehl: string }
/** Kommandos wie bisher in CodexTerminal (Codex im Container ohne Browser: device-auth). */
export const LOGIN_AUSWAHL: LoginOption[] = [
  { id: 'claude', label: 'Claude Code', befehl: 'claude auth login' },
  { id: 'codex', label: 'Codex CLI', befehl: 'codex login --device-auth' },
  { id: 'agy', label: 'Antigravity', befehl: 'agy login' },
];
export interface ContainerTerminal { titel: string; logins: LoginOption[]; auswahl?: TerminalCli }
/** Titel des Terminals: im gemeinsamen Container 'Terminal · synapse-runtime-cli' (nicht Claude-spezifisch), sonst 'Login-Terminal · <CLI>'. */
export function terminalTitel(g: { name: string }, cli: TerminalCli): string {
  return g.name === CLI_CONTAINER ? 'Terminal · ' + g.name : 'Login-Terminal · ' + TERMINAL_NAME[cli];
}

interface CliKurz { runtime: AgentRuntimeName; installed: boolean; authentication: { status: string } }
interface GruppeKurz { name: string; clis: CliKurz[] }

/** Gehoert das Terminal dieser CLI zu dieser Container-Karte? agy nur im gemeinsamen Container (mit claude-Transport). */
export function terminalGehoert(g: GruppeKurz, cli: TerminalCli): boolean {
  if (cli === 'agy') return g.name === CLI_CONTAINER && g.clis.some((s) => s.runtime === 'claude');
  return g.clis.some((s) => s.runtime === cli);
}

/** Hauptknopf 'Login-Terminal': zuerst Claude/Codex mit offener Anmeldung, dann Antigravity (nur gemeinsamer Container, Anmeldung 'nein'), sonst die erste installierte CLI. */
export function ersteOffeneAnmeldung(g: GruppeKurz, agy: AgyAnmeldung | undefined): TerminalCli {
  if (!g.clis.length) return 'claude';
  const offen = g.clis.filter((s) => s.installed && s.authentication.status !== 'authenticated');
  if (offen.length) return offen[0].runtime;
  if (g.name === CLI_CONTAINER && agy === 'nein' && g.clis.some((s) => s.runtime === 'claude')) return 'agy';
  return (g.clis.find((s) => s.installed) ?? g.clis[0]).runtime;
}

/** Knopf in der CLI-Zeile: immer ein Terminal dieser CLI (nicht nur bei offener Anmeldung); 'Anmelden' hervorgehoben, sonst 'Login-Terminal'. */
export function loginKnopf(installiert: boolean, authStatus: string, containerZustand: string): { sichtbar: boolean; primaer: boolean; text: string } {
  const primaer = authStatus !== 'authenticated';
  return { sichtbar: installiert && containerZustand !== 'nicht_angelegt', primaer, text: primaer ? 'Anmelden' : 'Login-Terminal' };
}

/** Zeitstempel der zwischengespeicherten Anmeldeprobe fuer die Zeile ('geprüft 08:15'); ohne gueltiges Datum null. */
export function geprueftText(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return 'geprüft ' + d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
}

export type AgyTon = 'ok' | 'warn' | 'leer' | 'fehler';

/** Zeile Antigravity: Anmeldestatus und Knopf. Ohne laufenden Container und bei fehlender agy-Datei kein Terminal-Knopf. */
export function agyAnsicht(anmeldung: AgyAnmeldung | undefined, containerZustand: string): { text: string; ton: AgyTon; knopf: string | null; primaer: boolean } {
  const laeuft = containerZustand === 'laeuft' || containerZustand === 'bereit';
  const a = anmeldung ?? 'unbekannt';
  const text = a === 'ja' ? 'angemeldet' : a === 'nein' ? 'Anmeldung offen' : a === 'binary_fehlt' ? 'agy fehlt im Image' : 'nicht geprüft';
  const ton: AgyTon = a === 'ja' ? 'ok' : a === 'nein' ? 'warn' : a === 'binary_fehlt' ? 'fehler' : 'leer';
  const knopf = a === 'binary_fehlt' ? null : a === 'nein' ? 'Anmelden' : 'Login-Terminal';
  return { text, ton, knopf: laeuft ? knopf : null, primaer: a === 'nein' };
}
