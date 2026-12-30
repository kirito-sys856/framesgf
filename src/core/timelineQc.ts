import type { SessionRawMediaItem, TimelineClip, TimelineState } from "../schemas/timeline.ts";

/** Media-aware static-hold thresholds to prevent false alarms on continuous A-roll video. */
export const STATIC_HOLD_IMAGE_OR_TEXT_MS = 4_500;
export const STATIC_HOLD_VIDEO_MS = 9_000;
export const VISUAL_GAP_THRESHOLD_MS = 1_000;
export const CONSECUTIVE_REPEAT_THRESHOLD = 3;

export type TimelineQcIssueKind = "static_hold" | "variety_repeat" | "visual_gap";

export interface TimelineQcIssue {
  id: string;
  kind: TimelineQcIssueKind;
  severity: "warn" | "info";
  trackId: string;
  clipId: string | null;
  startMs: number;
  endMs: number;
  mediaClass?: "text" | "image" | "video" | "motion";
  label: string;
  detail: string;
}

export interface TimelineQcResult {
  issues: TimelineQcIssue[];
  summary: {
    staticHolds: number;
    varietyWarnings: number;
    visualGaps: number;
    total: number;
  };
}

export type MotionEasingPresetId =
  | "editorial-ease"
  | "snappy-pop"
  | "settle-out"
  | "anticipate-in"
  | "linear-drift";

export interface MotionEasingPreset {
  id: MotionEasingPresetId;
  label: string;
  cssBezier: string;
  useCase: string;
  evaluate: (t: number) => number;
}

function clamp01(t: number): number {
  if (!Number.isFinite(t)) return 0;
  return Math.max(0, Math.min(1, t));
}

export const MOTION_EASING_PRESETS: ReadonlyArray<MotionEasingPreset> = [
  {
    id: "editorial-ease",
    label: "Editorial Ease",
    cssBezier: "cubic-bezier(0.22, 1, 0.36, 1)",
    useCase: "Lyric slides & calm push-ins",
    evaluate: (t) => {
      const x = clamp01(t);
      return 1 - (1 - x) ** 3.2;
    },
  },
  {
    id: "snappy-pop",
    label: "Snappy Pop",
    cssBezier: "cubic-bezier(0.34, 1.56, 0.64, 1)",
    useCase: "Drop hits & hook accents",
    evaluate: (t) => {
      const x = clamp01(t);
      const c1 = 1.70158;
      const c3 = c1 + 1;
      return 1 + c3 * (x - 1) ** 3 + c1 * (x - 1) ** 2;
    },
  },
  {
    id: "settle-out",
    label: "Settle Out",
    cssBezier: "cubic-bezier(0.16, 1, 0.3, 1)",
    useCase: "Outro cards & gentle stops",
    evaluate: (t) => {
      const x = clamp01(t);
      return x === 1 ? 1 : 1 - 2 ** (-10 * x);
    },
  },
  {
    id: "anticipate-in",
    label: "Anticipate In",
    cssBezier: "cubic-bezier(0.68, -0.25, 0.27, 1.25)",
    useCase: "Pre-cut whips & callouts",
    evaluate: (t) => {
      const x = clamp01(t);
      const c1 = 1.2;
      const c3 = c1 + 1;
      return c3 * x ** 3 - c1 * x ** 2;
    },
  },
  {
    id: "linear-drift",
    label: "Linear Drift",
    cssBezier: "linear",
    useCase: "Constant slow Ken Burns",
    evaluate: (t) => clamp01(t),
  },
];

export function getMotionEasingPreset(id: MotionEasingPresetId): MotionEasingPreset {
  return MOTION_EASING_PRESETS.find((p) => p.id === id) ?? MOTION_EASING_PRESETS[0];
}

function getMotionCoverageMs(clip: TimelineClip, motionClips: TimelineClip[]): number {
  let covered = 0;
  for (const m of motionClips) {
    const intensity = Number(m.params.intensity ?? 0.5);
    if (!Number.isFinite(intensity) || intensity < 0.12) continue;
    const overlapStart = Math.max(clip.startMs, m.startMs);
    const overlapEnd = Math.min(clip.endMs, m.endMs);
    if (overlapEnd > overlapStart) {
      covered += overlapEnd - overlapStart;
    }
  }
  return Math.min(clip.endMs - clip.startMs, covered);
}

function classifyVideoClipMedia(
  clip: TimelineClip,
  rawMediaRegistry?: Record<string, SessionRawMediaItem>
): "video" | "image" {
  if (clip.rawAssetId && rawMediaRegistry?.[clip.rawAssetId]) {
    return rawMediaRegistry[clip.rawAssetId].kind === "video" ? "video" : "image";
  }
  const paramKind = String(clip.params.mediaKind ?? "").toLowerCase();
  if (paramKind === "video") return "video";
  if (paramKind === "image" || paramKind === "photo" || paramKind === "still") return "image";

  const stockKind = String(clip.params.stockMediaKind ?? "").toLowerCase();
  if (stockKind === "video") return "video";
  if (stockKind === "image" || stockKind === "photo") return "image";

  // Remote stock clip URLs carrying mp4/webm indicate continuous video; otherwise treat as static card/layout.
  const mediaUrl = String(clip.params.stockVideoUrl ?? clip.params.mediaUrl ?? "").toLowerCase();
  if (/\.(mp4|webm|mov)(\?|$)/.test(mediaUrl)) return "video";
  if (clip.params.stockPhotoUrl || clip.params.imageUrl) return "image";

  return "image";
}

function mergeIntervals(intervals: Array<{ startMs: number; endMs: number }>): Array<{ startMs: number; endMs: number }> {
  const valid = intervals
    .filter((i) => i.endMs > i.startMs)
    .sort((a, b) => a.startMs - b.startMs);
  if (valid.length === 0) return [];
  const merged: Array<{ startMs: number; endMs: number }> = [{ ...valid[0] }];
  for (let i = 1; i < valid.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = valid[i];
    if (curr.startMs <= prev.endMs) {
      prev.endMs = Math.max(prev.endMs, curr.endMs);
    } else {
      merged.push({ ...curr });
    }
  }
  return merged;
}

/**
 * Pure-code anti-static and pacing QC analyzer.
 * Uses media-aware thresholds:
 * - Static images & text cards: > 4.5s without motion overlay
 * - Continuous video clips: > 9.0s without motion overlay (avoids false alarms on talking-head A-roll)
 */
export function runTimelineQc(
  timeline: TimelineState,
  rawMediaRegistry?: Record<string, SessionRawMediaItem>
): TimelineQcResult {
  const issues: TimelineQcIssue[] = [];
  const isPureKinetic = (timeline.visualMode ?? "broll-type") === "pure-kinetic";

  const motionClips: TimelineClip[] = [];
  for (const track of timeline.tracks) {
    if (track.muted) continue;
    if (track.id === "trk_motion" || track.name.toLowerCase().includes("motion")) {
      motionClips.push(...track.clips);
    }
  }

  // 1. Media-aware static-hold checks on unmuted text and video tracks
  for (const track of timeline.tracks) {
    if (track.muted) continue;
    if (track.kind !== "text" && track.kind !== "video") continue;

    for (const clip of track.clips) {
      const durationMs = clip.endMs - clip.startMs;
      if (durationMs <= 0) continue;
      if (track.kind === "text" && clip.kineticMeta?.isEndTag) continue;

      const mediaClass: "text" | "image" | "video" =
        track.kind === "text" ? "text" : classifyVideoClipMedia(clip, rawMediaRegistry);

      const thresholdMs =
        mediaClass === "video" ? STATIC_HOLD_VIDEO_MS : STATIC_HOLD_IMAGE_OR_TEXT_MS;

      if (durationMs <= thresholdMs) continue;

      const motionCoverage = getMotionCoverageMs(clip, motionClips);
      if (motionCoverage / durationMs >= 0.4) continue;

      const sec = (durationMs / 1000).toFixed(1);
      const limitSec = (thresholdMs / 1000).toFixed(1);
      issues.push({
        id: `hold_${clip.id}`,
        kind: "static_hold",
        severity: mediaClass === "video" ? "info" : "warn",
        trackId: track.id,
        clipId: clip.id,
        startMs: clip.startMs,
        endMs: clip.endMs,
        mediaClass,
        label: clip.label || (mediaClass === "text" ? "Text card" : mediaClass === "video" ? "Video clip" : "Image card"),
        detail:
          mediaClass === "video"
            ? `${sec}s continuous video (> ${limitSec}s) — add a cut, zoom, or B-roll cutaway if energy dips.`
            : `${sec}s static ${mediaClass} hold (> ${limitSec}s) — trim or add motion easing.`,
      });
    }
  }

  // 2. Repeated consecutive compositions on text tracks
  for (const track of timeline.tracks) {
    if (track.muted || track.kind !== "text") continue;
    const sorted = [...track.clips]
      .filter((c) => !c.kineticMeta?.isEndTag)
      .sort((a, b) => a.startMs - b.startMs);
    let runValue = "";
    let runClips: TimelineClip[] = [];

    const flush = () => {
      if (runValue && runClips.length >= CONSECUTIVE_REPEAT_THRESHOLD) {
        const first = runClips[0];
        const last = runClips[runClips.length - 1];
        issues.push({
          id: `repeat_comp_${first.id}`,
          kind: "variety_repeat",
          severity: "info",
          trackId: track.id,
          clipId: first.id,
          startMs: first.startMs,
          endMs: last.endMs,
          mediaClass: "text",
          label: `${runClips.length}× "${runValue}"`,
          detail: `${runClips.length} consecutive text clips share "${runValue}". Vary composition or pacing.`,
        });
      }
      runValue = "";
      runClips = [];
    };

    for (const clip of sorted) {
      const comp = String(
        clip.kineticMeta?.composition ?? clip.params.kineticComposition ?? ""
      ).trim();
      if (!comp) {
        flush();
        continue;
      }
      if (comp === runValue) {
        runClips.push(clip);
      } else {
        flush();
        runValue = comp;
        runClips = [clip];
      }
    }
    flush();
  }

  // 3. Repeated consecutive motion types on motion overlay track
  for (const track of timeline.tracks) {
    if (track.muted || (!track.id.includes("motion") && !track.name.toLowerCase().includes("motion"))) {
      continue;
    }
    const sorted = [...track.clips].sort((a, b) => a.startMs - b.startMs);
    let runValue = "";
    let runClips: TimelineClip[] = [];

    const flush = () => {
      if (runValue && runClips.length >= CONSECUTIVE_REPEAT_THRESHOLD) {
        const first = runClips[0];
        const last = runClips[runClips.length - 1];
        issues.push({
          id: `repeat_motion_${first.id}`,
          kind: "variety_repeat",
          severity: "info",
          trackId: track.id,
          clipId: first.id,
          startMs: first.startMs,
          endMs: last.endMs,
          mediaClass: "motion",
          label: `${runClips.length}× "${runValue}"`,
          detail: `${runClips.length} consecutive motion cues repeat "${runValue}". Mix easing or direction.`,
        });
      }
      runValue = "";
      runClips = [];
    };

    for (const clip of sorted) {
      const mType = String(clip.params.motionType ?? "").trim();
      if (!mType) {
        flush();
        continue;
      }
      if (mType === runValue) {
        runClips.push(clip);
      } else {
        flush();
        runValue = mType;
        runClips = [clip];
      }
    }
    flush();
  }

  // 4. Empty visual gaps >= 1.0s
  const visualIntervals: Array<{ startMs: number; endMs: number }> = [];
  for (const track of timeline.tracks) {
    if (track.muted) continue;
    if (isPureKinetic ? track.kind === "text" : track.kind === "video" || track.kind === "text") {
      for (const clip of track.clips) {
        visualIntervals.push({
          startMs: Math.max(0, clip.startMs),
          endMs: Math.min(timeline.durationMs, clip.endMs),
        });
      }
    }
  }

  if (timeline.durationMs >= VISUAL_GAP_THRESHOLD_MS) {
    const merged = mergeIntervals(visualIntervals);
    let cursor = 0;
    for (const span of merged) {
      if (span.startMs - cursor >= VISUAL_GAP_THRESHOLD_MS) {
        issues.push({
          id: `gap_${cursor}_${span.startMs}`,
          kind: "visual_gap",
          severity: "info",
          trackId: isPureKinetic ? "trk_text" : "trk_video",
          clipId: null,
          startMs: cursor,
          endMs: span.startMs,
          label: `Empty gap (${((span.startMs - cursor) / 1000).toFixed(1)}s)`,
          detail: isPureKinetic
            ? "No lyric/text card covers this window."
            : "No video or text clip covers this window.",
        });
      }
      cursor = Math.max(cursor, span.endMs);
    }
    if (timeline.durationMs - cursor >= VISUAL_GAP_THRESHOLD_MS) {
      issues.push({
        id: `gap_${cursor}_${timeline.durationMs}`,
        kind: "visual_gap",
        severity: "info",
        trackId: isPureKinetic ? "trk_text" : "trk_video",
        clipId: null,
        startMs: cursor,
        endMs: timeline.durationMs,
        label: `Trailing gap (${((timeline.durationMs - cursor) / 1000).toFixed(1)}s)`,
        detail: "Timeline ends with empty visual space.",
      });
    }
  }

  issues.sort((a, b) => a.startMs - b.startMs);

  const staticHolds = issues.filter((i) => i.kind === "static_hold").length;
  const varietyWarnings = issues.filter((i) => i.kind === "variety_repeat").length;
  const visualGaps = issues.filter((i) => i.kind === "visual_gap").length;

  return {
    issues,
    summary: {
      staticHolds,
      varietyWarnings,
      visualGaps,
      total: issues.length,
    },
  };
}
