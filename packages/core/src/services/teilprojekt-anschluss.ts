/** P22-T357: REST-MCP und Daemon teilen sich denselben Freigabekern (3ef8c77d, 434f85d0). */
import {createHash} from 'node:crypto';
import {getPool} from '../db/client.js';
import {accountsErzwungen, aktuellerAccountZugang, BESTANDS_ACCOUNT_ID} from './auth-account.js';
import {bestaetigterAufrufKontext} from './agent-token-tools.js';
import {leseWirksamesProfil} from './agent-zuschnitt.js';
import {entscheideToolAufruf} from './tool-gate.js';
import {ausweisProjekteStatus, leseMehrprojektSchalter, visumErlaubt} from './agent-ausweis-projekte.js';
import {leseProfilProduktSchalter} from './agent-profil-schalter.js';
import {internToolAktiv} from './intern-tool-aktiv.js';
import {daemonProjektZiel, DaemonZielhostFehler} from './daemon-zielhost.js';
import {TEILPROJEKT_JOB_BEFEHL} from './shell-queue.js';
import {MAX_MANIFESTPFADE, MAX_PG_BYTES, TeilprojektAuszugFehler, type TeilprojektAuswahl} from './teilprojekt-auszug.js';
import {erstelleTeilprojektFreigabe, leseTeilprojektManifestFuerJob, leseTeilprojektBytesFuerJob,
  TeilprojektFreigabeFehler, type TeilprojektAkteur} from './teilprojekt-freigabe.js';

const FUNKTION = 'teilprojekt_auszug';
const VORSCHAU = 'synapse-teilprojekt vorschau';
type Daten = Record<string, unknown>;
type Zugang = Parameters<typeof erstelleTeilprojektFreigabe>[1];
type Daemon = Parameters<typeof leseTeilprojektManifestFuerJob>[1];
type Schritt = {antwort: Daten} | {teilprojekt: {freigabeId: string; akteur: TeilprojektAkteur}};

async function schalter(project: string) {
  if (internToolAktiv()) {
    try {
      const r = await getPool().query<{aktiv: boolean; bis: Date}>(
        "SELECT aktiv,bis FROM intern_schalter WHERE name=$1 AND modus='freigegeben' AND bis>NOW()", [FUNKTION]);
      if (r.rows[0]) return {aktiv:r.rows[0].aktiv, quelle:'intern', bis:r.rows[0].bis};
    } catch { /* Produktionsstand gilt auch bei fehlender Testumgebung. */ }
  }
  const s = await leseProfilProduktSchalter(FUNKTION, project);
  return {aktiv: s.aktiv && !s.letzter_fehler, quelle:s.quelle, letzter_fehler:s.letzter_fehler};
}

// Keine Neuanlage und keine Verlängerung eines Visums aus einem Daemon-Aufruf.
function zugang(ziel: string): Zugang {
  return async ({identity_id, heimatprojekt, quellprojekt}) => {
    try {
      if (!(await schalter(ziel)).aktiv) return false;
      const profil = await leseWirksamesProfil(identity_id);
      if (profil.project !== heimatprojekt) return false;
      const gate = {zuschnitt: profil.zuschnitt};
      if (entscheideToolAufruf('code_intel', {action:'file'}, gate) ||
          entscheideToolAufruf('shell', {action:'exec'}, gate)) return false;
      if (ziel === heimatprojekt && quellprojekt === heimatprojekt) return true;
      const m = await leseMehrprojektSchalter(heimatprojekt);
      if (!m.aktiv || m.letzter_fehler) return false;
      const status = await ausweisProjekteStatus(identity_id, heimatprojekt);
      const projekte = status.projekte;
      if (status.letzter_fehler || !Array.isArray(projekte)) return false;
      const stand = (p: string): unknown => {
        if (p === heimatprojekt) return 'heimat';
        const eintrag: unknown = projekte.find((z: unknown) =>
          z !== null && typeof z === 'object' && 'project' in z && z.project === p);
        return eintrag && typeof eintrag === 'object' && 'zugang' in eintrag ? eintrag.zugang : undefined;
      };
      const erlaubt = (s: unknown) => s === 'heimat' || s === 'frei' || s === 'arbeitsfreigabe';
      const quelle = stand(quellprojekt);
      return erlaubt(stand(ziel)) && (erlaubt(quelle) || (quelle === 'visum' && visumErlaubt('code_intel','file')));
    } catch { return false; }
  };
}

const fehler = (error: string, extra: Daten = {}): Schritt => ({antwort:{success:false, error, ...extra}});

export async function bereiteTeilprojektVor(project: string, command: string, args: Daten): Promise<Schritt | null> {
  const feld = args.teilprojekt;
  if (feld === undefined && !/^\s*synapse-teilprojekt\s+(?:vorschau|holen)\b/.test(command)) return null;
  if (!feld || typeof feld !== 'object' || Array.isArray(feld) || args.target !== 'local' ||
      typeof args.hostname !== 'string' || !args.hostname || args.isolated || args.workspace !== undefined ||
      args.cwd_relative !== undefined || args.log_strom !== undefined || args.shell !== undefined ||
      (command !== TEILPROJEKT_JOB_BEFEHL && command !== VORSCHAU)) return fehler('teilprojekt_aufruf_ungueltig');
  const o = feld as Daten;
  const ausweis = bestaetigterAufrufKontext();
  const accountId = aktuellerAccountZugang()?.accountId ?? (accountsErzwungen() ? null : BESTANDS_ACCOUNT_ID);
  if (!ausweis || !accountId || (ausweis.ziel_project ?? ausweis.project) !== project || ausweis.zugang === 'visum') {
    return fehler('freigabe_verboten');
  }
  const akteur = {accountId, ausweis:{identity_id:ausweis.identity_id, project:ausweis.project, context_epoch:ausweis.context_epoch}};
  try {
    const stand = await schalter(project);
    if (!stand.aktiv) return fehler('teilprojekt_auszug_aus', {schalter:stand});
    const ziel = await daemonProjektZiel(project, {hostname:args.hostname, heartbeatPruefen:true});
    if (!ziel) return fehler('kein_pc_daemon');
    if (command === TEILPROJEKT_JOB_BEFEHL) {
      if (Object.keys(o).length !== 1 || typeof o.freigabe_id !== 'string') return fehler('teilprojekt_aufruf_ungueltig');
      return {teilprojekt:{akteur, freigabeId:o.freigabe_id}};
    }
    if (typeof o.quellprojekt !== 'string' || !o.quellprojekt.trim() ||
        Object.keys(o).some(k => !['quellprojekt','dateien','ordner'].includes(k))) return fehler('teilprojekt_aufruf_ungueltig');
    const {dateien, ordner} = o as TeilprojektAuswahl;
    const v = await erstelleTeilprojektFreigabe({akteur, quellprojekt:o.quellprojekt,
      ziel:{projekt:project, hostname:ziel.hostname}, auswahl:{dateien, ordner}}, zugang(project));
    const daten = v.eintraege.map(d => [d.pfad, d.sha256, d.groesse]);
    const manifest_sha256 = createHash('sha256').update(JSON.stringify([v.projekt,daten])).digest('hex');
    return {antwort:{success:true, ...v, hostname:ziel.hostname, schalter:stand, dateianzahl:daten.length, manifest_sha256}};
  } catch (e) {
    return fehler(e instanceof TeilprojektFreigabeFehler || e instanceof TeilprojektAuszugFehler ||
      e instanceof DaemonZielhostFehler ? e.code : 'teilprojekt_nicht_pruefbar');
  }
}

// Der Claim bestimmt das Ausführungsprojekt. Keine Projekt- oder Identitätsangaben aus dem Body.
export async function holeTeilprojektDaten(jobId: string, d: Daemon, pfad?: string) {
  const r = await getPool().query<{project:string}>(
    "SELECT project FROM shell_jobs WHERE id=$1 AND claimed_by=$2 AND target_hostname=$3 AND status='running' AND cancelled_at IS NULL AND teilprojekt_freigabe_id IS NOT NULL",
    [jobId, d.daemonId, d.hostname]);
  if (!r.rows[0]) throw new TeilprojektFreigabeFehler('freigabe_verboten',403);
  const pruefen = zugang(r.rows[0].project);
  if (pfad !== undefined) {
    const bytes = await leseTeilprojektBytesFuerJob(jobId, pfad, d, pruefen);
    return {base64:bytes.toString('base64')};
  }
  const m = await leseTeilprojektManifestFuerJob(jobId, d, pruefen);
  if (!m.eintraege.length || m.eintraege.length > MAX_MANIFESTPFADE ||
      m.eintraege.some(e => !Number.isSafeInteger(e.groesse) || e.groesse < 0) ||
      m.eintraege.reduce((n,e) => n + e.groesse, 0) > MAX_PG_BYTES) {
    throw new TeilprojektAuszugFehler('auswahl_zu_gross',413);
  }
  return {quellprojekt:m.quellprojekt, quelle:m.quelle, eintraege:m.eintraege};
}
