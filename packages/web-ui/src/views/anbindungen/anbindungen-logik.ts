/**
 * P30-T3: reine Logik der Seite „Anbindungen“ (ohne React und DOM), Vertraege aus rest-api routes/anbindungen.ts.
 * Fehlende Werte bleiben sichtbar fehlend („–“), nichts wird geschaetzt.
 */
import type { CliContainerAntwort } from './cli-container-logik';
import type { KontingentAntwort } from './kontingent-logik';

export interface AnbindungContainer {
  art: 'cli' | 'api'; runtime: string | null; name: string; ort: string; rechner: string | null; status: string; image: string | null;
  gestartet_am: string | null; laufzeit_s: number | null; ram_bytes: number | null; ram_grenze_bytes: number | null; messung_grund: string | null;
  agenten: number | null; clis: Array<{ runtime: string; name: string; anmeldung: string; version: string | null }>; aktionen: string[];
  /** P29-T22: Name des Docker-Containers (fehlt bei aelteren Servern). Runtimes mit gleichem Namen teilen sich EINEN Container. */
  container_name?: string | null;
}
export interface AnbindungModell {
  modell: string; name: string; kontext: number | null; preis_ein: number | null; preis_aus: number | null;
  frei: boolean; quelle: string; eintrag: boolean | null; waehlbar: boolean; grund_code: string | null; abhilfe: string | null;
  /** Modellimport (P30-T4): seit wann der Anbieter das Modell nicht mehr listet; neu = beim letzten Import hinzugekommen. Fehlt bei aelteren Servern. */
  anbieter_fehlt_seit?: string | null; neu?: boolean;
}
export interface AnbindungAnbieter {
  id: string; art: 'cli' | 'api'; name: string; eintrag: boolean | null; anmeldung: string; grund_code: string | null; stand: string | null;
  modelle: AnbindungModell[];
  agy_anmeldung?: CliContainerAntwort['agy_anmeldung'];
  agy_anmeldung_geprueft_am?: string | null;
  agy_kontingent?: KontingentAntwort;
}
export interface ApiKosten { gesamt: { usd: number }; je_modell: Array<{ modell: string; usd: number }> }

export function dauerText(sekunden: number | null): string {
  if (sekunden === null || sekunden < 0) return '–';
  const t = Math.floor(sekunden / 86400), h = Math.floor((sekunden % 86400) / 3600), m = Math.floor((sekunden % 3600) / 60);
  if (t) return t + ' T ' + h + ' Std';
  if (h) return h + ' Std ' + m + ' Min';
  return m + ' Min';
}

const gb = (b: number): string => (b / 1073741824).toLocaleString('de-DE', { maximumFractionDigits: 1 });
export function speicherText(belegt: number | null, grenze: number | null): string {
  if (belegt === null) return '–';
  return grenze ? gb(belegt) + ' / ' + gb(grenze) + ' GB' : gb(belegt) + ' GB';
}
export const speicherAnteil = (belegt: number | null, grenze: number | null): number | null =>
  belegt === null || !grenze ? null : Math.min(100, Math.max(0, Math.round((belegt / grenze) * 100)));

const STATUS: Record<string, string> = { running: 'läuft', stopped: 'gestoppt', created: 'angelegt', not_created: 'nicht eingerichtet', error: 'Fehler' };
export const statusText = (s: string): string => STATUS[s] ?? s;
export const anmeldungText = (s: string): string => (s === 'authenticated' ? 'angemeldet' : s === 'not_authenticated' ? 'nicht angemeldet' : 'nicht geprüft');
/** P29-T26: Anmeldestatus von Antigravity (Feld agy_anmeldung aus cli-container-zustand); fehlendes Feld = nicht geprueft. */
export const agyAnmeldungText = (a: string | null | undefined): string => (a === 'ja' ? 'angemeldet' : a === 'nein' ? 'nicht angemeldet' : a === 'binary_fehlt' ? 'nicht installiert' : 'nicht geprüft');
/** Der Projekt-Schalter entscheidet in der Projektsicht; die accountweite Sicht liest denselben Messcache über den globalen Schalter. */
export function agyAnbindungAnzeige(projektAktiv: boolean, projekt: CliContainerAntwort | null, anbieter?: AnbindungAnbieter) {
  const quelle = projektAktiv ? projekt : anbieter;
  return {
    anmeldung: quelle?.agy_anmeldung ? agyAnmeldungText(quelle.agy_anmeldung) : anmeldungText(anbieter?.anmeldung ?? 'unknown'),
    geprueftAm: quelle?.agy_anmeldung_geprueft_am ?? null,
    kontingent: (projektAktiv ? projekt?.kontingent : anbieter?.agy_kontingent) ?? null,
  };
}
export const rechnerText = (c: AnbindungContainer): string => (c.ort === 'knoten' ? 'Tray-Knoten ' + (c.rechner ?? 'unbekannt') : 'Server');
export const startartText = (c: AnbindungContainer): string =>
  c.art === 'api' ? 'Teil der Synapse-API' : c.ort === 'knoten' ? 'Docker über den Tray' : 'Docker auf dem Server';

/** Ein CLI-Container, der noch nie eingerichtet wurde, ist kein Container. */
export const eingerichtet = (c: AnbindungContainer): boolean => c.art === 'api' || c.status !== 'not_created';

/**
 * P29-T22: Eine Karte = ein physischer Container. Die Seite bekommt je CLI-Runtime einen Eintrag; Runtimes im selben Container (gleicher Ort,
 * Rechner und container_name, z. B. synapse-runtime-cli) werden zu EINER Karte mit den CLIs als Zeilen. Ohne container_name (aelterer Server),
 * die API-Karte und Einzelcontainer bleiben unveraendert. Eingabe wird nicht veraendert.
 */
export interface AnbindungKarte extends AnbindungContainer { runtimes: string[]; geteilt: boolean }
export function gruppiereKarten(container: AnbindungContainer[]): AnbindungKarte[] {
  const karten: AnbindungKarte[] = [];
  const nachSchluessel = new Map<string, AnbindungKarte>();
  for (const c of container) {
    const schluessel = c.art === 'cli' && c.container_name ? [c.ort, c.rechner ?? '', c.container_name].join('|') : null;
    const karte = schluessel ? nachSchluessel.get(schluessel) : undefined;
    if (!karte) {
      const neu: AnbindungKarte = { ...c, clis: [...(c.clis ?? [])], aktionen: [...(c.aktionen ?? [])], runtimes: c.runtime ? [c.runtime] : [], geteilt: false };
      karten.push(neu);
      if (schluessel) nachSchluessel.set(schluessel, neu);
      continue;
    }
    karte.geteilt = true;
    karte.name = c.container_name ?? karte.name;
    if (c.runtime && !karte.runtimes.includes(c.runtime)) karte.runtimes.push(c.runtime);
    for (const cli of c.clis ?? []) if (!karte.clis.some((x) => x.runtime === cli.runtime)) karte.clis.push(cli);
    for (const a of c.aktionen ?? []) if (!karte.aktionen.includes(a)) karte.aktionen.push(a);
    karte.agenten = karte.agenten === null && c.agenten === null ? null : (karte.agenten ?? 0) + (c.agenten ?? 0);
    karte.image = karte.image ?? c.image;
    karte.gestartet_am = karte.gestartet_am ?? c.gestartet_am;
    karte.laufzeit_s = karte.laufzeit_s ?? c.laufzeit_s;
    karte.ram_bytes = karte.ram_bytes ?? c.ram_bytes;
    karte.ram_grenze_bytes = karte.ram_grenze_bytes ?? c.ram_grenze_bytes;
    karte.messung_grund = karte.messung_grund ?? c.messung_grund;
  }
  return karten;
}

export function usdText(n: number | null): string {
  return n === null ? '–' : n.toLocaleString('de-DE', { minimumFractionDigits: n > 0 && n < 1 ? 2 : 0, maximumFractionDigits: 2 }) + ' $';
}
export function kontextText(n: number | null): string {
  if (!n) return '–';
  return n >= 1_000_000 ? (n / 1_000_000).toLocaleString('de-DE', { maximumFractionDigits: 1 }) + ' Mio.' : Math.round(n / 1000) + ' Tsd.';
}

/** Verbrauch eines Anbieters = Summe seiner Modelle. */
export function anbieterKosten(a: AnbindungAnbieter, kosten: ApiKosten | null): number | null {
  if (!kosten) return null;
  const aliase = new Set(a.modelle.map((m) => m.modell));
  return kosten.je_modell.filter((z) => aliase.has(z.modell)).reduce((n, z) => n + z.usd, 0);
}

/** P30-T4: Antwort von GET /api/anbindungen/abgleich. */
export interface AbgleichStand {
  schalter: { aktiv: boolean }; zeitpunkt: string | null; naechster_ab: string | null; preise_fehler: string | null;
  anbieter: Array<{ anbieter: string; status: string; fehler: string | null; neu: string[]; fehlen: string[]; guthaben_usd: number | null; hinweis: string | null }>;
  aenderungen: Array<{ anbieter: string; modell: string; prozent: number }>;
  cutoffs?: { aktualisiert: number; unbekannt: Array<{ anbieter: string; modell: string }>; fehler: string | null } | null;
  /** P30-T11: Warnschwelle fuers Anbieter-Guthaben in USD. */
  guthaben_schwelle_usd?: number;
}

/** P30-T11: Eingabe der Warnschwelle: ganze Dollar 0 bis 100000 (Komma/Punkt-Nachkommastellen sind ungueltig); undefined = ungueltig. */
export function schwelleEingabe(text: string): number | undefined {
  const t = text.trim();
  if (!/^\d{1,6}$/.test(t)) return undefined;
  const n = Number(t);
  return n <= 100_000 ? n : undefined;
}

/** P30-T11: Guthaben-Zeile je API-Anbieter; null = nichts zeigen (noch kein Abgleich). Anthropic hat keinen abrufbaren Kontostand. */
export function guthabenText(a: AbgleichStand | null, anbieter: string): { text: string; warnung: boolean } | null {
  if (!a?.zeitpunkt) return null;
  const z = a.anbieter.find((x) => x.anbieter === anbieter);
  if (!z) return null;
  const zusatz = z.hinweis && anbieter === 'openrouter-api' ? ' · ' + z.hinweis : '';
  if (z.guthaben_usd !== null) {
    const unter = a.guthaben_schwelle_usd !== undefined && a.guthaben_schwelle_usd > 0 && z.guthaben_usd < a.guthaben_schwelle_usd;
    return { text: 'Guthaben beim Anbieter ' + usdText(z.guthaben_usd) + (unter ? ' – unter der Warnschwelle (' + usdText(a.guthaben_schwelle_usd ?? 0) + ')' : '') + zusatz, warnung: unter };
  }
  if (anbieter === 'anthropic-api') return { text: 'Guthaben nicht abrufbar – siehe Konsole des Anbieters', warnung: false };
  if (z.status === 'ohne_zugang') return { text: 'Guthaben: kein Schlüssel hinterlegt', warnung: false };
  return z.status === 'ok' ? { text: 'Guthaben beim Anbieter nicht abgerufen' + zusatz, warnung: false } : null;
}
export function zeitText(iso: string | null): string {
  if (!iso) return 'noch nie';
  return new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}
export function aenderungText(a: AbgleichStand | null, anbieter: string, modell: string): { text: string; richtung: 'hoch' | 'runter' | '' } {
  if (!a?.zeitpunkt) return { text: '–', richtung: '' };
  const z = a.aenderungen.find((x) => x.anbieter === anbieter && x.modell === modell);
  if (!z) return { text: 'unverändert', richtung: '' };
  const wert = Math.abs(z.prozent).toLocaleString('de-DE', { maximumFractionDigits: 1 });
  return z.prozent > 0 ? { text: '▲ +' + wert + ' %', richtung: 'hoch' } : z.prozent < 0 ? { text: '▼ −' + wert + ' %', richtung: 'runter' } : { text: 'geändert', richtung: '' };
}
/** Was beim letzten Abgleich eines Anbieters auffiel; leer = nichts. */
export function abgleichHinweise(a: AbgleichStand | null, anbieter: string): string[] {
  const z = a?.anbieter.find((x) => x.anbieter === anbieter);
  if (!z) return [];
  const nativeAnbieter = anbieter === 'claude' ? 'anthropic' : anbieter === 'codex' ? 'openai' : anbieter;
  const unbekannt = [...new Set(a?.cutoffs?.unbekannt
    .filter(m => m.anbieter === anbieter || m.anbieter === nativeAnbieter).map(m => m.modell) ?? [])];
  return [
    ...(z.status === 'fehler' ? ['Abgleich fehlgeschlagen: ' + (z.fehler ?? 'unbekannt')] : []),
    ...(unbekannt.length ? ['Cutoff unbekannt: ' + unbekannt.slice(0, 4).join(', ') +
      (unbekannt.length > 4 ? ' (+' + (unbekannt.length - 4) + ' weitere)' : '')] : []),
    ...(z.fehlen.length ? ['Beim Anbieter nicht mehr gelistet: ' + z.fehlen.slice(0, 4).join(', ') + (z.fehlen.length > 4 ? ' … (+' + (z.fehlen.length - 4) + ' weitere, siehe Modellliste)' : '')] : []),
    ...(z.neu.length ? ['Neu beim Anbieter: ' + z.neu.slice(0, 4).join(', ') + (z.neu.length > 4 ? ' …' : '')] : []),
  ];
}

/** P30-T5: Budget je Anbieter (GET /api/anbindungen/budgets). */
export interface AnbieterBudget { anbieter: string; grenze_usd: number; zeitraum: string; verbraucht_usd: number; prozent: number; stufe: 'ok' | 'warnung' | 'kritisch' | 'gesperrt' }
export interface BudgetStandAnbieter { schalter: { aktiv: boolean }; budgets: AnbieterBudget[] }
export const zeitraumText = (z: string): string => (z === 'tag' ? 'Tag' : z === 'woche' ? 'Woche' : 'Monat');
export function budgetZeileAnbieter(b: AnbieterBudget, wirksam: boolean): string {
  const basis = usdText(b.verbraucht_usd) + ' von ' + usdText(b.grenze_usd) + ' je ' + zeitraumText(b.zeitraum) + ' (' + b.prozent.toLocaleString('de-DE', { maximumFractionDigits: 0 }) + ' %)';
  if (!wirksam) return basis + ' · wirkt noch nicht';
  return basis + (b.stufe === 'gesperrt' ? ' · gesperrt' : b.stufe === 'ok' ? ' · Sperre bei 100 %' : ' · Warnung');
}
/** Eingabe im Dialog: leer = entfernen, sonst Zahl ab 0,01 (Komma erlaubt); undefined = ungültig. */
export function budgetEingabe(text: string): number | null | undefined {
  const t = text.trim().replace(',', '.');
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0.01 ? n : undefined;
}

/** Anzeige-Zustand eines Chips: mit Schalter die wirksame Freigabe, sonst der gespeicherte Eintrag (wirkt noch nicht). */
export const chipAn = (m: AnbindungModell, wirksam: boolean): boolean => (wirksam ? m.frei : m.eintrag ?? m.frei);

export function kennzahlen(container: AnbindungContainer[], anbieter: AnbindungAnbieter[]) {
  const da = gruppiereKarten(container.filter(eingerichtet));
  return {
    container: da.length,
    laufen: da.filter((c) => c.status === 'running').length,
    rechner: new Set(da.map((c) => (c.ort === 'knoten' ? c.rechner : 'server'))).size,
    apis: anbieter.filter((a) => a.art === 'api' && a.anmeldung === 'authenticated').length,
  };
}

const FEHLER: Record<string, string> = {
  recht_fehlt: 'Dieses Konto darf das nicht ändern.',
  funktion_aus: 'Die Funktion ist ausgeschaltet (Schalter anbindungen_seite).',
  runtime_nur_lokal: 'Der Container läuft auf einem Tray-Knoten; Logs gibt es nur auf dem Server.',
  nicht_konfiguriert: 'Der Container ist noch nicht eingerichtet.',
};
export const fehlerMeldung = (code: string, sonst: string): string => FEHLER[code] ?? sonst;
