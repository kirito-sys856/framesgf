import test from "node:test";
import assert from "node:assert/strict";
import { createDefaultTimelineState } from "./patchEngine";
import {
  MOTION_EASING_PRESETS,
  STATIC_HOLD_IMAGE_OR_TEXT_MS,
  STATIC_HOLD_VIDEO_MS,
  runTimelineQc,
} from "./timelineQc";

test("runTimelineQc uses 4.5s static hold threshold for text/images and 9.0s for continuous video", () => {
  const tl = createDefaultTimelineState(12_000);
  const videoTrack = tl.tracks.find((t) => t.id === "trk_video")!;
  const textTrack = tl.tracks.find((t) => t.id === "trk_text")!;

  // 6.0s video A-roll clip -> must NOT be flagged (under 9.0s threshold)
  videoTrack.clips = [
    {
      id: "aroll_6s",
      trackId: "trk_video",
      label: "Talking head 6s",
      startMs: 0,
      endMs: 6_000,
      rawAssetId: "asset_vid",
      lockedFields: [],
      fieldSource: {},
      params: {},
    },
    // 10.2s video clip -> flagged at info level (> 9.0s)
    {
      id: "aroll_10s",
      trackId: "trk_video",
      label: "Talking head 10s",
      startMs: 6_000,
      endMs: 16_200,
      rawAssetId: "asset_vid",
      lockedFields: [],
      fieldSource: {},
      params: {},
    },
    // 5.0s static image -> flagged at warn level (> 4.5s)
    {
      id: "still_5s",
      trackId: "trk_video",
      label: "Still frame",
      startMs: 0,
      endMs: 5_000,
      rawAssetId: "asset_img",
      lockedFields: [],
      fieldSource: {},
      params: {},
    },
  ];
  // 5.2s text card -> flagged at warn level (> 4.5s)
  textTrack.clips = [
    {
      id: "txt_5s",
      trackId: "trk_text",
      label: "Title card",
      startMs: 0,
      endMs: 5_200,
      lockedFields: [],
      fieldSource: {},
      params: { sampleText: "Intro card" },
    },
  ];

  const registry = {
    asset_vid: { id: "asset_vid", name: "a.mp4", kind: "video" as const, objectUrl: "blob:v", durationMs: 15_000, width: 1080, height: 1920 },
    asset_img: { id: "asset_img", name: "b.png", kind: "image" as const, objectUrl: "blob:i", durationMs: 5_000, width: 1080, height: 1920 },
  };

  assert.equal(STATIC_HOLD_IMAGE_OR_TEXT_MS, 4_500);
  assert.equal(STATIC_HOLD_VIDEO_MS, 9_000);

  const qc = runTimelineQc(tl, registry);
  assert.equal(qc.issues.some((i) => i.clipId === "aroll_6s"), false);
  assert.equal(qc.issues.find((i) => i.clipId === "aroll_10s")?.severity, "info");
  assert.equal(qc.issues.find((i) => i.clipId === "still_5s")?.severity, "warn");
  assert.equal(qc.issues.find((i) => i.clipId === "txt_5s")?.severity, "warn");
});

test("runTimelineQc flags 3+ consecutive repeated compositions and ignores static hold covered by motion", () => {
  const tl = createDefaultTimelineState(12_000);
  const textTrack = tl.tracks.find((t) => t.id === "trk_text")!;
  const motionTrack = tl.tracks.find((t) => t.id === "trk_motion")!;

  textTrack.clips = [
    {
      id: "c1",
      trackId: "trk_text",
      label: "Line 1",
      startMs: 0,
      endMs: 2_000,
      kineticMeta: { composition: "hero-center", index: 0, total: 3, isDropFlash: false, accentWordIndex: 0 },
      lockedFields: [],
      fieldSource: {},
      params: {},
    },
    {
      id: "c2",
      trackId: "trk_text",
      label: "Line 2",
      startMs: 2_000,
      endMs: 4_000,
      kineticMeta: { composition: "hero-center", index: 1, total: 3, isDropFlash: false, accentWordIndex: 0 },
      lockedFields: [],
      fieldSource: {},
      params: {},
    },
    {
      id: "c3",
      trackId: "trk_text",
      label: "Line 3",
      startMs: 4_000,
      endMs: 9_500,
      kineticMeta: { composition: "hero-center", index: 2, total: 3, isDropFlash: false, accentWordIndex: 0 },
      lockedFields: [],
      fieldSource: {},
      params: {},
    },
  ];
  motionTrack.clips = [
    {
      id: "m1",
      trackId: "trk_motion",
      label: "Push-in",
      startMs: 4_000,
      endMs: 9_500,
      lockedFields: [],
      fieldSource: {},
      params: { motionType: "push-in", intensity: 0.45 },
    },
  ];

  const qc = runTimelineQc(tl);
  assert.equal(qc.summary.varietyWarnings, 1);
  assert.equal(qc.summary.staticHolds, 0);
  assert.ok(qc.summary.visualGaps >= 1);

  for (const preset of MOTION_EASING_PRESETS) {
    assert.ok(Math.abs(preset.evaluate(0)) < 0.01);
    assert.ok(Math.abs(preset.evaluate(1) - 1) < 0.01);
  }
});
