/**
 * Reine Logik des neuen Dialogs „API hinzufuegen“ (Schalter anbindungen_container_ansicht), ohne React und DOM.
 * Je Anbieter eine aufklappbare Zeile mit einheitlichem Schluesselblock. Anbieter, deren Schluessel nur aus der Server-Umgebung kommt,
 * sind als „Schluessel aus Server-Umgebung“ markiert; der Variablenname steht nur im Detail, nie im Fliesstext.
 */
export type ApiSchluesselArt = 'oberflaeche' | 'umgebung';
export type KeyQuelle = 'webui' | 'env' | null;

export interface ApiAnbieterInfo { id: string; name: string; art: ApiSchluesselArt; env: string; platzhalter: string }

export const API_ANBIETER_INFO: Record<string, ApiAnbieterInfo> = {
  'anthropic-api': { id: 'anthropic-api', name: 'Anthropic API', art: 'oberflaeche', env: 'SYNAPSE_ANTHROPIC_API_KEY', platzhalter: 'sk-ant-…' },
  'venice-api': { id: 'venice-api', name: 'Venice', art: 'oberflaeche', env: 'SYNAPSE_VENICE_API_KEY', platzhalter: 'Venice-API-Schlüssel' },
  'openrouter-api': { id: 'openrouter-api', name: 'OpenRouter', art: 'umgebung', env: 'SYNAPSE_OPENROUTER_API_KEY', platzhalter: '' },
  'google-api': { id: 'google-api', name: 'Google Gemini', art: 'oberflaeche', env: '', platzhalter: 'Gemini-API-Schlüssel' },
  'deepseek-api': { id: 'deepseek-api', name: 'DeepSeek', art: 'umgebung', env: 'SYNAPSE_DEEPSEEK_API_KEY', platzhalter: '' },
};
/** Feste Reihenfolge der Zeilen, unbekannte Anbieter danach. */
export const API_REIHENFOLGE = ['anthropic-api', 'venice-api', 'openrouter-api', 'deepseek-api', 'google-api'];

export function sortiereApiAnbieter<T extends { id: string }>(liste: readonly T[]): T[] {
  const rang = (id: string) => { const i = API_REIHENFOLGE.indexOf(id); return i < 0 ? 99 : i; };
  return [...liste].sort((a, b) => rang(a.id) - rang(b.id));
}

export interface SchluesselStand {
  vorhanden: boolean; quelle: KeyQuelle; letzte4: string | null;
  /** Eingabe in der Oberflaeche erlaubt (Schalter hauptagent_api_key_webui) und Server-Tresor vorhanden. */
  eingabeMoeglich: boolean; eingabeAus: boolean; tresorFehlt: boolean; gespeichert: boolean;
}

export type Ton = 'ok' | 'warn' | 'leer';

/** Kurzstatus fuer die Kopfzeile eines Anbieters. */
export function schluesselKurzstatus(info: ApiAnbieterInfo, s: Pick<SchluesselStand, 'vorhanden' | 'quelle'> | null, anmeldung?: string): { text: string; ton: Ton } {
  const da = s ? s.vorhanden : anmeldung === 'authenticated';
  if (!da) return { text: 'Kein Schlüssel', ton: 'warn' };
  if (info.art === 'umgebung' || s?.quelle === 'env') return { text: 'Schlüssel aus Server-Umgebung', ton: 'ok' };
  return { text: s?.quelle === 'webui' ? 'Schlüssel hinterlegt' : 'Schlüssel vorhanden', ton: 'ok' };
}

/** Eine Statuszeile im Schluesselblock (ein Satz, ohne Variablennamen im Fliesstext). */
export function schluesselStatusZeile(info: ApiAnbieterInfo, s: SchluesselStand | null, anmeldung?: string): string {
  if (info.art === 'umgebung') {
    return anmeldung === 'authenticated'
      ? 'Der Schlüssel kommt aus der Server-Umgebung und wird hier nicht angezeigt.'
      : 'Es ist noch kein Schlüssel in der Server-Umgebung gesetzt. Ein Server-Administrator hinterlegt ihn dort.';
  }
  if (!s) return 'Wird gelesen …';
  if (!s.vorhanden) return s.eingabeMoeglich ? 'Noch kein Schlüssel. Trage ihn unten ein, er wird verschlüsselt auf dem Server gespeichert.' : 'Noch kein Schlüssel.';
  if (s.quelle === 'webui') return 'Hinterlegt in der Oberfläche' + (s.letzte4 ? ' · endet auf ' + s.letzte4 : '') + '. Ein Schlüssel hier hat Vorrang vor der Server-Umgebung.';
  return 'Kommt aus der Server-Umgebung' + (s.letzte4 ? ' · endet auf ' + s.letzte4 : '') + '. Ein hier hinterlegter Schlüssel hätte Vorrang.';
}

/** Warnzeile statt langer Hinweise: nur wenn Eingabe aus oder Tresor fehlt. */
export function schluesselWarnung(s: SchluesselStand | null): string | null {
  if (!s) return null;
  if (s.eingabeAus) return 'Die Eingabe in der Oberfläche ist ausgeschaltet (Einstellung unten).';
  if (s.tresorFehlt) return 'Der Server-Tresor fehlt, Hinterlegen ist nicht möglich.';
  return null;
}

export const SCHLUESSEL_EINGABE_TEXT = 'Schlüsseleingabe in der Oberfläche';

/** Stand „angebunden“ je Anbieter: true/false = bekannt, 'laedt' = Abruf läuft, 'fehler' = Abruf gescheitert oder Stand fehlt. */
export type AngebundenStand = boolean | 'laedt' | 'fehler';
/** anbieter = ohne Schlüssel (wählbar); fehler = Stand nicht lesbar (nur dieser Anbieter bekommt einen Hinweis, der Rest bleibt wählbar). */
export interface HinzufuegenListe<T> { status: 'laedt' | 'bereit'; anbieter: T[]; fehler: T[] }

/**
 * Liste für „API hinzufügen“: nur Anbieter mit Schlüsseleingabe in der Oberfläche (Anthropic, Venice) OHNE Schlüssel; Anbieter, deren
 * Schlüssel nur aus der Server-Umgebung kommt, erscheinen hier nie (nur über „Einstellungen“). Erst nach geladenem Stand: solange ein
 * Stand lädt, ist die Liste leer und der Status 'laedt'; fehlt ein Stand oder ist der Abruf gescheitert, steht NUR dieser Anbieter in `fehler`
 * (Hinweis statt falscher Auswahl), die übrigen bleiben wählbar.
 */
export function hinzufuegenListe<T extends { id: string }>(liste: readonly T[], angebunden: Readonly<Record<string, AngebundenStand>>): HinzufuegenListe<T> {
  const kandidaten = liste.filter((a) => API_ANBIETER_INFO[a.id]?.art === 'oberflaeche');
  const stand = (a: T): AngebundenStand => angebunden[a.id] ?? 'fehler';
  if (kandidaten.some((a) => stand(a) === 'laedt')) return { status: 'laedt', anbieter: [], fehler: [] };
  return {
    status: 'bereit',
    anbieter: sortiereApiAnbieter(kandidaten.filter((a) => stand(a) === false)),
    fehler: sortiereApiAnbieter(kandidaten.filter((a) => stand(a) === 'fehler')),
  };
}
