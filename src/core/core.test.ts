import test from "node:test";
import assert from "node:assert/strict";
import { computeGridCellRects, gridToCssTemplate } from "./gridMath";
import { buildAdaptiveSamplingPlan, calculatePacingCutPerMin } from "./videoSampling";
import {
  DEFAULT_FONT_CONFIDENCE,
  DEFAULT_SPRING_CONFIG,
  DEFAULT_TARGET_LUFS,
  applyManualTemplateEdit,
  assembleVideoAnalysis,
  dedupeHexPalette,
  extractTemplatesFromAnalysis,
  unlockTemplateField,
} from "./templateExtractor";
import { buildPairedBundleFromTemplates, scoreTemplateBundle } from "./compatibilityScorer";
import {
  applyTimelinePatch,
  createDefaultTimelineState,
  undoTimelinePatch,
  validateTimelinePatch,
} from "./patchEngine";
import { mergeVaultData, parseVaultImport, serializeVaultExport } from "./vaultIO";
import type { TimelinePatch, TimelineState } from "../schemas/timeline";
import type { GeminiVideoAnalysisPayload, VideoLocalStats } from "../schemas/videoAnalysis";

test("gridMath derives deterministic non-contradicting rects from rowHeights/colWidths", () => {
  const cells = computeGridCellRects({
    rows: 2,
    columns: 2,
    rowHeights: [1, 3],
    colWidths: [1, 1],
    gutterRatio: 0.02,
    safeZone: { top: 0, right: 0, bottom: 0, left: 0 },
    cells: [
      { id: "c1", row: 0, col: 0, rowSpan: 1, colSpan: 2, role: "headline", zIndex: 2 },
      { id: "c2", row: 1, col: 0, rowSpan: 1, colSpan: 1, role: "media", zIndex: 1 },
      { id: "c3", row: 1, col: 1, rowSpan: 1, colSpan: 1, role: "caption", zIndex: 1 },
    ],
  });

  assert.equal(cells[0].computedRect?.x, 0);
  assert.equal(cells[0].computedRect?.w, 1);
  assert.ok((cells[1].computedRect?.h ?? 0) > (cells[0].computedRect?.h ?? 0) * 2.5);
  assert.ok((cells[2].computedRect?.x ?? 0) > 0.5);

  const css = gridToCssTemplate({ rows: 2, columns: 2, rowHeights: [1, 3], colWidths: [2, 2] });
  assert.equal(css.gridTemplateColumns, "50.00% 50.00%");
  assert.equal(css.gridTemplateRows, "25.00% 75.00%");
});

test("adaptive sampling plan uses baseFps=2 under 25s (<=500ms gap) and flags >60s clips", () => {
  const clip15s = buildAdaptiveSamplingPlan({
    durationMs: 15_000,
    sceneCutsMs: [4_000, 8_500],
  });
  assert.equal(clip15s.exceedsRecommendedDuration, false);
  assert.equal(clip15s.baseFps, 2);
  // Check max gap in 15s lyric edit stays close to 500ms
  for (let i = 1; i < clip15s.sampledTimestampsMs.length; i++) {
    const gap = clip15s.sampledTimestampsMs[i] - clip15s.sampledTimestampsMs[i - 1];
    assert.ok(gap <= 550, `Expected <=550ms gap, got ${gap}ms`);
  }

  const clip24s = buildAdaptiveSamplingPlan({
    durationMs: 24_000,
    sceneCutsMs: [12_000],
  });
  assert.equal(clip24s.baseFps, 2);

  const longPlan = buildAdaptiveSamplingPlan({
    durationMs: 75_000,
    sceneCutsMs: [10_000, 20_000, 45_000],
    maxFrames: 18,
  });
  assert.equal(longPlan.exceedsRecommendedDuration, true);
  assert.equal(longPlan.baseFps, 1);
  assert.ok(longPlan.estimatedFrames <= 18);
  assert.equal(calculatePacingCutPerMin(60_000, [5_000, 15_000, 30_000]), 3);
});

test("audit fixes: default fieldSource, descriptive names, deduped paletteHex, and high same-video pacingAlignment", () => {
  assert.deepEqual(dedupeHexPalette(["#fbfbfa", "#090708", "#FBFBFA", "#090708"]), [
    "#FBFBFA",
    "#090708",
  ]);

  const localStats: VideoLocalStats = {
    durationMs: 15_000,
    width: 1080,
    height: 1920,
    aspectRatio: "9:16",
    sceneCutsMs: [3_000, 6_500, 11_000],
    pacingCutPerMin: 12,
    dominantPaletteHex: ["#FBFBFA", "#090708", "#fbfbfa"],
    baselineBrightness: 0.95,
    baselineContrast: 1.15,
    baselineSaturation: 0.9,
    samplingPlan: buildAdaptiveSamplingPlan({ durationMs: 15_000, sceneCutsMs: [3_000, 6_500] }),
  };

  const aiPayload: GeminiVideoAnalysisPayload = {
    mood: { energy: 0.8, valence: 0.4, tension: 0.7, warmth: 0.6, polish: 0.85 },
    atmosphere: {
      bedType: "ambient-drone",
      reverbTail: "room",
      stereoWidth: 0.7,
      duckingDb: -12,
      targetLufs: null,
      ambientKeywords: ["dark studio hum"],
      energyCurve: [0.3, 0.7, 0.9, 0.6],
      notes: "Tight rhythmic bed.",
    },
    typography: [
      {
        id: "t1",
        sampleText: "MAKE IT COUNT",
        fontFamilyGuess: "Montserrat",
        fontCategory: "sans",
        fontStyle: "normal",
        fontWeight: 700,
        fontConfidence: null,
        fallbackStack: [],
        textTransform: "uppercase",
        textAlign: "center",
        relativeScale: 0.08,
        letterSpacingEm: 0.04,
        lineHeight: 1.1,
        colorHex: "#FBFBFA",
        wordHighlightMode: "active-word",
        animationStyle: "word-pop",
        bounds: { x: 0.1, y: 0.4, w: 0.8, h: 0.12 },
        startMs: 200,
        endMs: 2500,
      },
    ],
    transitions: [
      { id: "tr1", timestampMs: 3000, durationMs: 220, type: "whip-pan", direction: "left", easing: "ease-out" },
    ],
    filter: {
      label: "Warm Contrast",
      brightness: 0.98,
      contrast: 1.2,
      saturation: 0.95,
      temperature: 0.25,
      tint: 0,
      vignette: 0.3,
      grain: 0.1,
      blurPx: 0,
      cssFilterHint: "brightness(0.98) contrast(1.2) saturate(0.95)",
    },
    motions: [
      {
        id: "m1",
        target: "camera",
        motionType: "push-in",
        easing: "ease-out",
        intensity: 0.5,
        anchorPoint: { x: 0.5, y: 0.5 },
        loopMode: "once",
        syncTrigger: "enter",
        springConfig: null,
        keyframes: null,
        startMs: 0,
        endMs: 4200,
      },
    ],
    objects: [],
    layouts: [
      {
        id: "l1",
        name: "Split Feature",
        layoutType: "table",
        rows: 2,
        columns: 2,
        rowHeights: [1, 2],
        colWidths: [1, 1],
        gutterRatio: 0.02,
        borderRadiusPx: 8,
        borderStyle: "hairline",
        tableHeaders: null,
        cells: [
          { id: "c1", row: 0, col: 0, rowSpan: 1, colSpan: 2, role: "headline", zIndex: 2 },
          { id: "c2", row: 1, col: 0, rowSpan: 1, colSpan: 1, role: "media", zIndex: 1 },
        ],
        startMs: 0,
        endMs: 5000,
      },
    ],
    sfxCues: [
      {
        id: "s1",
        timestampMs: 3000,
        durationMs: 240,
        source: "suggested_for_visual",
        layer: "transient",
        category: "whoosh",
        intensity: 0.8,
        fadeInMs: 10,
        fadeOutMs: 80,
        volumeDb: -6,
        pan: 0,
        syncAnchor: "cut",
        searchKeywords: ["soft zoom swipe"],
      },
      {
        id: "s2",
        timestampMs: 6500,
        durationMs: 180,
        source: "suggested_for_visual",
        layer: "foley",
        category: "foley",
        intensity: 0.5,
        fadeInMs: 5,
        fadeOutMs: 60,
        volumeDb: -10,
        pan: 0.1,
        syncAnchor: "cut",
        searchKeywords: ["pocket watch tick"],
      },
    ],
  };

  const analysis = assembleVideoAnalysis("an_1", "Lyric Edit", localStats, aiPayload);
  assert.deepEqual(analysis.dominantPaletteHex, ["#FBFBFA", "#090708"]);
  assert.equal(analysis.atmosphere.targetLufs, DEFAULT_TARGET_LUFS);
  assert.equal(analysis.typography[0].fontConfidence, DEFAULT_FONT_CONFIDENCE);
  assert.deepEqual(analysis.motions[0].springConfig, DEFAULT_SPRING_CONFIG);
  assert.equal(analysis.sfxCues[0].source, "suggested_for_visual");

  const templates = extractTemplatesFromAnalysis(analysis);
  const typeTpl = templates.find((t) => t.category === "typography")!;
  const motTpl = templates.find((t) => t.category === "motion")!;
  const atmTpl = templates.find((t) => t.category === "atmosphere")!;
  const sfxTpls = templates.filter((t) => t.category === "sfx_cue");

  // 1. Defaults MUST be marked "default", NOT "ai"
  assert.equal(typeTpl.fieldSource.fontConfidence, "default");
  assert.equal(motTpl.fieldSource.stiffness, "default");
  assert.equal(motTpl.fieldSource.damping, "default");
  assert.equal(atmTpl.fieldSource.targetLufs, "default");

  // 2. Descriptive unique SFX names (no "foley (foley)")
  assert.equal(sfxTpls[0].name, "Whoosh · Soft Zoom Swipe");
  assert.equal(sfxTpls[1].name, "Foley · Pocket Watch Tick");

  // 3. Deduplicated paletteHex
  for (const t of templates) {
    assert.equal(new Set(t.paletteHex).size, t.paletteHex.length);
  }

  // 4. Same-video pacingAlignment scores HIGH (not 47/100!)
  const score = scoreTemplateBundle(templates);
  assert.ok(
    score.scoreBreakdown.pacingAlignment >= 85,
    `Expected pacingAlignment >= 85, got ${score.scoreBreakdown.pacingAlignment}`
  );

  // Manual override locking & export/import
  const edited = applyManualTemplateEdit(typeTpl, {
    name: "Hero Title Override",
    paramUpdates: { colorHex: "#E5A93C" },
  });
  assert.equal(edited.fieldSource.name, "user");
  assert.ok(edited.lockedFields.includes("colorHex"));
  const unlocked = unlockTemplateField(edited, "colorHex");
  assert.equal(unlocked.lockedFields.includes("colorHex"), false);

  const bundle = buildPairedBundleFromTemplates(templates, { sourceTitle: "Lyric Edit", curate: true });
  const exported = serializeVaultExport([edited, ...templates.slice(1)], [bundle], [analysis]);
  const parsed = parseVaultImport(exported);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    const merged = mergeVaultData([edited], [], [], { ...parsed.payload, templates: [typeTpl] });
    assert.equal(merged.templates[0].name, "Hero Title Override");
  }
});

test("patchEngine enforces baseRevision, lockedFields conflicts, cumulative trim gating, and undo snapshots", () => {
  const base = createDefaultTimelineState(10_000);
  const initialState: TimelineState = {
    ...base,
    revision: 3,
    tracks: [
      {
        id: "trk_text",
        kind: "text",
        name: "Typography",
        locked: false,
        muted: false,
        clips: [
          {
            id: "clip_1",
            trackId: "trk_text",
            label: "Intro",
            startMs: 0,
            endMs: 4000,
            lockedFields: ["colorHex"],
            fieldSource: { colorHex: "user" },
            params: { colorHex: "#E5A93C", fontWeight: 700 },
          },
        ],
      },
    ],
  };

  // Stale revision rejected
  const stalePatch: TimelinePatch = {
    patchId: "p1",
    schemaVersion: "2.0.0",
    baseRevision: 2,
    source: "ai_chat",
    summary: "Change color",
    destructive: false,
    requiresApproval: false,
    approvalReasons: [],
    affectedTrackIds: ["trk_text"],
    affectedClipIds: ["clip_1"],
    operations: [],
    createdAt: new Date().toISOString(),
  };
  assert.equal(validateTimelinePatch(initialState, stalePatch).canApply, false);

  // Conflict + cumulative trim >30%
  const conflictPatch: TimelinePatch = {
    patchId: "p2",
    schemaVersion: "2.0.0",
    baseRevision: 3,
    source: "ai_chat",
    summary: "Tighten and recolor",
    destructive: false,
    requiresApproval: false,
    approvalReasons: [],
    affectedTrackIds: ["trk_text"],
    affectedClipIds: ["clip_1"],
    operations: [
      { opId: "o1", type: "trim_clip", targetClipId: "clip_1", startMs: 0, endMs: 3200, isDestructive: false },
      { opId: "o2", type: "trim_clip", targetClipId: "clip_1", startMs: 0, endMs: 2400, isDestructive: false },
      {
        opId: "o3",
        type: "update_clip_params",
        targetClipId: "clip_1",
        mergeMode: "merge",
        overrides: { typographyParams: { colorHex: "#FFFFFF", fontWeight: 500 } },
        isDestructive: false,
      },
    ],
    createdAt: new Date().toISOString(),
  };

  const blocked = applyTimelinePatch(initialState, conflictPatch);
  assert.equal(blocked.ok, false);

  const applied = applyTimelinePatch(initialState, conflictPatch, {
    approvalGranted: true,
    allowLockedOverride: false,
  });
  assert.equal(applied.ok, true);
  if (applied.ok) {
    assert.equal(applied.nextState.tracks[0].clips[0].params.colorHex, "#E5A93C");
    assert.equal(applied.nextState.tracks[0].clips[0].params.fontWeight, 500);
    assert.equal(applied.nextState.tracks[0].clips[0].endMs, 2400);

    // Undo restores exact original pre-image!
    const undone = undoTimelinePatch(applied.nextState, applied.appliedPatch);
    assert.equal(undone.tracks[0].clips[0].endMs, 4000);
    assert.equal(undone.tracks[0].clips[0].params.fontWeight, 700);
  }
});
