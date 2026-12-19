/**
 * P30-T9 (thought e57843ca): Ablehnungen und Stillstand sichtbar machen. KEIN Modellwechsel als Reaktion auf eine Ablehnung.
 * ABLEHNUNG: Impuls an die Koordinatoren des Projekts (Direktnachricht), Channel-Post, Hinweis an den User; die aktuelle Aufgabe
 *   wird blockiert und der Agent gebeten, mit der naechsten weiterzumachen. Quellen: API-Lauf (stop_reason der Reservierung),
 *   CLI-Wrapper (Claude stop_reason refusal bzw. Codex-Sperrmeldung). Eine Ablehnung nur im Antworttext wird nicht erkannt;
 *   dafuer greift der Stillstands-Waechter.
 * STILLSTAND: laufender Agent mit Aufgabe in_progress ohne Tool-Aufruf seit stillstand_minuten; dazu gestaute Warteschlangen aus
 *   dem Stau-Waechter (P27). Je Anlass genau eine Meldung.
 * SCHALTER anbindungen_waechter (global, Standard AUS, nur ausdruecklich): AUS = keine Meldung, keine Aenderung.
 * DEBUG: GET /api/anbindungen/meldungen (Schalter mit Quelle, Schwelle); waechterTakt liefert die neu gemeldeten Anlaesse;
 *   Zustellfehler stehen im Server-Log '[agent-meldungen]'.
 */
import { createHash } from 'node:crypto';
import { getPool } from '../db/client.js';
import { ProfilVerwaltungFehler } from './agent-profil-verwalter.js';
import { leseProfilProduktSchalter } from './agent-profil-schalter.js';
import { pruefeAnbindungRecht, type AnbindungAkteur } from './anbindung-freigaben.js';
import { pruefeSteuerRecht } from './runtime-agenten-steuerung.js';
import { stauSchnappschuss, type StauEintrag } from './warteschlangen-stau-stand.js';

export const ANBINDUNGEN_WAECHTER_FUNKTION = 'anbindungen_waechter' as const;
export const STILLSTAND_STANDARD_MINUTEN = 30;
const VERWALTUNG = 'synapse';

export type MeldungArt = 'ablehnung' | 'stillstand' | 'stau';
export interface AgentMeldung {
  id: string; art: MeldungArt; identity_id: string | null; project: string; agent_name: string | null; task_id: string | null;
  task_blockiert: boolean; anfrage: string | null; grund: string; quelle: string; zeit: string; erledigt_am: string | null; erledigt_von: string | null;
}
/** Wirkungen nach aussen; im Test ersetzbar. */
export interface MeldeDienste {
  direkt: (project: string, an: string, text: string) => Promise<unknown>;
  channel: (project: string, text: string) => Promise<unknown>;
  user: (project: string, text: string) => Promise<unknown>;
  aufgabe: (project: string, identity_id: string) => Promise<{ task_id: string; status: string | null } | null>;
  blockiere: (project: string, task_id: string) => Promise<boolean>;
  laeuft: (project: string, identity_id: string) => Promise<boolean>;
  stau: () => StauEintrag[];
  /** P22-T372: offene Zustellungen/Inbox einer Identitaet, aelter als `minuten` (optional: Fakes ohne dieses Feld bleiben gueltig). */
  offen?: (project: string, identity_id: string, agent_id: string, minuten: number) => Promise<OffeneArbeit>;
}
/** P22-T372: was an einen Agenten gerichtet und noch offen ist (je Quelle Anzahl und Alter der aeltesten in Minuten). */
export interface OffeneArbeit { zustellungen: number; zustellung_aelteste_min: number | null; inbox: number; inbox_aelteste_min: number | null }

export const meldeDienste: MeldeDienste = {
  direkt: async (project, an, text) => (await import('./chat.js')).sendMessage(project, 'system', text, an),
  channel: async (project, text) => (await import('./channels.js')).postChannelMessage(project, project + '-general', 'system', text),
  user: async (project, text) => (await import('./inbox.js')).postToInbox('system', 'user', text, project),
  aufgabe: async (project, identity_id) => {
    const m = await import('./agent-aktuelle-task.js');
    const t = m.aktuelleTaskFuer(await m.ermittleAktuelleTasks(project, { neu: true }), { identity_id });
    return t?.task_id ? { task_id: t.task_id, status: t.status ?? null } : null;
  },
  blockiere: async (project, task_id) => !!(await (await import('./plans.js')).updateTask(project, task_id, { status: 'blocked' })),
  laeuft: async (project, identity_id) => {
    const { listWrapperStatus } = await import('./wrapper-status.js');
    if ((await listWrapperStatus(project)).some((a) => a.identityId === identity_id && ['running', 'idle'].includes(a.status ?? ''))) return true;
    return (await getPool().query("SELECT 1 FROM api_agent_laeufe WHERE identity_id::text = $1 AND status IN ('bereit','laeuft') LIMIT 1", [identity_id])).rows.length > 0;
  },
  stau: () => stauSchnappschuss()?.eintraege.filter((e) => e.bewertung === 'stau' && !e.folge_von) ?? [],
  // P22-T372: nur lesend. Zustellung = agent_zustellungen status pending (noch nicht zugestellt); Inbox = specialist_inbox processed=false an den Agentennamen im Projekt.
  offen: async (project, identity_id, agent_id, minuten) => {
    const z = (await getPool().query<{ n: number; aelteste: number | null }>(
      "SELECT COUNT(*)::int AS n, (EXTRACT(EPOCH FROM (NOW() - MIN(erstellt_am))) / 60)::int AS aelteste FROM agent_zustellungen WHERE identity_id = $1 AND status = 'pending' AND erstellt_am < NOW() - make_interval(mins => $2)",
      [identity_id, minuten])).rows[0];
    const i = (await getPool().query<{ n: number; aelteste: number | null }>(
      'SELECT COUNT(*)::int AS n, (EXTRACT(EPOCH FROM (NOW() - MIN(created_at))) / 60)::int AS aelteste FROM specialist_inbox WHERE to_agent = $1 AND project = $2 AND processed = false AND created_at < NOW() - make_interval(mins => $3)',
      [agent_id, project, minuten])).rows[0];
    return { zustellungen: z?.n ?? 0, zustellung_aelteste_min: z?.aelteste ?? null, inbox: i?.n ?? 0, inbox_aelteste_min: i?.aelteste ?? null };
  },
};

export async function leseWaechterSchalter(): Promise<{ aktiv: boolean; quelle: string; letzter_fehler: string | null }> {
  const s = await leseProfilProduktSchalter(ANBINDUNGEN_WAECHTER_FUNKTION, null);
  return { aktiv: s.aktiv && !s.letzter_fehler, quelle: s.quelle, letzter_fehler: s.letzter_fehler };
}

export async function leseStillstandMinuten(): Promise<number> {
  const r = await getPool().query<{ wert: number }>("SELECT wert FROM anbindung_waechter_einstellung WHERE name = 'stillstand_minuten'");
  return r.rows[0]?.wert ?? STILLSTAND_STANDARD_MINUTEN;
}

export async function setzeStillstandMinuten(akteur: AnbindungAkteur | null, minuten: unknown): Promise<number> {
  await pruefeAnbindungRecht(akteur);
  if (typeof minuten !== 'number' || !Number.isInteger(minuten) || minuten < 5 || minuten > 1440) throw new ProfilVerwaltungFehler('minuten_ungueltig', { erlaubt: '5 bis 1440' });
  await getPool().query("INSERT INTO anbindung_waechter_einstellung (name, wert) VALUES ('stillstand_minuten', $1) ON CONFLICT (name) DO UPDATE SET wert = EXCLUDED.wert", [minuten]);
  return minuten;
}

/** P22-T372 DEBUG: Stand der Koordinatorpruefung im letzten Takt (im Speicher dieses Prozesses; ohne_wrapper = kein laufender Wrapper/API-Lauf, daher nicht gemeldet). */
export interface WaechterDebug { koordinator_takt_am: string | null; koordinator_geprueft: number; koordinator_ohne_wrapper: number; koordinator_gemeldet: number }
const waechterDebug: WaechterDebug = { koordinator_takt_am: null, koordinator_geprueft: 0, koordinator_ohne_wrapper: 0, koordinator_gemeldet: 0 };
export function leseWaechterDebug(): WaechterDebug { return { ...waechterDebug }; }

const versuche = async (was: string, f: () => Promise<unknown>): Promise<void> => {
  try { await f(); } catch (err) { console.error('[agent-meldungen] ' + was + ' fehlgeschlagen:', (err as Error)?.message ?? err); }
};
const kurz = (t: unknown, max = 500): string | null => (typeof t === 'string' && t.trim() ? t.trim().replace(/\s+/g, ' ').slice(0, max) : null);

async function koordinatoren(project: string): Promise<string[]> {
  const r = await getPool().query<{ agent_id: string }>("SELECT agent_id FROM agent_identitaeten WHERE project = $1 AND rolle = 'koordinator' AND status = 'aktiv'", [project]);
  return r.rows.map((x) => x.agent_id);
}

async function lege(m: { art: MeldungArt; schluessel: string; identity_id: string | null; project: string; agent_name: string | null; task_id: string | null; anfrage: string | null; grund: string; quelle: string }): Promise<string | null> {
  const r = await getPool().query<{ id: string }>(
    `INSERT INTO agent_meldungen (art, schluessel, identity_id, project, agent_name, task_id, anfrage, grund, quelle)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (schluessel) DO NOTHING RETURNING id::text AS id`,
    [m.art, m.schluessel, m.identity_id, m.project, m.agent_name, m.task_id, m.anfrage, m.grund, m.quelle]);
  return r.rows[0]?.id ?? null;
}

async function anKoordinatoren(d: MeldeDienste, project: string, text: string, ausser: string | null): Promise<void> {
  for (const k of await koordinatoren(project)) if (k !== ausser) await versuche('Direktnachricht an ' + k, () => d.direkt(project, k, text));
  await versuche('Channel-Post', () => d.channel(project, text));
}

/** Der Anbieter hat das Abo begrenzt. Das verändert keinen Aufgabenstatus. */
export async function meldeAboLimitHinweis(project: string, agent: string, resetsAt: string): Promise<void> {
  const zeit = new Date(resetsAt).toLocaleString('de-DE', { timeZone: 'Europe/Berlin' });
  await anKoordinatoren(meldeDienste, project, `${agent}: Abo-Limit bis ${zeit} (Europe/Berlin).`, agent);
}

/** Eine Ablehnung melden. null = Schalter AUS, Agent unbekannt oder schon gemeldet. */
export async function meldeAblehnung(
  e: { identity_id?: string | null; project?: string; agent?: string; grund: string; anfrage?: unknown; quelle: string; schluessel?: string },
  d: MeldeDienste = meldeDienste,
): Promise<{ id: string; task_id: string | null; task_blockiert: boolean } | null> {
  if (!(await leseWaechterSchalter()).aktiv) return null;
  const z = (await getPool().query<{ identity_id: string; project: string; agent_id: string }>(
    e.identity_id
      ? 'SELECT id::text AS identity_id, project, agent_id FROM agent_identitaeten WHERE id::text = $1'
      : "SELECT id::text AS identity_id, project, agent_id FROM agent_identitaeten WHERE project = $1 AND agent_id = $2 AND status = 'aktiv' LIMIT 1",
    e.identity_id ? [e.identity_id] : [e.project, e.agent])).rows[0];
  if (!z) return null;
  const anfrage = kurz(e.anfrage);
  const grund = kurz(e.grund) ?? 'ohne Angabe';
  const aufgabe = await d.aufgabe(z.project, z.identity_id).catch(() => null);
  const offen = aufgabe && aufgabe.status !== 'done' ? aufgabe.task_id : null;
  // Ohne eigenen Schluessel: dieselbe Ablehnung hoechstens einmal je Stunde.
  const schluessel = e.schluessel ?? 'ablehnung:' + z.identity_id + ':' + createHash('sha256').update(grund + '|' + (anfrage ?? '')).digest('hex').slice(0, 16) + ':' + new Date().toISOString().slice(0, 13);
  const id = await lege({ art: 'ablehnung', schluessel, identity_id: z.identity_id, project: z.project, agent_name: z.agent_id, task_id: offen, anfrage, grund, quelle: e.quelle });
  if (!id) return null;
  let blockiert = false;
  if (offen) {
    blockiert = await d.blockiere(z.project, offen).catch((err) => { console.error('[agent-meldungen] Aufgabe nicht blockiert:', (err as Error)?.message ?? err); return false; });
    if (blockiert) await getPool().query('UPDATE agent_meldungen SET task_blockiert = TRUE WHERE id = $1', [id]);
  }
  const aufgabeText = offen ? offen + (blockiert ? ' ist jetzt blockiert (Ablehnung)' : ' liess sich nicht blockieren') : 'keine laufende Aufgabe erkannt';
  const text = `ABLEHNUNG: ${z.agent_id} (${z.project}) – ${aufgabeText}. Grund: ${grund}.${anfrage ? ' Anfrage: ' + anfrage.slice(0, 200) : ''}`;
  await anKoordinatoren(d, z.project, text + ' Bitte entscheiden: umformulieren, aufteilen, mehr Kontext, anderen Agenten oder den User fragen.', z.agent_id);
  await versuche('Hinweis an den User', () => d.user(z.project, text));
  await versuche('Hinweis an den Agenten', () => d.direkt(z.project, z.agent_id,
    `Deine Anfrage wurde abgelehnt${offen ? ' (' + offen + ' ist blockiert)' : ''}. Nicht erneut versuchen; der Koordinator entscheidet. Nimm die naechste Aufgabe.`));
  return { id, task_id: offen, task_blockiert: blockiert };
}

/** Ein Durchlauf: Ablehnungen der API-Laeufe, stehende Agenten, gestaute Warteschlangen. Liefert die neuen Meldungsschluessel. */
export async function waechterTakt(d: MeldeDienste = meldeDienste): Promise<string[]> {
  if (!(await leseWaechterSchalter()).aktiv) return [];
  const neu: string[] = [];
  const api = await getPool().query<{ id: string; identity_id: string; modell: string; stop_reason: string }>(
    `SELECT id::text AS id, identity_id::text AS identity_id, modell, stop_reason FROM api_agent_reservierungen
      WHERE stop_reason IN ('refusal','content_filter') AND identity_id IS NOT NULL AND erstellt_am > NOW() - INTERVAL '1 hour'
        AND NOT EXISTS (SELECT 1 FROM agent_meldungen m WHERE m.schluessel = 'api:' || api_agent_reservierungen.id::text)`);
  for (const r of api.rows) {
    const m = await meldeAblehnung({ identity_id: r.identity_id, grund: `Modell ${r.modell} hat abgelehnt (${r.stop_reason})`, quelle: 'api', schluessel: 'api:' + r.id }, d);
    if (m) neu.push('api:' + r.id);
  }

  const minuten = await leseStillstandMinuten();
  const still = await getPool().query<{ identity_id: string; project: string; agent_id: string; zuletzt: Date }>(
    `SELECT i.id::text AS identity_id, i.project, i.agent_id, MAX(c.ts) AS zuletzt
       FROM tool_calls c JOIN agent_identitaeten i ON i.id::text = c.identity_id::text
      WHERE c.ts > NOW() - INTERVAL '24 hours' AND i.status = 'aktiv' AND i.rolle NOT IN ('main','koordinator')
      GROUP BY i.id, i.project, i.agent_id HAVING MAX(c.ts) < NOW() - make_interval(mins => $1)`, [minuten]);
  for (const a of still.rows) {
    try {
      const schluessel = 'stillstand:' + a.identity_id + ':' + a.zuletzt.toISOString();
      if ((await getPool().query('SELECT 1 FROM agent_meldungen WHERE schluessel = $1', [schluessel])).rows.length) continue;
      const aufgabe = await d.aufgabe(a.project, a.identity_id);
      if (aufgabe?.status !== 'in_progress' || !(await d.laeuft(a.project, a.identity_id))) continue;
      const grund = `seit ueber ${minuten} Minuten kein Fortschritt an ${aufgabe.task_id}`;
      if (!(await lege({ art: 'stillstand', schluessel, identity_id: a.identity_id, project: a.project, agent_name: a.agent_id, task_id: aufgabe.task_id, anfrage: null, grund, quelle: 'waechter' }))) continue;
      // P22-T370: Nach /clear verliert ein Agent seine Kennung und ist stumm (agent_token_fehlt). Der Weg steht im Text, die Kennung nicht.
      await anKoordinatoren(d, a.project, `STILLSTAND: ${a.agent_id} (${a.project}) ${grund}. Moeglich: Kennung nach /clear verloren (agent_token_fehlt). Dann die Neuanmeldung per cc-send an den Wrapper des Agenten anstossen: chat(action:"anmelden", agent_kennung:<Kennung>); Kennung ggf. ueber admin(action:"token_abrufen").`, a.agent_id);
      neu.push(schluessel);
    } catch (err) {
      console.error('[agent-meldungen] Stillstandspruefung ' + a.agent_id + ':', (err as Error)?.message ?? err);
    }
  }

  // P22-T372: stummer Koordinator -> NUR die User-Inbox (kein Koordinator liest noch, der Channel bliebe Laerm). Gleiche Schwelle, je Anlass einmal.
  // Ausloeser (jeder genuegt, das Signal steht im Text): Task in_progress, offene Zustellung, ungelesene Inbox - jeweils aelter als die Schwelle.
  // 'main' (Web-UI-Hauptagent) bleibt ausgenommen; ohne laufenden Wrapper/Lauf keine Meldung, nur der Debugzaehler.
  Object.assign(waechterDebug, { koordinator_takt_am: new Date().toISOString(), koordinator_geprueft: 0, koordinator_ohne_wrapper: 0, koordinator_gemeldet: 0 });
  const koord = await getPool().query<{ identity_id: string; project: string; agent_id: string; zuletzt: Date }>(
    `SELECT i.id::text AS identity_id, i.project, i.agent_id, MAX(c.ts) AS zuletzt
       FROM tool_calls c JOIN agent_identitaeten i ON i.id::text = c.identity_id::text
      WHERE c.ts > NOW() - INTERVAL '24 hours' AND i.status = 'aktiv' AND i.rolle = 'koordinator'
      GROUP BY i.id, i.project, i.agent_id HAVING MAX(c.ts) < NOW() - make_interval(mins => $1)`, [minuten]);
  for (const k of koord.rows) {
    try {
      waechterDebug.koordinator_geprueft++;
      const schluessel = 'stillstand:' + k.identity_id + ':' + k.zuletzt.toISOString();
      if ((await getPool().query('SELECT 1 FROM agent_meldungen WHERE schluessel = $1', [schluessel])).rows.length) continue;
      if (!(await d.laeuft(k.project, k.identity_id))) { waechterDebug.koordinator_ohne_wrapper++; continue; }
      const aufgabe = await d.aufgabe(k.project, k.identity_id).catch(() => null);
      const offen = d.offen ? await d.offen(k.project, k.identity_id, k.agent_id, minuten).catch(() => null) : null;
      const signale: string[] = [];
      if (aufgabe?.status === 'in_progress') signale.push(`Task ${aufgabe.task_id} in_progress`);
      if (offen?.zustellungen) signale.push(`${offen.zustellungen} offene Zustellung(en), aelteste ${offen.zustellung_aelteste_min ?? '?'} Min`);
      if (offen?.inbox) signale.push(`${offen.inbox} ungelesene Inbox-Nachricht(en), aelteste ${offen.inbox_aelteste_min ?? '?'} Min`);
      if (!signale.length) continue;
      const grund = `Koordinator ohne Werkzeugaufruf seit ${k.zuletzt.toISOString()} (ueber ${minuten} Minuten): ${signale.join('; ')}`;
      if (!(await lege({ art: 'stillstand', schluessel, identity_id: k.identity_id, project: k.project, agent_name: k.agent_id, task_id: aufgabe?.task_id ?? null, anfrage: null, grund, quelle: 'waechter_koordinator' }))) continue;
      await versuche('Hinweis an den User', () => d.user(k.project, `STILLSTAND KOORDINATOR: ${k.agent_id} (${k.project}) - ${grund}. Moeglich: Sitzung haengt oder Kennung nach /clear verloren (agent_token_fehlt). Wiederherstellung: Neuanmeldung per cc-send an den Wrapper des Koordinators: chat(action:"anmelden", agent_kennung:<Kennung>); die Kennung steht in der Uebergabe bzw. ueber admin(action:"token_abrufen"); danach den Uebergabe-Thought lesen.`));
      waechterDebug.koordinator_gemeldet++;
      neu.push(schluessel);
    } catch (err) {
      console.error('[agent-meldungen] Koordinatorpruefung ' + k.agent_id + ':', (err as Error)?.message ?? err);
    }
  }

  for (const s of d.stau()) {
    if ((s.seit_min ?? 0) < minuten || !s.episode) continue;
    const project = s.projekt ?? VERWALTUNG;
    const schluessel = 'stau:' + s.episode;
    const grund = `Warteschlange ${s.name} seit ${s.seit_min} Minuten ohne Fortschritt: ${s.grund}`;
    if (!(await lege({ art: 'stau', schluessel, identity_id: null, project, agent_name: null, task_id: null, anfrage: null, grund, quelle: 'waechter' }))) continue;
    await anKoordinatoren(d, project, 'STILLSTAND: ' + grund, null);
    neu.push(schluessel);
  }
  return neu;
}

/** Meldungen eines Agenten (Steuerrecht im Projekt) bzw. alle (User, Koordinator synapse, Hauptagent). */
export async function leseMeldungen(akteur: AnbindungAkteur | null, e: { identity_id?: string | null; limit?: number } = {}): Promise<{
  schalter: Awaited<ReturnType<typeof leseWaechterSchalter>>; stillstand_minuten: number; meldungen: AgentMeldung[]; debug: WaechterDebug;
}> {
  if (e.identity_id) {
    const z = (await getPool().query<{ project: string }>('SELECT project FROM agent_identitaeten WHERE id::text = $1', [e.identity_id])).rows[0];
    if (!z) throw new ProfilVerwaltungFehler('identitaet_unbekannt');
    await pruefeSteuerRecht(akteur, z.project);
  } else {
    await pruefeAnbindungRecht(akteur);
  }
  const r = await getPool().query<Omit<AgentMeldung, 'zeit' | 'erledigt_am'> & { erstellt_am: Date; erledigt_am: Date | null }>(
    `SELECT id::text AS id, art, identity_id, project, agent_name, task_id, task_blockiert, anfrage, grund, quelle, erstellt_am, erledigt_am, erledigt_von
       FROM agent_meldungen WHERE erledigt_am IS NULL AND ($1::text IS NULL OR identity_id = $1) ORDER BY agent_meldungen.id DESC LIMIT $2`,
    [e.identity_id ?? null, Math.max(1, Math.min(200, e.limit ?? 50))]);
  return {
    schalter: await leseWaechterSchalter(), stillstand_minuten: await leseStillstandMinuten(), debug: leseWaechterDebug(),
    meldungen: r.rows.map(({ erstellt_am, erledigt_am, ...m }) => ({ ...m, zeit: erstellt_am.toISOString(), erledigt_am: erledigt_am?.toISOString() ?? null })),
  };
}

export async function erledigeMeldung(akteur: AnbindungAkteur | null, id: unknown): Promise<{ id: string; erledigt_von: string }> {
  if (typeof id !== 'string' || !/^\d{1,18}$/.test(id)) throw new ProfilVerwaltungFehler('meldung_unbekannt');
  const z = (await getPool().query<{ project: string }>('SELECT project FROM agent_meldungen WHERE id = $1', [id])).rows[0];
  if (!z) throw new ProfilVerwaltungFehler('meldung_unbekannt');
  const von = await pruefeSteuerRecht(akteur, z.project);
  await getPool().query('UPDATE agent_meldungen SET erledigt_am = NOW(), erledigt_von = $2 WHERE id = $1 AND erledigt_am IS NULL', [id, von]);
  return { id, erledigt_von: von };
}
