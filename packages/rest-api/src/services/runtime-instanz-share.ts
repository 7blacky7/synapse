/** P35-T46: den belegten Quelllauf stoppen, nur seinen Share übertragen und die Revision quittieren. */
import {
  enqueueSpecialistJob, waitForSpecialistJob, getPool, pruefeRuntimeInstanzWorkZiel, runtimeShareAbbild,
  reserviereRuntimeShare, runtimeShareQuelleGestoppt, bestaetigeRuntimeShare, verwirfRuntimeShare,
  RuntimeInstanzFehler, type RuntimeInstanzWorkZiel,
} from '@synapse/core';
import { runtimeAuftrag } from './runtime-knoten-vermittler.js';

export async function uebergibRuntimeInstanzShare(e:{projekt:string; agent:string; konto:string; zielId:string; zielGeneration:number}) {
  const transfer = await reserviereRuntimeShare(e);
  const quelle:RuntimeInstanzWorkZiel = { id:transfer.quell_instanz_id,generation:transfer.quell_generation,konto:e.konto,recht:'nutzen' };
  const ziel:RuntimeInstanzWorkZiel = { id:transfer.ziel_instanz_id,generation:transfer.ziel_generation,konto:e.konto,recht:'nutzen' };
  try {
    const pool=getPool();
    const [von,nach] = await Promise.all([pruefeRuntimeInstanzWorkZiel(quelle,pool),pruefeRuntimeInstanzWorkZiel(ziel,pool)]);
    if (!von || !nach) throw new RuntimeInstanzFehler('runtime_instanz_freigabe_fehlt');
    if (!await runtimeShareQuelleGestoppt(transfer)) {
      const stop = await enqueueSpecialistJob({project:e.projekt,action:'stop',
        instanz:{id:quelle.id,generation:quelle.generation,konto:e.konto,cli:transfer.cli},
        args:{name:e.agent,identity_id:transfer.identity_id,target_runtime:transfer.runtime}});
      const r = await waitForSpecialistJob(stop.id,30_000);
      if (r.status!=='done' || r.result?.success===false || !await runtimeShareQuelleGestoppt(transfer))
        throw new RuntimeInstanzFehler('runtime_share_quelle_stop_unbestaetigt');
    }
    const teil = {projekt:e.projekt,agent:e.agent};
    const output = await runtimeAuftrag({nodeId:von.knoten_id,runtime:transfer.runtime,instanz:quelle,
      nachricht:{op:'share_export',name:von.container_name,...teil}});
    if (output.ok!==true || typeof output.revision!=='string') throw new RuntimeInstanzFehler('runtime_share_lesen_fehlgeschlagen');
    const b = runtimeShareAbbild(output.dateien,output.revision);
    const input = await runtimeAuftrag({nodeId:nach.knoten_id,runtime:transfer.runtime,instanz:ziel,
      nachricht:{op:'share_import',name:nach.container_name,revision:b.revision,...teil},
      geheimnis:Buffer.from(JSON.stringify(b.dateien),'utf8')});
    if (input.ok!==true || input.revision!==b.revision) throw new RuntimeInstanzFehler('runtime_share_revision_falsch');
    await bestaetigeRuntimeShare(transfer,b.revision);
    return {transfer_id:transfer.id,revision:b.revision,identity_id:transfer.identity_id};
  } catch (e) {
    await verwirfRuntimeShare(transfer.id).catch(()=>undefined);
    throw e;
  }
}

