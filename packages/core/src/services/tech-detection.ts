/**
 * MODUL: Technology Detection
 * ZWECK: Erkennt verwendete Frameworks und Bibliotheken in einem Projekt fuer automatische Docs-Indexierung
 *
 * ZWEI WEGE, EINE REGEL (P12-T17):
 *   - detectTechnologiesAusInhalten(manifeste, importe) — der eigentliche Erkenner. Arbeitet NUR auf
 *     uebergebenen Inhalten, kennt kein Dateisystem. Damit laeuft er auch in der REST-API auf Unraid,
 *     wo der PC-Pfad des Projekts nicht existiert (Quelle dort: code_files.content + code_symbols,
 *     siehe context7-automatik.ts).
 *   - detectTechnologies(projectPath) — duenner FS-Wrapper fuer den lokalen MCP-Server: liest die
 *     Manifeste von der Platte und gibt sie an den Inhalts-Erkenner weiter.
 *
 * FILTER: Node-/Python-Importe werden mit bekannten Paketnamen abgeglichen. In Manifesten stehen
 *   direkte Bibliotheken mit ihrer Herkunft; reine Entwicklungsabhängigkeiten erhalten confidence 'low'.
 *
 * INPUT:
 *   - projectPath: string - Absoluter Pfad zum Projektverzeichnis (nur FS-Wrapper)
 *   - manifeste: ManifestInhalt[] - { pfad, inhalt } der Manifest-/Konfigurationsdateien
 *   - importe?: ImportQuelle[] - { modul, endung } aus den Import-Symbolen des Parsers
 *
 * OUTPUT:
 *   - DetectedTechnology[]: Liste mit { name, version?, type, confidence, source }
 *     — type: 'framework' | 'library' | 'language' | 'tool'
 *     — confidence: 'high' (Manifest/Konfig) | 'medium' (nur Import) | 'low' (nur devDependency)
 *     — source: Datei wo gefunden (z.B. "package.json", "requirements.txt", "imports")
 *
 * NEBENEFFEKTE:
 *   - Filesystem: NUR der Wrapper detectTechnologies liest package.json, requirements.txt usw.
 *
 * ABHAENGIGKEITEN: smol-toml (Cargo-/Python-Manifeste), xmldom (Maven POM)
 */

import * as fs from 'fs';
import * as path from 'path';
import { DOMParser } from '@xmldom/xmldom';
import { parse as parseToml } from 'smol-toml';

export interface TechnologieErkennung {
  technologies: DetectedTechnology[];
  quelle: 'pg' | 'dateisystem';
  manifestpfade: string[];
}

export class TechProjektpfadFehlt extends Error {
  constructor() { super('Projekt angeben oder einen lesbaren lokalen Projektpfad verwenden.'); }
}

export interface DetectedTechnology {
  name: string;
  version?: string;
  context7?: false; // Koordinaten ohne Nachweis eines öffentlichen Paketregisters lokal anzeigen.
  type: 'framework' | 'library' | 'language' | 'tool';
  confidence: 'high' | 'medium' | 'low';
  source: string; // Wo gefunden (package.json, imports, etc.)
}

/** Inhalt einer Manifest- oder Konfigurationsdatei (Pfad relativ, nur der Dateiname zaehlt). */
export interface ManifestInhalt {
  pfad: string;
  inhalt: string;
}

/** Ein Import aus code_symbols: Modul-Bezeichner (value) + Dateiendung der importierenden Datei. */
export interface ImportQuelle {
  modul: string;
  endung: string;
}

type TechInfo = { type: DetectedTechnology['type']; displayName?: string };

/** Dateinamen, deren INHALT ausgewertet wird. */
export const MANIFEST_DATEINAMEN: readonly string[] = [
  'package.json',
  'requirements.txt',
  'pyproject.toml',
  'Cargo.toml',
  'go.mod',
  'uv.lock',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
];

/** Dateinamen, deren blosses VORHANDENSEIN eine Technologie belegt. */
const KONFIG_DATEIEN: Record<string, { name: string; type: DetectedTechnology['type']; source: string }> = {
  'tailwind.config.js': { name: 'Tailwind CSS', type: 'library', source: 'tailwind.config' },
  'tailwind.config.ts': { name: 'Tailwind CSS', type: 'library', source: 'tailwind.config' },
  'vite.config.js': { name: 'Vite', type: 'tool', source: 'vite.config' },
  'vite.config.ts': { name: 'Vite', type: 'tool', source: 'vite.config' },
  'next.config.js': { name: 'Next.js', type: 'framework', source: 'next.config' },
  'next.config.mjs': { name: 'Next.js', type: 'framework', source: 'next.config' },
  'tsconfig.json': { name: 'TypeScript', type: 'language', source: 'tsconfig.json' },
  'eslintrc.js': { name: 'ESLint', type: 'tool', source: 'eslintrc.js' },
  '.eslintrc.json': { name: 'ESLint', type: 'tool', source: '.eslintrc.json' },
  '.eslintrc.yml': { name: 'ESLint', type: 'tool', source: '.eslintrc.yml' },
  'eslint.config.js': { name: 'ESLint', type: 'tool', source: 'eslint.config.js' },
  'Dockerfile': { name: 'Docker', type: 'tool', source: 'Dockerfile' },
};

/** Alle Dateinamen, die der Erkenner braucht (Manifeste + Konfig) — fuer die PG-Abfrage. */
export const ERKENNUNGS_DATEINAMEN: readonly string[] = [
  ...MANIFEST_DATEINAMEN,
  ...Object.keys(KONFIG_DATEIEN),
];

// Bekannte Frameworks/Libraries (npm-Paketnamen)
const KNOWN_NODE: Record<string, TechInfo> = {
  // Frontend Frameworks
  'react': { type: 'framework' },
  'vue': { type: 'framework' },
  'angular': { type: 'framework' },
  'svelte': { type: 'framework' },
  'next': { type: 'framework', displayName: 'Next.js' },
  'nuxt': { type: 'framework', displayName: 'Nuxt' },
  'gatsby': { type: 'framework' },
  'remix': { type: 'framework' },
  'astro': { type: 'framework' },

  // Backend Frameworks
  'express': { type: 'framework' },
  'fastify': { type: 'framework' },
  'koa': { type: 'framework' },
  'hono': { type: 'framework' },
  'nestjs': { type: 'framework', displayName: 'NestJS' },

  // Styling
  'tailwindcss': { type: 'library', displayName: 'Tailwind CSS' },
  'styled-components': { type: 'library' },
  '@emotion/react': { type: 'library', displayName: 'Emotion' },
  'sass': { type: 'tool' },

  // State Management
  'redux': { type: 'library' },
  'zustand': { type: 'library' },
  'jotai': { type: 'library' },
  'recoil': { type: 'library' },
  'mobx': { type: 'library' },
  'pinia': { type: 'library' },

  // Testing
  'jest': { type: 'tool' },
  'vitest': { type: 'tool' },
  'playwright': { type: 'tool' },
  'cypress': { type: 'tool' },
  'mocha': { type: 'tool' },

  // Build Tools
  'vite': { type: 'tool' },
  'webpack': { type: 'tool' },
  'esbuild': { type: 'tool' },
  'rollup': { type: 'tool' },
  'turbo': { type: 'tool', displayName: 'Turborepo' },

  // Datenbank/ORM — Client-Bibliotheken unter ihrem PAKETNAMEN, nicht dem des Servers: sonst holt
  // die Context7-Automatik die Server-Doku (PostgreSQL, MySQL, SQLite) fuer ein Projekt, das nur
  // den Client benutzt (P12-T17-Fix 11.10.2026)
  'prisma': { type: 'library' },
  'drizzle-orm': { type: 'library', displayName: 'Drizzle' },
  'typeorm': { type: 'library', displayName: 'TypeORM' },
  'mongoose': { type: 'library' },
  'sequelize': { type: 'library' },
  'pg': { type: 'library', displayName: 'node-postgres' },
  'mysql2': { type: 'library' },
  'better-sqlite3': { type: 'library' },
  'redis': { type: 'library', displayName: 'Redis' },
  'ioredis': { type: 'library' },

  // Vektor-Datenbanken
  '@qdrant/js-client-rest': { type: 'library', displayName: 'Qdrant' },
  'chromadb': { type: 'library', displayName: 'ChromaDB' },
  '@pinecone-database/pinecone': { type: 'library', displayName: 'Pinecone' },
  'weaviate-ts-client': { type: 'library', displayName: 'Weaviate' },

  // AI/LLM SDKs
  '@anthropic-ai/sdk': { type: 'library', displayName: 'Anthropic SDK' },
  'openai': { type: 'library', displayName: 'OpenAI SDK' },
  '@google/generative-ai': { type: 'library', displayName: 'Google AI SDK' },
  'langchain': { type: 'library', displayName: 'LangChain' },
  '@modelcontextprotocol/sdk': { type: 'library', displayName: 'MCP SDK' },

  // API/GraphQL
  'graphql': { type: 'library', displayName: 'GraphQL' },
  '@apollo/client': { type: 'library', displayName: 'Apollo Client' },
  'trpc': { type: 'library', displayName: 'tRPC' },

  // Utilities
  'zod': { type: 'library' },
  'lodash': { type: 'library' },
  'date-fns': { type: 'library' },
  'axios': { type: 'library' },
};

// Bekannte Python-Pakete (Distributions- bzw. Importname)
const KNOWN_PYTHON: Record<string, TechInfo> = {
  'django': { type: 'framework', displayName: 'Django' },
  'flask': { type: 'framework', displayName: 'Flask' },
  'fastapi': { type: 'framework', displayName: 'FastAPI' },
  'pytorch': { type: 'library', displayName: 'PyTorch' },
  'torch': { type: 'library', displayName: 'PyTorch' },
  'tensorflow': { type: 'library', displayName: 'TensorFlow' },
  'numpy': { type: 'library', displayName: 'NumPy' },
  'pandas': { type: 'library', displayName: 'Pandas' },
  'sqlalchemy': { type: 'library', displayName: 'SQLAlchemy' },
  'pytest': { type: 'tool' },
};

// Endungen, deren Importe npm-Pakete sind bzw. Python-Module
const NODE_ENDUNGEN = new Set(['js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'mts', 'cts', 'vue', 'svelte', 'astro']);
const PYTHON_ENDUNGEN = new Set(['py', 'pyi']);

/**
 * Erkennt Technologien in einem Projekt (FS-Wrapper).
 * Liest die Manifeste von der Platte und reicht sie an detectTechnologiesAusInhalten weiter.
 */
export async function detectTechnologies(projectPath: string): Promise<DetectedTechnology[]> {
  try {
    return (await leseLokaleTechnologien(projectPath)).technologies;
  } catch (error) {
    if (error instanceof TechProjektpfadFehlt) return [];
    throw error;
  }
}

export async function leseLokaleTechnologien(projectPath?: string): Promise<TechnologieErkennung> {
  if (!projectPath) throw new TechProjektpfadFehlt();
  try {
    if (!fs.statSync(projectPath).isDirectory()) throw new TechProjektpfadFehlt();
    fs.accessSync(projectPath, fs.constants.R_OK | fs.constants.X_OK);
  } catch {
    throw new TechProjektpfadFehlt();
  }
  const manifeste: ManifestInhalt[] = [];
  const lies = (relativ: string): void => {
    const voll = path.join(projectPath, relativ);
    try {
      if (fs.existsSync(voll) && fs.lstatSync(voll).isFile()) {
        manifeste.push({ pfad: relativ, inhalt: fs.readFileSync(voll, 'utf-8') });
      }
    } catch {
      // Datei nicht lesbar — ueberspringen
    }
  };

  for (const name of ERKENNUNGS_DATEINAMEN) lies(name);

  // Monorepo: Workspace-Packages scannen (nur der FS-Weg braucht das — in PG liegen alle package.json)
  const root = manifeste.find((m) => m.pfad === 'package.json');
  if (root) {
    let workspaces: unknown = [];
    try { workspaces = JSON.parse(root.inhalt).workspaces || []; } catch { workspaces = []; }
    for (const ws of Array.isArray(workspaces) ? workspaces : []) {
      if (typeof ws !== 'string') continue;
      const wsBase = ws.replace(/\/\*$/, '');
      const wsDir = path.join(projectPath, wsBase);
      try {
        if (fs.existsSync(wsDir) && fs.statSync(wsDir).isDirectory()) {
          for (const entry of fs.readdirSync(wsDir)) {
            lies(path.join(wsBase, entry, 'package.json'));
          }
        }
      } catch {
        // Workspace-Verzeichnis nicht lesbar
      }
    }
  }


  // Im lokalen Workspace die Mitglieder auch unter verschachtelten Verzeichnissen lesen.
  // Weder Build-Artefakte noch symbolische Links verfolgen.
  if (manifeste.some((m) => m.pfad === 'Cargo.toml')) {
    const ordner = [''];
    const ignoriert = new Set(['target', 'node_modules', 'vendor']);
    for (let besucht = 0; ordner.length > 0 && besucht < 4096; besucht++) {
      const rel = ordner.pop()!;
      if (rel) lies(path.join(rel, 'Cargo.toml'));
      try {
        for (const eintrag of fs.readdirSync(path.join(projectPath, rel), { withFileTypes: true })) {
          if (eintrag.isDirectory() && !eintrag.name.startsWith('.') && !ignoriert.has(eintrag.name)) {
            ordner.push(path.join(rel, eintrag.name));
          }
        }
      } catch { /* Unlesbares Verzeichnis ueberspringen. */ }
    }
  }

  return { technologies: detectTechnologiesAusInhalten(manifeste), quelle: 'dateisystem',
    manifestpfade: [...new Set(manifeste.map((m) => m.pfad))].sort() };
}

/**
 * Erkennt Technologien aus Datei-INHALTEN — ohne Dateisystem.
 * Manifeste werden am Dateinamen erkannt (egal in welchem Unterordner), Importe ergaenzen mit
 * confidence 'medium' (Bibliothek wird benutzt, steht aber in keinem gefundenen Manifest).
 */

function tabelle(wert: unknown): Record<string, unknown> {
  return wert !== null && typeof wert === 'object' && !Array.isArray(wert)
    ? wert as Record<string, unknown> : {};
}

function liesToml(inhalt: string): Record<string, unknown> {
  try { return tabelle(parseToml(inhalt)); } catch { return {}; }
}

function versionVon(wert: unknown): string | undefined {
  return typeof wert === 'string' && /^[0-9v*^~<>=!,+ .a-z-]{1,100}$/i.test(wert) ? wert : undefined;
}

function crateTechnologien(daten: Record<string, unknown>, pfad: string): DetectedTechnology[] {
  const pkg = tabelle(daten.package);
  const workspace = tabelle(daten.workspace);
  const technologies: DetectedTechnology[] = [{
    name: 'rust', type: 'language', confidence: 'high', source: pfad,
    version: versionVon(pkg['rust-version'] ?? tabelle(workspace.package)['rust-version']),
  }];
  if (Object.hasOwn(daten, 'workspace')) {
    technologies.push({ name: 'Cargo workspace', type: 'tool', confidence: 'high', source: pfad });
  }
  const sektionen = [daten, ...Object.values(tabelle(daten.target)).map(tabelle)];
  for (const [deps, confidence] of [
    [workspace.dependencies, 'high'],
    ...sektionen.flatMap((sektion) => [
      [sektion.dependencies, 'high'], [sektion['build-dependencies'], 'low'], [sektion['dev-dependencies'], 'low'],
    ] as const),
  ] as ReadonlyArray<readonly [unknown, DetectedTechnology['confidence']]>) {
    for (const [key, wert] of Object.entries(tabelle(deps))) {
      const dep = tabelle(wert);
      if (dep.path !== undefined || dep.git !== undefined || dep.registry !== undefined || dep.workspace === true) continue;
      const name = typeof dep.package === 'string' ? dep.package : key;
      const version = versionVon(typeof wert === 'string' ? wert : dep.version);
      if (!version || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(name)) continue;
      technologies.push({ name, version, type: 'library', confidence, source: pfad });
    }
  }
  return technologies;
}

function goTechnologien(inhalt: string, pfad: string): DetectedTechnology[] {
  const version = inhalt.match(/^go\s+([0-9.]+)\s*$/m)?.[1];
  const technologies: DetectedTechnology[] = [{ name: 'go', version, type: 'language', confidence: 'high', source: pfad }];
  let block = false;
  for (const zeile of inhalt.split('\n')) {
    const text = zeile.trim();
    if (/^require\s*\($/.test(text)) { block = true; continue; }
    if (text === ')') { block = false; continue; }
    const match = (block ? text : text.match(/^require\s+(.+)/)?.[1])
      ?.match(/^([a-z0-9.-]+(?:\/[a-z0-9_.-]+)+)\s+(v[0-9][a-z0-9.+-]*)(?:\s*(\/\/.*))?$/i);
    if (!match) continue;
    const [, name, version, kommentar] = match;
    technologies.push({
      name, version, type: 'library', confidence: kommentar?.startsWith('// indirect') ? 'low' : 'high',
      source: pfad, context7: false,
    });
  }
  return technologies;
}

interface ManifestXmlKnoten {
  nodeName: string;
  childNodes: ArrayLike<ManifestXmlKnoten>;
  textContent: string | null;
}

function jvmTechnologien(inhalt: string, pfad: string, format: string): DetectedTechnology[] {
  const technologies: DetectedTechnology[] = [{ name: 'Java', type: 'language', confidence: 'high', source: pfad }];
  const add = (gruppe: string, artifact: string, version?: string, dev = false): void => {
    if (!/^[a-z0-9][a-z0-9_.-]*$/i.test(gruppe) || !/^[a-z0-9][a-z0-9_.-]*$/i.test(artifact)) return;
    technologies.push({
      name: gruppe + ':' + artifact, version: versionVon(version), type: 'library',
      confidence: dev ? 'low' : 'high', source: pfad, context7: false,
    });
  };
  if (format === 'pom.xml') {
    // POMs brauchen fuer direkte Koordinaten weder Entitaeten noch externe Ressourcen.
    if (/<!DOCTYPE/i.test(inhalt)) return technologies;
    try {
      const root = new DOMParser({ onError(level: string, message: string) {
        if (level !== 'warning') throw new Error(message);
      } }).parseFromString(inhalt, 'application/xml').documentElement as ManifestXmlKnoten | null;
      const deps = Array.from(root?.childNodes ?? []).find((node) => node.nodeName === 'dependencies');
      for (const dep of Array.from(deps?.childNodes ?? [])) {
        if (dep.nodeName !== 'dependency') continue;
        const lies = (feld: string) => Array.from(dep.childNodes)
          .find((node) => node.nodeName === feld)?.textContent?.trim() ?? '';
        add(lies('groupId'), lies('artifactId'), lies('version'), lies('scope') === 'test');
      }
    } catch { /* Andere Manifeste weiter auswerten. */ }
  } else {
    if (/\bkotlin\s*\(|org\.jetbrains\.kotlin/.test(inhalt)) {
      technologies.push({ name: 'Kotlin', type: 'language', confidence: 'high', source: pfad });
    }
    const text = inhalt.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const [, konfig, gruppe, artifact, version] of text.matchAll(
      /^\s*(implementation|api|runtimeOnly|compileOnly|testImplementation|testRuntimeOnly)\s*\(?\s*["']([^:'"\s]+):([^:'"\s]+)(?::([^:'"\s]+))?["']/gm,
    )) add(gruppe, artifact, version, konfig.startsWith('test'));
  }
  return technologies;
}

export function detectTechnologiesAusInhalten(
  manifeste: ManifestInhalt[],
  importe: ImportQuelle[] = [],
): DetectedTechnology[] {
  const technologies: DetectedTechnology[] = [];
  const locks = new Map(manifeste.filter((m) => /(?:^|[/\\])uv\.lock$/.test(m.pfad))
    .map((m) => [m.pfad.replace(/uv\.lock$/, 'pyproject.toml'), liesToml(m.inhalt).package] as const));

  for (const m of manifeste) {
    const name = m.pfad.split(/[/\\]/).pop() ?? m.pfad;
    switch (name) {
      case 'package.json': {
        try {
          technologies.push(...detectFromPackageJson(JSON.parse(m.inhalt)));
        } catch {
          // Kaputtes package.json — nicht abbrechen, restliche Manifeste zaehlen weiter
        }
        break;
      }
      case 'requirements.txt':
        technologies.push(...detectFromRequirements(m.inhalt));
        break;
      case 'pyproject.toml':
        technologies.push(...detectFromPyproject(m.inhalt, m.pfad, locks.get(m.pfad)));
        break;
      case 'Cargo.toml':
        technologies.push(...crateTechnologien(liesToml(m.inhalt), m.pfad));
        break;
      case 'go.mod':
        technologies.push(...goTechnologien(m.inhalt, m.pfad));
        break;
      case 'uv.lock':
        technologies.push({ name: 'Python', type: 'language', confidence: 'high', source: m.pfad });
        break;
      case 'pom.xml':
      case 'build.gradle':
      case 'build.gradle.kts':
        technologies.push(...jvmTechnologien(m.inhalt, m.pfad, name));
        break;
      default: {
        const konfig = KONFIG_DATEIEN[name];
        if (konfig) {
          technologies.push({ name: konfig.name, type: konfig.type, confidence: 'high', source: konfig.source });
        }
      }
    }
  }

  technologies.push(...detectFromImports(importe));

  // Duplikate entfernen
  return deduplicateTechnologies(technologies);
}

/** Ordnet einen npm-Paketnamen einem bekannten Eintrag zu (gleiche Regel wie fuer package.json). */
function ordneNodePaketZu(dep: string): { key: string; info: TechInfo } | null {
  const depName = dep.replace('@', '').split('/')[0];
  for (const [techKey, techInfo] of Object.entries(KNOWN_NODE)) {
    if (dep === techKey || dep.startsWith(`@${techKey}/`) || depName === techKey) {
      return { key: techKey, info: techInfo };
    }
  }
  return null;
}

/**
 * Erkennt Technologien aus package.json
 */
function detectFromPackageJson(packageJson: any): DetectedTechnology[] {
  const technologies: DetectedTechnology[] = [];
  const deps: Record<string, unknown> = packageJson?.dependencies ?? {};
  const allDeps: Record<string, unknown> = {
    ...packageJson?.devDependencies,
    ...deps,
  };

  for (const [dep, version] of Object.entries(allDeps)) {
    const treffer = ordneNodePaketZu(dep);
    if (treffer) {
      // Eine Bibliothek, die NUR als devDependency auftaucht (Typen, Test-Helfer, Build-Zubehoer),
      // gehoert nicht zur Laufzeit -> confidence 'low' (die Context7-Automatik ignoriert sie).
      // Frameworks und Tools zaehlen auch als devDependency voll.
      const nurDev = !(dep in deps);
      technologies.push({
        name: treffer.info.displayName || treffer.key,
        version: typeof version === 'string' ? cleanVersion(version) : undefined,
        type: treffer.info.type,
        confidence: nurDev && treffer.info.type === 'library' ? 'low' : 'high',
        source: 'package.json',
      });
    }
  }

  // TypeScript erkennen
  const typescript = allDeps['typescript'];
  if (typeof typescript === 'string') {
    technologies.push({
      name: 'TypeScript',
      version: cleanVersion(typescript),
      type: 'language',
      confidence: 'high',
      source: 'package.json',
    });
  }

  return technologies;
}

/**
 * Erkennt Technologien aus requirements.txt
 */
function detectFromRequirements(requirements: string): DetectedTechnology[] {
  const technologies: DetectedTechnology[] = [];
  const lines = requirements.split('\n');

  for (const line of lines) {
    const trimmed = line.trim().toLowerCase();
    if (!trimmed || trimmed.startsWith('#')) continue;

    for (const [techKey, techInfo] of Object.entries(KNOWN_PYTHON)) {
      if (trimmed.startsWith(techKey)) {
        const versionMatch = trimmed.match(/[=<>]+(.+)/);
        technologies.push({
          name: techInfo.displayName || techKey,
          version: versionMatch ? versionMatch[1].trim() : undefined,
          type: techInfo.type,
          confidence: 'high',
          source: 'requirements.txt',
        });
        break;
      }
    }
  }

  // Python als Sprache hinzufuegen
  if (technologies.length > 0) {
    technologies.push({
      name: 'Python',
      type: 'language',
      confidence: 'high',
      source: 'requirements.txt',
    });
  }

  return technologies;
}

/** Erkennt direkte Python-Abhaengigkeiten; uv.lock liefert nur deren aufgeloeste Versionen. */
function detectFromPyproject(inhalt: string, pfad: string, lock: unknown): DetectedTechnology[] {
  const daten = liesToml(inhalt);
  const projekt = tabelle(daten.project);
  const tool = tabelle(daten.tool);
  const poetry = tabelle(tabelle(tool.poetry).dependencies);
  const uvQuellen = tabelle(tabelle(tool.uv).sources);
  const technologies: DetectedTechnology[] = [{
    name: 'Python', type: 'language', confidence: 'high', source: pfad,
    version: versionVon(projekt['requires-python'] ?? poetry.python),
  }];
  const canonical = (name: string) => name.toLowerCase().replace(/[-_.]+/g, '-');
  const gelockt = new Map<string, Set<string>>();
  if (Array.isArray(lock)) {
    for (const paket of lock.map(tabelle)) {
      if (typeof paket.name !== 'string') continue;
      const version = versionVon(paket.version);
      if (!version) continue;
      const name = canonical(paket.name);
      const versionen = gelockt.get(name) ?? new Set<string>();
      versionen.add(version);
      gelockt.set(name, versionen);
    }
  }

  const add = (rohName: string, version?: string, privat = false): void => {
    const name = canonical(rohName);
    if (!/^[a-z0-9][a-z0-9-]{0,99}$/.test(name) || name === 'python') return;
    const info = Object.hasOwn(KNOWN_PYTHON, name) ? KNOWN_PYTHON[name] : undefined;
    const versionen = gelockt.get(name);
    technologies.push({
      name: info?.displayName ?? name, type: info?.type ?? 'library', confidence: 'high', source: pfad,
      version: versionen?.size === 1 ? [...versionen][0] : version,
      ...(!info || privat || Object.keys(uvQuellen).some((key) => canonical(key) === name) ? { context7: false as const } : {}),
    });
  };
  if (Array.isArray(projekt.dependencies)) {
    for (const dep of projekt.dependencies) {
      if (typeof dep !== 'string') continue;
      const [kennung] = dep.split(';', 1);
      const match = kennung.match(/^\s*([a-z0-9_.-]+)(?:\[[^\]]+\])?\s*(.*)$/i);
      if (match) add(match[1], versionVon(match[2].trim()), match[2].trim().startsWith('@'));
    }
  }
  for (const [name, wert] of Object.entries(poetry)) {
    const dep = tabelle(wert);
    add(name, versionVon(typeof wert === 'string' ? wert : dep.version), !!(dep.git || dep.path || dep.url || dep.source));
  }
  return technologies;
}

/**
 * Erkennt Technologien aus Import-Symbolen (code_symbols, symbol_type 'import', value = Modul).
 * Relative Importe und node:-Builtins zaehlen nicht. Nur bekannte Pakete, damit die Liste begrenzt bleibt.
 */
function detectFromImports(importe: ImportQuelle[]): DetectedTechnology[] {
  const technologies: DetectedTechnology[] = [];

  for (const imp of importe) {
    const modul = imp.modul.trim();
    if (!modul || modul.startsWith('.') || modul.startsWith('/')) continue;
    const endung = imp.endung.toLowerCase();

    if (NODE_ENDUNGEN.has(endung)) {
      if (modul.startsWith('node:')) continue;
      // Paketname: "@scope/name/unterpfad" -> "@scope/name", "name/unterpfad" -> "name"
      const teile = modul.split('/');
      const paket = modul.startsWith('@') ? teile.slice(0, 2).join('/') : teile[0];
      const treffer = ordneNodePaketZu(paket);
      if (treffer) {
        technologies.push({
          name: treffer.info.displayName || treffer.key,
          type: treffer.info.type,
          confidence: 'medium',
          source: 'imports',
        });
      }
    } else if (PYTHON_ENDUNGEN.has(endung)) {
      const paket = modul.split('.')[0].toLowerCase();
      const info = KNOWN_PYTHON[paket];
      if (info) {
        technologies.push({ name: info.displayName || paket, type: info.type, confidence: 'medium', source: 'imports' });
      }
    }
  }

  return technologies;
}

/**
 * Bereinigt Versionsstrings
 */
function cleanVersion(version: string): string {
  return version.replace(/[\^~>=<]/g, '').trim();
}

/**
 * Entfernt Duplikate und behaelt die mit hoechster Confidence
 */
function deduplicateTechnologies(technologies: DetectedTechnology[]): DetectedTechnology[] {
  const map = new Map<string, DetectedTechnology>();

  for (const tech of technologies) {
    const key = `${tech.type === 'language' ? 'sprache:' : ''}${tech.name.toLowerCase()}`;
    const existing = map.get(key);

    if (!existing || getConfidenceScore(tech.confidence) > getConfidenceScore(existing.confidence)
        || (tech.confidence === existing.confidence && tech.version && !existing.version)) {
      map.set(key, tech);
    }
  }

  return Array.from(map.values());
}

function getConfidenceScore(confidence: DetectedTechnology['confidence']): number {
  switch (confidence) {
    case 'high': return 3;
    case 'medium': return 2;
    case 'low': return 1;
    default: return 0;
  }
}
