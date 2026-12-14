/**
 * P32-T7b (ahorn 30423b05 a): Anbindung der asset_intel-Action 'blender' an den Blender-Dienst. Der Dispatcher (asset-intel-tool.ts) kennt keine Datenbank-/Account-Zuordnung und keinen Platz; die liefert der Server
 * ueber diese Anbindung (T7c verdrahtet sie in server.ts: Schalter, Projektmitgliedschaft P31, Dateiinfo, Account des Aufrufers, Start des Laufs). Ohne Anbindung antwortet die Action funktion_aus.
 */
import type { BlenderAuftragAbhaengigkeiten } from './blender-dienst-auftrag.js';

export interface BlenderAssetIntelKontext {
  /** Abhaengigkeiten fuer legeBlenderAuftragAn/leseBlenderAuftragStatus (Schalterwert, Mitgliedschaft, Dateiinfo, Kontingent, DB). */
  abh: BlenderAuftragAbhaengigkeiten;
  /** Account des AUFRUFERS (authentifiziert, nie aus Tool-Argumenten). */
  account_id: string;
}
export interface BlenderAssetIntelAnbindung {
  /** null = fuer diesen Aufruf nicht verfuegbar (z. B. kein Account aufloesbar). */
  /** 'recht_fehlt' (T7c1, ahorn A4): Konten sind erzwungen und der Aufruf hat keinen Account-Zugang - der Dispatcher antwortet recht_fehlt, NIE mit dem Bestands-Account. */
  kontext(e: { project: string; agentId?: string }): Promise<BlenderAssetIntelKontext | 'recht_fehlt' | null>;
  /** Wird nach dem Anlegen EINMAL aufgerufen (T7c startet den Lauf im Hintergrund); darf nicht werfen und nicht warten. */
  nachAnlegen?(auftrag_id: string): void | Promise<void>;
}

let anbindung: BlenderAssetIntelAnbindung | null = null;
export function setzeBlenderAssetIntelAnbindung(a: BlenderAssetIntelAnbindung | null): void { anbindung = a; }
export function holeBlenderAssetIntelAnbindung(): BlenderAssetIntelAnbindung | null { return anbindung; }
