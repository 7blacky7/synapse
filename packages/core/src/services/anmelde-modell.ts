/**
 * P22-T331 (aus P22-T326, thought ab89d492 offen 3): chat(anmelden) uebernimmt das TATSAECHLICH laufende Modell.
 *
 * BEFUND: Das Profil-'modell' ist agent_identitaeten.modell_bestaetigt; der Principal nimmt modell_bestaetigt ?? modell_selbstauskunft
 *   (agent-identitaet.ts). Gesetzt wird modell_bestaetigt nur beim Anlegen (privilegiert) und nach einem bestaetigten CONTAINER-Start
 *   mit Lauf-Nachweis (plattform-agent-modellwechsel.ts bindeModellAnLauf). Ein PC-Lauf (interaktive Claude-Code-Sitzung ohne
 *   Synapse-Wrapper) liefert serverseitig KEIN Modell: kein Header, kein Hook (context-counter.sh/claude-session.sh melden es nicht),
 *   und der model-Parameter von chat(anmelden) wird als Selbstauskunft vom Principal-Modell ueberschrieben (agent-selbstfelder.ts
 *   modellNachBezeugung, P22-T10).
 *
 * REGEL (Schalter anmelde_modell EIN im Projekt der Identitaet; AUS = Bestand, keine Wirkung):
 *   1. Plattform-Lauf mit Nachweis (ausweisModellFuerAnmeldung liefert ein Modell): nichts tun - dort gilt T119.
 *   2. Main: nichts tun - sein Modell steuern die Runtime-Auftraege.
 *   3. Quelle: a) Selbstauskunft = model-Parameter DIESES anmelden-Aufrufs (der laufende Prozess selbst), sonst
 *      b) genau EINE lebende Wrapper-Zeile der Identitaet (running/idle, Aktivitaet juenger als 10 min) mit model.
 *      Ohne Quelle: Hinweis, wie das Modell gemeldet wird; nichts geaendert.
 *   4. Weicht das Modell von modell_bestaetigt ab: modell_bestaetigt = modell_selbstauskunft = Modell, startrezept.anmelde_modell
 *      (Debug: modell, quelle, vorher, lauf_id, am) und Audit agent_identitaet_audit 'modell_aus_anmeldung' (alt/neu).
 * DEBUG: Antwortfeld modell_lauf {schalter, modell, quelle, vorher, uebernommen, grund, hinweis?}. Wirft nie.
 */
import { getPool } from '../db/client.js';
import { leseProfilProduktSchalter } from './agent-profil-schalter.js';
import { listWrapperStatus } from './wrapper-status.js';
import { gleichesRegistriertesModell } from './model-registry.js';

export const ANMELDE_MODELL_FUNKTION = 'anmelde_modell' as const;
const WRAPPER_FRISCH_MS = 10 * 60_000;
const MODELL_MUSTER = /^[A-Za-z0-9._:/[\]-]{1,128}$/;

export type AnmeldeModellQuelle = 'selbstauskunft' | 'wrapper' | 'keine';
export interface AnmeldeModellErgebnis {
  schalter: { aktiv: boolean; quelle: string };
  modell: string | null;
  quelle: AnmeldeModellQuelle;
  vorher: string | null;
  uebernommen: boolean;
  grund: 'uebernommen' | 'unveraendert' | 'kein_nachweis' | 'plattform_lauf' | 'main' | 'fehler';
  hinweis?: string;
}

/** Rein, testbar: Quelle waehlen. Selbstauskunft vor Wrapper; Wrapper nur bei genau einer frischen lebenden Zeile. */
export function waehleAnmeldeModell(z: {
  selbstauskunft: unknown;
  wrapper: Array<{ status: string | null; model: string | null; lastActivity: Date | null }>;
  jetzt?: number;
}): { modell: string | null; quelle: AnmeldeModellQuelle } {
  const s = typeof z.selbstauskunft === 'string' ? z.selbstauskunft.trim() : '';
  if (s && MODELL_MUSTER.test(s)) return { modell: s, quelle: 'selbstauskunft' };
  const jetzt = z.jetzt ?? Date.now();
  const lebend = z.wrapper.filter(w => (w.status === 'running' || w.status === 'idle') && !!w.model?.trim()
    && !!w.lastActivity && jetzt - w.lastActivity.getTime() <= WRAPPER_FRISCH_MS);
  if (lebend.length === 1) return { modell: lebend[0].model!.trim(), quelle: 'wrapper' };
  return { modell: null, quelle: 'keine' };
}

export async function uebernehmeAnmeldeModell(e: {
  identity_id: string; project: string; rolle: string; lauf_id: string | null; selbstauskunft: unknown; plattform_lauf: boolean;
}): Promise<AnmeldeModellErgebnis | null> {
  let schalter = { aktiv: false, quelle: 'standard' };
  try {
    const s = await leseProfilProduktSchalter(ANMELDE_MODELL_FUNKTION, e.project);
    schalter = { aktiv: s.aktiv && !s.letzter_fehler, quelle: s.quelle };
    if (!schalter.aktiv) return null;
    const leer = { schalter, modell: null, quelle: 'keine' as const, vorher: null, uebernommen: false };
    if (e.rolle === 'main') return { ...leer, grund: 'main' };
    if (e.plattform_lauf) return { ...leer, grund: 'plattform_lauf' };
    const pool = getPool();
    const r = await pool.query<{ m: string | null }>('SELECT modell_bestaetigt AS m FROM agent_identitaeten WHERE id::text = $1', [e.identity_id]);
    const vorher = r.rows[0]?.m ?? null;
    const wrapper = (await listWrapperStatus(e.project)).filter(w => w.identityId === e.identity_id)
      .map(w => ({ status: w.status ?? null, model: w.model ?? w.modelFullId ?? null, lastActivity: w.lastActivity ?? null }));
    const wahl = waehleAnmeldeModell({ selbstauskunft: e.selbstauskunft, wrapper });
    if (!wahl.modell) {
      return { schalter, modell: null, quelle: 'keine', vorher, uebernommen: false, grund: 'kein_nachweis',
        hinweis: 'Kein Modellnachweis fuer diesen Lauf. Melde dein laufendes Modell mit chat(action:"anmelden", model:"<dein Modell>").' };
    }
    if (await gleichesRegistriertesModell(wahl.modell,vorher)) {
      return { schalter, modell: vorher, quelle: wahl.quelle, vorher, uebernommen: false, grund: 'unveraendert' };
    }
    const debug = { modell: wahl.modell, quelle: wahl.quelle, vorher, lauf_id: e.lauf_id, am: new Date().toISOString() };
    const u = await pool.query(
      `UPDATE agent_identitaeten SET modell_bestaetigt = $2, modell_selbstauskunft = $2,
         startrezept = jsonb_set(COALESCE(startrezept, '{}'::jsonb), '{anmelde_modell}', $3::jsonb)
       WHERE id::text = $1 AND rolle <> 'main'`, [e.identity_id, wahl.modell, JSON.stringify(debug)]);
    if (!(u.rowCount ?? 0)) return { schalter, modell: wahl.modell, quelle: wahl.quelle, vorher, uebernommen: false, grund: 'fehler' };
    await pool.query(
      `INSERT INTO agent_identitaet_audit (identity_id, wer, aktion, alt, neu, grund) VALUES ($1,'anmelde-modell','modell_aus_anmeldung',$2::jsonb,$3::jsonb,$4)`,
      [e.identity_id, JSON.stringify({ modell_bestaetigt: vorher }), JSON.stringify({ modell_bestaetigt: wahl.modell, quelle: wahl.quelle }),
        'P22-T331: chat(anmelden) uebernimmt das laufende Modell (' + wahl.quelle + ')']).catch(() => undefined);
    return { schalter, modell: wahl.modell, quelle: wahl.quelle, vorher, uebernommen: true, grund: 'uebernommen' };
  } catch {
    return schalter.aktiv ? { schalter, modell: null, quelle: 'keine', vorher: null, uebernommen: false, grund: 'fehler' } : null;
  }
}
