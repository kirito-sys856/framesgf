import test from "node:test";
import assert from "node:assert/strict";
import {
  INSTAGRAM_FEED_FOLD_CHARS,
  INSTAGRAM_REELS_FOLD_CHARS,
  auditCaptionHumanizer,
  computeInstagramFolds,
  evaluateHookChecklist,
  sanitizeVoiceProfile,
} from "./voiceHumanizer";

test("computeInstagramFolds tracks dual 65-char Reels and 125-char Feed limits", () => {
  const short = "Cut 1.4s of dead air before the beat drops.";
  const sFolds = computeInstagramFolds(short);
  assert.equal(sFolds.reelsTruncated, false);
  assert.equal(sFolds.feedTruncated, false);
  assert.equal(sFolds.reelsLimit, INSTAGRAM_REELS_FOLD_CHARS);
  assert.equal(sFolds.feedLimit, INSTAGRAM_FEED_FOLD_CHARS);

  const mid = "I trimmed every dead pause in a 30-second lyric edit so the chorus hits right on frame one with zero filler left.";
  assert.ok(mid.length > 65 && mid.length < 125);
  const mFolds = computeInstagramFolds(mid);
  assert.equal(mFolds.reelsTruncated, true);
  assert.equal(mFolds.feedTruncated, false);
  assert.equal(mFolds.reelsVisible.length, 65);

  const long = `${mid} And here is the exact timing split for the bridge and outro so the loop feels clean on every replay.`;
  assert.ok(long.length > 125);
  const lFolds = computeInstagramFolds(long);
  assert.equal(lFolds.reelsTruncated, true);
  assert.equal(lFolds.feedTruncated, true);
  assert.equal(lFolds.feedVisible.length, 125);
});

test("auditCaptionHumanizer flags AI slop, hedge openers, em-dash clusters, and custom banned words without mutating text", () => {
  const raw = "Honestly, let's delve into this game-changer — a seamless way — to supercharge your synergy workflow.";
  const profile = sanitizeVoiceProfile({
    brandVoice: "Dry, editor-direct",
    bannedWords: ["synergy"],
    signaturePhrases: ["workflow"],
  });

  const result = auditCaptionHumanizer(raw, profile);
  const ids = result.findings.map((f) => f.id);
  assert.ok(ids.some((id) => id === "slop_delve"));
  assert.ok(ids.some((id) => id === "slop_game_changer"));
  assert.ok(ids.some((id) => id === "slop_seamless"));
  assert.ok(ids.some((id) => id === "slop_supercharge"));
  assert.ok(ids.some((id) => id === "hedge_opener"));
  assert.ok(ids.some((id) => id === "em_dash_cluster"));
  assert.ok(ids.some((id) => id === "banned_synergy"));
  assert.deepEqual(result.matchedSignaturePhrases, ["workflow"]);
});

test("evaluateHookChecklist penalizes vague pronoun openers and rewards crisp Reels-fold hooks", () => {
  const vague = evaluateHookChecklist("This changed everything about how I edit");
  const vagueItem = vague.items.find((i) => i.id === "vague_opener");
  assert.ok(vagueItem && !vagueItem.passed && vagueItem.delta < 0);

  const crisp = evaluateHookChecklist("Cut 3 frames before the chorus drop");
  assert.ok(crisp.score > vague.score + 20, `Expected crisp (${crisp.score}) >> vague (${vague.score})`);
  assert.equal(crisp.fitsReelsFold, true);
  assert.match(crisp.disclaimer, /advisory|not a virality/i);

  const hereWhy = evaluateHookChecklist("Here's why your reels feel slow");
  assert.equal(hereWhy.items.find((i) => i.id === "vague_opener")?.passed, false);
});
