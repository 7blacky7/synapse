import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { leseAgentMetaYaml, serialisiereAgentMeta } from './agent-meta-yaml.js';
import { istSkillAgentName } from './specialist-skill-name.js';

export const AGENTEN_WISSENSARTEN = ['rules', 'errors', 'patterns', 'context'] as const;
export type AgentenWissensArt = typeof AGENTEN_WISSENSARTEN[number];

/** Das bisherige Skill-Dateiformat: ein datierter Abschnitt mit Einträgen. */
export function skillTextMitEintrag(existing: string, entry: string, today: string): string {
  const header = `## ${today}`;
  if (existing.includes(header)) return existing.replace(header, `${header}\n- ${entry}`);
  return `${existing ? existing.trimEnd() + '\n\n' : ''}${header}\n- ${entry}\n`;
}

export function rendereAgentenWissen(agentName: string, meta: { name: string; model: string; expertise: string } | null,
  { rules, errors, patterns, context }: Record<AgentenWissensArt, string>): string {
  const header = meta
    ? `# Agent: ${meta.name} (${meta.model})\nExpertise: ${meta.expertise}`
    : `# Agent: ${agentName}`

  return `${header}

## Regeln
${rules.trim() || '(Keine)'}

## Fehler → Loesung
${errors.trim() || '(Keine)'}

## Patterns
${patterns.trim() || '(Keine)'}

## Kontext
${context.trim() || '(Kein Kontext)'}
`
}

export async function pruefeProjektShareMount(): Promise<void> {
  const mounts: string = await readFile('/proc/self/mountinfo', 'utf8').catch(() => '');
  if (!mounts.split('\n').some((zeile: string) => zeile.split(' ')[4] === '/projects')) {
    throw Object.assign(new Error('Gemeinsamer Agenten-Share: /projects ist in synapse-api nicht eingehängt.'), { code: 'api_wissensshare_mount_fehlt' });
  }
}

async function mitWissensordner<T>(projektPfad: string, agent: string, anlegen: boolean, arbeit: (pfad: string) => Promise<T>, nurEltern = false): Promise<T> {
  if (!istSkillAgentName(agent) || await realpath(join(projektPfad, '..')) !== join(projektPfad, '..')) {
    throw new Error('api_wissensshare_pfad_ungueltig');
  }
  const root = join(projektPfad, '..');
  const projekt = projektPfad.slice(root.length + 1);
  if (!projekt || projekt.includes('/') || projekt === '.' || projekt === '..') throw new Error('api_wissensshare_pfad_ungueltig');
  const fds = [];
  let pfad = root;
  try {
    for (const segment of [projekt, '.synapse', 'agents', ...(nurEltern ? [] : [agent])]) {
      const kind = join(pfad, segment);
      if (anlegen) await mkdir(kind).catch((error: { code?: string }) => {
        if (error.code !== 'EEXIST') throw error;
      });
      const handle = await open(kind, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      fds.push(handle);
      pfad = '/proc/self/fd/' + handle.fd;
    }
    return await arbeit(pfad);
  } finally {
    await Promise.all(fds.map(fd => fd.close()));
  }
}

async function schreibeDatei(pfad: string, inhalt: string, nurNeu = false): Promise<void> {
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW
    | (nurNeu ? constants.O_EXCL : constants.O_TRUNC);
  let datei;
  try {
    datei = await open(pfad, flags, 0o600);
  } catch (error) {
    if (nurNeu && (error as { code?: string }).code === 'EEXIST') return;
    throw error;
  }
  try {
    await datei.writeFile(inhalt, 'utf8');
  } finally {
    await datei.close();
  }
}

async function liesDatei(pfad: string): Promise<string> {
  const datei = await open(pfad, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return await datei.readFile('utf8');
  } finally {
    await datei.close();
  }
}

/** Legt ausschließlich das Wissen dieses gestarteten Agenten an und liest es für seinen neuen Prompt. */
export async function bereiteProjektAgentenWissenVor(projektPfad: string, agent: string, model: string, expertise: string): Promise<string> {
  return mitWissensordner(projektPfad, agent, true, async dir => {
    const metaPfad = join(dir, 'meta.yaml');
    await schreibeDatei(metaPfad, serialisiereAgentMeta({ name: agent, model, expertise, created: new Date().toISOString().slice(0, 10) }), true);
    const meta = leseAgentMetaYaml(await liesDatei(metaPfad));
    const inhalte = { rules: '', errors: '', patterns: '', context: '' };
    for (const art of AGENTEN_WISSENSARTEN) {
      const pfad = join(dir, art + '.md');
      await schreibeDatei(pfad, '', true);
      inhalte[art] = await liesDatei(pfad);
    }
    const prompt = rendereAgentenWissen(agent, { name: meta.name ?? agent, model, expertise: meta.expertise ?? expertise }, inhalte);
    await schreibeDatei(join(dir, 'system-prompt.txt'), prompt);
    return prompt;
  });
}

/** Entfernt den Projekt-Share eines Agenten über den geöffneten Elternordner. */
export async function loescheProjektAgentenShare(projektPfad: string, agent: string): Promise<string> {
  const anteil = join(projektPfad, '.synapse', 'agents', agent);
  try {
    await mitWissensordner(projektPfad, agent, false, async dir => {
      const ziel = join(dir, agent);
      await rm(ziel, { recursive: true, force: true });
      await lstat(ziel);
      throw new Error('projekt_wissensshare_nicht_entfernt');
    }, true);
  } catch (error) {
    if ((error as { code?: string }).code !== 'ENOENT') throw error;
  }
  return anteil;
}

/** update_skill schreibt in einen bereits angelegten Share, niemals in einen anderen Laufordner. */
export async function aendereProjektAgentenWissen(projektPfad: string, agent: string, art: AgentenWissensArt,
  aktion: 'add' | 'remove', inhalt: string): Promise<number> {
  if (!AGENTEN_WISSENSARTEN.includes(art)) throw new Error('skill_datei_ungueltig');
  return mitWissensordner(projektPfad, agent, false, async dir => {
    const pfad = join(dir, art + '.md');
    const vorher = await liesDatei(pfad);
    if (aktion === 'add') {
      await schreibeDatei(pfad, skillTextMitEintrag(vorher, inhalt, new Date().toISOString().slice(0, 10)));
      return 1;
    }
    const zeilen = vorher.split('\n');
    const rest = zeilen.filter(zeile => !zeile.includes(inhalt));
    const entfernt = zeilen.length - rest.length;
    if (entfernt) await schreibeDatei(pfad, rest.join('\n'));
    return entfernt;
  });
}
