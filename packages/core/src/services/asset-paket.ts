/**
 * ASSET-PAKET (Koordinator 44868, Befund H6 thought 32f5d8f3): EIN Schritt schaltet fuer ein Projekt alle vier Asset-Schalter gemeinsam EIN oder AUS:
 *   asset_transfer_generisch (Formate ohne Inspector), asset_pc_zustellung (Zustellstand je PC), asset_publish_recovery (haengende Publish-Sperre),
 *   asset_tombstone_zustellung (Loeschungen zustellen). Je Schalter ebene 'projekt', Rechte wie setzeProfilProduktSchalter (User oder Koordinator des
 *   Projekts), Grund Pflicht. Kein neuer Schalter: das Paket ist nur die gemeinsame Bedienung der vier bestehenden.
 * ASSET-SYNC AM RECHNER: Der Daemon-Schalter asset_sync.aktiv steht in der config.json des jeweiligen Rechners und gilt seit d59f32e8 ohne Eintrag als EIN;
 *   das Paket aendert keine Rechner-Dateien. Die Antwort sagt das im Feld hinweis.
 * DEBUG: leseAssetPaket liefert je Schalter aktiv, Quelle, Ebene (projekt/global/standard) und den Gesamtzustand (an | teilweise | aus).
 */
import { getPool } from '../db/client.js';
import { leseProfilProduktSchalter, setzeProfilProduktSchalter } from './agent-profil-schalter.js';
import { ProfilVerwaltungFehler } from './agent-profil-verwalter.js';

export const ASSET_PAKET_FUNKTIONEN = ['asset_transfer_generisch', 'asset_pc_zustellung', 'asset_publish_recovery', 'asset_tombstone_zustellung'] as const;
export type AssetPaketFunktion = typeof ASSET_PAKET_FUNKTIONEN[number];
export type AssetPaketAkteur = { art: 'user' } | { art: 'identity'; identity_id: string } | null;

export interface AssetPaketStand {
  project: string;
  zustand: 'an' | 'teilweise' | 'aus';
  schalter: Array<{ funktion: AssetPaketFunktion; aktiv: boolean; quelle: string; ebene: string | null }>;
  hinweis: string;
}

const HINWEIS = 'Der Sync am Rechner (asset_sync.aktiv in der config.json des Daemons) gilt ohne Eintrag als EIN; das Paket aendert keine Rechner-Dateien.';

function fehler(code: string, details?: Record<string, unknown>): never { throw new ProfilVerwaltungFehler(code, details); }

function projektName(project: unknown): string {
  if (typeof project !== 'string' || !project.trim() || project.trim().length > 200) fehler('project_fehlt');
  return project.trim();
}

export async function leseAssetPaket(project: unknown): Promise<AssetPaketStand> {
  const name = projektName(project);
  const schalter = await Promise.all(ASSET_PAKET_FUNKTIONEN.map(async (funktion) => {
    const s = await leseProfilProduktSchalter(funktion, name);
    return { funktion, aktiv: s.aktiv && !s.letzter_fehler, quelle: s.quelle, ebene: s.ebene ?? null };
  }));
  const an = schalter.filter((s) => s.aktiv).length;
  return { project: name, zustand: an === schalter.length ? 'an' : an === 0 ? 'aus' : 'teilweise', schalter, hinweis: HINWEIS };
}

/** Setzt alle vier Schalter des Projekts; bei Fehler eines Schalters bleibt der Rest wie gesetzt und der Fehler geht nach oben (idempotent, wiederholbar). */
export async function setzeAssetPaket(akteur: AssetPaketAkteur, project: unknown, aktiv: unknown, grund: unknown): Promise<AssetPaketStand> {
  const name = projektName(project);
  if (typeof aktiv !== 'boolean') fehler('aktiv_fehlt');
  if (typeof grund !== 'string' || grund.trim().length < 5) fehler('grund_fehlt');
  const wer = akteur?.art === 'user' ? { system: 'user' as const } : akteur?.art === 'identity' ? { identity_id: akteur.identity_id } : null;
  if (!wer) fehler('recht_fehlt');
  // Projekt muss bekannt sein (Tippfehler soll keine Schalterzeilen fuer ein Phantomprojekt anlegen); Lesefehler der Registry sperren nicht.
  const bekannt = await getPool().query('SELECT 1 FROM projects WHERE name = $1 LIMIT 1', [name]).then((r) => r.rows.length > 0, () => true);
  if (!bekannt) fehler('projekt_unbekannt', { project: name });
  for (const funktion of ASSET_PAKET_FUNKTIONEN) {
    await setzeProfilProduktSchalter({ ebene: 'projekt', project: name, funktion, aktiv, grund: 'Asset-Paket: ' + grund.trim() }, wer);
  }
  return leseAssetPaket(name);
}
