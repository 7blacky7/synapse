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

test(label + ' · Ort und Zielbindung', async t => {
  const z = globalThis.__p29Rest = { pc: [], container: [], akteur: { art: 'user' } };
  // Nur direkte Abhängigkeiten der Route ersetzen. Fastify verarbeitet die echten
  // Requests und Antworten, der Session-Akteur ist unabhängig vom Body.
  const ersatz = {
    '@synapse/core': `
      export * from ${JSON.stringify(import.meta.resolve('@synapse/core'))};
      export const pruefeSpawnEffort = async () => {};
      export async function leseSpawnOptionen(project, akteur) {
        z.gelesen = {project, akteur};
        return {success:true, modelle:[]};
      }
      export const getPool = () => ({ query: async () => ({rows:[{path:'/probe'}]}) });
      export const enqueueSpecialistJob = async job => { z.pc.push(job); return {id: 'pc-1'}; };
      export const waitForSpecialistJob = async () => ({status:'done', result:{success:true}});
      export const spawneImContainer = async (args, akteur) => {
        z.container.push({args, akteur});
        return z.abgelehnt ? {success:false, error:'recht_fehlt'} : {success:true, ort:'container'};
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
  const post = felder => app.inject({ method:'POST', url, payload:{...basis, ...felder} });

  const lesen = () => app.inject({ method:'GET', url:url + '-optionen' });
  z.gesperrt = true;
  const nein = await lesen();
  assert.deepEqual([nein.statusCode, nein.json(), z.gelesen], [403,
    {success:false, error:'nur_user_oder_koordinator'}, undefined], label + ' GET keine Details ohne Recht');
  z.gesperrt = false;
  const ja = await lesen();
  assert.deepEqual([ja.statusCode, ja.headers['cache-control'], ja.json().success, z.gelesen],
    [200, 'no-store', true, {project:'p29', akteur:z.akteur}], label + ' GET Projekt und Akteur');

  // Widersprüche dürfen selbst bei gültiger Sitzung keinen Job erzeugen.
  for (const [felder, code] of [
    [{ort:'mond'}, 'ort_ungueltig'],
    [{ort:'container', hostname:'pc'}, 'zielhost_widerspruch'],
    [{ort:'container', cwd:'/lokal'}, 'zielhost_widerspruch'],
  ]) {
    const r = await post(felder);
    assert.deepEqual([r.statusCode, r.json().error, z.pc.length, z.container.length],
      [400, code, 0, 0], label + ' ' + JSON.stringify(felder));
  }
  // Ohne Ort bleibt die vorhandene PC-Queue zuständig.
  for (const felder of [{}, {ort:'pc'}]) {
    const r = await post(felder);
    assert.deepEqual([r.statusCode, r.json().success, z.pc.at(-1)?.action, z.container.length],
      [200, true, 'spawn', 0], label + ' PC ' + JSON.stringify(felder));
  }
  assert.equal(z.pc.length, 2, label + ' genau zwei PC-Aufträge');

  const r = await post({ort:'container', agent_id:'fremd', target_runtime:'codex', project_path:'/fremd'});
  assert.deepEqual([r.statusCode, r.json().ort, z.container.length], [200, 'container', 1], label + ' Container');
  assert.equal(z.container[0].akteur, z.akteur, label + ' Akteur aus Sitzung');
  assert.deepEqual(JSON.parse(JSON.stringify(z.container[0].args)), {...basis, project:'p29'},
    label + ' keine fremden Ziel- oder Akteursfelder');

  z.abgelehnt = true;
  const ab = await post({ort:'container'});
  assert.deepEqual([ab.statusCode, ab.json().error, ab.json().ort, z.pc.length, z.container.length],
    [403, 'recht_fehlt', 'container', 2, 2], label + ' Ablehnung ohne PC-Rückfall');
});
