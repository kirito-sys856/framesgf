import { lintCaption } from "./captionLinter.ts";

export interface VoiceProfile {
  brandVoice: string;
  bannedWords: string[];
  signaturePhrases: string[];
  defaultCtaStyle: string;
  sampleDraft: string;
  updatedAt: string;
}

export const EMPTY_VOICE_PROFILE: VoiceProfile = {
  brandVoice: "",
  bannedWords: [],
  signaturePhrases: [],
  defaultCtaStyle: "",
  sampleDraft: "",
  updatedAt: "",
};

/** Dual Instagram truncation limits (Reels mobile overlay vs Feed / Carousel). */
export const INSTAGRAM_REELS_FOLD_CHARS = 65;
export const INSTAGRAM_FEED_FOLD_CHARS = 125;

export interface InstagramFoldPreview {
  totalChars: number;
  reelsLimit: number;
  reelsVisible: string;
  reelsHidden: string;
  reelsTruncated: boolean;
  feedLimit: number;
  feedVisible: string;
  feedHidden: string;
  feedTruncated: boolean;
}

export interface HumanizerFinding {
  id: string;
  kind: "ai_slop" | "hedge_opener" | "em_dash_cluster" | "banned_word";
  severity: "warn" | "info";
  label: string;
  match: string;
  hint: string;
}

export interface HumanizerAuditResult {
  findings: HumanizerFinding[];
  matchedSignaturePhrases: string[];
  slopCount: number;
  baseLintCount: number;
  folds: InstagramFoldPreview;
}

export interface HookChecklistItem {
  id: string;
  label: string;
  passed: boolean;
  delta: number;
  note: string;
}

export interface HookChecklistResult {
  score: number; // 0..100 advisory checklist score
  gradeLabel: "Strong" | "Solid" | "Needs tightening" | "Weak opener";
  disclaimer: string;
  wordCount: number;
  charCount: number;
  fitsReelsFold: boolean;
  items: HookChecklistItem[];
}

const AI_SLOP_TERMS: ReadonlyArray<{ term: string; hint: string }> = [
  { term: "delve", hint: "Replace with 'look at', 'break down', or the exact action." },
  { term: "tapestry", hint: "Swap for a concrete visual detail." },
  { term: "game-changer", hint: "Show what changed instead of calling it a game-changer." },
  { term: "game changer", hint: "Show what changed instead of calling it a game changer." },
  { term: "unlock", hint: "Describe the actual result or technique directly." },
  { term: "elevate", hint: "Name the specific improvement (pacing, contrast, audio sync)." },
  { term: "seamless", hint: "Use 'clean', 'tight', or describe the transition." },
  { term: "embark", hint: "Too formal for short-form — start in motion." },
  { term: "unleash", hint: "Drop the hype verb and name what the edit does." },
  { term: "supercharge", hint: "Say the exact speedup or outcome instead." },
  { term: "revolutionize", hint: "Replace with a measurable or visible difference." },
  { term: "pivotal", hint: "Too essay-like — explain why the moment matters." },
  { term: "testament", hint: "Cut the abstract noun and stick to the example." },
  { term: "harness", hint: "Say 'use' or 'cut with'." },
  { term: "transformative", hint: "Show the before/after instead." },
  { term: "skyrocket", hint: "Give the real number or cut the hype claim." },
  { term: "in today's fast-paced world", hint: "Delete this throat-clearing line completely." },
];

const HEDGE_OPENERS: ReadonlyArray<RegExp> = [
  /^\s*(?:honestly|to be honest|tbh|let['’]s be real|the truth is|unpopular opinion)\s*[:,—-]/i,
  /^\s*not gonna lie\b/i,
  /^\s*hear me out\s*[:,—-]/i,
];

const VAGUE_HOOK_OPENERS: ReadonlyArray<{ regex: RegExp; label: string }> = [
  { regex: /^\s*this\s+(?:changed|changes|will change|fixed|ruined|is why|is how|is the)\b/i, label: "Vague 'This…' opener" },
  { regex: /^\s*here['’]?s\s+(?:why|how|what|the thing|a trick)\b/i, label: "Generic 'Here's why/how…' opener" },
  { regex: /^\s*nobody\s+(?:talks about|tells you|knows)\b/i, label: "Overused 'Nobody talks about…' opener" },
  { regex: /^\s*you\s+(?:need to|have to|must)\s+(?:see|watch|try|know)\s+this\b/i, label: "Vague 'You need to see this' opener" },
  { regex: /^\s*(?:stop scrolling|wait for it|watch till the end|don['’]t scroll)\b/i, label: "Cliché retention command opener" },
  { regex: /^\s*that\s+(?:one|single)?\s*(?:thing|trick|hack)\b/i, label: "Vague 'That one thing…' opener" },
];

const CONCRETE_NUMBER_REGEX = /\b\d+(?:\.\d+)?(?:\s*(?:s|sec|secs|seconds|ms|min|mins|x|%|fps|cuts|frames|hours|days))?\b/i;
const STRONG_ACTION_REGEX =
  /\b(?:cut|cuts|trim|trimmed|sync|synced|drop|dropped|layer|stack|frame|grade|color|fade|match|split|export|crop|mask|track|audio|beat|tempo|lyric|hook|zoom|pan|pause|delete|remove|fix|fixed|built|edited|shot)\b/i;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizePhraseList(items: string[] | undefined): string[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const clean = String(raw ?? "").trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

export function sanitizeVoiceProfile(raw: unknown): VoiceProfile {
  if (!raw || typeof raw !== "object") return { ...EMPTY_VOICE_PROFILE };
  const obj = raw as Record<string, unknown>;
  return {
    brandVoice: typeof obj.brandVoice === "string" ? obj.brandVoice.slice(0, 600) : "",
    bannedWords: normalizePhraseList(obj.bannedWords as string[] | undefined).slice(0, 50),
    signaturePhrases: normalizePhraseList(obj.signaturePhrases as string[] | undefined).slice(0, 50),
    defaultCtaStyle: typeof obj.defaultCtaStyle === "string" ? obj.defaultCtaStyle.slice(0, 240) : "",
    sampleDraft: typeof obj.sampleDraft === "string" ? obj.sampleDraft.slice(0, 1200) : "",
    updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : "",
  };
}

export function hasVoiceProfileContent(profile: VoiceProfile | null | undefined): boolean {
  if (!profile) return false;
  return Boolean(
    profile.brandVoice.trim() ||
      profile.bannedWords.length > 0 ||
      profile.signaturePhrases.length > 0 ||
      profile.defaultCtaStyle.trim() ||
      profile.sampleDraft.trim()
  );
}

/**
 * Computes dual Instagram truncation previews:
 * - Reels Overlay (~65 chars single line before "...more")
 * - Feed / Carousel Post (~125 chars before "...more")
 */
export function computeInstagramFolds(rawText: string): InstagramFoldPreview {
  const flat = (rawText ?? "").replace(/\r\n/g, "\n").trim();
  const singleLine = flat.replace(/\s*\n\s*/g, " ");
  const totalChars = flat.length;

  const reelsTruncated = singleLine.length > INSTAGRAM_REELS_FOLD_CHARS;
  const reelsVisible = reelsTruncated
    ? singleLine.slice(0, INSTAGRAM_REELS_FOLD_CHARS)
    : singleLine;
  const reelsHidden = reelsTruncated ? singleLine.slice(INSTAGRAM_REELS_FOLD_CHARS) : "";

  const feedTruncated = flat.length > INSTAGRAM_FEED_FOLD_CHARS;
  const feedVisible = feedTruncated ? flat.slice(0, INSTAGRAM_FEED_FOLD_CHARS) : flat;
  const feedHidden = feedTruncated ? flat.slice(INSTAGRAM_FEED_FOLD_CHARS) : "";

  return {
    totalChars,
    reelsLimit: INSTAGRAM_REELS_FOLD_CHARS,
    reelsVisible,
    reelsHidden,
    reelsTruncated,
    feedLimit: INSTAGRAM_FEED_FOLD_CHARS,
    feedVisible,
    feedHidden,
    feedTruncated,
  };
}

/**
 * Pure-code Humanizer slop audit complementing captionLinter.ts (never duplicates its 8 rules
 * and never mutates the user's caption text).
 */
export function auditCaptionHumanizer(
  rawText: string,
  profile?: VoiceProfile | null
): HumanizerAuditResult {
  const text = rawText ?? "";
  const folds = computeInstagramFolds(text);
  if (!text.trim()) {
    return {
      findings: [],
      matchedSignaturePhrases: [],
      slopCount: 0,
      baseLintCount: 0,
      folds,
    };
  }

  const findings: HumanizerFinding[] = [];
  const baseLintCount = lintCaption(text).findings.length;

  // 1. AI slop lexicon (deduped by normalized term)
  for (const entry of AI_SLOP_TERMS) {
    const regex = new RegExp(`\\b${escapeRegex(entry.term)}\\b`, "i");
    const m = text.match(regex);
    if (m) {
      findings.push({
        id: `slop_${entry.term.replace(/\W+/g, "_")}`,
        kind: "ai_slop",
        severity: "warn",
        label: "AI slop term",
        match: m[0],
        hint: entry.hint,
      });
    }
  }

  // 2. Hedge / throat-clearing openers
  for (const rx of HEDGE_OPENERS) {
    const m = text.match(rx);
    if (m) {
      findings.push({
        id: "hedge_opener",
        kind: "hedge_opener",
        severity: "info",
        label: "Hedge opener",
        match: m[0].trim(),
        hint: "Skip the qualifier and open straight with the concrete observation.",
      });
      break;
    }
  }

  // 3. Em-dash cluster (2+ em dashes in a short caption reads synthetic)
  const emDashes = text.match(/—/g) ?? [];
  if (emDashes.length >= 2) {
    findings.push({
      id: "em_dash_cluster",
      kind: "em_dash_cluster",
      severity: "info",
      label: "Em-dash cluster",
      match: `${emDashes.length} em dashes`,
      hint: "Swap at least one em dash for a period or line break for natural pacing.",
    });
  }

  // 4. Custom banned words from Voice Profile
  const banned = normalizePhraseList(profile?.bannedWords);
  for (const word of banned) {
    const rx = new RegExp(`\\b${escapeRegex(word)}\\b`, "i");
    const m = text.match(rx);
    if (m) {
      findings.push({
        id: `banned_${word.toLowerCase().replace(/\W+/g, "_")}`,
        kind: "banned_word",
        severity: "warn",
        label: "Banned voice word",
        match: m[0],
        hint: `Avoid "${word}" per your Voice Profile.`,
      });
    }
  }

  // 5. Positive check for signature phrases
  const matchedSignaturePhrases: string[] = [];
  for (const phrase of normalizePhraseList(profile?.signaturePhrases)) {
    const rx = new RegExp(escapeRegex(phrase), "i");
    if (rx.test(text)) {
      matchedSignaturePhrases.push(phrase);
    }
  }

  return {
    findings,
    matchedSignaturePhrases,
    slopCount: findings.length,
    baseLintCount,
    folds,
  };
}

/**
 * Advisory Hook Checklist Score (0..100). Never claims to predict virality; penalizes vague
 * pronoun/clickbait openers ("This changed everything", "Here's why...") and rewards clarity.
 */
export function evaluateHookChecklist(
  rawHook: string,
  profile?: VoiceProfile | null
): HookChecklistResult {
  const hook = (rawHook ?? "").replace(/\s+/g, " ").trim();
  const words = hook ? hook.split(/\s+/).filter(Boolean) : [];
  const wordCount = words.length;
  const charCount = hook.length;
  const fitsReelsFold = charCount > 0 && charCount <= INSTAGRAM_REELS_FOLD_CHARS;

  if (!hook) {
    return {
      score: 0,
      gradeLabel: "Weak opener",
      disclaimer: "Advisory checklist — not a virality predictor.",
      wordCount: 0,
      charCount: 0,
      fitsReelsFold: false,
      items: [],
    };
  }

  let score = 50;
  const items: HookChecklistItem[] = [];

  // 1. Word count / punchiness
  const punchyWords = wordCount >= 3 && wordCount <= 14;
  if (punchyWords) {
    score += 15;
    items.push({
      id: "word_count",
      label: "Tight length (3–14 words)",
      passed: true,
      delta: 15,
      note: `${wordCount} words reads in one breath.`,
    });
  } else {
    const delta = wordCount < 3 ? -10 : -12;
    score += delta;
    items.push({
      id: "word_count",
      label: "Tight length (3–14 words)",
      passed: false,
      delta,
      note: wordCount < 3 ? "Too thin — add a concrete subject or tension." : `${wordCount} words drags past a fast open.`,
    });
  }

  // 2. Fits inside Reels ~65-char overlay fold
  if (fitsReelsFold) {
    score += 15;
    items.push({
      id: "reels_fold",
      label: `Fits Reels ${INSTAGRAM_REELS_FOLD_CHARS}-char fold`,
      passed: true,
      delta: 15,
      note: `${charCount}/${INSTAGRAM_REELS_FOLD_CHARS} chars stay visible above ...more.`,
    });
  } else {
    score -= 10;
    items.push({
      id: "reels_fold",
      label: `Fits Reels ${INSTAGRAM_REELS_FOLD_CHARS}-char fold`,
      passed: false,
      delta: -10,
      note: `${charCount} chars truncates behind "...more" on mobile Reels.`,
    });
  }

  // 3. Specificity (number or concrete editing/action term)
  const hasSpecific = CONCRETE_NUMBER_REGEX.test(hook) || STRONG_ACTION_REGEX.test(hook);
  if (hasSpecific) {
    score += 15;
    items.push({
      id: "specificity",
      label: "Concrete detail or action verb",
      passed: true,
      delta: 15,
      note: "Grounds the viewer in something tangible right away.",
    });
  } else {
    score -= 8;
    items.push({
      id: "specificity",
      label: "Concrete detail or action verb",
      passed: false,
      delta: -8,
      note: "Add a specific count, timeframe, cut, or visible noun.",
    });
  }

  // 4. Negative penalty for vague pronoun / clickbait openers
  const vagueMatch = VAGUE_HOOK_OPENERS.find((v) => v.regex.test(hook));
  if (vagueMatch) {
    score -= 22;
    items.push({
      id: "vague_opener",
      label: "No vague pronoun opener",
      passed: false,
      delta: -22,
      note: `${vagueMatch.label} — name the actual subject in the first 3 words.`,
    });
  } else {
    score += 10;
    items.push({
      id: "vague_opener",
      label: "No vague pronoun opener",
      passed: true,
      delta: 10,
      note: "Opens cleanly without clickbait pronoun bait.",
    });
  }

  // 5. Slop / banned words check
  const humanizer = auditCaptionHumanizer(hook, profile);
  const slopOrBanned = humanizer.findings.filter(
    (f) => f.kind === "ai_slop" || f.kind === "banned_word"
  );
  if (slopOrBanned.length === 0) {
    score += 5;
    items.push({
      id: "clean_voice",
      label: "Zero slop or banned words",
      passed: true,
      delta: 5,
      note: "Matches a natural spoken cadence.",
    });
  } else {
    const delta = -Math.min(18, slopOrBanned.length * 9);
    score += delta;
    items.push({
      id: "clean_voice",
      label: "Zero slop or banned words",
      passed: false,
      delta,
      note: `Flagged: ${slopOrBanned.map((f) => `"${f.match}"`).join(", ")}.`,
    });
  }

  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const gradeLabel: HookChecklistResult["gradeLabel"] =
    clamped >= 82
      ? "Strong"
      : clamped >= 65
        ? "Solid"
        : clamped >= 45
          ? "Needs tightening"
          : "Weak opener";

  return {
    score: clamped,
    gradeLabel,
    disclaimer: "Advisory checklist — not a virality predictor.",
    wordCount,
    charCount,
    fitsReelsFold,
    items,
  };
}
