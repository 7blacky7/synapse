/** P29-T3 S1: Spiegel 191_cli_katalog.sql. Additiv/idempotent, unabhaengig von anderen Tabellen. */
const CLI_KATALOG_BASIS_SQL = `
-- P29-T3 / 191. CLI-Katalog (Koordinator-Entscheidung 44566): Katalog der Coding-Agent-CLIs und die Auswahl je Runtime-Container.
-- Die Datenbank liefert nur Parameter/Anzeige; installiert wird ausschliesslich ueber die feste Allow-List im Daemon-Code
-- (file-watcher-daemon-ts/src/cli-katalog-allowlist.ts). Schalter cli_katalog (Standard AUS).
CREATE TABLE IF NOT EXISTS cli_katalog (
  id TEXT PRIMARY KEY CHECK (id ~ '^[a-z][a-z0-9-]{1,20}$'),
  anzeige TEXT NOT NULL,
  installer_art TEXT NOT NULL DEFAULT 'keiner' CHECK (installer_art IN ('npm', 'nativ', 'keiner')),
  paket TEXT,
  bin_name TEXT NOT NULL,
  headless_hinweis TEXT,
  auth_arten TEXT[] NOT NULL DEFAULT '{}',
  lizenz TEXT,
  lizenz_klasse TEXT NOT NULL DEFAULT 'unbekannt' CHECK (lizenz_klasse IN ('offen', 'eingeschraenkt', 'proprietaer', 'unbekannt')),
  treiber_stufe TEXT NOT NULL DEFAULT 'keiner' CHECK (treiber_stufe IN ('treiber', 'adapter', 'stufe_a', 'stufe_b', 'stufe_c', 'keiner')),
  quelle_url TEXT,
  hinweis TEXT,
  quelle_beleg TEXT NOT NULL DEFAULT 'K' CHECK (quelle_beleg IN ('B', 'W', 'K')),
  status TEXT NOT NULL DEFAULT 'ungeprueft' CHECK (status IN ('ungeprueft', 'geprueft', 'fehlerhaft', 'auslaufend')),
  geprueft_am TIMESTAMPTZ,
  probe_ergebnis JSONB,
  aktiv BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS cli_container_auswahl (
  container_name TEXT NOT NULL CHECK (container_name ~ '^synapse-runtime-[a-z0-9][a-z0-9-]{0,40}$'),
  cli_id TEXT NOT NULL REFERENCES cli_katalog(id) ON DELETE CASCADE,
  installieren BOOLEAN NOT NULL DEFAULT TRUE,
  version_wunsch TEXT,
  kanal TEXT NOT NULL DEFAULT 'latest',
  autoupdate BOOLEAN NOT NULL DEFAULT FALSE,
  zuletzt_ergebnis JSONB,
  zuletzt_am TIMESTAMPTZ,
  geaendert_von TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (container_name, cli_id)
);
`;


/** P29-T3 Y1: Spiegel 192_cli_auswahl_instanz.sql (Auswahl je Instanz, Besitzer-Feld). Idempotent, PK-Wechsel nur wenn noch der alte Schluessel. */
export const CLI_AUSWAHL_INSTANZ_SCHEMA_SQL = `
-- P29-T3 Y1 / 192. Auswahl je Instanz (Plan 91bd311d, Opus-Auflagen A1-A4 cdb2938d). Additiv und idempotent.
-- Instanz = (ort, knoten_id, container_name). Server: ort 'server', knoten_id ''. Gleiche Containernamen auf Server und Knoten teilen sich KEINE Auswahl mehr.
-- besitzer: Vorbereitung P31 (thought 8f6ece1b), NULL = noch kein Besitzer; Freigaben kommen spaeter in einer eigenen Tabelle.
-- Laufzeit-Spiegel: packages/core/src/db/cli-katalog-schema.ts (CLI_AUSWAHL_INSTANZ_SCHEMA_SQL, Teil von CLI_KATALOG_SCHEMA_SQL).
-- RUECKWEG: Spalten koennen bleiben. PK-Rueckbau nur ohne doppelte (container_name, cli_id): ALTER TABLE cli_container_auswahl DROP CONSTRAINT cli_container_auswahl_pkey, ADD PRIMARY KEY (container_name, cli_id).
-- Eine aeltere API (ON CONFLICT (container_name, cli_id)) scheitert nach dem PK-Wechsel in setzeAuswahl; bei Schalter cli_katalog AUS ohne Wirkung.
DO $$
DECLARE
  pk_name TEXT;
  pk_spalten TEXT[];
BEGIN
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'cli_container_auswahl'::regclass AND attname = 'besitzer' AND NOT attisdropped)
     AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'cli_container_auswahl'::regclass AND conname = 'cli_container_auswahl_instanz_check') THEN
    RETURN;
  END IF;
  LOCK TABLE cli_container_auswahl IN ACCESS EXCLUSIVE MODE;
  ALTER TABLE cli_container_auswahl ADD COLUMN IF NOT EXISTS ort TEXT NOT NULL DEFAULT 'server';
  ALTER TABLE cli_container_auswahl ADD COLUMN IF NOT EXISTS knoten_id TEXT NOT NULL DEFAULT '';
  ALTER TABLE cli_container_auswahl ADD COLUMN IF NOT EXISTS besitzer TEXT;
  SELECT c.conname::text,
         ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord) JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum ORDER BY k.ord)
    INTO pk_name, pk_spalten
    FROM pg_constraint c WHERE c.conrelid = 'cli_container_auswahl'::regclass AND c.contype = 'p';
  IF pk_spalten = ARRAY['container_name', 'cli_id']::text[] THEN
    EXECUTE format('ALTER TABLE cli_container_auswahl DROP CONSTRAINT %I', pk_name);
    ALTER TABLE cli_container_auswahl ADD PRIMARY KEY (ort, knoten_id, container_name, cli_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'cli_container_auswahl'::regclass AND conname = 'cli_container_auswahl_ort_check') THEN
    ALTER TABLE cli_container_auswahl ADD CONSTRAINT cli_container_auswahl_ort_check CHECK (ort IN ('server', 'knoten'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'cli_container_auswahl'::regclass AND conname = 'cli_container_auswahl_instanz_check') THEN
    ALTER TABLE cli_container_auswahl ADD CONSTRAINT cli_container_auswahl_instanz_check CHECK ((ort = 'server' AND knoten_id = '') OR (ort = 'knoten' AND knoten_id <> '' AND char_length(knoten_id) <= 120));
  END IF;
END
$$;
`;

/** Basis (191) + Instanz-Migration (192); eine Einbindung in schema.ts bleibt unveraendert. */
export const CLI_KATALOG_SCHEMA_SQL = CLI_KATALOG_BASIS_SQL + CLI_AUSWAHL_INSTANZ_SCHEMA_SQL;
