/**
 * P32-T9 (Blender-Dienst Stufe 1, ahorn C4/E3): Ergebnisse des Blender-Dienstes liegen unter assets/_blender/<job-id>/
 * im Projekt des AUFTRAGS. Dieser Pfadbereich wird standardmaessig NICHT an PCs verteilt:
 *  - Manifest und Delta fuer PCs (AssetManifestKern, quelle 'pc') lassen ihn auf dem SERVER aus; der Cursor laeuft ueber die
 *    ausgelassenen Eintraege weiter (kein Ignore-Eintrag im Daemon, sonst 'pfad_gesperrt' und ein haengender Abgleich).
 *  - PCs duerfen dort nichts hochladen, verschieben, loeschen oder wiederherstellen (niemand ueberschreibt Ergebnisse).
 * Nur der Server schreibt hierhin (Quelle 'share'/intern). Das spaetere Einschalten des Teilens (Share-Teilnahme) ist ein
 * eigener Schritt mit Vollabgleich und gehoert NICHT zu Stufe 1.
 */

/** Kleingeschriebener, projektrelativer Praefix (Vergleich immer ohne Gross-/Kleinschreibung, Windows-PCs). */
export const BLENDER_ERGEBNIS_PRAEFIX = 'assets/_blender/';

/** true, wenn der projektrelative Pfad im Ergebnisbereich des Blender-Dienstes liegt. */
export function istBlenderErgebnisPfad(pfad: string): boolean {
  if (typeof pfad !== 'string') return false;
  const p = pfad.replace(/\\/g, '/').replace(/^(\.\/|\/)+/, '').toLowerCase();
  return p.startsWith(BLENDER_ERGEBNIS_PRAEFIX) || p === BLENDER_ERGEBNIS_PRAEFIX.slice(0, -1);
}
