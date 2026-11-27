/**
 * P22-T315 (User 26.11.2026 'Agenten lesen die Regelnamen nicht'): Bei Anmeldung/Wiederkehr stehen Regeln, die nicht
 * voll zugestellt werden, bisher nur als NAMEN in regel_verzeichnis.regeln. Mit Produkt-Schalter regeln_mit_inhalt
 * (je Projekt/global, Standard AUS, nur ausdruecklich) kommt je Name eine KURZFASSUNG mit: der Tag 'pflicht-kurz:<text>'
 * der Regel, sonst der Anfang des Inhalts (an Wortgrenze, hoechstens REGEL_KURZ_ZEICHEN). Volltext bleibt ein Aufruf
 * entfernt (memory read). Kein Kontextfluten: Kurzfassungen statt Volltext; die Anmeldung ist je Lauf einmal.
 * Die Namensliste regeln bleibt unveraendert (Vertrag), das Feld regeln_kurz kommt nur hinzu.
 * DEBUG: regel_verzeichnis.regeln_kurz_quelle {schalter, anzahl, aus_tag, aus_text}.
 */
export const REGELN_MIT_INHALT_FUNKTION = 'regeln_mit_inhalt' as const;
export const REGEL_KURZ_ZEICHEN = 160;
const KURZ_TAG = 'pflicht-kurz:';

export interface RegelKurz { name: string; kurz: string }

function kuerze(text: string, max: number): string {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const roh = t.slice(0, max);
  const luecke = roh.lastIndexOf(' ');
  return `${luecke > max * 0.6 ? roh.slice(0, luecke) : roh} …`;
}

/** Reine Funktion: Kurzfassungen fuer die genannten Regeln (Reihenfolge wie namen; unbekannte Namen fehlen). */
export function regelKurzfassungen(
  namen: string[],
  memories: Array<{ name: string; content: string; category?: string; tags?: string[] }>,
): { regeln_kurz: RegelKurz[]; aus_tag: number; aus_text: number } {
  const katalog = new Map<string, { content: string; tags?: string[] }>();
  for (const m of memories) if (m.category === undefined || m.category === 'rules') if (!katalog.has(m.name)) katalog.set(m.name, m);
  const regeln_kurz: RegelKurz[] = [];
  let aus_tag = 0;
  let aus_text = 0;
  for (const name of namen) {
    const m = katalog.get(name);
    if (!m) continue;
    const tag = (m.tags ?? []).find((t) => typeof t === 'string' && t.trim().toLowerCase().startsWith(KURZ_TAG));
    if (tag) { regeln_kurz.push({ name, kurz: kuerze(tag.trim().slice(KURZ_TAG.length), REGEL_KURZ_ZEICHEN * 2) }); aus_tag++; }
    else { regeln_kurz.push({ name, kurz: kuerze(m.content, REGEL_KURZ_ZEICHEN) }); aus_text++; }
  }
  return { regeln_kurz, aus_tag, aus_text };
}

/** Schalter frisch je Aufruf (projekt > global). Lesefehler -> AUS (Bestand). */
export async function leseRegelnMitInhalt(project: string): Promise<boolean> {
  try {
    const { leseProfilProduktSchalter } = await import('./agent-profil-schalter.js');
    return (await leseProfilProduktSchalter(REGELN_MIT_INHALT_FUNKTION, project)).aktiv;
  } catch { return false; }
}
