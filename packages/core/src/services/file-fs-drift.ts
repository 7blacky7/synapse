/** P6-T3: unabhängiger Plattenvergleich vor Plan/Commit, niemals eine Kopie des PG-Hashes. */
import {hostname} from 'node:os';
import {createHash} from 'node:crypto';
import {getPool} from '../db/client.js';
import {daemonUebersicht,sendeAnDaemon} from './daemon-bruecke.js';
import {syncDateiLokal} from './intern-diagnose-daemon.js';
import {leseProfilProduktSchalterGepuffert} from './agent-profil-schalter.js';
import {zielDesAufrufers} from './agent-profil-schalter-ziel.js';

export interface FsPruefung {
  status: 'gleich' | 'drift' | 'ungeprueft';
  dateien: Array<Record<string,unknown>>;
}
export class FsDriftFehler extends Error {
  readonly name='FsDriftFehler';
  constructor(readonly fs_pruefung:FsPruefung) {
    super('Platte weicht von PostgreSQL ab. Nichts geschrieben. Betroffene Zeilen/Diff prüfen, FS→PG-Sync abwarten und Plan an den aktuellen Stand anpassen.');
  }
}
export function fsDriftAntwort(fehler:FsDriftFehler):Record<string,unknown> {
  return {success:false,error:'fs_drift',geschrieben:false,fs_pruefung:fehler.fs_pruefung,message:fehler.message};
}
/** P6-T44: Stand einer Datei nach dem Commit (aus der commit-Antwort, ohne neue Plattenprobe). */
export interface FsNachCommitDatei {file_path:string;pg_hash:string|null;fs_hash?:string|null;fs_status:'gleich'|'noch_nicht_synchron'|'noch_nicht_geprueft'}
/**
 * P6-T44: pruefeFsDrift laeuft VOR dem Schreiben (Drift-Sperre). Die commit-Antwort behaelt diese Werte
 * unveraendert, kennzeichnet sie als vor_commit und nennt unter nach_commit den neuen PG-Hash; die Platte
 * gilt nur mit auf_platte 'ja' (wait_sync + verbundener Daemon) als geprueft, sonst ehrlich noch_nicht_geprueft.
 */
export function fsPruefungNachCommit(vor:FsPruefung,dateien:Array<{file_path:string;hash:string;deleted?:boolean;auf_platte?:'ja'|'nein'|'unbekannt'}>):
  FsPruefung&{zeitpunkt:'vor_commit';hinweis:string;nach_commit:{status:FsNachCommitDatei['fs_status'];dateien:FsNachCommitDatei[]}} {
  const nach=dateien.map((d):FsNachCommitDatei=>{
    const pg_hash=d.deleted?null:d.hash;
    if(d.auf_platte==='ja')return {file_path:d.file_path,pg_hash,fs_hash:pg_hash,fs_status:'gleich'};
    return {file_path:d.file_path,pg_hash,fs_status:d.auf_platte==='nein'?'noch_nicht_synchron':'noch_nicht_geprueft'};
  });
  const status=nach.every(d=>d.fs_status==='gleich')?'gleich':nach.some(d=>d.fs_status==='noch_nicht_synchron')?'noch_nicht_synchron':'noch_nicht_geprueft';
  return {...vor,zeitpunkt:'vor_commit',
    hinweis:'pg_hash/fs_hash unter dateien = Stand VOR dem Schreiben (Drift-Pruefung). Stand nach dem Commit: nach_commit; die Platte gilt nur mit wait_sync:true und verbundenem lokalen Daemon als geprueft.',
    nach_commit:{status,dateien:nach}};
}
/**
 * P6-T52 (User 26.11.2026, Korrektur: Kontext sparen JE KENNUNG): Produkt-Schalter fs_hashes_ausblenden (STANDARD EIN, ziel-faehig P22-T287).
 * EIN: fs_pruefung in files-Antworten (plan, plan_update, coedit_add, commit inkl. nach_commit UND fs_drift-Fehler) OHNE pg_hash/fs_hash:
 *   status 'gleich' als Kurzform {status,alle_gleich,dateien:<n>,sync_abgewartet?,zeitpunkt?,nach_commit?{status,dateien:<n>}};
 *   sonst knapp je Datei {file_path,status,grund?,was_tun?,sync_abgewartet?,pruef_fehler?}, nach_commit je Datei {file_path,fs_status};
 *   kein Hash, kein Diff, kein Hash-Hinweistext.
 * AUS = Hashes sichtbar (Bestand). Wirkung je Kennung: Zielebene identitaet (Ausweis) bzw. agent/typ vor projekt/global; projekt/global
 *   sind nur Vorgabe. Gelesen fuer den AUFRUFENDEN Agenten (zielDesAufrufers = Principal des laufenden Aufrufs, nicht das Projekt).
 *   Zielregeln wirken nur bei schalter_identitaet EIN im Projekt (P22-T287); sonst gilt die Vorgabe fuer alle.
 * Lesefehler -> volle Antwort (Bestand). Wirft nie. Idempotent (hashes_ausgeblendet gesetzt -> unveraendert).
 * DEBUG: hashes_ausgeblendet samt schalter_quelle, schalter_ebene, schalter_ziel_ebene.
 */
export const FS_HASHES_AUSBLENDEN_FUNKTION='fs_hashes_ausblenden' as const;
type FsPruefungAntwort=FsPruefung&{zeitpunkt?:string;hinweis?:string;nach_commit?:{status:string;dateien:unknown[]};hashes_ausgeblendet?:string};
const KNAPP_FELDER=['file_path','status','grund','was_tun','sync_abgewartet','pruef_fehler'] as const;
/** Rein: fs_pruefung ohne Hashes/Diff (gleich -> Kurzform mit Zaehlern, sonst knapp je Datei). */
export function ohneHashes(fp:FsPruefungAntwort):Record<string,unknown> {
  const nach=fp.nach_commit;
  if(fp.status==='gleich'&&(!nach||nach.status!=='noch_nicht_synchron')) {
    // sync_abgewartet (P6-T3) bleibt als Zaehler sichtbar: der Agent sieht, dass auf einen PG->FS-Rueckstand gewartet wurde.
    const abgewartet=fp.dateien.filter(d=>d.sync_abgewartet===true).length;
    return {status:'gleich',alle_gleich:true,dateien:fp.dateien.length,...(abgewartet>0?{sync_abgewartet:abgewartet}:{}),
      ...(fp.zeitpunkt?{zeitpunkt:fp.zeitpunkt}:{}),
      ...(nach?{nach_commit:{status:nach.status,dateien:nach.dateien.length}}:{})};
  }
  const dateien=fp.dateien.map(d=>Object.fromEntries(KNAPP_FELDER.filter(k=>d[k]!==undefined).map(k=>[k,d[k]])));
  return {status:fp.status,dateien,...(fp.zeitpunkt?{zeitpunkt:fp.zeitpunkt}:{}),
    ...(nach?{nach_commit:{status:nach.status,dateien:(nach.dateien as Array<Record<string,unknown>>).map(d=>({file_path:d.file_path,fs_status:d.fs_status}))}}:{})};
}
export async function fsPruefungFuerAntwort<T extends FsPruefungAntwort>(project:string|null|undefined,fp:T):Promise<T> {
  try {
    if(fp.hashes_ausgeblendet)return fp;
    const p=project??null;
    const s=await leseProfilProduktSchalterGepuffert(FS_HASHES_AUSBLENDEN_FUNKTION,p,p?await zielDesAufrufers(p):null);
    if(!s.aktiv)return fp;
    return {...ohneHashes(fp),hashes_ausgeblendet:FS_HASHES_AUSBLENDEN_FUNKTION,schalter_quelle:s.quelle,
      ...(s.ebene?{schalter_ebene:s.ebene}:{}),...(s.ziel_ebene?{schalter_ziel_ebene:s.ziel_ebene}:{})} as unknown as T;
  } catch { return fp; }
}
export async function pruefeFsDrift(project:string,pfade:string[]):Promise<FsPruefung> {
  const files=[...new Set(pfade)];
  const result:FsPruefung={status:'gleich',dateien:[]};
  if(!files.length)return result;
  const {rows:ziele}=await getPool().query<{hostname:string;path:string}>(
    "SELECT DISTINCT hostname,path FROM projects WHERE name=$1 AND path NOT LIKE '/virtual/%'",[project]);
  const ziel=ziele.length===1?ziele[0]:undefined;
  const lokal=ziel?.hostname===hostname();
  const verbunden=ziel&&daemonUebersicht().some(d=>d.verbunden&&d.host===ziel.hostname);
  if(!ziel||(!lokal&&!verbunden)) {
    return {status:'ungeprueft',dateien:files.map(file_path=>({file_path,status:'ungeprueft',grund:!ziel?'Kein eindeutiger physischer Projekt-Host':'Ziel-Daemon nicht verbunden'}))};
  }
  // Gesamtbudget statt Anzahl Dateien mal Timeout; vier parallele Leseproben.
  const deadline=Date.now()+5000;
  let index=0;
  const worker=async()=>{
    while(index<files.length){
      const file_path=files[index++];
      const eintrag:Record<string,unknown>={file_path,host:ziel.hostname,status:'ungeprueft'};
      result.dateien.push(eintrag);
      const beginn=Date.now();
      try {
        for(;;) {
        if(Date.now()>=deadline)throw new Error('FS-Prüfbudget erschöpft');
        const {rows}=await getPool().query<{content:string|null;deleted_at:unknown}>(
          'SELECT content,deleted_at FROM code_files WHERE project=$1 AND file_path=$2',[project,file_path]);
        const vorhanden=!!rows[0]&&!rows[0].deleted_at;
        if(vorhanden&&rows[0].content===null)throw new Error('PG-Inhalt nicht lesbar');
        const pgHash=vorhanden?createHash('sha256').update(rows[0].content!).digest('hex'):null;
        const probe=lokal
          ? await syncDateiLokal(project,file_path,ziel.path,'lokal',true)
          : (await sendeAnDaemon('sync_datei',{project,file_path,mit_diff:true},ziel.hostname,Math.max(1,deadline-Date.now()))).ergebnis;
        const platte=probe.platte as Record<string,unknown>|undefined;
        if(probe.success!==true||!platte||platte.fehler||typeof platte.existiert!=='boolean')throw new Error('Plattenstand nicht lesbar');
        if(platte.verzeichnis||platte.utf8_gueltig===false)throw new Error('Kein prüfbarer UTF-8-Dateiinhalt');
        if(platte.existiert&&typeof platte.sha256!=='string')throw new Error('Plattenhash fehlt');
        const fsHash=platte.existiert?String(platte.sha256):null;
        Object.assign(eintrag,{pg_hash:pgHash,fs_hash:fsHash,pg_existiert:vorhanden,fs_existiert:platte.existiert});
        if(pgHash===fsHash){
          eintrag.status='gleich';
          delete eintrag.grund;delete eintrag.diff;delete eintrag.ansehen;delete eintrag.was_tun;
          if(eintrag.sync_abgewartet)eintrag.gewartet_ms=Date.now()-beginn;
          break;
        }
        eintrag.status='drift';
        eintrag.grund=probe.bekannte_version?'sync_rueckstand':'lokale_abweichung';
        eintrag.diff=probe.drift_diff??{nicht_verfuegbar:'Daemon liefert noch keinen Diff; Hashabweichung bleibt gesperrt'};
        eintrag.ansehen={action:'sync_inspektor',project,file_path,prozess:'daemon:'+ziel.hostname};
        eintrag.was_tun=probe.bekannte_version
          ? 'PG→FS-Sync prüfen; nach Synchronisierung denselben Plan erneut committen.'
          : 'Diff/Zeilen prüfen; nach FS→PG-Abgleich code_intel(file) für diese Bereiche lesen und plan_update verwenden.';
        // Nur einen bekannten Synapse-Stand abwarten. Unbekannte Fremdänderung sofort sperren.
        if(!probe.bekannte_version||Date.now()>=deadline)break;
        eintrag.sync_abgewartet=true;
        await new Promise(resolve=>setTimeout(resolve,Math.min(200,Math.max(1,deadline-Date.now()))));
        }
      }catch(err){
        // Eine bereits belegte Drift bleibt gesperrt, auch wenn die Folgeprobe ausfällt.
        eintrag.pruef_fehler=err instanceof Error?err.message:String(err);
      }
    }
  };
  await Promise.all(Array.from({length:Math.min(4,files.length)},worker));
  result.dateien.sort((a,b)=>files.indexOf(String(a.file_path))-files.indexOf(String(b.file_path)));
  result.status=result.dateien.some(d=>d.status==='drift')?'drift':result.dateien.some(d=>d.status==='ungeprueft')?'ungeprueft':'gleich';
  // P6-T52: auch der Drift-Fehler nennt fuer eine Kennung mit fs_hashes_ausblenden EIN keine Hashes (Aufrufkontext gilt hier).
  if(result.status==='drift')throw new FsDriftFehler(await fsPruefungFuerAntwort(project,result));
  return result;
}
