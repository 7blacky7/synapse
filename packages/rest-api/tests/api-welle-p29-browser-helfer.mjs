/** Chromium-Belege für die API-Modellwahl: lokale Fixtures und interaktive P29-T9-Abnahme. */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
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

async function mitChromium(fetcher, ausfuehren, { sichtbar = false } = {}) {
  const dist = join(repo,'dist');
  await mkdir(dist,{recursive:true});
  const profil = await mkdtemp(join(dist,'p29-chromium-'));
  let chrome, client;
  try {
    chrome = spawn(process.env.P29_CHROMIUM ?? 'chromium', [
      ...(sichtbar ? [] : ['--headless']),
      '--disable-gpu','--disable-background-networking','--disable-component-update','--disable-sync',
      '--no-first-run','--no-default-browser-check','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',
      '--window-size=' + (sichtbar ? '1280,920' : '960,780'),'--user-data-dir='+profil,'about:blank',
    ],{stdio:['ignore','ignore','pipe']});
    let chromiumFehler = '';
    chrome.stderr.on('data', chunk => { chromiumFehler=(chromiumFehler + chunk).slice(-1800); });
    chrome.on('error', error => { chromiumFehler=error.message; });
    try { client = await chromeVerbinden(profil,fetcher); }
    catch (error) { throw new Error(error.message + ': ' + chromiumFehler); }
    const ev = async expression => {
      const r = await client.rufe('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
      if (r.exceptionDetails) throw new Error('JavaScript in Chromium: ' + r.exceptionDetails.text);
      return r.result.value;
    };
    return await ausfuehren(client, ev);
  } finally {
    client?.schliessen();
    if (chrome?.pid && chrome.exitCode === null && chrome.signalCode === null) {
      chrome.kill('SIGTERM');
      const bis = Date.now()+3_000;
      while (chrome.exitCode === null && chrome.signalCode === null && Date.now()<bis) await warten(100);
      if (chrome.exitCode === null && chrome.signalCode === null) chrome.kill('SIGKILL');
    }
    await rm(profil,{recursive:true,force:true,maxRetries:3});
  }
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
  try {
    await vite.listen();
    const url = 'http://127.0.0.1:' + vite.httpServer.address().port + page;
    await mitChromium(fetcher, async (client, ev) => {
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
    });
  } finally {
    await vite.close();
  }
}

/**
 * P29-T9 nach t405, interaktiv im lokalen Chromium:
 *   mise exec node@25 -- node packages/rest-api/tests/api-welle-p29-browser-helfer.mjs --live <manifest.json>
 * --check-config <manifest.json> prüft nur die Eingabe, ohne Browser oder Netz.
 * Manifest: {url, bereitstellungsbeleg, faelle:[{name, art, project, identity_id, anbieter, modell}]}.
 * art=antwort: optional sitzungWie (Name eines früheren Antwortfalls derselben Identität).
 * art=sperre|budget: grund und abhilfe als erwartete sichtbare Textteile; optional sicht, code.
 * Bei Bedarf separate Fälle für abweichende Sperrkonfigurationen in derselben Datei eintragen.
 * Der Operator meldet sich im Browser an, richtet Testfreigaben/Budget ein, bestätigt Starts
 * und sendet Nachrichten. Der Helfer erfasst nur Belege; Sitzungstoken bleiben im Browser.
 */
const T9_GRUPPEN = {
  'anthropic-api': 'API · Claude', 'openrouter-api': 'API · OpenRouter',
  'deepseek-api': 'API · DeepSeek', 'venice-api': 'API · Venice',
  'google-api': 'API · Google Gemini', 'ollama-api': 'API · Ollama',
};

function pruefeLiveZiel(daten) {
  const url = new URL(daten.url);
  assert.ok(['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash,
    'URL der Web-UI ohne Zugangsdaten oder Query-Parameter erforderlich');
  assert.match(daten.bereitstellungsbeleg ?? '', /\bt405\b/, 'Geprüften t405-Bereitstellungsbeleg eintragen');
  return url;
}

function pruefeT9Manifest(daten) {
  const url = pruefeLiveZiel(daten);
  assert.ok(Array.isArray(daten.faelle) && daten.faelle.length, 'Mindestens einen Fall eintragen');
  const antwortfaelle = new Map(), namen = new Set();
  for (const fall of daten.faelle) {
    const { name, art, project, identity_id: id, anbieter, modell, grund, abhilfe, sitzungWie } = fall;
    assert.match(name ?? '', /^[a-z0-9][a-z0-9-]{0,59}$/);
    assert.ok(!namen.has(name), name + ' kommt doppelt vor');
    namen.add(name);
    assert.ok(['antwort', 'sperre', 'budget'].includes(art), name + ': art unbekannt');
    assert.match(project ?? '', /^[a-zA-Z0-9._-]{1,100}$/);
    assert.ok(id === 'main' || /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id ?? ''), name + ': identity_id');
    assert.ok(Object.hasOwn(T9_GRUPPEN, anbieter), name + ': Anbieter unbekannt');
    assert.ok(typeof modell === 'string' && modell.length > 0, name + ': Modell fehlt');
    if (art !== 'antwort') {
      assert.ok(typeof grund === 'string' && grund.trim() && typeof abhilfe === 'string' && abhilfe.trim(),
        name + ': sichtbaren Grund und Abhilfe angeben');
    }
    if (sitzungWie) {
      assert.equal(art, 'antwort');
      assert.equal(antwortfaelle.get(sitzungWie), project + '/' + id, name + ': vorheriger Antwortfall derselben Identität fehlt');
    }
    if (art === 'antwort') antwortfaelle.set(name, project + '/' + id);
  }
  return url;
}

function mitQuery(pfad, params) {
  return pfad + '?' + new URLSearchParams(params);
}

async function warteAufBeleg(lesen, fehlt, sekunden = 90) {
  const bis = Date.now() + sekunden * 1_000;
  do {
    const ergebnis = await lesen();
    if (ergebnis) return ergebnis;
    await warten(1_000);
  } while (Date.now() < bis);
  throw new Error(fehlt);
}

async function mitLiveTerminal(aktion) {
  assert.ok(stdin.isTTY && stdout.isTTY, 'Interaktives Terminal und sichtbares Chromium erforderlich');
  const terminal = createInterface({ input: stdin, output: stdout });
  const weiter = async hinweis => {
    const antwort = await terminal.question(hinweis + '\nEnter für weiter, q für Abbruch: ');
    if (antwort.trim().toLowerCase() === 'q') throw new Error('Abnahme abgebrochen');
  };
  try {
    return await aktion(weiter);
  } finally {
    terminal.close();
  }
}

async function mitLiveBrowser(ziel, ablage, ausfuehren) {
  return mitChromium(fetch, async (client, ev) => {
    const nav = await client.rufe('Page.navigate', { url: ziel.href });
    assert.equal(nav.errorText, undefined);
    const lese = async pfad => {
      const d = await ev('(' + (async (origin, pfad) => {
        if (location.origin !== origin || !pfad.startsWith('/api/')) return { status: 0 };
        const token = localStorage.getItem('synapse_session_token');
        const response = await fetch(pfad, {
          method: 'GET', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8_000),
          headers: token ? { Authorization: 'Bearer ' + token } : undefined,
        });
        return { status: response.status, daten: await response.json().catch(() => null) };
      }).toString() + ')(' + JSON.stringify(ziel.origin) + ',' + JSON.stringify(pfad) + ')');
      assert.ok(d?.status === 200 && d.daten?.success === true, 'API-Beleg fehlt: ' + pfad + ' (HTTP ' + d?.status + ')');
      return d.daten;
    };
    const browser = (fn, ...args) => ev('(' + fn.toString() + ')(...' + JSON.stringify(args) + ')');
    const bild = async (name, zieltext) => {
      const clip = await browser(async (selector, texte, exakt, klick, rahmen) => {
        const elemente = () => [...document.querySelectorAll(selector)];
        const passt = e => texte.every(text => exakt ? e.innerText.trim() === text : e.innerText.includes(text));
        if (klick) document.querySelector(klick)?.click();
        const e = elemente().find(ele => passt(ele) && ele.getClientRects().length && getComputedStyle(ele).visibility === 'visible');
        if (!e) return null;
        const ausschnitt = rahmen ? e.closest(rahmen) : e;
        if (!ausschnitt) return null;
        ausschnitt.scrollIntoView({ block: 'center', inline: 'nearest' });
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const r = ausschnitt.getBoundingClientRect();
        if (!passt(e) || r.width <= 0 || r.height <= 0 || r.top < 0 || r.left < 0 || r.bottom > innerHeight || r.right > innerWidth) return null;
        if (!ausschnitt.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) return null;
        return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height, scale: 1 };
      }, zieltext.selector, zieltext.texte, !!zieltext.exakt, zieltext.klick ?? null, zieltext.rahmen ?? null);
      if (!clip) return null;
      const png = await client.rufe('Page.captureScreenshot', { format: 'png', clip });
      return await ablage.speichere(name + '.png', Buffer.from(png.data, 'base64'));
    };
    return ausfuehren({ lese, bild });
  }, { sichtbar: true });
}

async function pruefeT9Live(manifest) {
  const ziel = pruefeT9Manifest(manifest);
  await mitLiveTerminal(async weiter => {
    const ablage = await screenshotAblage(repo, 'p29-t9-live');
    await mitLiveBrowser(ziel, ablage, async ({ lese, bild }) => {
      await weiter('Im Test-Browser anmelden. t405, Testidentitäten, Modellfreigaben und Budget gemäß e67c58ad prüfen.');
      const antworten = new Map();
      const kosten = async (id, fall, seit) => {
        const d = await lese(mitQuery('/api/main-agent/api/kosten', { seit, bis: new Date().toISOString() }));
        return {
          seit: d.seit, bis: d.bis,
          agent: d.je_agent.find(x => x.identity_id === id) ?? null,
          modell: d.je_modell.find(x => x.modell === fall.modell) ?? null,
          anbieter: d.je_anbieter.find(x => x.anbieter === fall.anbieter) ?? null,
        };
      };
      for (const fall of manifest.faelle) {
        const { name, art, project, identity_id: angefragt, anbieter, modell } = fall;
        await weiter(name + ': Fall im vorgesehenen Testprojekt einrichten. Chat der Testidentität öffnen. Modell noch nicht starten und Testnachricht noch nicht senden.');
        const seit = new Date().toISOString();
        const auswahl = await lese(mitQuery('/api/main-agent/api/laeufe/auswahl', { identity_id: angefragt }));
        const id = auswahl.identity?.identity_id;
        assert.ok(id && (angefragt === 'main' || id === angefragt), name + ': Testidentität fehlt');
        assert.equal(auswahl.identity.project, project, name + ': falsches Projekt');
        const verlauf = () => lese(mitQuery('/api/agent-runtimes/agent-verlauf', { identity_id: id, limit: 30 }));
        const lauf = async () => {
          const d = await lese(mitQuery('/api/main-agent/api/laeufe', { project }));
          return d.laeufe.find(x => x.identity_id === id);
        };
        const vorher = await lauf();
        const vorKosten = await kosten(id, fall, seit);
        const katalog = auswahl.modelle.find(x => x.alias === modell && x.anbieter === anbieter);
        const belege = {
          fall: name, art, bereitstellungsbeleg: manifest.bereitstellungsbeleg, project, identity_id: id, anbieter, modell, seit,
          katalog: katalog ? { id: katalog.anbieter_modell, eingabe: katalog.eingabe, ausgabe: katalog.ausgabe } : null,
          vorher: vorher ? { sitzung: vorher.sitzung, modell: vorher.modell, status: vorher.status } : null,
          blocker: auswahl.blocker, anbieterSchalter: auswahl.anbieter?.[anbieter]?.schalter_aktiv ?? null,
          keyVorhanden: auswahl.anbieter?.[anbieter]?.vorhanden ?? null,
        };
        const chat = angefragt === 'main' ? '.agent-stage .floating-agent-window' : '.einheitlicher-agent-chat[data-identity="' + id + '"]';
        const marker = 'T9_' + name.replaceAll('-', '_').toUpperCase() + '_' + randomBytes(6).toString('hex') + '_OK';
        if (art === 'antwort') {
          assert.ok(katalog, name + ': Modell fehlt im Anbieterkatalog');
          const chip = '.hauptagent-modell-chip[data-identitaet="' + angefragt + '"]';
          await weiter('Im Modell-Chip der Testidentität ' + T9_GRUPPEN[anbieter] + ' → ' + modell + ' wählen. Bestätigungszeile sichtbar lassen.');
          belege.vorschau = await bild(name + '-vorschau', {
            selector: '.chip-menue [aria-label=' + JSON.stringify('API-Wechsel zu ' + modell + ' bestätigen') + ']',
            texte: [anbieter === 'ollama-api' ? '0 USD' : 'Kostenpflichtiger API-Aufruf'],
          });
          assert.ok(belege.vorschau && await ev('!!document.querySelector(' + JSON.stringify(chip + '.offen, ' + chip + ' .offen') + ')'),
            name + ': Vorschau am erwarteten Modell-Chip fehlt');
          await weiter('Vorgesehenen Start im Browser bestätigen. Dann senden: Antworte exakt und ohne Markdown mit ' + marker);
          const antwort = await warteAufBeleg(async () => {
            const d = await verlauf();
            assert.equal(d.identity_id, id);
            return d.eintraege.find(e => e.rolle === 'agent' && e.status === 'fertig' && e.text === marker);
          }, name + ': vollständige Agentenantwort fehlt in der Verlaufs-API');
          assert.equal(antwort.modell, modell, name + ': anderes Modell in der Antwort');
          const nachher = await warteAufBeleg(async () => {
            const d = await lauf();
            return d?.modell === modell && d.anbieter === anbieter && d.sitzung && !d.turn_aktiv && d.verbrauch_letzter_turn?.aufrufe > 0 ? d : null;
          }, name + ': kein passender abgeschlossener Lauf mit Anbieterbuchung');
          belege.antwort = { id: antwort.id, zeit: antwort.aktualisiert_am, modell: antwort.modell, text: antwort.text };
          belege.lauf = { sitzung: nachher.sitzung, status: nachher.status, verbrauch: nachher.verbrauch_letzter_turn };
          if (anbieter === 'ollama-api') assert.equal(nachher.verbrauch_letzter_turn.usd, 0, name + ': Ollama-Kosten');
          if (fall.sitzungWie) {
            const alt = antworten.get(fall.sitzungWie);
            assert.equal(nachher.sitzung, alt.sitzung, name + ': Modellwechsel hat die Sitzung ersetzt');
            assert.ok((await verlauf()).eintraege.some(e => e.id === alt.id && e.text === alt.text),
              name + ': bisherige Antwort fehlt nach dem Modellwechsel');
          }
          belege.screenshot = await warteAufBeleg(() => bild(name + '-antwort', {
            selector: chat + ' .message.agent.text .klartext',
            texte: [marker], exakt: true, rahmen: '.message.agent', klick: chat + ' :is(.agent-new-content,.chat-fenster-neue)',
          }), name + ': wörtliche Agentenantwort im Chat nicht sichtbar', 20);
          antworten.set(name, { ...belege.antwort, sitzung: nachher.sitzung });
        } else {
          await weiter(art === 'budget'
            ? 'Vorgesehenen Budgetblock auslösen. Im Chat senden: Antworte exakt und ohne Markdown mit ' + marker + '. Grund und Abhilfe sichtbar lassen.'
            : 'Vorgesehene Modellsperre im Browser reproduzieren. Gesperrte Auswahl oder Fehlermeldung samt Abhilfe sichtbar lassen.');
          const sichtbar = fall.sicht ?? (art === 'budget' ? chat : '.chip-menue');
          belege.screenshot = await warteAufBeleg(() => bild(name + '-' + art, { selector: sichtbar, texte: [fall.grund, fall.abhilfe] }),
            name + ': Sperrgrund und Abhilfe sind nicht gemeinsam sichtbar', 20);
          const nachher = await lauf();
          if (fall.code) {
            const stand = await lese(mitQuery('/api/main-agent/api/laeufe/auswahl', { identity_id: id }));
            const codes = [...stand.blocker, stand.wahl?.fehler, nachher?.letzter_fehler];
            // Ein pro Modell ausgegrauter Eintrag liefert seinen Code nicht im globalen Blocker-Array.
            // In diesem Fall den Code nach dem UI-Versuch im API-Fehler separat belegen.
            assert.ok(codes.some(code => code === fall.code || code?.startsWith(fall.code + ':')), name + ': erwarteter Code fehlt im API-Stand');
            belege.code = fall.code;
          }
          if (art === 'budget') {
            assert.ok(vorher && nachher, name + ': API-Lauf fehlt');
            assert.equal(nachher.status, 'pausiert');
            assert.equal(nachher.modell, vorher.modell);
            assert.equal(nachher.sitzung, vorher.sitzung);
            assert.ok(Number(nachher.offene_eingaenge) > Number(vorher.offene_eingaenge), name + ': blockierte Eingabe fehlt');
            assert.ok(!(await verlauf()).eintraege.some(e => e.rolle === 'agent' && e.text === marker), name + ': Antwort trotz Budgetsperre');
            belege.lauf = { sitzung: nachher.sitzung, status: nachher.status, offene_eingaenge: nachher.offene_eingaenge };
          } else {
            assert.equal(nachher?.sitzung, vorher?.sitzung);
            assert.equal(nachher?.modell, vorher?.modell);
          }
          belege.sperre = { grund: fall.grund, abhilfe: fall.abhilfe };
        }
        belege.kosten = await kosten(id, fall, seit);
        if (art === 'antwort') assert.ok(belege.kosten.agent?.aufrufe > 0, name + ': Kostenfenster ohne Agentenbuchung');
        else assert.equal(belege.kosten.agent?.aufrufe ?? 0, vorKosten.agent?.aufrufe ?? 0, name + ': neue Buchung trotz Sperre');
        const pfad = await ablage.speichere(name + '.json', JSON.stringify(belege, null, 2) + '\n');
        console.log('P29-T9 BELEGE ' + pfad);
      }
    });
  });
}

/**
 * Der Operator meldet CLI und Browser selbst an und sendet beide Nachrichten.
 * Zwei unabhängige Chromium-Prozesse machen die Browsertrennung beobachtbar.
 */
function pruefeHauptagentManifest(daten) {
  const url = pruefeLiveZiel(daten);
  assert.ok(['claude', 'codex'].includes(daten.runtime), 'Hauptagent: runtime muss claude oder codex sein');
  assert.ok(daten.kaltstart === undefined || typeof daten.kaltstart === 'boolean', 'Hauptagent: kaltstart muss boolesch sein');
  assert.ok(daten.modell === undefined || (typeof daten.modell === 'string' && daten.modell && daten.modell === daten.modell.trim()),
    'Hauptagent: modell muss ein nicht leerer Alias ohne Rand-Leerraum sein');
  return url;
}

export async function leseHauptagentStand(lese, runtime) {
  const [main, lauf, { zugang }, uebersicht] = await Promise.all([
    lese('/api/main-agent/status'),
    lese('/api/main-agent/runtime'),
    lese('/api/agent-runtimes/' + runtime + '/daemon-zugang'),
    lese(mitQuery('/api/agent-runtimes/runtime-agenten', { project: 'synapse-hauptagent' })),
  ]);
  assert.equal(main.project, 'synapse-hauptagent', 'Main-Status gehört nicht zum Hauptagent-Projekt');
  assert.equal(main.schalter?.aktiv, true, 'Hauptagent-Schalter ist aus');
  assert.ok(!lauf.api_lauf && lauf.runtime === runtime, 'Zugewiesene CLI-Runtime ' + runtime + ' fehlt');
  const status = lauf.status;
  const container = status?.container;
  assert.ok(status?.installed && status.assignedToMain && status.authentication?.status === 'authenticated',
    'CLI ist nicht installiert, zugewiesen oder angemeldet');
  const containerStart = Date.parse(container?.gestartetAm ?? '');
  assert.ok(container?.status === 'running' && container.id && Number.isFinite(containerStart),
    'Laufender CLI-Container ohne nachweisbare Generation');
  const alter = Date.now() - Date.parse(zugang?.zuletzt_genutzt ?? '');
  assert.ok(zugang?.zugang === 'aktiv' && alter < 90_000, 'Runtime-Daemon ohne frisches Lebenszeichen');
  assert.equal(uebersicht.aktiv, true, 'Runtime-Agentenübersicht ist aus');
  const id = main.identitaet?.identity_id ?? null;
  const wrapper = Object.values(uebersicht.orte ?? {}).flat().filter(agent => {
    if (!id || agent.identity_id !== id || !['running', 'idle'].includes(agent.status)) return false;
    if (agent.warnungen?.some(warnung => ['laeuft_veraltet', 'busy_veraltet'].includes(warnung))) return false;
    // Ein Status des Vorgängercontainers kann selbst innerhalb der Frist für frische Aktivität liegen.
    return agent.ort !== 'container' || agent.runtime !== runtime || Date.parse(agent.letzte_aktivitaet) >= containerStart;
  });
  assert.ok(wrapper.length <= 1, 'Mehr als ein aktiver Wrapper für die Hauptagent-Identität');
  const agent = wrapper[0];
  return {
    zeit: new Date().toISOString(),
    identity_id: id,
    ausweis_zustand: main.identitaet?.ausweis_zustand ?? null,
    runtime,
    container: { id: container.id, name: container.name, gestartet_am: container.gestartetAm },
    cli_auth: status.authentication.status,
    daemon_zuletzt_genutzt: zugang.zuletzt_genutzt,
    wrapper: agent ? {
      ort: agent.ort, runtime: agent.runtime, status: agent.status, wrapper_pid: agent.wrapper_pid,
      heartbeat_aktiv: agent.heartbeat?.an ?? null,
    } : null,
  };
}

function hauptagentWrapperBeleg(stand) {
  const { identity_id, ausweis_zustand, runtime, container, wrapper } = stand;
  assert.ok(identity_id && ausweis_zustand === 'aktiv', 'Main-Identität ohne aktiven Ausweis');
  assert.ok(wrapper?.ort === 'container' && wrapper.runtime === runtime &&
    Number.isInteger(wrapper.wrapper_pid) && wrapper.wrapper_pid > 0, 'Kein belegter Hauptagent-Wrapper im gewählten Container');
  return { identity_id, runtime, container_id: container.id, gestartet_am: container.gestartet_am, wrapper_pid: wrapper.wrapper_pid };
}

async function hauptagentAntwortBeleg({ lese, bild }, stand, name, marker, erwartet, modell) {
  const chat = '.agent-stage .floating-agent-window';
  const antwort = await warteAufBeleg(async () => {
    const d = await lese(mitQuery('/api/main-agent/verlauf', { limit: 30 }));
    if (!d.verfuegbar || d.identity_id !== stand.identity_id) return null;
    const user = d.eintraege.find(e => e.rolle === 'user' && e.text.includes(marker));
    return user && d.eintraege.find(e => e.antwort_auf === user.id && e.rolle === 'agent' && e.status === 'fertig' && e.text === erwartet);
  }, 'Fertige wörtliche Hauptagent-Antwort zum Marker fehlt in der Verlaufs-API');
  assert.equal(antwort.runtime, stand.runtime, 'Andere Runtime in der Antwort');
  assert.equal(antwort.hauptagent_weg, 'dauerhaft', 'Antwort entstand nicht über den dauerhaften Hauptagent-Pfad');
  assert.ok(typeof antwort.lauf_id === 'string' && antwort.lauf_id && !antwort.lauf_id.startsWith('altweg:'),
    'Antwort enthält keinen belegten Lauf des dauerhaften Hauptagenten');
  if (modell) assert.equal(antwort.modell, modell, 'Anderes Modell in der Antwort');
  const screenshot = await warteAufBeleg(() => bild(name + '-antwort', {
    selector: chat + ' .message.agent.text .klartext',
    texte: [antwort.text], exakt: true, rahmen: '.message.agent', klick: chat + ' :is(.agent-new-content,.chat-fenster-neue)',
  }), 'Wörtliche Agentenantwort ist im Hauptagent-Chat nicht vollständig sichtbar', 20);
  return {
    id: antwort.id, antwort_auf: antwort.antwort_auf, erstellt_am: antwort.erstellt_am, aktualisiert_am: antwort.aktualisiert_am,
    session_id: antwort.session_id, lauf_id: antwort.lauf_id, runtime: antwort.runtime, modell: antwort.modell,
    hauptagent_weg: antwort.hauptagent_weg, text: antwort.text, screenshot,
  };
}

async function pruefeHauptagentLive(manifest) {
  const ziel = pruefeHauptagentManifest(manifest);
  const { runtime, modell } = manifest;
  const kaltstart = manifest.kaltstart !== false;
  const marke = 'T6_' + runtime.toUpperCase() + '_' + randomBytes(6).toString('hex');
  await mitLiveTerminal(async weiter => {
    const ablage = await screenshotAblage(repo, 'p22-t6-live');
    const belege = { bereitstellungsbeleg: manifest.bereitstellungsbeleg, runtime, kaltstart };
    const pruefeStand = lese => leseHauptagentStand(lese, runtime);
    const ersterWrapper = await mitLiveBrowser(ziel, ablage, async werkzeug => {
      await weiter('Im Test-Browser anmelden. CLI-Login ' + runtime + ' im Terminal prüfen und Terminal schließen. Hauptagent-Chat öffnen, noch keine Nachricht senden.');
      belege.vorher = await pruefeStand(werkzeug.lese);
      if (kaltstart) assert.equal(belege.vorher.wrapper, null, 'Kaltstart offen: Hauptagent-Wrapper läuft bereits');
      await weiter('Im Hauptagent-Chat senden: Merke für diesen Dialog das Wort Linde. Antworte exakt und ohne Markdown mit ' + marke + '_A');
      belege.ersterStand = await warteAufBeleg(async () => {
        const stand = await pruefeStand(werkzeug.lese);
        return stand.wrapper && stand.ausweis_zustand === 'aktiv' ? stand : null;
      }, 'Kein aktiver Hauptagent-Wrapper nach der ersten Chatnachricht');
      const wrapper = hauptagentWrapperBeleg(belege.ersterStand);
      belege.ersteAntwort = await hauptagentAntwortBeleg(werkzeug, belege.ersterStand, 'erster-chat', marke + '_A', marke + '_A', modell);
      assert.deepEqual(hauptagentWrapperBeleg(await pruefeStand(werkzeug.lese)), wrapper, 'Wrapper änderte sich beim ersten Chat');
      return wrapper;
    });

    await weiter('Der erste Test-Browser ist geschlossen. Jetzt den Hauptagent-Chat in einem neuen Test-Browser wieder öffnen.');
    await mitLiveBrowser(ziel, ablage, async werkzeug => {
      await weiter('Im neu geöffneten Test-Browser anmelden und den Hauptagent-Chat öffnen. Noch keine Nachricht senden.');
      belege.wiederOffen = await pruefeStand(werkzeug.lese);
      assert.deepEqual(hauptagentWrapperBeleg(belege.wiederOffen), ersterWrapper, 'Nach Browser-Neustart ist es nicht derselbe Wrapper');
      const alt = await werkzeug.lese(mitQuery('/api/main-agent/verlauf', { limit: 30 }));
      assert.equal(alt.identity_id, ersterWrapper.identity_id, 'Andere Verlauf-Identität nach Browser-Neustart');
      assert.ok(alt.eintraege.some(e => e.id === belege.ersteAntwort.id && e.text === belege.ersteAntwort.text), 'Erste wörtliche Antwort fehlt nach Wiederöffnen');
      await weiter('Im Hauptagent-Chat senden: Antworte mit dem soeben in diesem Dialog gemerkten Wort, gefolgt von genau einem Leerzeichen und ' + marke + '_B, ohne Markdown.');
      belege.zweiteAntwort = await hauptagentAntwortBeleg(werkzeug, belege.wiederOffen, 'nach-wiederoeffnen', marke + '_B', 'Linde ' + marke + '_B', modell);
      assert.equal(belege.zweiteAntwort.lauf_id, belege.ersteAntwort.lauf_id, 'Hauptagent-Lauf änderte sich zwischen den Browsern');
      belege.nachher = await pruefeStand(werkzeug.lese);
      assert.deepEqual(hauptagentWrapperBeleg(belege.nachher), ersterWrapper, 'Wrapper änderte sich beim Folgechat');
    });
    const pfad = await ablage.speichere(runtime + '.json', JSON.stringify(belege, null, 2) + '\n');
    console.log('P22-T6 BELEGE ' + pfad);
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [aktion, pfad] = process.argv.slice(2);
  if (!aktion || aktion === '--help') {
    console.log('P29-T9 / P22-T6: --check-config <manifest.json> | --live <manifest.json>');
    console.log('P22-T6 Manifest: {"modus":"hauptagent","url":"https://synapse.example/","bereitstellungsbeleg":"t405 <Commit>","runtime":"claude","kaltstart":true}');
    console.log('runtime: claude oder codex. kaltstart ist optional (Standard true), modell ist ein optionaler exakter Verlaufsalias.');
  } else {
    assert.ok(pfad && ['--check-config', '--live'].includes(aktion), 'P29-T9 / P22-T6: ungültiger Aufruf');
    const manifest = JSON.parse(await readFile(pfad, 'utf8'));
    assert.ok(manifest.modus === undefined || ['api', 'hauptagent'].includes(manifest.modus), 'Unbekannter Live-Modus');
    const cli = manifest.modus === 'hauptagent';
    if (cli) pruefeHauptagentManifest(manifest);
    else pruefeT9Manifest(manifest);
    if (aktion === '--live') {
      if (cli) await pruefeHauptagentLive(manifest);
      else await pruefeT9Live(manifest);
    } else {
      console.log(cli ? 'P22-T6 Manifest gültig: ' + manifest.runtime : 'P29-T9 Manifest gültig: ' + manifest.faelle.length + ' Fälle');
    }
  }
}
