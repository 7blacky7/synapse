/**
 * P29-T12: reine Logik der Zeile 'synapse-runtime-cli' im Dialog 'Container hinzufuegen' (Schalter anbindungen_container_ansicht).
 * Ohne Netz und Oberflaeche (node --experimental-strip-types testbar). Alle Zustaende kommen vom Server (GET /api/projects/:name/cli-container-zustand);
 * die UI leitet nichts selbst ab. 'Image fehlt' zeigt der Server nur bei bestaetigtem Fehlen; sonst 'Status unbekannt' mit 'Erneut pruefen'.
 * Kein Bauen: ein fehlendes Image baut der Deploy (Hinweis statt Knopf).
 */
import { kontingentSchalterText, type KontingentAntwort } from './kontingent-logik';
import type { AgyModelleAntwort } from './agy-modelle-logik';

export const CLI_CONTAINER_NAME = 'synapse-runtime-cli';

export type Ton = 'ok' | 'warn' | 'leer' | 'fehler';
export interface AgyZustand { bereit: boolean | null; grund: string | null; letzte_pruefung: { stand: string; zeit: string } | null }
export interface CliContainerAntwort {
  success?: boolean;
  name: string;
  schalter: { an: boolean; quelle: string | null };
  container: { status: string; grund: string | null };
  image: { name: string | null; zustand: 'vorhanden' | 'fehlt' | 'unbekannt'; grund: string | null };
  clis: Array<{ runtime: string; installiert: boolean | null; angemeldet: 'ja' | 'nein' | 'unbekannt' }>;
  agy: AgyZustand;
  /** P29-T15: Anmeldestatus von Antigravity im Container (agy login --status, nur lesend); fehlt bei aelteren Servern. */
  agy_anmeldung?: 'ja' | 'nein' | 'unbekannt' | 'binary_fehlt';
  /** Zeitpunkt der Probe (ISO); der Wert ist zwischengespeichert, 'Erneut pruefen' liest live. */
  agy_anmeldung_geprueft_am?: string | null;
  zustand: string;
  aktionen: { anlegen: boolean; starten: boolean; erneut_pruefen: boolean };
  hinweis: string | null;
  /** P29-T17: Kontingent je CLI (Schalter cli_kontingent_anzeige); fehlt bei aelteren Servern. */
  kontingent?: KontingentAntwort;
  /** P29-T27: Modellliste von Antigravity ('agy models', nur Anzeige); fehlt bei aelteren Servern. */
  agy_modelle?: AgyModelleAntwort;
  debug?: { container_quelle?: string; laufende_status_eintraege?: number; /** Projekt, mit dem die Route die Schalter gelesen hat. */ projekt?: string | null };
}
export interface CliLadeFehler { code: string; status: number }
export interface CliLadeStand { antwort: CliContainerAntwort | null; fehler: CliLadeFehler | null; laedt: boolean }
export interface CliLadeErgebnis { antwort: CliContainerAntwort | null; fehler: CliLadeFehler | null }

export type CliHaupt = 'anlegen' | 'starten' | 'erneut' | null;
export interface CliAnsicht { sichtbar: boolean; zustand: string; zustandText: string; ton: Ton; titel: string; text: string; haupt: CliHaupt; hauptText: string }

const ZUSTAENDE: Record<string, { text: string; ton: Ton; titel: string; erklaerung: string }> = {
  schalter_aus: { text: 'Schalter AUS', ton: 'leer', titel: 'Gemeinsamer CLI-Container ist ausgeschaltet', erklaerung: 'Der Schalter cli_container_gemeinsam steht auf AUS. Die Zeile bleibt sichtbar, Aktionen sind gesperrt, bis der Schalter eingeschaltet wird.' },
  status_unbekannt: { text: 'Status unbekannt', ton: 'warn', titel: 'Zustand nicht bestätigt', erklaerung: 'Der Zielhost hat den Zustand nicht bestätigt (Docker nicht erreichbar oder nicht lokal). Es wird nichts angelegt, gezogen oder gebaut. Erneut prüfen.' },
  image_fehlt: { text: 'Image fehlt', ton: 'warn', titel: 'Image fehlt am Zielhost', erklaerung: 'Das Image ist am Zielhost bestätigt nicht vorhanden. Es wird beim Deploy gebaut, nicht aus diesem Dialog. Danach erneut prüfen; erst dann lässt sich der Container anlegen.' },
  nicht_angelegt: { text: 'Nicht angelegt', ton: 'leer', titel: 'Noch nicht angelegt', erklaerung: 'Das Image ist vorhanden. Beim Anlegen wird der Container gestartet, die CLIs werden installiert. Das dauert etwa eine Minute.' },
  angelegt: { text: 'Angelegt', ton: 'warn', titel: 'Angelegt, noch nicht gestartet', erklaerung: 'Der Container ist vorhanden. Starte ihn, damit die CLIs verfügbar sind.' },
  gestoppt: { text: 'Gestoppt', ton: 'warn', titel: 'Gestoppt', erklaerung: 'Der Container läuft nicht. Starte ihn, bevor sich Agenten oder das Login-Terminal verbinden.' },
  laeuft: { text: 'Läuft', ton: 'warn', titel: 'Läuft, Anmeldung oder Installation offen', erklaerung: 'Der Container läuft. Melde die CLIs im Login-Terminal an (oben in der Zeile des Containers), dann ist alles bereit.' },
  bereit: { text: 'Bereit', ton: 'ok', titel: 'Alle CLIs angemeldet', erklaerung: 'Agenten können die CLIs in diesem Container nutzen.' },
  fehler: { text: 'Fehler', ton: 'fehler', titel: 'Fehler', erklaerung: 'Der Container meldet einen Fehler. Siehe Logs.' },
};

const AGY_GRUENDE: Record<string, string> = {
  agy_instanz_nicht_aktiv: 'Antigravity ist für diesen Container nicht aktiviert',
  agy_modell_fehlt: 'Antigravity ist nicht im Modellkatalog',
  cli_container_gemeinsam_aus: 'gemeinsamer CLI-Container ist ausgeschaltet',
  cli_katalog_aus: 'CLI-Katalog ist ausgeschaltet',
  runtime_daemon_nicht_angemeldet: 'Runtime-Daemon nicht angemeldet',
  pruefung_beim_start: 'wird beim Start geprüft',
};

function zeitText(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
}

/** Eine Zeile zur Antigravity-Bereitschaft (selbe Quelle wie 'Spezialist starten'). */
export function agyZeile(agy: AgyZustand | null | undefined): string {
  if (!agy) return 'unbekannt';
  if (agy.bereit === true) return 'bereit';
  if (agy.bereit === false) return 'nicht bereit' + (agy.grund ? ': ' + (AGY_GRUENDE[agy.grund] ?? agy.grund) : '');
  const p = agy.letzte_pruefung;
  return 'wird beim Start geprüft' + (p ? ' (letzte Prüfung ' + zeitText(p.zeit) + ': ' + p.stand + ')' : '');
}

/** 401/403 bleiben stumm (keine Rechte-Gruende an Unbefugte): die Zeile erscheint dann nicht. */
export const stumm = (f: CliLadeFehler | null | undefined): boolean => f?.status === 401 || f?.status === 403;

export function cliContainerAnsicht(s: CliLadeStand): CliAnsicht {
  if (stumm(s.fehler)) return { sichtbar: false, zustand: '', zustandText: '', ton: 'leer', titel: '', text: '', haupt: null, hauptText: '' };
  if (!s.antwort) {
    const z = ZUSTAENDE.status_unbekannt;
    const grund = s.fehler?.code === 'kein_projekt' ? 'Zum Prüfen wird ein gewähltes Projekt benötigt.' : s.fehler ? 'Der Zustand konnte nicht gelesen werden (' + s.fehler.code + ').' : 'Der Zustand wird gelesen …';
    return { sichtbar: true, zustand: 'status_unbekannt', zustandText: s.fehler ? z.text : 'Wird geprüft', ton: z.ton, titel: z.titel, text: grund, haupt: s.fehler ? 'erneut' : null, hauptText: 'Erneut prüfen' };
  }
  const a = s.antwort;
  const z = ZUSTAENDE[a.zustand] ?? ZUSTAENDE.status_unbekannt;
  const haupt: CliHaupt = a.aktionen.anlegen ? 'anlegen' : a.aktionen.starten ? 'starten' : (a.zustand === 'image_fehlt' || a.zustand === 'status_unbekannt') && a.aktionen.erneut_pruefen ? 'erneut' : null;
  const hauptText = haupt === 'anlegen' ? 'Container anlegen' : haupt === 'starten' ? 'Container starten' : 'Erneut prüfen';
  return { sichtbar: true, zustand: a.zustand, zustandText: z.text, ton: z.ton, titel: z.titel, text: z.erklaerung, haupt, hauptText };
}

/** Debug-Zeile (Quelle/Zustand), wie bei den anderen neuen Funktionen. */
export function debugText(s: CliLadeStand): string | null {
  if (stumm(s.fehler)) return null;
  const a = s.antwort;
  if (!a) return s.fehler ? 'Debug: Zustand nicht lesbar (' + s.fehler.code + ').' : null;
  return 'Debug: Container ' + a.container.status + (a.debug?.container_quelle ? ' (Quelle ' + a.debug.container_quelle + ')' : '') + ', Image ' + a.image.zustand + (a.image.grund ? ' (' + a.image.grund + ')' : '')
    + ', Schalter cli_container_gemeinsam ' + (a.schalter.an ? 'AN' : 'AUS') + (a.schalter.quelle ? ' (' + a.schalter.quelle + ')' : '') + ', Ansicht anbindungen_container_ansicht AN.' + (kontingentSchalterText(a.kontingent, a.debug?.projekt) ? ' ' + kontingentSchalterText(a.kontingent, a.debug?.projekt) : '');
}
