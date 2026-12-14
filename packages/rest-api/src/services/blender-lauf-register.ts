/**
 * P32-T5 (ahorn A2): Register der laufenden Blender-Auftraege dieser API-Instanz. Es verbindet Kapazitaet (Platz erwerben), Statusuebergaenge (wartet -> laeuft -> fertig|fehler)
 * und den Abbruch in der RICHTIGEN REIHENFOLGE: erst das Abbruch-Signal (Runner beendet den Container, eine laufende Ablage laeuft aus), erst NACH dem Ende des Laufs
 * wird der Status 'abgebrochen' gesetzt. Vorher bliebe der Auftrag 'laeuft' und der Loesch-Blocker (projekt-loeschen) haelt das Projekt fest, bis nichts mehr schreibt.
 * Die eigentliche Ausfuehrung (Runner + Ablage, T10) uebergibt der Aufrufer als fn; sie MUSS vor dem Schreiben einer Datei pruefeBlenderAuftragAktiv() rufen (A1).
 */
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import { setTimeout, clearTimeout } from 'node:timers';
import {
  BlenderKapazitaetFehler, beendeBlenderAuftrag, brecheBlenderAuftragInDb, starteBlenderAuftrag,
  type BlenderDb, type BlenderFreigabe, type BlenderKapazitaet, type BlenderKnotenLage, type BlenderPlatzArt,
} from '@synapse/core';

/** Lage des Knotens aus dem Prozess: MemAvailable aus /proc/meminfo (Linux), sonst os.freemem. Bei Docker Desktop/WSL zaehlt das Limit der VM (T12 misst nach). */
export async function blenderLageAusProzess(): Promise<BlenderKnotenLage> {
  try {
    const t = await readFile('/proc/meminfo', 'utf8');
    const frei = /^MemAvailable:\s+(\d+) kB/m.exec(t);
    const ges = /^MemTotal:\s+(\d+) kB/m.exec(t);
    if (frei && ges) return { ramFreiMb: Math.floor(Number(frei[1]) / 1024), ramGesamtMb: Math.floor(Number(ges[1]) / 1024) };
  } catch { /* kein /proc: Rueckfall */ }
  return { ramFreiMb: Math.floor(os.freemem() / 1048576), ramGesamtMb: Math.floor(os.totalmem() / 1048576) };
}

/** Eigenes kleines Abbruch-Signal (kompatibel zu AbortSignal), damit weder DOM- noch Node-Globale gebraucht werden. */
export class BlenderAbbruch {
  aborted = false;
  private readonly hoerer = new Set<() => void>();
  addEventListener(_typ: 'abort', fn: () => void): void { if (this.aborted) fn(); else this.hoerer.add(fn); }
  removeEventListener(_typ: 'abort', fn: () => void): void { this.hoerer.delete(fn); }
  abort(): void { if (this.aborted) return; this.aborted = true; const h = [...this.hoerer]; this.hoerer.clear(); for (const fn of h) { try { fn(); } catch { /* Hoerer darf den Abbruch nicht stoppen */ } } }
}

/** Z2 (ahorn): neue Auftraege erst, wenn das Aufraeumen nach dem API-Start durch ist. beginneBlenderAltlasten() setzt das Tor (gibt die Freigabefunktion zurueck), warteAufBlenderAltlasten() wartet darauf (T10 vor dem ANLEGEN eines Auftrags und fuehreAus). */
let altlastenTor: Promise<void> = Promise.resolve();
export function beginneBlenderAltlasten(): () => void {
  let frei: () => void = () => undefined;
  altlastenTor = new Promise<void>((r) => { frei = r; });
  return frei;
}
export function warteAufBlenderAltlasten(): Promise<void> { return altlastenTor; }

export interface BlenderLaufAbschluss { ok: boolean; fehler_code?: string | null; fehler_text?: string | null; dauer_ms?: number | null; ergebnis?: unknown; }
export type BlenderLaufEndstand = 'fertig' | 'fehler' | 'abgebrochen';

function mitFrist(p: Promise<void>, ms: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const t = setTimeout(() => resolve(false), ms);
    p.then(() => { clearTimeout(t); resolve(true); }, () => { clearTimeout(t); resolve(true); });
  });
}

export class BlenderLaufRegister {
  private readonly laeufe = new Map<string, { abbruch: BlenderAbbruch; fertig: Promise<void> }>();
  constructor(private readonly db: BlenderDb, private readonly kapazitaet: BlenderKapazitaet) {}

  laeuftAuftrag(auftragId: string): boolean { return this.laeufe.has(auftragId); }

  /**
   * Fuehrt einen Auftrag aus: Platz erwerben (Warteschlange mit Frist), wartet -> laeuft, fn(signal) ausfuehren, Endstatus setzen, Platz freigeben.
   * Scheitert die Kapazitaet (Frist, Warteschlange voll), endet der Auftrag mit fehler_code (wartefrist_abgelaufen | warteschlange_voll).
   * fn darf nicht werfen muessen: eine Ausnahme wird als fehler (lauf_ausnahme) gebucht.
   */
  async fuehreAus(auftragId: string, art: BlenderPlatzArt, fn: (signal: BlenderAbbruch) => Promise<BlenderLaufAbschluss>, o: { fristSekunden?: number; knoten?: string } = {}): Promise<{ status: BlenderLaufEndstand; fehler_code: string | null }> {
    await warteAufBlenderAltlasten();
    if (this.laeufe.has(auftragId)) throw new Error('auftrag_laeuft_schon');
    const abbruch = new BlenderAbbruch();
    let fertigAufloesen: () => void = () => undefined;
    const fertig = new Promise<void>((r) => { fertigAufloesen = r; });
    this.laeufe.set(auftragId, { abbruch, fertig });
    let freigabe: BlenderFreigabe | null = null;
    // Z1 (ahorn): nach einem Abbruch setzt fuehreAus selbst 'abgebrochen' (bedingtes UPDATE, vertraegt brecheAb() zugleich), auch wenn brecheAb() wegen der Frist geworfen hat.
    const alsAbgebrochen = async (): Promise<{ status: BlenderLaufEndstand; fehler_code: string | null }> => {
      try { await brecheBlenderAuftragInDb(this.db, auftragId); } catch { /* Neustart-Aufraeumen faengt es auf */ }
      return { status: 'abgebrochen', fehler_code: null };
    };
    // K3 (ahorn): Endstatus einmal wiederholen; scheitert auch das, meldet der Rueckgabewert den Grund statt den Auftrag still auf 'laeuft' zu lassen.
    const speichereEnde = async (a: BlenderLaufAbschluss): Promise<boolean> => {
      for (let i = 0; i < 2; i++) { try { await beendeBlenderAuftrag(this.db, auftragId, a); return true; } catch { /* zweiter Versuch */ } }
      return false;
    };
    try {
      try {
        freigabe = await this.kapazitaet.erwerbe(art, { signal: abbruch, fristSekunden: o.fristSekunden });
      } catch (e) {
        const roh = (e as { code?: unknown }).code;
        const code = e instanceof BlenderKapazitaetFehler && typeof roh === 'string' ? roh : 'kapazitaet_fehler';
        if (code === 'abgebrochen') return alsAbgebrochen();
        await speichereEnde({ ok: false, fehler_code: code, fehler_text: (e as Error).message });
        return { status: 'fehler', fehler_code: code };
      }
      if (abbruch.aborted || !(await starteBlenderAuftrag(this.db, auftragId, o.knoten))) return alsAbgebrochen();
      let r: BlenderLaufAbschluss;
      try { r = await fn(abbruch); } catch (e) { r = { ok: false, fehler_code: 'lauf_ausnahme', fehler_text: (e as Error).message }; }
      // Wurde waehrend des Laufs abgebrochen, setzt brecheAb() den Status NACH dem Ende (A2); hier nichts ueberschreiben.
      if (abbruch.aborted) return alsAbgebrochen();
      if (!(await speichereEnde(r))) return { status: 'fehler', fehler_code: 'status_speichern_fehlgeschlagen' };
      return { status: r.ok ? 'fertig' : 'fehler', fehler_code: r.ok ? null : (r.fehler_code ?? 'fehler') };
    } finally {
      if (freigabe) freigabe.freigeben();
      this.laeufe.delete(auftragId);
      fertigAufloesen();
    }
  }

  /**
   * A2: Abbrechen = (1) Signal an Runner/Warteschlange, (2) warten, bis der Lauf samt Ablage zu Ende ist (hoechstens fristMs), (3) erst dann Status 'abgebrochen'.
   * Dauert das Auslaufen laenger als die Frist, wirft die Methode und der Status bleibt (der Blocker haelt das Projekt weiter fest) - nie ein Status ohne ausgelaufenen Lauf.
   * Ohne Eintrag in diesem Register (Auftrag laeuft nicht in dieser Instanz) wird nur der Status gesetzt.
   */
  async brecheAb(auftragId: string, o: { fristMs?: number } = {}): Promise<boolean> {
    const l = this.laeufe.get(auftragId);
    if (l) {
      l.abbruch.abort();
      const aus = await mitFrist(l.fertig, o.fristMs ?? 60_000);
      if (!aus) throw new Error('abbruch_dauert_zu_lange');
    }
    return brecheBlenderAuftragInDb(this.db, auftragId);
  }
}
