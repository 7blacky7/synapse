/**
 * P29-T17 Plan C: reine Logik der Kontingent-Anzeige je CLI im Dialog 'Container hinzufuegen' (Vertrag: Feld kontingent der Route
 * GET /api/projects/:name/cli-container-zustand, core cli-kontingent.ts). Ohne Netz und Oberflaeche (node --experimental-strip-types testbar).
 * Die UI rechnet nichts nach und schaetzt nichts: eine Zahl steht nur mit Quelle und Messzeit da, ein fehlendes Fenster steht ausdruecklich als
 * 'nicht geliefert' da (Codex Pro liefert nur die Woche). Schalter cli_kontingent_anzeige AUS oder Feld fehlt (aelterer Server) = nichts sichtbar.
 */
export type KontingentStatus = 'gemessen' | 'veraltet' | 'unbekannt' | 'nicht_verfuegbar';
export interface KontingentFenster { label: string; fenster_minuten: number; prozent: number; reset_am: string | null; abgelaufen: boolean }
export interface KontingentEintrag {
  status: KontingentStatus;
  quelle: string | null;
  grund: string | null;
  plan: string | null;
  gemessen_am: string | null;
  fenster: KontingentFenster[];
  tag_geliefert: boolean | null;
  erreicht_text: string | null;
  debug?: { ausgabe_bytes: number; exit_code: number | null; dauer_ms: number | null; fehler: string | null };
}
export interface KontingentAntwort {
  schalter: { an: boolean; quelle: string | null };
  status: 'funktion_aus' | 'aktiv';
  geprueft_am?: string | null;
  claude?: KontingentEintrag;
  codex?: KontingentEintrag;
  agy?: KontingentEintrag;
}
export type KontingentRuntime = 'claude' | 'codex' | 'agy';
export type KontingentTon = 'ok' | 'warn' | 'fehler' | 'leer';

export interface KontingentFensterAnsicht { label: string; prozent: number; prozentText: string; ton: KontingentTon; resetText: string | null; ariaText: string }
export interface KontingentAnsicht {
  status: KontingentStatus;
  ton: KontingentTon;
  fenster: KontingentFensterAnsicht[];
  /** 'Tag: vom Anbieter nicht geliefert', wenn der Anbieter kein Fenster bis 24 h liefert (tag_geliefert === false). */
  tagText: string | null;
  /** Erklaerung statt Zahlen (nicht verfuegbar / unbekannt). */
  hinweis: string | null;
  /** 'Codex Pro · Stand vor 3 h (letzter Lauf)'. */
  meta: string;
}

const GRUENDE: Record<string, string> = {
  nur_ueber_mod_in_laufender_sitzung: 'Nur in einer laufenden Claude-Sitzung lesbar, hier nicht verfügbar',
  // P29-T20: Gruende aus core leseModKontingent (cli-kontingent-mod-speicher.ts); ohne Eintrag zeigte die Anzeige nur 'Nicht verfügbar'.
  noch_keine_messung_der_mod: 'Noch keine Meldung aus der Claude-Sitzung (Mod in dieser Sitzung nicht aktiv oder noch keine Antwort)',
  messung_ungueltig: 'Meldung der Claude-Sitzung nicht lesbar',
  runtime_unbekannt: 'Für diese CLI gibt es keine Messung',
  vom_anbieter_nicht_geliefert: 'Vom Anbieter nicht geliefert',
  noch_kein_lauf: 'Noch kein Lauf, Stand unbekannt',
  messzeit_fehlt: 'Stand unbekannt (Messzeit fehlt)',
  kein_fenster: 'Stand unbekannt (kein Fenster gemeldet)',
  lesen_fehlgeschlagen: 'Stand konnte nicht gelesen werden',
  keine_ausgabe: 'Stand konnte nicht gelesen werden',
  ausgabe_ungueltig: 'Stand konnte nicht gelesen werden',
  ausgabe_zu_gross: 'Stand konnte nicht gelesen werden',
  nicht_gelesen: 'Stand noch nicht gelesen',
  container_laeuft_nicht: 'Der Container läuft nicht',
};

/** 'vor 3 min', 'vor 5 h', 'vor 3 Tagen'; nie ein Wert ohne gueltige Messzeit. */
export function alterText(iso: string | null | undefined, jetzt: number = Date.now()): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return 'unbekannt';
  const min = Math.max(0, Math.floor((jetzt - t) / 60_000));
  if (min < 1) return 'gerade eben';
  if (min < 60) return 'vor ' + min + ' min';
  if (min < 48 * 60) return 'vor ' + Math.floor(min / 60) + ' h';
  return 'vor ' + Math.floor(min / 1440) + ' Tagen';
}

/**
 * Reset kurz (lokale Zeit des Browsers): am selben Tag 'heute 20:51', am Folgetag 'morgen 05:44' (P29-T23 Politur, Koordinator 14.12.2026: ein Wochentag wirkte
 * wie ein anderer Tag), sonst innerhalb von 6 Tagen Wochentag + Uhrzeit, sonst Datum + Uhrzeit.
 */
export function resetKurz(iso: string, jetzt: number = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  const uhr = new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  const tagesanfang = (x: number): number => { const d = new Date(x); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
  const tage = Math.round((tagesanfang(t) - tagesanfang(jetzt)) / 86_400_000);
  if (tage === 0) return 'heute ' + uhr;
  if (tage === 1) return 'morgen ' + uhr;
  const nah = Math.abs(t - jetzt) < 6 * 86_400_000;
  return new Date(t).toLocaleString('de-DE', nah ? { weekday: 'short', hour: '2-digit', minute: '2-digit' } : { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/** Zeitzone des Browsers fuer Tooltips der Reset-Zeiten (z. B. 'Europe/Berlin'); leer, wenn nicht ermittelbar. */
export function zeitzoneText(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; }
}

const prozentText = (p: number): string => p.toLocaleString('de-DE', { minimumFractionDigits: 0, maximumFractionDigits: 1 }) + ' %';

/** Warnton ab 80 %, Fehlerton ab 95 %; ein abgelaufenes Fenster ist nur noch Vergangenheit ('leer'). */
export function fensterTon(f: Pick<KontingentFenster, 'prozent' | 'abgelaufen'>): KontingentTon {
  if (f.abgelaufen) return 'leer';
  if (f.prozent >= 95) return 'fehler';
  if (f.prozent >= 80) return 'warn';
  return 'ok';
}

const RANG: Record<KontingentTon, number> = { leer: 0, ok: 1, warn: 2, fehler: 3 };
const anbieterName: Record<KontingentRuntime, string> = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity' };

/** Ansicht je CLI-Zeile; null = nichts zeigen (Schalter AUS, Feld fehlt oder kein Eintrag fuer diese CLI). */
export function kontingentAnsicht(k: KontingentAntwort | null | undefined, runtime: KontingentRuntime, jetzt: number = Date.now()): KontingentAnsicht | null {
  if (!k || k.status !== 'aktiv') return null;
  const e = k[runtime];
  if (!e) return null;
  if (e.status === 'nicht_verfuegbar' || e.status === 'unbekannt') {
    return { status: e.status, ton: 'leer', fenster: [], tagText: null, hinweis: (e.grund && GRUENDE[e.grund]) || (e.status === 'unbekannt' ? 'Stand unbekannt' : 'Nicht verfügbar'), meta: '' };
  }
  const fenster: KontingentFensterAnsicht[] = e.fenster.map((f) => ({
    label: f.label, prozent: f.prozent, prozentText: prozentText(f.prozent), ton: fensterTon(f),
    resetText: f.reset_am ? (f.abgelaufen ? 'inzwischen zurückgesetzt' : 'Reset ' + resetKurz(f.reset_am, jetzt)) : null,
    ariaText: f.label + ': ' + prozentText(f.prozent) + ' verbraucht',
  }));
  const veraltet = e.status === 'veraltet';
  const schlimmster = fenster.reduce<KontingentTon>((m, f) => (RANG[f.ton] > RANG[m] ? f.ton : m), 'leer');
  const plan = e.plan ? ' ' + e.plan.charAt(0).toUpperCase() + e.plan.slice(1) : '';
  const meta = anbieterName[runtime] + plan + ' · Stand ' + alterText(e.gemessen_am, jetzt) + ' (letzter Lauf)' + (veraltet ? ' · veraltet' : '') + (e.erreicht_text ? ' · ' + e.erreicht_text : '');
  return { status: e.status, ton: veraltet && schlimmster !== 'fehler' ? 'warn' : schlimmster, fenster, tagText: e.tag_geliefert === false ? 'Tag: vom Anbieter nicht geliefert' : null, hinweis: null, meta };
}

/**
 * P29-T23: Wochenlimit einer CLI fuer die CLI-Zeile auf der Seite Anbindungen ('Woche 44 %', schmaler Balken, Reset). Dieselben Werte und Regeln wie
 * kontingentAnsicht (nur gemessener oder veralteter Stand, nichts geschaetzt): das kuerzeste Fenster ab 7 Tagen; ohne solches Fenster, bei unbekanntem Stand,
 * Schalter AUS oder fehlendem Feld = null (nichts sichtbar).
 */
export interface KontingentWocheAnsicht { label: 'Woche'; prozent: number; prozentText: string; ton: KontingentTon; resetText: string | null; ariaText: string; meta: string }
const WOCHE_MINUTEN = 7 * 24 * 60;
export function kontingentWoche(k: KontingentAntwort | null | undefined, runtime: KontingentRuntime, jetzt: number = Date.now()): KontingentWocheAnsicht | null {
  if (!k || k.status !== 'aktiv') return null;
  const e = k[runtime];
  if (!e || (e.status !== 'gemessen' && e.status !== 'veraltet')) return null;
  const f = e.fenster.filter((x) => x.fenster_minuten >= WOCHE_MINUTEN).sort((a, b) => a.fenster_minuten - b.fenster_minuten)[0];
  if (!f) return null;
  const basis = fensterTon(f);
  const veraltet = e.status === 'veraltet';
  return {
    label: 'Woche', prozent: f.prozent, prozentText: prozentText(f.prozent), ton: veraltet && basis !== 'fehler' ? 'warn' : basis,
    resetText: f.reset_am ? (f.abgelaufen ? 'inzwischen zurückgesetzt' : 'Reset ' + resetKurz(f.reset_am, jetzt)) : null,
    ariaText: 'Woche: ' + prozentText(f.prozent) + ' verbraucht',
    meta: anbieterName[runtime] + ' · Stand ' + alterText(e.gemessen_am, jetzt) + (veraltet ? ' · veraltet' : ''),
  };
}

/**
 * P29-T26: ALLE Wochenfenster (ab 7 Tagen) einer CLI in der gelieferten Reihenfolge, mit dem Namen des Fensters (Antigravity: 'Woche (Gemini)' und
 * 'Woche (Claude/GPT)', so liefert core die Namen). Dieselben Regeln wie kontingentWoche: nur gemessener oder veralteter Stand, nichts geschaetzt; sonst leere Liste.
 */
export interface KontingentWocheEintrag { label: string; prozent: number; prozentText: string; ton: KontingentTon; resetText: string | null; ariaText: string; meta: string }
export function kontingentWochen(k: KontingentAntwort | null | undefined, runtime: KontingentRuntime, jetzt: number = Date.now()): KontingentWocheEintrag[] {
  if (!k || k.status !== 'aktiv') return [];
  const e = k[runtime];
  if (!e || (e.status !== 'gemessen' && e.status !== 'veraltet')) return [];
  const veraltet = e.status === 'veraltet';
  return e.fenster.filter((x) => x.fenster_minuten >= WOCHE_MINUTEN).map((f) => {
    const basis = fensterTon(f);
    return {
      label: f.label, prozent: f.prozent, prozentText: prozentText(f.prozent), ton: veraltet && basis !== 'fehler' ? 'warn' : basis,
      resetText: f.reset_am ? (f.abgelaufen ? 'inzwischen zurückgesetzt' : 'Reset ' + resetKurz(f.reset_am, jetzt)) : null,
      ariaText: f.label + ': ' + prozentText(f.prozent) + ' verbraucht',
      meta: anbieterName[runtime] + ' · Stand ' + alterText(e.gemessen_am, jetzt) + (veraltet ? ' · veraltet' : ''),
    };
  });
}

/**
 * Debug-Hinweis NUR dort, wo die Anzeige sonst unsichtbar bleibt: Schalter AUS (fuer das Projekt der Anfrage) oder Feld fehlt (aelterer Server).
 * Bei AN steht der Stand schon unter der Codex-Zeile (kontingentDebugText), dann leer. `projekt` = Projekt, mit dem die Route den Schalter las.
 */
export function kontingentSchalterText(k: KontingentAntwort | null | undefined, projekt?: string | null): string {
  if (k && k.status === 'aktiv') return '';
  const wo = projekt ? ' (gelesen fuer Projekt ' + projekt + ')' : '';
  if (!k) return 'Kontingent: Feld fehlt (älterer Server)' + wo + '.';
  return 'Kontingent: Schalter cli_kontingent_anzeige AUS' + (k.schalter.quelle ? ' (' + k.schalter.quelle + ')' : '') + wo + '.';
}

/** Debug-Zeile wie bei den anderen neuen Funktionen (Schalter mit Quelle, Zustand der Probe, Dauer, Fehler). */
export function kontingentDebugText(k: KontingentAntwort | null | undefined, runtime: 'codex' | 'agy' = 'codex'): string | null {
  if (!k) return null;
  const s = 'Schalter cli_kontingent_anzeige ' + (k.schalter.an ? 'AN' : 'AUS') + (k.schalter.quelle ? ' (' + k.schalter.quelle + ')' : '');
  if (k.status !== 'aktiv') return 'Debug: ' + s + '.';
  const c = k[runtime], d = c?.debug;
  const zeitpunkt = runtime === 'agy' ? c?.gemessen_am : k.geprueft_am;
  const geprueft = zeitpunkt ? new Date(zeitpunkt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : null;
  return 'Debug: ' + s + ', ' + anbieterName[runtime] + ' ' + (c?.status ?? '–') + (c?.grund ? ' (' + c.grund + ')' : '')
    + (d ? ', ' + d.ausgabe_bytes + ' B, ' + (d.dauer_ms ?? '–') + ' ms' + (d.fehler ? ', Fehler ' + d.fehler : '') : '') + (geprueft ? ', geprüft ' + geprueft : '') + '.';
}
