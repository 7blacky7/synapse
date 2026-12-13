/** P22-T357 E1/E3/E4 (434f85d0): teilprojekt-abruf.ts, teilprojekt-cli.ts und
 * api.ts /teilprojekt/holen. Echter Paketprozess, lokales Fastify, Attrappe für
 * den Server. Nur ein Wegwerf-HOME, keine DB, kein echter Daemon, kein Browser. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {mkdtemp, realpath, readFile, readdir, rm, mkdir, writeFile} from 'node:fs/promises';
import {homedir, tmpdir} from 'node:os';
import path from 'node:path';

const label = 'P22-T357 teilprojekt-abruf.ts / api.ts /teilprojekt/holen';
test(label+' Paketstart, einmaliger Beleg und Abbruch', {timeout:30000}, async () => {
  const alt = {...process.env};
  const home = await realpath(await mkdtemp(path.join(tmpdir(),'t357-abruf-')));
  const config = path.join(home,'config');
  let app, abmelden;
  try {
    Object.assign(process.env,{HOME:home,USERPROFILE:home,SYNAPSE_DAEMON_CONFIG_DIR:config,SYNAPSE_WORKSPACE_ROOT:path.join(home,'dev')});
    delete process.env.DATABASE_URL;
    delete process.env.SYNAPSE_DATABASE_URL;
    assert.equal(homedir(),home,label+' isoliertes HOME');
    await mkdir(config);
    await writeFile(path.join(config,'config.json'),JSON.stringify({projekte:[]}));
    const {buildApi} = await import('../dist/api.js');
    const {meldeTeilprojektDienst,starteTeilprojektAbruf,verbraucheTeilprojektBeleg} = await import('../dist/teilprojekt-abruf.js');
    app=buildApi({manager:{statusAll:()=>({projekte:[]})}});
    const url='/teilprojekt/holen';
    let kopie;
    // Beleg nie ausgeben, auch nicht im Fehlerfall. Falscher Claim vor echtem Gebrauch.
    app.addHook('preHandler',async req=>{
      if (req.url!==url || !req.body?.beleg) return;
      kopie = {...req.body};
      if (await verbraucheTeilprojektBeleg({...kopie,daemonId:'anderer'})) throw new Error('falscher Claim');
    });
    await app.listen({host:'127.0.0.1',port:0});
    abmelden=meldeTeilprojektDienst(app.server.address().port,()=>[path.join(home,'dev')]);
    assert.equal((await app.inject({method:'POST',url,payload:{}})).statusCode,403,label+' kein Beleg');
    const bytes=Buffer.from('fixture');
    const manifest={quellprojekt:'quelle',eintraege:[{pfad:'lib/a.ts',groesse:bytes.length,
      sha256:createHash('sha256').update(bytes).digest('hex')}]};
    const starten=(signal,lesen)=>starteTeilprojektAbruf({signal,id:randomUUID(),daemonId:'attrappe',lesen});
    // E1: Kein Launcher im PATH. E3: Nur der erste Abruf darf die Datei lesen.
    process.env.PATH='';
    const erg=await starten(new AbortController().signal,async p=>p?{base64:bytes.toString('base64')}:manifest);
    assert.equal(erg.dateianzahl,1,label+' Anzahl');
    assert.equal(erg.quellbytes,bytes.length,label+' Größe');
    assert.equal(await readFile(path.join(erg.pfad,'lib/a.ts'),'utf8'),'fixture',label+' Datei');
    assert.ok(kopie?.beleg,label+' Pipe');
    assert.equal(await verbraucheTeilprojektBeleg(kopie),false,label+' E3 Wiederholung');
    assert.equal(JSON.stringify(erg).includes(kopie.beleg),false,label+' E5 Ergebnis');
    const ordner=path.join(home,'synapse-teile','quelle');
    const vorher=await readdir(ordner);
    // E4: Abbruch während der Übertragung, Entzug direkt vor der Freigabe.
    for(const art of ['abbruch','entzug']){
      const ctl=new AbortController();
      let gelesen=false;
      await assert.rejects(starten(ctl.signal,async p=>{
        if(!p && gelesen) throw new Error('entzogen');
        if(!p) return manifest;
        gelesen=true;
        if(art==='abbruch') ctl.abort();
        return {base64:bytes.toString('base64')};
      }),e=>art==='abbruch'?e.name==='AbortError':e.message==='entzogen',label+' '+art);
      assert.equal(gelesen,true,label+' tatsächlicher Abruf '+art);
      assert.deepEqual(await readdir(ordner),vorher,label+' keine Reste '+art);
    }
  } finally {
    abmelden?.();
    await app?.close();
    for(const k of ['HOME','USERPROFILE','SYNAPSE_DAEMON_CONFIG_DIR','SYNAPSE_WORKSPACE_ROOT','DATABASE_URL','SYNAPSE_DATABASE_URL','PATH']){
      if(alt[k]===undefined) delete process.env[k]; else process.env[k]=alt[k];
    }
    await rm(home,{recursive:true,force:true});
  }
});
