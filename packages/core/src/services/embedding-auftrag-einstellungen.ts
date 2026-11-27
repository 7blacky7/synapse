/**
 * P22-T341 Punkt A (Übergabe 56e73160, Analyse dcb62088; User-Regel: Einstellwerte in PG, nicht in der Env):
 * EINSTELLWERTE DES EMBEDDING-AUFTRAGSWEGS (work_jobs kind 'embedding' an GPU-Knoten). Muster speicher-aehnlichkeit.ts.
 * Tabelle embedding_auftrag_einstellungen (Schema 183), Code-Standard EMBEDDING_AUFTRAG_EINSTELLUNGEN, Quelle je Wert.
 * Lesen mit 5-s-Puffer (embeddingAuftragWerte), setzen nur der User (REST PUT /api/main-agent/embedding-auftrag/einstellungen).
 * Nutzer: rest-api embedding-vermittler.ts (Fristen), routes/work-jobs.ts (Claim-Antwort parallel/sucheReserve/taktMs an den Knoten).
 */
import { getPool } from '../db/client.js';
import { aktuellerW1bAkteur, pruefeProfilVerwalter, ProfilVerwaltungFehler } from './agent-profil-verwalter.js';
import type { AusweisAkteur } from './agent-profil-vertrag.js';

export const EMBEDDING_AUFTRAG_EINSTELLUNGEN = {
  /** Embedding-Aufträge, die ein Knoten gleichzeitig rechnet (Helfer-Ollama OLLAMA_NUM_PARALLEL=8 ist die Obergrenze). */
  knoten_parallel: { standard: 4, min: 1, max: 32 },
  /** Davon nur für Suchen (priority interaktiv) freigehaltene Plätze. */
  suche_reserve: { standard: 1, min: 0, max: 4 },
  /** Suche: so lange darf der Auftrag unübernommen warten, dann Rückfall CPU. */
  suche_claim_ms: { standard: 2000, min: 200, max: 30_000 },
  /** Suche: Gesamtfrist (Deadline des Auftrags). */
  suche_gesamt_ms: { standard: 3000, min: 500, max: 60_000 },
  /** Hintergrund (Wissen/Verlauf): Übernahmefrist. */
  hintergrund_claim_ms: { standard: 10_000, min: 1000, max: 600_000 },
  /** Hintergrund: Gesamtfrist. */
  hintergrund_ms: { standard: 60_000, min: 1000, max: 600_000 },
  /** Claim-Takt des Knotens bei Schalter AN. */
  takt_an_ms: { standard: 500, min: 100, max: 10_000 },
} as const;
export type EmbeddingAuftragEinstellung = keyof typeof EMBEDDING_AUFTRAG_EINSTELLUNGEN;
export type EmbeddingAuftragWerte = Record<EmbeddingAuftragEinstellung, number>;
export interface EmbeddingAuftragEinstellungenStand {
  werte: EmbeddingAuftragWerte;
  einstellungen: Record<string, { wert: number; quelle: 'standard' | 'einstellung'; min: number; max: number; gesetzt_von?: string; gesetzt_am?: string }>;
  letzter_fehler: string | null;
}

const PUFFER_MS = 5000;
let puffer: { bis: number; stand: EmbeddingAuftragEinstellungenStand } | null = null;

function standardEinstellungen(): EmbeddingAuftragEinstellungenStand {
  const werte = {} as EmbeddingAuftragWerte;
  const einstellungen: EmbeddingAuftragEinstellungenStand['einstellungen'] = {};
  for (const [name, d] of Object.entries(EMBEDDING_AUFTRAG_EINSTELLUNGEN)) {
    werte[name as EmbeddingAuftragEinstellung] = d.standard;
    einstellungen[name] = { wert: d.standard, quelle: 'standard', min: d.min, max: d.max };
  }
  return { werte, einstellungen, letzter_fehler: null };
}

/** Code-Standardwerte (ohne PG), z. B. für Tests und Rückfall. */
export function embeddingAuftragStandardWerte(): EmbeddingAuftragWerte { return standardEinstellungen().werte; }

function gueltigerWert(name: string, wert: unknown): number | null {
  const d = EMBEDDING_AUFTRAG_EINSTELLUNGEN[name as EmbeddingAuftragEinstellung];
  const n = typeof wert === 'number' ? wert : typeof wert === 'string' && wert.trim() ? Number(wert) : NaN;
  return d && Number.isInteger(n) && n >= d.min && n <= d.max ? n : null;
}

/** Wirksame Einstellungen (PG vor Code-Standard), ungepuffert. Lesefehler -> Standard mit letzter_fehler. Wirft nie. */
export async function leseEmbeddingAuftragEinstellungen(): Promise<EmbeddingAuftragEinstellungenStand> {
  const stand = standardEinstellungen();
  try {
    const r = await getPool().query<{ name: string; wert: unknown; gesetzt_von: string; gesetzt_am: Date }>(
      'SELECT name, wert, gesetzt_von, gesetzt_am FROM embedding_auftrag_einstellungen');
    const ungueltig: string[] = [];
    for (const z of r.rows) {
      const w = gueltigerWert(z.name, z.wert);
      if (w === null) { ungueltig.push(z.name); continue; }
      stand.werte[z.name as EmbeddingAuftragEinstellung] = w;
      const d = EMBEDDING_AUFTRAG_EINSTELLUNGEN[z.name as EmbeddingAuftragEinstellung];
      stand.einstellungen[z.name] = { wert: w, quelle: 'einstellung', min: d.min, max: d.max, gesetzt_von: z.gesetzt_von,
        gesetzt_am: z.gesetzt_am instanceof Date ? z.gesetzt_am.toISOString() : String(z.gesetzt_am) };
    }
    if (ungueltig.length) stand.letzter_fehler = 'einstellung_ungueltig: ' + ungueltig.join(', ');
  } catch (error) {
    stand.letzter_fehler = 'einstellungen_nicht_lesbar: ' + (error instanceof Error ? error.message : String(error));
  }
  puffer = { bis: Date.now() + PUFFER_MS, stand };
  return stand;
}

/** Wirksame Werte mit 5-s-Puffer (heißer Pfad: Claim-Route, Vermittler). Wirft nie. */
export async function embeddingAuftragWerte(): Promise<EmbeddingAuftragWerte> {
  if (puffer && puffer.bis > Date.now()) return puffer.stand.werte;
  return (await leseEmbeddingAuftragEinstellungen()).werte;
}

/** Einstellungen setzen (nur der User, die Route prüft das). werte {name: zahl|null}; null = zurück auf den Code-Standard. */
export async function setzeEmbeddingAuftragEinstellungen(werte: unknown, grund: unknown, von: string): Promise<EmbeddingAuftragEinstellungenStand> {
  const erlaubt = Object.keys(EMBEDDING_AUFTRAG_EINSTELLUNGEN);
  if (!werte || typeof werte !== 'object' || Array.isArray(werte)) throw new ProfilVerwaltungFehler('werte_fehlen', { erlaubt });
  const g = typeof grund === 'string' ? grund.trim() : '';
  if (g.length < 5) throw new ProfilVerwaltungFehler('grund_fehlt');
  const eintraege = Object.entries(werte as Record<string, unknown>);
  for (const [name, wert] of eintraege) {
    if (!(name in EMBEDDING_AUFTRAG_EINSTELLUNGEN)) throw new ProfilVerwaltungFehler('einstellung_unbekannt', { name, erlaubt });
    if (wert !== null && gueltigerWert(name, wert) === null) {
      const d = EMBEDDING_AUFTRAG_EINSTELLUNGEN[name as EmbeddingAuftragEinstellung];
      throw new ProfilVerwaltungFehler('wert_ungueltig', { name, min: d.min, max: d.max });
    }
  }
  const setzen = eintraege.filter(([, w]) => w !== null).map(([n, w]) => [n, gueltigerWert(n, w)] as const);
  const entfernen = eintraege.filter(([, w]) => w === null).map(([n]) => n);
  const pool = getPool();
  if (setzen.length) {
    await pool.query(
      `INSERT INTO embedding_auftrag_einstellungen (name, wert, grund, gesetzt_von)
       SELECT n, to_jsonb(w), $3, $4 FROM unnest($1::text[], $2::int[]) AS t(n, w)
       ON CONFLICT (name) DO UPDATE SET wert = EXCLUDED.wert, grund = EXCLUDED.grund, gesetzt_von = EXCLUDED.gesetzt_von, gesetzt_am = NOW()`,
      [setzen.map(([n]) => n), setzen.map(([, w]) => w), g, von]);
  }
  if (entfernen.length) await pool.query('DELETE FROM embedding_auftrag_einstellungen WHERE name = ANY($1::text[])', [entfernen]);
  puffer = null;
  return leseEmbeddingAuftragEinstellungen();
}

// ---------------------------------------------------------------------------------------------
// admin-Aktion embedding_auftrag_einstellungen (Koordinator 26.11.2026: setzen wie die anderen Einstellwert-Kataloge
// User, Main und Koordinator; Muster artefakt-dateien-admin.ts). modus status|setzen, embedding_auftrag_werte {name: zahl|null}, grund.
// ---------------------------------------------------------------------------------------------
export const EMBEDDING_AUFTRAG_ADMIN_ACTIONS = ['embedding_auftrag_einstellungen'] as const;
export const EMBEDDING_AUFTRAG_ADMIN_PARAMETER = {
  embedding_auftrag_werte: { type: 'object', additionalProperties: { type: ['number', 'null'] },
    description: 'embedding_auftrag_einstellungen setzen: knoten_parallel, suche_reserve, suche_claim_ms, suche_gesamt_ms, hintergrund_claim_ms, hintergrund_ms, takt_an_ms (null = Standard).' },
};
export async function fuehreEmbeddingAuftragAdminAus(args: Record<string, unknown>, vorgegeben?: AusweisAkteur | null): Promise<Record<string, unknown>> {
  try {
    const project = typeof args.project === 'string' ? args.project : '';
    const wer = vorgegeben ?? aktuellerW1bAkteur();
    if (!wer) throw new ProfilVerwaltungFehler('recht_fehlt');
    let von: string;
    if (wer.art === 'identitaet' && wer.principal.rolle === 'main' && wer.principal.project === project) {
      const p = wer.principal;
      if (!(await getPool().query("SELECT 1 FROM agent_identitaeten WHERE id=$1 AND project=$2 AND rolle='main' AND status='aktiv'", [p.identity_id, project])).rows[0]) throw new ProfilVerwaltungFehler('recht_fehlt');
      von = p.identity_id;
    } else von = (await pruefeProfilVerwalter(wer, project)).wer;
    const modus = args.modus ?? 'status';
    if (modus !== 'status' && modus !== 'setzen') throw new ProfilVerwaltungFehler('modus_ungueltig');
    const stand = modus === 'setzen'
      ? await setzeEmbeddingAuftragEinstellungen(args.embedding_auftrag_werte, args.grund, von)
      : await leseEmbeddingAuftragEinstellungen();
    return { success: true, action: 'embedding_auftrag_einstellungen', ...stand };
  } catch (e) {
    return { success: false, error: e instanceof ProfilVerwaltungFehler ? e.code : 'embedding_auftrag_einstellungen_fehler',
      ...(e instanceof ProfilVerwaltungFehler ? {} : { detail: e instanceof Error ? e.message.slice(0, 200) : String(e).slice(0, 200) }) };
  }
}
