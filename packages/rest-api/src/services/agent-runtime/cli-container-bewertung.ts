/**
 * P29-T12: Bewertung des gemeinsamen CLI-Containers (synapse-runtime-cli) fuer Anbindungen > Container hinzufuegen.
 * Rein, ohne Docker, DB und Importe (node --experimental-strip-types testbar).
 * REGELN (ahorn 63f57e86, astra 47122): 'Image fehlt' NUR bei am Zielhost BESTAETIGTEM Fehlen; alles Unklare (Docker nicht erreichbar,
 * Knoten, Image unbekannt) ist 'status_unbekannt'. Kein Pull, kein Build: 'anlegen' ist nur bei vorhandenem Image erlaubt; ein fehlendes
 * Image baut der Deploy. Schalter cli_container_gemeinsam AUS: Zeile bleibt sichtbar, Aktionen gesperrt.
 */
export type CliContainerStatus = 'not_created' | 'created' | 'running' | 'stopped' | 'error' | 'unbekannt';
export type ImageZustand = 'vorhanden' | 'fehlt' | 'unbekannt';
export type CliAnmeldung = 'ja' | 'nein' | 'unbekannt';

export interface CliContainerEingabe {
  schalter: { an: boolean; quelle: string | null };
  container: { status: CliContainerStatus; grund: string | null };
  image: { name: string | null; zustand: ImageZustand; grund: string | null };
  clis: Array<{ runtime: string; installiert: boolean | null; angemeldet: CliAnmeldung }>;
}

export type CliContainerZustandsart =
  | 'schalter_aus' | 'status_unbekannt' | 'image_fehlt' | 'nicht_angelegt' | 'angelegt' | 'gestoppt' | 'laeuft' | 'bereit' | 'fehler';

export interface CliContainerBewertung {
  zustand: CliContainerZustandsart;
  /** Genau eine Hauptaktion (anlegen ODER starten) oder keine; erneut_pruefen ist immer erlaubt (nur Lesen). */
  aktionen: { anlegen: boolean; starten: boolean; erneut_pruefen: boolean };
  hinweis: string | null;
}

const bewertung = (zustand: CliContainerZustandsart, aktionen: Partial<CliContainerBewertung['aktionen']>, hinweis: string | null): CliContainerBewertung =>
  ({ zustand, aktionen: { anlegen: false, starten: false, erneut_pruefen: true, ...aktionen }, hinweis });

/**
 * P29-T12 (M2, ahorn c4673b3c): Image NUR aus Runtime-Staenden, deren Container der gemeinsame CLI-Container ist (konfiguriertes CLI-Image).
 * Nie das Image eines Einzelcontainers; ohne solchen Stand null (= image_unbekannt).
 */
export function waehleCliImageName(statuses: ReadonlyArray<{ container?: { name?: string | null } | null; image?: string | null }>, cliName: string): string | null {
  const s = statuses.find((x) => x.container?.name === cliName && typeof x.image === 'string' && x.image !== '');
  return s?.image ?? null;
}

export function bewerteCliContainer(e: CliContainerEingabe): CliContainerBewertung {
  if (!e.schalter.an) return bewertung('schalter_aus', {}, 'cli_container_gemeinsam_aus');
  switch (e.container.status) {
    case 'error': return bewertung('fehler', {}, e.container.grund ?? 'container_fehler');
    case 'created': return bewertung('angelegt', { starten: true }, null);
    case 'stopped': return bewertung('gestoppt', { starten: true }, null);
    case 'running': {
      const offen = e.clis.length === 0 || e.clis.some((c) => c.installiert === false || c.angemeldet !== 'ja');
      return bewertung(offen ? 'laeuft' : 'bereit', {}, null);
    }
    case 'not_created':
      if (e.image.zustand === 'vorhanden') return bewertung('nicht_angelegt', { anlegen: true }, null);
      if (e.image.zustand === 'fehlt') return bewertung('image_fehlt', {}, 'image_wird_beim_deploy_gebaut');
      return bewertung('status_unbekannt', {}, e.image.grund ?? 'image_unbekannt');
    default: return bewertung('status_unbekannt', {}, e.container.grund ?? 'container_unbekannt');
  }
}
