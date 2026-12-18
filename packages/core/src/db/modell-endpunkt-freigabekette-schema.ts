/** P33-T6: Spiegel von schema-sql/204_modell_endpunkt_freigabekette.sql. */
export const MODELL_ENDPUNKT_FREIGABEKETTE_SCHEMA_SQL = `
-- P33-T6: Projektfreigaben mit Herkunft. Nach 202_modell_endpunkt_freigaben anwenden.
-- Konto-Freigaben verbleiben in modell_endpunkt_freigaben.
CREATE TABLE IF NOT EXISTS modell_endpunkt_projektfreigaben (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  endpunkt_id UUID NOT NULL REFERENCES modell_endpunkte(id) ON DELETE CASCADE,
  project TEXT NOT NULL CHECK (btrim(project) <> ''),
  freigebendes_konto_id UUID NOT NULL REFERENCES auth_accounts(id),
  konto_freigabe_id UUID REFERENCES modell_endpunkt_freigaben(id) ON DELETE CASCADE,
  gesetzt_von TEXT NOT NULL,
  user_zustimmung TEXT,
  grund TEXT,
  am TIMESTAMPTZ NOT NULL DEFAULT now(),
  entzogen_am TIMESTAMPTZ,
  entzogen_von TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_modell_endpunkt_projektfreigabe_direkt
  ON modell_endpunkt_projektfreigaben(endpunkt_id, project)
  WHERE konto_freigabe_id IS NULL AND entzogen_am IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_modell_endpunkt_projektfreigabe_abgeleitet
  ON modell_endpunkt_projektfreigaben(konto_freigabe_id, project)
  WHERE konto_freigabe_id IS NOT NULL AND entzogen_am IS NULL;
CREATE INDEX IF NOT EXISTS idx_modell_endpunkt_projektfreigabe_projekt
  ON modell_endpunkt_projektfreigaben(project, endpunkt_id) WHERE entzogen_am IS NULL;

ALTER TABLE modell_endpunkt_token ADD COLUMN IF NOT EXISTS projektfreigabe_id UUID
  REFERENCES modell_endpunkt_projektfreigaben(id) ON DELETE CASCADE;

-- Kontogrenze und Besitz bei jeder Verwendung erneut prüfen. Eine alte
-- Kette kann durch erneutes Teilen nicht wiederbelebt werden (neue Grant-ID).
CREATE OR REPLACE VIEW modell_endpunkt_projektfreigaben_aktiv AS
SELECT p.* FROM modell_endpunkt_projektfreigaben p
JOIN modell_endpunkte e ON e.id = p.endpunkt_id
JOIN auth_accounts besitzer ON besitzer.id = e.account_id AND NOT besitzer.gesperrt
JOIN auth_accounts freigebend ON freigebend.id = p.freigebendes_konto_id AND NOT freigebend.gesperrt
LEFT JOIN modell_endpunkt_freigaben k ON k.id = p.konto_freigabe_id
WHERE p.entzogen_am IS NULL AND (
  (p.konto_freigabe_id IS NULL AND p.freigebendes_konto_id = e.account_id)
  OR (k.art = 'konto' AND k.endpunkt_id = p.endpunkt_id
    AND k.account_id = p.freigebendes_konto_id AND k.entzogen_am IS NULL)
);

-- Nur Altfreigaben mit nachvollziehbarer Kennung und Projekt migrieren.
-- Das historische "user" ohne Konto ist mehrdeutig und erfordert erneute Freigabe.
INSERT INTO modell_endpunkt_projektfreigaben
  (id, endpunkt_id, project, freigebendes_konto_id, konto_freigabe_id, gesetzt_von,
   user_zustimmung, grund, am, entzogen_am, entzogen_von)
SELECT p.id, p.endpunkt_id, p.project, a.account_id, k.id, p.gesetzt_von,
  p.user_zustimmung, p.grund, p.am, p.entzogen_am, p.entzogen_von
FROM modell_endpunkt_freigaben p
JOIN modell_endpunkte e ON e.id = p.endpunkt_id
JOIN agent_identitaeten a ON p.gesetzt_von = 'koordinator:' || a.id::text AND a.project = p.project
LEFT JOIN LATERAL (
  SELECT f.id FROM modell_endpunkt_freigaben f
  WHERE f.art = 'konto' AND f.endpunkt_id = p.endpunkt_id AND f.account_id = a.account_id
    AND f.am <= p.am AND (f.entzogen_am IS NULL OR f.entzogen_am >= p.am)
  ORDER BY f.am DESC, f.id LIMIT 1
) k ON a.account_id <> e.account_id
WHERE p.art = 'projekt' AND a.account_id IS NOT NULL
  AND (a.account_id = e.account_id OR k.id IS NOT NULL)
ON CONFLICT DO NOTHING;
`;
