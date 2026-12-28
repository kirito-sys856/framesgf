import type { PairedBundle, TemplateItem } from "../schemas/template";
import type { VideoAnalysis } from "../schemas/videoAnalysis";
import { validateVaultExportPayload } from "../schemas/validators";
import type { VaultExportPayload } from "../schemas/validators";

export function serializeVaultExport(
  templates: TemplateItem[],
  bundles: PairedBundle[],
  analyses: VideoAnalysis[]
): string {
  const payload: VaultExportPayload = {
    format: "framevault-vault",
    schemaVersion: "2.0.0",
    exportedAt: new Date().toISOString(),
    templates,
    bundles,
    analyses,
  };
  return JSON.stringify(payload, null, 2);
}

export function parseVaultImport(
  jsonText: string
): { ok: true; payload: VaultExportPayload } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: "Invalid JSON syntax." };
  }
  return validateVaultExportPayload(parsed);
}

/**
 * Merges imported vault items without overwriting user-locked fields on matching IDs.
 */
export function mergeVaultData(
  existingTemplates: TemplateItem[],
  existingBundles: PairedBundle[],
  existingAnalyses: VideoAnalysis[],
  incoming: VaultExportPayload
): {
  templates: TemplateItem[];
  bundles: PairedBundle[];
  analyses: VideoAnalysis[];
  addedTemplates: number;
  updatedTemplates: number;
  skippedLockedTemplates: number;
  addedBundles: number;
  addedAnalyses: number;
} {
  const tplMap = new Map(existingTemplates.map((t) => [t.id, t]));
  let addedTemplates = 0;
  let updatedTemplates = 0;
  let skippedLockedTemplates = 0;

  for (const inc of incoming.templates) {
    const existing = tplMap.get(inc.id);
    if (!existing) {
      tplMap.set(inc.id, inc);
      addedTemplates++;
    } else if (existing.lockedFields.length === 0) {
      tplMap.set(inc.id, inc);
      updatedTemplates++;
    } else {
      skippedLockedTemplates++;
    }
  }

  const bundleMap = new Map(existingBundles.map((b) => [b.id, b]));
  let addedBundles = 0;
  for (const inc of incoming.bundles) {
    const existing = bundleMap.get(inc.id);
    if (!existing) {
      bundleMap.set(inc.id, inc);
      addedBundles++;
    } else if (existing.lockedFields.length === 0) {
      bundleMap.set(inc.id, inc);
    }
  }

  const analysisMap = new Map(existingAnalyses.map((a) => [a.id, a]));
  let addedAnalyses = 0;
  for (const inc of incoming.analyses) {
    if (!analysisMap.has(inc.id)) {
      analysisMap.set(inc.id, inc);
      addedAnalyses++;
    }
  }

  return {
    templates: Array.from(tplMap.values()),
    bundles: Array.from(bundleMap.values()),
    analyses: Array.from(analysisMap.values()),
    addedTemplates,
    updatedTemplates,
    skippedLockedTemplates,
    addedBundles,
    addedAnalyses,
  };
}
