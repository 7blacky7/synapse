/**
 * P6-T55 (Befund claude-ahorn 26.11.2026, thought 5cf5df0a / Fundliste 5e46df9e): Doppel-Waits erkennen.
 *
 * LAGE: Ein plan()-Retry nach Timeout (Synapse 502) legte ueber einen neuen Traeger einen ZWEITEN Co-Edit-Wait mit derselben Op
 *   auf dasselbe Ziel an (9e2f4c28 aus 38343, 8be97aff aus 38345 -> 38335). markCoeditReady prueft ALLE Waits des Aufrufers auf
 *   das Ziel; der Doppel ohne Beitrag hielt remaining_files offen -> coedit_incomplete, coedit_no_changes lehnte ab
 *   (eigene_ops_vorhanden), der Primaerplan konnte nicht committen.
 * REGEL (rein, ohne PG): Ein Wait ist doppelt, wenn er KEINEN eigenen Beitrag hat (contributed_files leer) und alle seine Op-Keys
 *   in einem staerkeren Wait desselben Aufrufers auf dasselbe Ziel stecken. Rang: Beitrag (2) + linked/ready (1); bei Gleichstand
 *   gewinnt der kleinere wait_token (deterministisch). Waits mit Beitrag werden nie als doppelt gemeldet (nichts geht verloren).
 */
export interface DoppelWaitKandidat<O> {
  wait_token: string;
  status: string;
  contributed_files: readonly string[];
  deferred_ops: readonly O[];
}

function rang<O>(w: DoppelWaitKandidat<O>): number {
  return (w.contributed_files.length > 0 ? 2 : 0) + (w.status === 'linked' || w.status === 'ready' ? 1 : 0);
}

/** Tokens der Doppel-Waits (Aufrufer muss alle Waits EINES Wartenden auf EIN Ziel uebergeben). */
export function doppelWaitTokens<O>(waits: readonly DoppelWaitKandidat<O>[], opKey: (op: O) => string): string[] {
  const sortiert = [...waits].sort((a, b) => rang(b) - rang(a) || a.wait_token.localeCompare(b.wait_token));
  const behalten: Array<Set<string>> = [];
  const doppelt: string[] = [];
  for (const w of sortiert) {
    const keys = (w.deferred_ops ?? []).map(opKey);
    if (keys.length > 0 && w.contributed_files.length === 0 && behalten.some((k) => keys.every((x) => k.has(x)))) {
      doppelt.push(w.wait_token);
      continue;
    }
    behalten.push(new Set(keys));
  }
  return doppelt;
}
