/**
 * P10-T37 / P22-T362: shell.ts POST /api/shell und mcp.ts shell/exec mit
 * shell-queue.ts und shell-job-worker.ts. Ablehnung, Bestätigung und Audit.
 * Nur synapse_test:5433, simulierter Daemon, kein Browser.
 */
import{createTestFixtureCleanup,trackShellStreams}from'./_helfer/test-fixture-cleanup.mjs';
import{fixtureCleanupCheckpoint}from'./_helfer/fixture-cleanup-checkpoint.mjs';
import assert from'node:assert/strict';import{randomUUID}from'node:crypto';import{createRequire}from'node:module';
const u=new URL(process.env.DATABASE_URL||'http://invalid');assert.equal(u.pathname,'/synapse_test');assert.equal(u.port,'5433');
const {upsertDaemonHeartbeat,clearDaemonHeartbeat}=await import('../dist/services/daemon-heartbeat.js');
const host='test';
const cleanup=createTestFixtureCleanup();const oldFetch=globalThis.fetch;const fixtureProjects=[];let fixtureApp;
try{
const{getPool,closePool}=await import('../dist/db/client.js');
const{claimPendingShellJob}=await import('../dist/services/shell-queue.js');
const{runClaimedJob}=await import('../../file-watcher-daemon-ts/dist/shell-job-worker.js');
const{shellRoutes}=await import('../../rest-api/dist/routes/shell.js');
const{handleToolCall}=await import('../../rest-api/dist/routes/mcp.js');
const require=createRequire(new URL('../../rest-api/package.json',import.meta.url)),app=require('fastify')();
fixtureApp=app;await app.register(shellRoutes);
globalThis.fetch=async()=>new Response('{"enabled":true}',{status:200});
for(const mode of ['http','mcp']){
 const root=await cleanup.createRoot('synapse-e3-rest-'),project='test-e3-rest-'+randomUUID();
fixtureProjects.push(project);cleanup.trackProject(project);await fixtureCleanupCheckpoint();
 await getPool().query('INSERT INTO projects(name,hostname,path)VALUES($1,$2,$3)',[project,host,root]);
 await getPool().query("INSERT INTO shell_sicherungsregeln(id,version,art,stufe,muster,antwort_id,quelle,status,bereich,project,positiv,negativ,gefaehrlich)VALUES($1,1,'text','rueckfrage',$2::jsonb,'fs.rm','owned-test','aktiv','projekt',$3,'[]','[]','true'::jsonb)",['owned-'+randomUUID(),JSON.stringify({command:['^printf$']}),project]);
 const args={action:'exec',project,command:'printf E3_REST',agent_id:'sol-2',target:'local'};
 const call=async(extra={})=>{
   // P22-T362 (e9614e10): Der Status-Fake allein belegt keinen erreichbaren Zielhost.
   await upsertDaemonHeartbeat(project,host,process.pid);
   const payload={...args,...extra};
   const pending=mode==='http'?app.inject({method:'POST',url:'/api/shell',payload}).then(r=>{assert.equal(r.statusCode,200,`P22-T362 shell.ts POST /api/shell projekt=${project} host=${host} erwartet=200 tatsächlich=${r.statusCode}`);return r.json();}):handleToolCall('shell',payload,payload.agent_id);
   let job;for(let n=0;n<200&&!job;n++){job=await claimPendingShellJob(project,'owned-rest-worker',host);if(!job)await new Promise(r=>setTimeout(r,10));}
   assert.ok(job,`P22-T362 shell-queue.ts claimPendingShellJob ${mode} projekt=${project} host=${host} erwartet=Job tatsächlich=kein Job`);
   await runClaimedJob(project,job);
   return pending;
 };
 // P10-T71 (6a9bbef8): 'anleitung' laeuft nur noch mit Warnhinweis; vor dem Start anhalten (Koordinator-Bestaetigung) gibt es
 // seit P10-T73 (7c83bf3c) nur fuer 'rueckfrage' mit Gefahrkennzeichen. Die eigene Regel ist deshalb rueckfrage + gefaehrlich.
 const denied=await call();assert.equal(denied.ausgefuehrt,false);assert.equal(denied.stufe,'rueckfrage');assert.equal(denied.status,'rejected');
 const approved=await call({agent_id:'koordinator',bestaetigt:{grund:'Eigene ungefährliche REST-Probe',...denied.bestaetigungsdaten}});
 assert.equal(approved.status,'done');assert.equal(approved.ausgefuehrt,true);assert.deepEqual(approved.tail,['E3_REST']);
 const rows=(await getPool().query('SELECT sicherung FROM shell_jobs WHERE project=$1 ORDER BY created_at',[project])).rows;
 assert.equal(rows.length,2);assert.equal(rows[0].sicherung.audit.agent_id,'sol-2');assert.equal(rows[1].sicherung.audit.entscheidung,'bestaetigt');
}
console.log('P10-T37 REST: HTTP und MCP mit realem Worker, flacher Ablehnung, Rollenbestätigung und demselben auditierten Job grün.');


}finally{
 globalThis.fetch=oldFetch;
 try{
  try{
   if(fixtureApp)await fixtureApp.close();
   if(fixtureProjects.length){
    for(const project of fixtureProjects)await clearDaemonHeartbeat(project,host,process.pid);
    const pool=(await import('../dist/db/client.js')).getPool();
    const{rows}=await pool.query('SELECT stream_id FROM shell_jobs WHERE project=ANY($1::text[]) AND stream_id IS NOT NULL',[fixtureProjects]);
    for(const row of rows)cleanup.trackStreamId(row.stream_id);
    await pool.query('DELETE FROM projects WHERE name=ANY($1::text[])',[fixtureProjects]);
   }
  }finally{await(await import('../dist/db/client.js')).closePool();}
 }finally{await cleanup.cleanup();cleanup.dispose();}
}
