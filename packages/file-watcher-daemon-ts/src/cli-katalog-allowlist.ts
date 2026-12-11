/**
 * MODUL: cli-katalog-allowlist.ts (P29-T3 S1, CLI-Katalog)
 * ZWECK: FESTE Allow-List der Installer fuer Katalog-CLIs im Runtime-Container. Die Datenbank (Tabelle cli_katalog) liefert nur
 *        Parameter und Anzeige; WAS installiert werden darf und WIE, steht ausschliesslich hier im Code (Koordinator-Entscheidung
 *        44566: keine freien Installbefehle - sonst waere ein DB-Eintrag eine Codeausfuehrung im Container).
 * ART:   'npm'    = pnpm add <paket>@<exakte Version> in ein eigenes Versionsverzeichnis (wie Codex bisher).
 *        'keiner' = im Katalog bekannt, aber NOCH NICHT installierbar (Skript-/Binary-Installer, erst nach Probelauf freigeben;
 *                   Host-Allow-List je Eintrag in 'skript_hosts' vorgemerkt, wird noch nicht ausgefuehrt).
 * HINWEIS: Paket-/Binaernamen stammen teils aus Webquellen ([W]) bzw. Modellwissen ([K]); der Probelauf im Wegwerf-Container
 *          (Katalog-Status 'geprueft') ersetzt diese Angaben durch Messung. Schluessel = Binaername = Launcher-Name.
 */
export type KatalogInstallerArt = 'npm' | 'keiner';

export interface KatalogInstallerSpez {
  art: KatalogInstallerArt;
  /** npm-Paketname (nur art 'npm') */
  paket?: string;
  /** Name der ausfuehrbaren Datei im Paket (bin-Eintrag) */
  bin: string;
  /** Vorgemerkte Skript-Hosts (nur art 'keiner'; noch ohne Wirkung) */
  skript_hosts?: readonly string[];
  quelle: 'W' | 'K' | 'B';
}

export const KATALOG_ALLOWLIST: Readonly<Record<string, KatalogInstallerSpez>> = {
  codex: { art: 'npm', paket: '@openai/codex', bin: 'codex', quelle: 'B' },
  gemini: { art: 'npm', paket: '@google/gemini-cli', bin: 'gemini', quelle: 'W' },
  qwen: { art: 'npm', paket: '@qwen-code/qwen-code', bin: 'qwen', quelle: 'W' },
  opencode: { art: 'npm', paket: 'opencode-ai', bin: 'opencode', quelle: 'W' },
  kimi: { art: 'npm', paket: '@moonshot-ai/kimi-code', bin: 'kimi', quelle: 'W' },
  crush: { art: 'npm', paket: '@charmland/crush', bin: 'crush', quelle: 'W' },
  copilot: { art: 'npm', paket: '@github/copilot', bin: 'copilot', quelle: 'K' },
  amp: { art: 'npm', paket: '@sourcegraph/amp', bin: 'amp', quelle: 'K' },
  // Noch nicht installierbar: Skript-/Binary-Installer ungeprueft.
  agy: { art: 'keiner', bin: 'agy', skript_hosts: ['antigravity.google'], quelle: 'W' },
  goose: { art: 'keiner', bin: 'goose', skript_hosts: ['github.com'], quelle: 'W' },
  droid: { art: 'keiner', bin: 'droid', quelle: 'K' },
  cursor: { art: 'keiner', bin: 'cursor-agent', quelle: 'K' },
  aider: { art: 'keiner', bin: 'aider', quelle: 'W' },
};

/** npm-Pakete der Allow-List (Name -> Paket), fuer die Versionsaufloesung ueber die npm-Registry. */
export function katalogNpmPakete(): Record<string, string> {
  const r: Record<string, string> = {};
  for (const [name, s] of Object.entries(KATALOG_ALLOWLIST)) if (s.art === 'npm' && s.paket) r[name] = s.paket;
  return r;
}

export function istKatalogName(wert: string): boolean {
  return Object.prototype.hasOwnProperty.call(KATALOG_ALLOWLIST, wert);
}
