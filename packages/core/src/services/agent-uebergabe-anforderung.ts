/**
 * P29-T8 Stufe 6b (User 44492): Beim Modellwechsel schreibt zuerst der LAUFENDE Agent seine Uebergabe (thought, Tag uebergabe);
 * erst dann (oder nach Fristablauf, mit Hinweis) wird gewechselt. Der neue Lauf bekommt nur diese Uebergabe + Anmeldung.
 * SCHALTER wechsel_uebergabe_agent (Produkt-Schalter, projekt > global, Standard AUS, nur ausdruecklich). AUS = Bestand
 * (Uebergabe aus dem Altverlauf, erzeugeVerlaufUebergabe). Notbremse: Env SYNAPSE_WECHSEL_UEBERGABE=0. Debug: das Ergebnis nennt
 * status, Wartezeit, Frist und Grund.
 * Zustellung: API-Agent -> Eingang (quelle auftrag, sofort faellig); andere Agenten ueber den uebergebenen Zusteller.
 * Wirft nie.
 */
import { getPool } from '../db/client.js';
import { legeApiEingangAn } from './api-agent-lauf-dienst.js';

export const WECHSEL_UEBERGABE_FUNKTION = 'wechsel_uebergabe_agent' as const;
export const WECHSEL_UEBERGABE_FRIST_MS = 120_000;
export const WECHSEL_UEBERGABE_MARKE = 'Uebergabe-Anforderung (Wechsel):';

export interface AgentUebergabeErgebnis {
  status: 'geschrieben' | 'frist_abgelaufen' | 'schalter_aus' | 'kein_zustellweg' | 'fehler';
  thought_id: string | null;
  gewartet_ms: number;
  frist_ms: number;
  grund?: string;
  hinweis?: string;
}

export async function leseWechselUebergabeSchalter(project: string | null): Promise<{ aktiv: boolean; quelle: string | null }> {
  try {
    if (process.env.SYNAPSE_WECHSEL_UEBERGABE === '0') return { aktiv: false, quelle: 'env' };
    const { leseProfilProduktSchalter } = await import('./agent-profil-schalter.js');
    const s = await leseProfilProduktSchalter(WECHSEL_UEBERGABE_FUNKTION, project);
    return { aktiv: s.aktiv && !s.letzter_fehler, quelle: s.quelle ?? null };
  } catch { return { aktiv: false, quelle: null }; }
}

export function uebergabeAuftragText(anlass: string, frist_ms: number): string {
  return `${WECHSEL_UEBERGABE_MARKE} Dein Modell bzw. Lauf wird gleich gewechselt (${anlass}). Schreibe JETZT deine Uebergabe als thought mit dem Tag "uebergabe" `
    + '(Auftrag und Stand, Entscheidungen, offene Punkte, naechste Schritte, wichtige IDs von Tasks/Plaenen/Thoughts/Channel-Nachrichten). '
    + `Der neue Lauf erhaelt NUR diese Uebergabe und die Anmeldung, nicht deinen bisherigen Verlauf. Frist ${Math.round(frist_ms / 1000)} s. Fuehre danach nichts Weiteres aus.`;
}

/**
 * Fordert die Uebergabe an und wartet auf den thought (Tag uebergabe, source_identity_id = Agent, nach der Anforderung) und - bei
 * API-Agenten - auf das Ende des Turns. `zustellen` ersetzt den API-Eingang fuer CLI-/Wrapper-Agenten.
 */
export async function fordereAgentUebergabeAn(identity_id: string, o: { anlass?: string; frist_ms?: number; zustellen?: (text: string) => Promise<void>; poll_ms?: number } = {}): Promise<AgentUebergabeErgebnis> {
  const frist = Math.max(1_000, Math.min(o.frist_ms ?? WECHSEL_UEBERGABE_FRIST_MS, 600_000));
  const t0 = Date.now();
  const ergebnis = (status: AgentUebergabeErgebnis['status'], thought_id: string | null, extra: Partial<AgentUebergabeErgebnis> = {}): AgentUebergabeErgebnis =>
    ({ status, thought_id, gewartet_ms: Date.now() - t0, frist_ms: frist, ...extra });
  try {
    const pool = getPool();
    const ident = await pool.query<{ project: string }>('SELECT project FROM agent_identitaeten WHERE id = $1', [identity_id]);
    if (!ident.rows.length) return ergebnis('fehler', null, { grund: 'identitaet_unbekannt' });
    if (!(await leseWechselUebergabeSchalter(ident.rows[0].project)).aktiv) return ergebnis('schalter_aus', null);
    const von = new Date(t0 - 1_000);
    const text = uebergabeAuftragText(o.anlass ?? 'Modellwechsel', frist);
    let api = false;
    if (o.zustellen) await o.zustellen(text);
    else {
      const l = await pool.query<{ status: string; letzter_fehler: string | null; turns_sitzung: number }>(
        "SELECT l.status, l.letzter_fehler, (SELECT COUNT(*)::int FROM api_agent_turns t WHERE t.identity_id = l.identity_id AND t.sitzung = l.sitzung AND t.beendet_am IS NOT NULL) AS turns_sitzung"
        + ' FROM api_agent_laeufe l WHERE l.identity_id = $1', [identity_id]);
      if (!l.rows.length || ['gestoppt', 'pausiert', 'fehler'].includes(l.rows[0].status)) return ergebnis('kein_zustellweg', null,
        { hinweis: 'Agent hat keinen aktiven API-Lauf; Uebergabe aus dem Verlauf.' });
      // Fix 14.12.2026 (User-Befund, im KI-Browser nachgestellt): Lauf mit Anbieterfehler (z. B. anbieter_nicht_erreichbar) oder ohne einen
      // abgeschlossenen Turn in der aktuellen Sitzung (gerade erst gewechselt) kann keine Uebergabe schreiben. Vorher wartete der Wechsel dann
      // die vollen 120 s ohne Rueckmeldung (Knopf 'startet ...'). Jetzt sofort Uebergabe aus dem Verlauf.
      if (l.rows[0].letzter_fehler) return ergebnis('kein_zustellweg', null,
        { hinweis: `API-Lauf meldet Fehler (${l.rows[0].letzter_fehler}); Uebergabe aus dem Verlauf.` });
      if (l.rows[0].turns_sitzung === 0) return ergebnis('kein_zustellweg', null,
        { hinweis: 'Aktuelle Sitzung hat noch keinen abgeschlossenen Turn; nichts zu uebergeben, Uebergabe aus dem Verlauf.' });
      await legeApiEingangAn({ identity_id, text, quelle: 'auftrag', absender: 'wechsel-uebergabe' });
      api = true;
    }
    const poll = Math.max(200, o.poll_ms ?? 2_000);
    let thought: string | null = null;
    while (Date.now() - t0 < frist) {
      if (!thought) {
        const t = await pool.query<{ id: string }>(
          "SELECT id FROM thoughts WHERE source_identity_id = $1 AND 'uebergabe' = ANY(tags) AND timestamp >= $2 ORDER BY timestamp DESC LIMIT 1", [identity_id, von]);
        thought = t.rows[0]?.id ?? null;
      }
      if (thought) {
        if (!api) return ergebnis('geschrieben', thought);
        // API-Agent: den Turn zu Ende laufen lassen (Lease frei, kein offener Eingang), sonst blockiert der Wechsel mit lauf_turn_aktiv.
        const b = await pool.query(
          "SELECT (SELECT 1 FROM api_agent_laeufe WHERE identity_id = $1 AND lease_token IS NOT NULL AND lease_bis > NOW()) AS aktiv, "
          + "(SELECT 1 FROM api_agent_eingang WHERE identity_id = $1 AND erledigt_am IS NULL LIMIT 1) AS offen", [identity_id]);
        if (!b.rows[0]?.aktiv && !b.rows[0]?.offen) return ergebnis('geschrieben', thought);
      }
      await new Promise(r => setTimeout(r, poll));
    }
    return thought ? ergebnis('geschrieben', thought, { hinweis: 'Uebergabe liegt vor, der Turn des Agenten lief nach der Frist noch.' })
      : ergebnis('frist_abgelaufen', null, { hinweis: `Der Agent hat innerhalb von ${Math.round(frist / 1000)} s keine Uebergabe geschrieben; Wechsel mit Uebergabe aus dem Verlauf.` });
  } catch (error) {
    return ergebnis('fehler', null, { grund: error instanceof Error ? error.message : String(error) });
  }
}
