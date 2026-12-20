/** P35-T46: versioniertes Abbild genau der sechs Wissensdateien eines Agenten. */
import { createHash } from 'node:crypto';

export const RUNTIME_SHARE_DATEIEN = ['context.md','errors.md','meta.yaml','patterns.md','rules.md','system-prompt.txt'] as const;
export type RuntimeShareDatei = typeof RUNTIME_SHARE_DATEIEN[number];
export const RUNTIME_SHARE_MAX_BYTES = 2 * 1024 * 1024;
type Daten = Record<RuntimeShareDatei, string | null>;
export interface RuntimeShareAbbild { revision:string; dateien:Daten }

export function runtimeShareAbbild(dateien: unknown, erwartet?: string): RuntimeShareAbbild {
  if (!dateien || typeof dateien !== 'object' || Array.isArray(dateien) ||
      Object.keys(dateien).length !== RUNTIME_SHARE_DATEIEN.length) throw new Error('share_dateien_ungueltig');
  const roh = dateien as Partial<Daten>;
  const geordnet = {} as Daten;
  let bytes = 0;
  for (const name of RUNTIME_SHARE_DATEIEN) {
    const value = roh[name];
    if (value !== null && (typeof value !== 'string' || value.length > Math.ceil(RUNTIME_SHARE_MAX_BYTES/3)*4))
      throw new Error('share_inhalt_ungueltig');
    const p = value === null ? null : Buffer.from(value,'base64');
    if (p && p.toString('base64') !== value) throw new Error('share_inhalt_ungueltig');
    bytes += p?.byteLength ?? 0;
    if (bytes > RUNTIME_SHARE_MAX_BYTES) throw new Error('share_zu_gross');
    geordnet[name] = value;
  }
  const revision = createHash('sha256').update(JSON.stringify(geordnet)).digest('hex');
  if (erwartet !== undefined && revision !== erwartet) throw new Error('share_revision_falsch');
  return {revision,dateien:geordnet};
}

export function pruefeRuntimeShareName(wert: unknown): string {
  if (typeof wert !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(wert) || wert.includes('..'))
    throw new Error('share_ziel_ungueltig');
  return wert;
}
