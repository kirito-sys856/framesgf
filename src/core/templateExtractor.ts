import type { FieldSource, MoodVector } from "../schemas/common";
import type { TemplateCategory, TemplateItem, TemplateParamValue } from "../schemas/template";
import type {
  GeminiVideoAnalysisPayload,
  KineticMotionCue,
  MotionKeyframe,
  SpringConfig,
  VideoAnalysis,
  VideoLocalStats,
} from "../schemas/videoAnalysis";
import { DEFAULT_SAFE_ZONE, computeGridCellRects } from "./gridMath";
import { deriveMoodTags, normalizeMoodVector } from "./mood";

export const DEFAULT_TARGET_LUFS = -14;
export const DEFAULT_FONT_CONFIDENCE = 0.55;
export const DEFAULT_SPRING_CONFIG: SpringConfig = {
  stiffness: 240,
  damping: 26,
  mass: 1,
};

const FONT_FALLBACKS: Record<string, string[]> = {
  sans: ["Plus Jakarta Sans", "system-ui", "sans-serif"],
  serif: ["Georgia", "Cambria", "serif"],
  display: ["Plus Jakarta Sans", "Impact", "sans-serif"],
  mono: ["IBM Plex Mono", "ui-monospace", "monospace"],
  handwritten: ["cursive", "sans-serif"],
};

export function dedupeHexPalette(hexList: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of hexList) {
    if (typeof raw !== "string") continue;
    const normalized = raw.trim().toUpperCase();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

function toTitleCase(input: string): string {
  return input
    .trim()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function uniqueName(candidate: string, used: Set<string>, fallbackSuffix: string): string {
  const clean = candidate.trim();
  if (!used.has(clean.toLowerCase())) {
    used.add(clean.toLowerCase());
    return clean;
  }
  const withSuffix = `${clean} · ${fallbackSuffix}`;
  if (!used.has(withSuffix.toLowerCase())) {
    used.add(withSuffix.toLowerCase());
    return withSuffix;
  }
  let n = 2;
  while (used.has(`${clean} ${n}`.toLowerCase())) n++;
  const finalName = `${clean} ${n}`;
  used.add(finalName.toLowerCase());
  return finalName;
}

export function deriveDefaultKeyframes(
  motionType: KineticMotionCue["motionType"],
  intensity: number
): MotionKeyframe[] {
  const k = Math.max(0.05, Math.min(1, Number.isFinite(intensity) ? intensity : 0.4));
  switch (motionType) {
    case "push-in":
      return [
        { t: 0, x: 0, y: 0, scale: 1, rotationDeg: 0, opacity: 1, blurPx: 0 },
        { t: 1, x: 0, y: 0, scale: Number((1 + k * 0.2).toFixed(3)), rotationDeg: 0, opacity: 1, blurPx: 0 },
      ];
    case "pull-out":
      return [
        { t: 0, x: 0, y: 0, scale: Number((1 + k * 0.2).toFixed(3)), rotationDeg: 0, opacity: 1, blurPx: 0 },
        { t: 1, x: 0, y: 0, scale: 1, rotationDeg: 0, opacity: 1, blurPx: 0 },
      ];
    case "pan":
      return [
        { t: 0, x: Number((-k * 0.08).toFixed(3)), y: 0, scale: 1.05, rotationDeg: 0, opacity: 1, blurPx: 0 },
        { t: 1, x: Number((k * 0.08).toFixed(3)), y: 0, scale: 1.05, rotationDeg: 0, opacity: 1, blurPx: 0 },
      ];
    case "bounce":
      return [
        { t: 0, x: 0, y: Number((k * 0.08).toFixed(3)), scale: 0.92, rotationDeg: 0, opacity: 0, blurPx: 2 },
        { t: 0.65, x: 0, y: Number((-k * 0.02).toFixed(3)), scale: 1.04, rotationDeg: 0, opacity: 1, blurPx: 0 },
        { t: 1, x: 0, y: 0, scale: 1, rotationDeg: 0, opacity: 1, blurPx: 0 },
      ];
    case "shake":
      return [
        { t: 0, x: 0, y: 0, scale: 1, rotationDeg: 0, opacity: 1, blurPx: 0 },
        { t: 0.25, x: Number((k * 0.03).toFixed(3)), y: Number((-k * 0.02).toFixed(3)), scale: 1, rotationDeg: Number((k * 2).toFixed(2)), opacity: 1, blurPx: 0 },
        { t: 0.5, x: Number((-k * 0.03).toFixed(3)), y: Number((k * 0.02).toFixed(3)), scale: 1, rotationDeg: Number((-k * 2).toFixed(2)), opacity: 1, blurPx: 0 },
        { t: 0.75, x: Number((k * 0.015).toFixed(3)), y: 0, scale: 1, rotationDeg: Number((k * 1).toFixed(2)), opacity: 1, blurPx: 0 },
        { t: 1, x: 0, y: 0, scale: 1, rotationDeg: 0, opacity: 1, blurPx: 0 },
      ];
    case "orbit":
      return [
        { t: 0, x: 0, y: 0, scale: 1, rotationDeg: Number((-k * 4).toFixed(2)), opacity: 1, blurPx: 0 },
        { t: 0.5, x: Number((k * 0.03).toFixed(3)), y: Number((-k * 0.02).toFixed(3)), scale: 1.04, rotationDeg: Number((k * 4).toFixed(2)), opacity: 1, blurPx: 0 },
        { t: 1, x: 0, y: 0, scale: 1, rotationDeg: Number((-k * 4).toFixed(2)), opacity: 1, blurPx: 0 },
      ];
    case "parallax":
      return [
        { t: 0, x: 0, y: Number((k * 0.06).toFixed(3)), scale: 1.06, rotationDeg: 0, opacity: 1, blurPx: 0 },
        { t: 1, x: 0, y: Number((-k * 0.06).toFixed(3)), scale: 1.06, rotationDeg: 0, opacity: 1, blurPx: 0 },
      ];
    case "freeze":
    default:
      return [
        { t: 0, x: 0, y: 0, scale: 1, rotationDeg: 0, opacity: 1, blurPx: 0 },
        { t: 1, x: 0, y: 0, scale: 1, rotationDeg: 0, opacity: 1, blurPx: 0 },
      ];
  }
}

/**
 * Merges pure-code VideoLocalStats with Gemini's semantic payload, filling safe
 * deterministic defaults for nullable numeric estimates and recording exact
 * fallback provenance in `defaultedFields` so fieldSource stays honest ("default" vs "ai").
 */
export function assembleVideoAnalysis(
  id: string,
  sourceTitle: string,
  localStats: VideoLocalStats,
  aiPayload: GeminiVideoAnalysisPayload
): VideoAnalysis {
  const mood = normalizeMoodVector(aiPayload.mood);
  const moodTags = deriveMoodTags(mood);

  const typography = aiPayload.typography.map((cue, idx) => {
    const defaultedFields: string[] = [];
    const hasConfidence =
      typeof cue.fontConfidence === "number" && Number.isFinite(cue.fontConfidence);
    if (!hasConfidence) defaultedFields.push("fontConfidence");

    const hasFallback = Array.isArray(cue.fallbackStack) && cue.fallbackStack.length > 0;
    if (!hasFallback) defaultedFields.push("fallbackStack");

    let relativeScale = cue.relativeScale;
    if (typeof relativeScale !== "number" || !Number.isFinite(relativeScale) || relativeScale <= 0) {
      relativeScale = 0.08;
      defaultedFields.push("relativeScale");
    } else if (relativeScale > 0.35) {
      relativeScale = 0.25;
      defaultedFields.push("relativeScale");
    } else if (relativeScale < 0.02) {
      relativeScale = 0.02;
      defaultedFields.push("relativeScale");
    }

    return {
      ...cue,
      id: cue.id || `type_${idx + 1}`,
      relativeScale,
      fontConfidence: hasConfidence
        ? Math.max(0, Math.min(1, cue.fontConfidence as number))
        : DEFAULT_FONT_CONFIDENCE,
      fallbackStack: hasFallback
        ? cue.fallbackStack
        : FONT_FALLBACKS[cue.fontCategory] ?? FONT_FALLBACKS.sans,
      defaultedFields,
    };
  });

  const motions = aiPayload.motions.map((cue, idx) => {
    const defaultedFields: string[] = [];
    const hasSpring =
      cue.springConfig &&
      typeof cue.springConfig.stiffness === "number" &&
      typeof cue.springConfig.damping === "number" &&
      typeof cue.springConfig.mass === "number";
    if (!hasSpring) {
      defaultedFields.push("stiffness", "damping", "mass", "springConfig");
    }

    const hasKeyframes = Array.isArray(cue.keyframes) && cue.keyframes.length >= 2;
    if (!hasKeyframes) defaultedFields.push("keyframes");

    return {
      ...cue,
      id: cue.id || `motion_${idx + 1}`,
      springConfig: hasSpring ? cue.springConfig : { ...DEFAULT_SPRING_CONFIG },
      keyframes: hasKeyframes
        ? cue.keyframes
        : deriveDefaultKeyframes(cue.motionType, cue.intensity),
      defaultedFields,
    };
  });

  const layouts = aiPayload.layouts.map((layout, idx) => {
    const safeZone = { ...DEFAULT_SAFE_ZONE };
    const cells = computeGridCellRects({ ...layout, safeZone });
    return {
      ...layout,
      id: layout.id || `layout_${idx + 1}`,
      safeZone,
      tableHeaders: layout.layoutType === "table" ? (layout.tableHeaders ?? null) : null,
      cells,
    };
  });

  const sfxCues = aiPayload.sfxCues.map((cue, idx) => ({
    ...cue,
    id: cue.id || `sfx_${idx + 1}`,
    source: cue.source === "detected" ? ("detected" as const) : ("suggested_for_visual" as const),
    resolvedAsset: null,
  }));

  const atmDefaulted: string[] = [];
  const hasTargetLufs =
    typeof aiPayload.atmosphere.targetLufs === "number" &&
    Number.isFinite(aiPayload.atmosphere.targetLufs);
  if (!hasTargetLufs) atmDefaulted.push("targetLufs");

  const atmosphere = {
    ...aiPayload.atmosphere,
    targetLufs: hasTargetLufs ? (aiPayload.atmosphere.targetLufs as number) : DEFAULT_TARGET_LUFS,
    defaultedFields: atmDefaulted,
  };

  return {
    id,
    schemaVersion: "2.0.0",
    sourceTitle,
    durationMs: localStats.durationMs,
    aspectRatio: localStats.aspectRatio,
    samplingPlan: localStats.samplingPlan,
    dominantPaletteHex: dedupeHexPalette(localStats.dominantPaletteHex),
    pacingCutPerMin: localStats.pacingCutPerMin,
    sceneCutsMs: localStats.sceneCutsMs,
    localBaseline: {
      brightness: localStats.baselineBrightness,
      contrast: localStats.baselineContrast,
      saturation: localStats.baselineSaturation,
    },
    mood,
    moodTags,
    atmosphere,
    typography,
    transitions: aiPayload.transitions,
    filter: aiPayload.filter,
    motions,
    objects: aiPayload.objects,
    layouts,
    sfxCues,
    analyzedAt: new Date().toISOString(),
  };
}

function makeFieldSources(
  params: Record<string, TemplateParamValue>,
  defaultedKeys: string[] = []
): Record<string, FieldSource> {
  const defaultedSet = new Set(defaultedKeys);
  const source: Record<string, FieldSource> = {
    name: "ai",
    mood: "ai",
    defaultDurationMs: "ai",
    tags: "ai",
  };
  for (const key of Object.keys(params)) {
    source[key] = defaultedSet.has(key) ? "default" : "ai";
  }
  return source;
}

function createId(prefix: string, analysisId: string, index: number): string {
  return `${prefix}_${analysisId}_${index}`;
}

export function extractTemplatesFromAnalysis(analysis: VideoAnalysis): TemplateItem[] {
  const now = new Date().toISOString();
  const baseTags = [...analysis.moodTags];
  const palette = dedupeHexPalette(analysis.dominantPaletteHex);
  const templates: TemplateItem[] = [];
  const usedNames = new Set<string>();

  // 1. Typography templates
  analysis.typography.forEach((cue, i) => {
    const params: Record<string, TemplateParamValue> = {
      sampleText: cue.sampleText,
      fontFamilyGuess: cue.fontFamilyGuess,
      fontCategory: cue.fontCategory,
      fontStyle: cue.fontStyle,
      fontWeight: cue.fontWeight,
      fontConfidence: cue.fontConfidence ?? DEFAULT_FONT_CONFIDENCE,
      textTransform: cue.textTransform,
      textAlign: cue.textAlign,
      relativeScale: cue.relativeScale,
      letterSpacingEm: cue.letterSpacingEm,
      lineHeight: cue.lineHeight,
      colorHex: cue.colorHex,
      accentColorHex: cue.accentColorHex ?? null,
      wordHighlightMode: cue.wordHighlightMode,
      animationStyle: cue.animationStyle,
      hasBackgroundBox: Boolean(cue.backgroundBox),
    };
    const snippet = cue.sampleText.trim().slice(0, 22);
    const name = uniqueName(
      `${toTitleCase(cue.fontFamilyGuess)} · ${toTitleCase(cue.animationStyle)}`,
      usedNames,
      snippet || `${(cue.startMs / 1000).toFixed(1)}s`
    );
    const defaulted = [...(cue.defaultedFields ?? [])];
    if (cue.fontConfidence === null) defaulted.push("fontConfidence");

    templates.push({
      id: createId("tpl_type", analysis.id, i + 1),
      schemaVersion: "2.0.0",
      name,
      category: "typography",
      origin: "extracted",
      sourceAnalysisId: analysis.id,
      mood: analysis.mood,
      moodTags: baseTags,
      tags: Array.from(new Set([...baseTags, cue.fontCategory, cue.animationStyle])),
      paletteHex: dedupeHexPalette(
        cue.accentColorHex
          ? [cue.colorHex, cue.accentColorHex, ...palette.slice(0, 2)]
          : [cue.colorHex, ...palette.slice(0, 2)]
      ),
      defaultDurationMs: Math.max(400, cue.endMs - cue.startMs),
      lockedFields: [],
      fieldSource: makeFieldSources(params, defaulted),
      params,
      typedSnapshot: { typography: cue },
      previewHint: {
        aspectRatio: analysis.aspectRatio,
        easing: "cubic-bezier(0.16, 1, 0.3, 1)",
      },
      usageCount: 0,
      createdAt: now,
      updatedAt: now,
    });
  });

  // 2. Color Grade / Filter template
  {
    const f = analysis.filter;
    const params: Record<string, TemplateParamValue> = {
      label: f.label,
      brightness: f.brightness,
      contrast: f.contrast,
      saturation: f.saturation,
      temperature: f.temperature,
      tint: f.tint,
      vignette: f.vignette,
      grain: f.grain,
      blurPx: f.blurPx,
      cssFilterHint: f.cssFilterHint,
    };
    const name = uniqueName(f.label || `${analysis.sourceTitle} Grade`, usedNames, "Grade");
    templates.push({
      id: createId("tpl_flt", analysis.id, 1),
      schemaVersion: "2.0.0",
      name,
      category: "filter",
      origin: "extracted",
      sourceAnalysisId: analysis.id,
      mood: analysis.mood,
      moodTags: baseTags,
      tags: Array.from(new Set([...baseTags, "color-grade"])),
      paletteHex: palette,
      defaultDurationMs: analysis.durationMs,
      lockedFields: [],
      fieldSource: makeFieldSources(params),
      params,
      typedSnapshot: { filter: f },
      previewHint: {
        cssFilter: f.cssFilterHint,
        aspectRatio: analysis.aspectRatio,
      },
      usageCount: 0,
      createdAt: now,
      updatedAt: now,
    });
  }

  // 3. Transitions (deduplicated by type + direction, descriptive names)
  const seenTransitions = new Set<string>();
  analysis.transitions.forEach((tr) => {
    const sig = `${tr.type}:${tr.direction}`;
    if (seenTransitions.has(sig)) return;
    seenTransitions.add(sig);
    const params: Record<string, TemplateParamValue> = {
      type: tr.type,
      direction: tr.direction,
      easing: tr.easing,
      durationMs: tr.durationMs,
    };
    const rawLabel =
      tr.direction !== "none"
        ? `${toTitleCase(tr.type)} · ${toTitleCase(tr.direction)}`
        : `${toTitleCase(tr.type)} · ${tr.durationMs}ms`;
    const name = uniqueName(rawLabel, usedNames, `${(tr.timestampMs / 1000).toFixed(1)}s`);
    templates.push({
      id: createId("tpl_trn", analysis.id, seenTransitions.size),
      schemaVersion: "2.0.0",
      name,
      category: "transition",
      origin: "extracted",
      sourceAnalysisId: analysis.id,
      mood: analysis.mood,
      moodTags: baseTags,
      tags: Array.from(new Set([...baseTags, tr.type])),
      paletteHex: dedupeHexPalette(palette.slice(0, 3)),
      defaultDurationMs: Math.max(120, tr.durationMs),
      lockedFields: [],
      fieldSource: makeFieldSources(params),
      params,
      typedSnapshot: { transition: tr },
      previewHint: { easing: tr.easing, aspectRatio: analysis.aspectRatio },
      usageCount: 0,
      createdAt: now,
      updatedAt: now,
    });
  });

  // 4. Kinetic motions (honest default provenance + descriptive names)
  analysis.motions.forEach((m, i) => {
    const spring = m.springConfig ?? DEFAULT_SPRING_CONFIG;
    const params: Record<string, TemplateParamValue> = {
      target: m.target,
      motionType: m.motionType,
      easing: m.easing,
      intensity: m.intensity,
      loopMode: m.loopMode,
      syncTrigger: m.syncTrigger,
      stiffness: spring.stiffness,
      damping: spring.damping,
      mass: spring.mass,
    };
    const intensityLabel = m.intensity >= 0.7 ? "Bold" : m.intensity <= 0.35 ? "Subtle" : toTitleCase(m.syncTrigger);
    const name = uniqueName(
      `${toTitleCase(m.target)} · ${toTitleCase(m.motionType)} (${intensityLabel})`,
      usedNames,
      `${(m.startMs / 1000).toFixed(1)}s`
    );
    const defaulted = [...(m.defaultedFields ?? [])];
    templates.push({
      id: createId("tpl_mot", analysis.id, i + 1),
      schemaVersion: "2.0.0",
      name,
      category: "motion",
      origin: "extracted",
      sourceAnalysisId: analysis.id,
      mood: analysis.mood,
      moodTags: baseTags,
      tags: Array.from(new Set([...baseTags, m.target, m.motionType])),
      paletteHex: dedupeHexPalette(palette.slice(0, 3)),
      defaultDurationMs: Math.max(300, m.endMs - m.startMs),
      lockedFields: [],
      fieldSource: makeFieldSources(params, defaulted),
      params,
      typedSnapshot: { motion: m },
      previewHint: { easing: m.easing, aspectRatio: analysis.aspectRatio },
      usageCount: 0,
      createdAt: now,
      updatedAt: now,
    });
  });

  // 5. Grid / Table layouts
  analysis.layouts.forEach((layout, i) => {
    const params: Record<string, TemplateParamValue> = {
      layoutType: layout.layoutType,
      rows: layout.rows,
      columns: layout.columns,
      rowHeights: layout.rowHeights,
      colWidths: layout.colWidths,
      gutterRatio: layout.gutterRatio,
      borderRadiusPx: layout.borderRadiusPx,
      borderStyle: layout.borderStyle,
      cellCount: layout.cells.length,
    };
    const name = uniqueName(
      layout.name || `${toTitleCase(layout.layoutType)} (${layout.rows}x${layout.columns})`,
      usedNames,
      `${layout.rows}x${layout.columns}`
    );
    templates.push({
      id: createId("tpl_lay", analysis.id, i + 1),
      schemaVersion: "2.0.0",
      name,
      category: "layout",
      origin: "extracted",
      sourceAnalysisId: analysis.id,
      mood: analysis.mood,
      moodTags: baseTags,
      tags: Array.from(new Set([...baseTags, layout.layoutType])),
      paletteHex: dedupeHexPalette(palette.slice(0, 3)),
      defaultDurationMs: Math.max(500, layout.endMs - layout.startMs),
      lockedFields: [],
      fieldSource: makeFieldSources(params),
      params,
      typedSnapshot: { layout },
      previewHint: { aspectRatio: analysis.aspectRatio },
      usageCount: 0,
      createdAt: now,
      updatedAt: now,
    });
  });

  // 6. SFX cues (descriptive keyword / syncAnchor names — no more "whoosh (transient)"!)
  analysis.sfxCues.forEach((sfx, i) => {
    const params: Record<string, TemplateParamValue> = {
      source: sfx.source,
      layer: sfx.layer,
      category: sfx.category,
      intensity: sfx.intensity,
      fadeInMs: sfx.fadeInMs,
      fadeOutMs: sfx.fadeOutMs,
      volumeDb: sfx.volumeDb,
      pan: sfx.pan,
      syncAnchor: sfx.syncAnchor,
      searchKeywords: sfx.searchKeywords,
    };
    const descriptor =
      sfx.searchKeywords[0]?.trim() ||
      (sfx.syncAnchor !== "manual" ? `${sfx.syncAnchor} cue` : sfx.layer);
    const name = uniqueName(
      `${toTitleCase(sfx.category)} · ${toTitleCase(descriptor)}`,
      usedNames,
      `${(sfx.timestampMs / 1000).toFixed(1)}s`
    );
    templates.push({
      id: createId("tpl_sfx", analysis.id, i + 1),
      schemaVersion: "2.0.0",
      name,
      category: "sfx_cue",
      origin: "extracted",
      sourceAnalysisId: analysis.id,
      mood: analysis.mood,
      moodTags: baseTags,
      tags: Array.from(new Set([...baseTags, sfx.category, sfx.layer, sfx.source])),
      paletteHex: dedupeHexPalette(palette.slice(0, 2)),
      defaultDurationMs: Math.max(150, sfx.durationMs),
      lockedFields: [],
      fieldSource: makeFieldSources(params),
      params,
      typedSnapshot: { sfxCue: sfx },
      previewHint: { aspectRatio: analysis.aspectRatio },
      usageCount: 0,
      createdAt: now,
      updatedAt: now,
    });
  });

  // 7. Atmosphere profile (honest default targetLufs provenance)
  {
    const atm = analysis.atmosphere;
    const params: Record<string, TemplateParamValue> = {
      bedType: atm.bedType,
      reverbTail: atm.reverbTail,
      stereoWidth: atm.stereoWidth,
      duckingDb: atm.duckingDb,
      targetLufs: atm.targetLufs ?? DEFAULT_TARGET_LUFS,
      ambientKeywords: atm.ambientKeywords,
      notes: atm.notes,
    };
    const name = uniqueName(
      `${toTitleCase(atm.bedType)} · ${toTitleCase(atm.reverbTail)}`,
      usedNames,
      "Bed"
    );
    const defaulted = [...(atm.defaultedFields ?? [])];
    templates.push({
      id: createId("tpl_atm", analysis.id, 1),
      schemaVersion: "2.0.0",
      name,
      category: "atmosphere",
      origin: "extracted",
      sourceAnalysisId: analysis.id,
      mood: analysis.mood,
      moodTags: baseTags,
      tags: Array.from(new Set([...baseTags, atm.bedType, atm.reverbTail])),
      paletteHex: palette,
      defaultDurationMs: analysis.durationMs,
      lockedFields: [],
      fieldSource: makeFieldSources(params, defaulted),
      params,
      typedSnapshot: { atmosphere: atm },
      previewHint: { aspectRatio: analysis.aspectRatio },
      usageCount: 0,
      createdAt: now,
      updatedAt: now,
    });
  }

  return templates;
}

/**
 * Pure-code manual edit applier.
 * Automatically marks edited keys as fieldSource: "user" and appends to lockedFields.
 */
export function applyManualTemplateEdit(
  item: TemplateItem,
  updates: {
    name?: string;
    defaultDurationMs?: number;
    tags?: string[];
    mood?: MoodVector;
    paramUpdates?: Record<string, TemplateParamValue>;
  }
): TemplateItem {
  const locked = new Set(item.lockedFields);
  const sources: Record<string, FieldSource> = { ...item.fieldSource };
  const nextParams: Record<string, TemplateParamValue> = { ...item.params };

  let nextName = item.name;
  let nextDuration = item.defaultDurationMs;
  let nextTags = item.tags;
  let nextMood = item.mood;
  let nextMoodTags = item.moodTags;

  if (updates.name !== undefined && updates.name.trim() !== item.name) {
    nextName = updates.name.trim();
    locked.add("name");
    sources.name = "user";
  }
  if (updates.defaultDurationMs !== undefined && updates.defaultDurationMs !== item.defaultDurationMs) {
    nextDuration = Math.max(100, Math.round(updates.defaultDurationMs));
    locked.add("defaultDurationMs");
    sources.defaultDurationMs = "user";
  }
  if (updates.tags !== undefined) {
    nextTags = updates.tags;
    locked.add("tags");
    sources.tags = "user";
  }
  if (updates.mood !== undefined) {
    nextMood = normalizeMoodVector(updates.mood);
    nextMoodTags = deriveMoodTags(nextMood);
    locked.add("mood");
    sources.mood = "user";
  }
  if (updates.paramUpdates) {
    for (const [key, value] of Object.entries(updates.paramUpdates)) {
      nextParams[key] = value;
      locked.add(key);
      sources[key] = "user";
    }
  }

  return {
    ...item,
    name: nextName,
    defaultDurationMs: nextDuration,
    tags: nextTags,
    mood: nextMood,
    moodTags: nextMoodTags,
    paletteHex: dedupeHexPalette(item.paletteHex),
    params: nextParams,
    lockedFields: Array.from(locked),
    fieldSource: sources,
    updatedAt: new Date().toISOString(),
  };
}

export function unlockTemplateField(item: TemplateItem, field: string): TemplateItem {
  return {
    ...item,
    lockedFields: item.lockedFields.filter((f) => f !== field),
    fieldSource: {
      ...item.fieldSource,
      [field]: "ai",
    },
    updatedAt: new Date().toISOString(),
  };
}

export function getCategoryLabel(category: TemplateCategory): string {
  switch (category) {
    case "typography":
      return "Typography";
    case "transition":
      return "Transition";
    case "filter":
      return "Filter & Grade";
    case "motion":
      return "Kinetic Motion";
    case "layout":
      return "Grid Layout";
    case "sfx_cue":
      return "SFX Cue";
    case "atmosphere":
      return "Atmosphere";
  }
}
