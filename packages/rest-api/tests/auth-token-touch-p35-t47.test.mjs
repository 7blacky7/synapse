import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { setTimeout as warte } from 'node:timers/promises';
import { test } from 'node:test';
import Fastify from 'fastify';

const { Pool } = createRequire(new URL('../../core/package.json', import.meta.url))('pg');
const funktion = 'auth_token_touch_drosseln';

async function bis(pruefung, hinweis) {
  const ende = Date.now() + 12_000;
  do {
    if (await pruefung()) return;
    await warte(50);
  } while (Date.now() < ende);
  assert.fail(hinweis);
}

test('P35-T47 (#48284): parallele Bearer-Validierung ohne Lock-Warten bei fälligem Touch', { timeout: 55_000 }, async () => {
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(url.pathname, '/synapse_test');
  assert.equal(url.port, '5433');
  const id = randomUUID().replaceAll('-', '');
  const schema = 'p35_t47_auth_' + id;
  url.searchParams.delete('application_name');
  url.searchParams.delete('options');
  delete process.env.SYNAPSE_DATABASE_URL;
  process.env.SYNAPSE_DB_PROZESS = 'p35-t47-auth-' + id.slice(0, 12);
  process.env.SYNAPSE_DB_HAUPT_MAX = '8';
  process.env.SYNAPSE_INTERN_TOOL = '0';

  const admin = new Pool({ connectionString: url.href });
  const app = Fastify({ logger: false });
  const token = randomBytes(32).toString('hex');
  const hash = createHash('sha256').update(token).digest('hex');
  const headers = { authorization: 'Bearer ' + token };
  let C;
  let sperre;
  let pruefungen = [];
  try {
    await admin.query('CREATE SCHEMA ' + schema);
    for (const t of ['auth_tokens', 'auth_accounts', 'agent_profil_schalter', 'runtime_ueberwachung_einstellungen']) {
      await admin.query('CREATE TABLE ' + schema + '.' + t + ' (LIKE public.' + t + ' INCLUDING ALL)');
    }
    await admin.query(`
      CREATE TABLE ${schema}.touches (zeit timestamptz NOT NULL);
      CREATE FUNCTION ${schema}.zaehle_touch() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN INSERT INTO ${schema}.touches(zeit) VALUES(NEW.last_used_at); RETURN NEW; END $$;
      CREATE TRIGGER zaehle_touch AFTER UPDATE OF last_used_at ON ${schema}.auth_tokens
        FOR EACH ROW EXECUTE FUNCTION ${schema}.zaehle_touch()`);
    url.searchParams.set('options', '-c search_path=' + schema);
    process.env.DATABASE_URL = url.href;
    C = await import('@synapse/core');
    const { validateToken } = await import('../dist/services/auth.js');
    const db = C.getPool();
    await db.query("INSERT INTO auth_accounts(id,name,rolle) VALUES ($1,'Fixture','instanz_admin')", [C.BESTANDS_ACCOUNT_ID]);
    await db.query(`INSERT INTO auth_tokens(token_hash,kind,scope,expires_at,account_id)
      VALUES($1,'service','fixture',NOW()+interval '1 hour',$2)`, [hash,C.BESTANDS_ACCOUNT_ID]);
    await db.query(`INSERT INTO runtime_ueberwachung_einstellungen (name,wert,grund,gesetzt_von)
      VALUES('auth_token_touch_abstand_sekunden','8','Fixture','user')`);
    app.get('/fixture', async (request, reply) => {
      const anfrage = request.headers.authorization?.slice('Bearer '.length) ?? '';
      const zeile = await validateToken(anfrage);
      return zeile ? { scope: zeile.scope } : reply.code(401).send({ success:false });
    });
    const sende = (kopf = headers) => app.inject({ url:'/fixture', headers:kopf });
    const nutzung = async () => (await db.query('SELECT last_used_at FROM auth_tokens WHERE token_hash=$1', [hash])).rows[0].last_used_at;
    const anzahl = async () => (await db.query('SELECT count(*)::int AS n FROM touches')).rows[0].n;
    const veraltet = () => db.query("UPDATE auth_tokens SET last_used_at=NOW()-interval '30 seconds' WHERE token_hash=$1", [hash]);
    const halteZeile = async () => {
      sperre = await admin.connect();
      await sperre.query('BEGIN');
      await sperre.query('SELECT 1 FROM ' + schema + '.auth_tokens WHERE token_hash=$1 FOR UPDATE', [hash]);
    };
    const gibFrei = async () => {
      if (!sperre) return;
      await sperre.query('ROLLBACK');
      sperre.release();
      sperre = undefined;
    };

    // Standard AUS: Messung muss sowohl den bisherigen Touch als auch das Sperrwarten beobachten können.
    assert.equal((await sende()).statusCode, 200);
    assert.ok(await nutzung());
    assert.equal(await anzahl(), 1);
    await halteZeile();
    pruefungen = [sende()];
    await bis(async () => (await C.leseHauptpoolLockWartende()).auth_token_sperrwartend === 1,
      'Altweg muss als sperrwartender Hauptpool-Client sichtbar sein');
    await gibFrei();
    assert.equal((await pruefungen[0]).statusCode, 200);

    await db.query(`INSERT INTO agent_profil_schalter(id,ebene,funktion,aktiv,gesetzt_von)
      VALUES(1,'global',$1,true,'fixture')`, [funktion]);
    await bis(async () => {
      const vorher = await anzahl();
      assert.equal((await sende()).statusCode, 200);
      return await anzahl() === vorher;
    }, 'Schalter EIN muss den frischen Zeitstempel stehen lassen');

    await veraltet();
    const standVorher = (await nutzung()).getTime();
    const touchesVorher = await anzahl();
    await halteZeile();
    let fertig = false;
    pruefungen = Array.from({ length: 48 }, () => sende());
    const alle = Promise.all(pruefungen).then(antworten => { fertig = true; return antworten; });
    await bis(async () => {
      const locks = await C.leseHauptpoolLockWartende();
      assert.equal(locks.auth_token_sperrwartend, 0, 'fälliger Touch wartet nicht auf fremde Zeilensperre');
      return fertig;
    }, 'alle 48 Anfragen müssen bei weiterhin gehaltener Sperre fertig werden');
    assert.ok((await alle).every(r => r.statusCode === 200 && r.json().scope === 'fixture'));
    assert.equal((await nutzung()).getTime(), standVorher);
    assert.equal(await anzahl(), touchesVorher);
    await gibFrei();

    const erneut = await Promise.all(Array.from({ length: 48 }, () => sende()));
    assert.ok(erneut.every(r => r.statusCode === 200));
    assert.ok((await nutzung()).getTime() > standVorher);
    assert.equal(await anzahl(), touchesVorher + 1, 'fälliger, freier Token wird auch unter Last nur einmal berührt');
    assert.equal(C.dbPoolZustaende().find(p => p.name === 'haupt').waiting, 0);
    assert.deepEqual(await C.leseHauptpoolLockWartende(), { sperrwartend:0, auth_token_sperrwartend:0 });

    const gesperrt = randomUUID();
    await db.query("INSERT INTO auth_accounts(id,name,rolle,gesperrt) VALUES ($1,'Gesperrt','account_nutzer',true)", [gesperrt]);
    await db.query('UPDATE auth_tokens SET account_id=$2 WHERE token_hash=$1', [hash,gesperrt]);
    assert.equal((await sende()).statusCode, 401, 'gesperrtes Konto bleibt abgelehnt');
    await db.query("UPDATE auth_tokens SET account_id=$2, expires_at=NOW()-interval '1 second' WHERE token_hash=$1", [hash,C.BESTANDS_ACCOUNT_ID]);
    assert.equal((await sende()).statusCode, 401, 'abgelaufener Token bleibt abgelehnt');
    await db.query("UPDATE auth_tokens SET expires_at=NOW()+interval '1 minute' WHERE token_hash=$1", [hash]);
    assert.equal((await sende()).statusCode, 200);
    await db.query('DELETE FROM auth_tokens WHERE token_hash=$1', [hash]);
    assert.equal((await sende()).statusCode, 401, 'Widerruf greift bei der nächsten Anfrage');
    console.log('P35-T47: Altweg 1 Lock-Warter, gedrosselt 48/48 Requests trotz Sperre, 0 Lock-Warter; freigegeben genau 1 Touch.');
  } finally {
    if (sperre) {
      await sperre.query('ROLLBACK');
      sperre.release();
    }
    await Promise.allSettled(pruefungen);
    await app.close();
    await C?.closePool();
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await admin.end();
  }
});
