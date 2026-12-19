/**
 * Synapse MCP - Technology Detection Tools
 * Erkennt und verwaltet Projekt-Technologien
 */

import {
  detectTechnologies as coreDetectTechnologies,
  leseLokaleTechnologien, leseProjektTechnologienAusPg, TechProjektpfadFehlt,
  indexProjectTechnologies,
  isFrameworkCached,
  indexFrameworkDocs,
} from '@synapse/core';
import type { DetectedTechnology, TechnologieErkennung } from '@synapse/core';

/**
 * Erkennt verwendete Technologien in einem Projekt
 */
export async function detectProjectTechnologies(
  projectPath?: string,
  project?: string,
): Promise<{ success: boolean; technologies: DetectedTechnology[]; summary: string; error?: string }
    & Partial<Pick<TechnologieErkennung, 'quelle' | 'manifestpfade'>>> {
  try {
    const daten = await leseLokaleTechnologien(projectPath).catch((error: unknown) => {
      if (!(error instanceof TechProjektpfadFehlt) || !project) throw error;
      return leseProjektTechnologienAusPg(project);
    });
    const { technologies } = daten;

    const summary = technologies.length > 0
      ? `${technologies.length} Technologien erkannt:\n` +
        technologies.map(t => `- ${t.name}${t.version ? ` v${t.version}` : ''} (${t.type})`).join('\n')
      : 'Keine Technologien erkannt';

    return {
      success: true,
      ...daten,
      summary,
    };
  } catch (error) {
    return {
      success: false,
      technologies: [],
      summary: error instanceof TechProjektpfadFehlt ? error.message : `Fehler: ${error}`,
      ...(error instanceof TechProjektpfadFehlt ? { error: 'projektpfad_nicht_lesbar' } : {}),
    };
  }
}

/**
 * Indexiert Dokumentation für erkannte Technologien
 */
export async function indexTechDocs(
  projectPath: string,
  forceReindex: boolean = false
): Promise<{
  success: boolean;
  technologies: DetectedTechnology[];
  indexed: number;
  cached: number;
  message: string;
}> {
  try {
    // Erst Technologien erkennen
    const technologies = await coreDetectTechnologies(projectPath);

    if (technologies.length === 0) {
      return {
        success: true,
        technologies: [],
        indexed: 0,
        cached: 0,
        message: 'Keine Technologien erkannt - nichts zu indexieren',
      };
    }

    // Dokumentation indexieren
    const result = await indexProjectTechnologies(technologies, forceReindex);

    return {
      success: true,
      technologies,
      indexed: result.indexed,
      cached: result.cached,
      message: `${result.indexed} Docs indexiert, ${result.cached} bereits gecacht`,
    };
  } catch (error) {
    return {
      success: false,
      technologies: [],
      indexed: 0,
      cached: 0,
      message: `Fehler: ${error}`,
    };
  }
}

/**
 * Prüft ob Docs für ein Framework gecacht sind
 */
export async function checkDocsCache(
  framework: string,
  version?: string
): Promise<{
  framework: string;
  version?: string;
  cached: boolean;
}> {
  const cached = await isFrameworkCached(framework, version);

  return {
    framework,
    version,
    cached,
  };
}

/**
 * Indexiert Docs für ein spezifisches Framework
 */
export async function indexSingleFramework(
  framework: string,
  version?: string,
  forceReindex: boolean = false
): Promise<{
  success: boolean;
  framework: string;
  indexed: number;
  cached: boolean;
  message: string;
}> {
  try {
    const result = await indexFrameworkDocs(framework, version, forceReindex);

    return {
      success: true,
      framework,
      indexed: result.indexed,
      cached: result.cached,
      message: result.cached
        ? `${framework} bereits gecacht`
        : `${result.indexed} Docs für ${framework} indexiert`,
    };
  } catch (error) {
    return {
      success: false,
      framework,
      indexed: 0,
      cached: false,
      message: `Fehler: ${error}`,
    };
  }
}
