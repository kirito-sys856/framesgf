import type { MoodVector } from "./common.ts";
import type { PairedBundle, TemplateCategory, TemplateItem } from "./template.ts";
import type { VideoAnalysis } from "./videoAnalysis.ts";
import type { EditingSkillCard, SwipeEntry } from "./growth.ts";
import type { SavedDirectorPlan } from "./director.ts";

export interface VaultExportPayload {
  format: "framevault-vault";
  schemaVersion: "2.0.0";
  exportedAt: string;
  templates: TemplateItem[];
  bundles: PairedBundle[];
  analyses: VideoAnalysis[];
  editingSkills?: EditingSkillCard[];
  swipeEntries?: SwipeEntry[];
  directorPlans?: SavedDirectorPlan[];
}

const VALID_CATEGORIES = new Set<TemplateCategory>([
  "typography",
  "transition",
  "filter",
  "motion",
  "layout",
  "sfx_cue",
  "atmosphere",
]);

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function isValidMoodVector(value: unknown): value is MoodVector {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    isFiniteNumber(v.energy) &&
    isFiniteNumber(v.valence) &&
    isFiniteNumber(v.tension) &&
    isFiniteNumber(v.warmth) &&
    isFiniteNumber(v.polish)
  );
}

export function isValidTemplateItem(value: unknown): value is TemplateItem {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.id === "string" &&
    item.id.length > 0 &&
    typeof item.name === "string" &&
    typeof item.category === "string" &&
    VALID_CATEGORIES.has(item.category as TemplateCategory) &&
    isValidMoodVector(item.mood) &&
    Array.isArray(item.lockedFields) &&
    !!item.fieldSource &&
    typeof item.fieldSource === "object" &&
    !!item.params &&
    typeof item.params === "object"
  );
}

export function isValidPairedBundle(value: unknown): value is PairedBundle {
  if (!value || typeof value !== "object") return false;
  const bundle = value as Record<string, unknown>;
  return (
    typeof bundle.id === "string" &&
    bundle.id.length > 0 &&
    typeof bundle.name === "string" &&
    isValidMoodVector(bundle.mood) &&
    !!bundle.slots &&
    typeof bundle.slots === "object" &&
    isFiniteNumber(bundle.compatibilityScore)
  );
}

export function validateVaultExportPayload(
  raw: unknown
): { ok: true; payload: VaultExportPayload } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "File does not contain a valid JSON object." };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.format !== "framevault-vault") {
    return { ok: false, error: 'Missing or invalid format field (expected "framevault-vault").' };
  }
  if (!Array.isArray(obj.templates) || !Array.isArray(obj.bundles)) {
    return { ok: false, error: "Vault JSON must contain templates and bundles arrays." };
  }
  const invalidTemplateIdx = obj.templates.findIndex((t) => !isValidTemplateItem(t));
  if (invalidTemplateIdx !== -1) {
    return { ok: false, error: `Template at index ${invalidTemplateIdx} failed schema validation.` };
  }
  const invalidBundleIdx = obj.bundles.findIndex((b) => !isValidPairedBundle(b));
  if (invalidBundleIdx !== -1) {
    return { ok: false, error: `Bundle at index ${invalidBundleIdx} failed schema validation.` };
  }
  const analyses = Array.isArray(obj.analyses) ? (obj.analyses as VideoAnalysis[]) : [];
  const editingSkills = Array.isArray(obj.editingSkills)
    ? (obj.editingSkills as EditingSkillCard[]).filter(
        (s) => s && typeof s.id === "string" && typeof s.title === "string" && Array.isArray(s.steps)
      )
    : undefined;
  const swipeEntries = Array.isArray(obj.swipeEntries)
    ? (obj.swipeEntries as SwipeEntry[]).filter(
        (e) =>
          e &&
          typeof e.id === "string" &&
          typeof e.medianViews === "number" &&
          typeof e.reelViews === "number"
      )
    : undefined;
  const directorPlans = Array.isArray(obj.directorPlans)
    ? (obj.directorPlans as SavedDirectorPlan[]).filter(
        (p) =>
          p &&
          typeof p.id === "string" &&
          p.audioProfile &&
          p.blueprint &&
          Array.isArray(p.blueprint.segments)
      )
    : undefined;
  return {
    ok: true,
    payload: {
      format: "framevault-vault",
      schemaVersion: "2.0.0",
      exportedAt: typeof obj.exportedAt === "string" ? obj.exportedAt : new Date().toISOString(),
      templates: obj.templates as TemplateItem[],
      bundles: obj.bundles as PairedBundle[],
      analyses,
      ...(editingSkills ? { editingSkills } : {}),
      ...(swipeEntries ? { swipeEntries } : {}),
      ...(directorPlans ? { directorPlans } : {}),
    },
  };
}
