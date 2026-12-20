/** Chromium-Vorschau für den echten Modell-Chip mit ausschließlich lokalen Fixture-Daten. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { screenshotAblage } from '../../../scripts/lib/ui-screenshots.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const requireUi = createRequire(new URL('../../web-ui/package.json', import.meta.url));

const warten = ms => new Promise(resolve => setTimeout(resolve,ms));

async function chromeVerbinden(profil, fetcher) {
  const aktivDatei = join(profil,'DevToolsActivePort');
  const bis = Date.now()+12_000;
  let port;
  while (Date.now()<bis && !port) {
    port = (await readFile(aktivDatei,'utf8').catch(()=> '')).split('\n')[0];
    if (!port) await warten(100);
  }
  assert.match(port ?? '',/^\d+$/,'Lokales Chromium meldet keinen DevTools-Port');
  const response = await fetcher('http://127.0.0.1:' + port + '/json/list',{signal:AbortSignal.timeout(8_000)});
  assert.ok(response.ok,'Lokales Chromium listet seine Startseite nicht');
  const targets = await response.json();
  const url = new URL(targets.find(t=>t.type==='page')?.webSocketDebuggerUrl ?? '');
  assert.equal(url.hostname,'127.0.0.1');
  assert.equal(url.port,port);
  const ws = new WebSocket(url);
  await new Promise((resolve,reject) => {
    const frist = setTimeout(()=>reject(new Error('Verbindung zum lokalen Chromium dauert zu lange')),8_000);
    ws.addEventListener('open',()=>{clearTimeout(frist);resolve();},{once:true});
    ws.addEventListener('error',()=>{clearTimeout(frist);reject(new Error('Verbindung zum lokalen Chromium fehlgeschlagen'));},{once:true});
  });
  const fehler = [];
  ws.addEventListener('message', event => {
    const daten = JSON.parse(String(event.data));
    if (daten.method === 'Runtime.exceptionThrown') {
      fehler.push(daten.params.exceptionDetails.exception?.description ?? daten.params.exceptionDetails.text);
    }
    if (daten.method === 'Log.entryAdded' && daten.params.entry.level === 'error') fehler.push(daten.params.entry.text);
  });
  let nr = 0;
  const rufe = (method,params = {}) => new Promise((resolve,reject)=>{
    const id = ++nr;
    const frist = setTimeout(()=>{
      ws.removeEventListener('message',antwort);
      reject(new Error('Chromium antwortet nicht auf ' + method));
    },10_000);
    const antwort = event => {
      const daten = JSON.parse(String(event.data));
      if (daten.id !== id) return;
      clearTimeout(frist);
      ws.removeEventListener('message',antwort);
      if (daten.error) reject(new Error(method + ': ' + daten.error.message));
      else resolve(daten.result);
    };
    ws.addEventListener('message',antwort);
    ws.send(JSON.stringify({id,method,params}));
  });
  return {rufe,fehler,schliessen:()=>ws.close()};
}

export async function pruefeApiWelleChromium({ stand, lauf, google, ollama, venice, fetcher }) {
  const page = '/p29-api-vorschau.html';
  const fixture = {
    identity: { identity_id:stand.identity.identity_id, project:stand.identity.project, rolle:stand.identity.rolle },
    schalter:stand.schalter, modelle:stand.modelle.filter(m => [google,ollama,venice].includes(m.alias)),
    budget:stand.budget, freigabe:stand.freigabe, anbieter:stand.anbieter, wahl:stand.wahl, blocker:stand.blocker,
  };
  assert.equal(fixture.modelle.length, 3);
  const html = '<!doctype html><html lang="de"><head><meta charset="utf-8"><title>API-Modellwahl</title></head>' +
    '<body class="synapse-control" style="--bg:#14181f;--panel:#1b222c;--text:#e3e7ed;--muted:#a9b5c5;--border:#394858;--accent:#63b4fe;background:var(--bg);color:var(--text);margin:0"><main id="root" style="padding:24px"></main><script type="module">' +
    'import {createElement} from "react";import {createRoot} from "react-dom/client";' +
    'import {HauptagentModellChip} from "/src/components/HauptagentModellChip.tsx";' +
    'createRoot(document.querySelector("#root")).render(createElement(HauptagentModellChip,' +
    JSON.stringify({ identityId:fixture.identity.identity_id, project:fixture.identity.project, name:'API-Testagent' }) +
    '));</script></body></html>';
  const {createServer} = await import(pathToFileURL(join(dirname(requireUi.resolve('vite/package.json')), 'dist/node/index.js')).href);
  const vite = await createServer({
    root:join(repo,'packages/web-ui'), configFile:false, logLevel:'error', esbuild:{jsx:'automatic'},
    server:{host:'127.0.0.1',port:0},
    plugins:[{name:'p29-api-fixture',configureServer(server) {
      server.middlewares.use(async (req,res,next) => {
        const {pathname:path,searchParams} = new URL(req.url ?? '/', 'http://localhost');
        if (path === page && !searchParams.has('html-proxy')) {
          res.setHeader('content-type','text/html; charset=utf-8');
          res.end(await server.transformIndexHtml(page,html));
          return;
        }
        if (!path.startsWith('/api/')) { next(); return; }
        const cli = /^\/api\/agent-runtimes\/(claude|codex)\/modelle$/.exec(path)?.[1];
        const data = path.endsWith('/laeufe/auswahl') ? fixture
          : path.endsWith('/laeufe') ? { laeufe:[lauf] }
          : path.endsWith('/freigaben') ? { schalter:{aktiv:false},freigaben:[] }
          : cli === 'claude' ? { success:true, modelle:{ runtime:cli } }
          : cli ? { success:true, modelle:{ runtime:cli, quelle:null, quelle_detail:null, stand:null,
            cli_version:null, grund:'kein CLI-Katalog im API-Fixture', modelle:[], hinweise:[] } }
          : { modelle:[], anbieter:[], laeufe:[] };
        res.setHeader('content-type','application/json');
        res.end(JSON.stringify(data));
      });
    }}],
  });
  let chrome, client, profil;
  const ev = async expression => {
    const r = await client.rufe('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
    if (r.exceptionDetails) throw new Error('JavaScript in Chromium: ' + r.exceptionDetails.text);
    return r.result.value;
  };
  const dom = () => ev("({href:location.href,titel:document.title,root:document.querySelector('#root')?.innerText??null,menue:document.querySelector('.chip-menue')?.innerText??null})");
  const belege = async (name) => {
    const stand = await dom();
    const bild = await client.rufe('Page.captureScreenshot',{format:'png'});
    const ablage = await screenshotAblage(repo,'p29-api-welle');
    console.log('DOM P29 Chromium ' + JSON.stringify(stand));
    console.log('SCREENSHOT ' + await ablage.speichere(name+'.png',Buffer.from(bild.data,'base64')));
    return stand;
  };
  const warte = async (script,beschreibung) => {
    const bis = Date.now()+20_000;
    while (Date.now()<bis) {
      if (await ev(script)) return;
      await new Promise(resolve => setTimeout(resolve,200));
    }
    await belege('chromium-fehler');
    throw new Error('Chromium ' + beschreibung + ': ' + JSON.stringify(client.fehler.slice(-5)));
  };
  try {
    await vite.listen();
    const dist = join(repo,'dist');
    await mkdir(dist,{recursive:true});
    profil = await mkdtemp(join(dist,'p29-chromium-'));
    const url = 'http://127.0.0.1:' + vite.httpServer.address().port + page;
    chrome = spawn(process.env.P29_CHROMIUM ?? 'chromium', [
      '--headless','--disable-gpu','--disable-background-networking','--disable-component-update','--disable-sync',
      '--no-first-run','--no-default-browser-check','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',
      '--window-size=960,780','--user-data-dir='+profil,'about:blank',
    ],{stdio:['ignore','ignore','pipe']});
    let chromiumFehler = '';
    chrome.stderr.on('data', chunk => { chromiumFehler=(chromiumFehler + chunk).slice(-1800); });
    chrome.on('error', error => { chromiumFehler=error.message; });
    try { client = await chromeVerbinden(profil,fetcher); }
    catch (error) { throw new Error(error.message + ': ' + chromiumFehler); }
    const index = await (await fetcher(url,{signal:AbortSignal.timeout(8_000)})).text();
    const proxyPfad = [...index.matchAll(/src="([^"]+)"/g)].map(t=>t[1]).find(src=>src.includes('html-proxy'));
    assert.ok(proxyPfad,'Vite extrahiert das React-Startmodul in seinen HTML-Proxy');
    const js = await fetcher(new URL(proxyPfad,url),{signal:AbortSignal.timeout(8_000)});
    const mime = js.headers.get('content-type');
    console.log('P29 Chromium Vite-HTML-Proxy ' + js.status + ' ' + mime);
    assert.ok(js.ok && /javascript/.test(mime ?? ''),'Vite muss JavaScript für den HTML-Proxy liefern');
    await client.rufe('Runtime.enable');
    await client.rufe('Log.enable');
    const nav = await client.rufe('Page.navigate',{url});
    assert.equal(nav.errorText,undefined);
    await warte("!!document.querySelector('[data-api-schalter=ein] [aria-haspopup=menu]')",'Modell-Chip mit geladenem API-Stand');
    await ev("document.querySelector('[aria-haspopup=menu]').click()");
    await warte("document.querySelectorAll('.chip-menue .gruppe.api').length >= 3",'alle drei Anbietergruppen');
    const gruppen = await ev("[...document.querySelectorAll('.chip-menue .gruppe.api strong')].map(e=>e.textContent)");
    for (const anbieter of ['Google Gemini','Venice','Ollama']) assert.ok(gruppen.some(g=>g.includes(anbieter)),anbieter);
    const zeilen = await ev("[...document.querySelectorAll('.chip-menue .gruppe.api button[role=menuitem]')].map(b=>({text:b.textContent,titel:b.title,gesperrt:b.disabled}))");
    assert.ok(zeilen.some(z=>z.text.includes(google)&&z.gesperrt));
    assert.ok(zeilen.some(z=>z.text.includes(ollama)&&!z.gesperrt));
    const budget = await ev("document.querySelector('.chip-menue').innerText");
    assert.match(budget,/Budget/);
    assert.match(budget,/Katalog nicht verfügbar/,'Unvollständige Claude-Antwort zeigt einen Hinweis und lässt die API-Auswahl benutzbar');
    await ev("([...document.querySelectorAll('.chip-menue button[role=menuitem]')].find(e=>e.textContent.includes(" + JSON.stringify(ollama) + "))).click()");
    await warte("!!document.querySelector('[aria-label^=API-Wechsel]')",'Ollama-Bestätigung');
    const bestaetigung = await ev("document.querySelector('[aria-label^=API-Wechsel]').innerText");
    assert.match(bestaetigung,/0 USD|0,00|lokal/i);
    assert.doesNotMatch(bestaetigung,/kostenpflichtig|gestoppt/i);
    await ev('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await belege('api-modellwahl');
    console.log('P29 API-WELLE CHROMIUM grün: Anbietergruppen, Budgetpause und Ollama-Bestätigung');
  } finally {
    client?.schliessen();
    if (chrome?.pid && chrome.exitCode === null && chrome.signalCode === null) {
      chrome.kill('SIGTERM');
      const bis = Date.now()+3_000;
      while (chrome.exitCode === null && chrome.signalCode === null && Date.now()<bis) await warten(100);
      if (chrome.exitCode === null && chrome.signalCode === null) chrome.kill('SIGKILL');
    }
    await vite.close();
    if (profil) await rm(profil,{recursive:true,force:true,maxRetries:3});

  }
}
