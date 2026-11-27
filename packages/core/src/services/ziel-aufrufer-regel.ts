/**
 * P22-T287 (User-Grundsatz 07e01c38, 26.11.2026): Ausblende-Schalter wirken je Kennung einzeln, ohne eingebaute Ausnahmen.
 * Fuer Lesestellen mit EIGENER Aufloesung (eigener Puffer, eigene Tabelle, globale Wahrheit), die ihren Bestand behalten:
 *   zielRegelFuer(funktion, project, ziel?) -> true/false = Treffer einer Regel je Agent (identitaet > agent > typ) fuer das Ziel,
 *   null = keine Regel bzw. Mechanik schalter_identitaet AUS bzw. Funktion nicht ziel-faehig -> die Lesestelle bleibt beim Bestand.
 * ziel fehlt -> AUFRUFER des laufenden Tool-Aufrufs (zielDesAufrufers). Keine eigene Rangfolge (zielTrefferFuer). Wirft nie.
 */
import { zielTrefferFuer, type ProfilProduktFunktion } from './agent-profil-schalter.js';
import type { SchalterZiel } from './agent-profil-schalter-ziel.js';

export async function zielRegelFuer(funktion: string, project: string | null | undefined, ziel?: SchalterZiel | null): Promise<boolean | null> {
  if (!project) return null;
  try {
    const z = ziel ?? await (await import('./agent-profil-schalter-ziel.js')).zielDesAufrufers(project);
    if (!z || (!z.identity_id && !z.agent_id)) return null;
    const t = await zielTrefferFuer(funktion as ProfilProduktFunktion, { ...z, project });
    return t ? (t.aktiv === true && !t.letzter_fehler) : null;
  } catch {
    return null;
  }
}
