import {Buffer} from 'node:buffer';
import {createHash} from 'node:crypto';
import type {PoolClient} from 'pg';
import {getPool} from '../db/client.js';
import {normalisiereSpeicherPfad} from './asset-speicher.js';
import {getFileContentFromPg} from './code-write.js';
import {ENV_PFAD_REGEX_SQL,istMaskierteDatei} from './env-maske.js';
import {MCP_JSON_PFAD_REGEX_SQL} from './mcp-json-maske.js';

const MAX_AUSWAHLPFADE = 100;
export const MAX_MANIFESTPFADE = 1000;
const MAX_PFAD_BYTES = 4096;
export const MAX_PG_BYTES = 32 * 1024 * 1024;
const ZUGANGSDATEI_MUSTER = String.raw`(^|/)(\.ssh|\.aws|\.gnupg|\.kube)(/|$)|(^|/)\.docker/config\.json$|(^|/)(\.git-credentials|credentials\.json|secrets\.env|\.npmrc|\.pypirc|\.netrc|id_rsa|id_ed25519|id_ecdsa|id_dsa|[^/]*\.(key|p12|pfx|pem|jks|keystore|ppk))$`;
const geschuetzterPfad = new RegExp(ZUGANGSDATEI_MUSTER, 'i');
type Db = Pick<PoolClient, 'query'>;
type Quellpfad = {file_path: string; sha256: string | null; groesse: number | null; limit_ueberschritten: boolean};
type Fehlercode = 'auswahl_ungueltig' | 'pfad_ungueltig' | 'auswahl_zu_gross' | 'geschuetzt' | 'quellstand_veraltet';

export class TeilprojektAuszugFehler extends Error {
  constructor(readonly code: Fehlercode, readonly httpStatus: number) {
    super(code);
    this.name = 'TeilprojektAuszugFehler';
  }
}

export interface TeilprojektAuswahl {
  dateien?: string[];
  ordner?: string[];
}

export interface TeilprojektDatei {
  pfad: string;
  sha256: string;
  groesse: number;
}

function istGeschuetzteTeilprojektDatei(pfad: string): boolean {
  return istMaskierteDatei(pfad) || geschuetzterPfad.test(pfad);
}

function istKanonischerPfad(pfad: string): boolean {
  if (typeof pfad !== 'string' || Buffer.byteLength(pfad) > MAX_PFAD_BYTES) return false;
  try {
    return normalisiereSpeicherPfad(pfad) === pfad;
  } catch {
    return false;
  }
}

function normalisiereAuswahl(auswahl: TeilprojektAuswahl) {
  const {dateien = [], ordner = []} = auswahl ?? {};
  if (!Array.isArray(dateien) || !Array.isArray(ordner) || dateien.length + ordner.length === 0) {
    throw new TeilprojektAuszugFehler('auswahl_ungueltig', 400);
  }
  if (dateien.length + ordner.length > MAX_AUSWAHLPFADE) {
    throw new TeilprojektAuszugFehler('auswahl_zu_gross', 413);
  }
  if (!dateien.every(istKanonischerPfad) || !ordner.every(istKanonischerPfad)) {
    throw new TeilprojektAuszugFehler('pfad_ungueltig', 400);
  }
  return {dateien: [...new Set(dateien)], ordner: [...new Set(ordner)]};
}

/** Interner Lesekern. Der Aufrufer prüft den Lesezugang zum Quellprojekt vor dem Aufruf. */
export async function leseTeilprojektVorschau(projekt: string, auswahl: TeilprojektAuswahl, db: Db = getPool()) {
  const {dateien, ordner} = normalisiereAuswahl(auswahl);
  const praefixe = ordner.map(pfad => pfad + '/');
  const {rows}: {rows: Quellpfad[]} = await db.query<Quellpfad>(`
    WITH pfade AS MATERIALIZED (
      SELECT file_path COLLATE "C" AS file_path FROM code_files
       WHERE project = $1 AND deleted_at IS NULL
         AND (file_path = ANY($2::text[]) OR EXISTS (
           SELECT 1 FROM unnest($3::text[]) AS p(praefix) WHERE starts_with(file_path, p.praefix)))
      UNION
      SELECT file_path COLLATE "C" AS file_path FROM asset_files
       WHERE project = $1 AND deleted_at IS NULL
         AND (file_path = ANY($2::text[]) OR EXISTS (
           SELECT 1 FROM unnest($3::text[]) AS p(praefix) WHERE starts_with(file_path, p.praefix)))
      ORDER BY file_path LIMIT $4
    ), groessen AS MATERIALIZED (
      SELECT p.file_path, CASE WHEN getdatabaseencoding() = 'UTF8' THEN octet_length(c.content)
                               ELSE octet_length(convert_to(c.content, 'UTF8')) END AS groesse
        FROM pfade p LEFT JOIN code_files c
          ON c.project = $1 AND c.file_path = p.file_path AND c.deleted_at IS NULL
         AND c.file_path !~ $5 AND c.file_path !~ $6 AND c.file_path !~* $7
    ), budget AS (
      SELECT COALESCE(sum(groesse), 0) > $8::bigint OR count(*) >= $4 AS limit_ueberschritten
        FROM groessen
    )
    SELECT g.file_path, g.groesse, b.limit_ueberschritten,
           CASE WHEN NOT b.limit_ueberschritten THEN encode(digest(convert_to(c.content, 'UTF8'), 'sha256'), 'hex') END AS sha256
      FROM groessen g CROSS JOIN budget b LEFT JOIN code_files c
        ON c.project = $1 AND c.file_path = g.file_path AND c.deleted_at IS NULL
       AND g.groesse IS NOT NULL AND NOT b.limit_ueberschritten
     ORDER BY g.file_path COLLATE "C"`,
    [projekt, dateien, praefixe, MAX_MANIFESTPFADE + 1, ENV_PFAD_REGEX_SQL, MCP_JSON_PFAD_REGEX_SQL, ZUGANGSDATEI_MUSTER, MAX_PG_BYTES],
  );
  if (rows[0]?.limit_ueberschritten) throw new TeilprojektAuszugFehler('auswahl_zu_gross', 413);

  const eintraege: TeilprojektDatei[] = [];
  const ausgeschlossen: Array<{pfad: string; grund: 'geschuetzt' | 'pfad_ungueltig'}> = [];
  const nichtInPg: string[] = [];
  let gesamtBytes = 0;
  for (const {file_path: pfad, sha256, groesse} of rows) {
    if (!istKanonischerPfad(pfad)) {
      ausgeschlossen.push({pfad, grund: 'pfad_ungueltig'});
    } else if (istGeschuetzteTeilprojektDatei(pfad)) {
      ausgeschlossen.push({pfad, grund: 'geschuetzt'});
    } else if (sha256 === null || groesse === null) {
      nichtInPg.push(pfad);
    } else {
      eintraege.push({pfad, sha256, groesse});
      gesamtBytes += groesse;
    }
  }

  const gefundenePfade = new Set(rows.map(row => row.file_path));
  return {
    projekt,
    quelle: 'pg_utf8' as const,
    dateischutz: 'Ausschluss anhand geschützter Pfadnamen.' as const,
    eintraege,
    gesamt_bytes: gesamtBytes,
    ausgeschlossen,
    nicht_in_pg: nichtInPg,
    nicht_gefunden: {
      dateien: dateien.filter(pfad => !gefundenePfade.has(pfad)),
      ordner: ordner.filter(pfad => !rows.some(row => row.file_path.startsWith(pfad + '/'))),
    },
  };
}

/** Eintrag nur aus einer bereits autorisierten, serverseitig gespeicherten Auswahl übernehmen. */
export async function leseTeilprojektDatei(projekt: string, eintrag: TeilprojektDatei, db: Db = getPool()): Promise<Buffer> {
  const {pfad, sha256, groesse} = eintrag;
  if (!istKanonischerPfad(pfad)) throw new TeilprojektAuszugFehler('pfad_ungueltig', 400);
  if (istGeschuetzteTeilprojektDatei(pfad)) throw new TeilprojektAuszugFehler('geschuetzt', 403);
  if (!Number.isSafeInteger(groesse) || groesse < 0 || groesse > MAX_PG_BYTES || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw new TeilprojektAuszugFehler('quellstand_veraltet', 409);
  }

  const text = await getFileContentFromPg(projekt, pfad, db);
  if (text === null) throw new TeilprojektAuszugFehler('quellstand_veraltet', 409);
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length !== groesse || createHash('sha256').update(bytes).digest('hex') !== sha256) {
    throw new TeilprojektAuszugFehler('quellstand_veraltet', 409);
  }
  return bytes;
}
