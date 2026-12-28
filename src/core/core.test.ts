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
  detectBeatMarkersMs,
  estimateBpmFromOnsets,
  segmentSongSections,
} from "./audioAnalyzer";
import {
  buildStarterTimelineFromPlan,
  findBestBundleMatches,
  formatDirectorSheetMarkdown,
  validateVideoBlueprint,
} from "./directorTools";
import {
  CODEC_CANDIDATES,
  clampExportRange,
  computeEditorialFontSizePx,
  computeTextMotion,
  detectSupportedExportFormat,
  mimeToExtension,
  parseExportClockInput,
  sanitizeExportFileName,
  wrapTextLines,
  wrapTextToFit,
} from "./videoExporter";
import { buildSegmentSearchQuery, validateProxyMediaUrl } from "./mediaKeywords";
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
    assert.equal(nextTl.tracks[1].clips[0].id, "locked_txt"); // Locked track untouched
    assert.ok(nextTl.tracks[0].clips.length === validated.blueprint.segments.length);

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
