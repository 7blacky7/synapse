/**
 * P29-T27 (Phase 2 der Antigravity-Zeile, Koordinator 14.12.2026): Modellliste von Antigravity per 'agy models' im gemeinsamen CLI-Container. NUR LESEND.
 * Befehl wie die Statusprobe und 'agy usage' (agy-status.ts, cli-kontingent.ts): env -i mit derselben Whitelist AGY_STATUS_ENV, nur der Aufruf 'models'.
 * Je Aufruf entsteht eine Logdatei $HOME/.gemini/antigravity-cli/log/cli-<zeit>.log; wie bei 'agy usage' werden nur die waehrend DIESES Aufrufs neu entstandenen
 * cli-*.log geloescht (Zeitmarke; Grenze und Begruendung siehe baueAgyKontingentBefehl). Wie jeder agy-Aufruf kann er einen gewoehnlichen Token-Refresh ausloesen.
 * Ausgabe (Beleg lokal, agy 1.5.x): eine Zeile 'Fetching available models...' und je Modell '<id>\t<Anzeigename>', z. B. 'gemini-4-neon-high\tGemini 4 Neon (High)'.
 * Der Parser ist streng: nur Zeilen mit genau einer TAB-Trennung, id aus [a-z0-9._-], Name ohne Steuerzeichen; alles andere wird ignoriert. Ohne Netz und Datenbank (testbar).
 */
import { Buffer } from 'node:buffer';
import { AGY_STATUS_ENV, AGY_STATUS_PFAD } from './agy-status.js';

export const AGY_MODELLE_MAX = 60;
export const AGY_MODELLE_AUSGABE_MAX = 16_384;
export interface AgyModell { id: string; name: string }

/** Befehl fuer docker exec (Env-Liste leer lassen): reduziert das Container-Env auf die Whitelist, ruft 'agy models' auf und raeumt die dabei entstandenen Logs auf. */
export function baueAgyModelleBefehl(): string[] {
  const env = AGY_STATUS_ENV.map((k) => '${' + k + ':+"' + k + '=$' + k + '"}').join(' ');
  return ['/bin/sh', '-c', 'm=$(mktemp) || exit 1; /usr/bin/env -i ' + env + ' ' + AGY_STATUS_PFAD + ' models; rc=$?; '
    + 'find "${HOME:-/root}/.gemini/antigravity-cli/log" -maxdepth 1 -type f -name "cli-*.log" -newer "$m" -delete 2>/dev/null; rm -f "$m"; exit $rc'];
}

/** Ausgabe von 'agy models' pruefen. Wirft nie. grund: ausgabe_zu_gross | keine_ausgabe | kein_modell (nur wenn modelle leer). */
export function parseAgyModelle(stdout: string): { modelle: AgyModell[]; grund: string | null } {
  if (Buffer.byteLength(stdout) > AGY_MODELLE_AUSGABE_MAX) return { modelle: [], grund: 'ausgabe_zu_gross' };
  if (!stdout.trim()) return { modelle: [], grund: 'keine_ausgabe' };
  const modelle: AgyModell[] = [];
  const gesehen = new Set<string>();
  for (const roh of stdout.split('\n').slice(0, 200)) {
    const t = roh.replace(/\r$/, '').split('\t');
    if (t.length !== 2) continue;
    const id = t[0].trim();
    const name = t[1].trim();
    if (!/^[a-z0-9][a-z0-9._-]{0,79}$/.test(id) || !name || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name) || gesehen.has(id)) continue;
    gesehen.add(id);
    modelle.push({ id, name });
    if (modelle.length >= AGY_MODELLE_MAX) break;
  }
  return modelle.length ? { modelle, grund: null } : { modelle: [], grund: 'kein_modell' };
}
