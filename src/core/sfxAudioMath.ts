import type { TimelineClip, TimelineState } from "../schemas/timeline.ts";

export type SynthSfxCategory =
  | "whoosh"
  | "riser"
  | "impact"
  | "chime"
  | "click"
  | "foley"
  | "glitch"
  | "silence";

export interface NormalizedSfxPlaybackParams {
  category: SynthSfxCategory;
  durationMs: number;
  fadeInMs: number;
  fadeOutMs: number;
  volumeDb: number;
  pan: number;
  intensity: number;
  muted: boolean;
}

const VALID_SFX_CATEGORIES = new Set<SynthSfxCategory>([
  "whoosh",
  "riser",
  "impact",
  "chime",
  "click",
  "foley",
  "glitch",
  "silence",
]);

/**
 * Converts dB volume + 0..1 intensity into a safe, subtle linear gain multiplier
 * using exact acoustic dB conversion (10 ** (db / 20)) with headroom scaling.
 * Clamped to <= 0.55 so stacked cues don't overdrive the master limiter.
 */
export function dbToLinearGain(volumeDb: number, intensity = 0.7): number {
  const safeDb = Number.isFinite(volumeDb) ? Math.max(-60, Math.min(6, volumeDb)) : -8;
  const safeIntensity = Number.isFinite(intensity) ? Math.max(0.05, Math.min(1, intensity)) : 0.7;
  if (safeDb <= -59.5) return 0;
  const linear = Math.pow(10, safeDb / 20);
  // 0dB at intensity=1 maps to ~0.35 linear; +6dB clamps safely to 0.55
  return Number(Math.max(0, Math.min(0.55, linear * safeIntensity * 0.35)).toFixed(4));
}

/**
 * Attenuates overlapping voices via equal-power sqrt scaling so 3 stacked SFX
 * cues never clip raw HTMLAudioElement outputs outside the Web Audio limiter.
 */
export function computePolyphonyGainScale(activeVoices: number): number {
  const count = Math.max(1, Math.floor(Number.isFinite(activeVoices) ? activeVoices : 1));
  return Number((1 / Math.sqrt(count)).toFixed(4));
}

export function clampPan(pan: number): number {
  if (!Number.isFinite(pan)) return 0;
  return Math.max(-1, Math.min(1, pan));
}

/**
 * Guarantees fade-in and fade-out durations never overlap or exceed clip length.
 */
export function computeFadeEnvelope(
  durationMs: number,
  fadeInMs: number,
  fadeOutMs: number
): { durationSec: number; fadeInSec: number; fadeOutSec: number } {
  const safeDurMs = Math.max(40, Math.min(15_000, Number.isFinite(durationMs) ? durationMs : 400));
  const rawIn = Math.max(0, Number.isFinite(fadeInMs) ? fadeInMs : 12);
  const rawOut = Math.max(0, Number.isFinite(fadeOutMs) ? fadeOutMs : 60);

  let fadeIn = rawIn;
  let fadeOut = rawOut;
  const total = fadeIn + fadeOut;
  if (total > safeDurMs * 0.96) {
    const scale = (safeDurMs * 0.96) / Math.max(1, total);
    fadeIn *= scale;
    fadeOut *= scale;
  }

  return {
    durationSec: Number((safeDurMs / 1000).toFixed(4)),
    fadeInSec: Number((Math.max(4, fadeIn) / 1000).toFixed(4)),
    fadeOutSec: Number((Math.max(8, fadeOut) / 1000).toFixed(4)),
  };
}

function inferCategoryFromLabel(label: string): SynthSfxCategory {
  const low = label.toLowerCase();
  if (low.includes("whoosh") || low.includes("swipe") || low.includes("sweep")) return "whoosh";
  if (low.includes("riser") || low.includes("build") || low.includes("swell")) return "riser";
  if (low.includes("impact") || low.includes("hit") || low.includes("boom") || low.includes("drop")) return "impact";
  if (low.includes("chime") || low.includes("bell") || low.includes("ding") || low.includes("ping")) return "chime";
  if (low.includes("click") || low.includes("tick") || low.includes("snap") || low.includes("tap")) return "click";
  if (low.includes("glitch") || low.includes("zap")) return "glitch";
  if (low.includes("silence")) return "silence";
  return "foley";
}

export function normalizeSfxParams(clip: TimelineClip): NormalizedSfxPlaybackParams {
  const rawCat = typeof clip.params.category === "string" ? clip.params.category.toLowerCase() : "";
  const category: SynthSfxCategory = VALID_SFX_CATEGORIES.has(rawCat as SynthSfxCategory)
    ? (rawCat as SynthSfxCategory)
    : inferCategoryFromLabel(clip.label);

  const clipDur = Math.max(60, clip.endMs - clip.startMs);
  const defaultFadeIn = category === "riser" ? Math.round(clipDur * 0.7) : category === "click" ? 4 : 18;
  const defaultFadeOut = category === "impact" || category === "chime" ? Math.round(clipDur * 0.65) : 90;

  return {
    category,
    durationMs: clipDur,
    fadeInMs: typeof clip.params.fadeInMs === "number" ? clip.params.fadeInMs : defaultFadeIn,
    fadeOutMs: typeof clip.params.fadeOutMs === "number" ? clip.params.fadeOutMs : defaultFadeOut,
    volumeDb: typeof clip.params.volumeDb === "number" ? clip.params.volumeDb : -6,
    pan: typeof clip.params.pan === "number" ? clampPan(clip.params.pan) : 0,
    intensity: typeof clip.params.intensity === "number" ? clip.params.intensity : 0.7,
    muted: Boolean(clip.params.muted),
  };
}

export interface ExportSfxCue {
  clipId: string;
  delaySec: number;
  params: NormalizedSfxPlaybackParams;
  linearGain: number;
}

/**
 * Returns active, unmuted SFX/audio track cues whose startMs lies within
 * [rangeStartMs, rangeEndMs), sorted chronologically with bounded durations.
 */
export function collectExportSfxCues(
  timeline: TimelineState,
  rangeStartMs: number,
  rangeEndMs: number
): ExportSfxCue[] {
  const safeStart = Number.isFinite(rangeStartMs) ? Math.max(0, rangeStartMs) : 0;
  const safeEnd = Number.isFinite(rangeEndMs) ? Math.max(safeStart, rangeEndMs) : safeStart;
  if (safeEnd <= safeStart) return [];

  const cues: ExportSfxCue[] = [];
  for (const track of timeline.tracks) {
    if (track.muted) continue;
    if (track.id !== "trk_sfx" && track.kind !== "sfx" && track.kind !== "audio") continue;

    for (const clip of track.clips) {
      if (clip.startMs < safeStart || clip.startMs >= safeEnd) continue;
      const params = normalizeSfxParams(clip);
      if (params.muted || params.category === "silence") continue;
      const linearGain = dbToLinearGain(params.volumeDb, params.intensity);
      if (linearGain <= 0.0005) continue;

      const remainingRangeMs = Math.max(60, Math.round(safeEnd - clip.startMs));
      const boundedDurationMs = Math.min(params.durationMs, remainingRangeMs);
      const delaySec = Number(((clip.startMs - safeStart) / 1000).toFixed(4));

      cues.push({
        clipId: clip.id,
        delaySec,
        params: {
          ...params,
          durationMs: boundedDurationMs,
        },
        linearGain,
      });
    }
  }

  cues.sort((a, b) => a.delaySec - b.delaySec);
  return cues;
}

/**
 * Returns SFX clips whose startMs was crossed during forward playback between
 * prevMs and nextMs. Includes exact startMs === 0 when starting from the beginning.
 */
export function findTriggeredSfxClips(
  clips: TimelineClip[],
  prevMs: number,
  nextMs: number,
  includeAtStart = false
): TimelineClip[] {
  if (nextMs < prevMs) return [];
  return clips.filter((clip) => {
    if (clip.params.muted) return false;
    if (includeAtStart && clip.startMs >= prevMs && clip.startMs <= nextMs) {
      return true;
    }
    return clip.startMs > prevMs && clip.startMs <= nextMs;
  });
}
