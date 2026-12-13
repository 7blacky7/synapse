/** P22-T357 E1/E3: Der Dienst behält seinen API-Zugang. Das Paket-CLI erhält über
 * stdin nur einen einmaligen Beleg für den konkreten laufenden Auftrag. */
import {randomBytes, randomUUID, createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {legeTeilprojektAuszugAb, pruefeTeilprojektWurzel, teilprojektWurzel} from './teilprojekt-inventar.js';

type Dateien = Parameters<typeof legeTeilprojektAuszugAb>[0]['dateien'];
type Antwort = {quellprojekt:string; eintraege:Dateien; base64?:string};
type Auftrag = {
  id:string; daemonId:string; signal:AbortSignal;
  lesen:(pfad?:string)=>Promise<Antwort>;
};
type Ergebnis = {pfad:string; auszug_id:string; dateianzahl:number; quellbytes:number; manifest_sha256:string};
type Lokal = {port:number; pfade:()=>string[]};
let lokal: Lokal | undefined;
const offen = new Map<string,{id:string; daemonId:string; start:()=>Promise<Ergebnis>}>();

export function meldeTeilprojektDienst(port: number, pfade: ()=>string[]) {
  const dienst = {port, pfade};
  lokal = dienst;
  return () => { if (lokal === dienst) lokal = undefined; };
}
export function teilprojektBereit() { return !!lokal; }

export async function verbraucheTeilprojektBeleg(body: {beleg?:string; id?:string; daemonId?:string}) {
  const key = body?.beleg;
  if (typeof key !== 'string') return false;
  const eintrag = offen.get(key);
  if (!eintrag || body.id !== eintrag.id || body.daemonId !== eintrag.daemonId) return false;
  offen.delete(key); // vor jedem await, auch ein Fehler verbraucht den Beleg
  await eintrag.start();
  return true;
}

async function materialisiere(o: Auftrag, dienst:Lokal): Promise<Ergebnis> {
  const pruefe = () => {
    o.signal.throwIfAborted();
    if (dienst !== lokal) throw new Error('teilprojekt_daemon_beendet');
  };
  pruefe();
  const wurzel = teilprojektWurzel();
  const pfade = dienst.pfade();
  await pruefeTeilprojektWurzel(wurzel, pfade);
  pruefe();
  const {quellprojekt:projekt, eintraege:dateien} = await o.lesen();
  const auszug_id = randomUUID();
  const {pfad} = await legeTeilprojektAuszugAb({
    wurzel, ueberwachtePfade:pfade, projekt, auszug_id, dateien, signal:o.signal,
    liesBytes: async p => {
      pruefe();
      const {base64} = await o.lesen(p);
      pruefe();
      if (typeof base64 !== 'string') throw new Error('teilprojekt_bytes_fehlen');
      return Buffer.from(base64,'base64');
    },
    vorFreigabe: async () => {
      // Letzter Claim-/Rechtecheck und neue Registrierungen auch während langer Abrufe beachten.
      pruefe();
      await o.lesen();
      await pruefeTeilprojektWurzel(wurzel, dienst.pfade());
      pruefe();
    },
  });
  const liste = dateien.map(d => [d.pfad,d.sha256,d.groesse]);
  return {pfad, auszug_id, dateianzahl:dateien.length, quellbytes:dateien.reduce((n,d)=>n+d.groesse,0),
    manifest_sha256:createHash('sha256').update(JSON.stringify([projekt,liste])).digest('hex')};
}

export async function starteTeilprojektAbruf(o: Auftrag): Promise<Ergebnis> {
  const dienst = lokal;
  if (!dienst) throw new Error('teilprojekt_daemon_fehlt');
  o.signal.throwIfAborted();
  const beleg = randomBytes(32).toString('hex');
  const cli = fileURLToPath(new URL('./teilprojekt-cli.js', import.meta.url));
  const child = spawn(process.execPath,[cli,'holen'], {
    env:{}, shell:false, windowsHide:true, stdio:['pipe','ignore','ignore'],
  });
  let lauf: Promise<Ergebnis> | undefined;
  const stopp = () => { offen.delete(beleg); child.kill('SIGKILL'); };
  const ende = new Promise<void>((resolve, reject) => {
    child.once('error',reject);
    child.once('close',()=>resolve());
  });
  o.signal.addEventListener('abort',stopp,{once:true});
  try {
    offen.set(beleg,{id:o.id,daemonId:o.daemonId,start:()=>lauf=materialisiere(o,dienst)});
    child.stdin.on('error',stopp);
    child.stdin.end(JSON.stringify({port:dienst.port,id:o.id,daemonId:o.daemonId,beleg}));
    await ende;
    if (!lauf) throw new Error('teilprojekt_cli_nicht_gestartet');
    return await lauf;
  } finally {
    offen.delete(beleg);
    o.signal.removeEventListener('abort',stopp);
  }
}
