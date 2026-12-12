/**
 * Reine Logik des neuen Dialogs „Container hinzufuegen“ (Schalter anbindungen_container_ansicht), ohne React und DOM.
 * Kernidee: Runtimes, die denselben Container (container.name) nutzen, erscheinen als EIN Container mit mehreren CLIs.
 * Zustaende deutsch (nie NOT_CREATED roh), je Zustand genau eine Hauptaktion; Stoppen/Neu starten nur bei laufendem Container.
 */
import type { AgentRuntimeName, AgentRuntimeStatus } from '../../api/agent-runtime';

export type ContainerZustand = 'unbekannt' | 'nicht_angelegt' | 'angelegt' | 'gestoppt' | 'laeuft' | 'bereit' | 'fehler';
export type Ton = 'ok' | 'warn' | 'leer' | 'fehler';
export type HauptAktion = 'einrichten' | 'starten' | 'installieren' | 'anmelden' | null;

export interface ContainerGruppe {
  name: string;
  image: string;
  rootPath: string;
  /** Alle CLIs, die diesen Container nutzen (feste Reihenfolge: claude, codex). */
  clis: AgentRuntimeStatus[];
}

const REIHENFOLGE: AgentRuntimeName[] = ['claude', 'codex'];
export const CLI_NAME: Record<AgentRuntimeName, string> = { claude: 'Claude Code', codex: 'Codex CLI' };
export const CLI_KONTO: Record<AgentRuntimeName, string> = { claude: 'Anthropic-Abo', codex: 'ChatGPT-Abo' };

/** Gruppiert die Runtime-Staende nach Container; ohne Containernamen gilt der Standardname der Runtime. */
export function gruppiereContainer(staende: ReadonlyArray<AgentRuntimeStatus | null>): ContainerGruppe[] {
  const gruppen = new Map<string, ContainerGruppe>();
  for (const s of staende) {
    if (!s) continue;
    const name = s.container.name || 'synapse-runtime-' + s.runtime;
    const g = gruppen.get(name) ?? { name, image: s.image || '', rootPath: s.rootPath || '', clis: [] };
    if (!g.image && s.image) g.image = s.image;
    if (!g.rootPath && s.rootPath) g.rootPath = s.rootPath;
    g.clis.push(s);
    gruppen.set(name, g);
  }
  for (const g of gruppen.values()) g.clis.sort((a, b) => REIHENFOLGE.indexOf(a.runtime) - REIHENFOLGE.indexOf(b.runtime));
  return [...gruppen.values()];
}

const angemeldet = (s: AgentRuntimeStatus) => s.authentication.status === 'authenticated';

/** Zustand des Containers aus den Staenden seiner CLIs. */
export function containerZustand(g: ContainerGruppe): ContainerZustand {
  if (!g.clis.length) return 'unbekannt';
  const status = g.clis[0].container.status;
  if (status === 'error' || g.clis.some((s) => s.lastError)) return 'fehler';
  if (status === 'not_created') return 'nicht_angelegt';
  if (status === 'created') return 'angelegt';
  if (status === 'stopped') return 'gestoppt';
  if (status === 'running') return g.clis.every((s) => s.installed && angemeldet(s)) ? 'bereit' : 'laeuft';
  return 'unbekannt';
}

export const ZUSTAND_TEXT: Record<ContainerZustand, string> = {
  unbekannt: 'Wird geprüft', nicht_angelegt: 'Nicht angelegt', angelegt: 'Angelegt', gestoppt: 'Gestoppt', laeuft: 'Läuft', bereit: 'Bereit', fehler: 'Fehler',
};
export const zustandTon = (z: ContainerZustand): Ton =>
  z === 'bereit' ? 'ok' : z === 'fehler' ? 'fehler' : z === 'laeuft' || z === 'angelegt' || z === 'gestoppt' ? 'warn' : 'leer';

/** CLIs, die noch installiert oder angemeldet werden muessen. */
export const offeneInstallation = (g: ContainerGruppe): AgentRuntimeStatus[] => g.clis.filter((s) => !s.installed);
export const offeneAnmeldung = (g: ContainerGruppe): AgentRuntimeStatus[] => g.clis.filter((s) => s.installed && !angemeldet(s));

export interface Zustandsblock { ton: Ton; titel: string; text: string }

/** EIN kompakter Block statt mehrerer Hinweistexte: Ueberschrift und ein Satz. */
export function zustandsblock(g: ContainerGruppe): Zustandsblock {
  const z = containerZustand(g);
  const namen = (l: AgentRuntimeStatus[]) => l.map((s) => CLI_NAME[s.runtime]).join(' und ');
  switch (z) {
    case 'nicht_angelegt': return { ton: 'leer', titel: 'Noch nichts eingerichtet', text: 'Beim Einrichten wird der Container angelegt und gestartet, die CLIs werden installiert. Das dauert etwa eine Minute.' };
    case 'angelegt': return { ton: 'warn', titel: 'Angelegt, noch nicht gestartet', text: 'Der Container ist vorhanden. Starte ihn, damit die CLIs verfügbar sind.' };
    case 'gestoppt': return { ton: 'warn', titel: 'Gestoppt', text: 'Der Container läuft nicht. Starte ihn, bevor sich Agenten oder das Login-Terminal verbinden.' };
    case 'bereit': return { ton: 'ok', titel: g.clis.length > 1 ? 'Alle CLIs angemeldet' : 'CLI angemeldet', text: 'Agenten können ' + namen(g.clis) + ' in diesem Container nutzen.' };
    case 'laeuft': {
      const inst = offeneInstallation(g);
      if (inst.length) return { ton: 'warn', titel: 'Installation unvollständig', text: namen(inst) + (inst.length > 1 ? ' sind' : ' ist') + ' noch nicht fertig installiert. Schließe die Installation ab, danach kannst du dich anmelden.' };
      const anm = offeneAnmeldung(g);
      return { ton: 'warn', titel: anm.length > 1 ? 'Noch ' + anm.length + ' Anmeldungen offen' : 'Noch 1 Anmeldung offen', text: 'Der Container läuft. Melde ' + namen(anm) + ' im Login-Terminal an, dann ist alles bereit.' };
    }
    case 'fehler': return { ton: 'fehler', titel: 'Fehler', text: g.clis.find((s) => s.lastError)?.lastError ?? 'Der Container meldet einen Fehler. Siehe Logs.' };
    default: return { ton: 'leer', titel: 'Wird geprüft', text: 'Der Stand wird abgefragt …' };
  }
}

export interface Aktionen {
  haupt: HauptAktion;
  hauptText: string;
  /** Login-Terminal nur bei laufendem Container mit installierter CLI. */
  terminal: boolean;
  neustart: boolean;
  stoppen: boolean;
}

/** Klare Aktionsleiste je Zustand: nur sinnvolle Knoepfe aktiv. `arbeitet` sperrt alles waehrend einer Aktion. */
export function aktionen(g: ContainerGruppe, arbeitet = false): Aktionen {
  const z = containerZustand(g);
  const diag = g.clis.some((s) => s.diagnostic);
  const laeuft = z === 'laeuft' || z === 'bereit';
  let haupt: HauptAktion = null, hauptText = '';
  if (z === 'nicht_angelegt') { haupt = 'einrichten'; hauptText = 'Container einrichten'; }
  else if (z === 'angelegt' || z === 'gestoppt') { haupt = 'starten'; hauptText = 'Container starten'; }
  else if (z === 'laeuft' && offeneInstallation(g).length) { haupt = 'installieren'; hauptText = 'Installation abschließen'; }
  else if (z === 'laeuft') { haupt = 'anmelden'; hauptText = 'Login-Terminal öffnen'; }
  return {
    haupt, hauptText,
    terminal: laeuft && g.clis.some((s) => s.installed) && !arbeitet && !diag,
    neustart: laeuft && !arbeitet,
    stoppen: laeuft && !arbeitet,
  };
}

/** Darf der Hauptknopf klicken? (laufende Aktion, Diagnose-Sperre, Einrichten/Installieren brauchen einen Pfad). */
export function hauptAktiv(g: ContainerGruppe, arbeitet: boolean, pfadOk: boolean): boolean {
  const a = aktionen(g, arbeitet);
  if (!a.haupt || arbeitet || g.clis.some((s) => s.diagnostic)) return false;
  return a.haupt === 'einrichten' || a.haupt === 'installieren' ? pfadOk : true;
}

/** Zuweisung an den Main-Agenten: nur bei laufendem und angemeldetem CLI, Loesen immer moeglich. */
export const zuweisungAktiv = (s: AgentRuntimeStatus, arbeitet: boolean): boolean =>
  !arbeitet && (s.assignedToMain || (s.container.status === 'running' && angemeldet(s)));

export function cliStatusText(s: AgentRuntimeStatus): { text: string; ton: Ton } {
  if (!s.installed) return { text: s.container.status === 'running' ? 'nicht installiert' : '–', ton: 'leer' };
  if (angemeldet(s)) return { text: 'angemeldet', ton: 'ok' };
  if (s.authentication.status === 'not_authenticated') return { text: 'Anmeldung offen', ton: 'warn' };
  return { text: 'nicht geprüft', ton: 'leer' };
}

export const cliMeta = (s: AgentRuntimeStatus): string =>
  s.version ? s.version : s.installed ? 'Version unbekannt' : 'wird nach der Einrichtung erkannt';
