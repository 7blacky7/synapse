import { getPool } from '../db/client.js';

export const SHELL_BUILD_SPERRE_FUNKTION = 'shell_build_sperre' as const;
const REGEL = 'regel-tests-gebuendelt-nach-plan';
const ABHILFE = 'Prüfcontainer prüft, Plan-Schatten per code_intel prüfen.';
const BEFEHLSANFANG = String.raw`(?:^|[;&|\n(]|\b(?:bash|sh|zsh)\s+-[a-z]*c\s+['"])\s*(?:(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|[^\s;&|]+)|command|exec|env)\s+)*(?:[^\s;&|()]+\/)?`;
const BEFEHLSENDE = String.raw`(?=$|[\s;&|()<>:'"])`;
const STANDARD_MUSTER = [
  { name: 'pnpm: Build, Test, Typprüfung oder Lint',
    quelle: String.raw`(?:pnpm|npm|yarn)\s+(?:[^\n;&|()<>]+\s+)?(?:build|test|typecheck|type-check|lint)(?=$|[\s;&|()<>:'"])` },
  { name: 'mise: Build, Test oder Prüfung',
    quelle: String.raw`mise\s+(?:run|r)\s+(?:--[^\s;&|]+\s+)*(?:build|test|typecheck|type-check|lint|check)[\w:-]*` },
  { name: 'Typprüfer oder Test-Runner',
    quelle: String.raw`(?:(?:pnpm|npm|yarn|npx|uv|bun|mise)\s+(?:[^\n;&|()<>]+\s+)?)?(?:tsc|vue-tsc|svelte-check|vitest|jest|pytest|mypy|pyright|eslint|unit-test)` },
  { name: 'Vite und andere Frontend-Builds',
    quelle: String.raw`(?:(?:pnpm|npm|yarn|npx|bun)\s+(?:[^\n;&|()<>]+\s+)?)?(?:vite|next|astro|webpack)\s+(?:build|typecheck|check)` },
  { name: 'Node- oder Python-Tests',
    quelle: String.raw`(?:(?:pnpm|uv|mise)\s+(?:[^\n;&|()<>]+\s+)?)?(?:node\s+(?:--[^\s;&|]+\s+)*--test(?:-[\w-]+)?|python(?:3)?\s+-m\s+(?:pytest|unittest|mypy|build))` },
  { name: 'Direkter Node-Testlauf',
    quelle: String.raw`(?:(?:pnpm|mise|bun)\s+(?:[^\n;&|()<>]+\s+)?)?node\s+(?:--[^\s;&|]+\s+)*(?:[^\s;&|]*\/)?(?:tests\/[^\s;&|]+|test-[^\s;&|]+|[^\s;&|]+\.test\.[cm]?[jt]s)` },
  { name: 'Cargo, Go, Make oder Dotnet',
    quelle: String.raw`(?:cargo\s+(?:build|check|test|clippy)|go\s+(?:build|test|vet)|make\s+(?:build|test|check|lint)|dotnet\s+(?:build|test))` },
] as const;

export interface ShellBuildEinstellung {
  befehlsmuster?: string[] | null;
  freigabe_bis?: string | null;
}

export function validiereShellBuildEinstellung(
  roh: { befehlsmuster?: unknown; freigabe_bis?: unknown } | undefined, aktiv: boolean | null,
): ShellBuildEinstellung | null {
  if (!roh) return {};
  const erg: ShellBuildEinstellung = {};
  if (roh.befehlsmuster !== undefined) {
    if (roh.befehlsmuster === null) erg.befehlsmuster = null;
    else {
      if (!Array.isArray(roh.befehlsmuster) || !roh.befehlsmuster.length || roh.befehlsmuster.length > 50 ||
        roh.befehlsmuster.some(m => typeof m !== 'string' || m.length > 160 || !/^[a-zA-Z0-9._/-][^\r\n;|&]*$/.test(m.trim()) ||
          (m.match(/\*/g)?.length ?? 0) > 3)) return null;
      erg.befehlsmuster = [...new Set((roh.befehlsmuster as string[]).map(m => m.trim()))];
    }
  }
  if (roh.freigabe_bis !== undefined) {
    if (roh.freigabe_bis === null) erg.freigabe_bis = null;
    else {
      if (aktiv !== true || typeof roh.freigabe_bis !== 'string' || !/T.*(?:Z|[+-]\d\d:\d\d)$/i.test(roh.freigabe_bis)) return null;
      const ende = new Date(roh.freigabe_bis);
      if (!(ende.getTime() > Date.now())) return null;
      erg.freigabe_bis = ende.toISOString();
    }
  }
  return erg;
}

function kompiliereGlob(glob: string): string {
  return glob.split(/\s+/).map(wort => wort.split('*')
    .map(teil => teil.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^;&|\\n()<>]*'))
    .join('\\s+');
}

export function shellBuildMuster(eigene?: readonly string[] | null) {
  const muster = eigene ? eigene.map(name => ({ name, quelle: kompiliereGlob(name) })) : STANDARD_MUSTER;
  return muster.map(({ name, quelle }) => ({ name, regex: new RegExp(BEFEHLSANFANG + '(?:' + quelle + ')' + BEFEHLSENDE, 'iu').source }));
}

async function volltext(project: string): Promise<string | null> {
  const r = await getPool().query<{ content: string }>(
    "SELECT content FROM memories WHERE name=$1 AND category='rules' AND project=ANY($2::text[]) ORDER BY (project=$3) DESC, updated_at DESC LIMIT 1",
    [REGEL, [project, 'synapse'], project]);
  return r.rows[0]?.content ?? null;
}

export async function pruefeShellBuildSperre(
  aufrufer: { project: string; identity_id: string; agent_id: string }, befehl?: string,
) {
  const { leseProfilProduktSchalter } = await import('./agent-profil-schalter.js');
  const schalter = await leseProfilProduktSchalter(SHELL_BUILD_SPERRE_FUNKTION, aufrufer.project, { identity_id: aufrufer.identity_id });
  const debug = {
    aktiv: schalter.aktiv, quelle: schalter.quelle, ebene: schalter.ebene,
    ziel_ebene: schalter.ziel_ebene ?? null, ausnahme: null as string | null, freigabe_bis: null as string | null,
    muster_quelle: 'standard', letzter_fehler: schalter.letzter_fehler ?? null,
  };
  if (!schalter.aktiv) return { debug };
  if (aufrufer.project === 'synapse' && aufrufer.agent_id === 'claude-deploy') {
    debug.ausnahme = 'claude-deploy';
    return { debug };
  }
  let werte: ShellBuildEinstellung = {};
  if (schalter.ziel_ebene === 'identitaet') {
    try {
      const r = await getPool().query<{ einstellwert: ShellBuildEinstellung | null }>(
        "SELECT einstellwert FROM agent_profil_schalter_ziel WHERE project=$1 AND ebene='identitaet' AND ziel=$2 AND funktion=$3",
        [aufrufer.project, aufrufer.identity_id, SHELL_BUILD_SPERRE_FUNKTION]);
      werte = r.rows[0]?.einstellwert ?? {};
    } catch { debug.letzter_fehler = 'einstellwert_nicht_lesbar'; }
  }
  if (werte.freigabe_bis) {
    debug.freigabe_bis = werte.freigabe_bis;
    if (Date.parse(werte.freigabe_bis) > Date.now()) {
      debug.ausnahme = 'testphase';
      return { debug };
    }
  }
  if (werte.befehlsmuster) debug.muster_quelle = 'identitaet';
  const muster = shellBuildMuster(werte.befehlsmuster);
  const treffer = befehl === undefined ? undefined : muster.find(m => new RegExp(m.regex, 'iu').test(befehl));
  if (befehl !== undefined && !treffer) return { debug };

  const regel = await volltext(aufrufer.project).catch(() => null);
  const message = (regel ? regel + '\n\n' : '') + ABHILFE;
  if (!treffer) return { debug, lokal: { muster, message } };
  return { debug, sperre: { success: false, error: 'shell_build_gesperrt', message,
    werkzeug_regeln: regel ? [{ name: REGEL, content: regel }] : [],
    shell_build_sperre: { ...debug, getroffenes_muster: treffer.name } } };
}
