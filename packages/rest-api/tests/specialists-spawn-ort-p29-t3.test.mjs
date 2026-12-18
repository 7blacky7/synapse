/**
 * P29-T3 / 45362–45363 · routes/specialists.ts specialistRoutes, POST specialists/spawn.
 * P29-T3 F1: GET spawn-optionen, 45381 L1–L3. Keine Details bei 403.
 * Fastify.inject mit echten Routen, simulierte Identität und Startziele. Keine DB,
 * kein KI-Browser, kein PC- oder Container-Start. Nach dem Build mit node --test.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import Fastify from 'fastify';

const route = new URL('../dist/routes/specialists.js', import.meta.url).href;
const url = '/api/projects/p29/specialists/spawn';
const label = 'P29-T3 specialists.ts POST ' + url;
const basis = { name: 'probe', model: 'antigravity', expertise: 'Test', task: 'Prüfung' };

test(label + ' · Authentifizierung und Zwei-Schritt-Vertrag', async t => {
  const z = globalThis.__p29Rest = { calls: [], akteur: { art: 'user' } };
  // Nur direkte Abhängigkeiten der Route ersetzen. Fastify verarbeitet die echten
  // Requests und Antworten, der Session-Akteur ist unabhängig vom Body.
  const ersatz = {
    '@synapse/core': `
      export * from ${JSON.stringify(import.meta.resolve('@synapse/core'))};
      export async function leseSpawnOptionen(project, akteur) {
        z.gelesen = {project, akteur};
        return {success:true, modelle:[]};
      }
      export const fuehreAgentenStartAus = async (args, kontext) => {
        z.calls.push({args, kontext});
        return args.action === 'bestaetigen'
          ? {success:true, results:[{success:true,startart:'container_cli'}]}
          : {success:true, stufe:'rueckfrage', bestaetigung_id:'fixture-id', gestartet:false};
      };`,
    './agent-profil.js': `
      export class RouteFehler extends Error {}
      export const profilAkteur = async () => {
        if (z.gesperrt) throw Object.assign(new RouteFehler(), {status:403,code:'nur_user_oder_koordinator'});
        return {user:true, akteur:z.akteur};
      };`,
  };
  const hooks = registerHooks({ resolve(name, ctx, next) {
    if (ctx.parentURL !== route || !Object.hasOwn(ersatz, name)) return next(name, ctx);
    return { shortCircuit:true, url:'data:text/javascript,' +
      encodeURIComponent('const z = globalThis.__p29Rest;\n' + ersatz[name]) };
  } });
  const app = Fastify();
  t.after(async () => { hooks.deregister(); delete globalThis.__p29Rest; await app.close(); });
  const { specialistRoutes } = await import(route);
  await app.register(specialistRoutes);
  const post = payload => app.inject({ method:'POST', url, headers:{authorization:'Bearer fixture-test-only'}, payload });

  const lesen = () => app.inject({ method:'GET', url:url + '-optionen' });
  z.gesperrt = true;
  const nein = await lesen();
  assert.deepEqual([nein.statusCode, nein.json(), z.gelesen], [403,
    {success:false, error:'nur_user_oder_koordinator'}, undefined], label + ' GET keine Details ohne Recht');
  z.gesperrt = false;
  const ja = await lesen();
  assert.deepEqual([ja.statusCode, ja.headers['cache-control'], ja.json().success, z.gelesen],
    [200, 'no-store', true, {project:'p29', akteur:z.akteur}], label + ' GET Projekt und Akteur');

  const invalid = await post({ action:'stop' });
  assert.deepEqual([invalid.statusCode, invalid.json().error, z.calls.length], [400,'aktion_ungueltig',0]);
  z.gesperrt = true;
  const abgewiesen = await post({ agents:[{...basis,startart:'container_cli'}] });
  assert.deepEqual([abgewiesen.statusCode, z.calls.length], [403,0]);
  z.gesperrt = false;

  const agents = [{ ...basis, startart:'container_cli' }];
  const preview = await post({ project:'fremd', agents });
  assert.deepEqual([preview.statusCode, preview.json().stufe, preview.json().gestartet], [200,'rueckfrage',false]);
  assert.deepEqual(z.calls[0].args, { project:'p29', agents, action:'spawn' });
  assert.equal(z.calls[0].kontext.akteur,z.akteur);
  assert.match(z.calls[0].kontext.userSitzung,/^[0-9a-f]{64}$/);

  const body = { action:'bestaetigen', id:preview.json().bestaetigung_id, grund:'Bestätigter Start im Projekt' };
  const bestaetigt = await post(body);
  assert.deepEqual(bestaetigt.json().results,[{success:true,startart:'container_cli'}]);
  assert.deepEqual(z.calls[1].args,{ ...body, project:'p29' });
  assert.equal(z.calls[1].kontext.userSitzung,z.calls[0].kontext.userSitzung);
});
