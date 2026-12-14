/**
 * P29-T17 Teil D2 (Koordinator-GO 14.12.2026): Ablage der Claude-Prozentwerte aus der Container-Mod in der vorhandenen Runtime-Statuszeile (runtime_ueberwachung_stand, Spalten
 * kontingent_messung JSONB und kontingent_messung_am; additiv, getrennt von der Sperre kontingent_bis/_art/_von/_gemeldet_am). KEIN Arbeitsspeicher: die API-Instanz darf neu starten.
 *  - Gespeichert wird NUR { gemessen_ms, fenster:[{ kind, prozent, reset_am }] } (nach normalisiereModKontingent, also keine Konto-ID, kein Token, keine Sitzungs-ID).
 *  - Die JUENGSTE Messung gewinnt (mehrere Wrapper-Agenten melden dasselbe Abo): eine aeltere Messung ueberschreibt nichts; gleich alt ueberschreibt.
 *  - Nur Runtime 'claude' (Codex hat seine Quelle in der Sitzungsdatei).
 *  - Lesen prueft die gespeicherte Form erneut und baut den Eintrag im Format von cli-container-zustand (status gemessen | veraltet | nicht_verfuegbar, Quelle 'mod').
 * Wirft beim Lesen nie (Fehler = nicht_verfuegbar, ohne Fehlertext). Db ist austauschbar (Test).
 */
import { getPool } from '../db/client.js';
import { baueModKontingentEintrag, normalisiereModKontingent } from './cli-kontingent-mod.js';
import type { ModKontingentMessung } from './cli-kontingent-mod.js';
import type { KontingentEintrag } from './cli-kontingent.js';

export const MOD_KONTINGENT_RUNTIME = 'claude' as const;
export interface ModKontingentDb { query(sql: string, werte?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }> }

export async function speichereModKontingent(runtime: string, messung: ModKontingentMessung, db: ModKontingentDb = getPool() as unknown as ModKontingentDb): Promise<{ gespeichert: boolean; grund: string | null }> {
  if (runtime !== MOD_KONTINGENT_RUNTIME) return { gespeichert: false, grund: 'runtime_unbekannt' };
  // Zweite Schranke (die Route hat schon normalisiert): nur gepruefte Zahlen kommen in die Datenbank.
  const m = normalisiereModKontingent(messung);
  if (!m) return { gespeichert: false, grund: 'messung_ungueltig' };
  const r = await db.query(
    `INSERT INTO runtime_ueberwachung_stand (runtime, kontingent_messung, kontingent_messung_am) VALUES ($1, $2::jsonb, $3::timestamptz)
     ON CONFLICT (runtime) DO UPDATE SET kontingent_messung = EXCLUDED.kontingent_messung, kontingent_messung_am = EXCLUDED.kontingent_messung_am
       WHERE runtime_ueberwachung_stand.kontingent_messung_am IS NULL OR runtime_ueberwachung_stand.kontingent_messung_am <= EXCLUDED.kontingent_messung_am
     RETURNING runtime`,
    [runtime, JSON.stringify(m), new Date(m.gemessen_ms).toISOString()]);
  return r.rows.length > 0 ? { gespeichert: true, grund: null } : { gespeichert: false, grund: 'aelter_als_gespeichert' };
}

/** Gespeicherte Messung als Anzeige-Eintrag; nie eine Zahl ohne Messzeit, nie ein Fehlertext nach aussen. */
export async function leseModKontingent(runtime: string, jetzt: number = Date.now(), db: ModKontingentDb = getPool() as unknown as ModKontingentDb): Promise<KontingentEintrag> {
  if (runtime !== MOD_KONTINGENT_RUNTIME) return baueModKontingentEintrag(null, jetzt, 'runtime_unbekannt');
  try {
    const r = await db.query('SELECT kontingent_messung FROM runtime_ueberwachung_stand WHERE runtime = $1', [runtime]);
    const roh = r.rows[0]?.kontingent_messung;
    if (roh === null || roh === undefined) return baueModKontingentEintrag(null, jetzt, 'noch_keine_messung_der_mod');
    const m = normalisiereModKontingent(typeof roh === 'string' ? JSON.parse(roh) : roh, jetzt);
    return baueModKontingentEintrag(m, jetzt, 'messung_ungueltig');
  } catch {
    return baueModKontingentEintrag(null, jetzt, 'lesen_fehlgeschlagen');
  }
}
