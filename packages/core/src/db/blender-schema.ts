/** P32 (Blender-Dienst Stufe 1) runtime mirror of schema-sql/200_blender_dienst.sql. */
export const BLENDER_SCHEMA_SQL = `
-- P32: Blender-Dienst. Auftraege, Ergebnisse mit Herkunft als Datensatz (Reihenschluessel), Dienst-Zuweisung je Account, Knotenliste.
-- Bewusst KEIN Fremdschluessel auf asset_files: Ergebnisse folgen dem Asset-Weg (Tombstones, Loeschfenster), ein Projekt-Loeschen haengt nicht daran.
CREATE TABLE IF NOT EXISTS blender_auftraege (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 project TEXT NOT NULL,
 ausloeser_account TEXT NOT NULL,
 ausloeser_agent TEXT,
 operation TEXT NOT NULL CHECK(operation IN ('info','vorschau','export','abhaengigkeiten')),
 quelle_datei TEXT NOT NULL,
 quelle_manifest_hash TEXT,
 parameter JSONB NOT NULL DEFAULT '{}'::jsonb,
 blender_version TEXT,
 knoten TEXT,
 container_label TEXT,
 status TEXT NOT NULL DEFAULT 'wartet' CHECK(status IN ('wartet','laeuft','fertig','fehler','abgebrochen')),
 fehler_code TEXT,
 fehler_text TEXT,
 dauer_ms INTEGER,
 ergebnis JSONB,
 erstellt_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 gestartet_at TIMESTAMPTZ,
 beendet_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_blender_auftraege_projekt ON blender_auftraege(project, erstellt_at DESC);
CREATE INDEX IF NOT EXISTS idx_blender_auftraege_offen ON blender_auftraege(status, erstellt_at) WHERE status IN ('wartet','laeuft');
CREATE TABLE IF NOT EXISTS blender_ergebnisse (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 auftrag_id UUID NOT NULL REFERENCES blender_auftraege(id) ON DELETE RESTRICT,
 project TEXT NOT NULL,
 asset_id BIGINT,
 asset_revision BIGINT,
 pfad TEXT NOT NULL,
 art TEXT NOT NULL CHECK(art IN ('vorschau','export','info','manifest')),
 quelle_datei TEXT NOT NULL,
 quelle_manifest_hash TEXT NOT NULL,
 operation TEXT NOT NULL,
 kamera TEXT,
 parameter JSONB NOT NULL DEFAULT '{}'::jsonb,
 blender_version TEXT NOT NULL,
 ausloeser_account TEXT NOT NULL,
 knoten TEXT NOT NULL,
 reihenschluessel TEXT NOT NULL,
 sha256 TEXT,
 groesse BIGINT,
 breite INTEGER,
 hoehe INTEGER,
 dauer_ms INTEGER,
 geteilt BOOLEAN NOT NULL DEFAULT false,
 aufgeraeumt_am TIMESTAMPTZ,
 erstellt_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_blender_ergebnisse_reihe ON blender_ergebnisse(project, reihenschluessel, erstellt_at);
CREATE INDEX IF NOT EXISTS idx_blender_ergebnisse_projekt ON blender_ergebnisse(project, erstellt_at DESC);
CREATE INDEX IF NOT EXISTS idx_blender_ergebnisse_auftrag ON blender_ergebnisse(auftrag_id);
-- E3 (ahorn): ein Pfad gehoert zu genau einem Auftrag und kommt nur einmal vor.
CREATE UNIQUE INDEX IF NOT EXISTS uq_blender_ergebnisse_auftrag_pfad ON blender_ergebnisse(auftrag_id, pfad);
CREATE INDEX IF NOT EXISTS idx_blender_ergebnisse_asset ON blender_ergebnisse(project, asset_id) WHERE asset_id IS NOT NULL;
-- Zuweisung des Dienstes je Account (ahorn C10): OHNE EINTRAG KEIN ZUGRIFF.
CREATE TABLE IF NOT EXISTS blender_dienst_zuweisung (
 account_id TEXT NOT NULL,
 dienst TEXT NOT NULL DEFAULT 'blender' CHECK(dienst IN ('blender')),
 zugewiesen_von TEXT,
 zugewiesen_am TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(account_id, dienst)
);
-- Knotenliste (S1: genau ein Eintrag 'server').
CREATE TABLE IF NOT EXISTS blender_knoten (
 id TEXT PRIMARY KEY,
 typ TEXT NOT NULL CHECK(typ IN ('server','tray','anbieter','admin')),
 besitzer_account TEXT,
 zustand TEXT NOT NULL DEFAULT 'aus' CHECK(zustand IN ('aus','aktiv','auslaufend','wartet_auf_freigabe','docker_fehlt','messung_laeuft','offline')),
 faehigkeiten JSONB NOT NULL DEFAULT '{}'::jsonb,
 plaetze_gesamt INTEGER NOT NULL DEFAULT 0,
 plaetze_belegt INTEGER NOT NULL DEFAULT 0,
 heartbeat_at TIMESTAMPTZ,
 erstellt_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO blender_knoten(id, typ, zustand) VALUES('server', 'server', 'aus') ON CONFLICT (id) DO NOTHING;
-- P32-T8 (ahorn 733d4d46 b): Projekteinstellung blender_version (eigene Tabelle nach dem Muster build_einstellungen) und Audit der Admin-Aenderungen.
CREATE TABLE IF NOT EXISTS blender_projekt_einstellung (
 project TEXT PRIMARY KEY,
 blender_version TEXT NOT NULL,
 gesetzt_von TEXT NOT NULL,
 gesetzt_am TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 grund TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS blender_dienst_audit (
 id BIGSERIAL PRIMARY KEY,
 zeit TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 akteur TEXT NOT NULL,
 aktion TEXT NOT NULL CHECK(aktion IN ('zuweisen','entziehen','version_setzen','version_entfernen')),
 account_id TEXT,
 project TEXT,
 wert TEXT,
 grund TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_blender_dienst_audit_zeit ON blender_dienst_audit(zeit DESC);
-- P32-T7: Identitaet des Ausloesers (Fertigmeldung), nur aus dem authentifizierten Principal; NULL bei Altzeilen.
ALTER TABLE blender_auftraege ADD COLUMN IF NOT EXISTS ausloeser_identity_id UUID;
`;
