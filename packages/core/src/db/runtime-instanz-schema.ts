export const RUNTIME_INSTANZ_SCHEMA_SQL = `
-- P35-T46 Stufe 1, P29-T3 A2: ein Register physischer Runtime-Container.
-- CLI-Auswahl (192) und Register verwenden denselben Standortschlüssel. Legacy-Konfiguration und Auswahl bleiben unverändert.
CREATE TABLE IF NOT EXISTS runtime_container_instanzen (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ort TEXT NOT NULL CHECK (ort IN ('server', 'knoten')),
  knoten_id TEXT NOT NULL DEFAULT '',
  container_name TEXT NOT NULL CHECK (container_name ~ '^synapse-runtime-[a-z0-9][a-z0-9-]{0,40}$'),
  besitzer UUID NOT NULL REFERENCES auth_accounts(id),
  generation INTEGER NOT NULL DEFAULT 1 CHECK (generation > 0),
  zustand TEXT NOT NULL CHECK (zustand IN ('bereit', 'angehalten', 'fehler')),
  clis JSONB NOT NULL CHECK (jsonb_typeof(clis) = 'object'),
  geaendert_am TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CHECK ((ort = 'server' AND knoten_id = '') OR (ort = 'knoten' AND knoten_id ~ '^[A-Za-z0-9][A-Za-z0-9._:@-]{0,119}$')),
  UNIQUE (ort, knoten_id, container_name),
  UNIQUE (id, besitzer)
);

-- P31-Vertrag (8f6ece1b). In Stufe 1 schreibt nur der Container-Dienst. API-Anbindungen behalten ihre bisherigen Wege.
CREATE TABLE IF NOT EXISTS konto_ressource_freigaben (
  ressource_art TEXT NOT NULL CHECK (ressource_art IN ('container', 'api_anbindung')),
  ressource_id UUID NOT NULL,
  container_id UUID GENERATED ALWAYS AS (CASE WHEN ressource_art = 'container' THEN ressource_id END) STORED,
  besitzer UUID NOT NULL REFERENCES auth_accounts(id),
  freigegeben_an UUID NOT NULL REFERENCES auth_accounts(id),
  rechte TEXT[] NOT NULL CHECK (cardinality(rechte) > 0 AND array_position(rechte, NULL) IS NULL
    AND rechte <@ ARRAY['nutzen', 'steuern', 'einsehen']::text[]),
  gueltig_bis TIMESTAMPTZ,
  widerrufen_am TIMESTAMPTZ,
  geaendert_am TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CHECK (besitzer <> freigegeben_an),
  PRIMARY KEY (ressource_art, ressource_id, freigegeben_an),
  FOREIGN KEY (container_id, besitzer) REFERENCES runtime_container_instanzen(id, besitzer) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_konto_ressource_freigaben_empfaenger
  ON konto_ressource_freigaben (freigegeben_an, ressource_art) WHERE widerrufen_am IS NULL;
`;
