export type CaptionLintRuleId =
  | "not_just_x_y"
  | "rule_of_three"
  | "generic_preamble"
  | "emoji_bullets"
  | "caps_shout"
  | "hashtag_wall"
  | "engagement_bait"
  | "uniform_sentences";

export interface CaptionLintFinding {
  id: CaptionLintRuleId;
  severity: "warn" | "info";
  label: string;
  match: string;
  hint: string;
}

export interface CaptionLintResult {
  findings: CaptionLintFinding[];
  stats: {
    wordCount: number;
    sentenceCount: number;
    hashtagCount: number;
  };
}

const NOT_JUST_REGEX =
  /\b(?:it['’]?s|this\s+is|that['’]?s)\s+not\s+(?:just|only)\b[^.!?\n]{1,60},\s*(?:it['’]?s|this\s+is|that['’]?s)\b[^.!?\n]{1,60}/i;

const RULE_OF_THREE_REGEX =
  /\b[a-z][a-z'-]+(?:\s+[a-z][a-z'-]+){0,2},\s+[a-z][a-z'-]+(?:\s+[a-z][a-z'-]+){0,2},?\s+(?:and|or)\s+[a-z][a-z'-]+(?:\s+[a-z][a-z'-]+){0,2}\b/i;

const GENERIC_PREAMBLE_REGEX =
  /\b(?:in\s+this\s+video|watch\s+(?:till|until)\s+the\s+end|hey\s+guys|today\s+i['’]?m\s+(?:going\s+to|gonna)|stay\s+tuned\s+(?:for|until)|welcome\s+back\s+to)\b/i;

const ENGAGEMENT_BAIT_REGEX =
  /\b(?:follow\s+(?:me\s+)?for\s+more|double\s+tap\s+if|like\s+and\s+subscribe|comment\s+["'“”]?[a-z0-9]+["'“”]?\s+below|tag\s+a\s+friend\s+who|save\s+this\s+for\s+later|smash\s+(?:that\s+)?like)\b/i;

const CAPS_SHOUT_REGEX = /\b[A-Z]{2,}(?:[’'][A-Z]+)?(?:\s+[A-Z]{2,}(?:[’'][A-Z]+)?){2,}\b/;

// Detects lines beginning with an emoji glyph (Extended_Pictographic) followed by text
const EMOJI_LINE_REGEX = /^\s*\p{Extended_Pictographic}/u;

const HASHTAG_REGEX = /#[a-zA-Z0-9_]+/g;

function splitSentences(text: string): string[] {
  // Strip hashtags before measuring natural sentence rhythm
  const withoutTags = text.replace(HASHTAG_REGEX, " ").trim();
  if (!withoutTags) return [];
  return withoutTags
    .split(/[.!?]+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.split(/\s+/).filter(Boolean).length >= 2);
}

/**
 * Deterministic pure-code caption linter.
 * Flags common cliché/robotic patterns with inline badges and fix hints — NEVER mutates text.
 */
export function lintCaption(rawText: string): CaptionLintResult {
  const text = rawText ?? "";
  const findings: CaptionLintFinding[] = [];
  const trimmed = text.trim();

  const hashtags = trimmed.match(HASHTAG_REGEX) ?? [];
  const sentences = splitSentences(trimmed);
  const words = trimmed
    .replace(HASHTAG_REGEX, " ")
    .split(/\s+/)
    .filter(Boolean);

  if (trimmed.length === 0) {
    return {
      findings: [],
      stats: { wordCount: 0, sentenceCount: 0, hashtagCount: 0 },
    };
  }

  // 1. "It's not just X, it's Y"
  const notJustMatch = text.match(NOT_JUST_REGEX);
  if (notJustMatch) {
    findings.push({
      id: "not_just_x_y",
      severity: "warn",
      label: "Not-just-X cliché",
      match: notJustMatch[0].trim().slice(0, 72),
      hint: "Say directly what it is instead of contrasting against a throwaway foil.",
    });
  }

  // 2. Rule-of-three triads
  const triadMatch = text.match(RULE_OF_THREE_REGEX);
  if (triadMatch) {
    findings.push({
      id: "rule_of_three",
      severity: "info",
      label: "Rule-of-three triad",
      match: triadMatch[0].trim().slice(0, 72),
      hint: "Pick the single sharpest adjective or detail rather than listing three in a row.",
    });
  }

  // 3. Generic video preambles
  const preambleMatch = text.match(GENERIC_PREAMBLE_REGEX);
  if (preambleMatch) {
    findings.push({
      id: "generic_preamble",
      severity: "warn",
      label: "Generic preamble",
      match: preambleMatch[0].trim(),
      hint: "Cut the throat-clearing and open with the concrete visual, cut, or insight.",
    });
  }

  // 4. Emoji bullet lists (2+ lines starting with emoji)
  const emojiLines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => EMOJI_LINE_REGEX.test(line));
  if (emojiLines.length >= 2) {
    findings.push({
      id: "emoji_bullets",
      severity: "warn",
      label: "Emoji bullet list",
      match: `${emojiLines.length} lines start with emojis`,
      hint: "Write 1–2 short prose lines or plain dashes instead of emoji bullet stacks.",
    });
  }

  // 5. 3+ ALL-CAPS shouted words in a row
  const capsMatch = text.match(CAPS_SHOUT_REGEX);
  if (capsMatch) {
    findings.push({
      id: "caps_shout",
      severity: "warn",
      label: "ALL-CAPS shout",
      match: capsMatch[0].trim().slice(0, 48),
      hint: "Use normal casing and let a single short word carry the emphasis.",
    });
  }

  // 6. Hashtag wall (> 6 hashtags)
  if (hashtags.length > 6) {
    findings.push({
      id: "hashtag_wall",
      severity: "warn",
      label: "Hashtag wall",
      match: `${hashtags.length} hashtags`,
      hint: "Trim down to 3–5 specific tags that describe the actual edit craft.",
    });
  }

  // 7. Reflex follow/like bait
  const baitMatch = text.match(ENGAGEMENT_BAIT_REGEX);
  if (baitMatch) {
    findings.push({
      id: "engagement_bait",
      severity: "warn",
      label: "Engagement bait",
      match: baitMatch[0].trim(),
      hint: "End on a real question or a clean quiet line instead of reflex follow/like prompts.",
    });
  }

  // 8. Uniform sentence length (low variance across 3+ sentences)
  if (sentences.length >= 3) {
    const counts = sentences.map((s) => s.split(/\s+/).filter(Boolean).length);
    const mean = counts.reduce((sum, n) => sum + n, 0) / counts.length;
    const variance = counts.reduce((sum, n) => sum + (n - mean) ** 2, 0) / counts.length;
    const stdDev = Math.sqrt(variance);
    const spread = Math.max(...counts) - Math.min(...counts);
    if (stdDev <= 1.2 || spread <= 2) {
      findings.push({
        id: "uniform_sentences",
        severity: "info",
        label: "Uniform cadence",
        match: `Lengths: ${counts.join(", ")} words`,
        hint: "Vary sentence rhythm — pair one short 3–5 word punch with a longer detail line.",
      });
    }
  }

  return {
    findings,
    stats: {
      wordCount: words.length,
      sentenceCount: sentences.length,
      hashtagCount: hashtags.length,
    },
  };
}
