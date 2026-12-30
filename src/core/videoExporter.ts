import type {
  BundleBgStyle,
  BundleMotionCurve,
  BundleTransitionStyle,
  TemplateItem,
} from "../schemas/template.ts";
import type {
  KineticComposition,
  SessionRawMediaItem,
  TimelineClip,
  TimelineState,
  VisualMode,
} from "../schemas/timeline.ts";
import { buildProxiedMediaUrl, clipToStockMediaAsset } from "../schemas/media.ts";
import {
  TYPOGRAPHY_PRESETS,
  type TypographyPresetId,
  buildPresetFontStack,
  loadFontReady,
  resolveTypographyPreset,
} from "./typographyPresets.ts";
import {
  KINETIC_COMPOSITIONS,
  computeDropFlashPolarity,
  formatKineticIndexStamp,
} from "./kineticEngine.ts";
import { collectExportSfxCues } from "./sfxAudioMath.ts";
import { sfxEngine } from "../audio/sfxEngine.ts";
import type { PreviewBackdropMeta, SessionBgMedia } from "../components/timeline/TimelinePreview.tsx";

export { loadFontReady };

export type ExportAspectRatio = "9:16" | "4:5" | "1:1" | "16:9";

export interface ExportPreset {
  aspect: ExportAspectRatio;
  width: number;
  height: number;
  label: string;
}

export const EXPORT_PRESETS: Record<ExportAspectRatio, ExportPreset> = {
  "9:16": { aspect: "9:16", width: 720, height: 1280, label: "9:16 (720×1280)" },
  "4:5": { aspect: "4:5", width: 720, height: 900, label: "4:5 (720×900)" },
  "1:1": { aspect: "1:1", width: 720, height: 720, label: "1:1 (720×720)" },
  "16:9": { aspect: "16:9", width: 1280, height: 720, label: "16:9 (1280×720)" },
};

export const CODEC_CANDIDATES = [
  "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
  "video/mp4",
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm",
] as const;

export const EXPORT_FPS = 30;
export const MIN_EXPORT_RANGE_MS = 500;
export const EDITORIAL_MAX_WIDTH_RATIO = 0.78;
export const EDITORIAL_LINE_HEIGHT = 1.2;
export const TEXT_FADE_IN_MS = 350;
export const TEXT_FADE_OUT_MS = 300;

export interface DetectedExportFormat {
  supported: boolean;
  mimeType: string;
  extension: "mp4" | "webm";
  label: string;
}

export interface ExportRange {
  startMs: number;
  endMs: number;
  durationMs: number;
}

export interface ExportProgress {
  progress: number; // 0..1
  elapsedMs: number;
  totalMs: number;
  phase: "preparing" | "recording" | "finalizing";
}

export interface ExportResult {
  blob: Blob;
  objectUrl: string;
  fileName: string;
  mimeType: string;
  extension: "mp4" | "webm";
  durationMs: number;
  actualMeasuredDurationMs?: number;
  hasAudio: boolean;
  audioWarning?: string;
}

export interface ExportTimelineOptions {
  timeline: TimelineState;
  templates: TemplateItem[];
  aspectRatio: ExportAspectRatio;
  startMs: number;
  endMs: number;
  sessionSongUrl?: string | null;
  includeAudio?: boolean;
  visualMode?: VisualMode;
  backdropMeta?: PreviewBackdropMeta | null;
  bgMedia?: SessionBgMedia | null;
  rawMediaRegistry?: Record<string, SessionRawMediaItem>;
  fileBaseName?: string;
  showTitleHud?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: ExportProgress) => void;
}

export interface WrapTextToFitOptions {
  text: string;
  maxWidthPx: number;
  initialFontSizePx: number;
  minFontSizePx?: number;
  maxLines?: number;
  measureWidthAtSize: (segment: string, fontSizePx: number) => number;
}

export interface WrappedTextResult {
  lines: string[];
  fontSizePx: number;
}

export interface TextMotionState {
  opacity: number;
  translateYPx: number;
  scale: number;
}

export interface BokehParticle {
  seedX: number;
  seedY: number;
  radiusRatio: number;
  speedY: number;
  driftX: number;
  phase: number;
  alpha: number;
  paletteIndex: number;
}

/** Deterministic seeded dust/bokeh particle field (zero allocation or flicker per frame). */
export function buildBokehParticles(count = 26): BokehParticle[] {
  const particles: BokehParticle[] = [];
  for (let i = 0; i < count; i++) {
    const s1 = Math.sin(i * 12.9898 + 1.23) * 43758.5453;
    const s2 = Math.sin(i * 78.233 + 4.56) * 43758.5453;
    const s3 = Math.sin(i * 39.425 + 9.81) * 43758.5453;
    const r1 = s1 - Math.floor(s1);
    const r2 = s2 - Math.floor(s2);
    const r3 = s3 - Math.floor(s3);
    particles.push({
      seedX: r1,
      seedY: r2,
      radiusRatio: 0.004 + r3 * 0.016,
      speedY: 0.014 + r3 * 0.026,
      driftX: 0.018 + (1 - r1) * 0.032,
      phase: r2 * Math.PI * 2,
      alpha: 0.12 + r3 * 0.22,
      paletteIndex: i % 3,
    });
  }
  return particles;
}

export const SHARED_BOKEH_PARTICLES: BokehParticle[] = buildBokehParticles(26);

/** Strictly map an actual MediaRecorder MIME type to its honest file extension. */
export function mimeToExtension(mimeType: string): "mp4" | "webm" {
  const normalized = mimeType.trim().toLowerCase();
  if (normalized.startsWith("video/mp4")) return "mp4";
  return "webm";
}

/** Probe browser MediaRecorder support in strict MP4-first, WebM-fallback order. */
export function detectSupportedExportFormat(
  isTypeSupportedFn?: (mime: string) => boolean
): DetectedExportFormat {
  const checker =
    isTypeSupportedFn ??
    (typeof MediaRecorder !== "undefined" && typeof MediaRecorder.isTypeSupported === "function"
      ? (mime: string) => MediaRecorder.isTypeSupported(mime)
      : null);

  if (typeof MediaRecorder === "undefined" && !isTypeSupportedFn) {
    return {
      supported: false,
      mimeType: "",
      extension: "webm",
      label: "MediaRecorder unsupported",
    };
  }

  if (checker) {
    for (const candidate of CODEC_CANDIDATES) {
      try {
        if (checker(candidate)) {
          const extension = mimeToExtension(candidate);
          return {
            supported: true,
            mimeType: candidate,
            extension,
            label: extension === "mp4" ? ".MP4" : ".WEBM",
          };
        }
      } catch {
        // Ignore browser-specific isTypeSupported quirks
      }
    }
  }

  return {
    supported: typeof MediaRecorder !== "undefined",
    mimeType: "video/webm",
    extension: "webm",
    label: ".WEBM",
  };
}

/** Clamp export start/end safely into [0, totalDurationMs] with a non-empty duration. */
export function clampExportRange(startMs: number, endMs: number, totalDurationMs: number): ExportRange {
  const safeTotal =
    Number.isFinite(totalDurationMs) && totalDurationMs > 0
      ? Math.round(totalDurationMs)
      : MIN_EXPORT_RANGE_MS;
  const minSpan = Math.min(MIN_EXPORT_RANGE_MS, safeTotal);

  let s = Number.isFinite(startMs) ? Math.round(startMs) : 0;
  let e = Number.isFinite(endMs) ? Math.round(endMs) : safeTotal;

  s = Math.max(0, Math.min(safeTotal, s));
  e = Math.max(0, Math.min(safeTotal, e));

  if (e - s < minSpan) {
    if (s + minSpan <= safeTotal) {
      e = s + minSpan;
    } else {
      e = safeTotal;
      s = Math.max(0, e - minSpan);
    }
  }

  return { startMs: s, endMs: e, durationMs: Math.max(1, e - s) };
}

/** Format milliseconds as m:ss for range labels. */
export function formatExportClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

/** Parse "m:ss", "mm:ss.d", or raw seconds like "43" into milliseconds. */
export function parseExportClockInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.includes(":")) {
    const parts = trimmed.split(":");
    if (parts.length !== 2) return null;
    const mins = Number(parts[0]);
    const secs = Number(parts[1]);
    if (!Number.isFinite(mins) || !Number.isFinite(secs) || mins < 0 || secs < 0 || secs >= 60) {
      return null;
    }
    return Math.round((mins * 60 + secs) * 1000);
  }
  const secsOnly = Number(trimmed);
  if (!Number.isFinite(secsOnly) || secsOnly < 0) return null;
  return Math.round(secsOnly * 1000);
}

/** Safe filename builder that always enforces the real container extension. */
export function sanitizeExportFileName(base: string, extension: "mp4" | "webm"): string {
  const cleaned = base
    .replace(/\.[^.]+$/, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `${cleaned || "framevault-edit"}.${extension}`;
}

/** Clean track display label (strips extensions, download noise, brackets, and underscores). */
export function formatCornerTrackLabel(raw?: string | null): string {
  if (!raw) return "FrameVault Reel";
  const cleaned = raw
    .replace(/\.[^.]+$/, "")
    .replace(/[\[(][^\]\)]*(?:vidssave|y2mate|official|lyric|audio|video|hd|4k|mp3|m4a)[^\]\)]*[\])]/gi, " ")
    .replace(/[_-]+/g, " ")
    .replace(/\b(?:vidssave(?:\.com)?|y2mate(?:\.[a-z]+)?|official\s*(?:music\s*)?(?:video|audio)|lyric\s*video)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned ? cleaned.slice(0, 32) : "FrameVault Reel";
}

/**
 * Refined editorial font size baseline (~0.045 to 0.085 of frame height),
 * capped cleanly for 9:16 portrait so headings stay crisp and balanced.
 */
export function computeEditorialFontSizePx(
  widthPx: number,
  heightPx: number,
  rawScale?: number,
  role?: string,
  isDropFlash = false
): number {
  const isDrop = role === "drop" || role === "hook" || role === "headline";
  const defaultRatio = isDrop ? 0.072 : 0.054;
  let ratio = Number.isFinite(rawScale) && (rawScale as number) > 0 ? (rawScale as number) : defaultRatio;

  // Compress raw template scales (0.02..0.25) smoothly into editorial 0.045..0.085 range
  if (ratio > 0.085 || ratio < 0.045) {
    const normalized = Math.max(0, Math.min(1, (ratio - 0.03) / 0.17));
    ratio = 0.045 + normalized * 0.04;
  }

  const heightBased = heightPx * ratio;
  const isPortrait = heightPx > widthPx * 1.15;
  const basePortraitCap = isPortrait ? Math.min(widthPx * 0.105, heightPx * 0.068) : heightPx * 0.085;
  const portraitCap = isDropFlash ? basePortraitCap * 1.15 : basePortraitCap;
  return Math.max(14, Math.round(Math.min(heightBased, portraitCap)));
}

/** Refined editorial font weight (500/600 instead of heavy ultra-bold). */
export function computeEditorialFontWeight(rawWeight?: number, role?: string): 500 | 600 {
  if (role === "drop" || role === "hook" || role === "headline") return 600;
  if (Number.isFinite(rawWeight) && (rawWeight as number) >= 700) return 600;
  return 500;
}

/**
 * Space-only word wrapper. Never splits inside a word, and rebalances 2-line wraps
 * when the second line would be a single short orphan word (<= 4 chars).
 */
export function wrapTextLines(
  text: string,
  maxWidthPx: number,
  measureWidth: (segment: string) => number,
  maxLines = 8
): string[] {
  const limitWidth = Math.max(16, maxWidthPx);
  const paragraphs = text.replace(/\r\n/g, "\n").split("\n");
  const lines: string[] = [];

  for (const paragraph of paragraphs) {
    const trimmed = paragraph.trim();
    if (!trimmed) continue;

    const words = trimmed.split(/\s+/);
    let current = "";

    for (const word of words) {
      if (!current) {
        current = word;
        continue;
      }

      const candidate = `${current} ${word}`;
      if (measureWidth(candidate) <= limitWidth) {
        current = candidate;
      } else {
        lines.push(current);
        current = word;
        if (lines.length >= maxLines) break;
      }
    }

    if (current && lines.length < maxLines) {
      lines.push(current);
    }
    if (lines.length >= maxLines) break;
  }

  // Rebalance single-paragraph 2-line wraps that leave a 1-word orphan (<= 4 chars)
  if (lines.length === 2 && !text.includes("\n")) {
    const line2Words = lines[1].trim().split(/\s+/).filter(Boolean);
    if (line2Words.length === 1 && lines[1].trim().length <= 4) {
      const allWords = text.trim().split(/\s+/).filter(Boolean);
      if (allWords.length >= 3) {
        let bestSplit: [string, string] | null = null;
        let bestScore = Infinity;
        for (let k = 1; k < allWords.length; k++) {
          const leftWords = allWords.slice(0, k);
          const rightWords = allWords.slice(k);
          if (allWords.length >= 4 && rightWords.length < 2) continue;
          const left = leftWords.join(" ");
          const right = rightWords.join(" ");
          const wLeft = measureWidth(left);
          const wRight = measureWidth(right);
          if (wLeft > limitWidth || wRight > limitWidth) continue;
          const leftOrphanPenalty = leftWords.length === 1 && left.length <= 2 ? limitWidth * 0.25 : 0;
          const score = Math.abs(wLeft - wRight) + leftOrphanPenalty;
          if (score < bestScore) {
            bestScore = score;
            bestSplit = [left, right];
          }
        }
        if (bestSplit) {
          return bestSplit;
        }
      }
    }
  }

  return lines.length > 0 ? lines : [""];
}

/**
 * Word-wrap strictly on spaces and iteratively shrink fontSize down until
 * the longest single word fits on one line inside maxWidthPx (and lines stay <= maxLines).
 * Never splits any word mid-character.
 */
export function wrapTextToFit(options: WrapTextToFitOptions): WrappedTextResult {
  const {
    text,
    maxWidthPx,
    initialFontSizePx,
    minFontSizePx = 12,
    maxLines = 6,
    measureWidthAtSize,
  } = options;

  const limitWidth = Math.max(24, maxWidthPx);
  const safeMin = Math.max(8, Math.round(minFontSizePx));
  let fontSize = Math.max(safeMin, Math.round(initialFontSizePx));

  const paragraphs = text.replace(/\r\n/g, "\n").split("\n");
  const allWords = paragraphs
    .flatMap((p) => p.trim().split(/\s+/))
    .filter((w) => w.length > 0);

  if (allWords.length === 0) {
    return { lines: [""], fontSizePx: fontSize };
  }

  // 1. Guarantee the longest single word fits on a single line without breaking mid-word.
  let longestWord = allWords[0];
  for (let i = 1; i < allWords.length; i++) {
    if (allWords[i].length > longestWord.length) longestWord = allWords[i];
  }

  while (fontSize > safeMin) {
    let anyOverflow = false;
    for (const word of allWords) {
      if (measureWidthAtSize(word, fontSize) > limitWidth) {
        anyOverflow = true;
        break;
      }
    }
    if (!anyOverflow) break;
    fontSize -= 1;
  }

  // 2. Wrap strictly on spaces and gently shrink further if total wrapped lines exceed maxLines.
  const wrapAt = (size: number): string[] =>
    wrapTextLines(text, limitWidth, (seg) => measureWidthAtSize(seg, size), 99);

  let lines = wrapAt(fontSize);
  while (lines.length > maxLines && fontSize > safeMin) {
    fontSize -= 1;
    lines = wrapAt(fontSize);
  }

  // Respect maxLines without dropping words silently when already at minFontSize
  if (lines.length > maxLines) {
    lines = [...lines.slice(0, maxLines - 1), lines.slice(maxLines - 1).join(" ")];
  }

  return { lines, fontSizePx: fontSize };
}

/** Smooth fade-in (350ms easeOut) and clean fade-out (300ms). */
export function computeTextFadeOpacity(playheadMs: number, startMs: number, endMs: number): number {
  const dur = Math.max(1, endMs - startMs);
  const fadeInMs = Math.min(TEXT_FADE_IN_MS, dur * 0.45);
  const fadeOutMs = Math.min(TEXT_FADE_OUT_MS, dur * 0.4);
  const fromStart = playheadMs - startMs;
  const fromEnd = endMs - playheadMs;

  if (fromStart < 0 || fromEnd < 0) return 0;

  let alpha = 1;
  if (fadeInMs > 0 && fromStart < fadeInMs) {
    const p = fromStart / fadeInMs;
    alpha = Math.min(alpha, 1 - Math.pow(1 - p, 3));
  }
  if (fadeOutMs > 0 && fromEnd < fadeOutMs) {
    const p = fromEnd / fadeOutMs;
    alpha = Math.min(alpha, 1 - Math.pow(1 - p, 2));
  }
  return Math.max(0, Math.min(1, alpha));
}

/** Smooth editorial text entrance/exit motion (fade, 12-18px upward settle, 0.97 -> 1.0 scale breathe). */
export function computeTextMotion(
  playheadMs: number,
  startMs: number,
  endMs: number,
  beatPulse: number,
  floatDistancePx = 16
): TextMotionState {
  const dur = Math.max(1, endMs - startMs);
  const fadeInMs = Math.min(TEXT_FADE_IN_MS, dur * 0.45);
  const fromStart = Math.max(0, playheadMs - startMs);
  const enterP = fadeInMs > 0 ? Math.min(1, fromStart / fadeInMs) : 1;
  const easeOut = 1 - Math.pow(1 - enterP, 3);
  const opacity = computeTextFadeOpacity(playheadMs, startMs, endMs);

  const settleScale = 0.97 + easeOut * 0.03;
  const beatLift = beatPulse * 0.018;

  return {
    opacity,
    translateYPx: (1 - easeOut) * floatDistancePx,
    scale: settleScale + beatLift,
  };
}

export function computeBeatPulse(playheadMs: number, beatMarkersMs: number[]): number {
  if (beatMarkersMs.length === 0) return 0;
  let best = 0;
  for (let i = 0; i < beatMarkersMs.length; i++) {
    const dt = playheadMs - beatMarkersMs[i];
    if (dt >= 0 && dt <= 360) {
      const pulse = Math.exp(-dt / 140);
      if (pulse > best) best = pulse;
    }
  }
  return best;
}

/** Returns expanding ring progress (0..1) on the most recent beat within 620ms, or null. */
export function computeBeatRing(playheadMs: number, beatMarkersMs: number[]): number | null {
  if (beatMarkersMs.length === 0) return null;
  let bestDt = Infinity;
  for (let i = 0; i < beatMarkersMs.length; i++) {
    const dt = playheadMs - beatMarkersMs[i];
    if (dt >= 0 && dt <= 620 && dt < bestDt) {
      bestDt = dt;
    }
  }
  if (!Number.isFinite(bestDt)) return null;
  return bestDt / 620;
}

// =============================================================================
// STEP 3: Mixed-font word layout, bold kinetic motion, and 3-layer parallax
// =============================================================================

export const KINETIC_ENTRY_MS = 650;
export const KINETIC_EXIT_MS = 380;
export const KINETIC_BEAT_POP_DECAY_MS = 180;
export const KINETIC_BEAT_POP_AMOUNT = 0.055;
export const KINETIC_TRACKING_MAX_PX = 3.5;

export const PARALLAX_BG_MULTIPLIER = 1.0;
export const PARALLAX_ATMOSPHERE_MULTIPLIER = 1.9;
export const PARALLAX_TEXT_MULTIPLIER = -0.45;

export interface StyledWordInput {
  text: string;
  fontSpec: string;
  isItalic?: boolean;
  isAccent?: boolean;
  colorHex?: string;
}

export interface LaidOutStyledWord extends StyledWordInput {
  widthPx: number;
  spaceAfterPx: number;
  italicBufferPx: number;
  gapAfterPx: number;
  x: number;
  centerX: number;
}

export interface StyledWordLineLayout {
  words: LaidOutStyledWord[];
  totalWidthPx: number;
}

/**
 * Explicitly measures every word with its active fontSpec and enforces real space widths
 * plus a trailing buffer after italic glyphs so mixed-font phrases ("It is over now")
 * never collide or touch.
 */
export function layoutStyledWords(options: {
  words: StyledWordInput[];
  fontSizePx: number;
  extraTrackingPx?: number;
  align?: "center" | "left";
  measureWord: (word: string, fontSpec: string) => number;
  measureSpace: (fontSpec: string) => number;
}): StyledWordLineLayout {
  const { words, fontSizePx, extraTrackingPx = 0, align = "center", measureWord, measureSpace } = options;
  if (words.length === 0) return { words: [], totalWidthPx: 0 };

  const minSpacePx = fontSizePx * 0.28;
  const italicPadBasePx = fontSizePx * 0.08;
  const trackingGap = Math.max(0, extraTrackingPx) * 0.5;

  const measured = words.map((w, idx) => {
    const widthPx = Math.max(0, measureWord(w.text, w.fontSpec));
    const isLast = idx === words.length - 1;
    const rawSpace = isLast ? 0 : Math.max(0, measureSpace(w.fontSpec));
    const spaceAfterPx = isLast ? 0 : Math.max(rawSpace, minSpacePx) + trackingGap;
    const italicBufferPx = !isLast && w.isItalic ? italicPadBasePx : 0;
    const gapAfterPx = spaceAfterPx + italicBufferPx;
    return { ...w, widthPx, spaceAfterPx, italicBufferPx, gapAfterPx };
  });

  const totalWidthPx = measured.reduce((sum, w) => sum + w.widthPx + w.gapAfterPx, 0);
  let cursorX = align === "left" ? 0 : -totalWidthPx / 2;
  const positioned: LaidOutStyledWord[] = measured.map((w) => {
    const x = cursorX;
    const centerX = x + w.widthPx / 2;
    cursorX += w.widthPx + w.gapAfterPx;
    return { ...w, x, centerX };
  });

  return { words: positioned, totalWidthPx };
}

/** Crisp beat-reactive pop (1.0 -> 0.0) decaying rapidly over 180ms on every beat marker. */
export function computeCrispBeatPop(playheadMs: number, beatMarkersMs: number[]): number {
  if (beatMarkersMs.length === 0) return 0;
  let best = 0;
  for (let i = 0; i < beatMarkersMs.length; i++) {
    const dt = playheadMs - beatMarkersMs[i];
    if (dt >= 0 && dt <= KINETIC_BEAT_POP_DECAY_MS) {
      const p = 1 - dt / KINETIC_BEAT_POP_DECAY_MS;
      const pop = p * p;
      if (pop > best) best = pop;
    }
  }
  return best;
}

export interface KineticTextMotionState {
  opacity: number;
  translateYPx: number;
  swayXPx: number;
  swayYPx: number;
  scale: number;
  beatScale: number;
  trackingSpreadPx: number;
  blurPx: number;
  elapsedMs: number;
  durationMs: number;
}

/**
 * Unmistakable kinetic typography motion for every active text clip,
 * parameterized cleanly by the active bundle's motionCurve & transition style.
 */
export function computeKineticTextMotion(
  playheadMs: number,
  startMs: number,
  endMs: number,
  beatMarkersMs: number[] = [],
  motionCurve: BundleMotionCurve = "editorial-ease",
  transition: BundleTransitionStyle = "soft-dissolve"
): KineticTextMotionState {
  const durationMs = Math.max(200, endMs - startMs);
  const elapsedMs = Math.max(0, Math.min(durationMs, playheadMs - startMs));
  const remainingMs = Math.max(0, endMs - playheadMs);

  const baseEntry =
    transition === "hard-cut-flash"
      ? 140
      : transition === "typewriter-snap"
        ? 220
        : transition === "mask-slide"
          ? 380
          : KINETIC_ENTRY_MS;
  const entryWindow = Math.min(baseEntry, durationMs * 0.45);
  const exitWindow = Math.min(KINETIC_EXIT_MS, durationMs * 0.35);

  const enterP = entryWindow > 0 ? Math.max(0, Math.min(1, elapsedMs / entryWindow)) : 1;
  let enterEase = 1 - Math.pow(1 - enterP, 3);
  let springOvershoot = 0;

  if (motionCurve === "snappy-spring") {
    const t = enterP;
    const damped = 1 - Math.exp(-7 * t) * Math.cos(t * Math.PI * 2.2);
    enterEase = Math.max(0, Math.min(1.06, damped));
    springOvershoot = (1 - Math.min(1, t)) * Math.sin(t * Math.PI * 2) * 0.04;
  } else if (motionCurve === "linear-type") {
    enterEase = Math.min(1, enterP * 1.35);
  }

  // Exit curve (ease-in quadratic fade + drift)
  const exitActive = exitWindow > 0 && remainingMs < exitWindow;
  const exitProgress = exitActive ? 1 - Math.max(0, remainingMs / exitWindow) : 0;
  const exitFade = 1 - exitProgress * exitProgress;

  const opacity = Math.max(0, Math.min(1, Math.min(1, enterEase) * exitFade));
  const entryDistance =
    transition === "hard-cut-flash" ? 12 : motionCurve === "linear-type" ? 10 : 26;
  const entryTranslateY = (1 - enterEase) * entryDistance;
  const exitTranslateY = -exitProgress * (motionCurve === "linear-type" ? 8 : 18);
  const entryScale =
    transition === "hard-cut-flash"
      ? 1.14 - Math.min(1, enterEase) * 0.14 + springOvershoot
      : motionCurve === "linear-type"
        ? 1.0
        : 1.12 - Math.min(1, enterEase) * 0.12 + springOvershoot;
  const blurPx =
    motionCurve === "linear-type" || transition === "hard-cut-flash"
      ? 0
      : (1 - Math.min(1, enterEase)) * 2.8;

  // Continuous living hold motion so text never looks frozen
  const holdNorm = Math.max(0, Math.min(1, elapsedMs / durationMs));
  const swayAmp = motionCurve === "linear-type" ? 0 : motionCurve === "snappy-spring" ? 3.2 : 5.2;
  const swayYPx = swayAmp > 0 ? Math.sin((elapsedMs / 820) * Math.PI * 0.5) * swayAmp : 0;
  const swayXPx = swayAmp > 0 ? Math.sin((elapsedMs / 1350) * Math.PI * 0.5) * (swayAmp * 0.45) : 0;
  const trackingSpreadPx =
    motionCurve === "linear-type" ? 0 : holdNorm * KINETIC_TRACKING_MAX_PX;

  const beatPop = computeCrispBeatPop(playheadMs, beatMarkersMs);
  const beatBoost =
    motionCurve === "snappy-spring"
      ? KINETIC_BEAT_POP_AMOUNT * 1.25
      : motionCurve === "linear-type"
        ? KINETIC_BEAT_POP_AMOUNT * 0.45
        : KINETIC_BEAT_POP_AMOUNT;
  const beatScale = 1 + beatPop * beatBoost;

  return {
    opacity,
    translateYPx: entryTranslateY + swayYPx + exitTranslateY,
    swayXPx,
    swayYPx,
    scale: entryScale * beatScale,
    beatScale,
    trackingSpreadPx,
    blurPx,
    elapsedMs,
    durationMs,
  };
}

/** Staggered per-word entrance state during the entry window of a text clip. */
export function computeWordEntryState(
  elapsedMs: number,
  wordIndex: number,
  totalWords: number,
  clipDurationMs: number,
  motionCurve: BundleMotionCurve = "editorial-ease",
  transition: BundleTransitionStyle = "soft-dissolve"
): { opacity: number; translateYPx: number; scale: number; blurPx: number } {
  const safeTotal = Math.max(1, totalWords);
  const maxEntry =
    transition === "hard-cut-flash"
      ? 180
      : transition === "typewriter-snap"
        ? 260
        : transition === "mask-slide"
          ? 420
          : KINETIC_ENTRY_MS;
  const entryWindow = Math.min(maxEntry, Math.max(180, clipDurationMs * 0.45));
  const perWordDur = Math.min(320, Math.max(130, entryWindow * 0.58));
  const maxStaggerSpan = Math.max(0, entryWindow - perWordDur);
  const staggerMs = safeTotal > 1 ? maxStaggerSpan / (safeTotal - 1) : 0;
  const start = wordIndex * staggerMs;
  const p = Math.max(0, Math.min(1, (elapsedMs - start) / perWordDur));
  let easeOut = p === 0 ? 0 : 1 - Math.pow(1 - p, 3);
  if (motionCurve === "snappy-spring" && p > 0) {
    easeOut = Math.max(0, Math.min(1.05, 1 - Math.exp(-7 * p) * Math.cos(p * Math.PI * 2)));
  } else if (motionCurve === "linear-type") {
    easeOut = p;
  }
  const travel = motionCurve === "linear-type" ? 10 : transition === "hard-cut-flash" ? 14 : 24;
  return {
    opacity: Math.max(0, Math.min(1, easeOut)),
    translateYPx: (1 - easeOut) * travel,
    scale: motionCurve === "linear-type" ? 1 : 1.1 - Math.min(1, easeOut) * 0.1,
    blurPx: motionCurve === "linear-type" ? 0 : (1 - Math.min(1, easeOut)) * 2.5,
  };
}

export interface ParallaxLayerVector {
  xPx: number;
  yPx: number;
}

export interface ThreeLayerParallaxState {
  bg: {
    xPx: number;
    yPx: number;
    scale: number;
    txRatio: number;
    tyRatio: number;
  };
  atmosphere: ParallaxLayerVector;
  text: ParallaxLayerVector;
}

/**
 * Shared 3-layer parallax drift vector alternating direction every cut:
 * - Layer 1 (Background B-roll): 1.0x (±28px X, ±16px Y @ 720x1280), scale 1.06 -> 1.20 + beat micro-zoom (+0.025)
 * - Layer 2 (Midground Atmosphere - bokeh/grain/light leak): 1.9x drift of Layer 1
 * - Layer 3 (Typography): -0.45x counter-drift opposite Layer 1 (clamped inside safe margins)
 */
export function computeParallaxLayers(params: {
  clip: TimelineClip | undefined;
  playheadMs: number;
  beatPulse: number;
  clipIndex: number;
  widthPx: number;
  heightPx: number;
}): ThreeLayerParallaxState {
  const { clip, playheadMs, beatPulse, clipIndex, widthPx, heightPx } = params;
  const startMs = clip?.startMs ?? 0;
  const endMs = clip?.endMs ?? startMs + 3_000;
  const dur = Math.max(250, endMs - startMs);
  const p = Math.max(0, Math.min(1, (playheadMs - startMs) / dur));
  const ease = 0.5 - 0.5 * Math.cos(p * Math.PI); // smooth 0 -> 1

  const rawIndex =
    typeof clip?.params.subCutIndex === "number" && Number.isFinite(clip.params.subCutIndex)
      ? Math.round(clip.params.subCutIndex)
      : clipIndex;
  const mode = Math.abs(rawIndex) % 4;
  // Alternate direction cleanly across consecutive cuts
  const dirX = mode === 0 || mode === 3 ? 1 : -1;
  const dirY = mode === 0 || mode === 2 ? -1 : 1;
  const zoomIn = mode % 2 === 0;

  // Scale pan distances relative to a 720x1280 reference so Preview & Export match
  const scaleX = widthPx / 720;
  const scaleY = heightPx / 1280;
  const maxBgPanX = 28 * scaleX;
  const maxBgPanY = 16 * scaleY;

  const driftNorm = (ease - 0.5) * 2; // -1 -> +1
  const bgXPx = driftNorm * maxBgPanX * dirX * PARALLAX_BG_MULTIPLIER;
  const bgYPx = driftNorm * maxBgPanY * dirY * PARALLAX_BG_MULTIPLIER;
  const txRatio = widthPx > 0 ? bgXPx / widthPx : 0;
  const tyRatio = heightPx > 0 ? bgYPx / heightPx : 0;

  const baseScale = zoomIn ? 1.06 + ease * 0.14 : 1.2 - ease * 0.14;
  const minSafeScale = 1 + Math.max(Math.abs(txRatio), Math.abs(tyRatio)) * 2.15;
  const beatZoom = Math.max(0, beatPulse) * 0.025;
  const bgScale = Math.max(minSafeScale, baseScale) + beatZoom;

  const atmoXPx = bgXPx * PARALLAX_ATMOSPHERE_MULTIPLIER;
  const atmoYPx = bgYPx * PARALLAX_ATMOSPHERE_MULTIPLIER;

  const maxTextSafeX = widthPx * 0.045;
  const maxTextSafeY = heightPx * 0.03;
  const textXPx = Math.max(-maxTextSafeX, Math.min(maxTextSafeX, bgXPx * PARALLAX_TEXT_MULTIPLIER));
  const textYPx = Math.max(-maxTextSafeY, Math.min(maxTextSafeY, bgYPx * PARALLAX_TEXT_MULTIPLIER));

  return {
    bg: {
      xPx: bgXPx,
      yPx: bgYPx,
      scale: bgScale,
      txRatio,
      tyRatio,
    },
    atmosphere: {
      xPx: atmoXPx,
      yPx: atmoYPx,
    },
    text: {
      xPx: textXPx,
      yPx: textYPx,
    },
  };
}

function parseHexRgb(hex: string): [number, number, number] | null {
  const clean = hex.replace("#", "").trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function luminance(rgb: [number, number, number]): number {
  return (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
}

function liftColorHex(hex: string, minLum: number, fallbackHex: string): string {
  const rgb = parseHexRgb(hex);
  if (!rgb) return fallbackHex;
  const lum = luminance(rgb);
  if (lum >= minLum) return `#${hex.replace("#", "").trim().toUpperCase()}`;
  const boost = Math.min(0.62, (minLum - lum) * 1.45);
  const r = Math.round(rgb[0] + (255 - rgb[0]) * boost);
  const g = Math.round(rgb[1] + (245 - rgb[1]) * boost * 0.92);
  const b = Math.round(rgb[2] + (225 - rgb[2]) * boost * 0.85);
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
}

/**
 * Ensure the ambient palette has visible luminous depth so near-black palettes
 * never produce dead empty charcoal frames.
 */
export function resolveAmbientPalette(paletteHex?: string[]): [string, string, string] {
  const raw = (paletteHex ?? []).filter((h) => Boolean(parseHexRgb(h)));
  if (raw.length === 0) {
    return ["#1E2D3D", "#334155", "#E5A93C"];
  }
  const c0 = liftColorHex(raw[0], 0.18, "#1E2D3D");
  const c1 = liftColorHex(raw[1] ?? raw[0], 0.28, "#334155");
  const c2 = liftColorHex(raw[2] ?? raw[1] ?? raw[0], 0.45, "#E5A93C");
  return [c0, c1, c2];
}

function hexToRgba(hex: string, alpha: number): string {
  const rgb = parseHexRgb(hex);
  if (!rgb) return `rgba(229,169,60,${alpha})`;
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})`;
}

export function lerpHexColor(hexA: string, hexB: string, t: number): string {
  const k = Math.max(0, Math.min(1, t));
  const a = parseHexRgb(hexA) ?? [11, 13, 18];
  const b = parseHexRgb(hexB) ?? [244, 239, 230];
  const r = Math.round(a[0] + (b[0] - a[0]) * k);
  const g = Math.round(a[1] + (b[1] - a[1]) * k);
  const bl = Math.round(a[2] + (b[2] - a[2]) * k);
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${bl.toString(16).padStart(2, "0")}`;
}

export interface ResolvedKineticDesign {
  bgStyle: BundleBgStyle;
  showGrid: boolean;
  showCornerMarks: boolean;
  transition: BundleTransitionStyle;
  motionCurve: BundleMotionCurve;
  groundHex: string;
  secondaryWashHex: string;
}

/**
 * Resolves the active bundle's design system coordinates directly from timeline clips,
 * defaulting non-tech presets safely to showGrid: false & showCornerMarks: false.
 */
export function resolveKineticDesignFromClips(params: {
  activeTextClip?: TimelineClip;
  activeFxClip?: TimelineClip;
  presetId?: TypographyPresetId;
  ambientColors: [string, string, string];
}): ResolvedKineticDesign {
  const { activeTextClip, activeFxClip, presetId, ambientColors } = params;
  const pTxt = activeTextClip?.params ?? {};
  const pFx = activeFxClip?.params ?? {};
  const isTechPreset = presetId === "dark-ui-code" || presetId === "win95-bitmap";

  const rawBg = pTxt.designBgStyle ?? pFx.designBgStyle;
  const bgStyle: BundleBgStyle =
    rawBg === "organic-wash" ||
    rawBg === "editorial-grain" ||
    rawBg === "brutalist-sweep" ||
    rawBg === "terminal-matrix"
      ? rawBg
      : isTechPreset
        ? "terminal-matrix"
        : "organic-wash";

  const rawGrid = pTxt.designShowGrid ?? pFx.designShowGrid;
  const showGrid = typeof rawGrid === "boolean" ? rawGrid : isTechPreset;

  const rawMarks = pTxt.designShowCornerMarks ?? pFx.designShowCornerMarks;
  const showCornerMarks = typeof rawMarks === "boolean" ? rawMarks : isTechPreset;

  const rawTrn = pTxt.designTransition ?? pFx.designTransition;
  const transition: BundleTransitionStyle =
    rawTrn === "mask-slide" ||
    rawTrn === "hard-cut-flash" ||
    rawTrn === "soft-dissolve" ||
    rawTrn === "typewriter-snap"
      ? rawTrn
      : isTechPreset
        ? "typewriter-snap"
        : "soft-dissolve";

  const rawCurve = pTxt.designMotionCurve ?? pFx.designMotionCurve;
  const motionCurve: BundleMotionCurve =
    rawCurve === "editorial-ease" || rawCurve === "snappy-spring" || rawCurve === "linear-type"
      ? rawCurve
      : isTechPreset
        ? "linear-type"
        : "editorial-ease";

  const rawGround = pTxt.designGroundHex ?? pFx.designGroundHex;
  const groundHex =
    typeof rawGround === "string" && /^#([0-9a-f]{6})$/i.test(rawGround.trim())
      ? rawGround.trim()
      : "#0B0D10";

  const rawWash = pTxt.designSecondaryWashHex ?? pFx.designSecondaryWashHex;
  const secondaryWashHex =
    typeof rawWash === "string" && /^#([0-9a-f]{6})$/i.test(rawWash.trim())
      ? rawWash.trim()
      : ambientColors[1];

  return {
    bgStyle,
    showGrid,
    showCornerMarks,
    transition,
    motionCurve,
    groundHex,
    secondaryWashHex,
  };
}

const radialGlowSpriteCache = new Map<string, HTMLCanvasElement>();
function getRadialGlowSprite(primaryHex: string, secondaryHex?: string): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  const key = `${primaryHex.toUpperCase()}_${(secondaryHex ?? "").toUpperCase()}`;
  const cached = radialGlowSpriteCache.get(key);
  if (cached) return cached;
  if (radialGlowSpriteCache.size > 48) radialGlowSpriteCache.clear();

  const size = 256;
  const sprite = document.createElement("canvas");
  sprite.width = size;
  sprite.height = size;
  const sctx = sprite.getContext("2d");
  if (!sctx) return null;

  const r = size / 2;
  const grad = sctx.createRadialGradient(r, r, 0, r, r, r);
  grad.addColorStop(0, hexToRgba(primaryHex, 1));
  if (secondaryHex) {
    grad.addColorStop(0.5, hexToRgba(secondaryHex, 0.45));
  }
  grad.addColorStop(1, "rgba(0,0,0,0)");
  sctx.fillStyle = grad;
  sctx.fillRect(0, 0, size, size);
  radialGlowSpriteCache.set(key, sprite);
  return sprite;
}

const grainPatternCache = new WeakMap<
  CanvasRenderingContext2D,
  WeakMap<HTMLCanvasElement, CanvasPattern>
>();
function getCachedGrainPattern(
  ctx: CanvasRenderingContext2D,
  grainTile: HTMLCanvasElement
): CanvasPattern | null {
  let byTile = grainPatternCache.get(ctx);
  if (!byTile) {
    byTile = new WeakMap();
    grainPatternCache.set(ctx, byTile);
  }
  let pattern = byTile.get(grainTile);
  if (!pattern) {
    const created = ctx.createPattern(grainTile, "repeat");
    if (!created) return null;
    byTile.set(grainTile, created);
    pattern = created;
  }
  return pattern;
}

function drawGlowSprite(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  alpha: number,
  primaryHex: string,
  secondaryHex?: string
): void {
  if (alpha <= 0.005 || radius <= 0) return;
  const sprite = getRadialGlowSprite(primaryHex, secondaryHex);
  if (sprite) {
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.drawImage(sprite, cx - radius, cy - radius, radius * 2, radius * 2);
    ctx.restore();
    return;
  }
  const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
  grad.addColorStop(0, hexToRgba(primaryHex, alpha));
  if (secondaryHex) {
    grad.addColorStop(0.5, hexToRgba(secondaryHex, alpha * 0.45));
  }
  grad.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
}

export interface KineticPolarityColors {
  bgHex: string;
  glowPrimaryHex: string;
  glowSecondaryHex: string;
  fgHex: string;
  accentHex: string;
  gridAlpha: number;
  inverted: boolean;
  flashStrength: number;
}

/**
 * Resolves base Pure Kinetic canvas colors from the active preset & ambient palette,
 * inverting background <-> foreground cleanly during 150ms drop-flash hits.
 */
export function resolvePureKineticPolarityColors(params: {
  baseFillHex: string;
  baseAccentHex: string;
  ambientColors: [string, string, string];
  flashStrength: number;
  groundHex?: string;
  secondaryWashHex?: string;
}): KineticPolarityColors {
  const {
    baseFillHex,
    baseAccentHex,
    ambientColors,
    flashStrength,
    groundHex,
    secondaryWashHex,
  } = params;
  const cleanGround =
    groundHex && /^#([0-9a-f]{6})$/i.test(groundHex.trim()) ? groundHex.trim() : "#0A0C10";
  const darkBase = lerpHexColor(cleanGround, ambientColors[0], 0.16);
  const safeLightFg = /^#([0-9a-f]{6})$/i.test(baseFillHex.trim()) ? baseFillHex : "#F4EFE6";
  const safeAccent = /^#([0-9a-f]{6})$/i.test(baseAccentHex.trim()) ? baseAccentHex : ambientColors[2];
  const washHex =
    secondaryWashHex && /^#([0-9a-f]{6})$/i.test(secondaryWashHex.trim())
      ? secondaryWashHex.trim()
      : ambientColors[1];
  const flashLightSurface = lerpHexColor("#F5F1E8", safeLightFg, 0.35);
  const flashDarkInk = lerpHexColor("#090B10", ambientColors[0], 0.14);

  return {
    bgHex: lerpHexColor(darkBase, flashLightSurface, flashStrength),
    glowPrimaryHex: lerpHexColor(safeAccent, flashDarkInk, flashStrength * 0.55),
    glowSecondaryHex: lerpHexColor(washHex, safeAccent, flashStrength * 0.45),
    fgHex: lerpHexColor(safeLightFg, flashDarkInk, flashStrength),
    accentHex: lerpHexColor(safeAccent, flashDarkInk, flashStrength * 0.72),
    gridAlpha: 0.065 + flashStrength * 0.045,
    inverted: flashStrength > 0.08,
    flashStrength,
  };
}

export function resolveKineticClipInfo(
  clip: TimelineClip,
  clipIndex: number,
  totalClips: number
): {
  composition: KineticComposition;
  index: number;
  total: number;
  accentWordIndex: number;
  isDropFlash: boolean;
  isEndTag: boolean;
} {
  const rawComp =
    clip.kineticMeta?.composition ??
    (typeof clip.params.kineticComposition === "string"
      ? (clip.params.kineticComposition as KineticComposition)
      : undefined);
  const composition: KineticComposition =
    rawComp && KINETIC_COMPOSITIONS.includes(rawComp)
      ? rawComp
      : KINETIC_COMPOSITIONS[Math.abs(clipIndex) % KINETIC_COMPOSITIONS.length];
  const index =
    typeof clip.kineticMeta?.index === "number"
      ? clip.kineticMeta.index
      : typeof clip.params.kineticIndex === "number"
        ? clip.params.kineticIndex
        : clipIndex;
  const total =
    typeof clip.kineticMeta?.total === "number"
      ? clip.kineticMeta.total
      : typeof clip.params.kineticTotal === "number"
        ? clip.params.kineticTotal
        : Math.max(1, totalClips);
  const accentWordIndex =
    typeof clip.kineticMeta?.accentWordIndex === "number"
      ? clip.kineticMeta.accentWordIndex
      : typeof clip.params.kineticAccentWordIndex === "number"
        ? clip.params.kineticAccentWordIndex
        : 0;
  const isDropFlash = Boolean(
    clip.kineticMeta?.isDropFlash ?? clip.params.kineticDropFlash === true
  );
  const isEndTag = Boolean(
    clip.kineticMeta?.isEndTag ?? clip.params.kineticIsEndTag === true
  );

  return { composition, index, total, accentWordIndex, isDropFlash, isEndTag };
}

/**
 * Shared Pure Kinetic backdrop (Mode 1): uses cached offscreen glow sprites & distinct
 * BundleDesignSystem bgStyle layers (organic-wash, editorial-grain, brutalist-sweep, terminal-matrix)
 * with beat micro-scale (1.00 -> 1.018) and polarity inversion support.
 */
export function drawPureKineticBackdrop(params: {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  playheadMs: number;
  colors: KineticPolarityColors;
  beatPulse: number;
  beatRingProgress: number | null;
  bgStyle?: BundleBgStyle;
}): void {
  const {
    ctx,
    w,
    h,
    playheadMs,
    colors,
    beatPulse,
    beatRingProgress,
    bgStyle = "organic-wash",
  } = params;
  const t = playheadMs / 1000;
  const maxDim = Math.max(w, h);
  const minDim = Math.min(w, h);

  ctx.fillStyle = colors.bgHex;
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  const microScale = 1 + beatPulse * 0.018;
  if (microScale > 1.001) {
    ctx.translate(w * 0.5, h * 0.5);
    ctx.scale(microScale, microScale);
    ctx.translate(-w * 0.5, -h * 0.5);
  }

  if (bgStyle === "brutalist-sweep") {
    // Bold dynamic angular accent sweep + high-contrast spotlight
    const sweepShift = Math.sin(t * 0.55) * 0.14;
    ctx.save();
    ctx.translate(w * 0.5, h * (0.48 + sweepShift));
    ctx.rotate(-0.24 + Math.sin(t * 0.35) * 0.05);
    ctx.fillStyle = hexToRgba(
      colors.glowPrimaryHex,
      colors.inverted ? 0.08 : 0.12 + beatPulse * 0.09
    );
    ctx.fillRect(-maxDim, -h * 0.16, maxDim * 2, h * 0.32);
    ctx.restore();

    const x1 = w * (0.25 + Math.sin(t * 0.42) * 0.22);
    const y1 = h * (0.28 + Math.cos(t * 0.36) * 0.16);
    drawGlowSprite(
      ctx,
      x1,
      y1,
      maxDim * (0.58 + beatPulse * 0.1),
      colors.inverted ? 0.14 : 0.24 + beatPulse * 0.16,
      colors.glowPrimaryHex,
      colors.glowSecondaryHex
    );
  } else if (bgStyle === "editorial-grain") {
    // Clean split-tone atmospheric wash + restrained horizon glow
    drawGlowSprite(
      ctx,
      w * 0.5,
      h * (0.24 + Math.sin(t * 0.22) * 0.08),
      maxDim * 0.68,
      colors.inverted ? 0.1 : 0.16 + beatPulse * 0.1,
      colors.glowSecondaryHex
    );
    drawGlowSprite(
      ctx,
      w * (0.68 + Math.cos(t * 0.2) * 0.14),
      h * 0.78,
      maxDim * 0.54,
      colors.inverted ? 0.08 : 0.14 + beatPulse * 0.08,
      colors.glowPrimaryHex
    );
  } else if (bgStyle === "terminal-matrix") {
    // Tight centered CRT/terminal glow orb
    drawGlowSprite(
      ctx,
      w * 0.5,
      h * (0.48 + Math.sin(t * 0.3) * 0.06),
      maxDim * (0.56 + beatPulse * 0.08),
      colors.inverted ? 0.11 : 0.18 + beatPulse * 0.11,
      colors.glowSecondaryHex,
      colors.glowPrimaryHex
    );
  } else {
    // "organic-wash": lush slow-drifting dual radial blobs
    const x1 = w * (0.28 + Math.sin(t * 0.32) * 0.2);
    const y1 = h * (0.3 + Math.cos(t * 0.27) * 0.18);
    drawGlowSprite(
      ctx,
      x1,
      y1,
      maxDim * (0.64 + beatPulse * 0.1),
      colors.inverted ? 0.14 : 0.22 + beatPulse * 0.14,
      colors.glowPrimaryHex,
      colors.glowSecondaryHex
    );

    const x2 = w * (0.76 + Math.cos(t * 0.23) * 0.16);
    const y2 = h * (0.72 + Math.sin(t * 0.35) * 0.16);
    drawGlowSprite(
      ctx,
      x2,
      y2,
      maxDim * 0.56,
      colors.inverted ? 0.1 : 0.18 + beatPulse * 0.08,
      colors.glowSecondaryHex
    );
  }

  ctx.restore();

  if (
    (bgStyle === "brutalist-sweep" || bgStyle === "terminal-matrix") &&
    beatRingProgress !== null &&
    beatRingProgress >= 0 &&
    beatRingProgress <= 1
  ) {
    const ease = 1 - Math.pow(1 - beatRingProgress, 2.2);
    const radius = minDim * (0.16 + ease * 0.44);
    const alpha = (1 - beatRingProgress) * (colors.inverted ? 0.2 : 0.16);
    ctx.save();
    ctx.strokeStyle = hexToRgba(colors.accentHex, alpha);
    ctx.lineWidth = Math.max(1, minDim * 0.0025);
    ctx.beginPath();
    ctx.arc(w * 0.5, h * 0.5, radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
}

/**
 * Shared Layer 2 Architectural Graphics (1.4x-1.9x parallax):
 * Grid lines and corner "+" crosshairs are strictly gated by `showGrid` / `showCornerMarks`
 * (default false on editorial/music packs; true only on tech/UI packs).
 */
export function drawPureKineticArchitecture(params: {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  playheadMs: number;
  colors: KineticPolarityColors;
  grainTile: HTMLCanvasElement | null;
  grainIntensity: number;
  parallaxX: number;
  parallaxY: number;
  indexStamp?: string | null;
  showGrid?: boolean;
  showCornerMarks?: boolean;
  isEndTag?: boolean;
}): void {
  const {
    ctx,
    w,
    h,
    playheadMs,
    colors,
    grainTile,
    grainIntensity,
    parallaxX,
    parallaxY,
    indexStamp,
    showGrid = false,
    showCornerMarks = false,
    isEndTag = false,
  } = params;

  const t = playheadMs / 1000;
  const lineAlpha = Math.max(0.045, Math.min(0.095, colors.gridAlpha));
  const strokeColor = hexToRgba(colors.fgHex, lineAlpha);
  const markColor = hexToRgba(colors.fgHex, colors.inverted ? 0.4 : 0.28);
  const insetX = Math.round(w * 0.065);
  const insetY = Math.round(h * 0.048);
  const arm = Math.max(4, Math.round(Math.min(w, h) * 0.014));

  ctx.save();
  if (showGrid) {
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = Math.max(1, w / 720);

    const gxShift = ((parallaxX % (w * 0.25)) + w * 0.25) % (w * 0.25);
    const gyShift = ((parallaxY % (h * 0.2)) + h * 0.2) % (h * 0.2);

    for (let i = 1; i <= 3; i++) {
      const x = Math.round(w * (i * 0.25) + gxShift * 0.45) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, h * 0.04);
      ctx.lineTo(x, h * 0.96);
      ctx.stroke();
    }
    for (let j = 1; j <= 4; j++) {
      const y = Math.round(h * (j * 0.2) + gyShift * 0.45) + 0.5;
      ctx.beginPath();
      ctx.moveTo(w * 0.05, y);
      ctx.lineTo(w * 0.95, y);
      ctx.stroke();
    }
  }

  if (showCornerMarks) {
    ctx.strokeStyle = markColor;
    ctx.lineWidth = Math.max(1, Math.round(w / 620));
    const corners: Array<[number, number]> = [
      [insetX, insetY],
      [w - insetX, insetY],
      [insetX, h - insetY - Math.round(h * 0.015)],
      [w - insetX, h - insetY - Math.round(h * 0.015)],
    ];
    for (const [cx, cy] of corners) {
      ctx.beginPath();
      ctx.moveTo(cx - arm, cy);
      ctx.lineTo(cx + arm, cy);
      ctx.moveTo(cx, cy - arm);
      ctx.lineTo(cx, cy + arm);
      ctx.stroke();
    }
  }

  // Crisp corner index stamp ("01 / 08"), omitted on quiet song-title end-tags
  if (indexStamp && !isEndTag) {
    const stampSize = Math.max(9, Math.round(Math.min(w, h) * 0.022));
    ctx.font = `500 ${stampSize}px "IBM Plex Mono", ui-monospace, Menlo, monospace`;
    setCanvasLetterSpacing(ctx, `${(stampSize * 0.12).toFixed(1)}px`);
    ctx.fillStyle = hexToRgba(colors.fgHex, colors.inverted ? 0.68 : 0.52);
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    const rightMargin = showCornerMarks ? insetX + arm * 1.8 : insetX;
    ctx.fillText(indexStamp, w - rightMargin, insetY);
  }
  ctx.restore();

  // Animated tactile film grain via cached CanvasPattern (zero per-frame allocation)
  if (grainTile && grainIntensity > 0.01) {
    const pattern = getCachedGrainPattern(ctx, grainTile);
    if (pattern) {
      ctx.save();
      ctx.globalAlpha = Math.min(0.24, Math.max(0.05, grainIntensity * 0.9));
      const offsetX = (((Math.floor((Math.sin(t * 37) * 0.5 + 0.5) * 64) - Math.round(parallaxX)) % 96) + 96) % 96;
      const offsetY = (((Math.floor((Math.cos(t * 29) * 0.5 + 0.5) * 64) - Math.round(parallaxY)) % 96) + 96) % 96;
      ctx.translate(-offsetX, -offsetY);
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, w + 96, h + 96);
      ctx.restore();
    }
  }
}

/**
 * Shared procedural editorial backdrop renderer used by both TimelinePreview and videoExporter.
 * Uses cached offscreen glow sprites & cached grain pattern for smooth 30fps export.
 */
export function drawProceduralBackdrop(params: {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  playheadMs: number;
  paletteHex?: string[];
  beatPulse: number;
  beatRingProgress: number | null;
  grainTile: HTMLCanvasElement | null;
  grainIntensity: number;
}): void {
  const {
    ctx,
    w,
    h,
    playheadMs,
    paletteHex,
    beatPulse,
    beatRingProgress,
    grainTile,
    grainIntensity,
  } = params;

  const t = playheadMs / 1000;
  const [baseColor, midColor, accentColor] = resolveAmbientPalette(paletteHex);
  const maxDim = Math.max(w, h);
  const minDim = Math.min(w, h);

  ctx.fillStyle = "#10141C";
  ctx.fillRect(0, 0, w, h);

  drawGlowSprite(
    ctx,
    w * (0.28 + Math.sin(t * 0.36) * 0.24),
    h * (0.3 + Math.cos(t * 0.29) * 0.2),
    maxDim * (0.64 + beatPulse * 0.14),
    0.36 + beatPulse * 0.22,
    accentColor,
    midColor
  );

  drawGlowSprite(
    ctx,
    w * (0.74 + Math.cos(t * 0.27) * 0.2),
    h * (0.72 + Math.sin(t * 0.41) * 0.19),
    maxDim * (0.62 + beatPulse * 0.12),
    0.46 + beatPulse * 0.14,
    baseColor,
    accentColor
  );

  drawGlowSprite(
    ctx,
    w * (0.5 + Math.sin(t * 0.19 + 1.4) * 0.3),
    h * (0.52 + Math.cos(t * 0.23 + 0.8) * 0.16),
    maxDim * 0.5,
    0.3 + beatPulse * 0.1,
    midColor
  );

  if (beatPulse > 0.03) {
    drawGlowSprite(ctx, w * 0.5, h * 0.5, maxDim * 0.58, beatPulse * 0.22, accentColor);
  }

  if (beatRingProgress !== null && beatRingProgress >= 0 && beatRingProgress <= 1) {
    const ease = 1 - Math.pow(1 - beatRingProgress, 2.4);
    const ringRadius = minDim * (0.14 + ease * 0.42);
    const ringAlpha = (1 - beatRingProgress) * 0.28;
    ctx.save();
    ctx.strokeStyle = hexToRgba(accentColor, ringAlpha);
    ctx.lineWidth = Math.max(1, minDim * 0.004 * (1 - beatRingProgress * 0.5));
    ctx.beginPath();
    ctx.arc(w * 0.5, h * 0.5, ringRadius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  const paletteCycle = [accentColor, "#F5EFE2", midColor];
  for (let i = 0; i < SHARED_BOKEH_PARTICLES.length; i++) {
    const p = SHARED_BOKEH_PARTICLES[i];
    const py = ((p.seedY - t * p.speedY) % 1 + 1) % 1;
    const px = ((p.seedX + Math.sin(t * 0.45 + p.phase) * p.driftX) % 1 + 1) % 1;
    const cx = px * w;
    const cy = py * h;
    const radius = Math.max(1.2, minDim * p.radiusRatio * (1 + beatPulse * 0.25));
    const col = paletteCycle[p.paletteIndex];
    const alpha = Math.min(0.42, p.alpha + beatPulse * 0.09);
    drawGlowSprite(ctx, cx, cy, radius * 2.2, alpha, col);
  }

  if (grainTile && grainIntensity > 0.01) {
    const pattern = getCachedGrainPattern(ctx, grainTile);
    if (pattern) {
      ctx.save();
      ctx.globalAlpha = Math.min(0.42, Math.max(0.08, grainIntensity * 1.45));
      const offsetX = Math.floor((Math.sin(t * 37) * 0.5 + 0.5) * 64);
      const offsetY = Math.floor((Math.cos(t * 29) * 0.5 + 0.5) * 64);
      ctx.translate(-offsetX, -offsetY);
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, w + 96, h + 96);
      ctx.restore();
    }
  }
}

/**
 * Shared midground Atmosphere Layer (Layer 2) rendered OVER both B-roll photos/videos
 * and procedural backdrops at 1.9x parallax drift using cached sprites & grain patterns.
 */
export function drawAtmosphereOverlay(params: {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  playheadMs: number;
  paletteHex?: string[];
  beatPulse: number;
  grainTile: HTMLCanvasElement | null;
  grainIntensity: number;
  parallaxX?: number;
  parallaxY?: number;
}): void {
  const {
    ctx,
    w,
    h,
    playheadMs,
    paletteHex,
    beatPulse,
    grainTile,
    grainIntensity,
    parallaxX = 0,
    parallaxY = 0,
  } = params;

  const t = playheadMs / 1000;
  const [, midColor, accentColor] = resolveAmbientPalette(paletteHex);
  const maxDim = Math.max(w, h);
  const minDim = Math.min(w, h);

  ctx.save();
  ctx.globalCompositeOperation = "screen";
  const flareX = w * (0.2 + Math.sin(t * 0.28) * 0.14) + parallaxX * 1.15;
  const flareY = h * (0.24 + Math.cos(t * 0.21) * 0.12) + parallaxY * 1.15;
  drawGlowSprite(
    ctx,
    flareX,
    flareY,
    maxDim * (0.48 + beatPulse * 0.1),
    0.19 + beatPulse * 0.1,
    accentColor,
    midColor
  );

  const flare2X = w * (0.86 + Math.cos(t * 0.23) * 0.08) + parallaxX * 0.85;
  const flare2Y = h * (0.78 + Math.sin(t * 0.26) * 0.1) + parallaxY * 0.85;
  drawGlowSprite(ctx, flare2X, flare2Y, maxDim * 0.42, 0.09 + beatPulse * 0.07, "#F5EFE2");
  ctx.restore();

  const paletteCycle = [accentColor, "#F5EFE2", midColor];
  for (let i = 0; i < SHARED_BOKEH_PARTICLES.length; i++) {
    const p = SHARED_BOKEH_PARTICLES[i];
    const depthBoost = 0.72 + (i % 4) * 0.26;
    const rawX = p.seedX + Math.sin(t * 0.45 + p.phase) * p.driftX + (parallaxX * depthBoost) / Math.max(1, w);
    const rawY = p.seedY - t * p.speedY + (parallaxY * depthBoost) / Math.max(1, h);
    const px = ((rawX % 1) + 1) % 1;
    const py = ((rawY % 1) + 1) % 1;
    const cx = px * w;
    const cy = py * h;
    const radius = Math.max(1.6, minDim * p.radiusRatio * (1.15 + beatPulse * 0.3));
    const col = paletteCycle[p.paletteIndex];
    const alpha = Math.min(0.46, p.alpha * 1.15 + beatPulse * 0.1);
    drawGlowSprite(ctx, cx, cy, radius * 2.4, alpha, col);
  }

  if (grainTile && grainIntensity > 0.01) {
    const pattern = getCachedGrainPattern(ctx, grainTile);
    if (pattern) {
      ctx.save();
      ctx.globalAlpha = Math.min(0.32, Math.max(0.06, grainIntensity * 1.15));
      const offsetX = (((Math.floor((Math.sin(t * 37) * 0.5 + 0.5) * 64) - Math.round(parallaxX)) % 96) + 96) % 96;
      const offsetY = (((Math.floor((Math.cos(t * 29) * 0.5 + 0.5) * 64) - Math.round(parallaxY)) % 96) + 96) % 96;
      ctx.translate(-offsetX, -offsetY);
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, w + 96, h + 96);
      ctx.restore();
    }
  }
}

export type KineticTextAnimation =
  | "word-pop"
  | "mask-rise"
  | "typewriter"
  | "editorial-duo"
  | "fade";

export const KINETIC_ANIMATION_ROTATION: KineticTextAnimation[] = [
  "editorial-duo",
  "word-pop",
  "mask-rise",
  "typewriter",
];

export const CURATED_GOOGLE_FONTS = [
  "Instrument Serif",
  "Playfair Display",
  "Montserrat",
  "Rubik",
  "Cinzel",
  "Inter",
  "Silkscreen",
  "Barlow Condensed",
  "Permanent Marker",
  "Plus Jakarta Sans",
  "IBM Plex Mono",
] as const;

export interface ResolvedFontMeta {
  primary: string;
  cssStack: string;
  italicStack: string;
  isSerif: boolean;
  isDisplay: boolean;
  isMono: boolean;
}

export interface StillImageKenBurns {
  scale: number;
  txRatio: number;
  tyRatio: number;
}

export interface TransitionOverlayState {
  color: string;
  opacity: number;
  zoomPunchScale: number;
}

/** Map template font guesses cleanly onto FrameVault's curated typography preset registry. */
export function resolveCuratedFontMeta(
  fontFamilyGuess?: string,
  role?: string,
  styleHint?: string
): ResolvedFontMeta {
  const preset = resolveTypographyPreset(
    `${styleHint ?? ""} ${role ?? ""}`.trim(),
    fontFamilyGuess
  );
  const isSerif = preset.id === "editorial-noir" || preset.id === "noir-cinzel";
  const isMono = preset.id === "win95-bitmap" || preset.id === "dark-ui-code";
  const isDisplay =
    preset.id === "orange-kinetic" ||
    preset.id === "yellow-story" ||
    preset.id === "phosphor-lime" ||
    preset.id === "flipnote-comic";

  return {
    primary: preset.fontFamily,
    cssStack: buildPresetFontStack(preset),
    italicStack: '"Instrument Serif", "Playfair Display", Georgia, serif',
    isSerif,
    isDisplay,
    isMono,
  };
}

export function resolveTextAnimationStyle(
  clip: TimelineClip,
  tpl?: TemplateItem,
  clipIndex = 0
): KineticTextAnimation {
  const explicit = String(clip.params.animationStyle ?? tpl?.params.animationStyle ?? "")
    .trim()
    .toLowerCase();
  if (
    explicit === "word-pop" ||
    explicit === "mask-rise" ||
    explicit === "typewriter" ||
    explicit === "editorial-duo" ||
    explicit === "fade"
  ) {
    return explicit;
  }

  const hint = `${clip.params.typographyStyle ?? ""} ${clip.params.fontFamilyGuess ?? ""} ${tpl?.name ?? ""}`.toLowerCase();
  if (/typewriter|mono|terminal|code|caption/.test(hint)) return "typewriter";
  if (/duo|editorial|italic|magazine|serif/.test(hint)) return "editorial-duo";
  if (/pop|bounce|kinetic|punch|impact|bebas|drop/.test(hint)) return "word-pop";
  if (/rise|mask|reveal|slide|clean/.test(hint)) return "mask-rise";

  const role = String(clip.params.role ?? "").toLowerCase();
  if (role === "drop") return "word-pop";
  if (role === "intro" || role === "outro") return "editorial-duo";
  if (role === "build") return "mask-rise";

  return KINETIC_ANIMATION_ROTATION[Math.abs(clipIndex) % KINETIC_ANIMATION_ROTATION.length];
}

/**
 * Compute smooth, overscaled Ken Burns zoom & directional pan for still background images
 * so photos feel alive like cinema footage with beat-synced micro-zoom and zero black borders.
 */
export function computeStillImageKenBurns(
  clip: TimelineClip | undefined,
  playheadMs: number,
  beatPulse: number,
  clipIndex = 0
): StillImageKenBurns {
  const parallax = computeParallaxLayers({
    clip,
    playheadMs,
    beatPulse,
    clipIndex,
    widthPx: 720,
    heightPx: 1280,
  });
  return {
    scale: parallax.bg.scale,
    txRatio: parallax.bg.txRatio,
    tyRatio: parallax.bg.tyRatio,
  };
}

/** Shared crisp transition overlay + micro zoom punch curve across Preview and Export. */
export function computeTransitionOverlay(
  clip: TimelineClip | undefined,
  playheadMs: number
): TransitionOverlayState | null {
  if (!clip) return null;
  const dur = Math.max(140, clip.endMs - clip.startMs);
  const p = Math.max(0, Math.min(1, (playheadMs - clip.startMs) / dur));
  const curve = Math.sin(p * Math.PI);
  const sharpPeak = Math.pow(curve, 1.8);
  const kind = String(clip.params.type ?? clip.label ?? "dissolve").toLowerCase();

  if (/flash|strobe|beat-?cut/.test(kind)) {
    return {
      color: "rgba(255,250,240,1)",
      opacity: sharpPeak * 0.34,
      zoomPunchScale: 1 + sharpPeak * 0.045,
    };
  }
  if (/whip|zoom|punch|slam/.test(kind)) {
    return {
      color: "rgba(245,239,226,1)",
      opacity: sharpPeak * 0.18,
      zoomPunchScale: 1 + sharpPeak * 0.07,
    };
  }
  if (/fade|dip/.test(kind)) {
    return {
      color: "rgba(10,12,18,1)",
      opacity: curve * 0.52,
      zoomPunchScale: 1,
    };
  }
  if (/hard/.test(kind)) {
    return {
      color: "rgba(255,255,255,1)",
      opacity: sharpPeak * 0.08,
      zoomPunchScale: 1 + sharpPeak * 0.025,
    };
  }
  return {
    color: "rgba(238,241,245,1)",
    opacity: curve * 0.22,
    zoomPunchScale: 1 + curve * 0.018,
  };
}

export function applyTextTransform(text: string, transform: string): string {
  switch (transform) {
    case "uppercase":
      return text.toUpperCase();
    case "lowercase":
      return text.toLowerCase();
    case "title":
      return text.replace(/\b\w/g, (ch) => ch.toUpperCase());
    default:
      return text;
  }
}

function drawImageCover(
  ctx: CanvasRenderingContext2D,
  source: HTMLImageElement | HTMLVideoElement,
  canvasW: number,
  canvasH: number
): void {
  const srcW = source instanceof HTMLVideoElement ? source.videoWidth : source.naturalWidth;
  const srcH = source instanceof HTMLVideoElement ? source.videoHeight : source.naturalHeight;
  if (!srcW || !srcH) return;

  const srcAspect = srcW / srcH;
  const dstAspect = canvasW / canvasH;

  let sx = 0;
  let sy = 0;
  let sw = srcW;
  let sh = srcH;

  if (srcAspect > dstAspect) {
    sw = srcH * dstAspect;
    sx = (srcW - sw) / 2;
  } else {
    sh = srcW / dstAspect;
    sy = (srcH - sh) / 2;
  }

  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, canvasW, canvasH);
}

function createGrainTile(): HTMLCanvasElement {
  const tile = document.createElement("canvas");
  tile.width = 96;
  tile.height = 96;
  const ctx = tile.getContext("2d");
  if (!ctx) return tile;
  const img = ctx.createImageData(96, 96);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = Math.floor(Math.random() * 255);
    img.data[i] = v;
    img.data[i + 1] = v;
    img.data[i + 2] = v;
    img.data[i + 3] = 28;
  }
  ctx.putImageData(img, 0, 0);
  return tile;
}

function computeMotionMatrix(
  clip: TimelineClip | undefined,
  playheadMs: number,
  w: number,
  h: number,
  beatPulse: number
): { tx: number; ty: number; scale: number; rotRad: number } {
  // Subtle micro-zoom on beats even when no explicit motion clip exists
  const beatScale = 1 + beatPulse * 0.018;
  if (!clip) return { tx: 0, ty: 0, scale: beatScale, rotRad: 0 };

  const dur = Math.max(100, clip.endMs - clip.startMs);
  const p = Math.max(0, Math.min(1, (playheadMs - clip.startMs) / dur));
  const type = String(clip.params.motionType ?? "push-in");
  const rawIntensity = Number(clip.params.intensity ?? 0.5);
  const k = Math.max(0.05, Math.min(1, Number.isFinite(rawIntensity) ? rawIntensity : 0.5));
  const scaleUnit = Math.min(w, h) / 360;

  switch (type) {
    case "push-in":
      return { tx: 0, ty: 0, scale: (1 + p * k * 0.12) * beatScale, rotRad: 0 };
    case "pull-out":
      return { tx: 0, ty: 0, scale: (1 + (1 - p) * k * 0.12) * beatScale, rotRad: 0 };
    case "pan":
      return { tx: (p - 0.5) * k * 32 * scaleUnit, ty: 0, scale: 1.05 * beatScale, rotRad: 0 };
    case "bounce":
      return {
        tx: 0,
        ty: Math.sin(p * Math.PI) * -12 * k * scaleUnit,
        scale: (1.02 + Math.sin(p * Math.PI) * 0.05) * beatScale,
        rotRad: 0,
      };
    case "shake":
      return {
        tx: Math.sin(p * Math.PI * 10) * 5 * k * scaleUnit,
        ty: 0,
        scale: 1.03 * beatScale,
        rotRad: 0,
      };
    case "orbit":
      return {
        tx: 0,
        ty: 0,
        scale: 1.04 * beatScale,
        rotRad: (((p - 0.5) * 3.5 * k) * Math.PI) / 180,
      };
    default:
      return { tx: 0, ty: 0, scale: beatScale, rotRad: 0 };
  }
}

async function loadImageElement(objectUrl: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    if (!objectUrl.startsWith("blob:")) {
      img.crossOrigin = "anonymous";
    }
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = objectUrl;
  });
}

async function loadVideoElement(objectUrl: string, startSec: number): Promise<HTMLVideoElement | null> {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    if (!objectUrl.startsWith("blob:")) {
      video.crossOrigin = "anonymous";
    }
    video.src = objectUrl;
    video.muted = true;
    video.playsInline = true;
    video.loop = true;
    video.preload = "auto";

    let settled = false;
    const finish = (result: HTMLVideoElement | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.onloadeddata = null;
      video.onerror = null;
      resolve(result);
    };

    const timer = window.setTimeout(() => finish(video.readyState >= 2 ? video : null), 4000);

    video.onloadeddata = () => {
      try {
        const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
        video.currentTime = dur > 0 ? startSec % dur : 0;
      } catch {
        // Ignore initial seek errors
      }
      finish(video);
    };
    video.onerror = () => finish(null);
    video.load();
  });
}

export function setCanvasLetterSpacing(ctx: CanvasRenderingContext2D, value: string): void {
  const withSpacing = ctx as CanvasRenderingContext2D & { letterSpacing?: string };
  if ("letterSpacing" in withSpacing) {
    try {
      withSpacing.letterSpacing = value;
    } catch {
      // Ignore unsupported browser syntax
    }
  }
}

function drawExportFrame(params: {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  playheadMs: number;
  timeline: TimelineState;
  templateMap: Map<string, TemplateItem>;
  grainTile: HTMLCanvasElement;
  visualMode?: VisualMode;
  backdropMeta?: PreviewBackdropMeta | null;
  loadedImage: HTMLImageElement | null;
  loadedVideo: HTMLVideoElement | null;
  stockMediaByUrl: Map<string, HTMLImageElement | HTMLVideoElement>;
  rawMediaByAssetId: Map<string, HTMLImageElement | HTMLVideoElement>;
  trackLabel: string;
  showTitleHud?: boolean;
  disablePerWordBlur?: boolean;
}): void {
  const {
    ctx,
    w,
    h,
    playheadMs,
    timeline,
    templateMap,
    grainTile,
    visualMode,
    backdropMeta,
    loadedImage,
    loadedVideo,
    stockMediaByUrl,
    rawMediaByAssetId,
    trackLabel,
    showTitleHud = false,
    disablePerWordBlur = false,
  } = params;

  const activeVisualMode: VisualMode = visualMode ?? timeline.visualMode ?? "broll-type";
  const isPureKinetic = activeVisualMode === "pure-kinetic";

  const activeVideoClips: TimelineClip[] = [];
  const activeText: TimelineClip[] = [];
  const activeFx: TimelineClip[] = [];
  const activeTransitions: TimelineClip[] = [];
  const activeMotions: TimelineClip[] = [];

  for (const track of timeline.tracks) {
    if (track.muted) continue;
    const hits = track.clips.filter((c) => playheadMs >= c.startMs && playheadMs <= c.endMs);
    if (track.id === "trk_transition") activeTransitions.push(...hits);
    else if (track.id === "trk_motion") activeMotions.push(...hits);
    else if (track.kind === "video") activeVideoClips.push(...hits);
    else if (track.kind === "text") activeText.push(...hits);
    else if (track.kind === "fx") activeFx.push(...hits);
  }

  const allTextClips = timeline.tracks
    .filter((t) => !t.muted && t.kind === "text")
    .flatMap((t) => t.clips);

  const activeFilter = activeFx[0];
  const brightness = Number(activeFilter?.params.brightness ?? 1);
  const contrast = Number(activeFilter?.params.contrast ?? 1);
  const saturation = Number(activeFilter?.params.saturation ?? 1);
  const blurPx = Number(activeFilter?.params.blurPx ?? 0);
  const vignette = Number(activeFilter?.params.vignette ?? 0.26);
  const grainIntensity = Number(activeFilter?.params.grain ?? 0.14);

  const effectivePalette =
    backdropMeta?.paletteHex && backdropMeta.paletteHex.length > 0
      ? backdropMeta.paletteHex
      : activeFilter?.templateId
        ? templateMap.get(activeFilter.templateId)?.paletteHex
        : undefined;
  const ambientColors = resolveAmbientPalette(effectivePalette);

  const effectiveMoodTags = backdropMeta?.moodTags ?? [];
  const effectiveFilterLabel = String(
    backdropMeta?.filterLabel ?? activeFilter?.params.label ?? activeFilter?.label ?? ""
  ).toLowerCase();
  const isRetroStyle =
    /crt|vhs|retro|8-?bit|analog|scanline|vintage|pixel/.test(effectiveFilterLabel) ||
    effectiveMoodTags.some((t) => /retro|vintage|analog|crt|vhs|nostalg/.test(t.toLowerCase()));

  const beatMarkers = backdropMeta?.beatMarkersMs ?? [];
  const beatPulse = computeBeatPulse(playheadMs, beatMarkers);
  const beatRingProgress = computeBeatRing(playheadMs, beatMarkers);
  const motion = computeMotionMatrix(activeMotions[0], playheadMs, w, h, beatPulse);

  const activeTransition = activeTransitions[0];
  const transitionState = computeTransitionOverlay(activeTransition, playheadMs);
  const transitionZoom = transitionState?.zoomPunchScale ?? 1;

  const activeVideoClip = activeVideoClips[0];
  const videoTrackRef = timeline.tracks.find((t) => !t.muted && t.kind === "video");
  const activeVideoIndex = activeVideoClip
    ? Math.max(0, videoTrackRef?.clips.findIndex((c) => c.id === activeVideoClip.id) ?? 0)
    : 0;
  const activeStockAsset = isPureKinetic ? null : clipToStockMediaAsset(activeVideoClip);
  const activeClipProxiedUrl = activeStockAsset ? buildProxiedMediaUrl(activeStockAsset.mediaUrl) : "";
  const activeClipMedia = activeClipProxiedUrl ? stockMediaByUrl.get(activeClipProxiedUrl) ?? null : null;
  const activeRawAssetId = isPureKinetic
    ? ""
    : activeVideoClip?.rawAssetId ||
      (typeof activeVideoClip?.params.rawAssetId === "string" ? activeVideoClip.params.rawAssetId : "");
  const activeRawMedia = activeRawAssetId ? rawMediaByAssetId.get(activeRawAssetId) ?? null : null;

  const chosenMedia: HTMLImageElement | HTMLVideoElement | null = isPureKinetic
    ? null
    : loadedImage ??
      (loadedVideo && loadedVideo.readyState >= 2 ? loadedVideo : null) ??
      activeRawMedia ??
      activeClipMedia;

  const parallaxClip = isPureKinetic ? activeText[0] ?? activeVideoClip : activeVideoClip;
  const parallaxClipIdx = isPureKinetic
    ? Math.max(0, allTextClips.findIndex((c) => c.id === activeText[0]?.id))
    : activeVideoIndex;

  const parallax = computeParallaxLayers({
    clip: parallaxClip,
    playheadMs,
    beatPulse,
    clipIndex: Math.max(0, parallaxClipIdx),
    widthPx: w,
    heightPx: h,
  });

  const referenceTextClip = activeText[0] ?? allTextClips[0];
  const refTpl = referenceTextClip?.templateId ? templateMap.get(referenceTextClip.templateId) : undefined;
  const refPreset = resolveTypographyPreset(
    String(referenceTextClip?.params.presetId ?? referenceTextClip?.params.typographyStyle ?? refTpl?.name ?? ""),
    String(referenceTextClip?.params.fontFamilyGuess ?? refTpl?.params.fontFamilyGuess ?? "")
  );
  const kineticDesign = resolveKineticDesignFromClips({
    activeTextClip: referenceTextClip,
    activeFxClip: activeFilter,
    presetId: refPreset.id,
    ambientColors,
  });
  const dropFlash = isPureKinetic
    ? computeDropFlashPolarity(allTextClips, playheadMs)
    : { flashStrength: 0, inverted: false };
  const kineticPolarityColors = resolvePureKineticPolarityColors({
    baseFillHex:
      typeof referenceTextClip?.params.colorHex === "string" && referenceTextClip.params.colorHex.trim()
        ? referenceTextClip.params.colorHex
        : refPreset.fillHex,
    baseAccentHex:
      typeof referenceTextClip?.params.accentColorHex === "string" && referenceTextClip.params.accentColorHex.trim()
        ? referenceTextClip.params.accentColorHex
        : refPreset.accentHex,
    ambientColors,
    flashStrength: dropFlash.flashStrength,
    groundHex: kineticDesign.groundHex,
    secondaryWashHex: kineticDesign.secondaryWashHex,
  });

  // Base fill
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.filter = "none";
  ctx.fillStyle = isPureKinetic ? kineticPolarityColors.bgHex : "#10141C";
  ctx.fillRect(0, 0, w, h);

  // Layer 1: Pure Kinetic Backdrop OR Background B-roll / procedural backdrop
  if (isPureKinetic) {
    drawPureKineticBackdrop({
      ctx,
      w,
      h,
      playheadMs,
      colors: kineticPolarityColors,
      beatPulse,
      beatRingProgress,
      bgStyle: kineticDesign.bgStyle,
    });
  } else {
    ctx.save();
    if ("filter" in ctx) {
      const scaledBlur = blurPx > 0 ? blurPx * (w / 320) : 0;
      ctx.filter = `brightness(${brightness}) contrast(${contrast}) saturate(${saturation})${
        scaledBlur > 0 ? ` blur(${scaledBlur.toFixed(1)}px)` : ""
      }`;
    }
    const hasStillOrVideo = Boolean(
      chosenMedia instanceof HTMLImageElement ||
        (chosenMedia instanceof HTMLVideoElement && chosenMedia.readyState >= 2)
    );
    const bgScaleFactor = hasStillOrVideo ? parallax.bg.scale : 1 + beatPulse * 0.025;
    const combinedScale = motion.scale * bgScaleFactor * transitionZoom;
    const combinedTx = motion.tx + (hasStillOrVideo ? parallax.bg.xPx : 0);
    const combinedTy = motion.ty + (hasStillOrVideo ? parallax.bg.yPx : 0);
    ctx.translate(w / 2 + combinedTx, h / 2 + combinedTy);
    if (motion.rotRad !== 0) ctx.rotate(motion.rotRad);
    if (combinedScale !== 1) ctx.scale(combinedScale, combinedScale);
    ctx.translate(-w / 2, -h / 2);

    if (chosenMedia instanceof HTMLImageElement) {
      drawImageCover(ctx, chosenMedia, w, h);
      if (beatPulse > 0.04) {
        drawGlowSprite(ctx, w * 0.5, h * 0.5, Math.max(w, h) * 0.62, beatPulse * 0.16, ambientColors[2]);
      }
    } else if (chosenMedia instanceof HTMLVideoElement && chosenMedia.readyState >= 2) {
      drawImageCover(ctx, chosenMedia, w, h);
      if (beatPulse > 0.04) {
        drawGlowSprite(ctx, w * 0.5, h * 0.5, Math.max(w, h) * 0.62, beatPulse * 0.16, ambientColors[2]);
      }
    } else {
      drawProceduralBackdrop({
        ctx,
        w,
        h,
        playheadMs,
        paletteHex: effectivePalette,
        beatPulse,
        beatRingProgress,
        grainTile: null, // grain rendered in Layer 2 at 1.9x parallax
        grainIntensity: 0,
      });
    }

    ctx.restore(); // end Layer 1 background
  }

  // Layer 2: Pure Kinetic Architectural Graphics OR Midground Atmosphere (1.9x parallax)
  if (isPureKinetic) {
    const activeInfo = activeText[0]
      ? resolveKineticClipInfo(
          activeText[0],
          Math.max(0, allTextClips.findIndex((c) => c.id === activeText[0].id)),
          allTextClips.length
        )
      : null;
    drawPureKineticArchitecture({
      ctx,
      w,
      h,
      playheadMs,
      colors: kineticPolarityColors,
      grainTile,
      grainIntensity,
      parallaxX: parallax.atmosphere.xPx,
      parallaxY: parallax.atmosphere.yPx,
      indexStamp: activeInfo ? formatKineticIndexStamp(activeInfo.index, activeInfo.total) : null,
      showGrid: kineticDesign.showGrid,
      showCornerMarks: kineticDesign.showCornerMarks,
      isEndTag: activeInfo?.isEndTag ?? false,
    });
  } else {
    drawAtmosphereOverlay({
      ctx,
      w,
      h,
      playheadMs,
      paletteHex: effectivePalette,
      beatPulse,
      grainTile,
      grainIntensity,
      parallaxX: parallax.atmosphere.xPx,
      parallaxY: parallax.atmosphere.yPx,
    });
  }

  // CRT scanlines for retro / VHS / analog styles
  if (isRetroStyle) {
    ctx.save();
    ctx.fillStyle = "rgba(255,255,255,0.055)";
    const step = Math.max(3, Math.round(h / 240));
    for (let y = 0; y < h; y += step) {
      ctx.fillRect(0, y, w, 1);
    }
    ctx.restore();
  }

  // Soft vignette framing edges without crushing center (suppressed when polarity inverted)
  if (vignette > 0 && !kineticPolarityColors.inverted) {
    const gVig = ctx.createRadialGradient(
      w * 0.5,
      h * 0.5,
      Math.min(w, h) * 0.28,
      w * 0.5,
      h * 0.5,
      Math.max(w, h) * 0.76
    );
    gVig.addColorStop(0, "rgba(0,0,0,0)");
    gVig.addColorStop(1, `rgba(6,8,12,${Math.min(0.72, vignette).toFixed(2)})`);
    ctx.fillStyle = gVig;
    ctx.fillRect(0, 0, w, h);
  }

  // Optional top-left clean track title overlay (hidden by default and suppressed in Pure Kinetic mode)
  if (!isPureKinetic && showTitleHud && trackLabel) {
    ctx.save();
    const labelFontSize = Math.max(11, Math.round(Math.min(w, h) * 0.02));
    ctx.font = `500 ${labelFontSize}px "Plus Jakarta Sans", system-ui, -apple-system, sans-serif`;
    setCanvasLetterSpacing(ctx, "0.08em");
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    const padX = Math.round(w * 0.055);
    const padY = Math.round(h * 0.045);
    const pillW = Math.min(w * 0.72, ctx.measureText(trackLabel.toUpperCase()).width + labelFontSize * 1.9);
    const pillH = Math.round(labelFontSize * 2.1);

    ctx.fillStyle = "rgba(11,13,18,0.42)";
    ctx.strokeStyle = "rgba(255,255,255,0.14)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(padX, padY, pillW, pillH, pillH / 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = hexToRgba(ambientColors[2], 0.65 + beatPulse * 0.35);
    ctx.beginPath();
    ctx.arc(padX + labelFontSize * 0.78, padY + pillH / 2, Math.max(2.5, labelFontSize * 0.22), 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "rgba(238,241,245,0.88)";
    ctx.fillText(trackLabel.toUpperCase(), padX + labelFontSize * 1.38, padY + pillH / 2 + 0.5, pillW - labelFontSize * 1.8);
    ctx.restore();
  }

  // Layer 3: Typography counter-drifting at -0.45x opposite Layer 1, soft radial scrim (B-roll only), 5 Pure Kinetic compositions, explicit word layout
  if (activeText.length > 0) {
    const maxTextWidth = w * (isPureKinetic ? 0.78 : EDITORIAL_MAX_WIDTH_RATIO);
    const textTrackRef = timeline.tracks.find((t) => !t.muted && t.kind === "text");
    const hasFilterSupport = "filter" in ctx;

    const paintCanvasText = (
      textStr: string,
      x: number,
      y: number,
      fillStyle: string,
      preset: (typeof TYPOGRAPHY_PRESETS)[keyof typeof TYPOGRAPHY_PRESETS],
      sizePx: number
    ) => {
      if (preset.strokeHex && preset.strokeWidthRatio && !kineticPolarityColors.inverted) {
        ctx.save();
        ctx.lineJoin = "round";
        ctx.miterLimit = 2;
        ctx.strokeStyle = preset.strokeHex;
        ctx.lineWidth = Math.max(2, Math.round(sizePx * preset.strokeWidthRatio));
        ctx.strokeText(textStr, x, y);
        ctx.restore();
      }
      ctx.fillStyle = fillStyle;
      ctx.fillText(textStr, x, y);
    };

    const preparedBlocks = activeText.map((clip) => {
      const tpl = clip.templateId ? templateMap.get(clip.templateId) : undefined;
      const trackClipIdx = textTrackRef?.clips.findIndex((c) => c.id === clip.id) ?? -1;
      const clipIndex = Math.max(
        0,
        trackClipIdx >= 0 ? trackClipIdx : allTextClips.findIndex((c) => c.id === clip.id)
      );
      const kineticInfo = isPureKinetic
        ? resolveKineticClipInfo(clip, clipIndex, allTextClips.length)
        : null;
      const isLeftComp =
        kineticInfo?.composition === "left-rule" || kineticInfo?.composition === "corner-stack";
      const blockMaxWidth = isPureKinetic
        ? w *
          (kineticInfo?.composition === "left-rule"
            ? 0.73
            : kineticInfo?.composition === "split-wipe"
              ? 0.72
              : isLeftComp
                ? 0.75
                : 0.78)
        : maxTextWidth;

      const tplScale = tpl ? Number(tpl.params.relativeScale) : NaN;
      const paramScale = Number(clip.params.relativeScale);
      const rawScale =
        Number.isFinite(paramScale) && paramScale > 0
          ? paramScale
          : Number.isFinite(tplScale) && tplScale > 0
            ? tplScale
            : undefined;
      const role = String(clip.params.role ?? "");
      const styleHint = String(
        clip.params.presetId ?? clip.params.typographyStyle ?? tpl?.name ?? ""
      );
      const fontGuess = String(clip.params.fontFamilyGuess ?? tpl?.params.fontFamilyGuess ?? "");
      const preset = resolveTypographyPreset(styleHint, fontGuess);
      const animationStyle =
        clip.params.animationStyle || tpl?.params.animationStyle
          ? resolveTextAnimationStyle(clip, tpl, clipIndex)
          : preset.defaultAnimation;

      const fontFamilyCss = buildPresetFontStack(preset);
      const fontWeight = preset.weight;
      const initialFontSizePx = Math.round(
        computeEditorialFontSizePx(w, h, rawScale, role, Boolean(kineticInfo?.isDropFlash)) * preset.sizeMultiplier
      );

      const rawText = String(clip.params.sampleText ?? clip.label);
      const explicitTransform = String(clip.params.textTransform ?? tpl?.params.textTransform ?? "");
      const transform =
        explicitTransform && explicitTransform !== "none"
          ? explicitTransform
          : preset.uppercase
            ? "uppercase"
            : "none";
      const text = applyTextTransform(rawText, transform);

      const fitted = wrapTextToFit({
        text,
        maxWidthPx: blockMaxWidth,
        initialFontSizePx,
        minFontSizePx: 14,
        maxLines: 5,
        measureWidthAtSize: (segment, sizePx) => {
          ctx.font = `${preset.italic && animationStyle !== "editorial-duo" ? "italic " : ""}${fontWeight} ${sizePx}px ${fontFamilyCss}`;
          setCanvasLetterSpacing(ctx, `${(sizePx * preset.letterSpacingEm).toFixed(2)}px`);
          // Include optical breathing room for word spacing & italic overhang
          return ctx.measureText(segment).width + sizePx * (preset.italic ? 0.1 : 0.03);
        },
      });

      const lineHeightPx = Math.round(fitted.fontSizePx * Math.max(1.14, preset.lineHeight));
      const fontCss = `${preset.italic && animationStyle !== "editorial-duo" ? "italic " : ""}${fontWeight} ${fitted.fontSizePx}px ${fontFamilyCss}`;
      const baseColorHex =
        typeof clip.params.colorHex === "string" &&
        clip.params.colorHex.trim() &&
        !/^#(eef1f5|f4f6f9|f8fafc)$/i.test(clip.params.colorHex.trim())
          ? clip.params.colorHex
          : preset.fillHex;
      const baseAccentHex =
        typeof clip.params.accentColorHex === "string" && clip.params.accentColorHex.trim()
          ? clip.params.accentColorHex
          : preset.accentHex;
      const colorHex = isPureKinetic ? kineticPolarityColors.fgHex : baseColorHex;
      const accentHex = isPureKinetic ? kineticPolarityColors.accentHex : baseAccentHex;
      const kinetic = computeKineticTextMotion(
        playheadMs,
        clip.startMs,
        clip.endMs,
        beatMarkers,
        kineticDesign.motionCurve,
        kineticDesign.transition
      );

      return {
        clip,
        preset,
        animationStyle,
        fontCss,
        fontSizePx: fitted.fontSizePx,
        lineHeightPx,
        lines: fitted.lines,
        colorHex,
        accentHex,
        kinetic,
        kineticInfo,
        blockMaxWidth,
      };
    });

    const gapPx = Math.round(h * 0.02);
    const totalBlockHeight = preparedBlocks.reduce(
      (sum, blk, idx) => sum + blk.lines.length * blk.lineHeightPx + (idx > 0 ? gapPx : 0),
      0
    );
    const bandCenterY = h / 2 + parallax.text.yPx;
    const bandCenterX = w / 2 + parallax.text.xPx;

    // Bright-photo readability: soft radial dark scrim only over B-roll media (skipped in Pure Kinetic)
    const maxOpacity = Math.max(...preparedBlocks.map((b) => b.kinetic.opacity), 0);
    if (!isPureKinetic && maxOpacity > 0.02) {
      ctx.save();
      const scrimRx = Math.max(w * 0.56, maxTextWidth * 0.72);
      const scrimRy = Math.max(h * 0.22, totalBlockHeight * 1.15);
      ctx.translate(bandCenterX, bandCenterY);
      ctx.scale(1, scrimRy / scrimRx);
      const gScrim = ctx.createRadialGradient(0, 0, 0, 0, 0, scrimRx);
      gScrim.addColorStop(0, `rgba(0,0,0,${(0.42 * maxOpacity).toFixed(3)})`);
      gScrim.addColorStop(0.5, `rgba(0,0,0,${(0.22 * maxOpacity).toFixed(3)})`);
      gScrim.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = gScrim;
      ctx.beginPath();
      ctx.arc(0, 0, scrimRx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    let cursorY = (h - totalBlockHeight) / 2;

    const measureCanvasWord = (word: string, fontSpec: string, trackingPx: number): number => {
      ctx.font = fontSpec;
      setCanvasLetterSpacing(ctx, `${trackingPx.toFixed(2)}px`);
      return ctx.measureText(word).width;
    };

    const measureCanvasSpace = (fontSpec: string): number => {
      ctx.font = fontSpec;
      setCanvasLetterSpacing(ctx, "0px");
      return ctx.measureText(" ").width;
    };

    for (const blk of preparedBlocks) {
      const blockHeight = blk.lines.length * blk.lineHeightPx;
      const comp = blk.kineticInfo?.composition ?? "hero-center";
      const isLeftComp = comp === "left-rule" || comp === "corner-stack";
      const cornerIsUpper = (blk.kineticInfo?.index ?? 0) % 2 === 0;
      const centerY =
        isPureKinetic && comp === "corner-stack" && preparedBlocks.length === 1
          ? cornerIsUpper
            ? h * 0.31
            : h * 0.67
          : cursorY + blockHeight / 2;
      const anchorX =
        isPureKinetic && comp === "left-rule"
          ? w * 0.145
          : isPureKinetic && comp === "corner-stack"
            ? w * 0.11
            : w / 2;
      const startLineY = -blockHeight / 2 + blk.lineHeightPx / 2;
      const { preset, kinetic } = blk;
      const baseTrackingPx = blk.fontSizePx * preset.letterSpacingEm + kinetic.trackingSpreadPx;
      const wordsPerLine = blk.lines.map((line) => line.split(/\s+/).filter(Boolean));
      const allBlockWords = wordsPerLine.flat();
      const totalWords = Math.max(1, allBlockWords.length);

      // Pure Kinetic Composition Underlays (ghost-depth word, split-wipe bar, left-rule hairline, end-tag accent rule)
      if (isPureKinetic && blk.kineticInfo) {
        const enterRatio = Math.max(0, Math.min(1, kinetic.elapsedMs / Math.min(360, kinetic.durationMs * 0.45)));
        const enterEase = 1 - Math.pow(1 - enterRatio, 3);
        const exitRem = Math.max(0, kinetic.durationMs - kinetic.elapsedMs);
        const exitRatio = exitRem < 240 ? exitRem / 240 : 1;

        if (blk.kineticInfo.isEndTag) {
          const ruleW = Math.round(w * 0.16 * Math.max(0, Math.min(1, enterEase * exitRatio)));
          ctx.save();
          ctx.globalAlpha = kinetic.opacity * 0.65;
          ctx.fillStyle = blk.accentHex;
          ctx.fillRect(
            w * 0.5 - ruleW * 0.5,
            centerY - blockHeight * 0.5 - Math.round(h * 0.024),
            ruleW,
            Math.max(1.5, Math.round(h * 0.002))
          );
          ctx.restore();
        } else if (comp === "ghost-depth" && allBlockWords.length > 0) {
          const ghostWord =
            allBlockWords[Math.abs(blk.kineticInfo.accentWordIndex) % allBlockWords.length] ??
            allBlockWords[0];
          const ghostSize = Math.round(Math.min(h * 0.23, blk.fontSizePx * 2.85));
          ctx.save();
          ctx.globalAlpha = kinetic.opacity * 0.048;
          ctx.translate(
            w / 2 - parallax.text.xPx * 1.4 - kinetic.swayXPx * 2.4,
            centerY - parallax.text.yPx * 0.9 - Math.round(blk.fontSizePx * 0.42)
          );
          ctx.font = `${preset.italic ? "italic " : ""}${preset.weight} ${ghostSize}px ${buildPresetFontStack(preset)}`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillStyle = blk.colorHex;
          ctx.fillText(ghostWord, 0, 0, w * 1.25);
          ctx.restore();
        } else if (comp === "split-wipe") {
          const wipeFactor = Math.max(0, Math.min(1, enterEase * exitRatio));
          const barPadY = Math.round(h * 0.026);
          const barH = blockHeight + barPadY * 2;
          const barTop = centerY + parallax.text.yPx + kinetic.swayYPx - barH / 2;
          const barW = w * 0.93 * wipeFactor;
          const barLeft = w * 0.035;
          ctx.save();
          ctx.fillStyle = hexToRgba(blk.accentHex, (kineticPolarityColors.inverted ? 0.14 : 0.16) * kinetic.opacity);
          ctx.fillRect(barLeft, barTop, barW, barH);
          ctx.fillStyle = hexToRgba(blk.accentHex, 0.55 * kinetic.opacity);
          ctx.fillRect(barLeft, barTop, barW, Math.max(1.5, h * 0.002));
          ctx.fillRect(barLeft, barTop + barH - Math.max(1.5, h * 0.002), barW, Math.max(1.5, h * 0.002));
          ctx.restore();
        } else if (comp === "left-rule") {
          const ruleGrow = Math.max(0, Math.min(1, enterEase * exitRatio));
          const ruleX = w * 0.1 + parallax.text.xPx + kinetic.swayXPx;
          const ruleH = Math.max(blk.lineHeightPx, blockHeight + h * 0.024);
          const ruleTop = centerY + parallax.text.yPx + kinetic.swayYPx - ruleH / 2;
          const ruleW = Math.max(2, Math.round(w * 0.004));
          ctx.save();
          ctx.globalAlpha = kinetic.opacity;
          ctx.fillStyle = blk.accentHex;
          ctx.fillRect(ruleX, ruleTop, ruleW, ruleH * ruleGrow);
          ctx.fillRect(ruleX, ruleTop, Math.round(w * 0.032) * ruleGrow, Math.max(1.5, ruleW * 0.7));
          ctx.restore();
        }
      }

      ctx.save();
      ctx.globalAlpha = kinetic.opacity;
      ctx.translate(anchorX + parallax.text.xPx + kinetic.swayXPx, centerY + parallax.text.yPx + kinetic.swayYPx);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      // Suppress dark drop-shadow when flash-inverted onto light surface; crisp shadow otherwise
      if (kineticPolarityColors.inverted) {
        ctx.shadowColor = "transparent";
        ctx.shadowBlur = 0;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 0;
      } else {
        ctx.shadowColor = preset.shadowHex ?? "rgba(0,0,0,0.76)";
        ctx.shadowBlur = preset.hardOffsetShadow
          ? 0
          : Math.max(8, Math.round(blk.fontSizePx * Math.max(0.36, preset.shadowBlurRatio ?? 0.42)));
        ctx.shadowOffsetX = preset.hardOffsetShadow
          ? Math.max(3, Math.round(blk.fontSizePx * (preset.shadowOffsetYRatio ?? 0.06)))
          : 0;
        ctx.shadowOffsetY = Math.max(2, Math.round(blk.fontSizePx * (preset.shadowOffsetYRatio ?? 0.06)));
      }

      if (blk.animationStyle === "typewriter") {
        // Typewriter keeps crisp character reveal + continuous hold sway + beat pop
        ctx.translate(0, kinetic.translateYPx - kinetic.swayYPx);
        ctx.scale(kinetic.scale, kinetic.scale);
        const fullText = blk.lines.join("\n");
        const totalChars = Math.max(1, fullText.replace(/\n/g, "").length);
        const revealWindowMs = Math.min(kinetic.durationMs * 0.5, Math.max(480, totalChars * 40));
        const charProgress = Math.max(0, Math.min(1, kinetic.elapsedMs / revealWindowMs));
        let remainingChars = Math.ceil(totalChars * charProgress);
        const isNativeTypePreset =
          preset.id === "dark-ui-code" || preset.id === "win95-bitmap";
        const typeFont = isNativeTypePreset
          ? blk.fontCss
          : `500 ${Math.max(13, Math.round(blk.fontSizePx * 0.88))}px "IBM Plex Mono", ui-monospace, Menlo, monospace`;
        const typeSize = isNativeTypePreset
          ? blk.fontSizePx
          : Math.max(13, Math.round(blk.fontSizePx * 0.88));
        ctx.font = typeFont;
        ctx.textAlign = isLeftComp ? "left" : "center";
        setCanvasLetterSpacing(ctx, `${(typeSize * Math.max(0.015, preset.letterSpacingEm) + kinetic.trackingSpreadPx * 0.6).toFixed(2)}px`);

        blk.lines.forEach((line, idx) => {
          const y = startLineY + idx * blk.lineHeightPx;
          if (remainingChars <= 0) return;
          const slice = line.slice(0, Math.min(line.length, remainingChars));
          const isActiveLine = remainingChars <= line.length && charProgress < 1;
          remainingChars -= line.length;
          paintCanvasText(
            slice,
            0,
            y,
            idx === 0 && preset.id === "dark-ui-code" ? blk.accentHex : blk.colorHex,
            preset,
            typeSize
          );
          if (
            isActiveLine ||
            (charProgress >= 1 &&
              idx === blk.lines.length - 1 &&
              Math.floor(playheadMs / 420) % 2 === 0)
          ) {
            const sliceW = ctx.measureText(slice).width;
            const cursorX = isLeftComp ? sliceW + 5 : sliceW / 2 + 5;
            ctx.fillStyle = blk.accentHex;
            ctx.fillRect(
              cursorX,
              y - typeSize * 0.48,
              Math.max(2, Math.round(typeSize * 0.1)),
              typeSize * 0.95
            );
          }
        });
      } else {
        // Unified staggered word-by-word kinetic engine across editorial-duo, word-pop, mask-rise, and fade
        // Guarantees explicit word measurement, real spaces, and italic trailing buffers so words NEVER collide!
        const exitShiftY =
          kinetic.durationMs - kinetic.elapsedMs < KINETIC_EXIT_MS
            ? -Math.max(0, 1 - Math.max(0, kinetic.durationMs - kinetic.elapsedMs) / Math.min(KINETIC_EXIT_MS, kinetic.durationMs * 0.35)) * 18
            : 0;
        ctx.translate(0, exitShiftY);
        ctx.scale(kinetic.beatScale, kinetic.beatScale);

        let globalWordIdx = 0;
        wordsPerLine.forEach((words, lineIdx) => {
          const y = startLineY + lineIdx * blk.lineHeightPx;
          const lineStartWordIdx = globalWordIdx;
          const styledInputs: StyledWordInput[] = words.map((word, wIdx) => {
            const absWordIdx = lineStartWordIdx + wIdx;
            if (blk.animationStyle === "editorial-duo") {
              const useItalic =
                lineIdx === 0 ||
                (wordsPerLine.length === 1 && wIdx === words.length - 1 && words.length > 1) ||
                (Boolean(blk.kineticInfo) && absWordIdx === blk.kineticInfo!.accentWordIndex);
              if (useItalic) {
                const italicSize = Math.round(blk.fontSizePx * 1.12);
                return {
                  text: word,
                  fontSpec: `italic 400 ${italicSize}px "Instrument Serif", "Playfair Display", Georgia, serif`,
                  isItalic: true,
                  isAccent: true,
                  colorHex: blk.accentHex,
                };
              }
              return {
                text: word,
                fontSpec: `700 ${blk.fontSizePx}px "Plus Jakarta Sans", "Inter", system-ui, sans-serif`,
                isItalic: false,
                isAccent: false,
                colorHex: blk.colorHex,
              };
            }
            const isAccentWord = blk.kineticInfo
              ? absWordIdx === blk.kineticInfo.accentWordIndex
              : blk.animationStyle === "word-pop"
                ? lineIdx === 0 && wIdx === 0 && totalWords > 2
                : lineIdx === 0 && wordsPerLine.length > 1;
            return {
              text: word,
              fontSpec: blk.fontCss,
              isItalic: Boolean(preset.italic),
              isAccent: isAccentWord,
              colorHex: isAccentWord ? blk.accentHex : blk.colorHex,
            };
          });

          const laidOut = layoutStyledWords({
            words: styledInputs,
            fontSizePx: blk.fontSizePx,
            extraTrackingPx: kinetic.trackingSpreadPx,
            align: isLeftComp ? "left" : "center",
            measureWord: (word, spec) => measureCanvasWord(word, spec, baseTrackingPx),
            measureSpace: measureCanvasSpace,
          });

          // Ensure line never clips outside frame width when tracking spreads (tighter for split-wipe)
          const maxLineSpan = isLeftComp
            ? w - anchorX - w * 0.06
            : comp === "split-wipe"
              ? w * 0.80
              : w * 0.88;
          const fitScale =
            laidOut.totalWidthPx > maxLineSpan && laidOut.totalWidthPx > 0
              ? maxLineSpan / laidOut.totalWidthPx
              : 1;

          ctx.save();
          if (fitScale < 1) ctx.scale(fitScale, fitScale);

          if (blk.animationStyle === "mask-rise") {
            ctx.beginPath();
            ctx.rect(
              isLeftComp ? -w * 0.05 : -w * 0.5,
              y - blk.lineHeightPx * 0.78,
              w,
              blk.lineHeightPx * 1.56
            );
            ctx.clip();
          }

          for (const wPos of laidOut.words) {
            const entry = computeWordEntryState(
              kinetic.elapsedMs,
              globalWordIdx,
              totalWords,
              kinetic.durationMs,
              kineticDesign.motionCurve,
              kineticDesign.transition
            );
            globalWordIdx++;
            if (entry.opacity <= 0.01) continue;

            ctx.save();
            ctx.globalAlpha = kinetic.opacity * entry.opacity;
            ctx.translate(wPos.centerX, y + entry.translateYPx);
            ctx.scale(entry.scale, entry.scale);
            if (hasFilterSupport && !disablePerWordBlur && entry.blurPx > 0.35) {
              ctx.filter = `blur(${entry.blurPx.toFixed(1)}px)`;
            } else if (hasFilterSupport) {
              ctx.filter = "none";
            }
            ctx.font = wPos.fontSpec;
            setCanvasLetterSpacing(ctx, `${baseTrackingPx.toFixed(2)}px`);
            const activePreset =
              blk.animationStyle === "editorial-duo" && wPos.isItalic
                ? TYPOGRAPHY_PRESETS["editorial-noir"]
                : preset;
            const drawSize =
              blk.animationStyle === "editorial-duo" && wPos.isItalic
                ? Math.round(blk.fontSizePx * 1.12)
                : blk.fontSizePx;
            paintCanvasText(
              wPos.text,
              0,
              0,
              wPos.colorHex ?? blk.colorHex,
              activePreset,
              drawSize
            );
            ctx.restore();
          }

          ctx.restore();
        });
      }

      ctx.restore();
      cursorY += blockHeight + gapPx;
    }
  }

  // Crisp transition overlay across cut boundaries (flash-cut, dip, whip, dissolve)
  if (transitionState && transitionState.opacity > 0.012) {
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, transitionState.opacity));
    ctx.fillStyle = transitionState.color;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }

  // Sleek minimal bottom audio-progress hairline
  const progressRatio = Math.max(0, Math.min(1, playheadMs / Math.max(1, timeline.durationMs)));
  const barMarginX = Math.round(w * 0.06);
  const barW = w - barMarginX * 2;
  const barY = h - Math.round(h * 0.036);
  const barH = Math.max(2, Math.round(h * 0.0024));

  ctx.save();
  ctx.fillStyle = isPureKinetic
    ? hexToRgba(kineticPolarityColors.fgHex, 0.2)
    : "rgba(255,255,255,0.16)";
  ctx.fillRect(barMarginX, barY, barW, barH);
  const fillGrad = ctx.createLinearGradient(barMarginX, 0, barMarginX + barW, 0);
  fillGrad.addColorStop(
    0,
    hexToRgba(isPureKinetic ? kineticPolarityColors.accentHex : ambientColors[1], 0.88)
  );
  fillGrad.addColorStop(
    1,
    hexToRgba(isPureKinetic ? kineticPolarityColors.fgHex : ambientColors[2], 0.98)
  );
  ctx.fillStyle = fillGrad;
  ctx.fillRect(barMarginX, barY, Math.max(2, barW * progressRatio), barH);
  ctx.restore();

  ctx.restore();
}

/**
 * Pure-browser Timeline video exporter using HTML5 Canvas + Web Audio API + MediaRecorder.
 * 0 API calls, 0 server uploads, honest container MIME/extension detection.
 */
export async function exportTimelineVideo(options: ExportTimelineOptions): Promise<ExportResult> {
  const format = detectSupportedExportFormat();
  if (!format.supported) {
    throw new Error("Video export is not supported in this browser (MediaRecorder unavailable).");
  }

  const preset = EXPORT_PRESETS[options.aspectRatio];
  const range = clampExportRange(options.startMs, options.endMs, options.timeline.durationMs);
  const templateMap = new Map(options.templates.map((t) => [t.id, t]));
  const trackLabel = formatCornerTrackLabel(options.fileBaseName);

  options.onProgress?.({
    progress: 0,
    elapsedMs: 0,
    totalMs: range.durationMs,
    phase: "preparing",
  });

  if (options.signal?.aborted) {
    throw new DOMException("Export canceled", "AbortError");
  }

  const canvas = document.createElement("canvas");
  canvas.width = preset.width;
  canvas.height = preset.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Could not initialize 2D canvas context for video export.");
  }

  const grainTile = createGrainTile();
  let loadedImage: HTMLImageElement | null = null;
  let loadedVideo: HTMLVideoElement | null = null;
  const stockMediaByUrl = new Map<string, HTMLImageElement | HTMLVideoElement>();
  const rawMediaByAssetId = new Map<string, HTMLImageElement | HTMLVideoElement>();
  let audioCtx: AudioContext | null = null;
  let audioSource: AudioBufferSourceNode | null = null;
  let silentKeepaliveSource: AudioBufferSourceNode | null = null;
  let exportAudioMasterGain: GainNode | null = null;
  let audioDest: MediaStreamAudioDestinationNode | null = null;
  let cleanupExportSfx: (() => void) | null = null;
  let hasAudio = false;
  let audioWarning: string | undefined;
  let canvasStream: MediaStream | null = null;
  let combinedStream: MediaStream | null = null;
  let recorder: MediaRecorder | null = null;
  let rafId = 0;
  let timerId = 0;
  let tailTimerId = 0;
  let cleanupRan = false;

  const stopAudioNodes = () => {
    try {
      cleanupExportSfx?.();
    } catch {
      // Ignore SFX node cleanup errors
    }
    cleanupExportSfx = null;
    try {
      if (silentKeepaliveSource) {
        silentKeepaliveSource.stop();
        silentKeepaliveSource.disconnect();
      }
    } catch {
      // Already stopped
    }
    silentKeepaliveSource = null;
    try {
      if (audioSource) {
        audioSource.stop();
        audioSource.disconnect();
      }
    } catch {
      // Already stopped
    }
    audioSource = null;
    try {
      exportAudioMasterGain?.disconnect();
    } catch {
      // Ignore disconnect errors
    }
    exportAudioMasterGain = null;
    try {
      if (audioDest) {
        audioDest.stream.getAudioTracks().forEach((t) => {
          try {
            t.stop();
          } catch {
            // Ignore track stop errors
          }
        });
        audioDest.disconnect();
      }
    } catch {
      // Ignore disconnect errors
    }
    audioDest = null;
  };

  const stopResources = () => {
    if (cleanupRan) return;
    cleanupRan = true;
    if (rafId) cancelAnimationFrame(rafId);
    if (timerId) window.clearTimeout(timerId);
    if (tailTimerId) window.clearTimeout(tailTimerId);
    stopAudioNodes();
    if (audioCtx && audioCtx.state !== "closed") {
      void audioCtx.close().catch(() => {});
    }
    if (loadedVideo) {
      loadedVideo.pause();
      loadedVideo.removeAttribute("src");
      loadedVideo.load();
    }
    for (const el of stockMediaByUrl.values()) {
      if (el instanceof HTMLVideoElement) {
        el.pause();
        el.removeAttribute("src");
        el.load();
      }
    }
    stockMediaByUrl.clear();
    for (const el of rawMediaByAssetId.values()) {
      if (el instanceof HTMLVideoElement) {
        el.pause();
        el.removeAttribute("src");
        el.load();
      }
    }
    rawMediaByAssetId.clear();
    canvasStream?.getTracks().forEach((track) => track.stop());
    combinedStream?.getTracks().forEach((track) => track.stop());
  };

  const activeVisualMode: VisualMode = options.visualMode ?? options.timeline.visualMode ?? "broll-type";
  const isPureKineticExport = activeVisualMode === "pure-kinetic";

  try {
    if (!isPureKineticExport) {
      if (options.bgMedia?.kind === "image") {
        loadedImage = await loadImageElement(options.bgMedia.objectUrl);
      } else if (options.bgMedia?.kind === "video") {
        loadedVideo = await loadVideoElement(options.bgMedia.objectUrl, range.startMs / 1000);
      }

      // Preload per-clip raw & stock B-roll media when no explicit bgMedia overrides
      if (!loadedImage && !loadedVideo) {
        const videoTrack = options.timeline.tracks.find((t) => !t.muted && t.kind === "video");
        const seenStockUrls = new Set<string>();
        const seenRawIds = new Set<string>();
        for (const clip of videoTrack?.clips ?? []) {
          if (options.signal?.aborted) break;
          if (clip.endMs < range.startMs || clip.startMs > range.endMs) continue;

          const rawId =
            clip.rawAssetId || (typeof clip.params.rawAssetId === "string" ? clip.params.rawAssetId : "");
          const rawItem = rawId ? options.rawMediaRegistry?.[rawId] : undefined;
          if (rawItem && !seenRawIds.has(rawItem.id)) {
            seenRawIds.add(rawItem.id);
            if (rawItem.kind === "image") {
              const img = await loadImageElement(rawItem.objectUrl);
              if (img) rawMediaByAssetId.set(rawItem.id, img);
            } else {
              const clipSrcStartMs =
                typeof clip.sourceStartMs === "number"
                  ? clip.sourceStartMs
                  : Number(clip.params.sourceStartMs ?? 0);
              const vid = await loadVideoElement(rawItem.objectUrl, Math.max(0, clipSrcStartMs / 1000));
              if (vid) rawMediaByAssetId.set(rawItem.id, vid);
            }
            continue;
          }

          const asset = clipToStockMediaAsset(clip);
          if (!asset) continue;
          const proxied = buildProxiedMediaUrl(asset.mediaUrl);
          if (!proxied || seenStockUrls.has(proxied)) continue;
          seenStockUrls.add(proxied);
          if (asset.type === "image") {
            const img = await loadImageElement(proxied);
            if (img) stockMediaByUrl.set(proxied, img);
          } else {
            const vid = await loadVideoElement(proxied, 0);
            if (vid) stockMediaByUrl.set(proxied, vid);
          }
        }
      }
    }

    if (options.signal?.aborted) {
      throw new DOMException("Export canceled", "AbortError");
    }

    const exportSfxCues =
      options.includeAudio !== false
        ? collectExportSfxCues(options.timeline, range.startMs, range.endMs)
        : [];
    const wantsSong = Boolean(options.sessionSongUrl && options.includeAudio !== false);
    const wantsSfx = exportSfxCues.length > 0;
    let songDecodeFailed = false;

    if (wantsSong || wantsSfx) {
      const AudioCtxCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtxCtor) {
        try {
          audioCtx = new AudioCtxCtor();
          audioDest = audioCtx.createMediaStreamDestination();
          exportAudioMasterGain = audioCtx.createGain();
          exportAudioMasterGain.gain.setValueAtTime(1, audioCtx.currentTime);
          exportAudioMasterGain.connect(audioDest);

          if (wantsSong && options.sessionSongUrl) {
            try {
              const resp = await fetch(options.sessionSongUrl);
              const buf = await resp.arrayBuffer();
              const decoded = await audioCtx.decodeAudioData(buf.slice(0));
              audioSource = audioCtx.createBufferSource();
              audioSource.buffer = decoded;
              audioSource.connect(exportAudioMasterGain);
            } catch {
              audioSource = null;
              songDecodeFailed = true;
            }
          }

          hasAudio = Boolean(audioSource) || wantsSfx;
          if (!hasAudio) {
            if (audioCtx.state !== "closed") {
              void audioCtx.close().catch(() => {});
            }
            audioCtx = null;
            audioDest = null;
          }
        } catch {
          if (audioCtx && audioCtx.state !== "closed") {
            void audioCtx.close().catch(() => {});
          }
          audioCtx = null;
          audioSource = null;
          audioDest = null;
          hasAudio = false;
          if (wantsSong) {
            songDecodeFailed = true;
          }
        }
      } else if (wantsSong) {
        songDecodeFailed = true;
      }
    }

    if (wantsSong && songDecodeFailed) {
      audioWarning =
        hasAudio && wantsSfx
          ? "Song audio could not be decoded — exported timeline SFX without song track."
          : "Song audio could not be decoded — video exported silently.";
    }

    if (options.signal?.aborted) {
      throw new DOMException("Export canceled", "AbortError");
    }

    // Preload all Step 2B Google Fonts presets before frame 0 so Canvas uses real typography
    const fontLoads: Array<Promise<void>> = [
      loadFontReady("Instrument Serif", 400),
      loadFontReady('italic 400 48px "Instrument Serif"'),
      loadFontReady("Playfair Display", 700),
      loadFontReady('italic 600 48px "Playfair Display"'),
      loadFontReady("IBM Plex Mono", 500),
      loadFontReady("Plus Jakarta Sans", 700),
    ];
    for (const presetItem of Object.values(TYPOGRAPHY_PRESETS)) {
      fontLoads.push(loadFontReady(presetItem.fontFamily, presetItem.weight));
    }
    await Promise.all(fontLoads);

    // Pre-warm grain pattern & frame 0 offscreen sprites before starting MediaRecorder
    getCachedGrainPattern(ctx, grainTile);
    drawExportFrame({
      ctx,
      w: preset.width,
      h: preset.height,
      playheadMs: range.startMs,
      timeline: options.timeline,
      templateMap,
      grainTile,
      visualMode: activeVisualMode,
      backdropMeta: options.backdropMeta,
      loadedImage,
      loadedVideo,
      stockMediaByUrl,
      rawMediaByAssetId,
      trackLabel,
      showTitleHud: Boolean(options.showTitleHud),
      disablePerWordBlur: true,
    });

    // Prefer manual frame push (captureStream(0) + requestFrame() per frame) so Chromium encodes at steady ~30fps
    let supportsManualRequestFrame = false;
    canvasStream = canvas.captureStream(0);
    const probeVideoTrack = canvasStream.getVideoTracks()[0] as
      | (MediaStreamTrack & { requestFrame?: () => void })
      | undefined;
    if (probeVideoTrack && typeof probeVideoTrack.requestFrame === "function") {
      supportsManualRequestFrame = true;
    } else {
      canvasStream.getTracks().forEach((track) => track.stop());
      canvasStream = canvas.captureStream(EXPORT_FPS);
    }

    const tracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];
    if (hasAudio && audioDest) {
      tracks.push(...audioDest.stream.getAudioTracks());
    }
    combinedStream = new MediaStream(tracks);

    const recorderOptions: MediaRecorderOptions = {
      videoBitsPerSecond: 2_800_000,
    };
    if (format.mimeType) {
      recorderOptions.mimeType = format.mimeType;
    }
    if (hasAudio) {
      recorderOptions.audioBitsPerSecond = 128_000;
    }

    try {
      recorder = new MediaRecorder(combinedStream, recorderOptions);
    } catch {
      recorder = format.mimeType
        ? new MediaRecorder(combinedStream, { mimeType: format.mimeType })
        : new MediaRecorder(combinedStream);
    }

    const activeMimeType = recorder.mimeType || format.mimeType || "video/webm";
    const activeExtension = mimeToExtension(activeMimeType);
    const chunks: BlobPart[] = [];
    let actualMeasuredDurationMs = range.durationMs;

    const resultPromise = new Promise<ExportResult>((resolve, reject) => {
      if (!recorder) {
        reject(new Error("MediaRecorder failed to initialize."));
        return;
      }

      const abortHandler = () => {
        try {
          if (recorder && recorder.state !== "inactive") recorder.stop();
        } catch {
          // Ignore stop errors
        }
        stopResources();
        reject(new DOMException("Export canceled", "AbortError"));
      };

      if (options.signal) {
        options.signal.addEventListener("abort", abortHandler, { once: true });
      }

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };

      recorder.onerror = () => {
        options.signal?.removeEventListener("abort", abortHandler);
        stopResources();
        reject(new Error("MediaRecorder encountered an error while encoding video."));
      };

      recorder.onstop = () => {
        options.signal?.removeEventListener("abort", abortHandler);
        if (options.signal?.aborted) {
          stopResources();
          reject(new DOMException("Export canceled", "AbortError"));
          return;
        }
        stopResources();
        const blob = new Blob(chunks, { type: activeMimeType });
        if (blob.size === 0) {
          reject(new Error("Export produced an empty video file. Try a shorter range or another browser."));
          return;
        }
        const objectUrl = URL.createObjectURL(blob);
        const fileName = sanitizeExportFileName(options.fileBaseName ?? "framevault-edit", activeExtension);
        resolve({
          blob,
          objectUrl,
          fileName,
          mimeType: activeMimeType,
          extension: activeExtension,
          durationMs: range.durationMs,
          actualMeasuredDurationMs,
          hasAudio,
          ...(audioWarning ? { audioWarning } : {}),
        });
      };
    });

    if (loadedVideo) {
      void loadedVideo.play().catch(() => {});
    }

    if (hasAudio && audioCtx && audioCtx.state === "suspended") {
      let resumeFailed = false;
      try {
        await audioCtx.resume();
      } catch {
        resumeFailed = true;
      }
      if (resumeFailed || (audioCtx.state as AudioContextState) !== "running") {
        audioWarning = wantsSong
          ? "Song audio could not be decoded or resumed — video exported silently."
          : "AudioContext failed to resume — SFX audio may be silent.";
      }
    }

    recorder.start(250);
    const targetDurSec = range.durationMs / 1000;
    const audioStartTime = audioCtx ? audioCtx.currentTime : 0;

    if (hasAudio && audioCtx && exportAudioMasterGain && targetDurSec > 0.05) {
      try {
        exportAudioMasterGain.gain.setValueAtTime(1, audioStartTime + Math.max(0, targetDurSec - 0.03));
        exportAudioMasterGain.gain.linearRampToValueAtTime(0, audioStartTime + targetDurSec);
      } catch {
        // Ignore gain ramp errors
      }
    }

    // Keep Web Audio clock continuous for exact targetDurSec, stopping sample-accurately on end
    if (hasAudio && audioCtx && exportAudioMasterGain) {
      try {
        const silentBuf = audioCtx.createBuffer(1, audioCtx.sampleRate, audioCtx.sampleRate);
        const silentSrc = audioCtx.createBufferSource();
        silentSrc.buffer = silentBuf;
        silentSrc.loop = true;
        const zeroGain = audioCtx.createGain();
        zeroGain.gain.value = 0;
        silentSrc.connect(zeroGain);
        zeroGain.connect(exportAudioMasterGain);
        silentSrc.start(audioStartTime);
        silentSrc.stop(audioStartTime + targetDurSec);
        silentKeepaliveSource = silentSrc;
      } catch {
        // Ignore silent keepalive creation failure
      }
    }

    if (hasAudio && audioCtx && audioSource && audioSource.buffer) {
      const audioOffsetMs = Math.max(0, Math.round(options.timeline.audioOffsetMs ?? 0));
      const startOffsetSec = (audioOffsetMs + range.startMs) / 1000;
      const remainingSec = audioSource.buffer.duration - startOffsetSec;
      if (remainingSec < 0.05) {
        audioWarning = `Song ended before this export offset (${formatExportClock(Math.round(startOffsetSec * 1000))} past ${formatExportClock(Math.round(audioSource.buffer.duration * 1000))} track end) — exporting video without song audio.`;
      } else {
        if (remainingSec + 0.25 < targetDurSec) {
          audioWarning = `Song audio ends ${remainingSec.toFixed(1)}s into this ${targetDurSec.toFixed(1)}s export — remainder continues silently.`;
        }
        const playDurSec = Math.min(targetDurSec, remainingSec);
        audioSource.start(audioStartTime, startOffsetSec, playDurSec);
        audioSource.stop(audioStartTime + playDurSec);
      }
    }
    if (hasAudio && audioCtx && exportAudioMasterGain && exportSfxCues.length > 0) {
      cleanupExportSfx = sfxEngine.scheduleExportSfxToDestination(audioCtx, exportAudioMasterGain, exportSfxCues);
    }

    const startedAt = performance.now();
    const frameIntervalMs = 1000 / EXPORT_FPS;
    let lastDrawAt = -frameIntervalMs;
    let lastActiveClipId: string | null = null;
    let finishedLoop = false;
    const canvasVideoTrack = canvasStream?.getVideoTracks()[0] as
      | (MediaStreamTrack & { requestFrame?: () => void })
      | undefined;
    if (supportsManualRequestFrame) {
      try {
        canvasVideoTrack?.requestFrame?.();
      } catch {
        // Ignore frame 0 request quirk
      }
    }

    const tick = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (timerId) {
        window.clearTimeout(timerId);
        timerId = 0;
      }
      if (finishedLoop || options.signal?.aborted) return;

      const now = performance.now();
      const elapsedMs = Math.min(range.durationMs, Math.max(0, now - startedAt));
      const playheadMs = range.startMs + elapsedMs;
      const reachedEnd = elapsedMs >= range.durationMs;

      if (now - lastDrawAt >= frameIntervalMs - 2 || reachedEnd) {
        lastDrawAt = now;
        if (loadedVideo && loadedVideo.readyState >= 2) {
          const targetSec = playheadMs / 1000;
          if (Math.abs(loadedVideo.currentTime - targetSec) > 0.35) {
            try {
              const dur =
                Number.isFinite(loadedVideo.duration) && loadedVideo.duration > 0 ? loadedVideo.duration : 0;
              loadedVideo.currentTime = dur > 0 ? targetSec % dur : targetSec;
            } catch {
              // Ignore seek errors
            }
          }
        }
        // Keep active per-clip raw & stock videos synced with exact sourceStartMs + cut-boundary seeks
        if (!loadedImage && !loadedVideo && (rawMediaByAssetId.size > 0 || stockMediaByUrl.size > 0)) {
          const vTrack = options.timeline.tracks.find((t) => !t.muted && t.kind === "video");
          const activeClip = vTrack?.clips.find((c) => playheadMs >= c.startMs && playheadMs <= c.endMs);
          const clipChanged = (activeClip?.id ?? null) !== lastActiveClipId;
          lastActiveClipId = activeClip?.id ?? null;

          const activeRawId =
            activeClip?.rawAssetId ||
            (typeof activeClip?.params.rawAssetId === "string" ? activeClip.params.rawAssetId : "");
          const activeAsset = clipToStockMediaAsset(activeClip);
          const activeProxied = !activeRawId && activeAsset ? buildProxiedMediaUrl(activeAsset.mediaUrl) : "";

          const sourceStartMs =
            typeof activeClip?.sourceStartMs === "number"
              ? activeClip.sourceStartMs
              : Number(activeClip?.params.sourceStartMs ?? 0);
          const targetRawSec = Math.max(
            0,
            (Math.max(0, sourceStartMs) + Math.max(0, playheadMs - (activeClip?.startMs ?? 0))) / 1000
          );

          for (const [assetId, mediaEl] of rawMediaByAssetId.entries()) {
            if (!(mediaEl instanceof HTMLVideoElement)) continue;
            if (assetId === activeRawId) {
              const dur =
                Number.isFinite(mediaEl.duration) && mediaEl.duration > 0 ? mediaEl.duration : 0;
              const wrappedSec = dur > 0 ? targetRawSec % dur : targetRawSec;
              if (clipChanged || mediaEl.paused || Math.abs(mediaEl.currentTime - wrappedSec) > 0.35) {
                try {
                  mediaEl.currentTime = wrappedSec;
                } catch {
                  // Ignore seek errors
                }
              }
              if (mediaEl.paused) {
                void mediaEl.play().catch(() => {});
              }
            } else if (!mediaEl.paused) {
              mediaEl.pause();
            }
          }

          for (const [url, mediaEl] of stockMediaByUrl.entries()) {
            if (!(mediaEl instanceof HTMLVideoElement)) continue;
            if (url === activeProxied) {
              const targetSec = Math.max(0, (playheadMs - (activeClip?.startMs ?? 0)) / 1000);
              const dur =
                Number.isFinite(mediaEl.duration) && mediaEl.duration > 0 ? mediaEl.duration : 0;
              const wrappedSec = dur > 0 ? targetSec % dur : targetSec;
              if (clipChanged || mediaEl.paused || Math.abs(mediaEl.currentTime - wrappedSec) > 0.45) {
                try {
                  mediaEl.currentTime = wrappedSec;
                } catch {
                  // Ignore seek errors
                }
              }
              if (mediaEl.paused) {
                void mediaEl.play().catch(() => {});
              }
            } else if (!mediaEl.paused) {
              mediaEl.pause();
            }
          }
        }

        drawExportFrame({
          ctx,
          w: preset.width,
          h: preset.height,
          playheadMs,
          timeline: options.timeline,
          templateMap,
          grainTile,
          visualMode: activeVisualMode,
          backdropMeta: options.backdropMeta,
          loadedImage,
          loadedVideo,
          stockMediaByUrl,
          rawMediaByAssetId,
          trackLabel,
          showTitleHud: Boolean(options.showTitleHud),
          disablePerWordBlur: true,
        });
        if (supportsManualRequestFrame || reachedEnd) {
          try {
            canvasVideoTrack?.requestFrame?.();
          } catch {
            // Ignore requestFrame quirks
          }
        }
        options.onProgress?.({
          progress: Math.min(1, elapsedMs / range.durationMs),
          elapsedMs,
          totalMs: range.durationMs,
          phase: reachedEnd ? "finalizing" : "recording",
        });
      }

      if (reachedEnd) {
        finishedLoop = true;
        // Stop audio tracks right at target end so audio duration never overhangs video
        stopAudioNodes();
        tailTimerId = window.setTimeout(() => {
          actualMeasuredDurationMs = Math.round(performance.now() - startedAt);
          if (recorder && recorder.state !== "inactive") {
            recorder.stop();
          }
        }, 30);
        return;
      }

      rafId = requestAnimationFrame(tick);
      timerId = window.setTimeout(tick, Math.ceil(frameIntervalMs));
    };

    rafId = requestAnimationFrame(tick);
    return await resultPromise;
  } catch (err) {
    stopResources();
    throw err;
  }
}
