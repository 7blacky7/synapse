/** P35-T46: Dateizugriff auf den lokalen Projekt-Bind eines geprüften Containers. */
import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pruefeRuntimeShareName, runtimeShareAbbild, RUNTIME_SHARE_DATEIEN, RUNTIME_SHARE_MAX_BYTES, type RuntimeShareDatei } from '@synapse/core';

async function existiert(pfad:string) {
  try { return await lstat(pfad); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; }
}

async function shareOrdner(root:string, projekt:unknown, agent:unknown, erstellen:boolean): Promise<string> {
  const segmente = [pruefeRuntimeShareName(projekt),'.synapse','agents',pruefeRuntimeShareName(agent)];
  let pfad = root;
  if (!(await existiert(root))?.isDirectory()) throw new Error('share_wurzel_fehlt');
  for (const segment of segmente) {
    pfad = join(pfad,segment);
    let st = await existiert(pfad);
    if (!st && erstellen) {
      await mkdir(pfad,{mode:0o700}).catch(e => { if (e?.code !== 'EEXIST') throw e; });
      st = await existiert(pfad);
    }
    if (!st?.isDirectory()) throw new Error('share_ordner_ungueltig');
  }
  return pfad;
}

async function liesShareDateien(pfad:string) {
  const dateien = {} as Record<RuntimeShareDatei,string|null>;
  let rest = RUNTIME_SHARE_MAX_BYTES;
  for (const name of RUNTIME_SHARE_DATEIEN) {
    const datei = join(pfad,name);
    const st = await existiert(datei);
    if (!st) { dateien[name]=null; continue; }
    if (!st.isFile() || st.nlink!==1 || st.size>rest) throw new Error('share_datei_ungueltig');
    const fd = await open(datei,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try {
      const aktuelle = await fd.stat();
      if (!aktuelle.isFile() || aktuelle.nlink!==1 || aktuelle.size>rest) throw new Error('share_datei_ungueltig');
      const p = Buffer.alloc(aktuelle.size+1);
      let bytesRead=0;
      while (bytesRead<p.length) {
        const teil=await fd.read(p,bytesRead,p.length-bytesRead,bytesRead);
        if (!teil.bytesRead) break;
        bytesRead+=teil.bytesRead;
      }
      if (bytesRead!==aktuelle.size || bytesRead>rest) throw new Error('share_datei_geaendert');
      rest -= bytesRead;
      dateien[name] = p.subarray(0,bytesRead).toString('base64');
    } finally { await fd.close(); }
  }
  return runtimeShareAbbild(dateien);
}

export async function exportiereRuntimeShare(root:string, projekt:unknown, agent:unknown) {
  return liesShareDateien(await shareOrdner(root,projekt,agent,false));
}

export async function importiereRuntimeShare(root:string, projekt:unknown, agent:unknown,
  daten:unknown, erwartet:string) {
  const abbild = runtimeShareAbbild(daten,erwartet);
  const ordner = await shareOrdner(root,projekt,agent,true);
  for (const name of RUNTIME_SHARE_DATEIEN) {
    const ziel = join(ordner,name);
    const vorhanden = await existiert(ziel);
    if (vorhanden && (!vorhanden.isFile() || vorhanden.nlink!==1)) throw new Error('share_datei_ungueltig');
  }
  for (const name of RUNTIME_SHARE_DATEIEN) {
    const ziel = join(ordner,name);
    const wert = abbild.dateien[name];
    if (wert === null) { await rm(ziel,{force:true}); continue; }
    const temp = join(ordner,'.synapse-share-'+randomUUID());
    const fd = await open(temp,'wx',0o600);
    try {
      try { await fd.writeFile(Buffer.from(wert,'base64')); }
      finally { await fd.close(); }
      await rename(temp,ziel);
    } finally { await rm(temp,{force:true}); }
  }
  return runtimeShareAbbild((await liesShareDateien(ordner)).dateien,erwartet).revision;
}
