/**
 * P29-T2 (A3, Channel 44419/44421): Eine falsche root_path-Zeile liess sich nicht korrigieren - configure wollte beim Root-Wechsel
 * den "alten" Container entfernen, pruefte ihn gegen den falschen Root und brach mit "Containername belegt" ab.
 * Passt der VORHANDENE Container vollstaendig zum NEUEN Root (Labels, Binds, Image), wird er uebernommen statt entfernt;
 * als Image gilt dann sein eigenes Tag. Die Funktion liest nur (inspiziere), sie entfernt und startet nichts.
 */
import type { RuntimeContainerZugriff } from './container-zugriff.js';

export type ContainerUebernahme = { passt: true; image: string } | { passt: false; abweichungen: string[] };

export async function pruefeContainerUebernahme(
  zugriff: Pick<RuntimeContainerZugriff, 'inspiziere'>,
  e: { containerName: string; runtime: string; rootPath: string; binds: string[]; vorherigesImage: string; gewuenschtesImage?: string },
): Promise<ContainerUebernahme> {
  let info: Awaited<ReturnType<RuntimeContainerZugriff['inspiziere']>>;
  try {
    info = await zugriff.inspiziere(e.containerName);
  } catch (error) {
    if (/no such container/i.test((error as Error).message)) return { passt: false, abweichungen: ['kein_container'] };
    throw error;
  }
  const labels = info.Config?.Labels ?? {};
  const image = info.Config?.Image ?? '';
  const abweichungen: string[] = [];
  if (labels['synapse.agent-runtime'] !== 'true') abweichungen.push('label_agent_runtime');
  if (labels['synapse.runtime'] !== e.runtime) abweichungen.push('label_runtime');
  if (labels['synapse.agent-role'] !== 'main') abweichungen.push('label_role');
  if (labels['synapse.runtime-root'] !== e.rootPath) abweichungen.push('label_runtime_root');
  if (JSON.stringify([...(info.HostConfig?.Binds ?? [])].sort()) !== JSON.stringify([...e.binds].sort())) abweichungen.push('binds');
  if (!image || (labels['synapse.runtime-image'] !== 'agent-runtime' && image !== e.vorherigesImage)) abweichungen.push('image');
  // Ausdruecklich anderes Image gewuenscht = echter Wechsel, keine Uebernahme.
  if (e.gewuenschtesImage && e.gewuenschtesImage.trim() !== image) abweichungen.push('image_gewuenscht_abweichend');
  return abweichungen.length ? { passt: false, abweichungen } : { passt: true, image };
}

export function nurUebernahmeFehler(abweichungen: string[]): Error {
  return Object.assign(new Error('runtime_config_nur_uebernahme: Es gibt keinen Container, der vollstaendig zu diesem Root passt ('
    + abweichungen.join(', ') + '). Nichts geaendert.'), { code: 'runtime_config_nur_uebernahme' });
}
