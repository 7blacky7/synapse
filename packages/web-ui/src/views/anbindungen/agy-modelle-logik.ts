/**
 * P29-T27: reine Logik der Modell-Chips in der Antigravity-Zeile (Seite Anbindungen). Vertrag: Feld agy_modelle der Route
 * GET /api/projects/:name/cli-container-zustand (rest-api cli-agy-modelle.ts). Nur Anzeige: keine Freigabe, kein Preis, kein Router.
 * Ohne Netz, Oberflaeche und Importe (node --experimental-strip-types testbar).
 */
export interface AgyModell { id: string; name: string }
export interface AgyModelleAntwort {
  status: 'gelesen' | 'veraltet' | 'nicht_gelesen' | 'unbekannt' | 'funktion_aus';
  modelle: AgyModell[];
  gelesen_am: string | null;
  grund: string | null;
  debug?: { ausgabe_bytes: number; exit_code: number | null; dauer_ms: number | null; fehler: string | null } | null;
}
export interface AgyModellGruppe { name: string; varianten: string[]; ids: string[] }

/** Ein Chip je Modellfamilie: 'Gemini 4 Neon (High)' und '(Low)' werden zu 'Gemini 4 Neon' mit den Varianten High, Low im Tooltip. */
export function gruppiereAgyModelle(modelle: AgyModell[]): AgyModellGruppe[] {
  const gruppen = new Map<string, AgyModellGruppe>();
  for (const m of modelle) {
    const t = /^(.*?)\s*\(([^()]+)\)\s*$/.exec(m.name);
    const name = t && t[1] ? t[1] : m.name;
    const variante = t && t[1] ? t[2] : null;
    let g = gruppen.get(name);
    if (!g) { g = { name, varianten: [], ids: [] }; gruppen.set(name, g); }
    g.ids.push(m.id);
    if (variante && !g.varianten.includes(variante)) g.varianten.push(variante);
  }
  return [...gruppen.values()];
}

const BASIS = 'Die Modelle verwaltet die Antigravity-CLI selbst.';
/** Hinweiszeile unter den Chips; `alter` = alterText aus kontingent-logik (hier injiziert, damit diese Datei ohne Importe testbar bleibt). */
export function agyModelleHinweis(a: AgyModelleAntwort | null | undefined, alter: (iso: string | null) => string): string {
  if (!a || a.status === 'funktion_aus') return BASIS;
  if (a.status === 'gelesen' || a.status === 'veraltet') return BASIS + ' Stand ' + alter(a.gelesen_am) + (a.status === 'veraltet' ? ' · veraltet' : '') + '.';
  if (a.grund === 'wird_gelesen') return BASIS + ' Die Modellliste wird gelesen …';
  if (a.grund === 'container_laeuft_nicht') return BASIS + ' Die Modellliste ist nicht lesbar, der Container läuft nicht.';
  return BASIS + ' Die Modellliste ist noch nicht gelesen (sie kommt bei aktiver Nutzung oder über Aktualisieren im Container-Dialog).';
}
