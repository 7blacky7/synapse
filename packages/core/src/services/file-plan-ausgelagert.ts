/**
 * P6-T53 (User 26.11.2026: "Deswegen haben wir Synapse, dass nichts verloren geht"; Befund f7070d91, Fundliste e57ae068).
 *
 * ZWECK: Ops, die beim plan() in Co-Edit-Waits ausgelagert wurden (file_batch_waits.source_plan_id = Plan), sind im
 *   Ursprungsplan sichtbar - in plan_status (alle Ansichten) und in der commit-Antwort, auch wenn die erste plan-Antwort
 *   (requested_total_ops/deferred_ops/coedit_waits) verloren ging. Quelle ist allein PG.
 *   Bisher zeigte nur die plan_status-Uebersicht eigene Waits (getBatchPlan coedit_waits) und nur solange sie nicht
 *   geschlossen waren; Zaehler angefragt/im Plan/ausgelagert gab es nirgends.
 * ZUSTAND je Wait (zustandAusgelagert): committet (Ziel committet, Datei beigetragen) | verpasst (Ziel committet oder
 *   verworfen OHNE Beitrag - die Ops sind NICHT geschrieben) | ziel_verworfen (beigetragen, Ziel verworfen) | eingehaengt
 *   (linked/ready, Ziel offen) | no_changes | konflikt | geschlossen (zurueckgezogen) | abgelaufen (waiting, Frist vorbei) | wartet.
 * doppelt_mit: derselbe Wartende hat dieselben Ops in einem weiteren offenen Wait auf dasselbe Ziel (entsteht bei Wiederholung
 *   eines plan() ueber einen anderen Traeger). Folge ohne Anzeige: coedit_ready bleibt coedit_incomplete, das Ziel ist blockiert.
 * ZAEHLER: im_plan = Ops des Owners im Plan, ausgelagert = Ops in allen eigenen Waits, angefragt = Summe.
 * Kein Schalter: reine Lese-Anzeige, nur wenn es ausgelagerte Ops gibt (sonst Antwort unveraendert). Wirft nie
 *   (Lesefehler -> Feld fehler, Antwort bleibt nutzbar).
 */
import { getPool } from '../db/client.js';

export interface AusgelagerterWait {
  wait_token: string;
  ziel_plan_id: string | null;
  ziel_status: string | null;
  wait_status: string;
  zustand: string;
  abgelaufen: boolean;
  dateien: string[];
  ops: Array<{ deferred_op_index: number; file_path: string; action: string }>;
  doppelt_mit?: string[];
}
export interface AusgelagerteOps {
  angefragt: number;
  im_plan: number;
  ausgelagert: number;
  nicht_geschrieben: number;
  waits: AusgelagerterWait[];
  hinweis: string;
  fehler?: string;
}

const NICHT_GESCHRIEBEN = new Set(['verpasst', 'abgelaufen', 'geschlossen', 'wartet', 'konflikt']);

/** Rein (Tests): Zustand eines eigenen Waits aus Wait-Status, Ziel-Status, Frist und Beitrag. */
export function zustandAusgelagert(w: { wait_status: string; ziel_status: string | null; abgelaufen: boolean; beigetragen: boolean }): string {
  if (w.ziel_status === 'committed') return w.beigetragen ? 'committet' : 'verpasst';
  if (w.ziel_status === 'cancelled' || w.ziel_status === 'expired' || w.ziel_status === 'stale') return w.beigetragen ? 'ziel_verworfen' : 'verpasst';
  if (w.wait_status === 'closed') return 'geschlossen';
  if (w.wait_status === 'no_changes') return 'no_changes';
  if (w.wait_status === 'conflict') return 'konflikt';
  if (w.wait_status === 'linked' || w.wait_status === 'ready') return 'eingehaengt';
  if (w.abgelaufen) return 'abgelaufen';
  return 'wartet';
}

const SQL = `
  SELECT w.wait_token::text AS wait_token, w.primary_plan_id::text AS ziel_plan_id, t.status::text AS ziel_status,
         w.status::text AS wait_status, (w.expires_at < NOW()) AS abgelaufen, w.shared_files AS dateien,
         (w.contributed_files && w.shared_files) AS beigetragen,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('deferred_op_index', w.deferred_op_indexes[o.nr::int],
                    'file_path', o.op->>'file_path', 'action', o.op->>'action') ORDER BY o.nr)
                     FROM jsonb_array_elements(w.deferred_ops) WITH ORDINALITY o(op, nr)), '[]'::jsonb) AS ops,
         ARRAY(SELECT w2.wait_token::text FROM file_batch_waits w2
                WHERE w2.wait_token <> w.wait_token AND w.status <> 'closed' AND w2.status <> 'closed'
                  AND w2.primary_plan_id IS NOT DISTINCT FROM w.primary_plan_id
                  AND w2.waiting_agent IS NOT DISTINCT FROM w.waiting_agent
                  AND w2.waiting_identity_id IS NOT DISTINCT FROM w.waiting_identity_id
                  AND w2.deferred_ops @> w.deferred_ops
                ORDER BY w2.wait_token) AS doppelt_mit,
         (SELECT count(*) FROM jsonb_array_elements(p.ops) po
           WHERE po->>'agent_id' IS NOT DISTINCT FROM p.owner_agent_id)::int AS im_plan
    FROM file_batch_waits w
    JOIN file_batch_plans p ON p.id = w.source_plan_id
    LEFT JOIN file_batch_plans t ON t.id = w.primary_plan_id
   WHERE w.source_plan_id = $1::bigint
   ORDER BY w.created_at, w.wait_token`;

interface Zeile {
  wait_token: string; ziel_plan_id: string | null; ziel_status: string | null; wait_status: string; abgelaufen: boolean;
  dateien: string[]; beigetragen: boolean; ops: AusgelagerterWait['ops']; doppelt_mit: string[]; im_plan: number;
}

/** Alle eigenen Waits eines Plans (auch geschlossene) mit Zustand und Zaehlern; null = keine ausgelagerten Ops. */
export async function leseAusgelagerteOps(planId: string): Promise<AusgelagerteOps | null> {
  try {
    const r = await getPool().query<Zeile>(SQL, [planId]);
    if (r.rows.length === 0) return null;
    const waits: AusgelagerterWait[] = r.rows.map((z) => ({
      wait_token: z.wait_token, ziel_plan_id: z.ziel_plan_id, ziel_status: z.ziel_status, wait_status: z.wait_status,
      zustand: zustandAusgelagert(z), abgelaufen: z.abgelaufen, dateien: z.dateien, ops: z.ops ?? [],
      ...(z.doppelt_mit?.length ? { doppelt_mit: z.doppelt_mit } : {}),
    }));
    const ausgelagert = waits.reduce((n, w) => n + w.ops.length, 0);
    const imPlan = r.rows[0].im_plan ?? 0;
    const nichtGeschrieben = waits.filter((w) => NICHT_GESCHRIEBEN.has(w.zustand)).reduce((n, w) => n + w.ops.length, 0);
    return {
      angefragt: imPlan + ausgelagert, im_plan: imPlan, ausgelagert, nicht_geschrieben: nichtGeschrieben, waits,
      hinweis: 'Ops dieses Plans, die beim plan() in Co-Edit-Waits ausgelagert wurden (Quelle PG file_batch_waits). '
        + 'committet/eingehaengt = im Ziel-Plan. verpasst/abgelaufen/geschlossen/wartet = NICHT geschrieben: neu planen, '
        + 'sobald das Ziel committet ist, oder per coedit_add beitragen. doppelt_mit = dieselben Ops in zwei Waits '
        + '(coedit_ready bleibt coedit_incomplete): Beitrag mit coedit_no_changes zurueckziehen:true schliessen und einmal neu planen.',
    };
  } catch (error) {
    return { angefragt: 0, im_plan: 0, ausgelagert: 0, nicht_geschrieben: 0, waits: [], hinweis: 'ausgelagerte Ops nicht lesbar', fehler: (error as Error).message };
  }
}

/** Antwortfeld fuer plan_status/commit: {} ohne ausgelagerte Ops, sonst {ausgelagerte_ops}. Wirft nie. */
export async function ausgelagertFeld(planId: string | number | null | undefined): Promise<Record<string, unknown>> {
  if (planId === null || planId === undefined || planId === '') return {};
  const a = await leseAusgelagerteOps(String(planId));
  return a ? { ausgelagerte_ops: a } : {};
}
