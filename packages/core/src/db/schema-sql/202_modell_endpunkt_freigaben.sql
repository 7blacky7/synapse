-- P33 (User 16.12.2026, Bauplan thought cbde2d51): eigene Endpunkte als Werkzeug fuer Projekte. Additiv und idempotent.
-- Laeuft NACH auth_accounts (193) und modell_endpunkte (201).
-- Besitzer: Konto des Users, der den Endpunkt eingetragen hat (Bestand -> Bestand-Konto).
ALTER TABLE modell_endpunkte ADD COLUMN IF NOT EXISTS account_id UUID REFERENCES auth_accounts(id);
UPDATE modell_endpunkte SET account_id = '00000000-0000-4000-8000-000000000001' WHERE account_id IS NULL;

-- Freigaben: an ein anderes Konto (Teilen mit Freunden) oder an ein Projekt (alle Kennungen dort sehen und nutzen).
-- Projektfreigabe durch den Koordinator nur mit User-Zustimmung (Wortlaut in user_zustimmung). Entzug setzt entzogen_am (kein Loeschen).
CREATE TABLE IF NOT EXISTS modell_endpunkt_freigaben (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  endpunkt_id UUID NOT NULL REFERENCES modell_endpunkte(id) ON DELETE CASCADE,
  art TEXT NOT NULL CHECK (art IN ('konto','projekt')),
  account_id UUID REFERENCES auth_accounts(id),
  project TEXT,
  gesetzt_von TEXT NOT NULL,
  user_zustimmung TEXT,
  grund TEXT,
  am TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  entzogen_am TIMESTAMPTZ,
  entzogen_von TEXT,
  CHECK ((art = 'konto' AND account_id IS NOT NULL AND project IS NULL) OR (art = 'projekt' AND project IS NOT NULL AND account_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_modell_endpunkt_freigabe_aktiv ON modell_endpunkt_freigaben
  (endpunkt_id, art, COALESCE(account_id::text, ''), COALESCE(project, '')) WHERE entzogen_am IS NULL;
CREATE INDEX IF NOT EXISTS idx_modell_endpunkt_freigabe_projekt ON modell_endpunkt_freigaben (project) WHERE entzogen_am IS NULL AND art = 'projekt';

-- Last: Tagesaggregat je Endpunkt, Modell und Projekt (fuer Koordinator-Sicht: Verteilung, Last, letzte Nutzung).
CREATE TABLE IF NOT EXISTS modell_endpunkt_nutzung (
  endpunkt_id UUID NOT NULL REFERENCES modell_endpunkte(id) ON DELETE CASCADE,
  modell TEXT NOT NULL,
  project TEXT NOT NULL,
  tag DATE NOT NULL,
  aufrufe INTEGER NOT NULL DEFAULT 0,
  fehler INTEGER NOT NULL DEFAULT 0,
  tokens_ein BIGINT NOT NULL DEFAULT 0,
  tokens_aus BIGINT NOT NULL DEFAULT 0,
  dauer_ms BIGINT NOT NULL DEFAULT 0,
  letzte_am TIMESTAMPTZ,
  PRIMARY KEY (endpunkt_id, modell, project, tag)
);

-- Belegung: laufende Aufrufe/Laeufe je Modell (Regeln je Modell: wie oft gleichzeitig, sperrt). Lease, damit Abstuerze nichts festhalten.
CREATE TABLE IF NOT EXISTS modell_endpunkt_belegung (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  endpunkt_id UUID NOT NULL REFERENCES modell_endpunkte(id) ON DELETE CASCADE,
  modell TEXT NOT NULL,
  project TEXT NOT NULL,
  identity_id UUID,
  seit TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  bis TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_modell_endpunkt_belegung ON modell_endpunkt_belegung (endpunkt_id, bis);

-- Variablen: Synapse-eigene, kurzlebige Zugangs-Tokens je Endpunkt und Projekt (SYNAPSE_EP_<NAME>_KEY). Nur der Hash wird gespeichert.
CREATE TABLE IF NOT EXISTS modell_endpunkt_token (
  hash TEXT PRIMARY KEY CHECK (hash ~ '^[0-9a-f]{64}$'),
  endpunkt_id UUID NOT NULL REFERENCES modell_endpunkte(id) ON DELETE CASCADE,
  project TEXT NOT NULL,
  identity_id UUID,
  erstellt_am TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ablauf TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_modell_endpunkt_token_ablauf ON modell_endpunkt_token (ablauf);
