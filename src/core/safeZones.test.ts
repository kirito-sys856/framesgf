import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  SAFE_ZONE_PROFILES,
  auditTimelineSafeZones,
  estimateTextClipBounds,
  getSafeRect,
  measureCanvasOverlayRect,
} from "./safeZones";
import { createDefaultTimelineState } from "./patchEngine";

test("safeZones defines valid normalized platform insets for Reels, TikTok, and Shorts", () => {
  assert.equal(getSafeRect("off"), null);
  for (const key of ["reels", "tiktok", "shorts"] as const) {
    const profile = SAFE_ZONE_PROFILES[key];
    assert.ok(profile.insets.top > 0 && profile.insets.top < 0.35);
    assert.ok(profile.insets.right > 0 && profile.insets.right < 0.35);
    assert.ok(profile.insets.bottom > 0 && profile.insets.bottom < 0.4);
    assert.ok(profile.insets.left > 0 && profile.insets.left < 0.25);

    const safe = getSafeRect(key)!;
    assert.ok(safe.left < safe.right);
    assert.ok(safe.top < safe.bottom);
  }
});

test("measureCanvasOverlayRect aligns strictly to rendered canvas rect relative to container", () => {
  const rect = measureCanvasOverlayRect(
    { left: 120, top: 44, width: 180, height: 320 },
    { left: 100, top: 24, width: 220, height: 360 }
  );
  assert.deepEqual(rect, { left: 20, top: 20, width: 180, height: 320 });
  assert.equal(measureCanvasOverlayRect(null, { left: 0, top: 0, width: 100, height: 100 }), null);
  assert.equal(
    measureCanvasOverlayRect(
      { left: 0, top: 0, width: 0, height: 320 },
      { left: 0, top: 0, width: 200, height: 320 }
    ),
    null
  );
});

test("estimateTextClipBounds scales with multi-line height and relativeScale", () => {
  const shortCenter = estimateTextClipBounds({
    text: "Stay",
    relativeScale: 0.06,
    composition: "hero-center",
    isPureKinetic: true,
  });
  const tallMultiLine = estimateTextClipBounds({
    text: "I tried to\nput it out for\nyou to get",
    relativeScale: 0.082,
    composition: "hero-center",
    isPureKinetic: true,
  });

  const shortH = shortCenter.bottom - shortCenter.top;
  const tallH = tallMultiLine.bottom - tallMultiLine.top;
  assert.ok(tallH > shortH * 2, `Expected multi-line height (${tallH}) > 2x single line (${shortH})`);
  assert.ok(tallMultiLine.right - tallMultiLine.left > shortCenter.right - shortCenter.left);
});

test("auditTimelineSafeZones flags right-rail and bottom overflow on 9:16 and suppresses non-9:16", () => {
  const tl = createDefaultTimelineState(10_000);
  tl.visualMode = "pure-kinetic";
  const textTrack = tl.tracks.find((t) => t.id === "trk_text")!;
  textTrack.clips = [
    {
      id: "safe_clip",
      trackId: "trk_text",
      label: "Centered short",
      startMs: 0,
      endMs: 2_000,
      lockedFields: [],
      fieldSource: {},
      kineticMeta: {
        composition: "hero-center",
        index: 0,
        total: 2,
        isDropFlash: false,
        accentWordIndex: 0,
      },
      params: {
        sampleText: "Night glow",
        relativeScale: 0.065,
        textTransform: "none",
      },
    },
    {
      id: "overflow_clip",
      trackId: "trk_text",
      label: "Wide left-rule drop",
      startMs: 2_000,
      endMs: 5_000,
      lockedFields: [],
      fieldSource: {},
      kineticMeta: {
        composition: "left-rule",
        index: 1,
        total: 2,
        isDropFlash: true,
        accentWordIndex: 0,
      },
      params: {
        sampleText: "Reflections across the glass window tonight",
        relativeScale: 0.085,
        textTransform: "uppercase",
      },
    },
  ];

  const audit916 = auditTimelineSafeZones(tl, "tiktok", "9:16");
  assert.equal(audit916.applicable, true);
  assert.ok(audit916.violations.some((v) => v.clipId === "overflow_clip" && v.edges.includes("right")));
  assert.equal(audit916.violations.some((v) => v.clipId === "safe_clip"), false);

  // Non-9:16 aspect ratios suppress vertical safe-zone violations to avoid false alarms
  const audit169 = auditTimelineSafeZones(tl, "tiktok", "16:9");
  assert.equal(audit169.applicable, false);
  assert.equal(audit169.violations.length, 0);
  assert.ok(audit169.reason && audit169.reason.includes("9:16"));
});

test("Phase A keeps videoExporter.ts strictly isolated from safe-zone state", () => {
  const exporterSrc = readFileSync(resolve("src/core/videoExporter.ts"), "utf8");
  assert.equal(/safeZones|safeZonePlatform|SAFE_ZONE_PROFILES/.test(exporterSrc), false);
});
