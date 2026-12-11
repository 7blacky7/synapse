/**
 * P29-T3 S3: reine Logik des Abschnitts „CLI-Katalog“ der Seite Anbindungen (ohne React und DOM).
 * Vertraege aus rest-api routes/anbindungen.ts (GET/PUT/POST /api/anbindungen/cli-katalog*), Konzept thought 0c6c27ac.
 */
export interface KatalogZeile {
  id: string; anzeige: string; installer_art: string; paket: string | null; bin_name: string; headless_hinweis: string | null;
  auth_arten: string[]; lizenz: string | null; lizenz_klasse: string; treiber_stufe: string; quelle_url: string | null; hinweis: string | null;
  quelle_beleg: string; status: string; geprueft_am: string | null; aktiv: boolean; lizenz_hinweis: string | null; installierbar: boolean;
}

export interface AuswahlZeile {
  container_name: string; cli_id: string; installieren: boolean; version_wunsch: string | null; kanal: string; autoupdate: boolean;
  zuletzt_ergebnis: { aktion?: string; ok?: boolean; fehler?: string | null; zeit?: string; ziel?: string | null } | null; zuletzt_am: string | null; geaendert_von: string | null;
}

export interface KatalogStand {
  schalter: { aktiv: boolean; quelle: string | null };
  katalog: KatalogZeile[]; container: string[]; gewaehlt?: string; auswahl: AuswahlZeile[]; hinweis?: string;
}

export interface KatalogAktionAntwort {
  ok: boolean; container: string; cli_id: string; aktion: string; exit_code: number | null; fehler: string | null; ausgabe: string;
}

const STUFEN: Record<string, string> = {
  treiber: 'Agent (Treiber)', adapter: 'Agent (Adapter)', stufe_a: 'als Agent später geeignet', stufe_b: 'Agent später möglich',
  stufe_c: 'nur installiert', keiner: 'nur installiert',
};
export const stufeText = (s: string): string => STUFEN[s] ?? s;

const AUTH: Record<string, string> = { konto: 'Konto-Login', schluessel: 'API-Schlüssel (Tresor)', device: 'Geräte-Login' };
export const authText = (arten: string[]): string => (arten.length ? arten.map((a) => AUTH[a] ?? a).join(' · ') : 'unbekannt');

const BELEG: Record<string, string> = { B: 'im Code belegt', W: 'Webquelle, ungeprüft', K: 'unbelegt' };
export const belegText = (b: string): string => BELEG[b] ?? b;

const LIZENZ: Record<string, string> = { offen: 'quelloffen', eingeschraenkt: 'quelloffen mit Einschränkung', proprietaer: 'proprietär', unbekannt: 'Lizenz unbekannt' };
export const lizenzText = (z: Pick<KatalogZeile, 'lizenz' | 'lizenz_klasse'>): string => (z.lizenz ? z.lizenz + ' · ' : '') + (LIZENZ[z.lizenz_klasse] ?? z.lizenz_klasse);

const STATUS: Record<string, string> = { ungeprueft: 'ungeprüft', geprueft: 'geprüft', fehlerhaft: 'fehlerhaft', auslaufend: 'läuft aus' };
export const statusText = (s: string): string => STATUS[s] ?? s;

/** 'bestand' = Claude/Codex (Runtime-Daemon verwaltet sie), 'nicht_installierbar' = noch kein freigegebener Installer, sonst 'ok'. */
export function aktionsArt(z: Pick<KatalogZeile, 'treiber_stufe' | 'installierbar' | 'installer_art'>): 'bestand' | 'nicht_installierbar' | 'ok' {
  if (z.treiber_stufe === 'treiber' || z.installer_art === 'nativ') return 'bestand';
  return z.installierbar ? 'ok' : 'nicht_installierbar';
}

export function ergebnisText(a: AuswahlZeile | undefined): string {
  const e = a?.zuletzt_ergebnis;
  if (!e) return a?.installieren ? 'ausgewählt, noch nicht ausgeführt' : 'nicht ausgewählt';
  const wann = a?.zuletzt_am ? new Date(a.zuletzt_am).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : '';
  const was = e.aktion === 'rollback' ? 'Rollback' : e.aktion === 'update' ? 'Aktualisierung' : 'Installation';
  return was + (e.ok ? ' erfolgreich' : ' fehlgeschlagen' + (e.fehler ? ': ' + e.fehler : '')) + (wann ? ' · ' + wann : '');
}

/** Kurzes Kürzel für die Kachel. */
export const kuerzel = (z: Pick<KatalogZeile, 'id' | 'anzeige'>): string => z.anzeige.replace(/[^A-Za-z]/g, '').slice(0, 2).toUpperCase() || z.id.slice(0, 2).toUpperCase();
