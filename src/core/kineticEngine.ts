import type { AudioSongProfile, TargetReelDuration, VibeOverride } from "../schemas/director.ts";
import type { BundleAccentRule, BundleDesignSystem, PairedBundle, TemplateItem } from "../schemas/template.ts";
import type {
  KineticClipMeta,
  KineticComposition,
  TimelineClip,
  TimelineState,
  TimelineTrack,
} from "../schemas/timeline.ts";
import { pickViralWindow } from "./audioAnalyzer.ts";
import {
  BUILTIN_BUNDLES,
  mergeBundlesWithBuiltins,
  mergeTemplatesWithBuiltins,
  resolveBundleDesignSystem,
} from "./builtinBundles.ts";
import { findBestBundleMatches } from "./directorTools.ts";
import { DEFAULT_TRACK_IDS, createDefaultTimelineState } from "./patchEngine.ts";
import { TYPOGRAPHY_PRESETS, resolveTypographyPreset } from "./typographyPresets.ts";

export const KINETIC_COMPOSITIONS: readonly KineticComposition[] = [
  "hero-center",
  "left-rule",
  "ghost-depth",
  "split-wipe",
  "corner-stack",
] as const;

export const DROP_FLASH_DURATION_MS = 150;
export const DROP_FLASH_COOLDOWN_MS = 2_000;
export const MIN_KINETIC_HIT_MS = 900;
export const MAX_KINETIC_HIT_MS = 3_200;
export const MAX_SNAP_DISTANCE_MS = 450;
export const MAX_TRAILING_HOLD_MS = 4_500;
export const TRAIL_LYRIC_CAP_MS = 3_800;
export const MIN_END_TAG_MS = 2_000;
export const MIN_OPENING_TITLE_MS = 3_000;

export interface KineticHit {
  index: number;
  total: number;
  text: string;
  startMs: number;
  endMs: number;
  composition: KineticComposition;
  accentWordIndex: number;
  isDropFlash: boolean;
  isEndTag?: boolean;
  isOpeningTitle?: boolean;
}

export interface SplitLyricsOptions {
  dropRangesMs?: Array<{ startMs: number; endMs: number }>;
  accentRule?: BundleAccentRule;
  trackTitle?: string;
}

const STOPWORDS = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "but",
  "in",
  "on",
  "at",
  "to",
  "of",
  "for",
  "with",
  "by",
  "as",
  "is",
  "it",
  "be",
  "am",
  "are",
  "was",
  "were",
  "my",
  "your",
  "our",
  "this",
  "that",
  "i",
  "you",
  "we",
  "me",
  "they",
  "he",
  "she",
  "so",
  "if",
]);

const ACTION_VERBS = new Set([
  "be", "feel", "see", "watch", "burn", "fade", "fall", "break", "run", "hold",
  "bleed", "fly", "crash", "shine", "wait", "lose", "find", "know", "need", "want",
  "love", "hate", "stay", "leave", "keep", "drop", "rise", "cry", "die", "live",
  "dream", "think", "remember", "forget", "hide", "chase", "stand", "move", "turn",
  "glow", "hurt", "breathe", "drive", "wake", "sleep", "let", "give", "take", "make",
  "look", "listen", "hear", "whisper", "scream", "collide", "flicker", "pull", "push",
  "slip", "drift", "sink", "swim", "dance", "touch", "reach", "save", "reach",
]);

const CONTRAST_WORDS = new Set([
  "never", "nothing", "only", "always", "before", "after", "still", "dark", "light",
  "shadow", "shadows", "mirror", "glass", "cold", "warm", "over", "alone", "away",
  "empty", "broken", "quiet", "gone", "inside", "outside", "apart", "together",
  "tonight", "forever", "under", "through", "between", "without", "nobody", "everywhere",
  "nowhere", "burning", "fading", "falling", "end", "beginning", "same", "different",
]);

function normalizeEndTagTitle(raw?: string | null): string {
  if (!raw) return "";
  const cleaned = raw
    .replace(/\.[^.]+$/, "")
    .replace(
      /[\[(][^\]\)]*(?:vidssave|y2mate|official|lyric|audio|video|hd|4k|mp3|m4a)[^\]\)]*[\])]/gi,
      " "
    )
    .replace(/[_-]+/g, " ")
    .replace(
      /\b(?:vidssave(?:\.com)?|y2mate(?:\.[a-z]+)?|official\s*(?:music\s*)?(?:video|audio)|lyric\s*video)\b/gi,
      " "
    )
    .replace(/\s+/g, " ")
    .trim();
  return cleaned ? cleaned.slice(0, 36) : "";
}

function appendTrailingEndTagIfNeeded(
  hits: KineticHit[],
  windowDurMs: number,
  options?: SplitLyricsOptions
): void {
  if (hits.length === 0) return;
  const lastIdx = hits.length - 1;
  const lastHit = hits[lastIdx];
  const trailingDur = windowDurMs - lastHit.startMs;
  if (trailingDur <= MAX_TRAILING_HOLD_MS) return;

  const endTagTitle = normalizeEndTagTitle(options?.trackTitle);
  const cappedVocalEnd = Math.min(windowDurMs, lastHit.startMs + TRAIL_LYRIC_CAP_MS);
  const remainingTail = windowDurMs - cappedVocalEnd;

  if (endTagTitle && remainingTail >= MIN_END_TAG_MS) {
    lastHit.endMs = cappedVocalEnd;
    hits.push({
      index: hits.length,
      total: lastHit.total,
      text: endTagTitle,
      startMs: cappedVocalEnd,
      endMs: windowDurMs,
      composition: "hero-center",
      accentWordIndex: 0,
      isDropFlash: false,
      isEndTag: true,
    });
  } else {
    lastHit.endMs = Math.min(windowDurMs, lastHit.startMs + MAX_TRAILING_HOLD_MS);
  }
}

function prependOpeningTitleIfNeeded(
  hits: KineticHit[],
  options?: SplitLyricsOptions
): void {
  if (hits.length === 0) return;
  const firstStartMs = hits[0].startMs;
  if (firstStartMs < MIN_OPENING_TITLE_MS) return;

  const titleText = normalizeEndTagTitle(options?.trackTitle);
  if (!titleText) return;

  hits.unshift({
    index: 0,
    total: hits[0].total,
    text: titleText,
    startMs: 0,
    endMs: firstStartMs,
    composition: "hero-center",
    accentWordIndex: 0,
    isDropFlash: false,
    isEndTag: true,
    isOpeningTitle: true,
  });
}

/**
 * Balances multi-word lyric lines across 2–4 natural lines via exact DP so rendered
 * preview and export frames never leave a dangling 1-word trailing orphan (<= 4 chars),
 * e.g. "I tried to put it out for you to get" -> "I tried to\nput it out for\nyou to get".
 */
export function balanceLyricLines(text: string, targetMaxChars = 16): string {
  const safeTarget = Math.max(10, Math.round(targetMaxChars));
  const paragraphs = text.replace(/\r\n/g, "\n").split("\n");
  const balancedParagraphs: string[] = [];

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;
    const words = trimmed.split(/\s+/).filter(Boolean);
    if (words.length <= 3 || trimmed.length <= safeTarget) {
      balancedParagraphs.push(words.join(" "));
      continue;
    }

    const n = words.length;
    const prefixLen = new Array<number>(n + 1).fill(0);
    for (let i = 0; i < n; i++) {
      prefixLen[i + 1] = prefixLen[i] + words[i].length + (i > 0 ? 1 : 0);
    }
    const lineLen = (from: number, to: number): number =>
      prefixLen[to] - prefixLen[from] - (from > 0 ? 1 : 0);

    const minLines = Math.max(2, Math.ceil(trimmed.length / safeTarget));
    const lineCount = Math.min(4, n, minLines);
    const idealLen = trimmed.length / lineCount;

    const dp: number[][] = Array.from({ length: lineCount + 1 }, () =>
      new Array<number>(n + 1).fill(Infinity)
    );
    const splitAt: number[][] = Array.from({ length: lineCount + 1 }, () =>
      new Array<number>(n + 1).fill(0)
    );
    dp[0][0] = 0;

    for (let k = 1; k <= lineCount; k++) {
      for (let end = k; end <= n; end++) {
        for (let start = k - 1; start < end; start++) {
          if (!Number.isFinite(dp[k - 1][start])) continue;
          const segWordCount = end - start;
          const len = lineLen(start, end);
          const isFinalLine = k === lineCount;
          const isFirstLine = k === 1;

          let cost = Math.pow(len - idealLen, 2);
          if (len > Math.max(safeTarget + 2, idealLen + 6)) {
            cost += 400 + Math.pow(len - (safeTarget + 2), 2) * 10;
          }
          if (isFinalLine && segWordCount === 1) {
            cost += len <= 4 ? 2500 : 600;
          }
          if (isFirstLine && !isFinalLine && segWordCount === 1 && len <= 2) {
            cost += 180;
          }

          const totalCost = dp[k - 1][start] + cost;
          if (totalCost < dp[k][end]) {
            dp[k][end] = totalCost;
            splitAt[k][end] = start;
          }
        }
      }
    }

    if (!Number.isFinite(dp[lineCount][n])) {
      balancedParagraphs.push(words.join(" "));
      continue;
    }

    const lines: string[] = [];
    let cursor = n;
    for (let k = lineCount; k >= 1; k--) {
      const start = splitAt[k][cursor];
      lines.unshift(words.slice(start, cursor).join(" "));
      cursor = start;
    }
    balancedParagraphs.push(lines.join("\n"));
  }

  return balancedParagraphs.length > 0 ? balancedParagraphs.join("\n") : text.trim();
}

/**
 * Cleans pasted lyrics by removing empty lines, section tags like [Chorus] / [Verse 1],
 * and repeat multipliers like (x2), while preserving every real lyric word verbatim.
 */
export function cleanKineticLyricsLines(rawLyrics: string): string[] {
  if (!rawLyrics || !rawLyrics.trim()) return [];
  const rawLines = rawLyrics.replace(/\r\n/g, "\n").split("\n");
  const cleaned: string[] = [];

  for (const raw of rawLines) {
    const line = raw
      .replace(/\[[^\]]*\]/g, " ")
      .replace(
        /\(\s*(?:x\s*\d+|\d+\s*x|repeat(?:\s+x?\d+)?|chorus|verse\s*\d*|pre-?chorus|bridge|intro|outro|hook|drop|instrumental|ad-?lib)\s*\)/gi,
        " "
      )
      .replace(/\s+/g, " ")
      .trim();
    if (line.length > 0) {
      cleaned.push(line);
    }
  }

  return cleaned;
}

const LRC_TIMESTAMP_REGEX = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

function cleanSingleLyricLineText(rawLine: string): string {
  return rawLine
    .replace(/\[[^\]]*\]/g, " ")
    .replace(
      /\(\s*(?:x\s*\d+|\d+\s*x|repeat(?:\s+x?\d+)?|chorus|verse\s*\d*|pre-?chorus|bridge|intro|outro|hook|drop|instrumental|ad-?lib)\s*\)/gi,
      " "
    )
    .replace(/\s+/g, " ")
    .trim();
}

/** Counts lines containing valid `[MM:SS.xx]` / `[MM:SS]` LRC timestamp tags. */
export function countLrcTimestampedLines(rawText: string): number {
  if (!rawText || !rawText.trim()) return 0;
  let count = 0;
  const lines = rawText.replace(/\r\n/g, "\n").split("\n");
  for (const raw of lines) {
    LRC_TIMESTAMP_REGEX.lastIndex = 0;
    let hasTag = false;
    let match: RegExpExecArray | null;
    while ((match = LRC_TIMESTAMP_REGEX.exec(raw)) !== null) {
      const secs = Number(match[2]);
      if (Number.isFinite(secs) && secs >= 0 && secs < 60) {
        hasTag = true;
        break;
      }
    }
    if (hasTag && cleanSingleLyricLineText(raw).length > 0) {
      count++;
    }
  }
  return count;
}

/**
 * Parses `[MM:SS.xx]` / `[MM:SS]` LRC-synced lyrics into exact vocal-timed KineticHits
 * relative to `[windowStartMs, windowEndMs]`, carrying over any line active at `windowStartMs`
 * so frame 1 is never blank while vocals play.
 */
export function parseLrcLyrics(
  rawText: string,
  windowStartMs = 0,
  windowEndMs?: number,
  options?: SplitLyricsOptions
): KineticHit[] {
  if (!rawText || !rawText.trim()) return [];
  const rawLines = rawText.replace(/\r\n/g, "\n").split("\n");
  const parsed: Array<{ absMs: number; text: string }> = [];

  for (const raw of rawLines) {
    LRC_TIMESTAMP_REGEX.lastIndex = 0;
    const tagsMs: number[] = [];
    let match: RegExpExecArray | null;
    while ((match = LRC_TIMESTAMP_REGEX.exec(raw)) !== null) {
      const mins = Number(match[1]);
      const secs = Number(match[2]);
      const fracRaw = match[3] ?? "";
      if (!Number.isFinite(mins) || !Number.isFinite(secs) || secs < 0 || secs >= 60) continue;
      const fracMs = fracRaw ? Math.round(Number(`0.${fracRaw}`) * 1000) : 0;
      tagsMs.push(mins * 60_000 + secs * 1_000 + fracMs);
    }
    if (tagsMs.length === 0) continue;

    const cleanText = cleanSingleLyricLineText(raw);
    if (!cleanText) continue;

    for (const absMs of tagsMs) {
      parsed.push({ absMs, text: cleanText });
    }
  }

  if (parsed.length === 0) return [];
  parsed.sort((a, b) => a.absMs - b.absMs);

  const winStart = Math.max(0, Math.round(windowStartMs));
  const inferredEnd = Math.max(winStart + 2_000, parsed[parsed.length - 1].absMs + 3_000);
  const winEnd =
    typeof windowEndMs === "number" && Number.isFinite(windowEndMs) && windowEndMs > winStart
      ? Math.round(windowEndMs)
      : inferredEnd;
  const windowDurMs = Math.max(200, winEnd - winStart);

  const inWindow = parsed.filter((entry) => entry.absMs >= winStart && entry.absMs < winEnd);
  const activeBeforeWindow = [...parsed].reverse().find((entry) => entry.absMs < winStart);
  const effectiveEntries =
    activeBeforeWindow &&
    (inWindow.length === 0 || inWindow[0].absMs - winStart >= 350)
      ? [{ absMs: winStart, text: activeBeforeWindow.text }, ...inWindow]
      : inWindow;

  if (effectiveEntries.length === 0) return [];

  const startsMs: number[] = [];
  for (let i = 0; i < effectiveEntries.length; i++) {
    const rawRel = Math.max(0, effectiveEntries[i].absMs - winStart);
    const clampedRel =
      i === 0
        ? Math.min(windowDurMs - 200, rawRel)
        : Math.min(windowDurMs - 200, Math.max(startsMs[i - 1] + 200, rawRel));
    startsMs.push(clampedRel);
  }

  const dropRanges = options?.dropRangesMs ?? [];
  const isInDropRange = (ms: number): boolean =>
    dropRanges.some((r) => ms >= r.startMs && ms <= r.endMs);

  const total = effectiveEntries.length;
  const hits: KineticHit[] = [];
  let prevComp: KineticComposition | null = null;
  let lastFlashMs = -DROP_FLASH_COOLDOWN_MS - 1;
  const recentAccents: string[] = [];

  for (let i = 0; i < total; i++) {
    const startMs = startsMs[i];
    const nextStart = i < total - 1 ? startsMs[i + 1] : windowDurMs;
    const endMs = Math.min(windowDurMs, Math.max(startMs + 200, nextStart));

    const inDrop = isInDropRange(startMs);
    const baseOffset = inDrop ? 3 : 0;
    let comp = KINETIC_COMPOSITIONS[(i + baseOffset) % KINETIC_COMPOSITIONS.length];
    if (comp === prevComp) {
      const idx = KINETIC_COMPOSITIONS.indexOf(comp);
      comp = KINETIC_COMPOSITIONS[(idx + 1) % KINETIC_COMPOSITIONS.length];
    }
    prevComp = comp;

    const isStrongHit = i > 0 && (inDrop ? i % 2 === 1 : i % 3 === 1);
    const canFlash = startMs - lastFlashMs >= DROP_FLASH_COOLDOWN_MS;
    const isDropFlash = isStrongHit && canFlash;
    if (isDropFlash) {
      lastFlashMs = startMs;
    }

    const accentWordIndex = chooseAccentWordIndex(
      effectiveEntries[i].text,
      options?.accentRule ?? "contrast-word",
      recentAccents
    );
    const hitWords = effectiveEntries[i].text.split(/\s+/).filter(Boolean);
    const chosenBare = (hitWords[accentWordIndex] ?? "")
      .replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, "")
      .toLowerCase();
    if (chosenBare) {
      recentAccents.push(chosenBare);
      if (recentAccents.length > 3) recentAccents.shift();
    }

    hits.push({
      index: i,
      total,
      text: effectiveEntries[i].text,
      startMs,
      endMs,
      composition: comp,
      accentWordIndex,
      isDropFlash,
    });
  }

  appendTrailingEndTagIfNeeded(hits, windowDurMs, options);
  prependOpeningTitleIfNeeded(hits, options);
  return hits;
}

/**
 * Splits a single cleaned lyric line into natural 1–4 word chunks,
 * respecting clause punctuation and NEVER breaking any word mid-word.
 */
function chunkCleanedLine(line: string): string[] {
  const clauses = line
    .split(/(?<=[,;:.!?])\s+|\s+[—–-]{1,2}\s+/)
    .map((c) => c.trim())
    .filter((c) => c.length > 0);

  const chunks: string[] = [];

  for (const clause of clauses) {
    const words = clause.split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;

    if (words.length <= 4) {
      chunks.push(words.join(" "));
      continue;
    }

    // Distribute >4 words into balanced 2–4 word hits without leaving awkward 1-word orphans
    const numGroups = Math.ceil(words.length / 4);
    const baseSize = Math.floor(words.length / numGroups);
    const extra = words.length % numGroups;
    let cursor = 0;

    for (let g = 0; g < numGroups; g++) {
      const size = baseSize + (g < extra ? 1 : 0);
      const slice = words.slice(cursor, cursor + size);
      cursor += size;
      if (slice.length > 0) {
        chunks.push(slice.join(" "));
      }
    }
  }

  return chunks;
}

function looksLikeVerb(bare: string): boolean {
  if (!bare) return false;
  if (ACTION_VERBS.has(bare)) return true;
  const stem = bare.replace(/(?:ing|ed|es|s)$/, "");
  if (stem.length >= 2 && ACTION_VERBS.has(stem)) return true;
  if (bare.endsWith("ing") && bare.length >= 5 && !STOPWORDS.has(bare)) return true;
  return false;
}

export function chooseAccentWordIndex(
  text: string,
  accentRule: BundleAccentRule = "contrast-word",
  recentAccents: string[] = []
): number {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length <= 1) return 0;

  let bestIdx = 0;
  let bestScore = -Infinity;

  for (let i = 0; i < words.length; i++) {
    const bare = words[i].replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, "").toLowerCase();
    const isStop = STOPWORDS.has(bare);
    const isRepeated = bare.length > 0 && recentAccents.includes(bare);
    const isVerb = looksLikeVerb(bare);
    const isContrast = CONTRAST_WORDS.has(bare);

    let score = isStop ? -10 : 12 + Math.min(10, bare.length);
    if (accentRule === "verbs-only") {
      if (isVerb) score += 26;
      else if (isContrast) score += 8;
    } else if (accentRule === "contrast-word") {
      if (isContrast) score += 24;
      else if (isVerb) score += 12;
    } else {
      // "keyword": prioritize distinctive longer nouns/subjects over filler or trailing pronouns
      score += Math.min(12, bare.length * 1.4);
      if (isContrast) score += 6;
    }

    if (isRepeated) {
      score -= 14;
    }

    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }

  return bestIdx;
}

/**
 * Pure-code (0 API calls) beat-synced kinetic typography chunker & planner.
 * Returns [] when pasted lyrics contain no real lyric lines (never invents filler words).
 */
export function splitLyricsToBeatHits(
  rawLyrics: string,
  beatMarkersMs: number[],
  windowDurationMs: number,
  options?: SplitLyricsOptions
): KineticHit[] {
  const cleanedLines = cleanKineticLyricsLines(rawLyrics);
  if (cleanedLines.length === 0) return [];

  const textChunks = cleanedLines.flatMap(chunkCleanedLine);
  if (textChunks.length === 0) return [];

  const safeWindowMs = Math.max(MIN_KINETIC_HIT_MS, Math.round(windowDurationMs));
  const total = textChunks.length;

  const validBeats = Array.from(
    new Set(
      (beatMarkersMs ?? [])
        .filter((b): b is number => typeof b === "number" && Number.isFinite(b))
        .map((b) => Math.round(b))
        .filter((b) => b >= 0 && b < safeWindowMs)
    )
  ).sort((a, b) => a - b);

  const dropRanges = options?.dropRangesMs ?? [];
  const isInDropRange = (ms: number): boolean =>
    dropRanges.some((r) => ms >= r.startMs && ms <= r.endMs);

  // Compute startMs for every hit
  const startsMs: number[] = [];
  const beatIndexByHit: number[] = [];

  if (validBeats.length >= 1 && total * MIN_KINETIC_HIT_MS <= safeWindowMs) {
    for (let i = 0; i < total; i++) {
      if (i === 0) {
        const firstBeat = validBeats[0] <= MAX_SNAP_DISTANCE_MS ? validBeats[0] : 0;
        startsMs.push(firstBeat);
        beatIndexByHit.push(validBeats[0] <= MAX_SNAP_DISTANCE_MS ? 0 : -1);
        continue;
      }

      const prevStart = startsMs[i - 1];
      const remainingHits = total - i;
      const minStart = prevStart + MIN_KINETIC_HIT_MS;
      const maxStart = Math.max(minStart, safeWindowMs - remainingHits * MIN_KINETIC_HIT_MS);
      const idealStart = Math.round((i / total) * safeWindowMs);
      const clampedIdeal = Math.max(minStart, Math.min(maxStart, idealStart));

      let bestBeatIdx = -1;
      let bestBeatMs = clampedIdeal;
      let bestDiff = Infinity;

      for (let bIdx = 0; bIdx < validBeats.length; bIdx++) {
        const b = validBeats[bIdx];
        if (b < minStart || b > maxStart) continue;
        const diff = Math.abs(b - clampedIdeal);
        if (diff <= MAX_SNAP_DISTANCE_MS && diff < bestDiff) {
          bestDiff = diff;
          bestBeatMs = b;
          bestBeatIdx = bIdx;
        }
      }

      startsMs.push(bestBeatMs);
      beatIndexByHit.push(bestBeatIdx);
    }
  } else {
    const slotSpan = safeWindowMs / total;
    for (let i = 0; i < total; i++) {
      const idealStart = Math.round(i * slotSpan);
      let snapped = idealStart;
      let snappedIdx = -1;
      if (i > 0 && validBeats.length > 0) {
        const prevStart = startsMs[i - 1];
        const minStart = prevStart + 200;
        const maxStart = Math.max(minStart, Math.round(safeWindowMs - (total - i) * 200));
        const clampedIdeal = Math.max(minStart, Math.min(maxStart, idealStart));
        let bestDiff = Infinity;
        snapped = clampedIdeal;
        for (let bIdx = 0; bIdx < validBeats.length; bIdx++) {
          const b = validBeats[bIdx];
          if (b < minStart || b > maxStart) continue;
          const diff = Math.abs(b - clampedIdeal);
          if (diff <= MAX_SNAP_DISTANCE_MS && diff < bestDiff) {
            bestDiff = diff;
            snapped = b;
            snappedIdx = bIdx;
          }
        }
      }
      startsMs.push(snapped);
      beatIndexByHit.push(snappedIdx);
    }
  }

  // Assign deterministic non-repeating compositions + cooldown-guarded drop flashes
  const hits: KineticHit[] = [];
  let prevComp: KineticComposition | null = null;
  let lastFlashMs = -DROP_FLASH_COOLDOWN_MS - 1;
  const recentAccents: string[] = [];

  for (let i = 0; i < total; i++) {
    const startMs = startsMs[i];
    const nextStart = i < total - 1 ? startsMs[i + 1] : safeWindowMs;
    const endMs = Math.min(safeWindowMs, Math.max(startMs + 200, nextStart));

    const bIdx = beatIndexByHit[i];
    const inDrop = isInDropRange(startMs);
    const nearBeat =
      bIdx !== -1 || validBeats.some((b) => Math.abs(b - startMs) <= 140);

    // Deterministic composition rotation where consecutive hits NEVER repeat
    const baseOffset = inDrop ? 3 : 0;
    let comp = KINETIC_COMPOSITIONS[(i + baseOffset) % KINETIC_COMPOSITIONS.length];
    if (comp === prevComp) {
      const idx = KINETIC_COMPOSITIONS.indexOf(comp);
      comp = KINETIC_COMPOSITIONS[(idx + 1) % KINETIC_COMPOSITIONS.length];
    }
    prevComp = comp;

    // Drop flash: strong downbeat hits with >= 2,000ms cooldown
    const isStrongBeat =
      i > 0 &&
      (inDrop
        ? nearBeat || i % 2 === 1
        : bIdx !== -1
          ? bIdx % 4 === 0 || i % 3 === 1
          : validBeats.length > 0
            ? nearBeat && i % 3 === 1
            : i % 3 === 1);

    const canFlash = startMs - lastFlashMs >= DROP_FLASH_COOLDOWN_MS;
    const isDropFlash = isStrongBeat && canFlash;
    if (isDropFlash) {
      lastFlashMs = startMs;
    }

    const accentWordIndex = chooseAccentWordIndex(
      textChunks[i],
      options?.accentRule ?? "contrast-word",
      recentAccents
    );
    const chunkWords = textChunks[i].split(/\s+/).filter(Boolean);
    const chosenBare = (chunkWords[accentWordIndex] ?? "")
      .replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, "")
      .toLowerCase();
    if (chosenBare) {
      recentAccents.push(chosenBare);
      if (recentAccents.length > 3) recentAccents.shift();
    }

    hits.push({
      index: i,
      total,
      text: textChunks[i],
      startMs,
      endMs,
      composition: comp,
      accentWordIndex,
      isDropFlash,
    });
  }

  appendTrailingEndTagIfNeeded(hits, safeWindowMs, options);
  prependOpeningTitleIfNeeded(hits, options);
  return hits;
}

export function formatKineticIndexStamp(index: number, total: number): string {
  const safeTotal = Math.max(1, Math.round(total));
  const safeIdx = Math.max(1, Math.min(safeTotal, Math.round(index) + 1));
  return `${String(safeIdx).padStart(2, "0")} / ${String(safeTotal).padStart(2, "0")}`;
}

export interface DropFlashPolarityState {
  flashStrength: number; // 0..1 eased polarity invert pulse over 150ms
  inverted: boolean;
}

/**
 * Evaluates polarity-invert drop flash state at playheadMs across text clips,
 * enforcing a 150ms decay and >= 2,000ms flash cooldown even after manual clip edits.
 */
export function computeDropFlashPolarity(
  textClips: TimelineClip[],
  playheadMs: number
): DropFlashPolarityState {
  const ordered = [...textClips].sort((a, b) => a.startMs - b.startMs);
  let lastValidFlashStart = -DROP_FLASH_COOLDOWN_MS - 1;
  let activeFlashStrength = 0;

  for (const clip of ordered) {
    const flagged = Boolean(
      clip.kineticMeta?.isDropFlash ??
        (clip.params.kineticDropFlash === true || clip.params.kineticDropFlash === "true")
    );
    if (!flagged) continue;
    if (clip.startMs - lastValidFlashStart < DROP_FLASH_COOLDOWN_MS) continue;
    lastValidFlashStart = clip.startMs;

    const dt = playheadMs - clip.startMs;
    if (dt >= 0 && dt <= DROP_FLASH_DURATION_MS) {
      const p = 1 - dt / DROP_FLASH_DURATION_MS;
      const eased = Math.pow(Math.max(0, Math.min(1, p)), 1.65);
      if (eased > activeFlashStrength) {
        activeFlashStrength = eased;
      }
    }
  }

  return {
    flashStrength: activeFlashStrength,
    inverted: activeFlashStrength > 0.04,
  };
}

export interface BuildKineticTimelineInput {
  existingTimeline: TimelineState;
  audioProfile?: AudioSongProfile | null;
  rawLyrics: string;
  userBundles: PairedBundle[];
  userTemplates: TemplateItem[];
  vibeOverride?: VibeOverride;
  targetDuration?: TargetReelDuration;
  preferredBundleId?: string | null;
  windowStartMs?: number;
  windowEndMs?: number;
}

export interface BuildKineticTimelineResult {
  timeline: TimelineState;
  bundle: PairedBundle;
  designSystem: BundleDesignSystem;
  presetId: string;
  paletteHex: string[];
  moodTags: string[];
  filterLabel: string;
  shiftedBeatsMs: number[];
  durationMs: number;
  windowStartMs: number;
  windowEndMs: number;
  hits: KineticHit[];
}

/**
 * Pure-code (0 Gemini API calls) Pure Kinetic Motion-Graphics Timeline builder.
 */
export function buildKineticTimeline(input: BuildKineticTimelineInput): BuildKineticTimelineResult {
  const mergedBundles = mergeBundlesWithBuiltins(input.userBundles);
  const mergedTemplates = mergeTemplatesWithBuiltins(input.userTemplates);
  const templateById = new Map(mergedTemplates.map((t) => [t.id, t]));

  let bundle: PairedBundle | undefined;
  if (input.preferredBundleId) {
    bundle = mergedBundles.find((b) => b.id === input.preferredBundleId);
  }
  if (!bundle && input.audioProfile) {
    bundle = findBestBundleMatches(
      input.audioProfile,
      input.vibeOverride ?? "auto",
      mergedBundles,
      mergedTemplates,
      1
    )[0]?.bundle;
  }
  if (!bundle) {
    bundle = mergedBundles.find((b) => b.id === BUILTIN_BUNDLES[0].id) ?? mergedBundles[0] ?? BUILTIN_BUNDLES[0];
  }

  const typeTpl = bundle.slots.typographyId ? templateById.get(bundle.slots.typographyId) : undefined;
  const filterTpl = bundle.slots.filterId ? templateById.get(bundle.slots.filterId) : undefined;
  const sfxTpl = bundle.slots.sfxIds[0] ? templateById.get(bundle.slots.sfxIds[0]) : undefined;

  const preset = resolveTypographyPreset(
    String(typeTpl?.params.presetId ?? typeTpl?.name ?? bundle.name),
    String(typeTpl?.params.fontFamilyGuess ?? "")
  );
  const designSystem = resolveBundleDesignSystem(bundle, preset.id);

  let windowStartMs = 0;
  let windowEndMs = 15_000;
  let durationMs = 15_000;
  let shiftedBeatsMs: number[] = [];
  let dropRangesMs: Array<{ startMs: number; endMs: number }> = [];

  if (input.audioProfile) {
    const fullDur = Math.max(1_000, Math.round(input.audioProfile.durationMs));
    if (
      typeof input.windowStartMs === "number" &&
      typeof input.windowEndMs === "number" &&
      Number.isFinite(input.windowStartMs) &&
      Number.isFinite(input.windowEndMs) &&
      input.windowEndMs > input.windowStartMs
    ) {
      windowStartMs = Math.max(0, Math.min(fullDur - 1_000, Math.round(input.windowStartMs)));
      windowEndMs = Math.max(windowStartMs + 1_000, Math.min(fullDur, Math.round(input.windowEndMs)));
    } else {
      const requested =
        input.targetDuration === "full"
          ? fullDur
          : typeof input.targetDuration === "number"
            ? input.targetDuration
            : 30_000;
      const picked = pickViralWindow(input.audioProfile, requested);
      windowStartMs = picked.startMs;
      windowEndMs = picked.endMs;
    }

    durationMs = Math.max(1_000, windowEndMs - windowStartMs);
    shiftedBeatsMs = Array.from(
      new Set(
        (input.audioProfile.beatMarkersMs ?? [])
          .filter((b): b is number => typeof b === "number" && Number.isFinite(b))
          .map((b) => Math.round(b))
          .filter((b) => b >= windowStartMs && b <= windowEndMs)
          .map((b) => Math.max(0, Math.min(durationMs, b - windowStartMs)))
      )
    ).sort((a, b) => a - b);

    dropRangesMs = input.audioProfile.sections
      .filter((sec) => sec.role === "drop" && sec.endMs > windowStartMs && sec.startMs < windowEndMs)
      .map((sec) => ({
        startMs: Math.max(0, sec.startMs - windowStartMs),
        endMs: Math.min(durationMs, sec.endMs - windowStartMs),
      }));
  } else {
    const lineCount = Math.max(1, cleanKineticLyricsLines(input.rawLyrics).length);
    const desired =
      typeof input.targetDuration === "number"
        ? input.targetDuration
        : Math.min(30_000, Math.max(6_000, lineCount * 2_400));
    durationMs = Math.max(2_000, Math.min(45_000, desired));
    windowStartMs = 0;
    windowEndMs = durationMs;
    shiftedBeatsMs = [];
    for (let ms = 0; ms < durationMs; ms += 1_500) {
      shiftedBeatsMs.push(ms);
    }
  }

  const endTagTitle = input.audioProfile?.fileName ?? bundle.name;
  const hasLrcTimestamps = countLrcTimestampedLines(input.rawLyrics) >= 2;
  const splitOptions: SplitLyricsOptions = {
    dropRangesMs,
    accentRule: designSystem.accentRule,
    trackTitle: endTagTitle,
  };
  const hits = hasLrcTimestamps
    ? parseLrcLyrics(input.rawLyrics, windowStartMs, windowEndMs, splitOptions)
    : splitLyricsToBeatHits(input.rawLyrics, shiftedBeatsMs, durationMs, splitOptions);

  const base =
    input.existingTimeline.tracks.length > 0
      ? input.existingTimeline
      : createDefaultTimelineState(durationMs);
  const prefix = `kin_${Date.now().toString(36)}`;

  const fontWeight = typeof typeTpl?.params.fontWeight === "number" ? typeTpl.params.fontWeight : preset.weight;
  const colorHex =
    typeof typeTpl?.params.colorHex === "string" && typeTpl.params.colorHex.trim()
      ? typeTpl.params.colorHex
      : designSystem.palette.ink || preset.fillHex;
  const accentColorHex =
    typeof typeTpl?.params.accentColorHex === "string" && typeTpl.params.accentColorHex.trim()
      ? typeTpl.params.accentColorHex
      : designSystem.palette.accent || preset.accentHex;

  const textClips: TimelineClip[] = hits.map((hit) => {
    const isCard = Boolean(hit.isEndTag || hit.isOpeningTitle);
    const kineticMeta: KineticClipMeta = {
      composition: hit.composition,
      index: hit.index,
      total: hit.total,
      isDropFlash: hit.isDropFlash,
      accentWordIndex: hit.accentWordIndex,
      ...(isCard ? { isEndTag: true } : {}),
    };
    const roleHint = hit.isOpeningTitle
      ? "intro"
      : hit.isEndTag
        ? "outro"
        : hit.isDropFlash
          ? "drop"
          : hit.index === 0
            ? "hook"
            : "verse";
    const animationStyle = isCard
      ? "mask-rise"
      : hit.composition === "left-rule" || hit.composition === "corner-stack"
        ? "mask-rise"
        : hit.composition === "split-wipe"
          ? "word-pop"
          : preset.defaultAnimation;
    const clipId = hit.isOpeningTitle
      ? `${prefix}_txt_intro`
      : hit.isEndTag
        ? `${prefix}_txt_outro`
        : `${prefix}_txt_${hit.index}`;
    const displayText = isCard ? hit.text : balanceLyricLines(hit.text);

    return {
      id: clipId,
      trackId: DEFAULT_TRACK_IDS.text,
      label: hit.text.slice(0, 36),
      startMs: hit.startMs,
      endMs: hit.endMs,
      templateId: bundle.slots.typographyId,
      kineticMeta,
      lockedFields: [],
      fieldSource: { sampleText: "user", presetId: "default" },
      params: {
        sampleText: displayText,
        role: roleHint,
        presetId: preset.id,
        fontFamilyGuess: preset.fontFamily,
        fontWeight,
        colorHex,
        accentColorHex,
        relativeScale: isCard ? 0.056 : hit.isDropFlash ? 0.082 : 0.072,
        textTransform: preset.uppercase ? "uppercase" : "none",
        animationStyle,
        kineticComposition: hit.composition,
        kineticIndex: hit.index,
        kineticTotal: hit.total,
        kineticDropFlash: hit.isDropFlash,
        kineticAccentWordIndex: hit.accentWordIndex,
        kineticIsEndTag: isCard,
        ...(hit.isOpeningTitle ? { kineticIsOpeningTitle: true } : {}),
        designBgStyle: designSystem.bgStyle,
        designShowGrid: designSystem.showGrid,
        designShowCornerMarks: designSystem.showCornerMarks,
        designTransition: designSystem.transition,
        designAccentRule: designSystem.accentRule,
        designMotionCurve: designSystem.motionCurve,
        designGroundHex: designSystem.palette.ground,
        designSecondaryWashHex: designSystem.palette.secondaryWash,
      },
    };
  });

  const sfxClips: TimelineClip[] = [];
  if (sfxTpl) {
    let lastSfxMs = -4_000;
    for (const hit of hits) {
      if (hit.isEndTag || hit.isOpeningTitle || !hit.isDropFlash || hit.startMs - lastSfxMs < 3_500) continue;
      const cat = String(sfxTpl.params.category ?? "impact");
      const sfxDur = Number(sfxTpl.defaultDurationMs) || 420;
      sfxClips.push({
        id: `${prefix}_sfx_${hit.index}`,
        trackId: DEFAULT_TRACK_IDS.sfx,
        label: `${cat} · Drop ${hit.index + 1}`,
        startMs: hit.startMs,
        endMs: Math.min(durationMs, hit.startMs + sfxDur),
        templateId: sfxTpl.id,
        lockedFields: [],
        fieldSource: { category: "default" },
        params: {
          category: cat,
          durationMs: sfxDur,
          fadeInMs: 10,
          fadeOutMs: 110,
          volumeDb: -9,
          pan: 0,
          intensity: 0.65,
        },
      });
      lastSfxMs = hit.startMs;
    }
  }

  const fxClips: TimelineClip[] = [
    {
      id: `${prefix}_flt_0`,
      trackId: DEFAULT_TRACK_IDS.fx,
      label: filterTpl?.name ?? bundle.name,
      startMs: 0,
      endMs: durationMs,
      ...(filterTpl ? { templateId: filterTpl.id } : {}),
      lockedFields: [],
      fieldSource: { label: "default" },
      params: {
        label: String(filterTpl?.params.label ?? filterTpl?.name ?? bundle.name),
        brightness: typeof filterTpl?.params.brightness === "number" ? filterTpl.params.brightness : 1,
        contrast: typeof filterTpl?.params.contrast === "number" ? filterTpl.params.contrast : 1.08,
        saturation: typeof filterTpl?.params.saturation === "number" ? filterTpl.params.saturation : 0.95,
        vignette: typeof filterTpl?.params.vignette === "number" ? filterTpl.params.vignette : 0.24,
        grain: typeof filterTpl?.params.grain === "number" ? filterTpl.params.grain : 0.14,
        blurPx: 0,
        designBgStyle: designSystem.bgStyle,
        designShowGrid: designSystem.showGrid,
        designShowCornerMarks: designSystem.showCornerMarks,
        designTransition: designSystem.transition,
        designAccentRule: designSystem.accentRule,
        designMotionCurve: designSystem.motionCurve,
        designGroundHex: designSystem.palette.ground,
        designSecondaryWashHex: designSystem.palette.secondaryWash,
      },
    },
  ];

  const nextTracks: TimelineTrack[] = base.tracks.map((track) => {
    if (track.locked) return track;
    if (track.id === DEFAULT_TRACK_IDS.video) return { ...track, clips: [] };
    if (track.id === DEFAULT_TRACK_IDS.text) return { ...track, clips: textClips };
    if (track.id === DEFAULT_TRACK_IDS.fx) return { ...track, clips: fxClips };
    if (track.id === DEFAULT_TRACK_IDS.transition) return { ...track, clips: [] };
    if (track.id === DEFAULT_TRACK_IDS.motion) return { ...track, clips: [] };
    if (track.id === DEFAULT_TRACK_IDS.sfx) return { ...track, clips: sfxClips };
    return track;
  });

  const timeline: TimelineState = {
    ...base,
    revision: base.revision + 1,
    durationMs,
    audioOffsetMs: input.audioProfile ? windowStartMs : 0,
    visualMode: "pure-kinetic",
    tracks: nextTracks,
  };

  const resolvedPalette = [
    designSystem.palette.ground,
    designSystem.palette.secondaryWash,
    designSystem.palette.accent,
    designSystem.palette.ink,
  ];

  return {
    timeline,
    bundle,
    designSystem,
    presetId: preset.id,
    paletteHex: resolvedPalette,
    moodTags: bundle.moodTags,
    filterLabel: String(filterTpl?.params.label ?? filterTpl?.name ?? bundle.name),
    shiftedBeatsMs,
    durationMs,
    windowStartMs,
    windowEndMs,
    hits,
  };
}
