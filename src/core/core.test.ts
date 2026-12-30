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
import { deriveMoodTags } from "./mood";
import {
  DIFF_BLOCK_THRESHOLD,
  DIFF_MEAN_THRESHOLD,
  computeFrameDiffMetrics,
} from "./clientVideoExtractor";
import {
  MAX_BEAT_MARKERS,
  MAX_BPM,
  MIN_BEAT_GAP_MS,
  MIN_BPM,
  buildAudioSongProfileFromSamples,
  cleanSongTitle,
  detectBeatMarkersMs,
  estimateBpmFromOnsets,
  pickViralWindow,
  segmentSongSections,
} from "./audioAnalyzer";
import {
  buildStarterTimelineFromPlan,
  expandSegmentsToBeatCuts,
  findBestBundleMatches,
  formatDirectorSheetMarkdown,
  validateVideoBlueprint,
} from "./directorTools";
import {
  CODEC_CANDIDATES,
  EXPORT_PRESETS,
  PARALLAX_ATMOSPHERE_MULTIPLIER,
  PARALLAX_TEXT_MULTIPLIER,
  clampExportRange,
  computeCrispBeatPop,
  computeEditorialFontSizePx,
  computeKineticTextMotion,
  computeParallaxLayers,
  computeStillImageKenBurns,
  computeTextMotion,
  computeTransitionOverlay,
  computeWordEntryState,
  detectSupportedExportFormat,
  formatCornerTrackLabel,
  layoutStyledWords,
  mimeToExtension,
  parseExportClockInput,
  resolveCuratedFontMeta,
  resolvePureKineticPolarityColors,
  sanitizeExportFileName,
  wrapTextLines,
  wrapTextToFit,
} from "./videoExporter";
import {
  CORE_EIGHT_PRESET_IDS,
  TYPOGRAPHY_PRESETS,
  loadFontReady,
  resolveTypographyPreset,
} from "./typographyPresets";
import {
  buildMoodFallbackQuery,
  buildSegmentSearchQuery,
  distributeAssetsRoundRobin,
  groupClipsByUniqueQuery,
  validateProxyMediaUrl,
  validateUnsplashDownloadUrl,
} from "./mediaKeywords";
import { appendUnsplashUtm } from "../schemas/media";
import { createUnsplashRateLimiter } from "../../server/routes/media";
import {
  normalizeLrclibRecord,
  parseArtistTrackQuery,
  rankLyricsMatches,
} from "../../server/routes/lyrics";
import { collectExportSfxCues, dbToLinearGain } from "./sfxAudioMath";
import {
  BUILTIN_BUNDLES,
  BUILTIN_TEMPLATES,
  mergeBundlesWithBuiltins,
  mergeTemplatesWithBuiltins,
  resolveBundleDesignSystem,
} from "./builtinBundles";
import { buildRawAutoEditTimeline } from "./rawAutoEdit";
import {
  DROP_FLASH_COOLDOWN_MS,
  KINETIC_COMPOSITIONS,
  MAX_SNAP_DISTANCE_MS,
  MAX_TRAILING_HOLD_MS,
  MIN_OPENING_TITLE_MS,
  TRAIL_LYRIC_CAP_MS,
  balanceLyricLines,
  buildKineticTimeline,
  chooseAccentWordIndex,
  cleanKineticLyricsLines,
  computeDropFlashPolarity,
  formatKineticIndexStamp,
  parseLrcLyrics,
  splitLyricsToBeatHits,
} from "./kineticEngine";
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

test("adaptive sampling plan caps frames for speed (16 under 25s, 14 at/above 25s) and flags >60s clips", () => {
  const clip15s = buildAdaptiveSamplingPlan({
    durationMs: 15_000,
    sceneCutsMs: [4_000, 8_500],
  });
  assert.equal(clip15s.exceedsRecommendedDuration, false);
  assert.equal(clip15s.baseFps, 2);
  assert.ok(clip15s.estimatedFrames <= 16, `Expected <=16 frames, got ${clip15s.estimatedFrames}`);

  const dense15s = buildAdaptiveSamplingPlan({
    durationMs: 15_000,
    sceneCutsMs: [4_000, 8_500],
    maxFrames: 36,
  });
  for (let i = 1; i < dense15s.sampledTimestampsMs.length; i++) {
    const gap = dense15s.sampledTimestampsMs[i] - dense15s.sampledTimestampsMs[i - 1];
    assert.ok(gap <= 550, `Expected <=550ms gap, got ${gap}ms`);
  }

  const clip30s = buildAdaptiveSamplingPlan({
    durationMs: 30_000,
    sceneCutsMs: [12_000],
  });
  assert.equal(clip30s.baseFps, 1);
  assert.ok(clip30s.estimatedFrames <= 14, `Expected <=14 frames, got ${clip30s.estimatedFrames}`);

  const longPlan = buildAdaptiveSamplingPlan({
    durationMs: 75_000,
    sceneCutsMs: [10_000, 20_000, 45_000],
    maxFrames: 14,
  });
  assert.equal(longPlan.exceedsRecommendedDuration, true);
  assert.equal(longPlan.baseFps, 1);
  assert.ok(longPlan.estimatedFrames <= 14);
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

test("mood conflict guard, relativeScale clamping, and localized block diff detection", () => {
  // 1. high-energy and relaxed must never co-occur
  const conflictTags = deriveMoodTags({
    energy: 0.85,
    valence: 0.5,
    tension: 0.2,
    warmth: 0.5,
    polish: 0.7,
  });
  assert.ok(conflictTags.includes("high-energy"));
  assert.ok(!conflictTags.includes("relaxed"));

  const calmRelaxedTags = deriveMoodTags({
    energy: 0.3,
    valence: 0.5,
    tension: 0.2,
    warmth: 0.5,
    polish: 0.7,
  });
  assert.ok(calmRelaxedTags.includes("relaxed"));

  // 2. relativeScale > 0.35 clamps to 0.25 and marks fieldSource as "default"
  const localStats: VideoLocalStats = {
    durationMs: 10_000,
    width: 1080,
    height: 1920,
    aspectRatio: "9:16",
    sceneCutsMs: [],
    pacingCutPerMin: 0,
    dominantPaletteHex: ["#0B0D10"],
    baselineBrightness: 0.6,
    baselineContrast: 1.0,
    baselineSaturation: 0.8,
    samplingPlan: buildAdaptiveSamplingPlan({ durationMs: 10_000, sceneCutsMs: [] }),
  };
  const aiPayload: GeminiVideoAnalysisPayload = {
    mood: { energy: 0.85, valence: 0.5, tension: 0.2, warmth: 0.5, polish: 0.7 },
    atmosphere: {
      bedType: "minimal",
      reverbTail: "dry",
      stereoWidth: 0.5,
      duckingDb: -12,
      targetLufs: null,
      ambientKeywords: [],
      energyCurve: [0.5, 0.7],
      notes: "Test",
    },
    typography: [
      {
        id: "t_scale",
        sampleText: "BIG TITLE",
        fontFamilyGuess: "Inter",
        fontCategory: "sans",
        fontStyle: "normal",
        fontWeight: 700,
        fontConfidence: 0.8,
        fallbackStack: [],
        textTransform: "uppercase",
        textAlign: "center",
        relativeScale: 1.1,
        letterSpacingEm: 0,
        lineHeight: 1.1,
        colorHex: "#FFFFFF",
        wordHighlightMode: "none",
        animationStyle: "pop",
        bounds: { x: 0.1, y: 0.4, w: 0.8, h: 0.2 },
        startMs: 0,
        endMs: 2000,
      },
    ],
    transitions: [],
    filter: {
      label: "Neutral",
      brightness: 1,
      contrast: 1,
      saturation: 1,
      temperature: 0,
      tint: 0,
      vignette: 0,
      grain: 0,
      blurPx: 0,
      cssFilterHint: "none",
    },
    motions: [],
    objects: [],
    layouts: [],
    sfxCues: [],
  };
  const analysis = assembleVideoAnalysis("an_scale", "Dark Lyric", localStats, aiPayload);
  assert.equal(analysis.typography[0].relativeScale, 0.25);
  assert.ok(!analysis.moodTags.includes("relaxed"));
  const templates = extractTemplatesFromAnalysis(analysis);
  const typeTpl = templates.find((t) => t.category === "typography")!;
  assert.equal(typeTpl.params.relativeScale, 0.25);
  assert.equal(typeTpl.fieldSource.relativeScale, "default");

  // 3. Localized 1-block change on a black 16x16 frame triggers maxBlockDiff while meanDiff < DIFF_MEAN_THRESHOLD
  const w = 16;
  const h = 16;
  const prev = new Uint8ClampedArray(w * h * 4);
  const curr = new Uint8ClampedArray(w * h * 4);
  // Set alpha to 255 everywhere and light up top-left 4x4 block (1/16 of frame)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      prev[idx + 3] = 255;
      curr[idx + 3] = 255;
      if (x < 4 && y < 4) {
        curr[idx] = 255;
        curr[idx + 1] = 255;
        curr[idx + 2] = 255;
      }
    }
  }
  const metrics = computeFrameDiffMetrics(prev, curr, w, h);
  assert.ok(metrics.meanDiff < DIFF_MEAN_THRESHOLD, `Expected meanDiff < ${DIFF_MEAN_THRESHOLD}, got ${metrics.meanDiff}`);
  assert.ok(
    metrics.maxBlockDiff >= DIFF_BLOCK_THRESHOLD,
    `Expected maxBlockDiff >= ${DIFF_BLOCK_THRESHOLD}, got ${metrics.maxBlockDiff}`
  );
});

test("Song Director audio analyzer clamps BPM, enforces beat spacing, segments cleanly, and validates blueprints", () => {
  // 1. BPM clamping & peak onset spacing
  const sampleRate = 200; // tiny synthetic sample rate for fast unit test
  const durationSec = 20;
  const samples = new Float32Array(sampleRate * durationSec);
  // Pulse every 0.5s (120 BPM) with stronger amplitude in the middle (drop)
  for (let s = 0; s < durationSec; s += 0.5) {
    const startIdx = Math.floor(s * sampleRate);
    const amp = s >= 8 && s <= 14 ? 0.95 : s >= 4 && s < 8 ? 0.6 : 0.3;
    for (let k = 0; k < 12 && startIdx + k < samples.length; k++) {
      samples[startIdx + k] = amp * (1 - k / 12);
    }
  }

  const profile = buildAudioSongProfileFromSamples("demo.wav", samples, sampleRate, durationSec * 1000);
  assert.ok(profile.estimatedBpm >= MIN_BPM && profile.estimatedBpm <= MAX_BPM);
  assert.ok(profile.bpmConfidence >= 0.1 && profile.bpmConfidence <= 1);
  assert.ok(profile.beatMarkersMs.length <= MAX_BEAT_MARKERS);
  for (let i = 1; i < profile.beatMarkersMs.length; i++) {
    assert.ok(
      profile.beatMarkersMs[i] - profile.beatMarkersMs[i - 1] >= MIN_BEAT_GAP_MS,
      "Beat markers must respect >=350ms spacing"
    );
  }

  // Deterministic sections span 0..durationMs cleanly without gaps
  assert.equal(profile.sections[0].startMs, 0);
  assert.equal(profile.sections[profile.sections.length - 1].endMs, durationSec * 1000);
  for (let i = 1; i < profile.sections.length; i++) {
    assert.equal(profile.sections[i].startMs, profile.sections[i - 1].endMs);
  }
  assert.ok(profile.sections.some((s) => s.role === "drop"));

  // Extreme onset envelope still clamps strictly 60..180 BPM
  const silentBpm = estimateBpmFromOnsets(new Array(60).fill(0), 20);
  assert.ok(silentBpm.estimatedBpm >= MIN_BPM && silentBpm.estimatedBpm <= MAX_BPM);
  const cappedMarkers = detectBeatMarkersMs(
    Array.from({ length: 500 }, (_, i) => (i % 2 === 0 ? 1 : 0)),
    20,
    25_000
  );
  assert.ok(cappedMarkers.length <= MAX_BEAT_MARKERS);

  // Short energy curve segmentation check
  const shortSecs = segmentSongSections([0.2, 0.5, 0.9, 0.3], 12_000);
  assert.equal(shortSecs[0].startMs, 0);
  assert.equal(shortSecs[shortSecs.length - 1].endMs, 12_000);

  // 2. Blueprint validation rejects malformed output & snaps cutMomentsMs to beatMarkersMs
  assert.equal(validateVideoBlueprint(null, 20_000, []).ok, false);
  assert.equal(validateVideoBlueprint({ title: "Missing segments" }, 20_000, []).ok, false);

  const validRaw = {
    title: "Neon Midnight Edit",
    styleDirection: "High-contrast amber kinetic type over dark street cuts.",
    colorStrategy: "Hold cool shadows during intro, push amber accents on the drop.",
    pacingRule: "Cut every 2 beats in verse, every beat in drop.",
    whyStyleFits: "Matches the 120 BPM pulse and sharp energy jump.",
    hookPlan: "0-3s flash frame into bold kinetic title.",
    segments: profile.sections.map((s) => ({
      startMs: s.startMs,
      endMs: s.endMs,
      role: s.role,
      visualConcept: `${s.role} shot`,
      onScreenText: s.role === "drop" ? "NO TURNING BACK" : "",
      typographyStyle: "Bold Display",
      transitionIn: s.role === "drop" ? "whip-pan" : "hard-cut",
      sfxCue: s.role === "drop" ? "low impact boom" : "soft whoosh",
      energyNote: `avg ${Math.round(s.avgEnergy * 100)}%`,
    })),
    cutMomentsMs: [4_120, 8_040, 12_100],
  };

  const validated = validateVideoBlueprint(validRaw, profile.durationMs, profile.beatMarkersMs);
  assert.equal(validated.ok, true);
  if (validated.ok) {
    for (const cut of validated.blueprint.cutMomentsMs) {
      assert.ok(profile.beatMarkersMs.includes(cut), `Expected cut ${cut} snapped to beatMarkersMs`);
    }

    // 3. Bundle matching reuses compatibilityScorer and respects locked tracks when loading to timeline
    const dummyTpl = extractTemplatesFromAnalysis(
      assembleVideoAnalysis(
        "an_dir",
        "Dark Kit",
        {
          durationMs: 10_000,
          width: 1080,
          height: 1920,
          aspectRatio: "9:16",
          sceneCutsMs: [],
          pacingCutPerMin: 0,
          dominantPaletteHex: ["#E5A93C", "#0B0D10"],
          baselineBrightness: 0.9,
          baselineContrast: 1.2,
          baselineSaturation: 0.9,
          samplingPlan: buildAdaptiveSamplingPlan({ durationMs: 10_000, sceneCutsMs: [] }),
        },
        {
          mood: { energy: 0.8, valence: 0.35, tension: 0.75, warmth: 0.4, polish: 0.8 },
          atmosphere: {
            bedType: "ambient-drone",
            reverbTail: "room",
            stereoWidth: 0.6,
            duckingDb: -12,
            targetLufs: null,
            ambientKeywords: [],
            energyCurve: [0.4, 0.8],
            notes: "",
          },
          typography: [],
          transitions: [],
          filter: {
            label: "Amber Noir",
            brightness: 0.95,
            contrast: 1.2,
            saturation: 0.9,
            temperature: 0.1,
            tint: 0,
            vignette: 0.3,
            grain: 0.1,
            blurPx: 0,
            cssFilterHint: "contrast(1.2)",
          },
          motions: [],
          objects: [],
          layouts: [],
          sfxCues: [],
        }
      )
    );
    const bundle = buildPairedBundleFromTemplates(dummyTpl, { name: "Amber Noir", curate: true });
    const matches = findBestBundleMatches(profile, "dark/moody", [bundle], dummyTpl, 3);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].bundle.id, bundle.id);
    assert.ok(matches[0].matchScore >= 0 && matches[0].matchScore <= 100);

    const plan = {
      id: "plan_test_1",
      createdAt: new Date().toISOString(),
      songTitle: "demo",
      vibeOverride: "dark/moody" as const,
      bundleId: bundle.id,
      bundleName: bundle.name,
      audioProfile: profile,
      blueprint: validated.blueprint,
    };

    const md = formatDirectorSheetMarkdown(plan);
    assert.ok(md.includes("# Neon Midnight Edit"));
    assert.ok(md.includes("Hook Plan"));

    const lockedTl = createDefaultTimelineState(15_000);
    lockedTl.tracks[1].locked = true; // Lock Typography track
    lockedTl.tracks[1].clips = [
      {
        id: "locked_txt",
        trackId: lockedTl.tracks[1].id,
        label: "Keep me",
        startMs: 0,
        endMs: 2000,
        lockedFields: ["sampleText"],
        fieldSource: { sampleText: "user" },
        params: { sampleText: "Keep me" },
      },
    ];
    const nextTl = buildStarterTimelineFromPlan(lockedTl, plan, bundle, dummyTpl);
    assert.equal(nextTl.durationMs, profile.durationMs);
    assert.equal(nextTl.audioOffsetMs, 0);
    assert.equal(nextTl.tracks[1].clips[0].id, "locked_txt"); // Locked track untouched
    assert.ok(nextTl.tracks[0].clips.length >= validated.blueprint.segments.length);

    // Optional Vault JSON Export/Import round-trip for directorPlans
    const exported = serializeVaultExport(dummyTpl, [bundle], [], [], [], [plan]);
    const parsed = parseVaultImport(exported);
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.payload.directorPlans?.length, 1);
      const merged = mergeVaultData([], [], [], parsed.payload, [], [], []);
      assert.equal(merged.addedPlans, 1);
    }
  }
});

test("videoExporter maps MIME honestly, clamps ranges safely, and wraps text inside margins", () => {
  // 1. Honest MIME -> extension mapping (never fake .mp4 on WebM)
  assert.equal(mimeToExtension("video/mp4;codecs=avc1.42E01E,mp4a.40.2"), "mp4");
  assert.equal(mimeToExtension("video/mp4"), "mp4");
  assert.equal(mimeToExtension("video/webm;codecs=vp9,opus"), "webm");
  assert.equal(mimeToExtension("video/webm;codecs=vp8,opus"), "webm");
  assert.equal(mimeToExtension("video/webm"), "webm");
  assert.equal(mimeToExtension(""), "webm");

  // Codec priority probing order matches specification
  const mp4Format = detectSupportedExportFormat(
    (mime) => mime === "video/mp4;codecs=avc1.42E01E,mp4a.40.2" || mime === "video/webm"
  );
  assert.equal(mp4Format.supported, true);
  assert.equal(mp4Format.extension, "mp4");
  assert.equal(mp4Format.label, ".MP4");

  const webmFallback = detectSupportedExportFormat((mime) => mime === "video/webm;codecs=vp9,opus");
  assert.equal(webmFallback.supported, true);
  assert.equal(webmFallback.extension, "webm");
  assert.equal(webmFallback.label, ".WEBM");
  assert.equal(CODEC_CANDIDATES.length, 5);

  assert.equal(sanitizeExportFileName("Midnight Song.mp3", "webm"), "Midnight-Song.webm");
  assert.equal(sanitizeExportFileName("Midnight Song.mp3", "mp4"), "Midnight-Song.mp4");

  // 2. Range clamping & timestamp parsing
  assert.deepEqual(clampExportRange(-5000, 999_000, 45_000), {
    startMs: 0,
    endMs: 45_000,
    durationMs: 45_000,
  });
  assert.deepEqual(clampExportRange(43_000, 74_000, 90_000), {
    startMs: 43_000,
    endMs: 74_000,
    durationMs: 31_000,
  });
  // Reversed/collapsed ranges enforce minimum span within duration
  const collapsed = clampExportRange(44_900, 44_900, 45_000);
  assert.equal(collapsed.startMs, 44_500);
  assert.equal(collapsed.endMs, 45_000);
  assert.equal(collapsed.durationMs, 500);

  assert.equal(parseExportClockInput("0:43"), 43_000);
  assert.equal(parseExportClockInput("1:14"), 74_000);
  assert.equal(parseExportClockInput("12.5"), 12_500);
  assert.equal(parseExportClockInput("bad"), null);

  // 3. Space-only text wrapping geometry (never splits words mid-character)
  const monoMeasure = (s: string) => s.length * 10;
  const wrapped = wrapTextLines("MAKE IT COUNT TONIGHT", 100, monoMeasure);
  assert.ok(wrapped.length >= 2);
  for (const line of wrapped) {
    assert.ok(monoMeasure(line) <= 100, `Line "${line}" exceeded max width 100px`);
  }

  // Single oversized word stays intact under space-only wrapTextLines
  const intactSingle = wrapTextLines("SUPERCALIFRAGILISTIC", 60, monoMeasure);
  assert.deepEqual(intactSingle, ["SUPERCALIFRAGILISTIC"]);
});

test("wrapTextToFit never splits friends or pretend mid-word and shrinks fontSize when needed", () => {
  // Proportional width estimator (~0.62 * fontSize per character)
  const measureWidthAtSize = (segment: string, fontSizePx: number) =>
    segment.length * fontSizePx * 0.62;

  const phrase = "Only friends pretend it is simple";
  const fitted = wrapTextToFit({
    text: phrase,
    maxWidthPx: 260,
    initialFontSizePx: 72,
    minFontSizePx: 14,
    maxLines: 5,
    measureWidthAtSize,
  });

  // Every original word must appear completely intact on some line (never broken mid-word)
  const rejoinedWords = fitted.lines.flatMap((l) => l.split(/\s+/)).filter(Boolean);
  assert.deepEqual(rejoinedWords, phrase.split(/\s+/));
  assert.ok(rejoinedWords.includes("friends"));
  assert.ok(rejoinedWords.includes("pretend"));
  assert.ok(fitted.fontSizePx < 72, `Expected fontSize to shrink below 72px, got ${fitted.fontSizePx}`);
  for (const line of fitted.lines) {
    assert.ok(
      measureWidthAtSize(line, fitted.fontSizePx) <= 260,
      `Line "${line}" at ${fitted.fontSizePx}px exceeded maxWidth 260px`
    );
  }

  // Single wide word must shrink fontSize down until it fits cleanly on ONE line
  const singleWide = wrapTextToFit({
    text: "pretend",
    maxWidthPx: 140,
    initialFontSizePx: 64,
    minFontSizePx: 12,
    measureWidthAtSize,
  });
  assert.deepEqual(singleWide.lines, ["pretend"]);
  assert.ok(singleWide.fontSizePx < 64, `Expected shrink for single word, got ${singleWide.fontSizePx}`);
  assert.ok(measureWidthAtSize("pretend", singleWide.fontSizePx) <= 140);

  // Editorial font baseline for 9:16 stays balanced (never giant chunky text)
  const portraitSize = computeEditorialFontSizePx(720, 1280, 0.22, "drop");
  assert.ok(portraitSize <= 88, `Expected refined portrait cap <= 88px, got ${portraitSize}`);
  assert.ok(portraitSize >= 40, `Expected readable portrait size >= 40px, got ${portraitSize}`);

  // Smooth text motion starts faded-in & offset upward, settles cleanly to opacity 1 & scale ~1
  const enterStart = computeTextMotion(1000, 1000, 4000, 0, 16);
  const midHold = computeTextMotion(2000, 1000, 4000, 0, 16);
  const nearEnd = computeTextMotion(3980, 1000, 4000, 0, 16);
  assert.ok(enterStart.opacity < 0.1 && enterStart.translateYPx === 16 && enterStart.scale < 1);
  assert.equal(midHold.opacity, 1);
  assert.equal(midHold.translateYPx, 0);
  assert.ok(nearEnd.opacity < 0.25);
});

test("mediaKeywords cleans visualConcept queries and enforces strict proxy CDN allowlist", () => {
  // 1. Keyword extraction strips filler phrases & stopwords and keeps 2-4 words
  const q1 = buildSegmentSearchQuery(
    "Wide shots of neon rain street graded with cinematic amber shadows",
    ["dark", "night"]
  );
  assert.equal(q1, "neon rain street amber");

  const q2 = buildSegmentSearchQuery(
    "Close up of vinyl record featuring slow motion dust",
    ["nostalgic"]
  );
  assert.equal(q2, "vinyl record dust");

  const qFallback = buildSegmentSearchQuery("Match footage motion to beat", ["urban", "night"]);
  assert.ok(qFallback.includes("urban"));
  assert.ok(qFallback.split(" ").length <= 4);

  // 2. Proxy allowlist accepts exact trusted CDN hosts only
  assert.equal(
    validateProxyMediaUrl("https://images.pexels.com/photos/123/pexels-photo-123.jpeg").ok,
    true
  );
  assert.equal(
    validateProxyMediaUrl("https://videos.pexels.com/video-files/456/hd.mp4").ok,
    true
  );
  assert.equal(
    validateProxyMediaUrl("https://cdn.pixabay.com/video/2024/01/clip.mp4").ok,
    true
  );
  assert.equal(validateProxyMediaUrl("https://pixabay.com/get/sample.mp4").ok, true);
  assert.equal(
    validateProxyMediaUrl("https://images.unsplash.com/photo-123456?w=1080").ok,
    true
  );
  assert.equal(
    validateProxyMediaUrl("https://api.openverse.org/v1/images/abc-123/thumb/").ok,
    true
  );
  assert.equal(
    validateProxyMediaUrl("https://live.staticflickr.com/65535/123456_abc_b.jpg").ok,
    true
  );
  assert.equal(
    validateProxyMediaUrl("https://upload.wikimedia.org/wikipedia/commons/a/ab/Sample.jpg").ok,
    true
  );

  // Rejects untrusted hosts, lookalikes, credentials, non-http schemes, and local/private IPs
  assert.equal(validateProxyMediaUrl("https://evil.com/video.mp4").ok, false);
  assert.equal(validateProxyMediaUrl("https://images.pexels.com.evil.com/x.jpg").ok, false);
  assert.equal(validateProxyMediaUrl("https://images.unsplash.com.evil.com/x.jpg").ok, false);
  assert.equal(validateProxyMediaUrl("https://fake-videos.pexels.com/x.mp4").ok, false);
  assert.equal(validateProxyMediaUrl("http://127.0.0.1:3000/api/health").ok, false);
  assert.equal(validateProxyMediaUrl("http://169.254.169.254/latest/meta-data/").ok, false);
  assert.equal(validateProxyMediaUrl("https://user:pass@images.pexels.com/x.jpg").ok, false);
  assert.equal(validateProxyMediaUrl("https://images.pexels.com:8443/x.jpg").ok, false);
  assert.equal(validateProxyMediaUrl("javascript:alert(1)").ok, false);
  assert.equal(validateProxyMediaUrl("data:image/png;base64,abc").ok, false);
  assert.equal(validateProxyMediaUrl("").ok, false);
});

test("cleanSongTitle strips download noise, extensions, underscores, and repeated hyphens", () => {
  assert.equal(
    cleanSongTitle("Midnight_Drive__--_Official_Video_(vidssave.com).mp3"),
    "Midnight Drive"
  );
  assert.equal(
    cleanSongTitle("Luna - After Hours [y2mate.is] [Official Lyric Video] [abc123XYZ_].m4a"),
    "Luna - After Hours"
  );
  assert.equal(
    cleanSongTitle("vidssave_Neon__Echoes---Lyric Video--HD.wav"),
    "Neon Echoes"
  );
  assert.equal(cleanSongTitle("(official audio).mp3"), "Untitled Track");
});

test("pickViralWindow selects a loud build-to-drop section over a quiet intro and handles full track", () => {
  // 120s track: quiet intro (0-30s), verse (30-50s), build (50-60s), loud drop (60-90s), outro (90-120s)
  const energyBuckets = Array.from({ length: 120 }, (_, s) => {
    if (s < 30) return 0.15;
    if (s < 50) return 0.42;
    if (s < 60) return 0.68;
    if (s < 90) return 0.96;
    return 0.25;
  });
  // Dense beats in build+drop (50-90s), sparse in intro
  const beatMarkersMs: number[] = [
    5_000, 15_000, 25_000,
    ...Array.from({ length: 40 }, (_, i) => 52_000 + i * 950),
    98_000, 108_000,
  ];
  const profile = {
    fileName: "anthem.mp3",
    durationMs: 120_000,
    estimatedBpm: 126,
    bpmConfidence: 0.9,
    energyBuckets,
    sections: [
      { id: "s1", role: "intro" as const, startMs: 0, endMs: 30_000, avgEnergy: 0.15 },
      { id: "s2", role: "verse" as const, startMs: 30_000, endMs: 50_000, avgEnergy: 0.42 },
      { id: "s3", role: "build" as const, startMs: 50_000, endMs: 60_000, avgEnergy: 0.68 },
      { id: "s4", role: "drop" as const, startMs: 60_000, endMs: 90_000, avgEnergy: 0.96 },
      { id: "s5", role: "outro" as const, startMs: 90_000, endMs: 120_000, avgEnergy: 0.25 },
    ],
    beatMarkersMs,
  };

  const win30 = pickViralWindow(profile, 30_000);
  assert.equal(win30.endMs - win30.startMs, 30_000);
  assert.ok(win30.startMs >= 48_000 && win30.startMs <= 62_000, `Expected window near drop (48-62s), got ${win30.startMs}ms`);
  assert.ok(win30.reason.toLowerCase().includes("drop"), `Expected drop reason, got "${win30.reason}"`);

  // Target >= duration returns full track cleanly
  const winFull = pickViralWindow(profile, 180_000);
  assert.equal(winFull.startMs, 0);
  assert.equal(winFull.endMs, 120_000);
});

test("expandSegmentsToBeatCuts splits long segments by role pacing and normalizes to 0ms", () => {
  const windowStartMs = 42_000;
  const windowEndMs = 72_000;
  const beatMarkersMs = Array.from({ length: 60 }, (_, i) => 42_000 + i * 500);
  const segments = [
    {
      startMs: 42_000,
      endMs: 48_000,
      role: "intro" as const,
      visualConcept: "Opening silhouette",
      onScreenText: "WAIT FOR IT",
      typographyStyle: "Editorial Sans",
      transitionIn: "fade",
      sfxCue: "riser",
      energyNote: "low",
    },
    {
      startMs: 48_000,
      endMs: 56_000,
      role: "build" as const,
      visualConcept: "Fast street approach",
      onScreenText: "NO TURNING BACK",
      typographyStyle: "Editorial Sans",
      transitionIn: "whoosh",
      sfxCue: "whoosh",
      energyNote: "rising",
    },
    {
      startMs: 56_000,
      endMs: 72_000,
      role: "drop" as const,
      visualConcept: "Neon strobe montage",
      onScreenText: "OWN THE NIGHT",
      typographyStyle: "Display Bold",
      transitionIn: "flash",
      sfxCue: "impact",
      energyNote: "peak",
    },
  ];

  const cuts = expandSegmentsToBeatCuts(segments, beatMarkersMs, windowStartMs, windowEndMs);
  assert.ok(cuts.length >= 14, `Expected >=14 beat-synced cuts for 30s Reel, got ${cuts.length}`);
  assert.equal(cuts[0].startMs, 0);
  assert.equal(cuts[cuts.length - 1].endMs, 30_000);

  // Verify contiguity and role pacing bounds
  for (let i = 0; i < cuts.length; i++) {
    const dur = cuts[i].endMs - cuts[i].startMs;
    if (i > 0) assert.equal(cuts[i].startMs, cuts[i - 1].endMs);
    if (cuts[i].role === "drop") {
      assert.ok(dur >= 700 && dur <= 1_600, `Drop cut ${i} duration ${dur}ms out of band`);
    } else if (cuts[i].role === "build" || cuts[i].role === "verse") {
      assert.ok(dur >= 1_400 && dur <= 2_900, `Build/verse cut ${i} duration ${dur}ms out of band`);
    } else {
      assert.ok(dur >= 2_000 && dur <= 3_600, `Intro/outro cut ${i} duration ${dur}ms out of band`);
    }
  }

  // Verify buildStarterTimelineFromPlan sets durationMs=30s and audioOffsetMs=42s
  const plan = {
    id: "plan_viral_30s",
    createdAt: new Date().toISOString(),
    songTitle: "Midnight Drive",
    vibeOverride: "auto" as const,
    bundleId: "bnd_1",
    bundleName: "Amber Noir",
    targetAspectRatio: "9:16" as const,
    targetDurationMs: 30_000,
    windowStartMs,
    windowEndMs,
    audioOffsetMs: windowStartMs,
    audioProfile: {
      fileName: "Midnight_Drive_vidssave.mp3",
      durationMs: 201_000,
      estimatedBpm: 120,
      bpmConfidence: 0.9,
      energyBuckets: new Array(201).fill(0.5),
      sections: [],
      beatMarkersMs,
    },
    blueprint: {
      title: "Midnight Viral Cut",
      styleDirection: "Warm amber street cuts.",
      colorStrategy: "Amber peaks on drop.",
      pacingRule: "Fast beat cuts on drop.",
      whyStyleFits: "Fits 120 BPM.",
      hookPlan: "0-3s neon silhouette hook.",
      segments,
      cutMomentsMs: [48_000, 56_000, 62_000],
    },
  };

  const tl = buildStarterTimelineFromPlan(createDefaultTimelineState(10_000), plan, undefined, []);
  assert.equal(tl.durationMs, 30_000);
  assert.equal(tl.audioOffsetMs, 42_000);
  assert.equal(tl.tracks[0].clips.length, cuts.length);
  assert.equal(tl.tracks[0].clips[0].startMs, 0);
  assert.equal(tl.tracks[0].clips[tl.tracks[0].clips.length - 1].endMs, 30_000);
  // Generated text clips should carry kinetic animationStyle & curated fontFamilyGuess and persist >4s when segment is longer
  const textClips = tl.tracks.find((t) => t.kind === "text")?.clips ?? [];
  assert.ok(textClips.length >= 2);
  assert.ok(textClips.every((c) => typeof c.params.animationStyle === "string"));
  assert.ok(textClips.every((c) => typeof c.params.fontFamilyGuess === "string"));
  const dropText = textClips.find((c) => c.params.role === "drop");
  assert.ok(dropText && dropText.endMs - dropText.startMs >= 7_000, "Drop text clip should remain visible across segment");
});

test("Step 2 mood keyword sanitization strips off-vibe literal nouns unless explicitly allowed", () => {
  const sanitized = buildSegmentSearchQuery(
    "Singer with microphone on concert stage under amber rain lights",
    ["moody"]
  );
  for (const banned of ["singer", "microphone", "concert", "stage", "camera"]) {
    assert.ok(!sanitized.includes(banned), `Expected "${banned}" stripped from "${sanitized}"`);
  }
  assert.ok(sanitized.includes("amber") && sanitized.includes("rain"));

  const allowed = buildSegmentSearchQuery(
    "Singer with microphone on stage",
    [],
    "night street lighting",
    { allowLiteralNouns: true }
  );
  assert.ok(allowed.includes("singer") && allowed.includes("microphone"));

  const fb = buildMoodFallbackQuery(["dark"], 1);
  assert.ok(fb.length > 0 && fb.split(/\s+/).length <= 4);
  assert.ok(!/microphone|concert|singer|camera/.test(fb));
});

test("Step 2 batched Auto-Fill groups 20 beat-synced cuts into 3 unique queries and distributes round-robin without early repeats", () => {
  const concepts = [
    "Wet neon alley reflections",
    "Silhouettes crossing fog bridge",
    "Fast city taillights night highway",
  ];
  const clips = Array.from({ length: 20 }, (_, i) => ({
    id: `clip_${i}`,
    label: `Cut ${i + 1}`,
    params: { note: concepts[i % concepts.length] },
  }));

  const groups = groupClipsByUniqueQuery(clips, ["moody"]);
  assert.equal(groups.length, 3, `Expected 3 batched queries for 20 sub-cuts, got ${groups.length}`);
  assert.equal(
    groups.reduce((sum, g) => sum + g.clipIds.length, 0),
    20
  );

  // 15 unique candidates distributed across 7 clips -> zero duplicates
  const pool = Array.from({ length: 15 }, (_, i) => ({ id: `asset_${i}` }));
  const used = new Set<string>();
  const batchA = distributeAssetsRoundRobin(groups[0].clipIds, pool, used);
  const batchB = distributeAssetsRoundRobin(groups[1].clipIds, pool, used);
  const firstTwelveIds = [...batchA, ...batchB].slice(0, 12).map((a) => a.asset.id);
  assert.equal(new Set(firstTwelveIds).size, 12, "Expected distinct unused assets across first 12 cuts");
});

test("Step 2 Unsplash rate-limit guard, download_location validator, and UTM helper enforce safety", () => {
  const limiter = createUnsplashRateLimiter(45, 5);
  const t0 = 1_700_000_000_000;

  assert.equal(limiter.canRequest(t0).allowed, true);
  // 1. Respect X-Ratelimit-Remaining reserve buffer (<= 5)
  limiter.recordRequest("5", 200, t0);
  assert.equal(limiter.canRequest(t0 + 1_000).allowed, false);

  // 2. Rolling 1-hour counter hits cap at 45
  const capLimiter = createUnsplashRateLimiter(45, 5);
  for (let i = 0; i < 45; i++) {
    assert.equal(capLimiter.canRequest(t0 + i * 1_000).allowed, true);
    capLimiter.recordRequest("49", 200, t0 + i * 1_000);
  }
  assert.equal(capLimiter.canRequest(t0 + 46_000).allowed, false);
  // Allowed again once window rolls past 1 hour
  assert.equal(capLimiter.canRequest(t0 + 60 * 60_000 + 10_000).allowed, true);

  // 3. 429 triggers cooldown immediately
  const coolLimiter = createUnsplashRateLimiter(45, 5);
  coolLimiter.recordRequest(null, 429, t0);
  assert.equal(coolLimiter.canRequest(t0 + 60_000).allowed, false);
  assert.equal(coolLimiter.canRequest(t0 + 16 * 60_000).allowed, true);

  // 4. download_location strict host/path validation
  assert.equal(
    validateUnsplashDownloadUrl("https://api.unsplash.com/photos/abc123/download?ixid=xyz").ok,
    true
  );
  assert.equal(validateUnsplashDownloadUrl("https://evil.com/photos/abc/download").ok, false);
  assert.equal(validateUnsplashDownloadUrl("https://api.unsplash.com/users/foo").ok, false);
  assert.equal(validateUnsplashDownloadUrl("http://api.unsplash.com/photos/abc/download").ok, false);
  assert.equal(validateUnsplashDownloadUrl("https://user:pass@api.unsplash.com/photos/abc").ok, false);

  // 5. UTM referral params appended only to unsplash.com URLs
  const withUtm = appendUnsplashUtm("https://unsplash.com/@creator");
  assert.ok(withUtm.includes("utm_source=FrameVault") && withUtm.includes("utm_medium=referral"));
  assert.equal(appendUnsplashUtm("https://example.com/photo"), "https://example.com/photo");
});

test("Step 2 4:5 export preset, curated font pairings, Ken Burns overscale, and transitions work cleanly", () => {
  assert.deepEqual(
    { width: EXPORT_PRESETS["4:5"].width, height: EXPORT_PRESETS["4:5"].height },
    { width: 720, height: 900 }
  );

  assert.equal(resolveCuratedFontMeta("Playfair Editorial", "intro").primary, "Instrument Serif");
  assert.equal(resolveCuratedFontMeta("Montserrat", "drop").primary, "Montserrat");
  assert.equal(resolveCuratedFontMeta("IBM Plex Mono", "verse").isMono, true);

  const clip = {
    id: "v1",
    trackId: "trk_video",
    label: "Cut 1",
    startMs: 0,
    endMs: 2_000,
    lockedFields: [],
    fieldSource: {},
    params: { subCutIndex: 1 },
  };
  for (let ms = 0; ms <= 2_000; ms += 500) {
    const kb = computeStillImageKenBurns(clip, ms, ms === 1_000 ? 0.9 : 0, 1);
    const minSafe = 1 + Math.max(Math.abs(kb.txRatio), Math.abs(kb.tyRatio)) * 2;
    assert.ok(kb.scale >= minSafe, `Ken Burns scale ${kb.scale} too small for offset at ${ms}ms`);
  }

  const flash = computeTransitionOverlay(
    { ...clip, id: "t1", trackId: "trk_transition", startMs: 0, endMs: 300, params: { type: "flash-cut" } },
    150
  );
  assert.ok(flash && flash.opacity > 0.2 && flash.zoomPunchScale > 1.02);
});

test("Step 2B typography presets, resolver, loadFontReady, and track label cleaner work deterministically", async () => {
  const hex6 = /^#[0-9A-Fa-f]{6}$/;
  const allIds = [...CORE_EIGHT_PRESET_IDS, "editorial-noir"] as const;
  assert.equal(CORE_EIGHT_PRESET_IDS.length, 8);

  for (const id of allIds) {
    const preset = TYPOGRAPHY_PRESETS[id];
    assert.ok(preset, `Missing preset "${id}"`);
    assert.ok(preset.fontFamily.trim().length > 0, `Preset "${id}" missing fontFamily`);
    assert.ok(preset.weight > 0, `Preset "${id}" must have positive weight`);
    assert.match(preset.fillHex, hex6, `Preset "${id}" invalid fillHex ${preset.fillHex}`);
    assert.match(preset.accentHex, hex6, `Preset "${id}" invalid accentHex ${preset.accentHex}`);
  }

  assert.equal(resolveTypographyPreset("orange-kinetic").id, "orange-kinetic");
  assert.equal(resolveTypographyPreset("yellow story bold").id, "yellow-story");
  assert.equal(resolveTypographyPreset("airy spotify lyric").id, "airy-spotify");
  assert.equal(resolveTypographyPreset("luxury noir", "Cinzel").id, "noir-cinzel");
  assert.equal(resolveTypographyPreset("terminal typewriter", "IBM Plex Mono").id, "dark-ui-code");
  assert.equal(resolveTypographyPreset("retro win95 pixel", "Silkscreen").id, "win95-bitmap");
  assert.equal(resolveTypographyPreset("acid lime", "Barlow Condensed").id, "phosphor-lime");
  assert.equal(resolveTypographyPreset("flipnote comic", "Permanent Marker").id, "flipnote-comic");
  assert.equal(resolveTypographyPreset("unknown vibe", "Unknown Font").id, "editorial-noir");
  assert.equal(resolveTypographyPreset().id, "editorial-noir");

  // Must resolve safely in Node without DOM / document.fonts hanging
  await loadFontReady("Montserrat", 900, 100);

  // formatCornerTrackLabel strips download noise, extensions, brackets, and underscores
  assert.equal(
    formatCornerTrackLabel("Midnight_Drive__vidssave.com_(Official_Video).mp3"),
    "Midnight Drive"
  );
  assert.equal(
    formatCornerTrackLabel("After Hours [y2mate.is] [Lyric Video].m4a"),
    "After Hours"
  );
});

test("Step 3 layoutStyledWords prevents mixed-font word collision and preserves italic buffer", () => {
  const fontSizePx = 50;
  // Simulate worst-case Canvas returning tiny/zero spaceWidth for italic serif + sans mix
  const layout = layoutStyledWords({
    words: [
      { text: "It", fontSpec: '700 50px "Plus Jakarta Sans"', isItalic: false },
      { text: "is", fontSpec: '700 50px "Plus Jakarta Sans"', isItalic: false },
      { text: "over", fontSpec: 'italic 400 56px "Instrument Serif"', isItalic: true, isAccent: true },
      { text: "now", fontSpec: '700 50px "Plus Jakarta Sans"', isItalic: false },
    ],
    fontSizePx,
    extraTrackingPx: 0,
    measureWord: (word, spec) => word.length * (spec.includes("italic") ? 26 : 28),
    measureSpace: () => 2, // intentionally too tiny; helper must enforce >= 0.28 * fontSizePx
  });

  assert.equal(layout.words.length, 4);
  const minSpacePx = fontSizePx * 0.28;
  const italicBufferPx = fontSizePx * 0.08;

  for (let i = 0; i < layout.words.length - 1; i++) {
    const cur = layout.words[i];
    const next = layout.words[i + 1];
    const actualGap = next.x - (cur.x + cur.widthPx);
    assert.ok(
      actualGap >= minSpacePx - 0.001,
      `Gap after "${cur.text}" was ${actualGap.toFixed(2)}px, expected >= ${minSpacePx}px`
    );
    if (cur.isItalic) {
      assert.ok(
        actualGap >= minSpacePx + italicBufferPx - 0.001,
        `Italic word "${cur.text}" gap ${actualGap.toFixed(2)}px missing trailing italic buffer`
      );
    }
  }
  assert.ok(layout.words[3].gapAfterPx === 0, "Last word should have zero trailing gap");
  assert.ok(layout.totalWidthPx > 0);
});

test("Step 3 parallax drift multipliers (1.0 / 1.9 / -0.45) and bold kinetic motion work cleanly", () => {
  const cutA = {
    id: "v0",
    trackId: "trk_video",
    label: "Cut 1",
    startMs: 0,
    endMs: 2_000,
    lockedFields: [],
    fieldSource: {},
    params: { subCutIndex: 0 },
  };
  const cutB = { ...cutA, id: "v1", params: { subCutIndex: 1 } };

  const pStartA = computeParallaxLayers({
    clip: cutA,
    playheadMs: 0,
    beatPulse: 0,
    clipIndex: 0,
    widthPx: 720,
    heightPx: 1280,
  });
  const pEndA = computeParallaxLayers({
    clip: cutA,
    playheadMs: 2_000,
    beatPulse: 0,
    clipIndex: 0,
    widthPx: 720,
    heightPx: 1280,
  });
  const pStartB = computeParallaxLayers({
    clip: cutB,
    playheadMs: 0,
    beatPulse: 0,
    clipIndex: 1,
    widthPx: 720,
    heightPx: 1280,
  });

  // Layer 1 starts with safe overscan (>= 1.06 and >= edge-safe minimum for ±28px pan) and pushes to 1.20 on cut 0
  const minSafeStart = 1 + Math.max(Math.abs(pStartA.bg.txRatio), Math.abs(pStartA.bg.tyRatio)) * 2;
  assert.ok(pStartA.bg.scale >= Math.max(1.06, minSafeStart) && pStartA.bg.scale <= 1.1);
  assert.ok(pEndA.bg.scale >= 1.199 && pEndA.bg.scale <= 1.21);
  assert.ok(Math.sign(pStartA.bg.xPx) === -Math.sign(pStartB.bg.xPx), "Consecutive cuts should alternate pan direction");

  // Layer 2 atmosphere drifts at exactly 1.9x Layer 1
  assert.ok(
    Math.abs(pEndA.atmosphere.xPx - pEndA.bg.xPx * PARALLAX_ATMOSPHERE_MULTIPLIER) < 0.001
  );
  assert.ok(
    Math.abs(pEndA.atmosphere.yPx - pEndA.bg.yPx * PARALLAX_ATMOSPHERE_MULTIPLIER) < 0.001
  );

  // Layer 3 text counter-drifts at -0.45x opposite Layer 1 (within safe margins)
  assert.ok(
    Math.abs(pEndA.text.xPx - pEndA.bg.xPx * PARALLAX_TEXT_MULTIPLIER) < 0.001
  );
  assert.ok(
    Math.abs(pEndA.text.yPx - pEndA.bg.yPx * PARALLAX_TEXT_MULTIPLIER) < 0.001
  );

  // Beat micro-zoom adds +0.025
  const pBeat = computeParallaxLayers({
    clip: cutA,
    playheadMs: 0,
    beatPulse: 1,
    clipIndex: 0,
    widthPx: 720,
    heightPx: 1280,
  });
  assert.ok(Math.abs(pBeat.bg.scale - (pStartA.bg.scale + 0.025)) < 0.001);

  // Kinetic motion: entry (0..650ms), hold sway + tracking spread, crisp 180ms beat pop, exit (last 380ms)
  const kStart = computeKineticTextMotion(1000, 1000, 8000, [3000]);
  const kMid = computeKineticTextMotion(3000, 1000, 8000, [3000]);
  const kAfterBeat = computeKineticTextMotion(3220, 1000, 8000, [3000]);
  const kEnd = computeKineticTextMotion(7950, 1000, 8000, [3000]);

  assert.equal(kStart.opacity, 0);
  assert.ok(kStart.translateYPx >= 25.9 && kStart.scale >= 1.119);
  assert.ok(kMid.beatScale >= 1.054 && kMid.beatScale <= 1.056, "Exact beat hit should pop to ~1.055");
  assert.equal(kAfterBeat.beatScale, 1, "Beat pop should decay cleanly after 180ms");
  assert.ok(kMid.trackingSpreadPx > 0.5 && kMid.trackingSpreadPx < 3.5);
  assert.ok(kEnd.opacity < 0.3 && kEnd.translateYPx < -5);
  assert.equal(computeKineticTextMotion(8000, 1000, 8000, [3000]).opacity, 0);
  assert.equal(computeCrispBeatPop(3000, [3000]), 1);
  assert.equal(computeCrispBeatPop(3190, [3000]), 0);

  // Staggered word entry: word 0 starts earlier than word 2
  const w0 = computeWordEntryState(180, 0, 3, 4000);
  const w2 = computeWordEntryState(180, 2, 3, 4000);
  assert.ok(w0.opacity > w2.opacity, "Words should stagger sequentially during entry");
});

test("Step 4 Vault JSON preserves timeline audioOffsetMs, strips blob URLs, keeps lockedFields, and stays backward-compatible", () => {
  const tl: TimelineState = {
    ...createDefaultTimelineState(30_000),
    revision: 7,
    audioOffsetMs: 43_250,
    tracks: [
      {
        id: "trk_sfx",
        kind: "sfx",
        name: "Audio & SFX",
        locked: false,
        muted: false,
        clips: [
          {
            id: "sfx_1",
            trackId: "trk_sfx",
            label: "Drop Impact",
            startMs: 5_000,
            endMs: 5_600,
            lockedFields: [],
            fieldSource: {},
            params: { category: "impact", volumeDb: -4 },
            resolvedAsset: {
              assetId: "local_sfx_1",
              title: "sub-hit.wav",
              provider: "local",
              license: "User Local File",
              attribution: "Local Upload",
              previewUrl: "blob:http://localhost:3000/ephemeral-sfx-id",
            },
          },
        ],
      },
    ],
  };

  // Round-trip export -> parse -> merge with existing locked clip preserves locks & strips blob URL
  const exportedJson = serializeVaultExport([], [], [], [], [], [], tl);
  const parsed = parseVaultImport(exportedJson);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  assert.equal(parsed.payload.schemaVersion, "2.0.0");
  assert.equal(parsed.payload.timeline?.audioOffsetMs, 43_250);
  assert.equal(parsed.payload.timeline?.tracks[0]?.clips[0]?.resolvedAsset?.previewUrl, "");
  assert.equal(parsed.payload.timeline?.tracks[0]?.clips[0]?.resolvedAsset?.title, "sub-hit.wav");

  const existingLockedTl: TimelineState = {
    ...createDefaultTimelineState(15_000),
    revision: 2,
    tracks: [
      {
        id: "trk_sfx",
        kind: "sfx",
        name: "Audio & SFX",
        locked: false,
        muted: false,
        clips: [
          {
            id: "sfx_1",
            trackId: "trk_sfx",
            label: "User Locked Hit",
            startMs: 5_000,
            endMs: 5_600,
            lockedFields: ["label"],
            fieldSource: { label: "user" },
            params: { category: "impact", volumeDb: -6 },
          },
        ],
      },
    ],
  };

  const mergedWithTl = mergeVaultData([], [], [], parsed.payload, [], [], [], existingLockedTl);
  assert.equal(mergedWithTl.restoredTimeline, true);
  assert.equal(mergedWithTl.timeline?.audioOffsetMs, 43_250);
  assert.equal(mergedWithTl.timeline?.tracks[0]?.clips[0]?.label, "User Locked Hit");

  // Backward-compatible v2.0.0 payload without timeline field
  const legacyJson = JSON.stringify({
    format: "framevault-vault",
    schemaVersion: "2.0.0",
    exportedAt: "2026-01-01T00:00:00.000Z",
    templates: [],
    bundles: [],
    analyses: [],
  });
  const legacyParsed = parseVaultImport(legacyJson);
  assert.equal(legacyParsed.ok, true);
  if (!legacyParsed.ok) return;
  assert.equal(legacyParsed.payload.timeline, undefined);
  const legacyMerged = mergeVaultData([], [], [], legacyParsed.payload, [], [], [], existingLockedTl);
  assert.equal(legacyMerged.restoredTimeline, false);
  assert.equal(legacyMerged.timeline?.tracks[0]?.clips[0]?.label, "User Locked Hit");
});

test("Step 4 collectExportSfxCues respects export bounds, mute flags, and sfxAudioMath gains", () => {
  const tl: TimelineState = {
    id: "tl_test",
    revision: 1,
    durationMs: 12_000,
    audioOffsetMs: 10_000,
    tracks: [
      {
        id: "trk_sfx",
        kind: "sfx",
        name: "SFX",
        locked: false,
        muted: false,
        clips: [
          {
            id: "early",
            trackId: "trk_sfx",
            label: "Click Early",
            startMs: 500,
            endMs: 700,
            lockedFields: [],
            fieldSource: {},
            params: { category: "click" },
          },
          {
            id: "in_range_riser",
            trackId: "trk_sfx",
            label: "Riser",
            startMs: 4_500,
            endMs: 6_500,
            lockedFields: [],
            fieldSource: {},
            params: { category: "riser", volumeDb: 0, intensity: 0.8 },
          },
          {
            id: "in_range_whoosh",
            trackId: "trk_sfx",
            label: "Whoosh",
            startMs: 2_000,
            endMs: 2_500,
            lockedFields: [],
            fieldSource: {},
            params: { category: "whoosh", volumeDb: -6, intensity: 0.7 },
          },
          {
            id: "muted_clip",
            trackId: "trk_sfx",
            label: "Impact Muted",
            startMs: 3_000,
            endMs: 3_500,
            lockedFields: [],
            fieldSource: {},
            params: { category: "impact", muted: true },
          },
          {
            id: "at_end_boundary",
            trackId: "trk_sfx",
            label: "Outside End",
            startMs: 6_000,
            endMs: 6_400,
            lockedFields: [],
            fieldSource: {},
            params: { category: "chime" },
          },
        ],
      },
      {
        id: "trk_audio_muted",
        kind: "audio",
        name: "Muted Audio",
        locked: false,
        muted: true,
        clips: [
          {
            id: "muted_track_cue",
            trackId: "trk_audio_muted",
            label: "Click Track Muted",
            startMs: 2_500,
            endMs: 2_700,
            lockedFields: [],
            fieldSource: {},
            params: { category: "click" },
          },
        ],
      },
    ],
  };

  const cues = collectExportSfxCues(tl, 1_500, 6_000);
  assert.deepEqual(
    cues.map((c) => c.clipId),
    ["in_range_whoosh", "in_range_riser"]
  );
  assert.equal(cues[0].delaySec, 0.5);
  assert.equal(cues[0].linearGain, dbToLinearGain(-6, 0.7));
  assert.equal(cues[1].delaySec, 3);
  // 4500..6500 clamped to rangeEnd 6000 => 1500ms duration
  assert.equal(cues[1].params.durationMs, 1500);
  assert.equal(cues[1].linearGain, dbToLinearGain(0, 0.8));
});

test("builtin Starter Style Packs resolve all slots and allow empty-Vault matching while preferring user bundles on ties", () => {
  assert.equal(BUILTIN_BUNDLES.length, 6);
  assert.ok(BUILTIN_TEMPLATES.length >= 42);

  const templateMap = new Map(BUILTIN_TEMPLATES.map((t) => [t.id, t]));
  for (const tpl of BUILTIN_TEMPLATES) {
    assert.equal(tpl.isBuiltin, true);
  }

  for (const bundle of BUILTIN_BUNDLES) {
    assert.equal(bundle.isBuiltin, true);
    assert.ok(bundle.slots.layoutId && templateMap.has(bundle.slots.layoutId), `missing layoutId for ${bundle.id}`);
    assert.ok(bundle.slots.typographyId && templateMap.has(bundle.slots.typographyId), `missing typographyId for ${bundle.id}`);
    assert.ok(bundle.slots.filterId && templateMap.has(bundle.slots.filterId), `missing filterId for ${bundle.id}`);
    assert.ok(bundle.slots.atmosphereId && templateMap.has(bundle.slots.atmosphereId), `missing atmosphereId for ${bundle.id}`);
    for (const id of bundle.slots.transitionIds) {
      assert.ok(templateMap.has(id), `missing transitionId ${id}`);
    }
    for (const id of bundle.slots.motionIds) {
      assert.ok(templateMap.has(id), `missing motionId ${id}`);
    }
    for (const id of bundle.slots.sfxIds) {
      assert.ok(templateMap.has(id), `missing sfxId ${id}`);
    }
  }

  // Empty user Vault still matches top Starter Packs and builds a valid starter timeline
  const sampleRate = 8_000;
  const totalSec = 24;
  const durationMs = totalSec * 1_000;
  const samples = new Float32Array(sampleRate * totalSec);
  for (let i = 0; i < samples.length; i++) {
    const t = i / sampleRate;
    const pulse = t % 0.5 < 0.06 ? 0.85 : 0.12;
    samples[i] = pulse * Math.sin(2 * Math.PI * 120 * t);
  }
  const songProfile = buildAudioSongProfileFromSamples("test_song.mp3", samples, sampleRate, durationMs);
  const emptyVaultMatches = findBestBundleMatches(
    songProfile,
    "auto",
    mergeBundlesWithBuiltins([]),
    mergeTemplatesWithBuiltins([]),
    3
  );
  assert.ok(emptyVaultMatches.length > 0);
  assert.equal(emptyVaultMatches[0].bundle.isBuiltin, true);

  // User bundle ties against a cloned builtin bundle must win rank 0
  const userClone = {
    ...BUILTIN_BUNDLES[0],
    id: "user_clone_bundle",
    name: "User Custom Noir",
    isBuiltin: false,
  };
  const tieMatches = findBestBundleMatches(
    songProfile,
    "auto",
    mergeBundlesWithBuiltins([userClone]),
    mergeTemplatesWithBuiltins([]),
    10
  );
  const cloneIdx = tieMatches.findIndex((m) => m.bundle.id === "user_clone_bundle");
  const builtinIdx = tieMatches.findIndex((m) => m.bundle.id === BUILTIN_BUNDLES[0].id);
  assert.ok(cloneIdx !== -1 && builtinIdx !== -1);
  assert.ok(cloneIdx < builtinIdx);

  // buildStarterTimelineFromPlan also works with merged builtins and empty user Vault
  const plan = {
    id: "plan_empty_vault_test",
    createdAt: "2026-01-01T00:00:00.000Z",
    songTitle: cleanSongTitle(songProfile.fileName),
    vibeOverride: "auto" as const,
    bundleId: emptyVaultMatches[0].bundle.id,
    bundleName: emptyVaultMatches[0].bundle.name,
    windowStartMs: 0,
    windowEndMs: 24_000,
    audioProfile: songProfile,
    blueprint: {
      title: "Midnight Visual Blueprint",
      styleDirection: "Editorial pacing on beat accents.",
      colorStrategy: "Use the bundle accent hex on highlights.",
      pacingRule: "Cut on peaks.",
      whyStyleFits: "Matches tempo and warmth.",
      hookPlan: "Open on dark street silhouette.",
      cutMomentsMs: songProfile.beatMarkersMs.slice(0, 8),
      segments: songProfile.sections.slice(0, 3).map((sec) => ({
        startMs: sec.startMs,
        endMs: sec.endMs,
        role: sec.role,
        visualConcept: "rainy neon street",
        onScreenText: "Test line",
        typographyStyle: "Editorial Duo",
        transitionIn: "dissolve",
        sfxCue: "soft whoosh",
        energyNote: "steady pulse",
      })),
    },
  };
  const starterTimeline = buildStarterTimelineFromPlan(
    createDefaultTimelineState(24_000),
    plan,
    emptyVaultMatches[0].bundle,
    mergeTemplatesWithBuiltins([])
  );
  assert.ok((starterTimeline.tracks.find((t) => t.kind === "video")?.clips.length ?? 0) > 0);
});

test("buildRawAutoEditTimeline advances single 60s video sequentially across 6+ beat cuts with audioOffsetMs and locked track guard", () => {
  const beatMarkersMs: number[] = [];
  for (let ms = 0; ms <= 45_000; ms += 500) {
    beatMarkersMs.push(ms);
  }
  const songProfile = {
    fileName: "Midnight_Echoes.mp3",
    durationMs: 45_000,
    estimatedBpm: 120,
    bpmConfidence: 0.9,
    beatMarkersMs,
    energyBuckets: new Array(45).fill(0.4).map((_, i) => (i >= 10 && i <= 32 ? 0.85 : 0.35)),
    sections: [
      { id: "sec_1", role: "intro" as const, startMs: 0, endMs: 10_000, avgEnergy: 0.35 },
      { id: "sec_2", role: "drop" as const, startMs: 10_000, endMs: 32_000, avgEnergy: 0.85 },
      { id: "sec_3", role: "outro" as const, startMs: 32_000, endMs: 45_000, avgEnergy: 0.35 },
    ],
  };

  const singleLongVideo = {
    id: "raw_vid_60s",
    name: "NightWalk.mp4",
    kind: "video" as const,
    objectUrl: "blob:http://localhost:3000/raw-60s",
    durationMs: 60_000,
    width: 1080,
    height: 1920,
  };

  const lockedBase = createDefaultTimelineState(15_000);
  lockedBase.tracks = lockedBase.tracks.map((tr) =>
    tr.id === "trk_text"
      ? {
          ...tr,
          locked: true,
          clips: [
            {
              id: "locked_txt",
              trackId: "trk_text",
              label: "Keep Me Locked",
              startMs: 0,
              endMs: 2_000,
              lockedFields: [],
              fieldSource: {},
              params: { sampleText: "Keep Me Locked" },
            },
          ],
        }
      : tr
  );

  const res = buildRawAutoEditTimeline({
    existingTimeline: lockedBase,
    audioProfile: songProfile,
    rawFiles: [singleLongVideo],
    userBundles: [],
    userTemplates: [],
    windowStartMs: 10_000,
    windowEndMs: 25_000,
    includeOpeningTitle: true,
  });

  assert.equal(res.timeline.audioOffsetMs, 10_000);
  assert.equal(res.timeline.durationMs, 15_000);

  const videoClips = res.timeline.tracks.find((t) => t.id === "trk_video")?.clips ?? [];
  assert.ok(videoClips.length >= 6, `expected >= 6 beat cuts, got ${videoClips.length}`);

  let expectedCursor = 0;
  for (const clip of videoClips) {
    assert.equal(clip.rawAssetId, "raw_vid_60s");
    assert.equal(clip.sourceStartMs, expectedCursor);
    assert.equal(clip.params.muted, true);
    expectedCursor += clip.endMs - clip.startMs;
  }

  // Locked text track must remain untouched
  const textTrack = res.timeline.tracks.find((t) => t.id === "trk_text");
  assert.equal(textTrack?.clips.length, 1);
  assert.equal(textTrack?.clips[0].id, "locked_txt");
});

test("buildRawAutoEditTimeline no-song raw-only mode builds rhythmic cuts in 1200..2500ms, caps at 30s, and emits zero section-label text", () => {
  const twoImages = [
    {
      id: "img_1",
      name: "frame_one.jpg",
      kind: "image" as const,
      objectUrl: "blob:http://localhost:3000/img1",
      durationMs: 3_000,
      width: 1080,
      height: 1920,
    },
    {
      id: "img_2",
      name: "frame_two.jpg",
      kind: "image" as const,
      objectUrl: "blob:http://localhost:3000/img2",
      durationMs: 3_000,
      width: 1080,
      height: 1920,
    },
  ];

  const shortRes = buildRawAutoEditTimeline({
    existingTimeline: createDefaultTimelineState(15_000),
    audioProfile: null,
    rawFiles: twoImages,
    userBundles: [],
    userTemplates: [],
  });

  assert.equal(shortRes.timeline.audioOffsetMs, 0);
  assert.equal(shortRes.timeline.durationMs, 6_000);
  const shortVideoClips = shortRes.timeline.tracks.find((t) => t.id === "trk_video")?.clips ?? [];
  assert.ok(shortVideoClips.length >= 3);
  for (const clip of shortVideoClips) {
    const dur = clip.endMs - clip.startMs;
    assert.ok(dur >= 1_200 && dur <= 2_500, `cut duration ${dur} out of [1200, 2500]`);
  }
  const shortTextClips = shortRes.timeline.tracks.find((t) => t.id === "trk_text")?.clips ?? [];
  assert.equal(shortTextClips.length, 0);

  // Mixed long clips cap cleanly at 30s, and lyrics populate text without section labels
  const manyVideos = Array.from({ length: 6 }, (_, i) => ({
    id: `vid_${i}`,
    name: `clip_${i}.mp4`,
    kind: "video" as const,
    objectUrl: `blob:http://localhost:3000/v${i}`,
    durationMs: 12_000,
    width: 1080,
    height: 1920,
  }));

  const longRes = buildRawAutoEditTimeline({
    existingTimeline: createDefaultTimelineState(15_000),
    audioProfile: null,
    rawFiles: manyVideos,
    userBundles: [],
    userTemplates: [],
    lyricsText: "Midnight city lights\nDriving till sunrise",
  });

  assert.equal(longRes.timeline.durationMs, 30_000);
  const longVideoClips = longRes.timeline.tracks.find((t) => t.id === "trk_video")?.clips ?? [];
  for (const clip of longVideoClips) {
    const dur = clip.endMs - clip.startMs;
    assert.ok(dur >= 1_200 && dur <= 2_500, `cut duration ${dur} out of [1200, 2500]`);
  }
  const longTextClips = longRes.timeline.tracks.find((t) => t.id === "trk_text")?.clips ?? [];
  assert.equal(longTextClips.length, 2);
  for (const tc of longTextClips) {
    const txt = String(tc.params.sampleText ?? "").toUpperCase();
    assert.ok(!["INTRO", "DROP", "VERSE", "BUILD", "OUTRO"].includes(txt));
  }

  // Opening title option emits exactly 1 opening clip when enabled and lyrics omitted
  const titleRes = buildRawAutoEditTimeline({
    existingTimeline: createDefaultTimelineState(15_000),
    audioProfile: null,
    rawFiles: twoImages,
    userBundles: [],
    userTemplates: [],
    includeOpeningTitle: true,
    openingTitle: "AFTER HOURS",
  });
  const titleTextClips = titleRes.timeline.tracks.find((t) => t.id === "trk_text")?.clips ?? [];
  assert.equal(titleTextClips.length, 1);
  assert.equal(titleTextClips[0].params.sampleText, "AFTER HOURS");
});

test("Pure Kinetic cleanKineticLyricsLines & splitLyricsToBeatHits keep real words intact, strip tags, and rotate 5 compositions without repeats", () => {
  // Tag-only or empty input -> [] with zero invented section words
  assert.deepEqual(cleanKineticLyricsLines(""), []);
  assert.deepEqual(cleanKineticLyricsLines("[Intro]\n[Chorus]\n(x2)\n(repeat)"), []);
  assert.deepEqual(splitLyricsToBeatHits("[Verse 1]\n[Drop]", [0, 1000, 2000], 10_000), []);

  const rawLyrics = [
    "[Verse 1]",
    "Reflections shatter across the midnight boulevard",
    "Only friends pretend everything stays simple (x2)",
    "[Chorus]",
    "Run through neon rain until dawn breaks",
    "Hold steady when the bass drops low",
    "Never look back on the glowing highway",
  ].join("\n");

  const cleaned = cleanKineticLyricsLines(rawLyrics);
  assert.equal(cleaned.length, 5);
  for (const line of cleaned) {
    assert.ok(!/\[|\]|\(x2\)/i.test(line));
  }

  const beats = Array.from({ length: 28 }, (_, i) => i * 750);
  const hits = splitLyricsToBeatHits(rawLyrics, beats, 24_000, {
    dropRangesMs: [{ startMs: 10_000, endMs: 22_000 }],
  });

  assert.ok(hits.length >= 10, `Expected >= 10 kinetic hits, got ${hits.length}`);

  // All real words preserved in exact order with zero mid-word splitting and 1..4 words per hit
  const expectedWords = cleaned.join(" ").split(/\s+/).filter(Boolean);
  const hitWords = hits.flatMap((h) => h.text.split(/\s+/).filter(Boolean));
  assert.deepEqual(hitWords, expectedWords);

  const seenCompositions = new Set<string>();
  const flashTimes: number[] = [];

  for (let i = 0; i < hits.length; i++) {
    const wordCount = hits[i].text.split(/\s+/).filter(Boolean).length;
    assert.ok(wordCount >= 1 && wordCount <= 4, `Hit "${hits[i].text}" has ${wordCount} words`);
    assert.ok(hits[i].startMs < hits[i].endMs);
    seenCompositions.add(hits[i].composition);
    if (i > 0) {
      assert.notEqual(
        hits[i].composition,
        hits[i - 1].composition,
        `Consecutive hits ${i - 1} and ${i} repeated composition ${hits[i].composition}`
      );
    }
    if (hits[i].isDropFlash) {
      flashTimes.push(hits[i].startMs);
    }
  }

  assert.equal(seenCompositions.size, KINETIC_COMPOSITIONS.length, "Expected all 5 compositions to appear");
  assert.ok(flashTimes.length >= 1, "Expected at least one drop flash hit");
  for (let i = 1; i < flashTimes.length; i++) {
    assert.ok(
      flashTimes[i] - flashTimes[i - 1] >= DROP_FLASH_COOLDOWN_MS,
      `Drop flash cooldown violated: ${flashTimes[i - 1]} -> ${flashTimes[i]}`
    );
  }
});

test("Pure Kinetic computeDropFlashPolarity, resolvePureKineticPolarityColors, and left-aligned layoutStyledWords behave deterministically", () => {
  const clips: TimelineState["tracks"][number]["clips"] = [
    {
      id: "k1",
      trackId: "trk_text",
      label: "One",
      startMs: 1_000,
      endMs: 2_200,
      lockedFields: [],
      fieldSource: {},
      kineticMeta: { composition: "hero-center", index: 0, total: 3, isDropFlash: true, accentWordIndex: 0 },
      params: {},
    },
    {
      id: "k2_too_soon",
      trackId: "trk_text",
      label: "Two",
      startMs: 2_200,
      endMs: 3_400,
      lockedFields: [],
      fieldSource: {},
      kineticMeta: { composition: "left-rule", index: 1, total: 3, isDropFlash: true, accentWordIndex: 0 },
      params: {},
    },
    {
      id: "k3_after_cooldown",
      trackId: "trk_text",
      label: "Three",
      startMs: 3_400,
      endMs: 4_800,
      lockedFields: [],
      fieldSource: {},
      kineticMeta: { composition: "split-wipe", index: 2, total: 3, isDropFlash: true, accentWordIndex: 0 },
      params: {},
    },
  ];

  // Peak inversion at flash start, decaying over 150ms
  const peak = computeDropFlashPolarity(clips, 1_000);
  const mid = computeDropFlashPolarity(clips, 1_075);
  const decayed = computeDropFlashPolarity(clips, 1_160);
  assert.equal(peak.inverted, true);
  assert.equal(peak.flashStrength, 1);
  assert.ok(mid.inverted && mid.flashStrength > 0.2 && mid.flashStrength < 0.7);
  assert.equal(decayed.inverted, false);
  assert.equal(decayed.flashStrength, 0);

  // Cooldown suppresses k2 (<2000ms after k1) and allows k3 (>=2000ms after k1)
  assert.equal(computeDropFlashPolarity(clips, 2_210).inverted, false);
  assert.equal(computeDropFlashPolarity(clips, 3_410).inverted, true);

  const normalColors = resolvePureKineticPolarityColors({
    baseFillHex: "#F4EFE6",
    baseAccentHex: "#E5A93C",
    ambientColors: ["#1E2D3D", "#334155", "#E5A93C"],
    flashStrength: 0,
  });
  const flashColors = resolvePureKineticPolarityColors({
    baseFillHex: "#F4EFE6",
    baseAccentHex: "#E5A93C",
    ambientColors: ["#1E2D3D", "#334155", "#E5A93C"],
    flashStrength: 1,
  });
  assert.equal(normalColors.inverted, false);
  assert.equal(flashColors.inverted, true);
  assert.notEqual(normalColors.bgHex, flashColors.bgHex);
  assert.notEqual(normalColors.fgHex, flashColors.fgHex);
  assert.equal(formatKineticIndexStamp(0, 8), "01 / 08");

  // Left-aligned word layout begins cleanly at x = 0 with safe inter-word gaps
  const leftLayout = layoutStyledWords({
    words: [
      { text: "Left", fontSpec: '700 48px "Plus Jakarta Sans"', isItalic: false },
      { text: "rule", fontSpec: 'italic 400 48px "Instrument Serif"', isItalic: true },
    ],
    fontSizePx: 48,
    align: "left",
    measureWord: (w) => w.length * 24,
    measureSpace: () => 10,
  });
  assert.equal(leftLayout.words[0].x, 0);
  assert.ok(leftLayout.words[1].x >= leftLayout.words[0].widthPx + 48 * 0.28 - 0.001);
});

test("buildKineticTimeline works with empty Vault, respects locked tracks, and supports snapshot Undo/Redo & Vault round-trip", () => {
  const existing = createDefaultTimelineState(15_000);
  // Populate video track to verify kinetic build clears unlocked video clips, while respecting locked tracks
  existing.tracks = existing.tracks.map((tr) => {
    if (tr.id === "trk_video") {
      return {
        ...tr,
        clips: [
          {
            id: "old_vid_1",
            trackId: "trk_video",
            label: "Old Clip",
            startMs: 0,
            endMs: 5_000,
            lockedFields: [],
            fieldSource: {},
            params: {},
          },
        ],
      };
    }
    if (tr.id === "trk_fx") {
      return {
        ...tr,
        locked: true,
        clips: [
          {
            id: "locked_fx",
            trackId: "trk_fx",
            label: "Locked Grade",
            startMs: 0,
            endMs: 15_000,
            lockedFields: [],
            fieldSource: {},
            params: { brightness: 1.05 },
          },
        ],
      };
    }
    return tr;
  });

  const songProfile = {
    fileName: "Neon_Pulse.mp3",
    durationMs: 36_000,
    estimatedBpm: 124,
    bpmConfidence: 0.9,
    beatMarkersMs: Array.from({ length: 72 }, (_, i) => i * 500),
    energyBuckets: new Array(36).fill(0.4).map((_, i) => (i >= 12 && i <= 28 ? 0.9 : 0.35)),
    sections: [
      { id: "s1", role: "intro" as const, startMs: 0, endMs: 12_000, avgEnergy: 0.35 },
      { id: "s2", role: "drop" as const, startMs: 12_000, endMs: 28_000, avgEnergy: 0.9 },
      { id: "s3", role: "outro" as const, startMs: 28_000, endMs: 36_000, avgEnergy: 0.35 },
    ],
  };

  const res = buildKineticTimeline({
    existingTimeline: existing,
    audioProfile: songProfile,
    rawLyrics: "City lights flicker fast\nThrough the dark glass\nFeel the bass collide",
    userBundles: [],
    userTemplates: [],
    windowStartMs: 12_000,
    windowEndMs: 27_000,
  });

  assert.equal(res.timeline.visualMode, "pure-kinetic");
  assert.equal(res.timeline.audioOffsetMs, 12_000);
  assert.equal(res.timeline.durationMs, 15_000);
  assert.equal(res.timeline.tracks.find((t) => t.id === "trk_video")?.clips.length, 0);
  assert.equal(res.timeline.tracks.find((t) => t.id === "trk_fx")?.clips[0]?.id, "locked_fx");
  const textClips = res.timeline.tracks.find((t) => t.id === "trk_text")?.clips ?? [];
  assert.ok(textClips.length >= 3);
  assert.ok(textClips.every((c) => Boolean(c.kineticMeta?.composition)));

  // Vault JSON round-trip preserves visualMode: "pure-kinetic"
  const exported = serializeVaultExport([], [], [], [], [], [], res.timeline);
  const parsed = parseVaultImport(exported);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.payload.timeline?.visualMode, "pure-kinetic");
  }

  // Snapshot Undo & Redo restores previous B-roll timeline cleanly and redoes back to pure-kinetic
  const snapPatch: TimelinePatch = {
    patchId: "patch_snap_kinetic",
    schemaVersion: "2.0.0",
    baseRevision: res.timeline.revision,
    source: "manual",
    summary: "Build Pure Kinetic",
    destructive: false,
    requiresApproval: false,
    approvalReasons: [],
    affectedTrackIds: ["trk_text", "trk_video"],
    affectedClipIds: [],
    operations: [],
    previousStateSnapshot: existing,
    nextStateSnapshot: res.timeline,
    createdAt: new Date().toISOString(),
  };
  const undone = undoTimelinePatch(res.timeline, snapPatch);
  assert.equal(undone.tracks.find((t) => t.id === "trk_video")?.clips[0]?.id, "old_vid_1");
  const redone = applyTimelinePatch(
    undone,
    { ...snapPatch, baseRevision: undone.revision },
    { approvalGranted: true, allowLockedOverride: true }
  );
  assert.equal(redone.ok, true);
  if (redone.ok) {
    assert.equal(redone.nextState.visualMode, "pure-kinetic");
    assert.equal(redone.nextState.tracks.find((t) => t.id === "trk_video")?.clips.length, 0);
  }
});

test("splitLyricsToBeatHits eliminates dead blank screens across sparse beat gaps and detectBeatMarkersMs preserves verse peaks", () => {
  assert.equal(MAX_SNAP_DISTANCE_MS, 450);
  const sparseLyrics = [
    "Echoes in the dark",
    "Shadows on the glass",
    "Waiting for the dawn",
    "Hold on until dawn",
    "Lights begin to fade",
    "Hear the thunder roll",
    "Running through the rain",
    "Never letting go",
  ].join("\n");

  // 11.5s sparse hole between 3500ms and 15000ms must NEVER produce a blank hole
  const sparseBeats = [0, 3_500, 15_000, 16_500, 29_000];
  const hits = splitLyricsToBeatHits(sparseLyrics, sparseBeats, 30_000);
  assert.equal(hits.length, 8);
  assert.equal(hits[0].startMs, 0);
  assert.equal(hits[hits.length - 1].endMs, 30_000);

  for (let i = 1; i < hits.length; i++) {
    const gap = hits[i].startMs - hits[i - 1].endMs;
    assert.ok(gap >= 0 && gap <= 100, `Expected <= 100ms gap between hits ${i - 1} and ${i}, got ${gap}ms`);
  }

  // Bucketed beat detection preserves quieter early-verse peaks even when chorus (30-45s) has stronger peaks
  const envelopeHz = 10;
  const totalSec = 60;
  const env = new Array(totalSec * envelopeHz).fill(0.05);
  for (let t = 2; t < 14; t += 1) env[t * envelopeHz] = 0.36; // quieter verse in 0..15s
  for (let t = 30; t < 44; t += 0.5) env[Math.round(t * envelopeHz)] = 0.98; // loud chorus in 30..45s
  const markers = detectBeatMarkersMs(env, envelopeHz, 60_000, 350, 12);
  const earlyVerseMarkers = markers.filter((m) => m < 15_000);
  assert.ok(
    earlyVerseMarkers.length >= 2,
    `Expected >= 2 beat markers preserved in quieter 0-15s bucket, got ${earlyVerseMarkers.length}`
  );
});

test("parseLrcLyrics carries active pre-window line at 0ms, caps trailing holds, and emits end-tag in buildKineticTimeline", () => {
  const lrc = [
    "[00:04.00] Earlier line should not carry",
    "[00:12.00] Active line at window start",
    "[Verse 1]",
    "[00:46.20] Reflections in the water",
    "[Chorus]",
    "[00:49.50] Fading in the dark",
    "[00:54.00] Still standing in the rain",
    "[01:18.00] After window ignored",
  ].join("\n");

  const hits = parseLrcLyrics(lrc, 45_000, 75_000);
  assert.equal(hits.length, 4);
  assert.equal(hits[0].text, "Active line at window start");
  assert.equal(hits[0].startMs, 0);
  assert.equal(hits[0].endMs, 1_200);
  assert.equal(hits[1].text, "Reflections in the water");
  assert.equal(hits[1].startMs, 1_200);
  assert.equal(hits[1].endMs, 4_500);
  assert.equal(hits[2].text, "Fading in the dark");
  assert.equal(hits[2].startMs, 4_500);
  assert.equal(hits[2].endMs, 9_000);
  assert.equal(hits[3].text, "Still standing in the rain");
  assert.equal(hits[3].startMs, 9_000);
  assert.equal(hits[3].endMs, 9_000 + MAX_TRAILING_HOLD_MS);

  // When first in-window line starts < 350ms into window, no pre-window line is injected
  const immediateHits = parseLrcLyrics("[00:10.00] Early\n[00:45.10] Right on beat", 45_000, 60_000);
  assert.equal(immediateHits[0].text, "Right on beat");
  assert.equal(immediateHits[0].startMs, 100);

  const existing = createDefaultTimelineState(15_000);
  const profile = {
    fileName: "Reflections.mp3",
    durationMs: 120_000,
    estimatedBpm: 118,
    bpmConfidence: 0.85,
    beatMarkersMs: [45_000, 47_000, 50_000],
    energyBuckets: new Array(120).fill(0.5),
    sections: [{ id: "sec_1", role: "drop" as const, startMs: 45_000, endMs: 75_000, avgEnergy: 0.85 }],
  };
  const built = buildKineticTimeline({
    existingTimeline: existing,
    audioProfile: profile,
    rawLyrics: lrc,
    userBundles: [],
    userTemplates: [],
    windowStartMs: 45_000,
    windowEndMs: 75_000,
  });
  assert.equal(built.hits.length, 5);
  assert.equal(built.hits[0].startMs, 0);
  assert.equal(built.hits[3].endMs, 9_000 + TRAIL_LYRIC_CAP_MS);
  assert.equal(built.hits[4].isEndTag, true);
  assert.equal(built.hits[4].text, "Reflections");
  assert.equal(built.hits[4].startMs, 9_000 + TRAIL_LYRIC_CAP_MS);
  assert.equal(built.hits[4].endMs, 30_000);
  assert.equal(built.timeline.audioOffsetMs, 45_000);
  assert.equal(built.designSystem.showGrid, false);
});

test("computeEditorialFontSizePx scales 9:16 drop-flash text strictly larger than normal hits", () => {
  const normalSize = computeEditorialFontSizePx(720, 1280, 0.072, "verse", false);
  const dropFlashSize = computeEditorialFontSizePx(720, 1280, 0.082, "drop", true);
  assert.ok(
    dropFlashSize > normalSize,
    `Expected drop-flash size (${dropFlashSize}px) > normal size (${normalSize}px)`
  );
});

test("LRCLIB lyrics helpers parse Artist - Track queries, normalize records, and rank synced matches first by duration", () => {
  assert.deepEqual(parseArtistTrackQuery("The Neighbourhood - Reflections"), {
    artist: "The Neighbourhood",
    track: "Reflections",
  });
  assert.deepEqual(parseArtistTrackQuery("Reflections Only"), {});

  // Instrumental or empty records are omitted cleanly
  assert.equal(
    normalizeLrclibRecord({ id: 1, trackName: "Beat", artistName: "Prod", instrumental: true, syncedLyrics: "[00:01.00] hi" }),
    null
  );
  assert.equal(normalizeLrclibRecord({ id: 2, trackName: "Empty", artistName: "Artist" }), null);

  const ranked = rankLyricsMatches(
    [
      {
        id: 10,
        trackName: "Reflections",
        artistName: "The Neighbourhood",
        albumName: "Hard To Imagine",
        duration: 244,
        plainLyrics: "Reflections in the water",
      },
      {
        id: 11,
        trackName: "Reflections",
        artistName: "The Neighbourhood",
        albumName: "Acoustic",
        duration: 185,
        syncedLyrics: "[00:10.00] Acoustic version",
      },
      {
        id: 12,
        trackName: "Reflections",
        artistName: "The Neighbourhood",
        albumName: "Hard To Imagine",
        duration: 245,
        syncedLyrics: "[00:12.30] Where have you been",
        plainLyrics: "Where have you been",
      },
    ],
    244
  );

  assert.equal(ranked.length, 3);
  // Synced matches come before plain-only matches, and closest duration (245 vs 244) wins
  assert.equal(ranked[0].id, 12);
  assert.equal(ranked[0].hasSynced, true);
  assert.equal(ranked[1].id, 11);
  assert.equal(ranked[1].hasSynced, true);
  assert.equal(ranked[2].id, 10);
  assert.equal(ranked[2].hasSynced, false);
});

test("wrapTextLines rebalances 2-line single-paragraph orphan words <= 4 chars", () => {
  const mono = (s: string) => s.length * 10;
  // Width 175 fits "I see myself in" (150px) leaving "you" (30px) as a 3-char orphan.
  // Balanced split picks ["I see myself", "in you"] where both fit <= 175px.
  const lines = wrapTextLines("I see myself in you", 175, mono);
  assert.deepEqual(lines, ["I see myself", "in you"]);
});

test("Starter Packs expose coordinated BundleDesignSystem configs with grid disabled on editorial/music packs", () => {
  assert.equal(BUILTIN_BUNDLES.length, 6);
  for (const bundle of BUILTIN_BUNDLES) {
    const ds = resolveBundleDesignSystem(bundle);
    assert.match(ds.palette.ground, /^#[0-9a-f]{6}$/i);
    assert.match(ds.palette.secondaryWash, /^#[0-9a-f]{6}$/i);
    assert.match(ds.palette.ink, /^#[0-9a-f]{6}$/i);
    assert.match(ds.palette.accent, /^#[0-9a-f]{6}$/i);
    if (bundle.name === "Dark UI Editorial" || bundle.name === "Retro CRT Loop") {
      assert.equal(ds.showGrid, true);
      assert.equal(ds.showCornerMarks, true);
      assert.equal(ds.bgStyle, "terminal-matrix");
    } else {
      assert.equal(ds.showGrid, false);
      assert.equal(ds.showCornerMarks, false);
    }
  }
  const fallbackTech = resolveBundleDesignSystem(undefined, "dark-ui-code");
  assert.equal(fallbackTech.showGrid, true);
  const fallbackEditorial = resolveBundleDesignSystem(undefined, "editorial-noir");
  assert.equal(fallbackEditorial.showGrid, false);
});

test("chooseAccentWordIndex honors accentRule and penalizes repeated recent words", () => {
  const idxVerb = chooseAccentWordIndex("Clouds slowly drift away", "verbs-only", []);
  assert.equal(idxVerb, 2); // "drift"

  const idxContrast = chooseAccentWordIndex("Standing inside the room", "contrast-word", []);
  assert.equal(idxContrast, 1); // "inside"

  // Penalizing "shadows" prevents repeating the same word across consecutive hits
  const idxFresh = chooseAccentWordIndex("Chasing shadows tonight", "keyword", ["shadows"]);
  assert.notEqual(idxFresh, 1);
});

test("computeKineticTextMotion and computeWordEntryState vary cleanly by motionCurve and transition", () => {
  const editorial = computeKineticTextMotion(120, 0, 2400, [], "editorial-ease", "soft-dissolve");
  const linear = computeKineticTextMotion(120, 0, 2400, [], "linear-type", "typewriter-snap");
  assert.equal(linear.blurPx, 0);
  assert.equal(linear.swayYPx, 0);
  assert.ok(editorial.blurPx > 0);

  const springWord = computeWordEntryState(90, 0, 3, 2400, "snappy-spring", "hard-cut-flash");
  const linearWord = computeWordEntryState(90, 0, 3, 2400, "linear-type", "typewriter-snap");
  assert.equal(linearWord.blurPx, 0);
  assert.equal(linearWord.scale, 1);
  assert.ok(springWord.opacity > 0);
});

test("balanceLyricLines fixes 3-line orphan wraps like 'I tried to put it out for you to get'", () => {
  const input = "I tried to put it out for you to get";
  const balanced = balanceLyricLines(input);
  const splitLines = balanced.split("\n");
  assert.ok(splitLines.length >= 2 && splitLines.length <= 3, `Expected 2-3 lines, got ${splitLines.length}`);
  const lastWords = splitLines[splitLines.length - 1].trim().split(/\s+/).filter(Boolean);
  assert.ok(
    !(lastWords.length === 1 && lastWords[0].length <= 4),
    `Trailing orphan found in: ${JSON.stringify(splitLines)}`
  );
  // Preserves exact words without dropping or inventing any token
  assert.deepEqual(balanced.split(/\s+/), input.split(/\s+/));

  // Verify untouched wrapTextLines keeps the balanced lines intact at typical 9:16 width
  const mono = (s: string) => s.length * 10;
  const wrapped = wrapTextLines(balanced, 180, mono);
  assert.deepEqual(wrapped, splitLines);

  // Short 1-3 word lines stay untouched on a single line
  assert.equal(balanceLyricLines("Stay here tonight"), "Stay here tonight");
});

test("parseLrcLyrics and buildKineticTimeline prepend subtle opening song-title card when first lyric starts >= 3s", () => {
  assert.equal(MIN_OPENING_TITLE_MS, 3_000);
  const lrc = [
    "[00:04.50] First line after intro",
    "[00:08.00] Second line follows",
  ].join("\n");

  const hits = parseLrcLyrics(lrc, 0, 12_000, { trackTitle: "Reflections.mp3" });
  assert.equal(hits.length, 3);
  assert.equal(hits[0].text, "Reflections");
  assert.equal(hits[0].startMs, 0);
  assert.equal(hits[0].endMs, 4_500);
  assert.equal(hits[0].isOpeningTitle, true);
  assert.equal(hits[0].isEndTag, true);
  assert.equal(hits[1].text, "First line after intro");
  assert.equal(hits[1].startMs, 4_500);

  // No opening title card when first lyric starts < 3s
  const fastHits = parseLrcLyrics("[00:01.80] Starts quickly\n[00:05.00] Next line", 0, 9_000, {
    trackTitle: "Reflections.mp3",
  });
  assert.equal(fastHits.length, 2);
  assert.equal(fastHits[0].isOpeningTitle, undefined);

  // buildKineticTimeline emits distinct _txt_intro ID, role: intro, and non-tech grid disabled
  const built = buildKineticTimeline({
    existingTimeline: createDefaultTimelineState(15_000),
    audioProfile: {
      fileName: "Reflections.mp3",
      durationMs: 120_000,
      estimatedBpm: 118,
      bpmConfidence: 0.85,
      beatMarkersMs: [0, 4_500, 8_000],
      energyBuckets: new Array(120).fill(0.5),
      sections: [{ id: "sec_1", role: "verse", startMs: 0, endMs: 12_000, avgEnergy: 0.5 }],
    },
    rawLyrics: lrc,
    userBundles: [],
    userTemplates: [],
    preferredBundleId: "builtin_bnd_midnight_indie_noir",
    windowStartMs: 0,
    windowEndMs: 12_000,
  });

  const textTrack = built.timeline.tracks.find((t) => t.id === "trk_text")!;
  assert.equal(textTrack.clips[0].startMs, 0);
  assert.equal(textTrack.clips[0].endMs, 4_500);
  assert.equal(textTrack.clips[0].params.role, "intro");
  assert.equal(textTrack.clips[0].params.kineticIsEndTag, true);
  assert.equal(textTrack.clips[0].params.designShowGrid, false);
  assert.equal(textTrack.clips[0].params.designShowCornerMarks, false);
  assert.ok(textTrack.clips[0].id.endsWith("_txt_intro"));
  assert.equal(built.designSystem.showGrid, false);
  assert.equal(built.designSystem.showCornerMarks, false);
});
