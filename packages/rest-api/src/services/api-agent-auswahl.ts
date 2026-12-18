/**
 * P22-T202: Web-UI-Start auf bestehender T183-Engine. Keine Freigabe/Budget-Automatik.
 * Kein Provideraufruf beim Lesen/Pruefen. CLI/API-Wechsel sperrt die Identitaet vor dem Stop.
 */
import { createHash } from 'node:crypto';
import {
  getPool, HAUPTAGENT_PROJEKT, hauptagentIdentitaetsId, stelleMainIdentitaetSicher,
  leseApiAuswahlSchalter, leseApiLaufWahl, mitApiWahlSperre, schreibeApiLaufWahl, type ApiLaufWahl,
  leseApiModelle, leseApiBudget, leseApiSchalter, apiAgentenStand, leseApiAgentenSchalter,
  leseApiLaufSchalter, leseApiLaufEinstellungen, legeApiLaufAn, legeApiEingangAn, steuereApiLauf,
  ladeSteuerZiel, pruefeSteuerRecht, listWrapperStatus, enqueueSpecialistJob, waitForSpecialistJob, jobErfolgreich,
  runtimeProjektPfad, leseRuntimeAgentenGrenzen, erzeugeVerlaufUebergabe, fordereAgentUebergabeAn, aktuellerApiKey, ProfilVerwaltungFehler, offeneCliStarts,
  leseApiLaufwahlRobust, API_LAUFWAHL_ROBUST_FUNKTION, apiAnbindungStand,
  type SteuerAkteur, type ApiFreigabe,
} from '@synapse/core';
import { openRouterSchluessel, deepseekSchluessel, deepseekBasis } from './api-agent-transport.js';
import { leseDeepseekSchalter, deepseekTarif, API_DEEPSEEK_FUNKTION, DEEPSEEK_SPITZE_UTC, leseVeniceSchalter, API_VENICE_FUNKTION, aktuellerVeniceKey } from '@synapse/core';

function fehler(code: string, details?: Record<string, unknown>): never { throw new ProfilVerwaltungFehler(code, details); }
async function ziel(id: string, akteur: SteuerAkteur | null) {
  const identity = id === 'main' ? await hauptagentIdentitaetsId() : id;
  if (!identity) return null;
  const z = await ladeSteuerZiel(identity);
  await pruefeSteuerRecht(akteur, z.project);
  if (z.status !== 'aktiv' || !['main','koordinator','subagent'].includes(z.rolle)) fehler('identitaet_nicht_aktiv');
  return z;
}
export async function apiAnbieterStand(project: string | null = null) {
  const a = await aktuellerApiKey(), o = openRouterSchluessel(), d = deepseekSchluessel();
  const ds = await leseDeepseekSchalter(project);
  const v = await aktuellerVeniceKey(), vs = await leseVeniceSchalter(project);
  return { 'anthropic-api': { vorhanden: !!a.key, quelle: a.quelle },
    'openrouter-api': { vorhanden: !!o.key, quelle: o.quelle },
    // P22-T278: Key-Status (vorhanden/fehlt, nur Env-Name) getrennt vom Schalter; der Key selbst geht nie an die UI.
    'deepseek-api': { vorhanden: !!d.key, quelle: d.quelle, schalter_aktiv: ds.aktiv, schalter_quelle: ds.quelle },
    // P29-T10: Venice - Key-Status (nur Env-Name) und Schalter api_venice_direkt, der Key selbst geht nie an die UI.
    'venice-api': { vorhanden: !!v.key, quelle: v.quelle, schalter_aktiv: vs.aktiv, schalter_quelle: vs.quelle } };
}
type FreigabeStand = ApiFreigabe & { rest_usd: number | null; api_agenten_aktiv: boolean };
export async function apiAuswahlStand(id: string, akteur: SteuerAkteur | null) {
  const z = await ziel(id, akteur);
  if (!z && akteur?.art !== 'user') fehler('recht_fehlt');
  const project = z?.project ?? HAUPTAGENT_PROJEKT;
  const schalter = await leseApiAuswahlSchalter(project);
  if (!schalter.aktiv) return { schalter, identity: z, modelle: [] as Awaited<ReturnType<typeof leseApiModelle>>, wahl: z ? await leseApiLaufWahl(z.identity_id) : null,
    budget:null,freigabe:null,anbieter:null,blocker:['funktion_aus'],lauf_schalter:null,api_schalter:null,agent_schalter:null,debug:null };
  const [modelle,budget,api,lauf,anbieter,wahl,grenzen] = await Promise.all([
    leseApiModelle(),leseApiBudget(),leseApiSchalter(),leseApiLaufSchalter(project),apiAnbieterStand(project),
    z ? leseApiLaufWahl(z.identity_id) : null,leseApiLaufEinstellungen()]);
  const main = !z || z.rolle === 'main';
  // P22-T333 F3: gescheiterte Wahl sichtbar machen (nur mit Schalter api_laufwahl_robust), mit beiden Wiederherstellungswegen.
  const robust = await leseApiLaufwahlRobust(project);
  const wahlHinweis = robust.aktiv && wahl?.phase === 'fehler' ? {
    fehler: wahl.fehler ?? null, wege: ['api_erneut_waehlen', 'cli_waehlen'],
    text: 'Der Wechsel auf ' + wahl.modell + ' ist gescheitert (' + (wahl.fehler ?? 'unbekannt') + '). Der bisherige Lauf ist womöglich schon beendet, '
      + 'dann antwortet der Agent nicht. Weiter: dasselbe API-Modell erneut wählen oder ein CLI-Modell wählen.',
  } : null;
  const agenten = main ? null : await apiAgentenStand(project);
  const freigabe = z ? ((agenten?.freigaben ?? []) as FreigabeStand[]).find(f=>f.identity_id===z.identity_id) ?? null : null;
  const agentSchalter = main ? null : await leseApiAgentenSchalter(project);
  const plaetze = await getPool().query<{ n: number }>(
    "SELECT count(*)::int AS n FROM api_agent_laeufe WHERE lease_token IS NOT NULL AND lease_bis>NOW() AND ($1::text IS NULL OR identity_id<>$1)",[z?.identity_id ?? null]);
  // P30-T2: mit anbindungen_freigaben gilt die account-weite Freigabe fuer alle Agenten; die Einzelfreigabe ist nur Limit/Verbot.
  // Der Stand liefert dann die WIRKSAMEN Listen im bisherigen Format (Chip und pruefeModell unveraendert).
  const anbindung = await apiAnbindungStand(budget.erlaubte_modelle, modelle);
  const nurLimit = anbindung.schalter.aktiv;
  const wirksamesBudget = nurLimit ? { ...budget, erlaubte_modelle: anbindung.frei } : budget;
  const wirksameFreigabe = nurLimit && !main && z && freigabe?.aktiv !== false
    ? { ...(freigabe ?? { identity_id: z.identity_id, rest_usd: null }), aktiv: true, modelle: anbindung.frei }
    : freigabe;
  const blocker = [
    ...(!lauf.aktiv ? ['api_lauf_aus'] : []),
    ...(!(main ? api.aktiv : api.api.aktiv && agentSchalter?.aktiv) ? ['funktion_aus'] : []),
    ...(!budget.gesetzt ? ['budget_fehlt'] : budget.erschoepft ? ['budget_erschoepft'] : []),
    ...(!main && (nurLimit ? freigabe?.aktiv === false : !freigabe?.aktiv) ? [nurLimit ? 'api_agent_gesperrt' : 'api_freigabe_fehlt'] : []),
    ...(!main && freigabe?.rest_usd !== null && freigabe?.rest_usd !== undefined && freigabe.rest_usd <= 0 ? ['agent_budget_erschoepft'] : []),
    ...(plaetze.rows[0].n >= grenzen.api_laeufe_max.wert ? ['api_laufplaetze_belegt'] : []),
  ];
  return { schalter, identity: z, modelle, budget: wirksamesBudget, freigabe: wirksameFreigabe, anbieter, wahl, wahl_hinweis: wahlHinweis,
    lauf_schalter: lauf, api_schalter: api, agent_schalter: agentSchalter, blocker,
    debug: { anbindung: { ...anbindung.schalter, quellen: anbindung.quellen }, plaetze: plaetze.rows[0].n, maximum: grenzen.api_laeufe_max, einstellungen_fehler: grenzen.letzter_fehler,
      laufwahl_robust: { funktion: API_LAUFWAHL_ROBUST_FUNKTION, ...robust },
      deepseek: { funktion: API_DEEPSEEK_FUNKTION, schalter: anbieter['deepseek-api'].schalter_aktiv, schalter_quelle: anbieter['deepseek-api'].schalter_quelle,
        key: anbieter['deepseek-api'].vorhanden ? 'vorhanden' : 'fehlt', key_quelle: anbieter['deepseek-api'].quelle, basis: deepseekBasis(), tarif_jetzt: deepseekTarif(),
        // P22-T278 P3 b: UTC-Fenster der Spitzenzeit; die UI rechnet sie in Ortszeit Europe/Berlin um (Sommer/Winter).
        spitze_utc: DEEPSEEK_SPITZE_UTC } } };
}
function pruefeModell(s: Awaited<ReturnType<typeof apiAuswahlStand>>, alias: string) {
  if (!s.schalter.aktiv) fehler('funktion_aus',{funktion:'api_agenten_auswahl'});
  if (s.blocker?.length) fehler(s.blocker[0],{blocker:s.blocker,einstellungen:'API-Agenten'});
  const m = s.modelle.find(x=>x.alias===alias);
  if (!m) fehler('modell_unbekannt');
  if (!(m.eingabe !== null && m.ausgabe !== null && m.eingabe > 0 && m.ausgabe > 0)) fehler('preis_unbekannt');
  if (!s.budget?.erlaubte_modelle.includes(alias)) fehler('modell_nicht_erlaubt');
  if (s.identity?.rolle !== 'main' && s.identity && !s.freigabe?.modelle.includes(alias)) fehler('modell_nicht_freigegeben');
  if (m.anbieter === 'deepseek-api' && !s.anbieter?.['deepseek-api']?.schalter_aktiv) fehler('deepseek_aus',{funktion:API_DEEPSEEK_FUNKTION});
  if (m.anbieter === 'venice-api' && !s.anbieter?.['venice-api']?.schalter_aktiv) fehler('venice_aus',{funktion:API_VENICE_FUNKTION});
  if (!s.anbieter?.[m.anbieter as 'anthropic-api'|'openrouter-api'|'deepseek-api'|'venice-api']?.vorhanden) fehler('api_zugang_fehlt',{anbieter:m.anbieter});
  return m;
}
export async function pruefeApiLaufstart(e: { identity_id?: unknown; modell?: unknown; auftrag?: unknown }, akteur: SteuerAkteur | null) {
  const id = typeof e.identity_id === 'string' ? e.identity_id : '';
  const modell = typeof e.modell === 'string' ? e.modell.trim() : '';
  const auftrag = typeof e.auftrag === 'string' ? e.auftrag.trim() : '';
  if (!auftrag || auftrag.length > 200_000) fehler('auftrag_fehlt');
  const stand = await apiAuswahlStand(id,akteur);
  const m = pruefeModell(stand,modell);
  if (!stand.identity && (id !== 'main' || akteur?.art !== 'user')) fehler('identitaet_unbekannt');
  return { auftrag:{ identity_id:stand.identity?.identity_id ?? id, modell, auftrag },
    vorschau:{ startart:'api_agent', ort:'synapse-api', identity_id:stand.identity?.identity_id ?? id,
      name:stand.identity?.agent_id ?? 'Hauptagent', modell, anbieter:m.anbieter,
      hinweis:'Der bestehende Lauf wird gewechselt. API-Aufrufe können Kosten verursachen.' },
    projekt:stand.identity?.project ?? HAUPTAGENT_PROJEKT };
}

async function keineOffenenStarts(db: import('pg').PoolClient, id: string, project: string, name: string) {
  // P22-T278 P2-2: dieselbe Pruefung nutzt spawneAlsApiLauf (core offeneCliStarts), keine zweite Kopie.
  const offen = await offeneCliStarts(db, id, project, name);
  if (offen) fehler(offen);
}
export async function starteApiAuswahl(e: { identity_id?: unknown; modell?: unknown; auftrag?: unknown; grund?: unknown; kosten_bestaetigt?: unknown; wechsel_bestaetigt?: unknown; idempotenz_schluessel?: unknown }, akteur: SteuerAkteur | null) {
  const id = typeof e.identity_id === 'string' ? e.identity_id : '';
  const modell = typeof e.modell === 'string' ? e.modell.trim() : '';
  const grund = typeof e.grund === 'string' ? e.grund.trim() : '';
  const auftrag = typeof e.auftrag === 'string' ? e.auftrag.trim() : '';
  if (grund.length < 10) fehler('grund_fehlt');
  if (!auftrag || auftrag.length > 200_000) fehler('auftrag_fehlt');
  if (e.kosten_bestaetigt !== true || e.wechsel_bestaetigt !== true) fehler('kostenbestaetigung_fehlt');
  const schluessel = typeof e.idempotenz_schluessel === 'string' ? e.idempotenz_schluessel.trim() : null;
  if(schluessel && !/^[a-zA-Z0-9_-]{16,128}$/.test(schluessel)) fehler('idempotenz_ungueltig');
  const auftrag_hash=createHash('sha256').update(auftrag).digest('hex');
  let s = await apiAuswahlStand(id,akteur);
  if(schluessel && s.wahl?.idempotenz_schluessel===schluessel && s.wahl.phase==='aktiv') {
    if(s.wahl.modell!==modell || s.wahl.auftrag_hash!==auftrag_hash) fehler('idempotenz_konflikt');
    return {identity_id:s.identity!.identity_id,wahl:s.wahl,idempotent:true,eingang:{id:s.wahl.eingang_id}};
  }
  const m = pruefeModell(s,modell);
  if (!s.identity) {
    if (id !== 'main' || akteur?.art !== 'user') fehler('identitaet_unbekannt');
    const angelegt = await stelleMainIdentitaetSicher({art:'user'});
    s = await apiAuswahlStand(angelegt.identity_id,akteur);
    pruefeModell(s,modell);
  }
  const z = s.identity!;
  const wer = await pruefeSteuerRecht(akteur,z.project);
  const w: ApiLaufWahl = { laufart:'api', modell, anbieter:m.anbieter, phase:'wechsel', grund, wer, am:new Date().toISOString(), ...(schluessel ? {idempotenz_schluessel:schluessel,auftrag_hash} : {}) };
  // Fix Modellwechsel (User-Befund 14.12.2026): Laeuft gerade ein Turn (aktive Lease), SOFORT mit lauf_turn_aktiv ablehnen, nicht erst nach
  // der Uebergabe-Anforderung (bis 120 s Wartezeit ohne Rueckmeldung in der UI, und ein blockierter Agent schreibt sie ohnehin nicht).
  const vorab = await getPool().query<{ aktiv: boolean; rest_s: number | null }>("SELECT (lease_token IS NOT NULL AND lease_bis>NOW()) AS aktiv, CEIL(GREATEST(0, EXTRACT(EPOCH FROM (lease_bis - NOW()))))::int AS rest_s FROM api_agent_laeufe WHERE identity_id=$1", [z.identity_id]);
  if (vorab.rows[0]?.aktiv) fehler('lauf_turn_aktiv', { rest_s: vorab.rows[0].rest_s, hinweis: 'Der API-Lauf arbeitet gerade (Turn aktiv). Erst Agent anhalten (Stop bricht jetzt auch laufende Werkzeuge ab), dann erneut waehlen.' });
  // P29-T8 Stufe 6b (Schalter wechsel_uebergabe_agent, Std AUS): der laufende Agent schreibt zuerst seine Uebergabe (Frist 120 s), BEVOR der Lauf pausiert wird.
  const agentUe = await fordereAgentUebergabeAn(z.identity_id, { anlass: 'Modellwechsel zu ' + modell });
  // A: serialisiert mit allen CLI-Starts; ein alter offener Start muss erst fertig sein.
  await mitApiWahlSperre([z.identity_id],async db=>{
    await keineOffenenStarts(db,z.identity_id,z.project,z.agent_id);
    const chats = await db.query("SELECT 1 FROM agent_runtime_sessions WHERE identity_id=$1 AND status='running' LIMIT 1",[z.identity_id]);
    if(chats.rows.length) fehler('main_chat_turn_aktiv');
    const alt = await db.query<{aktiv:boolean;rest_s:number|null}>("SELECT (lease_token IS NOT NULL AND lease_bis>NOW()) AS aktiv, CEIL(GREATEST(0, EXTRACT(EPOCH FROM (lease_bis - NOW()))))::int AS rest_s FROM api_agent_laeufe WHERE identity_id=$1 FOR UPDATE",[z.identity_id]);
    if (alt.rows[0]?.aktiv) fehler('lauf_turn_aktiv', { rest_s: alt.rows[0].rest_s, hinweis: 'Der bisherige API-Lauf wird noch beendet; nach Ablauf der Restzeit (Sekunden) erneut waehlen.' });
    const wahl = await db.query<{phase:string}>("SELECT startrezept->'api_lauf_wahl'->>'phase' AS phase FROM agent_identitaeten WHERE id=$1",[z.identity_id]);
    if (wahl.rows[0]?.phase === 'wechsel') fehler('wechsel_laeuft');
    // Verwaiste Turns (ende NULL ohne aktive Lease, z. B. nach API-Neustart) abschliessen, damit Anzeige und Folgepruefungen sauber sind.
    await db.query("UPDATE api_agent_turns SET ende='verwaist', beendet_am=NOW(), meldung=COALESCE(meldung,'Turn ohne Abschluss, beim Modellwechsel geschlossen') WHERE identity_id=$1 AND beendet_am IS NULL", [z.identity_id]);
    await schreibeApiLaufWahl(db,z.identity_id,w);
    await db.query("UPDATE api_agent_laeufe SET status='pausiert' WHERE identity_id=$1",[z.identity_id]);
  });
  try {
    // Handoff sichern, bevor der bisherige Prozess beendet wird.
    // Agenten-Uebergabe (Stufe 6b) ersetzt die Uebergabe aus dem Altverlauf; sonst (Schalter AUS, Frist abgelaufen, kein Zustellweg) Bestand.
    const agentUebergabe = agentUe.status === 'geschrieben' && agentUe.thought_id ? { thought_id: agentUe.thought_id } : null;
    const uebergabe = agentUebergabe ?? await erzeugeVerlaufUebergabe(z.identity_id,{modell,runtime:null},'runtime_wechsel',null);
    const wrapper = (await listWrapperStatus(z.project)).filter(a=>a.identityId===z.identity_id && ['running','idle'].includes(a.status ?? ''));
    const grenzen = await leseRuntimeAgentenGrenzen();
    // P22-T333 F1 (Schalter api_laufwahl_robust): ein Stopp, der laenger als job_warte_ms dauert (gemessen 48,9 s), ist kein Fehler;
    // gewartet wird bis modellwechsel_spawn_warte_ms, danach entscheidet die Nachlese des Wrappers. AUS = Bestand (job_warte_ms, sofort Fehler).
    const robust = await leseApiLaufwahlRobust(z.project);
    const stoppFristMs = Math.max(grenzen.job_warte_ms, grenzen.modellwechsel_spawn_warte_ms);
    const stoppFrist = Date.now() + stoppFristMs;
    const stopps: Array<{ job_id: string; status: string; erfolgreich: boolean }> = [];
    for (const a of wrapper) {
      const rt = a.provider === 'openai' ? 'codex' : z.runtime;
      const job = await enqueueSpecialistJob({project:z.project,action:'stop',args:{
        name:'identity:'+z.identity_id, identity_id:z.identity_id, wrapper_pid:a.wrapperPid,
        ...(z.ort==='container' && rt ? {target_runtime:rt,project_path:runtimeProjektPfad(z.project)}
          : z.hostname ? {target_hostname:z.hostname} : {}),
        audit:{wer,grund,aktion:'api_laufwahl'},
      }});
      const j = await waitForSpecialistJob(job.id, robust.aktiv ? Math.max(1_000, stoppFrist - Date.now()) : grenzen.job_warte_ms);
      stopps.push({ job_id: job.id, status: String(j.status), erfolgreich: jobErfolgreich(j) });
      if (!robust.aktiv && !jobErfolgreich(j)) fehler('stop_fehlgeschlagen',{job_id:job.id});
    }
    // B: frischer Prozessbeleg UND keine nachtraeglichen CLI-Starts. Kein paralleler Lauf.
    const lebend = async () => (await listWrapperStatus(z.project)).filter(a=>a.identityId===z.identity_id && ['running','idle'].includes(a.status ?? ''));
    let nachher = await lebend();
    // P22-T333 F1: Nachlese bis zur Stopp-Frist; erst ein dann noch lebender Wrapper ist ein Fehler (Debug: stopps, frist_ms).
    while (robust.aktiv && nachher.length && Date.now() < stoppFrist) { await new Promise(r => setTimeout(r, 1_000)); nachher = await lebend(); }
    if (nachher.length) fehler(robust.aktiv && stopps.some(s => !s.erfolgreich) ? 'stop_fehlgeschlagen' : 'stop_nicht_bestaetigt',
      robust.aktiv ? { schalter: API_LAUFWAHL_ROBUST_FUNKTION, stopps, frist_ms: stoppFristMs } : undefined);
    const frisch = await apiAuswahlStand(z.identity_id,akteur);
    pruefeModell(frisch,modell);
    return await mitApiWahlSperre([z.identity_id],async db=>{
      await keineOffenenStarts(db,z.identity_id,z.project,z.agent_id);
      const turn = await db.query("SELECT 1 FROM api_agent_laeufe WHERE identity_id=$1 AND lease_token IS NOT NULL AND lease_bis>NOW()",[z.identity_id]);
      if(turn.rows.length) fehler('lauf_turn_aktiv');
      const alt = await db.query<{modell:string}>("SELECT modell FROM api_agent_laeufe WHERE identity_id=$1",[z.identity_id]);
      if(alt.rows[0] && alt.rows[0].modell!==modell)
        await db.query("UPDATE api_agent_laeufe SET sitzung=gen_random_uuid(),neustarts=neustarts+1,kontext_tokens=NULL,kontext_fenster=NULL,kontext_anteil=NULL WHERE identity_id=$1",[z.identity_id]);
      const lauf = await legeApiLaufAn({identity_id:z.identity_id,project:z.project,agent_id:z.agent_id,rolle:z.rolle,
        modell,anbieter:m.anbieter,system_prompt:'Du bist '+z.agent_id+' ('+z.rolle+') im Projekt '+z.project+'. Nutze deine Synapse-Werkzeuge und beachte die Regeln deiner Anmeldung.',gestartet_von:wer},db);
      await db.query("UPDATE api_agent_laeufe SET status='bereit',letzter_fehler=NULL WHERE identity_id=$1",[z.identity_id]);
      const eingang = await legeApiEingangAn({identity_id:z.identity_id,text:(uebergabe ? (agentUebergabe ? 'Laufwechsel (Agenten-Uebergabe): Lies zuerst deine Übergabe thought ' : 'Laufwechsel: Lies zuerst deine Übergabe thought ')+uebergabe.thought_id+'.\n\n' : '')+auftrag,quelle:'auftrag',absender:wer},db);
      await schreibeApiLaufWahl(db,z.identity_id,{...w,phase:'aktiv',eingang_id:eingang.id});
      await db.query("INSERT INTO agent_identitaet_audit(identity_id,wer,aktion,neu,grund) VALUES($1,$2,'api_laufwahl',$3::jsonb,$4)",
        [z.identity_id,wer,JSON.stringify({modell,anbieter:m.anbieter,kosten_bestaetigt:true,eingang_id:eingang.id}),grund]);
      return {identity_id:z.identity_id,lauf, eingang,wahl:{...w,phase:'aktiv'},hinweis:'Auftrag eingereiht; Kosten werden erst nach dem Turn gemessen.', debug_uebergabe:agentUe,
        ...(robust.aktiv ? {debug_stopp:{schalter:API_LAUFWAHL_ROBUST_FUNKTION,stopps,frist_ms:stoppFristMs}} : {})};
    });
  } catch(error) {
    await mitApiWahlSperre([z.identity_id],db=>schreibeApiLaufWahl(db,z.identity_id,{...w,phase:'fehler',fehler:(error as {code?:string}).code ?? 'start_fehlgeschlagen'}));
    throw error;
  }
}
/** API stoppen, Lease-Abschluss abwarten lassen, dann CLI-Weg freigeben. Kein automatischer CLI-Spawn. */
export async function beendeApiAuswahl(id: string, grund: string, akteur: SteuerAkteur | null) {
  const z = await ziel(id,akteur);
  if(!z) fehler('identitaet_unbekannt');
  if(grund.trim().length<10) fehler('grund_fehlt');
  const vorhanden=await getPool().query('SELECT 1 FROM api_agent_laeufe WHERE identity_id=$1',[z.identity_id]);
  if (!vorhanden.rows.length && !(await leseApiLaufWahl(z.identity_id))) return {identity_id:z.identity_id,laufart:'cli'};
  const ergebnis = await mitApiWahlSperre([z.identity_id],async db=>{
    const aktuell = await db.query<{phase:string}>("SELECT startrezept->'api_lauf_wahl'->>'phase' AS phase FROM agent_identitaeten WHERE id=$1",[z.identity_id]);
    if(aktuell.rows[0]?.phase==='wechsel') fehler('wechsel_laeuft');
    await db.query("UPDATE api_agent_laeufe SET status='gestoppt',aktualisiert_am=NOW() WHERE identity_id=$1",[z.identity_id]);
    const aktiv = await db.query("SELECT 1 FROM api_agent_laeufe WHERE identity_id=$1 AND lease_token IS NOT NULL AND lease_bis>NOW()",[z.identity_id]);
    if(aktiv.rows.length) return {blocker:'lauf_turn_aktiv' as const};
    const offen = await db.query("SELECT 1 FROM api_agent_eingang WHERE identity_id=$1 AND erledigt_am IS NULL LIMIT 1",[z.identity_id]);
    if(offen.rows.length) return {blocker:'api_eingaenge_offen' as const};
    await schreibeApiLaufWahl(db,z.identity_id,null);
    // Bestehender T183-Zusteller erkennt diese Marke: neue Nachrichten gehen ausschliesslich an die CLI.
    await db.query("UPDATE api_agent_laeufe SET letzter_fehler='rueckfall_container: ausdrueckliche CLI-Wahl (P22-T202)' WHERE identity_id=$1",[z.identity_id]);
    return {identity_id:z.identity_id,laufart:'cli',hinweis:'API beendet. CLI-Modell jetzt mit der vorhandenen Modellwahl starten.'};
  });
  // Stop muss trotz laufender Lease committed bleiben; erst danach den sichtbaren Blocker melden.
  if('blocker' in ergebnis) fehler(ergebnis.blocker!,{hinweis:'API gestoppt; laufenden Turn beenden bzw. offene API-Aufträge erst erledigen.'});
  return ergebnis;
}
