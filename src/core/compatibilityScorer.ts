import type { CompatibilityBreakdown, PairedBundle, TemplateCategory, TemplateItem } from "../schemas/template";
import { averageMoodVectors, deriveMoodTags, moodDistance } from "./mood.ts";

function hexToRgb(hex: string): [number, number, number] | null {
  const clean = hex.replace("#", "").trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return [r, g, b];
}

function rgbDistanceNormalized(a: [number, number, number], b: [number, number, number]): number {
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt(dr * dr + dg * dg + db * db) / Math.sqrt(255 * 255 * 3);
}

/**
 * Pure-code rhythmic pacing alignment:
 * Groups short-form items BY CATEGORY (never pooling a 200ms SFX transient
 * against a 4000ms camera push-in) and rewards shared sourceAnalysisId coherence.
 */
function computePacingAlignment(items: TemplateItem[]): number {
  // Items from the same extracted video share the same editorial cut rhythm
  const sourceIds = new Set(items.map((i) => i.sourceAnalysisId).filter((s): s is string => Boolean(s)));
  const allSameSource = sourceIds.size === 1 && items.every((i) => Boolean(i.sourceAnalysisId));
  if (allSameSource) {
    return 94;
  }

  const byCategory: Record<"transition" | "motion" | "sfx_cue", number[]> = {
    transition: [],
    motion: [],
    sfx_cue: [],
  };

  for (const item of items) {
    if (item.category === "transition" || item.category === "motion" || item.category === "sfx_cue") {
      byCategory[item.category].push(Math.max(100, item.defaultDurationMs));
    }
  }

  const scores: number[] = [];
  for (const durations of Object.values(byCategory)) {
    if (durations.length < 2) continue;
    // Compare using log-ratio spread so natural timing tiers (e.g., 250ms vs 500ms) aren't over-penalized
    const logVals = durations.map((d) => Math.log(d));
    const mean = logVals.reduce((a, b) => a + b, 0) / logVals.length;
    const std = Math.sqrt(logVals.reduce((a, x) => a + Math.pow(x - mean, 2), 0) / logVals.length);
    scores.push(Math.max(55, Math.min(100, Math.round((1 - std * 0.35) * 100))));
  }

  // Also check cross-category tempo sanity: transitions shouldn't be way longer than motions
  const avgTransition =
    byCategory.transition.length > 0
      ? byCategory.transition.reduce((a, b) => a + b, 0) / byCategory.transition.length
      : null;
  const avgMotion =
    byCategory.motion.length > 0
      ? byCategory.motion.reduce((a, b) => a + b, 0) / byCategory.motion.length
      : null;
  if (avgTransition !== null && avgMotion !== null) {
    const ratioPenalty = avgTransition > avgMotion ? 15 : 0;
    scores.push(Math.max(55, 95 - ratioPenalty));
  }

  if (scores.length === 0) {
    return 86;
  }

  return Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
}

/**
 * Pure-code mathematical compatibility scoring for TemplateItem sets.
 * Zero Gemini API calls.
 */
export function scoreTemplateBundle(items: TemplateItem[]): {
  compatibilityScore: number;
  scoreBreakdown: CompatibilityBreakdown;
} {
  if (items.length === 0) {
    return {
      compatibilityScore: 0,
      scoreBreakdown: {
        moodHarmony: 0,
        pacingAlignment: 0,
        paletteCohesion: 0,
        coverageScore: 0,
      },
    };
  }

  // 1. Mood harmony (inverse average pairwise MoodVector distance)
  let moodHarmony = 100;
  if (items.length > 1) {
    let totalDist = 0;
    let pairs = 0;
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        totalDist += moodDistance(items[i].mood, items[j].mood);
        pairs++;
      }
    }
    moodHarmony = Math.round(Math.max(0, 1 - totalDist / pairs) * 100);
  }

  // 2. Pacing alignment (category-grouped rhythmic variance + same-source awareness)
  const pacingAlignment = computePacingAlignment(items);

  // 3. Palette cohesion (average primary swatch similarity)
  const primarySwatches = items
    .map((t) => t.paletteHex[0])
    .filter((h): h is string => Boolean(h))
    .map(hexToRgb)
    .filter((rgb): rgb is [number, number, number] => rgb !== null);
  let paletteCohesion = 75;
  if (primarySwatches.length >= 2) {
    let sum = 0;
    let pairs = 0;
    for (let i = 0; i < primarySwatches.length; i++) {
      for (let j = i + 1; j < primarySwatches.length; j++) {
        const d = rgbDistanceNormalized(primarySwatches[i], primarySwatches[j]);
        const harmony = d < 0.08 ? 0.92 : 1 - Math.abs(d - 0.35);
        sum += Math.max(0.25, Math.min(1, harmony));
        pairs++;
      }
    }
    paletteCohesion = Math.round((sum / pairs) * 100);
  }

  // 4. Slot coverage across the 7 core categories
  const distinctCategories = new Set(items.map((t) => t.category));
  const coverageScore = Math.round((distinctCategories.size / 7) * 100);

  const compatibilityScore = Math.round(
    moodHarmony * 0.4 +
      pacingAlignment * 0.2 +
      paletteCohesion * 0.2 +
      coverageScore * 0.2
  );

  return {
    compatibilityScore,
    scoreBreakdown: {
      moodHarmony,
      pacingAlignment,
      paletteCohesion,
      coverageScore,
    },
  };
}

export function createRuleGeneratedBundleName(moodTags: string[], sourceTitle?: string): string {
  const lead = moodTags.slice(0, 2).map((t) => t.replace(/-/g, " "));
  const capitalized = lead
    .map((w) => w.replace(/\b\w/g, (c) => c.toUpperCase()))
    .join(" · ");
  if (sourceTitle) {
    return `${sourceTitle} — ${capitalized || "Kit"}`;
  }
  return capitalized ? `${capitalized} Bundle` : "Custom Mood Bundle";
}

/**
 * Prevents auto-built bundles from dumping every single extracted item at once.
 * Keeps a balanced starter kit per category while preserving all user picks when curate=false.
 */
function curateStarterKit(items: TemplateItem[]): TemplateItem[] {
  const limits: Record<TemplateCategory, number> = {
    layout: 1,
    typography: 1,
    filter: 1,
    atmosphere: 1,
    transition: 3,
    motion: 3,
    sfx_cue: 4,
  };
  const counts = new Map<TemplateCategory, number>();
  const kept: TemplateItem[] = [];
  for (const item of items) {
    const used = counts.get(item.category) ?? 0;
    if (used < limits[item.category]) {
      counts.set(item.category, used + 1);
      kept.push(item);
    }
  }
  return kept;
}

export function buildPairedBundleFromTemplates(
  items: TemplateItem[],
  options?: { id?: string; name?: string; sourceTitle?: string; description?: string; curate?: boolean }
): PairedBundle {
  const workingSet = options?.curate ? curateStarterKit(items) : items;
  const now = new Date().toISOString();
  const mood = averageMoodVectors(workingSet.map((i) => i.mood));
  const moodTags = deriveMoodTags(mood);
  const { compatibilityScore, scoreBreakdown } = scoreTemplateBundle(workingSet);

  const slots: PairedBundle["slots"] = {
    layoutId: workingSet.find((i) => i.category === "layout")?.id,
    typographyId: workingSet.find((i) => i.category === "typography")?.id,
    transitionIds: workingSet.filter((i) => i.category === "transition").map((i) => i.id),
    filterId: workingSet.find((i) => i.category === "filter")?.id,
    motionIds: workingSet.filter((i) => i.category === "motion").map((i) => i.id),
    sfxIds: workingSet.filter((i) => i.category === "sfx_cue").map((i) => i.id),
    atmosphereId: workingSet.find((i) => i.category === "atmosphere")?.id,
  };

  const ruleName = options?.name?.trim() || createRuleGeneratedBundleName(moodTags, options?.sourceTitle);

  const uniqueSuffix =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 12)
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

  return {
    id: options?.id ?? `bundle_${uniqueSuffix}`,
    schemaVersion: "2.0.0",
    name: ruleName,
    namingSource: options?.name ? "user_custom" : "rule_generated",
    description:
      options?.description ??
      `Paired kit covering ${new Set(workingSet.map((i) => i.category)).size} of 7 layers (${moodTags.join(", ")}).`,
    mood,
    moodTags,
    slots,
    compatibilityScore,
    scoreBreakdown,
    lockedFields: options?.name ? ["name"] : [],
    fieldSource: {
      name: options?.name ? "user" : "default",
      mood: "default",
    },
    createdAt: now,
    updatedAt: now,
  };
}

export function findBestMoodMatches(
  anchor: TemplateItem,
  pool: TemplateItem[],
  limit = 6
): Array<{ item: TemplateItem; matchScore: number }> {
  return pool
    .filter((candidate) => candidate.id !== anchor.id && candidate.category !== anchor.category)
    .map((candidate) => {
      const dist = moodDistance(anchor.mood, candidate.mood);
      const matchScore = Math.round(Math.max(0, 1 - dist) * 100);
      return { item: candidate, matchScore };
    })
    .sort((a, b) => b.matchScore - a.matchScore)
    .slice(0, limit);
}
