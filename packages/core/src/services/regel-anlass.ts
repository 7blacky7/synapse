/**
 * P22-T315 (User-Idee afbd9682 Punkt a, 26.11.2026): Legt ein Agent eine Regel an (memory write, category rules), nennt er
 * den ANLASS - welcher Tool-Aufruf bzw. welche Handlung falsch war (z. B. "files.plan", "shell.exec", "memory"). Synapse
 * verknuepft die Regel daraus automatisch per bei:-Marke (werkzeug-regeln.ts, P22-T48): sie kommt dann mit dem Ergebnis
 * genau dieser Aufrufe, mit Kennung je Lauf nur einmal (Entprellung in werkzeug-regeln.ts, kein Kontextfluten).
 *
 * SCHALTER: Produkt-Schalter regel_anlass_pflicht (je Projekt/global, Standard AUS, nur ausdruecklich).
 *   AUS  = Bestand: anlass wird trotzdem ausgewertet (bei:-Marken ergaenzt), fehlt er, wird nichts abgewiesen.
 *   EIN  = eine NEUE Regel ohne anlass und ohne vorhandene bei:-Marke wird abgewiesen (regel_anlass_fehlt, nichts
 *          geschrieben). Bestehende Regeln (Update gleichen Namens) bleiben ohne anlass schreibbar.
 * anlass_text (frei, optional) wird als Zeile "ANLASS: ..." an den Inhalt gehaengt, damit der Grund mit der Regel reist.
 * DEBUG: Antwortfeld regel_anlass {schalter, marken, neu_verknuepft, quelle}.
 * Reine Pruef-/Bau-Funktionen ohne DB sind exportiert (Tests); nur leseRegelAnlassPflicht liest den Schalter.
 */
import { WERKZEUG_MARKE_PRAEFIX } from './werkzeug-regeln.js';

export const REGEL_ANLASS_FUNKTION = 'regel_anlass_pflicht' as const;

/** Gueltige Anlass-Marke: werkzeug oder werkzeug.aktion (Kleinbuchstaben, Ziffern, Unterstrich). */
const MARKE_MUSTER = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)?$/;

export const TEXT_REGEL_ANLASS_FEHLT = 'regel_anlass_fehlt: Neue Regeln brauchen den Anlass - welcher Tool-Aufruf war falsch? '
  + 'anlass:"werkzeug.aktion" (z. B. "files.plan", "shell.exec") oder eine Liste, optional anlass_text (was genau falsch lief). '
  + 'Die Regel wird dann automatisch an diese Aufrufe gebunden (bei:-Marke) und kommt dort je Lauf einmal. Nichts wurde geschrieben.';

export interface RegelAnlassErgebnis {
  ok: boolean;
  tags: string[];
  content: string;
  /** bei:-Marken, die aus anlass neu hinzukamen */
  neu_verknuepft: string[];
  /** alle bei:-Marken der Regel nach der Pruefung */
  marken: string[];
  ungueltig: string[];
  fehler?: 'regel_anlass_fehlt' | 'regel_anlass_ungueltig';
  message?: string;
}

/** anlass aus String (auch komma-/leerzeichengetrennt) oder Liste in normalisierte Marken ohne Praefix. */
export function normalisiereAnlass(anlass: unknown): { marken: string[]; ungueltig: string[] } {
  const roh: string[] = Array.isArray(anlass) ? anlass.filter((x): x is string => typeof x === 'string')
    : typeof anlass === 'string' ? anlass.split(/[\s,;]+/) : [];
  const marken: string[] = [];
  const ungueltig: string[] = [];
  for (const r of roh) {
    let m = r.trim().toLowerCase();
    if (!m) continue;
    if (m.startsWith(WERKZEUG_MARKE_PRAEFIX)) m = m.slice(WERKZEUG_MARKE_PRAEFIX.length);
    m = m.replace(/[(:/]/g, '.').replace(/\)$/, '').replace(/\.+/g, '.').replace(/\.$/, '');
    if (MARKE_MUSTER.test(m)) { if (!marken.includes(m)) marken.push(m); } else ungueltig.push(r);
  }
  return { marken, ungueltig };
}

/** Vorhandene bei:-Marken eines Tag-Arrays (ohne Praefix, normalisiert). */
export function vorhandeneMarken(tags: string[]): string[] {
  return tags.map((t) => String(t ?? '').trim().toLowerCase())
    .filter((t) => t.startsWith(WERKZEUG_MARKE_PRAEFIX)).map((t) => t.slice(WERKZEUG_MARKE_PRAEFIX.length));
}

/**
 * Reine Funktion: wertet anlass/anlass_text fuer eine Regel aus. pflicht = Schalter EIN und Regel neu.
 * Nicht-Regeln (category != rules) bleiben unveraendert (ok, keine Marken).
 */
export function pruefeRegelAnlass(eingabe: {
  category?: string | null; tags: string[]; content: string; anlass?: unknown; anlass_text?: unknown; pflicht: boolean;
}): RegelAnlassErgebnis {
  const tags = [...eingabe.tags];
  if (eingabe.category !== 'rules') return { ok: true, tags, content: eingabe.content, neu_verknuepft: [], marken: [], ungueltig: [] };
  const { marken: anlassMarken, ungueltig } = normalisiereAnlass(eingabe.anlass);
  const vorher = vorhandeneMarken(tags);
  const neu = anlassMarken.filter((m) => !vorher.includes(m));
  for (const m of neu) tags.push(`${WERKZEUG_MARKE_PRAEFIX}${m}`);
  const marken = [...vorher, ...neu];
  if (ungueltig.length && anlassMarken.length === 0) {
    return { ok: false, tags: eingabe.tags, content: eingabe.content, neu_verknuepft: [], marken: vorher, ungueltig, fehler: 'regel_anlass_ungueltig',
      message: `regel_anlass_ungueltig: ${ungueltig.join(', ')} ist keine Werkzeug-Marke (werkzeug oder werkzeug.aktion, z. B. files.plan). Nichts wurde geschrieben.` };
  }
  if (eingabe.pflicht && marken.length === 0) {
    return { ok: false, tags: eingabe.tags, content: eingabe.content, neu_verknuepft: [], marken, ungueltig, fehler: 'regel_anlass_fehlt', message: TEXT_REGEL_ANLASS_FEHLT };
  }
  const text = typeof eingabe.anlass_text === 'string' ? eingabe.anlass_text.trim() : '';
  const content = text && !eingabe.content.includes(`ANLASS: ${text}`) ? `${eingabe.content.trimEnd()}\nANLASS: ${text}` : eingabe.content;
  return { ok: true, tags, content, neu_verknuepft: neu, marken, ungueltig };
}

/** Schalter frisch je Aufruf (projekt > global). Lesefehler -> AUS (Bestand). */
export async function leseRegelAnlassPflicht(project: string): Promise<boolean> {
  try {
    const { leseProfilProduktSchalter } = await import('./agent-profil-schalter.js');
    return (await leseProfilProduktSchalter(REGEL_ANLASS_FUNKTION, project)).aktiv;
  } catch { return false; }
}

/** true, wenn es die Memory (project, name) schon gibt (Update -> kein Pflicht-Anlass). Fehler -> false (gilt als neu). */
export async function regelExistiert(project: string, name: string): Promise<boolean> {
  try {
    const { getPool } = await import('../db/client.js');
    const r = await getPool().query('SELECT 1 FROM memories WHERE project = $1 AND name = $2 LIMIT 1', [project, name]);
    return (r.rowCount ?? 0) > 0;
  } catch { return false; }
}

/** Kompletter Ablauf fuer den memory-Handler (REST und stdio teilen ihn). */
export async function bereiteRegelVor(project: string, name: string, eingabe: {
  category?: string | null; tags: string[]; content: string; anlass?: unknown; anlass_text?: unknown;
}): Promise<RegelAnlassErgebnis & { schalter: boolean }> {
  if (eingabe.category !== 'rules') return { ...pruefeRegelAnlass({ ...eingabe, pflicht: false }), schalter: false };
  const schalter = await leseRegelAnlassPflicht(project);
  const pflicht = schalter && !(await regelExistiert(project, name));
  return { ...pruefeRegelAnlass({ ...eingabe, pflicht }), schalter };
}
