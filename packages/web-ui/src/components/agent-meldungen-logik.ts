/** P30-T9: reine Logik der Meldungen (Ablehnung, Stillstand, Stau); Vertrag aus core services/agent-meldungen.ts. */
export interface AgentMeldung {
  id: string; art: 'ablehnung' | 'stillstand' | 'stau'; identity_id: string | null; project: string; agent_name: string | null;
  task_id: string | null; task_blockiert: boolean; anfrage: string | null; grund: string; quelle: string; zeit: string;
}
export interface MeldungenStand { schalter: { aktiv: boolean; quelle: string }; stillstand_minuten: number; meldungen: AgentMeldung[] }

export const fuerIdentitaet = (liste: readonly AgentMeldung[], identityId: string | null | undefined): AgentMeldung[] =>
  identityId ? liste.filter((m) => m.identity_id === identityId) : [];

const ART: Record<AgentMeldung['art'], string> = { ablehnung: 'Ablehnung', stillstand: 'Stillstand', stau: 'Warteschlange' };
export const artText = (art: AgentMeldung['art']): string => ART[art] ?? art;

/** Kurztext der Marke: „1 Ablehnung“, „2 Meldungen“. */
export function markenText(liste: readonly AgentMeldung[]): string {
  if (!liste.length) return '';
  const arten = new Set(liste.map((m) => m.art));
  return liste.length + ' ' + (arten.size === 1 ? artText(liste[0].art) + (liste.length > 1 ? 'en' : '') : 'Meldungen');
}
