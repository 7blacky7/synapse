export const RUNTIME_INSTANZ_PROVISION_SCHEMA_SQL = `
-- P35-T46: Vor dem physischen Start gibt es noch keine Instanz-ID.
-- Ein einmaliger Anlegeauftrag ist deshalb stattdessen an Knoten und dessen Konto gebunden.
CREATE TABLE IF NOT EXISTS runtime_instanz_provision_auftraege (
  job_id UUID PRIMARY KEY REFERENCES work_jobs(id) ON DELETE CASCADE,
  knoten_id TEXT NOT NULL,
  konto_id UUID NOT NULL REFERENCES auth_accounts(id)
);
`;
