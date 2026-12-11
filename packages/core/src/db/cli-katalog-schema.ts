/** P29-T3 S1: Spiegel 191_cli_katalog.sql. Additiv/idempotent, unabhaengig von anderen Tabellen. */
export const CLI_KATALOG_SCHEMA_SQL = `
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
