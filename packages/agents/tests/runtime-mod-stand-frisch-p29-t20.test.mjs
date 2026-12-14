/**
 * P29-T20 Auflage 2 (ahorn 4044): Stand von runtime_synapse_mods wird vor dem CLI-Start frisch uebernommen.
 * Herkunft: packages/agents/src/runtime-mod-stand-frisch.ts (aufgerufen von wrapper.ts aktualisiereRuntimeModStand vor startAgentProcess)
 * und core runtimeModStartStand (Entscheidung verwaltet/Bruecke in process.ts und wrapper.ts). Keine DB, kein Netz, keine CLI.
 * Aufruf (nach Build von core und agents): node packages/agents/tests/runtime-mod-stand-frisch-p29-t20.test.mjs
 */
import assert from 'node:assert/strict';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const root=resolve(fileURLToPath(new URL('../../..',import.meta.url)));
const load=p=>import(pathToFileURL(join(root,p)).href);
const F=await load('packages/agents/dist/runtime-mod-stand-frisch.js');
const C=await load('packages/core/dist/services/runtime-mod-policy.js');
let checks=0;
const ok=(v,label,ist)=>{assert.ok(v,'P29-T20 '+label+' | ist='+JSON.stringify(ist));checks++;};
const stand=aktiv=>({aktiv,quelle:'produkt-schalter',bis:null,letzter_fehler:null,produkt:{aktiv,quelle:'produkt-schalter',letzter_fehler:null}});
const logs=[];const log=s=>logs.push(s);

// A Startstand AUS (wie der Main nach agent_start vor dem Umlegen), danach liefert GET /cache-waechter aktiv:true.
const env={SYNAPSE_RUNTIME_MOD_POLICY:'1',SYNAPSE_RUNTIME_SYNAPSE_MODS_STAND:JSON.stringify(stand(false))};
ok(!C.runtimeModStartStand(env).aktiv,'A Ausgangslage: Startstand AUS',C.runtimeModStartStand(env));
let r=await F.uebernimmFrischenRuntimeModStand({env,apiTransport:true,lese:async()=>({aktiv:true,runtime_synapse_mods:stand(true)}),log});
ok(r==='gesetzt','A frischer Stand wird uebernommen',r);
ok(C.runtimeModStartStand(env).aktiv===true,'A naechster CLI-Start sieht runtime_synapse_mods EIN (verwaltet + Bruecke)',C.runtimeModStartStand(env));

// B wieder AUS: auch das wirkt beim naechsten Start (keine Mod fuer die CLI; die laufende Bruecke prueft live, bekannte Grenze).
r=await F.uebernimmFrischenRuntimeModStand({env,apiTransport:true,lese:async()=>({runtime_synapse_mods:stand(false)}),log});
ok(r==='gesetzt'&&C.runtimeModStartStand(env).aktiv===false,'B EIN->AUS wirkt beim naechsten Start',C.runtimeModStartStand(env));

// C Lesefehler: bisheriger Stand bleibt, kein Wurf (der Start laeuft weiter).
env.SYNAPSE_RUNTIME_SYNAPSE_MODS_STAND=JSON.stringify(stand(true));
const vorher=env.SYNAPSE_RUNTIME_SYNAPSE_MODS_STAND;
r=await F.uebernimmFrischenRuntimeModStand({env,apiTransport:true,lese:async()=>{throw new Error('netz weg');},log});
ok(r==='fehler'&&env.SYNAPSE_RUNTIME_SYNAPSE_MODS_STAND===vorher,'C Lesefehler: alter Stand bleibt, kein Abbruch',r);
ok(logs.some(s=>s.includes('nicht lesbar')&&s.includes('netz weg')),'C Lesefehler wird geloggt',logs.at(-1));

// D unbrauchbare Antwort (Feld fehlt bzw. aktiv kein boolean): alter Stand bleibt.
for(const antwort of [{},{runtime_synapse_mods:null},{runtime_synapse_mods:{aktiv:'ja'}}]){
  r=await F.uebernimmFrischenRuntimeModStand({env,apiTransport:true,lese:async()=>antwort,log});
  ok(r==='unbrauchbar'&&env.SYNAPSE_RUNTIME_SYNAPSE_MODS_STAND===vorher,'D unbrauchbare Antwort '+JSON.stringify(antwort),r);
}

// E nicht zustaendig: PG-Transport, Image ohne Faehigkeit, kein Leseweg -> nichts lesen, nichts aendern.
let gelesen=0;const zaehle=async()=>{gelesen++;return {runtime_synapse_mods:stand(false)};};
ok(await F.uebernimmFrischenRuntimeModStand({env,apiTransport:false,lese:zaehle})==='nicht_zustaendig','E PG-Transport liest nicht');
ok(await F.uebernimmFrischenRuntimeModStand({env:{SYNAPSE_RUNTIME_SYNAPSE_MODS_STAND:vorher},apiTransport:true,lese:zaehle})==='nicht_zustaendig','E Image ohne SYNAPSE_RUNTIME_MOD_POLICY liest nicht');
ok(await F.uebernimmFrischenRuntimeModStand({env,apiTransport:true})==='nicht_zustaendig','E ohne Leseweg nichts');
ok(gelesen===0&&env.SYNAPSE_RUNTIME_SYNAPSE_MODS_STAND===vorher,'E kein Abruf, Stand unveraendert',gelesen);

console.log('TEST_GRUEN P29-T20 checks='+checks);
