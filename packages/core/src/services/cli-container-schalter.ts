/**
 * P29-T3 (Variante A): Schalter cli_container_gemeinsam (Produkt-Schalter, global/projekt, Standard AUS, nur ausdruecklich).
 * AN = Claude und Codex laufen in EINEM gemeinsamen Container 'synapse-runtime-cli' (ein HOME, ein einstellbares Speicherlimit
 * container_memory_mb_cli); AUS = Bestand (je Runtime ein Container synapse-runtime-<rt>). Notbremse: Env SYNAPSE_CLI_CONTAINER_GEMEINSAM=0.
 * Debug: das Ergebnis nennt die Quelle (env | produkt-schalter | ...). Lesefehler -> AUS.
 */
export const CLI_CONTAINER_FUNKTION = 'cli_container_gemeinsam' as const;

export async function leseCliContainerSchalter(project: string | null = null): Promise<{ aktiv: boolean; quelle: string | null }> {
  try {
    if (process.env.SYNAPSE_CLI_CONTAINER_GEMEINSAM === '0') return { aktiv: false, quelle: 'env' };
    const { leseProfilProduktSchalter } = await import('./agent-profil-schalter.js');
    const s = await leseProfilProduktSchalter(CLI_CONTAINER_FUNKTION, project);
    return { aktiv: s.aktiv && !s.letzter_fehler, quelle: s.quelle ?? null };
  } catch { return { aktiv: false, quelle: null }; }
}
