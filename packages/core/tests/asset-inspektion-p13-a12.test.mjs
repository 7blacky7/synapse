/** A12 Alt-Golden: eigenes Schema/Projekt p13_a12 ausschließlich in synapse_test. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {oeffneGeschuetzteShellTestDb} from '../dist/services/test-db-laufzeit-schutz.js';
import {join,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const capture=process.argv.includes('--capture');
const dist=process.env.A12_DIST??join(dirname(fileURLToPath(import.meta.url)),'..','dist');
if(capture)assert.equal(dist,'/tmp/synapse-basis-7cd5ddb/packages/core/dist','Golden nur aus unverändertem Livebasis-Commit');
const {mitLesePool,closePool}=await import(pathToFileURL(join(dist,'db/client.js')).href);
const ai=await import(pathToFileURL(join(dist,'services/asset-intel-abfragen.js')).href);
const db = await oeffneGeschuetzteShellTestDb();
const schema='p13_a12_'+process.pid;
const project='p13_a12';
const pool={query:db.query,connect:async()=>({query:db.query,release(){}})};
try{
  await db.query('CREATE SCHEMA '+schema);
  await db.query('SET search_path TO '+schema+', public');
  for(const t of ['code_files','asset_files','asset_objects','asset_references'])
    await db.query('CREATE TABLE '+t+' (LIKE public.'+t+' INCLUDING DEFAULTS INCLUDING INDEXES)');
  await db.query(`INSERT INTO asset_files(id,project,file_path,file_name,extension,asset_type,format,status,inspector,parser_version,file_size,metadata,n_objects,n_references,extracted_at,created_at,updated_at) VALUES
    (101,$1,'assets/model.glb','model.glb','glb','model3d','glb','ok','fixture',1,100,'{"width":64}',1,2,'2026-01-01Z','2026-01-01Z','2026-01-01Z'),
    (102,$1,'assets/image.png','image.png','png','image','png','ok','fixture',1,64,'{"width":64}',0,0,'2026-01-01Z','2026-01-01Z','2026-01-01Z')`,[project]);
  await db.query(`INSERT INTO asset_objects(id,asset_id,project,ordnung,kind,name,data) VALUES(201,101,$1,0,'mesh','A12Mesh','{"triangles":12}')`,[project]);
  await db.query(`INSERT INTO asset_references(id,asset_id,project,ordnung,kind,target,ziel_pfad,aufloesung,inspektor_resolved) VALUES
    (301,101,$1,0,'texture','image.png','assets/image.png','datei',true),
    (302,101,$1,1,'texture','missing.png','assets/missing.png','fehlt',false)`,[project]);
  const actual=await mitLesePool(pool,async()=>({
    inspect:await ai.inspiziereAusDb(project,'assets/model.glb'),
    objects:await ai.holeObjekte(project,{object_type:'mesh'}),
    references:await ai.holeVerweise(project,'assets/model.glb'),
    missing:await ai.holeFehlende(project,{})
  }));
  const bytes=JSON.stringify(actual,null,2)+'\n';
  assert.equal(actual.inspect.objekte[0].name,'A12Mesh');
  assert.ok(bytes.includes('missing.png'));
  if(process.argv.includes('--capture'))console.log('A12_GOLDEN='+JSON.stringify(bytes));
  else assert.equal(bytes,readFileSync(new URL('./fixtures/asset-inspektion-p13-a12.golden.json',import.meta.url),'utf8'),'Alt-Ausgabe bytegleich');
  console.log('A12: vier Alt-Lesewege mit unveränderten Inhalten.');
}finally{
  await db.query('SET search_path TO public');
  await db.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');
  await db.end();await closePool();
}
