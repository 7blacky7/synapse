/**
 * P29-T15: reine Logik fuer das Terminal JE CLI im Dialog 'Container hinzufuegen' (Claude Code, Codex CLI, Antigravity; Gemini nur in der Login-Auswahl).
 * Ohne Netz und Oberflaeche (node --experimental-strip-types testbar), daher nur Typ-Importe. Der Transport ist immer ein Runtime-Terminal
 * (POST /api/agent-runtimes/:runtime/terminal) im GEMEINSAMEN Container: Antigravity (agy) hat keine eigene Runtime und laeuft ueber das
 * Terminal der claude-Runtime im selben Container (exec mit denselben HOME-Bindungen).
 * Folgeplan (ahorn 39002, F1-F5): Knopf bei gestopptem Container sichtbar aber gesperrt mit Hinweis, 'Terminal oeffnen' statt 'Login-Terminal',
 * Titel 'Terminal · Gemeinsamer CLI-Container' (technischer Name als Tooltip), Antigravity 'Status unbekannt' / 'Funktion aus', Gemini in der Auswahl.
 */
import type { AgentRuntimeName } from '../api/agent-runtime';

export type TerminalCli = AgentRuntimeName | 'agy';
/** F5: Eintraege der Login-Auswahl; Gemini hat keine eigene Zeile, nur ein Kommando in der Auswahl. */
export type LoginId = TerminalCli | 'gemini';
/** Ergebnis von `agy login --status` im Container (Server, nur lesend): ja | nein | unbekannt | binary_fehlt. */
export type AgyAnmeldung = 'ja' | 'nein' | 'unbekannt' | 'binary_fehlt';

/** Wert von CLI_CONTAINER_NAME (cli-container-logik.ts); hier dupliziert, damit diese Datei ohne Importe testbar bleibt. */
const CLI_CONTAINER = 'synapse-runtime-cli';
/** Anzeigename des gemeinsamen Containers (F3); der technische Name steht als Tooltip. */
export const CLI_CONTAINER_ANZEIGE = 'Gemeinsamer CLI-Container';

export const TERMINAL_TRANSPORT: Record<TerminalCli, AgentRuntimeName> = { claude: 'claude', codex: 'codex', agy: 'claude' };
export const TERMINAL_NAME: Record<TerminalCli, string> = { claude: 'Claude Code', codex: 'Codex CLI', agy: 'Antigravity' };

/** Nachtrag (User 14.12.): ein Terminal im gemeinsamen Container reicht, wenn die Beschriftung stimmt; die Login-Vorschlaege je CLI sind eine Auswahl. */
export interface LoginOption { id: LoginId; label: string; befehl: string }
/** Kommandos wie bisher in CodexTerminal (Codex im Container ohne Browser: device-auth). Gemini (im Image) fragt beim ersten Start nach der Anmeldung. */
export const LOGIN_AUSWAHL: LoginOption[] = [
  { id: 'claude', label: 'Claude Code', befehl: 'claude auth login' },
  { id: 'codex', label: 'Codex CLI', befehl: 'codex login --device-auth' },
  { id: 'agy', label: 'Antigravity', befehl: 'agy login' },
  { id: 'gemini', label: 'Gemini CLI', befehl: 'gemini' },
];
export interface ContainerTerminal { titel: string; logins: LoginOption[]; auswahl?: TerminalCli; /** technischer Containername (Tooltip) */ name?: string }
/** Titel des Terminals: im gemeinsamen Container 'Terminal · Gemeinsamer CLI-Container' (nicht Claude-spezifisch), sonst 'Login-Terminal · <CLI>'. */
export function terminalTitel(g: { name: string }, cli: TerminalCli): string {
  return g.name === CLI_CONTAINER ? 'Terminal · ' + CLI_CONTAINER_ANZEIGE : 'Login-Terminal · ' + TERMINAL_NAME[cli];
}

interface CliKurz { runtime: AgentRuntimeName; installed: boolean; authentication: { status: string } }
interface GruppeKurz { name: string; clis: CliKurz[] }

const laeuft = (containerZustand: string): boolean => containerZustand === 'laeuft' || containerZustand === 'bereit';
const HINWEIS_STARTEN = 'Container zuerst starten';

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

/**
 * Knopf in der CLI-Zeile: ein Terminal dieser CLI, 'Anmelden' hervorgehoben bei offener Anmeldung, sonst 'Terminal oeffnen' (F2).
 * F1: bei gestopptem/angelegtem Container sichtbar, aber gesperrt mit Hinweis; nur 'nicht_angelegt' und nicht installierte CLIs blenden ihn aus.
 */
export function loginKnopf(installiert: boolean, authStatus: string, containerZustand: string): { sichtbar: boolean; aktiv: boolean; primaer: boolean; text: string; hinweis: string | null } {
  const primaer = authStatus !== 'authenticated';
  const aktiv = laeuft(containerZustand);
  return { sichtbar: installiert && containerZustand !== 'nicht_angelegt', aktiv, primaer, text: primaer ? 'Anmelden' : 'Terminal öffnen', hinweis: aktiv ? null : HINWEIS_STARTEN };
}

/** Zeitstempel der zwischengespeicherten Anmeldeprobe fuer die Zeile ('geprüft 08:15'); ohne gueltiges Datum null. */
export function geprueftText(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return 'geprüft ' + d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
}

export type AgyTon = 'ok' | 'warn' | 'leer' | 'fehler';

/**
 * Zeile Antigravity: Anmeldestatus und Knopf. F4: 'Status unbekannt' statt 'nicht geprüft', bei Schalter cli_container_gemeinsam AUS 'Funktion aus'.
 * F1: ohne laufenden Container bleibt der Knopf sichtbar, aber gesperrt (Hinweis); ohne agy-Datei im Image kein Knopf.
 */
export function agyAnsicht(anmeldung: AgyAnmeldung | undefined, containerZustand: string, schalterAn = true):
  { text: string; ton: AgyTon; knopf: string | null; primaer: boolean; aktiv: boolean; hinweis: string | null } {
  if (!schalterAn) return { text: 'Funktion aus', ton: 'leer', knopf: null, primaer: false, aktiv: false, hinweis: 'Schalter cli_container_gemeinsam ist AUS' };
  const a = anmeldung ?? 'unbekannt';
  const text = a === 'ja' ? 'angemeldet' : a === 'nein' ? 'Anmeldung offen' : a === 'binary_fehlt' ? 'agy fehlt im Image' : 'Status unbekannt';
  const ton: AgyTon = a === 'ja' ? 'ok' : a === 'nein' ? 'warn' : a === 'binary_fehlt' ? 'fehler' : 'leer';
  const knopf = a === 'binary_fehlt' ? null : a === 'nein' ? 'Anmelden' : 'Terminal öffnen';
  const aktiv = laeuft(containerZustand);
  return { text, ton, knopf, primaer: a === 'nein', aktiv, hinweis: aktiv ? null : HINWEIS_STARTEN };
}
