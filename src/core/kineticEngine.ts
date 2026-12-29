import type { AudioSongProfile, TargetReelDuration, VibeOverride } from "../schemas/director.ts";
import type { PairedBundle, TemplateItem } from "../schemas/template.ts";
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

export interface KineticHit {
  index: number;
  total: number;
  text: string;
  startMs: number;
  endMs: number;
  composition: KineticComposition;
  accentWordIndex: number;
  isDropFlash: boolean;
}

export interface SplitLyricsOptions {
  dropRangesMs?: Array<{ startMs: number; endMs: number }>;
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
]);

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
 * relative to `[windowStartMs, windowEndMs]`.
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
  if (inWindow.length === 0) return [];

  const startsMs: number[] = [];
  for (let i = 0; i < inWindow.length; i++) {
    const rawRel = Math.max(0, inWindow[i].absMs - winStart);
    const clampedRel =
      i === 0
        ? Math.min(windowDurMs - 200, rawRel)
        : Math.min(windowDurMs - 200, Math.max(startsMs[i - 1] + 200, rawRel));
    startsMs.push(clampedRel);
  }

  const dropRanges = options?.dropRangesMs ?? [];
  const isInDropRange = (ms: number): boolean =>
    dropRanges.some((r) => ms >= r.startMs && ms <= r.endMs);

  const total = inWindow.length;
  const hits: KineticHit[] = [];
  let prevComp: KineticComposition | null = null;
  let lastFlashMs = -DROP_FLASH_COOLDOWN_MS - 1;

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

    hits.push({
      index: i,
      total,
      text: inWindow[i].text,
      startMs,
      endMs,
      composition: comp,
      accentWordIndex: chooseAccentWordIndex(inWindow[i].text),
      isDropFlash,
    });
  }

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

function chooseAccentWordIndex(text: string): number {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length <= 1) return 0;

  let bestIdx = words.length - 1;
  let bestScore = -1;

  for (let i = 0; i < words.length; i++) {
    const bare = words[i].replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, "").toLowerCase();
    const isStop = STOPWORDS.has(bare);
    const score = (isStop ? 0 : 20) + bare.length + (i === words.length - 1 ? 2 : 0);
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

    hits.push({
      index: i,
      total,
      text: textChunks[i],
      startMs,
      endMs,
      composition: comp,
      accentWordIndex: chooseAccentWordIndex(textChunks[i]),
      isDropFlash,
    });
  }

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

  const hasLrcTimestamps = countLrcTimestampedLines(input.rawLyrics) >= 2;
  const hits = hasLrcTimestamps
    ? parseLrcLyrics(input.rawLyrics, windowStartMs, windowEndMs, { dropRangesMs })
    : splitLyricsToBeatHits(input.rawLyrics, shiftedBeatsMs, durationMs, { dropRangesMs });
  const base =
    input.existingTimeline.tracks.length > 0
      ? input.existingTimeline
      : createDefaultTimelineState(durationMs);
  const prefix = `kin_${Date.now().toString(36)}`;

  const fontWeight = typeof typeTpl?.params.fontWeight === "number" ? typeTpl.params.fontWeight : preset.weight;
  const colorHex =
    typeof typeTpl?.params.colorHex === "string" && typeTpl.params.colorHex.trim()
      ? typeTpl.params.colorHex
      : preset.fillHex;
  const accentColorHex =
    typeof typeTpl?.params.accentColorHex === "string" && typeTpl.params.accentColorHex.trim()
      ? typeTpl.params.accentColorHex
      : preset.accentHex;

  const textClips: TimelineClip[] = hits.map((hit) => {
    const kineticMeta: KineticClipMeta = {
      composition: hit.composition,
      index: hit.index,
      total: hit.total,
      isDropFlash: hit.isDropFlash,
      accentWordIndex: hit.accentWordIndex,
    };
    const roleHint = hit.isDropFlash ? "drop" : hit.index === 0 ? "hook" : "verse";
    const animationStyle =
      hit.composition === "left-rule" || hit.composition === "corner-stack"
        ? "mask-rise"
        : hit.composition === "split-wipe"
          ? "word-pop"
          : preset.defaultAnimation;

    return {
      id: `${prefix}_txt_${hit.index}`,
      trackId: DEFAULT_TRACK_IDS.text,
      label: hit.text.slice(0, 36),
      startMs: hit.startMs,
      endMs: hit.endMs,
      templateId: bundle.slots.typographyId,
      kineticMeta,
      lockedFields: [],
      fieldSource: { sampleText: "user", presetId: "default" },
      params: {
        sampleText: hit.text,
        role: roleHint,
        presetId: preset.id,
        fontFamilyGuess: preset.fontFamily,
        fontWeight,
        colorHex,
        accentColorHex,
        relativeScale: hit.isDropFlash ? 0.082 : 0.072,
        textTransform: preset.uppercase ? "uppercase" : "none",
        animationStyle,
        kineticComposition: hit.composition,
        kineticIndex: hit.index,
        kineticTotal: hit.total,
        kineticDropFlash: hit.isDropFlash,
        kineticAccentWordIndex: hit.accentWordIndex,
      },
    };
  });

  const sfxClips: TimelineClip[] = [];
  if (sfxTpl) {
    let lastSfxMs = -4_000;
    for (const hit of hits) {
      if (!hit.isDropFlash || hit.startMs - lastSfxMs < 3_500) continue;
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

  const fxClips: TimelineClip[] = filterTpl
    ? [
        {
          id: `${prefix}_flt_0`,
          trackId: DEFAULT_TRACK_IDS.fx,
          label: filterTpl.name,
          startMs: 0,
          endMs: durationMs,
          templateId: filterTpl.id,
          lockedFields: [],
          fieldSource: { label: "default" },
          params: {
            label: String(filterTpl.params.label ?? filterTpl.name),
            brightness: typeof filterTpl.params.brightness === "number" ? filterTpl.params.brightness : 1,
            contrast: typeof filterTpl.params.contrast === "number" ? filterTpl.params.contrast : 1.08,
            saturation: typeof filterTpl.params.saturation === "number" ? filterTpl.params.saturation : 0.95,
            vignette: typeof filterTpl.params.vignette === "number" ? filterTpl.params.vignette : 0.24,
            grain: typeof filterTpl.params.grain === "number" ? filterTpl.params.grain : 0.14,
            blurPx: 0,
          },
        },
      ]
    : [];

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

  const resolvedPalette =
    typeTpl?.paletteHex && typeTpl.paletteHex.length > 0
      ? typeTpl.paletteHex
      : [
          "#0B0D12",
          preset.accentHex,
          preset.fillHex,
          TYPOGRAPHY_PRESETS[preset.id]?.accentHex ?? preset.accentHex,
        ];

  return {
    timeline,
    bundle,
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
