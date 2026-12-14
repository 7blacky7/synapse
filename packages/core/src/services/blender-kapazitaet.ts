/**
 * P32-T5 (Blender-Dienst Stufe 1, B3/B4/K2/K3): Kapazitaet des Server-Knotens. Reine Regeln + eine kleine Warteschlange im API-Prozess, kein Docker, keine DB.
 *  - Hoechstens renderMax (1) Render gleichzeitig je Knoten; weitere warten in einer BEGRENZTEN Warteschlange mit Frist (K3) und scheitern danach mit Grund.
 *  - Bearbeitungsauftraege (info, export, abhaengigkeiten) sind durch RAM und Kerne-Deckel getrennt begrenzt: ZUSAETZLICHE Plaetze =
 *    floor((RAM frei JETZT - Reserve - Render-Spitze) / RAM je Bearbeitung); die Render-Spitze wird nur abgezogen, wenn gerade KEIN Render laeuft (K2: laeuft
 *    einer, steckt sein RAM schon im freien Speicher). Laufende UND wartende Container belegen RAM, bis sie beendet sind - hier zaehlen nur laufende, weil wartende
 *    Auftraege noch keinen Container haben.
 *  - Kerne: der Dienst darf insgesamt kernDeckel Kerne belegen, je Container cpusJeAuftrag (= --cpus). Das ist bewusst strenger als Gesamtfassung 6.2 b (dort zaehlen nur
 *    Bearbeitungen): ein Render und eine Bearbeitung teilen sich denselben Deckel, damit der Server nicht ruckelt. Standard: ein Container zur Zeit; hoeher per Einstellung.
 *  - tmpfs zaehlt zum Speicherlimit (Probe C2); die Werte hier sind Start-Werte aus der Messung (Linux-PC: Render 867 MB Spitze, info 337 MB) und werden bei T12 auf Unraid nachgemessen.
 * Die Auswahl ist strikt FIFO: wer zuerst wartet, startet zuerst (kein Ueberholen, keine Aushungerung).
 */
import { setTimeout, clearTimeout } from 'node:timers';
import { BLENDER_LIMITS } from './blender-bruecke.js';

export type BlenderPlatzArt = 'render' | 'bearbeitung';
export type BlenderPlatzGrund = 'render_belegt' | 'zu_wenig_speicher' | 'zu_wenig_kerne' | 'lage_unbekannt';

export interface BlenderKapazitaetEinstellung {
  renderMax: number; kernDeckel: number; cpusJeAuftrag: number;
  reserveMb: number; reserveAnteil: number; renderSpitzeMb: number; bearbeitungMb: number;
  warteschlangeMax: number; wartefristSekunden: Record<BlenderPlatzArt, number>; pruefIntervallMs: number;
}

export const BLENDER_KAPAZITAET_STANDARD: BlenderKapazitaetEinstellung = {
  renderMax: 1, kernDeckel: BLENDER_LIMITS.cpus, cpusJeAuftrag: BLENDER_LIMITS.cpus,
  reserveMb: 4096, reserveAnteil: 0.25, renderSpitzeMb: 1024, bearbeitungMb: 512,
  warteschlangeMax: 8, wartefristSekunden: { render: 300, bearbeitung: 120 }, pruefIntervallMs: 2000,
};

/** Einstellung mit Standardwerten; ungueltige Werte (nicht endlich, <= 0, bzw. < 0 bei Reserve) werden abgewiesen statt still ersetzt. */
export function blenderKapazitaetEinstellung(teil: Partial<BlenderKapazitaetEinstellung> = {}): BlenderKapazitaetEinstellung {
  const e: BlenderKapazitaetEinstellung = { ...BLENDER_KAPAZITAET_STANDARD, ...teil, wartefristSekunden: { ...BLENDER_KAPAZITAET_STANDARD.wartefristSekunden, ...(teil.wartefristSekunden ?? {}) } };
  const pos = (n: number, name: string) => { if (!Number.isFinite(n) || n <= 0) throw new Error('blender_kapazitaet_ungueltig: ' + name); };
  pos(e.renderMax, 'renderMax'); pos(e.kernDeckel, 'kernDeckel'); pos(e.cpusJeAuftrag, 'cpusJeAuftrag'); pos(e.renderSpitzeMb, 'renderSpitzeMb'); pos(e.bearbeitungMb, 'bearbeitungMb');
  pos(e.warteschlangeMax, 'warteschlangeMax'); pos(e.pruefIntervallMs, 'pruefIntervallMs'); pos(e.wartefristSekunden.render, 'wartefrist.render'); pos(e.wartefristSekunden.bearbeitung, 'wartefrist.bearbeitung');
  if (!Number.isFinite(e.reserveMb) || e.reserveMb < 0 || !Number.isFinite(e.reserveAnteil) || e.reserveAnteil < 0 || e.reserveAnteil >= 1) throw new Error('blender_kapazitaet_ungueltig: reserve');
  return e;
}

export interface BlenderKnotenLage { ramFreiMb: number; ramGesamtMb: number; }
export interface BlenderBelegung { render: number; bearbeitung: number; }
export interface BlenderPlatzUrteil { frei: boolean; grund: BlenderPlatzGrund | null; plaetzeRam: number; plaetzeKerne: number; reserveMb: number; }

/** Reserve = das Groessere aus festem Wert und Anteil am Gesamtspeicher (Standard 25 % / 4 GB). */
export function blenderReserveMb(lage: BlenderKnotenLage, e: BlenderKapazitaetEinstellung): number {
  return Math.max(e.reserveMb, Math.ceil(Math.max(0, lage.ramGesamtMb) * e.reserveAnteil));
}

/** Darf jetzt ein weiterer Container dieser Art starten? Reine Funktion (testbar ohne Docker). */
export function pruefeBlenderPlatz(art: BlenderPlatzArt, lage: BlenderKnotenLage, b: BlenderBelegung, e: BlenderKapazitaetEinstellung): BlenderPlatzUrteil {
  const reserve = blenderReserveMb(lage, e);
  const kernFrei = Math.max(0, Math.floor((e.kernDeckel - (b.render + b.bearbeitung) * e.cpusJeAuftrag) / e.cpusJeAuftrag));
  const renderRam = b.render > 0 ? 0 : e.renderSpitzeMb;
  const plaetzeRam = Math.max(0, Math.floor((lage.ramFreiMb - reserve - renderRam) / e.bearbeitungMb));
  const urteil = (grund: BlenderPlatzGrund | null): BlenderPlatzUrteil => ({ frei: grund === null, grund, plaetzeRam, plaetzeKerne: kernFrei, reserveMb: reserve });
  if (!Number.isFinite(lage.ramFreiMb) || !Number.isFinite(lage.ramGesamtMb)) return urteil('lage_unbekannt');
  if (art === 'render') {
    if (b.render >= e.renderMax) return urteil('render_belegt');
    if (lage.ramFreiMb - reserve < e.renderSpitzeMb) return urteil('zu_wenig_speicher');
    if (kernFrei < 1) return urteil('zu_wenig_kerne');
    return urteil(null);
  }
  if (plaetzeRam < 1) return urteil('zu_wenig_speicher');
  if (kernFrei < 1) return urteil('zu_wenig_kerne');
  return urteil(null);
}

export class BlenderKapazitaetFehler extends Error {
  constructor(public readonly code: 'warteschlange_voll' | 'wartefrist_abgelaufen' | 'abgebrochen', message: string, public readonly grund: string | null = null) { super(message); this.name = 'BlenderKapazitaetFehler'; }
}

/** Minimaler Abbruch-Signal-Typ (kompatibel zu AbortSignal). */
export interface BlenderKapazitaetSignal {
  readonly aborted: boolean;
  addEventListener(typ: 'abort', fn: () => void, opt?: { once?: boolean }): void;
  removeEventListener(typ: 'abort', fn: () => void): void;
}
export interface BlenderFreigabe { readonly art: BlenderPlatzArt; freigeben(): void; }

interface Warter { art: BlenderPlatzArt; resolve: (f: BlenderFreigabe) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout>; signal?: BlenderKapazitaetSignal; abbruch?: () => void; }

export class BlenderKapazitaet {
  private readonly e: BlenderKapazitaetEinstellung;
  private readonly lage: () => Promise<BlenderKnotenLage> | BlenderKnotenLage;
  private readonly belegung: BlenderBelegung = { render: 0, bearbeitung: 0 };
  private readonly warte: Warter[] = [];
  private tick: ReturnType<typeof setTimeout> | null = null;
  private verteilt = false;
  private nochmal = false;
  private letzterGrund: string | null = null;

  constructor(o: { einstellung?: Partial<BlenderKapazitaetEinstellung>; lage: () => Promise<BlenderKnotenLage> | BlenderKnotenLage }) {
    this.e = blenderKapazitaetEinstellung(o.einstellung);
    this.lage = o.lage;
  }

  /** Zustand fuer Admin/Debug (Knotenliste, T8): Belegung, Wartende, letzter Grund fuers Warten. */
  zustand(): { belegung: BlenderBelegung; wartend: number; letzterGrund: string | null; einstellung: BlenderKapazitaetEinstellung } {
    return { belegung: { ...this.belegung }, wartend: this.warte.length, letzterGrund: this.letzterGrund, einstellung: this.e };
  }

  /**
   * Wartet auf einen Platz. Wirft BlenderKapazitaetFehler: warteschlange_voll (sofort), wartefrist_abgelaufen (mit Grund), abgebrochen (Signal).
   * Der Aufrufer MUSS freigeben() im finally rufen (idempotent).
   */
  erwerbe(art: BlenderPlatzArt, o: { signal?: BlenderKapazitaetSignal; fristSekunden?: number } = {}): Promise<BlenderFreigabe> {
    if (o.signal?.aborted) return Promise.reject(new BlenderKapazitaetFehler('abgebrochen', 'Abgebrochen.'));
    if (this.warte.length >= this.e.warteschlangeMax) return Promise.reject(new BlenderKapazitaetFehler('warteschlange_voll', 'Warteschlange voll (' + String(this.e.warteschlangeMax) + ').', this.letzterGrund));
    return new Promise<BlenderFreigabe>((resolve, reject) => {
      const frist = (o.fristSekunden ?? this.e.wartefristSekunden[art]) * 1000;
      const w: Warter = {
        art, resolve, reject, signal: o.signal,
        timer: setTimeout(() => this.entferne(w, new BlenderKapazitaetFehler('wartefrist_abgelaufen', 'Kein Platz frei innerhalb der Frist' + (this.letzterGrund ? ': ' + this.letzterGrund : '.'), this.letzterGrund)), frist),
      };
      if (o.signal) { w.abbruch = () => this.entferne(w, new BlenderKapazitaetFehler('abgebrochen', 'Abgebrochen.')); o.signal.addEventListener('abort', w.abbruch, { once: true }); }
      this.warte.push(w);
      void this.verteile();
    });
  }

  private entferne(w: Warter, fehler: Error): void {
    const i = this.warte.indexOf(w);
    if (i < 0) return;
    this.warte.splice(i, 1);
    clearTimeout(w.timer);
    if (w.signal && w.abbruch) w.signal.removeEventListener('abort', w.abbruch);
    w.reject(fehler);
    this.planeTick();
  }

  private freigabeFuer(art: BlenderPlatzArt): BlenderFreigabe {
    let frei = false;
    return { art, freigeben: () => { if (frei) return; frei = true; this.belegung[art] = Math.max(0, this.belegung[art] - 1); void this.verteile(); } };
  }

  private async verteile(): Promise<void> {
    if (this.verteilt) { this.nochmal = true; return; }
    this.verteilt = true;
    try {
      do {
        this.nochmal = false;
        while (this.warte.length > 0) {
          let lage: BlenderKnotenLage;
          try { lage = await this.lage(); } catch { this.letzterGrund = 'lage_unbekannt'; break; }
          const w = this.warte[0];
          if (!w) break;
          const u = pruefeBlenderPlatz(w.art, lage, this.belegung, this.e);
          this.letzterGrund = u.frei ? null : u.grund;
          if (!u.frei) break;
          this.warte.shift();
          clearTimeout(w.timer);
          if (w.signal && w.abbruch) w.signal.removeEventListener('abort', w.abbruch);
          this.belegung[w.art]++;
          w.resolve(this.freigabeFuer(w.art));
        }
      } while (this.nochmal);
    } finally {
      this.verteilt = false;
      this.planeTick();
    }
  }

  /** Solange jemand wartet, den Speicher regelmaessig neu pruefen (er aendert sich auch ohne Freigabe). */
  private planeTick(): void {
    if (this.warte.length === 0) { if (this.tick) { clearTimeout(this.tick); this.tick = null; } return; }
    if (this.tick) return;
    this.tick = setTimeout(() => { this.tick = null; void this.verteile(); }, this.e.pruefIntervallMs);
  }
}
