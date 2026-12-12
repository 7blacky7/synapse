/**
 * P6-T27: lazy Ghost-Schatten, ausschließlich SELECT. Keine Persistenz/Embeddings.
 * Anfragegebundene CTEs lassen die bestehenden Filter und Referenzauflösungen intakt.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { Pool } from 'pg';
import { getPool, mitLesePool } from '../db/client.js';
import { getParserForFile } from '../parser/index.js';
import { getCodeIntelSchatten, type FileBatchOp, type FileBatchStatus } from './file-batch.js';
import * as ci from './code-intel.js';
import { lesePlanloseReservierungen } from './file-reservation-intents.js';
// P22-T314: Zeit-/Sperrgrenze, keine Parallel-Worker, Abbruch bei Client-Ende, verstaendliche PG-Fehler.
import { begrenzterPool, leseCodeIntelGrenzen, aktuellesAbbruchSignal, pgFehlerAntwort } from './code-intel-grenzen.js';
type Row = Record<string, unknown>;
type Plan = { id: string; project: string; ops: FileBatchOp[]; expected_hashes: Record<string,string>; status: FileBatchStatus };
type Datei = { file_path: string; content: string; deleted: boolean; neu: boolean; drift?: string };
type Schatten = { dateien: Datei[]; tabellen: Record<string,Row[]>; umleitung: Record<string,string>; definitionen: Record<string,string>; namen: string[]; symbolFinger: string; ms: number; bytes: number; befunde: unknown[] };
const cache = new Map<string,{ finger: string; bis: number; wert: Schatten; status: FileBatchStatus }>();
const MAX_CACHE_BYTES = 32 * 1024 * 1024;
let bauten = 0, treffer = 0;
export function schattenCacheStatistik() { return { eintraege: cache.size, bauten, treffer }; }
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const s = (args: Row, key: string): string | undefined => typeof args[key] === 'string' ? args[key] : undefined;
const n = (args: Row, key: string): number | undefined => typeof args[key] === 'number' ? args[key] : undefined;

async function indexSymbole(pool: Pool, project: string, namen: string[], pfade: string[]): Promise<Row[]> {
  return (await pool.query<Row>('SELECT id,file_path,name,symbol_type,is_exported,line_start,value,params FROM code_symbols WHERE project=$1 AND (name=ANY($2::text[]) OR file_path=ANY($3::text[])) ORDER BY id',[project,namen,pfade])).rows;
}

async function lade(plan: Plan, nach?: number): Promise<Schatten> {
  const key = JSON.stringify([plan.project,plan.id,nach ?? null]);
  const ops = nach === undefined ? plan.ops : plan.ops.slice(0,nach+1);
  const pfade = [...new Set(ops.flatMap(op=>[op.file_path,...(op.new_path?[op.new_path]:[])]))];
  const pool = getPool();
  const aktuell = (await pool.query('SELECT file_path,content_hash,ignored,deleted_at,parsed_at,updated_at,parser_version FROM code_files WHERE project=$1 AND file_path=ANY($2::text[]) ORDER BY file_path',[plan.project,pfade])).rows;
  const finger = hash(JSON.stringify([plan.status,ops,plan.expected_hashes,aktuell]));
  const jetzt = Date.now();
  for(const [k,v] of cache) if(v.bis<=jetzt) cache.delete(k);
  const alt = cache.get(key);
  if(alt?.finger===finger) {
    // Der Codegraph kann neue IDs erhalten, ohne dass Quelltext oder offene Ops sich ändern.
    const ziele=await indexSymbole(pool,plan.project,alt.wert.namen,pfade);
    if(hash(JSON.stringify(ziele))===alt.wert.symbolFinger) { treffer++; return alt.wert; }
  }
  cache.delete(key);
  const start = performance.now();
  const stand = await getCodeIntelSchatten({...plan,ops});
  const tabellen: Record<string,Row[]> = {code_files:[],code_symbols:[],code_references:[],code_statements:[],code_call_edges:[]};
  // P6-T29: content_hash wird schon beim Schreiben gesetzt, parsed_at erst nach dem Struktur-Parse.
  // Bereite Dateien gehen einzeln an den echten Index; neuere Inhalte verdrängen alte Commits.
  const geloescht=stand.dateien.filter(f=>f.deleted).map(f=>f.file_path);
  const restGraph=plan.status==='committed' && geloescht.length ? new Set((await pool.query(
    `SELECT file_path FROM code_symbols WHERE project=$1 AND file_path=ANY($2::text[])
     UNION SELECT file_path FROM code_statements WHERE project=$1 AND file_path=ANY($2::text[])
     UNION SELECT file_path FROM code_call_edges WHERE project=$1 AND file_path=ANY($2::text[])
     UNION SELECT file_path FROM code_references WHERE project=$1 AND file_path=ANY($2::text[])`,[plan.project,geloescht])).rows.map(r=>String(r.file_path))) : new Set<string>();
  const dateien = plan.status==='committed' ? stand.dateien.filter(f=>{
    const real=aktuell.find(r=>r.file_path===f.file_path);
    if(f.deleted) return restGraph.has(f.file_path);
    if(!real) return true;
    if(real.deleted_at || real.ignored || real.content_hash!==hash(f.content)) return false;
    const fertig=real.parsed_at && real.updated_at && new Date(real.parsed_at)>=new Date(real.updated_at) &&
      (!getParserForFile(f.file_path,f.content) || real.parser_version!==null);
    return !fertig;
  }) : stand.dateien;
  let nummer = -1;
  const parsen = new Map<string,ReturnType<NonNullable<ReturnType<typeof getParserForFile>>['parse']>>();
  for(const f of dateien) {
    if(f.deleted) continue;
    const parser = getParserForFile(f.file_path,f.content);
    let result;
    try { result = parser?.parse(f.content,f.file_path) ?? {symbols:[],references:[]}; }
    catch { throw new Error('Schatten-Parser fehlgeschlagen: ' + f.file_path); }
    parsen.set(f.file_path,result);
    tabellen.code_files.push({
      id:'ghost:'+plan.id+':'+f.file_path,project:plan.project,file_path:f.file_path,file_name:path.basename(f.file_path),
      file_type:path.extname(f.file_path).slice(1),content:f.content,content_hash:hash(f.content),file_size:Buffer.byteLength(f.content),
      ignored:aktuell.find(r=>r.file_path===f.file_path)?.ignored ?? false,chunk_count:0
    });
    result.symbols.forEach((sym,i)=>tabellen.code_symbols.push({...sym,id:'ghost:'+plan.id+':'+f.file_path+':'+i,
      project:plan.project,file_path:f.file_path,parent_symbol:null,value:sym.value ?? null,usage_count:0}));
    // Parser-local parent IDs follow the same name/containment convention as the real linker.
    for(const sym of tabellen.code_symbols.filter(r=>r.file_path===f.file_path)) {
      const local=result.symbols[Number(String(sym.id).split(':').at(-1))];
      if(local?.parent_id) sym.parent_symbol=tabellen.code_symbols.find(r=>r.file_path===f.file_path && r.name===local.parent_id)?.id ?? null;
    }
    const ids = new Map((result.statements??[]).map(st=>[st.temp_id,nummer--]));
    (result.statements??[]).forEach(st=>tabellen.code_statements.push({...st,id:ids.get(st.temp_id),project:plan.project,
      file_path:f.file_path,parent_statement_id:st.parent_temp_id?ids.get(st.parent_temp_id):null}));
    (result.callEdges??[]).forEach(call=>tabellen.code_call_edges.push({...call,id:nummer--,project:plan.project,file_path:f.file_path,
      statement_id:call.statement_temp_id?ids.get(call.statement_temp_id):null,target_symbol_id:null}));
  }
  const namen = [...new Set([...tabellen.code_symbols.map(r=>r.name),...[...parsen.values()].flatMap(r=>r.references.map(ref=>ref.symbol_name)),
    ...tabellen.code_call_edges.map(r=>r.callee_name)].filter((value): value is string => typeof value==='string'))];
  const echte = await indexSymbole(pool,plan.project,namen,pfade);
  const verdeckt = new Set(dateien.map(f=>f.file_path));
  const symbole = [...tabellen.code_symbols,...echte.filter(r=>!verdeckt.has(String(r.file_path)))];
  // Name/Pfad-Indizes verhindern wiederholte globale Symbol-Scans im kalten Schatten-Linker.
  const symboleJeName = new Map<string,Row[]>(), importsJeDatei = new Map<string,Row[]>();
  for(const sym of symbole) {
    const key=String(sym.name), liste=symboleJeName.get(key)??[];
    liste.push(sym);symboleJeName.set(key,liste);
  }
  for(const sym of tabellen.code_symbols.filter(r=>r.symbol_type==='import')) {
    const key=String(sym.file_path), liste=importsJeDatei.get(key)??[];
    liste.push(sym);importsJeDatei.set(key,liste);
  }
  const quellPfad = (file: string) => file.replace(/\.(?:[cm]?[jt]sx?|py)$/,'');
  const ziel = (name: string, file: string, feld=false): Row | undefined => {
    // Wie der echte Linker: Deklarationen vor Importen/Re-Exports; Mehrdeutigkeit bleibt NULL.
    const namensSymbole=symboleJeName.get(name)??[];
    const kandidaten = namensSymbole.filter(r=> r.symbol_type!=='string' &&
      r.symbol_type!=='import' && r.symbol_type!=='export' && (feld?r.symbol_type==='field':r.symbol_type!=='field'));
    const lokal = kandidaten.filter(r=>r.file_path===file);
    if(lokal.length) return lokal.length===1?lokal[0]:undefined;
    const exportiert = kandidaten.filter(r=>r.is_exported);
    const imports = (importsJeDatei.get(file)??[]).filter(r=>
      (r.name===name || (Array.isArray(r.params) && r.params.includes(name))));
    for(const imp of imports) {
      if(typeof imp.value!=='string' || !imp.value.startsWith('.')) continue;
      const quelle=quellPfad(path.posix.normalize(path.posix.join(path.posix.dirname(file),imp.value)));
      const besucht = new Set<string>();
      const folge = (modul: string): Row | undefined => {
        if(besucht.has(modul)) return undefined;
        besucht.add(modul);
        const imModul = (r: Row) => typeof r.file_path==='string' &&
          (quellPfad(r.file_path)===modul || quellPfad(r.file_path)===modul+'/index');
        const passend=exportiert.filter(imModul);
        if(passend.length) return passend.length===1?passend[0]:undefined;
        const weiter=namensSymbole.filter(r=>r.symbol_type==='export' && imModul(r));
        const ziele=weiter.flatMap(r=>{
          if(typeof r.value!=='string' || !r.value.startsWith('.')) return [];
          const def=folge(quellPfad(path.posix.normalize(path.posix.join(path.posix.dirname(String(r.file_path)),r.value))));
          return def?[def]:[];
        });
        const ids=new Set(ziele.map(r=>r.id));
        return ids.size===1?ziele[0]:undefined;
      };
      // Ein expliziter relativer Import darf nie auf ein gleichnamiges fremdes Modul fallen.
      return folge(quelle);
    }
    return exportiert.length===1?exportiert[0]:kandidaten.length===1?kandidaten[0]:undefined;
  };
  const umleitung: Record<string,string> = {};
  for(const altSym of echte.filter(r=>verdeckt.has(String(r.file_path)))) {
    const neu = tabellen.code_symbols.find(r=>r.file_path===altSym.file_path && r.name===altSym.name && r.symbol_type===altSym.symbol_type);
    if(neu) umleitung[String(altSym.id)]=String(neu.id);
  }
  const definitionsZiele = new Map<string,Set<string>>();
  for(const [file,result] of parsen) {
    result.references.forEach((ref,i)=>{
      const def = ziel(ref.symbol_name,file,ref.nur_feld);
      if(def && !ref.nur_feld) {
        const ids=definitionsZiele.get(ref.symbol_name)??new Set<string>();
        ids.add(String(def.id));definitionsZiele.set(ref.symbol_name,ids);
      }
      if(def) tabellen.code_references.push({id:'ghost:'+plan.id+':'+file+':ref:'+i,project:plan.project,file_path:file,
        symbol_id:def.id,line_number:ref.line_number,context:ref.context ?? null});
    });
  }
  for(const call of tabellen.code_call_edges) call.target_symbol_id=ziel(String(call.callee_name),String(call.file_path))?.id ?? null;
  const definitionen: Record<string,string> = {};
  for(const [name,ids] of definitionsZiele) if(ids.size===1) definitionen[name]=[...ids][0];
  const wert: Schatten = {dateien,tabellen,umleitung,definitionen,namen,symbolFinger:hash(JSON.stringify(echte)),ms:Math.round((performance.now()-start)*10)/10,bytes:0,befunde:stand.nicht_anwendbar};
  wert.bytes=Buffer.byteLength(JSON.stringify(wert));
  bauten++;
  if(wert.bytes<=MAX_CACHE_BYTES) {
    while(cache.size>=64 || [...cache.values()].reduce((sum,v)=>sum+v.wert.bytes,0)+wert.bytes>MAX_CACHE_BYTES) cache.delete(cache.keys().next().value!);
    cache.set(key,{finger,bis:jetzt+60_000,wert,status:plan.status});
  }
  return wert;
}

/**
 * P22-T316: Spalten der Ghost-Tabellen (Reihenfolge wie r.*), damit die Ghost-CTE ohne die Kennspalte _synapse_g nach aussen geht.
 * 60 s gepuffert (Migration zur Laufzeit), Lesefehler/unbekannte Tabelle -> null = bisherige CTE-Form.
 */
const GHOST_SPALTEN = new Map<string,{ bis: number; spalten: string[] }>();
async function ghostSpalten(pool: Pool, tabellen: string[]): Promise<Record<string,string[]> | null> {
  try {
    const fehlt=tabellen.filter(t=>!((GHOST_SPALTEN.get(t)?.bis ?? 0) > Date.now()));
    if(fehlt.length) {
      const r=await pool.query<{ tabelle: string; spalten: string[] }>(
        'SELECT t.tabelle, array_agg(a.attname::text ORDER BY a.attnum) AS spalten FROM unnest($1::text[]) AS t(tabelle)'
        +' JOIN pg_attribute a ON a.attrelid=to_regclass(t.tabelle) AND a.attnum>0 AND NOT a.attisdropped GROUP BY t.tabelle',[fehlt]);
      for(const z of r.rows) GHOST_SPALTEN.set(z.tabelle,{ bis: Date.now()+60_000, spalten: z.spalten });
    }
    const out: Record<string,string[]> = {};
    for(const t of tabellen) { const e=GHOST_SPALTEN.get(t); if(!e?.spalten.length) return null; out[t]=e.spalten; }
    return out;
  } catch {
    return null;
  }
}

/** Fixed service SQL only; user values remain bound parameters. */
function lesePool(pool: Pool, project: string, stand: Schatten): Pool {
  return new Proxy(pool,{
    get(target,key) {
      if(key==='connect') return ()=>{throw new Error('Ghost-Lesekontext erlaubt keine Transaktionen');};
      if(key!=='query') { const wert=Reflect.get(target,key); return typeof wert==='function'?wert.bind(target):wert; }
      const lauf = async (sql: string, werte: unknown[] = [], nochmal = true): Promise<unknown> => {
        if(typeof sql!=='string' || !/^\s*SELECT\b/i.test(sql)) throw new Error('Ghost-Lesekontext erlaubt nur SELECT');
        const benutzt=Object.keys(stand.tabellen).filter(table=>new RegExp('\\b'+table+'\\b').test(sql));
        if(!benutzt.length) return target.query(sql,werte);
        const spalten=await ghostSpalten(target,benutzt);
        const params=[...werte,project,stand.dateien.map(f=>f.file_path),JSON.stringify(stand.umleitung)];
        const p=werte.length+1, files=p+1, map=p+2;
        const ctes=[ '_synapse_ghost_context AS (SELECT $'+p+'::text AS project, $'+files+'::text[] AS files, $'+map+'::jsonb AS map)', ...benutzt.map(table=>{
          params.push(JSON.stringify(stand.tabellen[table]));
          const data=params.length;
          const where='r.project=$'+p+' AND NOT (r.file_path=ANY($'+files+'::text[]))';
          let real='SELECT r.* FROM '+table+' r WHERE '+where;
          // P22-T316: Bestandsfilter am Elternteil, gilt per Kennspalte _synapse_g=false nur fuer Bestandszeilen.
          let bestandFilter='u.project=$'+p+' AND NOT (u.file_path=ANY($'+files+'::text[]))', umgeleitet='';
          if((table==='code_references' || table==='code_call_edges') && Object.keys(stand.umleitung).length) {
            const col=table==='code_references'?'symbol_id':'target_symbol_id';
            const keys='ARRAY(SELECT jsonb_object_keys($'+map+'::jsonb))';
            bestandFilter+=' AND (u.'+col+' IS NULL OR NOT (u.'+col+'=ANY('+keys+')))';
            umgeleitet=" UNION ALL SELECT (jsonb_populate_record(NULL::"+table+",to_jsonb(r)||jsonb_build_object('"+col+"',$"+map+"::jsonb->>r."+col+"))).*, true FROM "+table+" r WHERE "+where+" AND r."+col+"=ANY("+keys+")";
            // Unveraenderte IDs bleiben nackte Spalten: JOINs nutzen ihre vorhandenen Indizes.
            // Nur betroffene Verweise werden umgeleitet, niemals der globale Bestand serialisiert.
            real+=' AND (r.'+col+' IS NULL OR NOT (r.'+col+'=ANY('+keys+')))'
              +" UNION ALL SELECT (jsonb_populate_record(NULL::"+table+",to_jsonb(r)||jsonb_build_object('"+col+"',$"+map+"::jsonb->>r."+col+"))).* FROM "+table+" r WHERE "+where+" AND r."+col+"=ANY("+keys+")";
          }
          const virt=table==='code_files'
            ? "SELECT (jsonb_populate_record(NULL::code_files,j||jsonb_build_object('tsv',to_tsvector('english',j->>'content'),'tsv_zerlegt',to_tsvector('simple',regexp_replace(j->>'content','[^A-Za-z0-9]+',' ','g'))))).* FROM jsonb_array_elements($"+data+"::jsonb) j"
            : "SELECT * FROM jsonb_populate_recordset(NULL::"+table+",$"+data+"::jsonb)";
          // P22-T316 (Messung bff52856: mit Ghost ~46x teurer, Parallel Hash ueber alle code_references/code_symbols des Projekts):
          // PG flacht eine UNION ALL nur zur Append-Relation, wenn der Zweig KEIN WHERE hat (is_safe_append_member); nur dann
          // landen Join-Bedingungen (cr.symbol_id = cs.id, parent.id = cs.parent_symbol) als Index-Scan je Zeile im Bestand.
          // Darum: Bestand als nackte Tabelle, Filter am Elternteil (Kennspalte -> fuer Ghost-Zeilen konstant wahr, fuer den Bestand
          // genau der alte Filter), virtueller Zweig als Subquery (OFFSET 0), damit Append parametrisierbar bleibt.
          const liste=spalten?.[table];
          if(liste) return '_synapse_ghost_'+table+' AS NOT MATERIALIZED (SELECT '+liste.map(c=>'u."'+c.replace(/"/g,'""')+'"').join(',')
            +' FROM (SELECT r.*, false AS _synapse_g FROM '+table+' r'+umgeleitet+' UNION ALL SELECT v.*, true FROM ('+virt+' OFFSET 0) v) u'
            +' WHERE u._synapse_g OR ('+bestandFilter+'))';
          return '_synapse_ghost_'+table+' AS NOT MATERIALIZED ('+real+' UNION ALL '+virt+')';
        })];
        // Nur im Schatten: die Definitionsabfrage darf keinen Import/Re-Export vorziehen.
        const defOrder="CASE WHEN symbol_type = 'string' THEN 2 WHEN symbol_type = 'field' THEN 1 ELSE 0 END";
        const bevorzugt=stand.definitionen[String(werte[1])];
        const prioritaet=sql.includes(defOrder) && bevorzugt
          ? (params.push(bevorzugt),"CASE WHEN id=$"+params.length+"::text THEN 0 ELSE 1 END, ") : '';
        const definitionSort=sql.replace(defOrder,()=>prioritaet+
          "CASE WHEN symbol_type IN ('import','export') THEN 2 WHEN symbol_type = 'string' THEN 3 WHEN symbol_type = 'field' THEN 1 ELSE 0 END");
        const rewritten=definitionSort.replace(/\b(code_files|code_symbols|code_references|code_statements|code_call_edges)\b/g,table=>'_synapse_ghost_'+table);
        try {
          return await target.query('WITH '+ctes.join(',')+' '+rewritten,params);
        } catch(err) {
          // P22-T316 Gegenpruefung (claude-eiche): gepufferte Spaltenliste veraltet (Spalte zur Laufzeit entfernt/umbenannt -> 42703).
          // Puffer der benutzten Tabellen sofort verwerfen und EINMAL frisch wiederholen, statt bis zu 60 s Fehler zu liefern.
          if(nochmal && spalten && (err as { code?: string })?.code==='42703') {
            for(const t of benutzt) GHOST_SPALTEN.delete(t);
            return lauf(sql,werte,false);
          }
          throw err;
        }
      };
      return lauf;
    }
  });
}

function markiere(value: unknown, planId: string, pfade: Set<string>): unknown {
  if(Array.isArray(value)) return value.map(v=>markiere(v,planId,pfade));
  if(value && typeof value==='object') {
    const out: Row=Object.fromEntries(Object.entries(value).map(([key,v])=>[key,markiere(v,planId,pfade)]));
    const file = (value as Row).file_path;
    if(typeof file==='string' && pfade.has(file)) {out.schatten=true;out.plan_id=planId;}
    return out;
  }
  return value;
}
async function ghostTree(project: string, args: Row, stand: Schatten, planId: string): Promise<Row> {
  const tree=await ci.getProjectTree(project,args);
  if(args.show_ghosts===false) return {success:true,tree,project};
  const echte=(await getPool().query('SELECT file_path FROM code_files WHERE project=$1 AND NOT ignored',[project])).rows.map(r=>r.file_path as string);
  const dirs=new Set(echte.flatMap(file=>{const out:string[]=[];let dir=path.posix.dirname(file);while(dir!=='.'){out.push(dir);dir=path.posix.dirname(dir);}return out;}));
  const base=(s(args,'path')??s(args,'file_path')??'').replace(/\/$/,'');
  const selected=stand.dateien.filter(f=>(!f.deleted || echte.includes(f.file_path)) && f.file_path.includes(base) &&
    (!args.file_type || path.extname(f.file_path).slice(1)===args.file_type) &&
    !stand.tabellen.code_files.find(r=>r.file_path===f.file_path)?.ignored);
  const zeilen:string[]=[], seen=new Set<string>();
  for(const f of selected.sort((a,b)=>a.file_path.localeCompare(b.file_path))) {
    const teile=f.file_path.split('/'), folder=teile.slice(0,-1).join('/');
    if(args.recursive===false && folder!==base) continue;
    const relative=(base && folder.startsWith(base)?folder.slice(base.length).replace(/^\//,''):folder);
    if(typeof args.depth==='number' && (relative?relative.split('/').length:0)>args.depth) continue;
    for(let i=1;i<teile.length;i++){
      const dir=teile.slice(0,i).join('/');
      if(!seen.has(dir)){seen.add(dir);zeilen.push('  '.repeat(i-1)+(dirs.has(dir)?'':'[g] ')+dir+'/ (plan '+planId+')');}
    }
    zeilen.push('  '.repeat(teile.length-1)+(echte.includes(f.file_path)?'[g~] ':'[g] ')+path.posix.basename(f.file_path)+' (plan '+planId+(f.deleted?', geloescht':'')+')');
  }
  return {success:true,tree:tree+(zeilen.length?'\nGhost-Schatten (Index-Zählwerte oben unverändert):\n'+zeilen.join('\n'):''),project};
}
async function abfrage(action: string, args: Row): Promise<Row> {
  const project=String(args.project);
  switch(action){
    case 'functions': {const functions=await ci.getFunctions(project,s(args,'file_path'),s(args,'name'),args.exported_only===true,n(args,'limit'));return {success:true,functions,count:functions.length,project};}
    case 'symbols': {const symbols=await ci.getSymbols(project,String(args.symbol_type),s(args,'file_path'),s(args,'name'),n(args,'limit')??100,s(args,'value_contains'));return {success:true,symbols,count:symbols.length,symbol_type:args.symbol_type,project};}
    case 'references': return {success:true,...await ci.getReferences(project,String(args.name),args.include_name_matches===true,n(args,'limit')??200),project};
    case 'file': {const f=await ci.getFileContent(project,s(args,'file_path')??s(args,'path')??'',{from:n(args,'from_line'),to:n(args,'to_line'),truncate_long_lines:n(args,'truncate_long_lines')});return f?{success:true,...f,project}:{success:false,message:'Datei im Schatten nicht gefunden',project};}
    case 'statements': {const statements=await ci.getStatements(project,s(args,'file_path'),s(args,'scope'),args.top_level_only===true,n(args,'limit'));return {success:true,statements,count:statements.length,project};}
    case 'calls': {const r=await ci.getCallEdges(project,s(args,'file_path'),s(args,'callee')??s(args,'name'),n(args,'limit')??200);return {success:true,...r,count:r.calls.length,project};}
    case 'search': {const results=await ci.fullTextSearchCode(project,String(args.query),s(args,'file_type'),n(args,'limit')??20,s(args,'file_path'),{match_limit:n(args,'match_limit'),match_skip:n(args,'match_skip')});return {success:true,results,count:results.length,mode:'fulltext',project};}
    default: return {success:false,error:'Schatten wird für diese Action nicht unterstützt',project};
  }
}
/** P6-T29: nur noch nicht geparste Dateien bereits geschlossener Commits, keine offenen Pläne. */
async function commitUebergaben(project: string): Promise<Array<{plan: Plan; stand: Schatten}>> {
  const plans=(await getPool().query(
    `SELECT p.id::text,p.project,p.ops,p.expected_hashes,p.status FROM file_batch_plans p
     WHERE p.project=$1 AND p.status='committed' AND p.committed_at IS NOT NULL
       AND EXISTS (SELECT 1 FROM code_files f WHERE f.project=p.project AND f.updated_at<=p.committed_at AND NOT f.ignored
         AND p.expected_hashes ? f.file_path
         AND ((f.deleted_at IS NULL AND (f.parsed_at IS NULL OR f.parsed_at<f.updated_at)) OR
          (f.deleted_at IS NOT NULL AND (EXISTS (SELECT 1 FROM code_symbols x WHERE x.project=f.project AND x.file_path=f.file_path)
            OR EXISTS (SELECT 1 FROM code_statements x WHERE x.project=f.project AND x.file_path=f.file_path)
            OR EXISTS (SELECT 1 FROM code_call_edges x WHERE x.project=f.project AND x.file_path=f.file_path)
            OR EXISTS (SELECT 1 FROM code_references x WHERE x.project=f.project AND x.file_path=f.file_path)))))
     ORDER BY p.committed_at,p.id`,[project])).rows as Plan[];
  const kandidaten=new Set(plans.map(p=>p.id));
  for(const [key,v] of cache) {
    const [proj,id]=JSON.parse(key);
    if(proj===project && v.status==='committed' && !kandidaten.has(id)) cache.delete(key);
  }
  const out:Array<{plan:Plan;stand:Schatten}>=[];
  for(const plan of plans) {
    const stand=await lade(plan);
    if(stand.dateien.length) out.push({plan,stand});
    else cache.delete(JSON.stringify([project,plan.id,null]));
  }
  return out;
}
async function standardMitUebergabe(project: string, bestand: ()=>Promise<Row>): Promise<Row> {
  const pending=await commitUebergaben(project);
  if(!pending.length) return bestand();
  const letzte=new Map<string,string>();
  for(const {plan,stand}of pending) for(const f of stand.dateien) letzte.set(f.file_path,plan.id);
  const merged:Schatten={dateien:[],tabellen:{code_files:[],code_symbols:[],code_references:[],code_statements:[],code_call_edges:[]},
    umleitung:{},definitionen:{},namen:[],symbolFinger:'',ms:0,bytes:0,befunde:[]};
  for(const {plan,stand}of pending) {
    const pfade=new Set(stand.dateien.filter(f=>letzte.get(f.file_path)===plan.id).map(f=>f.file_path));
    merged.dateien.push(...stand.dateien.filter(f=>pfade.has(f.file_path)));
    for(const table of Object.keys(merged.tabellen)) merged.tabellen[table].push(...stand.tabellen[table].filter(r=>pfade.has(String(r.file_path))));
    Object.assign(merged.umleitung,stand.umleitung);Object.assign(merged.definitionen,stand.definitionen);
  }
  let antwort=await mitLesePool(lesePool(getPool(),project,merged),bestand);
  for(const {plan,stand}of pending) antwort=markiere(antwort,plan.id,new Set(stand.dateien.filter(f=>letzte.get(f.file_path)===plan.id).map(f=>f.file_path))) as Row;
  return {...antwort,index_folgt:pending.map(({plan,stand})=>({plan_id:plan.id,status:'committet, Index folgt',dateien:stand.dateien.map(f=>f.file_path)}))};
}
/** P22-T321: Planauswahl fuer schatten:'alle' - offene Plaene und committete mit faelliger Datei (Bedingung wie commitUebergaben). */
const SCHATTEN_ALLE_PLAENE_SQL=`WITH faellig AS MATERIALIZED (
  SELECT f.file_path,f.updated_at FROM code_files f WHERE f.project=$1 AND NOT f.ignored AND (
    (f.deleted_at IS NULL AND (f.parsed_at IS NULL OR f.parsed_at<f.updated_at)) OR
    (f.deleted_at IS NOT NULL AND (EXISTS (SELECT 1 FROM code_symbols x WHERE x.project=f.project AND x.file_path=f.file_path)
      OR EXISTS (SELECT 1 FROM code_statements x WHERE x.project=f.project AND x.file_path=f.file_path)
      OR EXISTS (SELECT 1 FROM code_call_edges x WHERE x.project=f.project AND x.file_path=f.file_path)
      OR EXISTS (SELECT 1 FROM code_references x WHERE x.project=f.project AND x.file_path=f.file_path)))))
 SELECT p.id::text AS id,p.project,p.ops,p.expected_hashes,p.status FROM file_batch_plans p
 WHERE p.project=$1 AND (p.status='open' OR (p.status='committed' AND p.committed_at IS NOT NULL
   AND EXISTS (SELECT 1 FROM faellig f WHERE f.updated_at<=p.committed_at AND p.expected_hashes ? f.file_path)))
 ORDER BY 1`;
const GHOST_KOPF='\nGhost-Schatten (Index-Zählwerte oben unverändert):\n';
/** P6-T44: Bezug einer schatten:'alle'-Anfrage. vergleich = Plan nur ausgeben, wenn sein Ergebnis vom Bestand abweicht. */
type Bezug={text:string;trifft:(pfad:string)=>boolean;vergleich:boolean};
/** Alle Pfade, die ein Plan liest oder schreibt (Op-Pfade, Ziele, Basis-Hashes). */
function planPfade(plan: Plan): string[] {
  const pfade=[...(Array.isArray(plan.ops)?plan.ops:[]).flatMap(op=>[op.file_path,op.new_path]),...Object.keys(plan.expected_hashes??{})];
  return [...new Set(pfade.filter((p): p is string=>typeof p==='string' && p.length>0))];
}
const regexText=(text: string)=>text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
/** Dieselbe LIKE-Semantik wie code-intel.ts ('%'+file_path+'%', Backslash maskiert) als RegExp. */
function likeMuster(muster: string): RegExp {
  let re='';
  for(let i=0;i<muster.length;i++){
    const c=muster[i];
    if(c==='\\' && i+1<muster.length) re+=regexText(muster[++i]);
    else if(c==='%') re+='[\\s\\S]*';
    else if(c==='_') re+='[\\s\\S]';
    else re+=regexText(c);
  }
  return new RegExp('^'+re+'$');
}
function schattenBezug(action: string, args: Row): Bezug {
  if(action==='tree') {
    const base=(s(args,'path')??s(args,'file_path')??'').replace(/\/$/,'');
    return {text:base||'das Projekt',trifft:p=>p.includes(base),vergleich:false};
  }
  if(action==='file') {
    const fp=s(args,'file_path')??s(args,'path')??'';
    return {text:fp,trifft:p=>p===fp||p.endsWith('/'+fp),vergleich:false};
  }
  const fp=action==='references'?undefined:s(args,'file_path');
  if(fp) { const re=likeMuster('%'+fp+'%'); return {text:fp,trifft:p=>re.test(p),vergleich:action==='search'}; }
  return {text:'',trifft:()=>true,vergleich:true};
}
function ergebnisPfade(value: unknown, out=new Set<string>()): Set<string> {
  if(Array.isArray(value)) value.forEach(v=>ergebnisPfade(v,out));
  else if(value && typeof value==='object') for(const [key,v] of Object.entries(value)) {
    if(key==='file_path' && typeof v==='string') out.add(v); else ergebnisPfade(v,out);
  }
  return out;
}
function ohneBezugHinweis(anzahl: number, bezug: Bezug): string {
  return anzahl+' '+(anzahl===1?'offener Plan':'offene Pläne')+(bezug.text?' ohne Bezug zu '+bezug.text:' ohne Einfluss auf dieses Ergebnis')+
    ' (weggelassen; einzeln ansehen mit schatten:<plan_id>).';
}
function keinBezugHinweis(bezug: Bezug): string {
  return (bezug.text?'Kein offener Plan berührt '+bezug.text:'Kein offener Plan verändert dieses Ergebnis')+'; Bestandsantwort ohne Schatten.';
}
/** Ohne Schalter unveränderte Antwort; ausschließlich ausstehende Commits überbrücken den Parse-Lag. */

/**
 * P22-T314 (Ursache thought 236ac889): JEDE code_intel-Abfrage dieses Aufrufs - Bestand, Commit-Uebergabe (index_folgt) und
 * Ghost-Schatten - laeuft ueber begrenzterPool (SET LOCAL statement_timeout/lock_timeout, max_parallel_workers_per_gather=0,
 * pg_cancel_backend beim Abbruch der Anfrage). PG-Fehler 57014/55P03/53100/53200 -> verstaendliche, wiederholbare Antwort.
 */
export async function mitCodeIntelSchatten(action: string,args: Row,bestand: ()=>Promise<Row>): Promise<Row> {
  const grenzen = await leseCodeIntelGrenzen();
  try {
    return await mitLesePool(begrenzterPool(getPool(),grenzen,aktuellesAbbruchSignal()),()=>mitCodeIntelSchattenOhneGrenzen(action,args,bestand,grenzen.schatten_zeiten_ab_ms ?? 1000));
  } catch (err) {
    const pg = pgFehlerAntwort(err,grenzen);
    if (pg) return {...pg,...(typeof args.project==='string'?{project:args.project}:{})};
    throw err;
  }
}

/**
 * P22-T321 (Bericht 899e15dd: schatten:'alle' 7-11 s): Zeit je Stufe. plaene_ms (Planauswahl), ghost_ms (lade), abfrage_ms (Ghost-Lesepool),
 * basis_ms (Bestand/Vergleich), typen_ms, reservierungen_ms, gesamt_ms, rest_ms (Antwortbau und Uebriges). In der Antwort als
 * schatten_zeiten nur bei Schatten-Aufrufen ab Einstellwert code_intel_schatten_zeiten_ab_ms (runtime_ueberwachung, Standard 1000 ms,
 * Lesestelle leseCodeIntelGrenzen; Env SYNAPSE_SCHATTEN_ZEITEN_AB_MS nur Rueckfall; Goldens schneller Aufrufe bleiben bytegleich),
 * dann zusaetzlich eine Logzeile.
 */
const zeit=(z: Record<string,number>,k: string,t: number)=>{ z[k]=Math.round(((z[k]??0)+performance.now()-t)*10)/10; };
async function mitCodeIntelSchattenOhneGrenzen(action: string,args: Row,bestand: ()=>Promise<Row>,ab=1000): Promise<Row> {
  const zeiten: Record<string,number> = {}, t0=performance.now();
  const antwort=await schattenOhneGrenzenInnen(action,args,bestand,zeiten);
  zeit(zeiten,'gesamt_ms',t0);
  const schatten=args.schatten!==undefined || (action==='tree' && args.show_ghosts===true);
  if(!schatten || !(zeiten.gesamt_ms>=(Number.isFinite(ab)?ab:1000)) || !antwort || typeof antwort!=='object' || Array.isArray(antwort)) return antwort;
  const teile=['plaene_ms','ghost_ms','abfrage_ms','basis_ms','typen_ms','reservierungen_ms'].reduce((a,k)=>a+(zeiten[k]??0),0);
  zeiten.rest_ms=Math.max(0,Math.round((zeiten.gesamt_ms-teile)*10)/10);
  console.info('[code-intel] schatten_zeiten '+JSON.stringify({action,schatten:args.schatten??null,project:args.project,...zeiten}));
  return {...antwort,schatten_zeiten:zeiten};
}
async function schattenOhneGrenzenInnen(action: string,args: Row,bestand: ()=>Promise<Row>,zeiten: Record<string,number>): Promise<Row> {
  const basisAntwort = await mitCodeIntelSchattenKern(action,args,bestand,zeiten);
  let antwort = basisAntwort;
  if (args.typen === true || (args.schatten !== undefined && args.typen !== false)) {
    try {
      const tT=performance.now();
      antwort = await (await import('./code-intel-typen.js')).ergaenzeTypbefunde(action,args,basisAntwort);
      zeit(zeiten,'typen_ms',tT);
    } catch (err) {
      // Zusätzliche Prüfung darf eine erfolgreiche Code-Intel-Leseantwort nie in einen Fehler verwandeln.
      console.error('[code-intel] Typprüfung nicht verfügbar:', (err as Error).message);
      const file = typeof args.file_path === 'string' ? args.file_path : '';
      if (/\.(?:ts|tsx|mts|cts)$/.test(file)) antwort = {...basisAntwort,
        typbefunde:{status:'nicht_verfuegbar',pruefstand:'ungeprueft',vollstaendig:false,fehlende_module:[],hinweis:'Typprüfung nicht verfügbar. Der Schattenstand gilt als ungeprüft.'}};
    }
  }
  const project = s(args,'project');
  // Standardantworten und ungültige Optionen bleiben unverändert.
  if(!project || !['file','functions','symbols','tree'].includes(action) ||
    (args.schatten===undefined && !(action==='tree' && args.show_ghosts===true)) ||
    args.semantic===true ||
    (args.schatten!==undefined && (typeof args.schatten!=='string' ||
      (args.schatten!=='alle' && !/^\d+$/.test(args.schatten))))) return antwort;
  const bezug = schattenBezug(action,args);
  const tR=performance.now();
  const reservierungen = (await lesePlanloseReservierungen(project)).filter(r => {
    if(!bezug.trifft(r.file_path)) return false;
    if(args.file_type && path.extname(r.file_path).slice(1)!==args.file_type) return false;
    if(action==='tree') {
      const base=(s(args,'path')??s(args,'file_path')??'').replace(/\/$/,'');
      const folder=path.posix.dirname(r.file_path);
      if(args.recursive===false && folder!==base && !(base==='' && folder==='.')) return false;
      const relative=base && folder.startsWith(base)?folder.slice(base.length).replace(/^\//,''):folder;
      if(typeof args.depth==='number' && (relative && relative!=='.'?relative.split('/').length:0)>args.depth) return false;
    }
    return true;
  });
  zeit(zeiten,'reservierungen_ms',tR);
  if(!reservierungen.length) return antwort;
  return {...antwort, reservierungen,
    ...(action==='tree' ? {tree:String(antwort.tree??'')+
      '\nReservierungen ohne Plan (Absicht; keine Schreibsperre):\n'+
      reservierungen.map(r=>'  [r] '+r.file_path+' — '+r.reserviert_von+
        ', Task '+(r.task_id??'unbekannt')+', seit '+r.seit+', bis '+r.expires_at).join('\n')} : {})};
}
async function mitCodeIntelSchattenKern(action: string,args: Row,bestand: ()=>Promise<Row>,zeiten: Record<string,number> = {}): Promise<Row> {
  if(args.schatten===undefined && !(action==='tree' && args.show_ghosts===true)) {
    const project=s(args,'project');
    return project && args.semantic!==true && ['tree','functions','symbols','references','search','file','statements','calls'].includes(action)
      ? standardMitUebergabe(project,bestand) : bestand();
  }
  const project=s(args,'project');
  if(!project) return {success:false,error:'project ist erforderlich'};
  if(args.semantic===true || action==='search_batch') return {success:false,error:'Keine semantische Suche auf Ghost-Schatten',project};
  if(!['tree','functions','symbols','references','search','file','statements','calls'].includes(action)) return {success:false,error:'Schatten wird für diese Action nicht unterstützt',project};
  const benoetigt = action==='references'?'name':action==='symbols'?'symbol_type':action==='search'?'query':action==='file'?'file_path':undefined;
  if(benoetigt && !(s(args,benoetigt) || (action==='file' && s(args,'path')))) return {success:false,error:'Parameter '+benoetigt+' ist erforderlich',project};
  if(args.stand_nach_op!==undefined && (typeof args.stand_nach_op!=='number'||!Number.isInteger(args.stand_nach_op)||args.stand_nach_op<0)) return {success:false,error:'stand_nach_op muss ein nichtnegativer Op-Index sein',project};
  const auswahl=args.schatten??'alle';
  if(typeof auswahl!=='string' || (auswahl!=='alle'&&!/^\d+$/.test(auswahl))) return {success:false,error:'schatten muss plan_id oder alle sein',project};
  const pool=getPool();
  // P22-T321 (Messung Prod 08.11.2026): die alte Einzelabfrage brauchte in PG 6,8-7,8 s (OR-Verkettung ueber $2 verhindert den
  // Semi-Join: je committetem Plan ein Lauf ueber alle code_files) und zaehlte mit 'OR parser_version IS NULL' jeden committeten
  // Plan mit JSON/MD-Dateien (ohne Struktur-Parser nie gesetzt) als offen -> '76 offene Plaene', obwohl 0 offen waren.
  // Jetzt: gezielte plan_id unveraendert; 'alle' = offene Plaene + committete mit wirklich faelliger Datei (wie commitUebergaben,
  // P22-T314), faellige Dateien einmal vorab (CTE), 0,17 s.
  const tP=performance.now();
  const plans=(auswahl==='alle'
    ? await pool.query(SCHATTEN_ALLE_PLAENE_SQL,[project])
    : await pool.query("SELECT id::text,project,ops,expected_hashes,status FROM file_batch_plans WHERE project=$1 AND id::text=$2 AND (status='open' OR (status='committed' AND committed_at IS NOT NULL)) ORDER BY id",[project,auswahl])).rows as Plan[];
  zeit(zeiten,'plaene_ms',tP);
  const offene=new Set(plans.map(p=>p.id));
  for(const key of cache.keys()) {
    const [proj,id]=JSON.parse(key);
    if(proj===project && (auswahl==='alle'||id===auswahl) && !offene.has(id)) cache.delete(key);
  }
  if(!plans.length) {
    if(auswahl!=='alle') return {success:false,error:'Offener Plan in diesem Projekt nicht gefunden',project};
    const bezug=schattenBezug(action,args);
    const tB=performance.now();
    const antwort=await bestand();
    zeit(zeiten,'basis_ms',tB);
    return antwort==null || (typeof antwort==='object' && !Array.isArray(antwort))
      ? {...(antwort??{}),schatten_hinweis:keinBezugHinweis(bezug)}
      : antwort;
  }
  // P6-T44: bei 'alle' nur Pläne mit Bezug zur Anfrage; gezielte plan_id bleibt unverändert.
  const bezug=auswahl==='alle'?schattenBezug(action,args):undefined;
  const kandidaten=bezug?plans.filter(p=>planPfade(p).some(bezug.trifft)):plans;
  let ohneBezug=plans.length-kandidaten.length;
  let basis: string | undefined;
  const antworten: Row[]=[];
  for(const plan of kandidaten){
    if(typeof args.stand_nach_op==='number' && args.stand_nach_op>=plan.ops.length) return {success:false,error:'stand_nach_op liegt außerhalb des Plans',project};
    try {
      const tG=performance.now();
      const stand=await lade(plan,n(args,'stand_nach_op'));
      zeit(zeiten,'ghost_ms',tG);
      if(plan.status==='committed' && !stand.dateien.length) {
        cache.delete(JSON.stringify([project,plan.id,n(args,'stand_nach_op')??null]));
        if(auswahl!=='alle') return bestand();
        continue;
      }
      const tA=performance.now();
      const antwort=action==='tree'?await ghostTree(project,args,stand,plan.id):
        await mitLesePool(lesePool(pool,project,stand),()=>abfrage(action,args));
      zeit(zeiten,'abfrage_ms',tA);
      if(bezug) {
        if(action==='tree' && !String(antwort.tree).includes(GHOST_KOPF)) { ohneBezug++; continue; }
        if(bezug.vergleich) {
          const tV=performance.now();
          basis??=JSON.stringify(await abfrage(action,args));
          zeit(zeiten,'basis_ms',tV);
          if(JSON.stringify(antwort)===basis) { ohneBezug++; continue; }
        }
      }
      const imErgebnis=bezug?.vergleich?ergebnisPfade(antwort):undefined;
      const drift=stand.dateien.filter(f=>f.drift && (!bezug || (bezug.trifft(f.file_path) && (!imErgebnis || imErgebnis.has(f.file_path)))));
      antworten.push({...markiere(antwort,plan.id,new Set(stand.dateien.map(f=>f.file_path))) as Row,plan_id:plan.id,
        ...(stand.befunde.length?{nicht_anwendbar:stand.befunde}:{}),
        ...(drift.length?{drift:drift.map(f=>({file_path:f.file_path,hinweis:f.drift}))}:{}),
        schatten_parse_ms:stand.ms,...(plan.status==='committed'?{status:'committet, Index folgt'}:{})});
    } catch (err) {
      // P22-T314: Zeitlimit/Sperre/Speicher verstaendlich und wiederholbar statt allgemeinem Fehler.
      const pg=pgFehlerAntwort(err);
      if(pg) return {...pg,plan_id:plan.id,project};
      return {success:false,error:'Ghost-Schatten konnte nicht untersucht werden',plan_id:plan.id,project};
    }
  }
  if(auswahl!=='alle') return antworten[0];
  const ohne=bezug && ohneBezug>0 ? {ohne_bezug:ohneBezug,ohne_bezug_hinweis:ohneBezugHinweis(ohneBezug,bezug)} : {};
  if(!antworten.length) {
    const tB=performance.now();
    const antwort=await bestand();
    zeit(zeiten,'basis_ms',tB);
    return bezug && (antwort==null || (typeof antwort==='object' && !Array.isArray(antwort)))
      ? {...(antwort??{}),schatten_hinweis:keinBezugHinweis(bezug),...ohne} : antwort;
  }
  if(action==='tree') {
    const basis=await ci.getProjectTree(project,args);
    const extras=antworten.map(r=>String(r.tree).split('\nGhost-Schatten (Index-Zählwerte oben unverändert):\n')[1]).filter(Boolean);
    return {success:true,project,tree:basis+(extras.length?'\nGhost-Schatten (Index-Zählwerte oben unverändert):\n'+extras.join('\n'):''),plaene:antworten.map(r=>r.plan_id),...ohne};
  }
  return {success:true,project,staende:antworten,hinweis:'Jeder offene Plan ist ein eigener Schatten; überlappende Pläne werden nicht zu einem erfundenen Stand vermischt.',...ohne};
}
