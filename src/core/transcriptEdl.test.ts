import test from "node:test";
import assert from "node:assert/strict";
import { applyTimelinePatch, createDefaultTimelineState, undoTimelinePatch } from "./patchEngine";
import {
  buildSimultaneousRipplePatch,
  detectEdlCuts,
  parseSrtOrVtt,
} from "./transcriptEdl";

test("parseSrtOrVtt and detectEdlCuts flag clean inter-cue gaps as high confidence and padded auto-captions as low confidence", () => {
  const srt = [
    "1",
    "00:00:00,000 --> 00:00:02,000",
    "Cut straight into the frame.",
    "",
    "2",
    "00:00:03,100 --> 00:00:07,600",
    "Yeah okay.",
    "",
    "3",
    "00:00:07,800 --> 00:00:09,500",
    "Now drop the chorus beat right here.",
  ].join("\n");

  const cues = parseSrtOrVtt(srt);
  assert.equal(cues.length, 3);

  const analysis = detectEdlCuts(cues, { minGapMs: 700, lowCpsThreshold: 7.5 });
  const gaps = analysis.cuts.filter((c) => c.reason === "inter-cue-gap");
  const padded = analysis.cuts.filter((c) => c.reason === "low-cps-padded-cue");

  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].confidence, "high");
  assert.equal(gaps[0].autoSelectable, true);
  assert.equal(gaps[0].durationMs, 1_100);

  assert.equal(padded.length, 1);
  assert.equal(padded[0].confidence, "low");
  assert.equal(padded[0].autoSelectable, false);
  assert.match(padded[0].cueText ?? "", /Yeah okay/);
});

test("buildSimultaneousRipplePatch ripples unlocked tracks together, keeps locked tracks untouched, warns on overhang, and supports atomic Undo", () => {
  const tl = createDefaultTimelineState(10_000);
  const videoTrack = tl.tracks.find((t) => t.id === "trk_video")!;
  const textTrack = tl.tracks.find((t) => t.id === "trk_text")!;
  const sfxTrack = tl.tracks.find((t) => t.id === "trk_sfx")!;

  videoTrack.clips = [
    { id: "v1", trackId: "trk_video", label: "Intro", startMs: 0, endMs: 2_000, lockedFields: [], fieldSource: {}, params: {} },
    { id: "v2", trackId: "trk_video", label: "Main", startMs: 3_500, endMs: 8_000, lockedFields: [], fieldSource: {}, params: {} },
  ];
  textTrack.clips = [
    { id: "t1", trackId: "trk_text", label: "Cap 1", startMs: 0, endMs: 2_000, lockedFields: [], fieldSource: {}, params: {} },
    { id: "t2", trackId: "trk_text", label: "Cap 2", startMs: 3_500, endMs: 7_500, lockedFields: [], fieldSource: {}, params: {} },
  ];
  sfxTrack.locked = true;
  sfxTrack.clips = [
    { id: "sfx_bed", trackId: "trk_sfx", label: "Music bed", startMs: 0, endMs: 10_000, lockedFields: [], fieldSource: {}, params: {} },
  ];

  const ripple = buildSimultaneousRipplePatch(tl, [{ startMs: 2_000, endMs: 3_500 }]);
  assert.ok(ripple);
  assert.equal(ripple.removedMs, 1_500);
  assert.equal(ripple.newDurationMs, 8_500);
  assert.equal(ripple.lockedOverhangMs, 1_500);
  assert.ok(ripple.overhangWarning && ripple.overhangWarning.includes("1.50s"));

  const applied = applyTimelinePatch(tl, ripple.patch, { approvalGranted: true });
  assert.equal(applied.ok, true);
  if (!applied.ok) return;
  assert.equal(applied.nextState.durationMs, 8_500);

  const nextVideo = applied.nextState.tracks.find((t) => t.id === "trk_video")!;
  const nextText = applied.nextState.tracks.find((t) => t.id === "trk_text")!;
  const nextSfx = applied.nextState.tracks.find((t) => t.id === "trk_sfx")!;

  assert.equal(nextVideo.clips[1].startMs, 2_000);
  assert.equal(nextText.clips[1].startMs, 2_000);
  // Locked track untouched
  assert.equal(nextSfx.clips[0].endMs, 10_000);

  // Undo restores everything atomically
  const undone = undoTimelinePatch(applied.nextState, applied.appliedPatch);
  assert.equal(undone.durationMs, 10_000);
  assert.equal(undone.tracks.find((t) => t.id === "trk_video")!.clips[1].startMs, 3_500);
});
