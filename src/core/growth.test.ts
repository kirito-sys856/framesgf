import test from "node:test";
import assert from "node:assert/strict";
import { HOOK_FORMULAS, findHookFormulaById } from "./hookFormulas";
import { lintCaption } from "./captionLinter";
import { calculateOutlierMultiple, formatPostPackMarkdown, formatSkillMarkdown } from "./growthTools";
import { mergeVaultData, parseVaultImport, serializeVaultExport } from "./vaultIO";
import type { EditingSkillCard, ReelPack, SwipeEntry } from "../schemas/growth";

test("HOOK_FORMULAS contains exactly 26 unique structured formulas", () => {
  assert.equal(HOOK_FORMULAS.length, 26);
  const ids = new Set(HOOK_FORMULAS.map((f) => f.id));
  assert.equal(ids.size, 26);
  for (const f of HOOK_FORMULAS) {
    assert.ok(f.name.trim().length > 0);
    assert.ok(f.pattern.trim().length > 0);
    assert.ok(f.bestForMoods.length > 0);
    assert.ok(f.example.trim().length > 0);
  }
  assert.equal(findHookFormulaById("hf_01")?.name, "Mistake Callout");
});

test("lintCaption catches all 8 target cliché/formatting patterns without mutating text", () => {
  const dirty = [
    "Hey guys, in this video I will show you something huge.",
    "It's not just a preset, it's a whole visual language.",
    "The result is fast, clean, and bold.",
    "🔥 Open timeline",
    "⚡ Drop the cut",
    "STOP DOING THIS RIGHT NOW",
    "Follow for more editing tips.",
    "#reels #editing #video #motion #typography #color #creator",
  ].join("\n");

  const res = lintCaption(dirty);
  const ids = new Set(res.findings.map((f) => f.id));
  assert.ok(ids.has("not_just_x_y"), "missing not_just_x_y");
  assert.ok(ids.has("rule_of_three"), "missing rule_of_three");
  assert.ok(ids.has("generic_preamble"), "missing generic_preamble");
  assert.ok(ids.has("emoji_bullets"), "missing emoji_bullets");
  assert.ok(ids.has("caps_shout"), "missing caps_shout");
  assert.ok(ids.has("hashtag_wall"), "missing hashtag_wall");
  assert.ok(ids.has("engagement_bait"), "missing engagement_bait");

  const flatCadence = lintCaption(
    "This clip uses warm grain. The text moves slightly faster. Every cut hits the beat. The ending fades out cleanly."
  );
  assert.ok(
    flatCadence.findings.some((f) => f.id === "uniform_sentences"),
    "missing uniform_sentences"
  );

  const clean =
    "Trimmed the intro down to four frames. That tiny silence before the title drop holds the eye longer than a loud whoosh ever will.\n\n#lyricedit #motiondesign #typography";
  assert.equal(lintCaption(clean).findings.length, 0);
});

test("outlier multiple math, markdown exports, and vault IO preserve skills & swipe entries", () => {
  assert.equal(calculateOutlierMultiple(10_000, 42_000), 4.2);
  assert.equal(calculateOutlierMultiple(0, 42_000), null);
  assert.equal(calculateOutlierMultiple(10_000, -5), null);

  const pack: ReelPack = {
    hooks: [
      {
        formulaId: "hf_01",
        hookText: "Stop adding flash cuts to soft tracks.",
        score: 88,
        whyItWorks: "Calls out a common mismatch immediately.",
      },
    ],
    timedBeatSheet: [
      { startMs: 0, endMs: 2500, visualCue: "Hold clean opening frame", onScreenText: "Less noise" },
      { startMs: 2500, endMs: 8000, visualCue: "Slow push-in", onScreenText: "Hold the beat" },
    ],
    readyCaption: "Soft piano edits die when you stack loud transitions on top.",
    hashtags: ["#videoediting", "#pacing", "#motiondesign"],
    coverTextIdea: "Hold the Cut",
  };
  const postMd = formatPostPackMarkdown(pack, { bundleName: "Warm Night", hookFormulas: HOOK_FORMULAS });
  assert.ok(postMd.includes("Hold the Cut"));
  assert.ok(postMd.includes("0.0s–2.5s"));
  assert.ok(postMd.includes("Mistake Callout"));

  const skill: EditingSkillCard = {
    id: "sk_1",
    slug: "match-cut-timing",
    title: "Match Cut Timing",
    description: "Align moving silhouettes across two shots to hide hard cuts.",
    prerequisites: ["Timeline with 2 clips"],
    steps: ["Set marker on action peak", "Trim outgoing shot 2 frames early"],
    frameVaultTip: "Use a tight 150ms whoosh on the cut anchor.",
    troubleshooting: ["If the cut pops, nudge incoming clip left 1 frame."],
    createdAt: "2026-12-27T00:00:00.000Z",
  };
  const skillMd = formatSkillMarkdown(skill);
  assert.ok(skillMd.includes('name: "match-cut-timing"'));
  assert.ok(skillMd.includes("## FrameVault Tip"));

  const swipe: SwipeEntry = {
    id: "sw_1",
    title: "Clock spiral lyric edit",
    medianViews: 5000,
    reelViews: 21000,
    outlierMultiple: 4.2,
    formulaId: "hf_03",
    notes: "Circular opening text held attention past 3s.",
    createdAt: "2026-12-27T00:00:00.000Z",
  };

  const exported = serializeVaultExport([], [], [], [skill], [swipe]);
  const parsed = parseVaultImport(exported);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    const merged = mergeVaultData([], [], [], parsed.payload, [], []);
    assert.equal(merged.addedSkills, 1);
    assert.equal(merged.addedSwipe, 1);
    assert.equal(merged.editingSkills[0].slug, "match-cut-timing");
    assert.equal(merged.swipeEntries[0].outlierMultiple, 4.2);
  }
});
