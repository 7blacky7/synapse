/**
 * P24-T18 Folge (User 26.11.2026 21:00): Server-aus-Schalter fuer Container, die die API auf ihrem LOKALEN Docker startet.
 *   workspace_server_aus - global (radikal, alle Projekte) ODER je Projekt. Lesestelle: WorkspaceOrchestrator.ensureProjectRunning.
 *   reverse_server_aus   - nur global. Lesestelle: ReverseContainerTransport.start (nur Reverse-Tools).
 * Produkt-Schalter in PG (core serverAusSchalter), Standard AUS, Lesefehler -> AUS (Bestand). Laufende Container werden nicht
 * gestoppt. Helfer auf anderen Systemen sind nicht betroffen. Debug: intern(status) Quelle server_aus (je Schalter geprueft,
 * gesperrt, letzter).
 */
import { serverAusSchalter, registriereInternQuelle } from '@synapse/core';

export type ServerAusFunktion = 'workspace_server_aus' | 'reverse_server_aus';
export type ServerAusLeser = (f: ServerAusFunktion, project: string | null) => Promise<{ aus: boolean; ebene: 'global' | 'projekt' | null }>;

export class ServerAusError extends Error {
  constructor(readonly code: ServerAusFunktion, readonly ebene: 'global' | 'projekt' | null, was: string) {
    super(`${code}: ${was} auf dem Synapse-Server deaktiviert (Produkt-Schalter ${code} AN, Ebene ${ebene ?? '?'}).`);
    this.name = 'ServerAusError';
  }
}

const zaehler: Record<ServerAusFunktion, { geprueft: number; gesperrt: number; letzter: unknown }> = {
  workspace_server_aus: { geprueft: 0, gesperrt: 0, letzter: null },
  reverse_server_aus: { geprueft: 0, gesperrt: 0, letzter: null },
};
let quelle = false;
export function serverAusZustand(): Record<string, unknown> { return JSON.parse(JSON.stringify(zaehler)); }

async function pruefe(f: ServerAusFunktion, project: string | null, was: string, lesen: ServerAusLeser): Promise<void> {
  if (!quelle) {
    quelle = true;
    try { registriereInternQuelle('server_aus', () => serverAusZustand()); } catch { /* Diagnose optional */ }
  }
  const z = zaehler[f];
  z.geprueft++;
  const r = await lesen(f, project);
  z.letzter = { project, zeit: new Date().toISOString(), gesperrt: r.aus, ebene: r.ebene };
  if (r.aus) {
    z.gesperrt++;
    console.error(`[${f}] ${was}${project ? ' (' + project + ')' : ''} abgelehnt (Ebene ${r.ebene})`);
    throw new ServerAusError(f, r.ebene, was);
  }
}

/** Wirft ServerAusError, wenn workspace_server_aus global oder fuer das Projekt AN ist. */
export function pruefeWorkspaceServerFreigabe(project: string, lesen: ServerAusLeser = serverAusSchalter): Promise<void> {
  return pruefe('workspace_server_aus', project, `Workspace '${project}'`, lesen);
}

/** Wirft ServerAusError, wenn reverse_server_aus (global) AN ist. */
export function pruefeReverseServerFreigabe(lesen: ServerAusLeser = serverAusSchalter): Promise<void> {
  return pruefe('reverse_server_aus', null, 'Reverse-Container', (f) => lesen(f, null));
}
