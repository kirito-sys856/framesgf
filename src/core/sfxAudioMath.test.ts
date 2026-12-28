import test from "node:test";
import assert from "node:assert/strict";
import {
  clampPan,
  computeFadeEnvelope,
  computePolyphonyGainScale,
  dbToLinearGain,
  findTriggeredSfxClips,
  normalizeSfxParams,
} from "./sfxAudioMath";
import type { TimelineClip } from "../schemas/timeline";

test("dbToLinearGain, polyphony scaling, and clampPan keep preview levels subtle and safe", () => {
  assert.equal(dbToLinearGain(-60, 1), 0);
  assert.equal(dbToLinearGain(0, 1), 0.35);
  assert.ok(Math.abs(dbToLinearGain(-6, 1) - Number((Math.pow(10, -6 / 20) * 0.35).toFixed(4))) < 0.001);
  assert.ok(dbToLinearGain(6, 1) <= 0.55);
  assert.ok(dbToLinearGain(-12, 0.8) < dbToLinearGain(-3, 0.8));
  assert.ok(computePolyphonyGainScale(3) < computePolyphonyGainScale(1));
  assert.ok(Math.abs(computePolyphonyGainScale(4) - 0.5) < 0.001);
  assert.equal(clampPan(-2.5), -1);
  assert.equal(clampPan(3), 1);
  assert.equal(clampPan(0.25), 0.25);
});

test("computeFadeEnvelope scales overlapping fades within clip duration", () => {
  const env = computeFadeEnvelope(200, 180, 180);
  assert.ok(env.fadeInSec + env.fadeOutSec <= env.durationSec + 0.001);
  assert.equal(env.durationSec, 0.2);

  const short = computeFadeEnvelope(10, 5, 5);
  assert.equal(short.durationSec, 0.04); // enforced floor
});

test("normalizeSfxParams infers category from label when param missing", () => {
  const clip: TimelineClip = {
    id: "c1",
    trackId: "trk_sfx",
    label: "Whoosh · Soft Zoom",
    startMs: 500,
    endMs: 1100,
    lockedFields: [],
    fieldSource: {},
    params: { volumeDb: -9, pan: 0.4, intensity: 0.6 },
  };
  const p = normalizeSfxParams(clip);
  assert.equal(p.category, "whoosh");
  assert.equal(p.durationMs, 600);
  assert.equal(p.volumeDb, -9);
  assert.equal(p.pan, 0.4);
  assert.equal(p.intensity, 0.6);
  assert.equal(p.muted, false);
});

test("findTriggeredSfxClips detects forward crossings and skips muted clips", () => {
  const clips: TimelineClip[] = [
    {
      id: "a",
      trackId: "trk_sfx",
      label: "Opening Chime",
      startMs: 0,
      endMs: 500,
      lockedFields: [],
      fieldSource: {},
      params: { category: "chime" },
    },
    {
      id: "b",
      trackId: "trk_sfx",
      label: "Cut Whoosh",
      startMs: 1200,
      endMs: 1500,
      lockedFields: [],
      fieldSource: {},
      params: { category: "whoosh" },
    },
    {
      id: "c",
      trackId: "trk_sfx",
      label: "Muted Click",
      startMs: 1250,
      endMs: 1350,
      lockedFields: [],
      fieldSource: {},
      params: { category: "click", muted: true },
    },
  ];

  assert.deepEqual(
    findTriggeredSfxClips(clips, 0, 50, true).map((c) => c.id),
    ["a"]
  );
  assert.deepEqual(
    findTriggeredSfxClips(clips, 1100, 1300).map((c) => c.id),
    ["b"]
  );
  assert.deepEqual(findTriggeredSfxClips(clips, 1500, 1000), []);
});
