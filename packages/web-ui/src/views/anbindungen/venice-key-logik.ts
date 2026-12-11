/** P29-T10 Nachtrag: reine Logik des Venice-Schluesselfelds (ohne React und DOM); Vertrag aus core api-venice-schluessel.ts und rest venice-key-test.ts. */
export interface VeniceKeyStand {
  vorhanden: boolean; quelle: 'webui' | 'env' | null; letzte4: string | null; gesetzt_am: string | null;
  webui: { gespeichert: boolean; lesbar: boolean };
  env: { vorhanden: boolean; name: string | null };
  schalter: { aktiv: boolean };
  tresor: { vorhanden: boolean };
  fehler: string | null; debug: string;
}
export interface VeniceKeyTest { ok: boolean; quelle: 'webui' | 'env' | null; http_status: number | null; fehler?: string; text?: string; modelle?: number; gueltig?: boolean | null }

/** Venice-Schluessel: mindestens 16 Zeichen aus Buchstaben, Ziffern, '.', '_' und '-' (wie der Server). */
export const veniceKeyFormOk = (text: string): boolean => /^[A-Za-z0-9_.-]{16,300}$/.test(text.trim());

export function veniceKeyTestText(t: VeniceKeyTest): string {
  if (t.ok) {
    const n = t.modelle ?? 0;
    return t.gueltig === true ? 'Schlüssel gilt · ' + n + ' Textmodelle gelesen.'
      : 'Modellliste gelesen (' + n + ' Textmodelle); ob der Schlüssel gilt, ließ sich nicht eindeutig prüfen.';
  }
  switch (t.fehler) {
    case 'api_zugang_fehlt': return 'Kein Schlüssel hinterlegt.';
    case 'api_zugang_ungueltig': return 'Venice lehnt den Schlüssel ab' + (t.http_status ? ' (HTTP ' + t.http_status + ')' : '') + '.';
    case 'anbieter_nicht_erreichbar': return 'Venice nicht erreichbar' + (t.text ? ': ' + t.text : '') + '.';
    default: return 'Venice meldet einen Fehler' + (t.http_status ? ' (HTTP ' + t.http_status + ')' : '') + '.';
  }
}

/** Eine Zeile zum Stand: woher der wirksame Schluessel kommt, ohne je einen Wert zu nennen (nur die letzten 4 Zeichen). */
export function veniceKeyStatusText(s: VeniceKeyStand): string {
  if (!s.vorhanden) return 'Kein Schlüssel' + (s.fehler ? ' (' + s.fehler.replace(/_/g, ' ') + ')' : '') + '.';
  const wo = s.quelle === 'webui' ? 'hier hinterlegt' : 'aus der Server-Umgebung' + (s.env.name ? ' (' + s.env.name + ')' : '');
  return 'Schlüssel vorhanden · ' + wo + (s.letzte4 ? ' · endet auf ' + s.letzte4 : '') + '.';
}
