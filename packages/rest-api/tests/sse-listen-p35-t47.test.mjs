import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { get } from 'node:http';
import { createRequire } from 'node:module';
import { setTimeout as warte } from 'node:timers/promises';
import { test } from 'node:test';
import Fastify from 'fastify';

const { Pool } = createRequire(new URL('../../core/package.json', import.meta.url))('pg');
const funktion = 'sse_gemeinsamer_listen';

async function bis(pruefung, hinweis) {
  const bisMs = Date.now() + 12_000;
  do {
    const wert = await pruefung();
    if (wert) return wert;
    await warte(50);
  } while (Date.now() < bisMs);
  assert.fail(hinweis);
}

function oeffneStream(adresse, projekt, streams, netzwerk = false) {
  const stream = { events: [], fehler: null, request: null };
  streams.push(stream);
  return new Promise((resolve, reject) => {
    const url = new URL('/api/projects/' + projekt + '/events', adresse);
    if (netzwerk) url.searchParams.set('netzwerk', '1');
    const req = get(url, { agent: false }, res => {
      try {
        assert.equal(res.statusCode, 200);
        assert.match(res.headers['content-type'], /^text\/event-stream/);
      } catch (e) { req.destroy(); reject(e); return; }
      req.setTimeout(0);
      res.setEncoding('utf8');
      let rest = '';
      res.on('data', chunk => {
        const bloecke = (rest + chunk).split('\n\n');
        rest = bloecke.pop();
        for (const block of bloecke) {
          if (block.startsWith('data: ')) stream.events.push(JSON.parse(block.slice(6)));
        }
      });
      res.on('error', e => { stream.fehler = e; });
      resolve(stream);
    });
    stream.request = req;
    req.setTimeout(12_000, () => req.destroy(new Error('SSE-Header fehlen')));
    req.on('error', reject);
  });
}

test('P35-T47 / P22-T330 (#48273): echter /events-Stream, Pool, Zustellung, Abriss und Altweg', { timeout: 90_000 }, async () => {
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(url.pathname, '/synapse_test');
  assert.equal(url.port, '5433');
  const id = randomUUID().replaceAll('-', '');
  const schema = 'p35_t47_' + id;
  const projekt = 'p35-t47-' + id;
  const fremdprojekt = projekt + '-fremd';
  const prozess = 'p35-t47-' + id.slice(0, 12);
  url.searchParams.delete('application_name');
  url.searchParams.delete('options');
  delete process.env.SYNAPSE_DATABASE_URL;
  process.env.SYNAPSE_DB_PROZESS = prozess;
  process.env.SYNAPSE_INTERN_TOOL = '0';

  const admin = new Pool({ connectionString: url.href });
  const app = Fastify({ logger: false });
  const streams = [];
  let C;
  try {
    await admin.query('CREATE SCHEMA ' + schema);
    for (const t of ['agent_profil_schalter', 'agentennetzwerk_einstellungen', 'agent_identitaeten']) {
      await admin.query('CREATE TABLE ' + schema + '.' + t + ' (LIKE public.' + t + ' INCLUDING DEFAULTS)');
    }
    await admin.query(`INSERT INTO ${schema}.agent_profil_schalter (id,ebene,funktion,aktiv,gesetzt_von)
      VALUES (1,'global',$1,true,'fixture'), (2,'global','agentennetzwerk',true,'fixture')`, [funktion]);
    url.searchParams.set('options', '-c search_path=' + schema);
    process.env.DATABASE_URL = url.href;

    C = await import('@synapse/core');
    const { specialistRoutes } = await import('../dist/routes/specialists.js');
    const { sseListenZustand } = await import('../dist/services/sse-listen-verteiler.js');
    const pool = C.getPool();
    await pool.query('SELECT 1');
    await app.register(specialistRoutes);
    const adresse = await app.listen({ host: '127.0.0.1', port: 0 });
    const sende = (kanal, absenderProjekt, marke) => admin.query('SELECT pg_notify($1,$2)', [kanal, JSON.stringify({ project: absenderProjekt, marke })]);
    const listenBackends = async () => (await admin.query(`
      SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND application_name=$1
      ORDER BY pid`, ['synapse-' + prozess + '-listen'])).rows.map(r => r.pid);
    const geoeffnet = () => sseListenZustand().offen;
    const bereit = stream => stream.events.filter(e => e.type === 'netzwerk_bereit').length;
    const nachricht = (stream, marke) => stream.events.some(e => e.payload?.marke === marke);
    const leer = () => bis(() => pool.totalCount === pool.idleCount && pool.waitingCount === 0, 'Hauptpool hat weiterhin belegte Clients');

    const vorher = pool.totalCount;
    const gleiche = [];
    // Die Streams bleiben gleichzeitig offen. Headers einzeln abwarten, damit der
    // kurze Schalter-SELECT beim Öffnen die Messung der gehaltenen Slots nicht verzerrt.
    for (let i = 0; i < 24; i++) gleiche.push(await oeffneStream(adresse, projekt, streams));
    const fremd = await oeffneStream(adresse, fremdprojekt, streams);
    const netz = await oeffneStream(adresse, projekt, streams, true);
    await bis(() => geoeffnet() === 26 && bereit(netz) === 1, '26 Abos und das Netzwerk-Signal fehlen');
    await leer();
    assert.equal(pool.totalCount, vorher, '26 offene Streams vergrößern den Hauptpool nicht');
    assert.equal(sseListenZustand().alt_weg_offen, 0);
    const pids = await listenBackends();
    assert.equal(pids.length, 1, '26 Streams teilen einen separaten PG-Client');
    await sende('synapse_channel', projekt, 'vor-abriss');
    await sende('synapse_channel', fremdprojekt, 'anderes-projekt');
    await bis(() => gleiche.every(s => nachricht(s, 'vor-abriss')) && nachricht(fremd, 'anderes-projekt'), 'NOTIFY erreicht nicht jeden Stream');
    assert.ok(gleiche.every(s => !nachricht(s, 'anderes-projekt')) && !nachricht(fremd, 'vor-abriss'), 'Projektfilter muss gelten');
    const netzMeldungen = () => netz.events.filter(e => e.channel === 'synapse_tool_activity').length;
    await bis(() => netzMeldungen() > 0, 'Netzwerkstream erhält den Bündelhinweis');
    const vorTool = netzMeldungen();
    await sende('synapse_tool_activity', projekt, 'nur-netzwerk');
    await bis(() => netzMeldungen() > vorTool, 'Tool-Aktivität fehlt im Netzwerkstream');
    assert.ok(gleiche.every(s => !nachricht(s, 'nur-netzwerk')), 'Tool-Aktivität bleibt auf Netzwerkstreams beschränkt');

    const abriss = await admin.query(`
      SELECT pg_terminate_backend(pid) AS beendet FROM pg_stat_activity
      WHERE datname=current_database() AND application_name=$1 AND pid=$2`,
    ['synapse-' + prozess + '-listen', pids[0]]);
    assert.deepEqual(abriss.rows, [{ beendet: true }], 'nur eigener Test-LISTEN-Client wird beendet');
    await bis(() => bereit(netz) === 2 && sseListenZustand().listen_client.neuverbindungen === 1,
      'nach Abriss fehlen Neuverbindung oder netzwerk_bereit');
    const neu = await listenBackends();
    assert.equal(neu.length, 1);
    assert.notEqual(neu[0], pids[0]);
    assert.ok(streams.every(s => s.fehler === null));
    await sende('synapse_channel', projekt, 'nach-abriss');
    await bis(() => gleiche.every(s => nachricht(s, 'nach-abriss')), 'NOTIFY fehlt nach Neuverbindung');
    await leer();
    assert.equal(pool.totalCount, vorher);
    for (const s of streams) s.request.destroy();
    await bis(async () => geoeffnet() === 0 && !sseListenZustand().listen_client.verbunden && !(await listenBackends()).length,
      'letzter geschlossener Stream gibt LISTEN-Client frei');

    await admin.query(`UPDATE ${schema}.agent_profil_schalter SET aktiv=false WHERE funktion=$1`, [funktion]);
    const alt = [];
    for (let i = 0; i < 3; i++) alt.push(await oeffneStream(adresse, projekt, streams, true));
    await bis(() => alt.every(s => bereit(s) === 1) && sseListenZustand().alt_weg_offen === alt.length, 'Altweg-Streams nicht bereit');
    assert.equal(pool.totalCount - pool.idleCount, alt.length, 'Schalter AUS hält einen Hauptpool-Client je Stream');
    assert.equal(geoeffnet(), 0);
    assert.deepEqual(await listenBackends(), []);
    await sende('synapse_tool_activity', projekt, 'altweg');
    await bis(() => alt.every(s => s.events.some(e => e.channel === 'synapse_tool_activity')), 'Altweg empfängt NOTIFY');
    for (const s of alt) s.request.destroy();
    await bis(() => sseListenZustand().alt_weg_offen === 0, 'Altweg-Zähler nach Schließen');
    await leer();
    console.log('P35-T47: 26 Streams, Hauptpool ' + vorher + ' → ' + vorher + ', ein separater LISTEN-Client; Altweg 3/3 Slots, danach 0.');
  } finally {
    for (const s of streams) s.request?.destroy();
    await app.close();
    await C?.closePool();
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await admin.end();
  }
});
