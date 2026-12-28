import type { HookFormula } from "../schemas/growth";

export const HOOK_FORMULAS: HookFormula[] = [
  {
    id: "hf_01",
    name: "Mistake Callout",
    pattern: "Stop [common editing move] — it ruins [specific outcome].",
    bestForMoods: ["punchy", "high-energy", "crisp"],
    example: "Stop slapping white text over bright frames — it kills legibility in the first second.",
  },
  {
    id: "hf_02",
    name: "Quiet Contrarian",
    pattern: "Everyone thinks [popular tactic]. The edits people replay do [opposite].",
    bestForMoods: ["moody", "minimal", "refined"],
    example: "Everyone cranks transition speed. The reels people replay hold a frame half a beat longer.",
  },
  {
    id: "hf_03",
    name: "Exact Timestamp Tease",
    pattern: "Look closely at [timestamp] — that tiny [detail] holds the whole cut together.",
    bestForMoods: ["cinematic", "dark", "sleek"],
    example: "Look at 0:03 — one 120ms audio swell sells the entire match cut.",
  },
  {
    id: "hf_04",
    name: "Time-Compressed Build",
    pattern: "I turned [raw input] into [finished edit] in [short time].",
    bestForMoods: ["energetic", "clean", "upbeat"],
    example: "I turned a flat 14-second phone clip into a kinetic lyric cut in twelve minutes.",
  },
  {
    id: "hf_05",
    name: "Before / After Split",
    pattern: "Same clip. One [single change] changed the entire mood.",
    bestForMoods: ["warm", "cinematic", "polished"],
    example: "Same B-roll. Dropping saturation 18% and adding subtle grain changed the whole mood.",
  },
  {
    id: "hf_06",
    name: "Silent Visual Cold Open",
    pattern: "[Zero dialogue + striking motion/frame] → single 3-word caption.",
    bestForMoods: ["atmospheric", "minimal", "nostalgic"],
    example: "Hard cut on bass hit to tight typography: \"wait for light\".",
  },
  {
    id: "hf_07",
    name: "Numbered Secret Rule",
    pattern: "The [N]-frame rule I use on every [edit type].",
    bestForMoods: ["technical", "crisp", "editorial"],
    example: "The 4-frame rule I use before every zoom-through lyric reveal.",
  },
  {
    id: "hf_08",
    name: "Borrowed Credibility",
    pattern: "I broke down [genre/style] edits frame by frame — here is what repeats.",
    bestForMoods: ["editorial", "curious", "refined"],
    example: "I stepped through eight viral lyric edits frame by frame — they all share one pacing trick.",
  },
  {
    id: "hf_09",
    name: "Hard Truth Confession",
    pattern: "My early edits looked [flaw] until I stripped out [excess].",
    bestForMoods: ["warm", "honest", "lo-fi"],
    example: "My early cuts looked cheap until I deleted half my plugins and fixed kerning.",
  },
  {
    id: "hf_10",
    name: "Specific Constraint Challenge",
    pattern: "Can you make [strong mood] using only [strict limit]?",
    bestForMoods: ["playful", "punchy", "creative"],
    example: "Can you build a trailer-level opener using only two fonts and hard cuts?",
  },
  {
    id: "hf_11",
    name: "Hidden Detail Zoom",
    pattern: "Most viewers miss [subtle visual/audio cue] on the first loop.",
    bestForMoods: ["mystery", "dark", "cinematic"],
    example: "Most people miss the tiny pitch drop tucked under the opening title.",
  },
  {
    id: "hf_12",
    name: "Fast Diagnostic",
    pattern: "If your [asset] feels [symptom], check [one lever] first.",
    bestForMoods: ["helpful", "crisp", "minimal"],
    example: "If your text animation feels stiff, check easing curve before adding motion blur.",
  },
  {
    id: "hf_13",
    name: "Unpopular Tool Choice",
    pattern: "You do not need [expensive tool] for [signature look].",
    bestForMoods: ["grounded", "confident", "bright"],
    example: "You do not need heavy 3D plugins to get clean depth-stacked lyric motion.",
  },
  {
    id: "hf_14",
    name: "Question With Stakes",
    pattern: "Why does [option A] feel cinematic while [option B] feels cheap?",
    bestForMoods: ["curious", "editorial", "tense"],
    example: "Why does a black-and-white cut feel expensive when yours just looks washed out?",
  },
  {
    id: "hf_15",
    name: "Audio-First Hook",
    pattern: "Mute your clip. Does [visual element] still tell you when the drop hits?",
    bestForMoods: ["rhythmic", "high-energy", "bold"],
    example: "Mute this clip — you can still feel the snare hits purely from the scale bounces.",
  },
  {
    id: "hf_16",
    name: "Pattern Interrupt Frame",
    pattern: "Start mid-action on [high-contrast frame], then resolve back to [context].",
    bestForMoods: ["urgent", "dynamic", "dark"],
    example: "Open on the final impact frame for 300ms, cut to black, then run the scene.",
  },
  {
    id: "hf_17",
    name: "One-Word Anchor",
    pattern: "One word: [exact concept] — that is what separates [amateur vs pro].",
    bestForMoods: ["bold", "minimal", "sleek"],
    example: "One word: spacing. Bad margins make even great footage look rushed.",
  },
  {
    id: "hf_18",
    name: "Swipe-File Breakdown",
    pattern: "This clip outperformed the account median by [X]×. Steal its [specific beat].",
    bestForMoods: ["analytical", "crisp", "upbeat"],
    example: "This edit hit 4.2× median views. Steal the opening UI-frame lockup.",
  },
  {
    id: "hf_19",
    name: "POV Creative Moment",
    pattern: "POV: you finally nail [relatable editing breakthrough].",
    bestForMoods: ["playful", "warm", "nostalgic"],
    example: "POV: you nudge a keyframe 2 frames left and the whole edit suddenly breathes.",
  },
  {
    id: "hf_20",
    name: "Single Setting Fix",
    pattern: "Change [one concrete value] from [A] to [B] and watch [result].",
    bestForMoods: ["practical", "clean", "fast"],
    example: "Tighten headline tracking from 0.02em to -0.04em and watch the title lock in.",
  },
  {
    id: "hf_21",
    name: "Myth vs Reality",
    pattern: "Myth: [common belief]. Reality: [what the timeline actually shows].",
    bestForMoods: ["sharp", "confident", "editorial"],
    example: "Myth: more cuts keep attention. Reality: contrast between fast and still holds longer.",
  },
  {
    id: "hf_22",
    name: "Reverse Engineering Tease",
    pattern: "Let's reverse-engineer [signature style] down to [font/grade/SFX].",
    bestForMoods: ["sleek", "technical", "cinematic"],
    example: "Breaking down that frosted glass lyric style down to font weight, blur, and click SFX.",
  },
  {
    id: "hf_23",
    name: "Deadpan Warning",
    pattern: "Please stop putting [overused effect] on [mismatch mood].",
    bestForMoods: ["dry", "minimal", "bold"],
    example: "Please stop putting aggressive glitch transitions on soft piano tracks.",
  },
  {
    id: "hf_24",
    name: "Loop Seam Hook",
    pattern: "End the final line so it finishes the opening sentence seamlessly.",
    bestForMoods: ["rhythmic", "dreamy", "atmospheric"],
    example: "End with \"...and that is why I always\" flowing straight back into \"hold the cut.\"",
  },
  {
    id: "hf_25",
    name: "Color Palette Lead",
    pattern: "Steal this [2–3 color] palette when you want [exact feeling].",
    bestForMoods: ["aesthetic", "warm", "vintage"],
    example: "Steal charcoal, bone white, and one amber accent for late-night lyric reels.",
  },
  {
    id: "hf_26",
    name: "Quiet Proof Line",
    pattern: "No fancy gear, no trend audio — just [core craft element] done right.",
    bestForMoods: ["authentic", "calm", "lo-fi"],
    example: "No 3D renders, no heavy LUTs — just clean rhythm and honest typography.",
  },
];

export function findHookFormulaById(id?: string): HookFormula | undefined {
  if (!id) return undefined;
  return HOOK_FORMULAS.find((f) => f.id === id);
}

export function getAllHookMoods(): string[] {
  const moods = new Set<string>();
  for (const formula of HOOK_FORMULAS) {
    for (const m of formula.bestForMoods) moods.add(m);
  }
  return Array.from(moods).sort();
}
