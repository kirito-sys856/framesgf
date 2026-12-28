import test from "node:test";
import assert from "node:assert/strict";
import { mergeVaultData } from "./vaultIO";
import { buildPairedBundleFromTemplates } from "./compatibilityScorer";
import type { PairedBundle, TemplateItem } from "../schemas/template";
import type { VideoAnalysis } from "../schemas/videoAnalysis";

function makeTemplate(id: string, name: string, lockedFields: string[] = []): TemplateItem {
  const now = new Date().toISOString();
  return {
    id,
    schemaVersion: "2.0.0",
    name,
    category: "typography",
    origin: "extracted",
    mood: { energy: 0.6, valence: 0.5, tension: 0.4, warmth: 0.5, polish: 0.7 },
    moodTags: ["clean"],
    tags: ["clean"],
    paletteHex: ["#E5A93C", "#0B0D10"],
    defaultDurationMs: 1200,
    lockedFields,
    fieldSource: lockedFields.length > 0 ? { name: "user" } : { name: "ai" },
    params: { sampleText: name },
    typedSnapshot: {},
    previewHint: { aspectRatio: "9:16" },
    usageCount: 0,
    createdAt: now,
    updatedAt: now,
  };
}

test("mergeVaultData preserves locked templates and locked bundles while reporting exact counts", () => {
  const existingLocked = makeTemplate("t_locked", "User Title", ["name"]);
  const existingUnlocked = makeTemplate("t_open", "Old AI Title", []);
  const incomingLockedOverride = makeTemplate("t_locked", "Overwriting AI Title", []);
  const incomingUnlockedOverride = makeTemplate("t_open", "New AI Title", []);
  const incomingBrandNew = makeTemplate("t_new", "Fresh Item", []);

  const lockedBundle: PairedBundle = {
    ...buildPairedBundleFromTemplates([existingLocked], { id: "b_locked", name: "My Custom Kit" }),
  };
  const incomingBundleOverride: PairedBundle = {
    ...buildPairedBundleFromTemplates([incomingLockedOverride], { id: "b_locked" }),
    name: "Rule Generated Overwrite",
    lockedFields: [],
  };
  const incomingNewBundle: PairedBundle = buildPairedBundleFromTemplates([incomingBrandNew], {
    id: "b_new",
    name: "New Kit",
  });

  const existingAnalyses: VideoAnalysis[] = [];

  const merged = mergeVaultData(
    [existingLocked, existingUnlocked],
    [lockedBundle],
    existingAnalyses,
    {
      format: "framevault-vault",
      schemaVersion: "2.0.0",
      exportedAt: new Date().toISOString(),
      templates: [incomingLockedOverride, incomingUnlockedOverride, incomingBrandNew],
      bundles: [incomingBundleOverride, incomingNewBundle],
      analyses: [],
    }
  );

  assert.equal(merged.addedTemplates, 1);
  assert.equal(merged.updatedTemplates, 1);
  assert.equal(merged.skippedLockedTemplates, 1);
  assert.equal(merged.addedBundles, 1);
  assert.equal(merged.templates.find((t) => t.id === "t_locked")?.name, "User Title");
  assert.equal(merged.templates.find((t) => t.id === "t_open")?.name, "New AI Title");
  assert.equal(merged.bundles.find((b) => b.id === "b_locked")?.name, "My Custom Kit");
});

test("buildPairedBundleFromTemplates generates 200 unique IDs inside a tight loop", () => {
  const sample = makeTemplate("t_1", "Sample");
  const ids = new Set<string>();
  for (let i = 0; i < 200; i++) {
    ids.add(buildPairedBundleFromTemplates([sample]).id);
  }
  assert.equal(ids.size, 200);
});
