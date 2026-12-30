import type { TimelineClip, TimelinePatch, TimelineState } from "../schemas/timeline.ts";

export const DEFAULT_MIN_GAP_MS = 700;
export const DEFAULT_LOW_CPS_THRESHOLD = 7.5;
export const MIN_PADDED_CUE_DURATION_MS = 1_800;

export interface TranscriptCue {
  index: number;
  startMs: number;
  endMs: number;
  text: string;
  charsPerSec: number;
}

export interface EdlCutCandidate {
  id: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  confidence: "high" | "low";
  reason: "inter-cue-gap" | "low-cps-padded-cue";
  /** True only for clean inter-cue gaps; low-confidence padded cues always require manual review. */
  autoSelectable: boolean;
  label: string;
  detail: string;
  cueText?: string;
}

export interface EdlAnalysisResult {
  cues: TranscriptCue[];
  cuts: EdlCutCandidate[];
  stats: {
    totalCues: number;
    highConfidenceCuts: number;
    lowConfidenceFlags: number;
    estimatedHighConfSavingsMs: number;
  };
}

export interface RipplePatchResult {
  patch: TimelinePatch;
  affectedClipCount: number;
  removedClipCount: number;
  removedMs: number;
  newDurationMs: number;
  lockedTrackNames: string[];
  lockedOverhangMs: number;
  overhangWarning: string | null;
}

function parseTimestampMs(raw: string): number | null {
  const clean = raw.trim().replace(",", ".");
  // Matches HH:MM:SS.mmm or MM:SS.mmm
  const m = clean.match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?$/);
  if (!m) return null;
  const hours = m[1] ? parseInt(m[1], 10) : 0;
  const mins = parseInt(m[2], 10);
  const secs = parseInt(m[3], 10);
  const fracStr = (m[4] ?? "0").padEnd(3, "0").slice(0, 3);
  const ms = parseInt(fracStr, 10);
  if (!Number.isFinite(hours) || !Number.isFinite(mins) || !Number.isFinite(secs) || !Number.isFinite(ms)) {
    return null;
  }
  return ((hours * 60 + mins) * 60 + secs) * 1000 + ms;
}

function stripCaptionTags(text: string): string {
  return text
    .replace(/<[^>]+>/g, " ")
    .replace(/\{[^}]+\}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Parses .srt or .vtt transcript text into normalized TranscriptCue objects with CPS density.
 */
export function parseSrtOrVtt(rawText: string): TranscriptCue[] {
  const normalized = (rawText ?? "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const blocks = normalized.split(/\n{2,}/);
  const cues: TranscriptCue[] = [];

  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;
    if (/^WEBVTT\b/i.test(lines[0]) || /^NOTE\b/i.test(lines[0]) || /^STYLE\b/i.test(lines[0])) {
      continue;
    }

    const timingIdx = lines.findIndex((l) => l.includes("-->"));
    if (timingIdx < 0) continue;

    const timingLine = lines[timingIdx];
    const parts = timingLine.split("-->");
    if (parts.length < 2) continue;

    const startMs = parseTimestampMs(parts[0].trim().split(/\s+/)[0]);
    const endMs = parseTimestampMs(parts[1].trim().split(/\s+/)[0]);
    if (startMs === null || endMs === null || endMs <= startMs) continue;

    const text = stripCaptionTags(lines.slice(timingIdx + 1).join(" "));
    if (!text) continue;

    const durationSec = Math.max(0.05, (endMs - startMs) / 1000);
    const charsPerSec = Math.round((text.length / durationSec) * 10) / 10;

    cues.push({
      index: cues.length + 1,
      startMs,
      endMs,
      text,
      charsPerSec,
    });
  }

  cues.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  return cues.map((cue, idx) => ({ ...cue, index: idx + 1 }));
}

export interface DetectEdlOptions {
  minGapMs?: number;
  lowCpsThreshold?: number;
}

/**
 * Auto-caption-aware dead-air detector:
 * - Clean inter-cue gaps >= 0.7s -> confidence: "high", autoSelectable: true
 * - Padded Whisper/YouTube cues with low CPS density -> confidence: "low", autoSelectable: false
 *   (strictly manual review items; never auto-sliced mid-cue).
 */
export function detectEdlCuts(
  rawOrCues: string | TranscriptCue[],
  options: DetectEdlOptions = {}
): EdlAnalysisResult {
  const cues = typeof rawOrCues === "string" ? parseSrtOrVtt(rawOrCues) : [...rawOrCues].sort((a, b) => a.startMs - b.startMs);
  const minGapMs = Math.max(200, options.minGapMs ?? DEFAULT_MIN_GAP_MS);
  const lowCpsThreshold = Math.max(2, options.lowCpsThreshold ?? DEFAULT_LOW_CPS_THRESHOLD);

  const cuts: EdlCutCandidate[] = [];

  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    const cueDurMs = cue.endMs - cue.startMs;
    const words = cue.text.split(/\s+/).filter(Boolean);

    // 1. Auto-caption padded-cue heuristic (low CPS or very short phrase stretched >= 3s)
    const isLowCps = cueDurMs >= MIN_PADDED_CUE_DURATION_MS && cue.charsPerSec < lowCpsThreshold;
    const isStretchedShortPhrase = cueDurMs >= 3_000 && words.length <= 4;
    if (isLowCps || isStretchedShortPhrase) {
      cuts.push({
        id: `edl_cps_${cue.index}_${cue.startMs}`,
        startMs: cue.startMs,
        endMs: cue.endMs,
        durationMs: cueDurMs,
        confidence: "low",
        reason: "low-cps-padded-cue",
        autoSelectable: false,
        label: `Review padded cue #${cue.index} (${cue.charsPerSec.toFixed(1)} ch/s)`,
        detail: `"${cue.text.slice(0, 48)}${cue.text.length > 48 ? "…" : ""}" spans ${(cueDurMs / 1000).toFixed(1)}s — Whisper/YouTube auto-captions often hide silence inside low-density cues. Trim manually; never auto-sliced.`,
        cueText: cue.text,
      });
    }

    // 2. Clean inter-cue silence gap >= minGapMs
    if (i < cues.length - 1) {
      const next = cues[i + 1];
      const gapMs = next.startMs - cue.endMs;
      if (gapMs >= minGapMs) {
        cuts.push({
          id: `edl_gap_${cue.index}_${cue.endMs}_${next.startMs}`,
          startMs: cue.endMs,
          endMs: next.startMs,
          durationMs: gapMs,
          confidence: "high",
          reason: "inter-cue-gap",
          autoSelectable: true,
          label: `Silence gap (${(gapMs / 1000).toFixed(2)}s)`,
          detail: `Dead air between cue #${cue.index} and #${next.index}.`,
        });
      }
    }
  }

  cuts.sort((a, b) => a.startMs - b.startMs);

  const highConf = cuts.filter((c) => c.confidence === "high");
  const lowConf = cuts.filter((c) => c.confidence === "low");

  return {
    cues,
    cuts,
    stats: {
      totalCues: cues.length,
      highConfidenceCuts: highConf.length,
      lowConfidenceFlags: lowConf.length,
      estimatedHighConfSavingsMs: highConf.reduce((sum, c) => sum + c.durationMs, 0),
    },
  };
}

function mergeCutRanges(
  ranges: Array<{ startMs: number; endMs: number }>,
  durationMs: number
): Array<{ startMs: number; endMs: number }> {
  const valid = ranges
    .map((r) => ({
      startMs: Math.max(0, Math.min(durationMs, Math.round(r.startMs))),
      endMs: Math.max(0, Math.min(durationMs, Math.round(r.endMs))),
    }))
    .filter((r) => r.endMs > r.startMs)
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
 * Maps an original timestamp onto the shortened timeline after removing merged cut ranges.
 * Points strictly inside a cut collapse to the cut's start position on the rippled timeline.
 */
function mapTimeAcrossCuts(
  tMs: number,
  cuts: Array<{ startMs: number; endMs: number }>
): number {
  let removedBefore = 0;
  for (const cut of cuts) {
    if (tMs <= cut.startMs) break;
    if (tMs >= cut.endMs) {
      removedBefore += cut.endMs - cut.startMs;
    } else {
      return cut.startMs - removedBefore;
    }
  }
  return Math.max(0, tMs - removedBefore);
}

function cloneClip(clip: TimelineClip): TimelineClip {
  return {
    ...clip,
    lockedFields: [...clip.lockedFields],
    fieldSource: { ...clip.fieldSource },
    params: { ...clip.params },
    ...(clip.kineticMeta ? { kineticMeta: { ...clip.kineticMeta } } : {}),
    ...(clip.resolvedAsset ? { resolvedAsset: { ...clip.resolvedAsset } } : {}),
  };
}

/**
 * Builds an atomic multi-track ripple-delete TimelinePatch:
 * - Ripples across ALL unlocked tracks simultaneously so A/V/caption sync stays locked.
 * - Leaves locked tracks COMPLETELY untouched.
 * - Emits a single post-ripple overhang warning if any locked track clip extends past newDurationMs.
 * - Attaches full previousStateSnapshot/nextStateSnapshot for 1-click Undo/Redo.
 */
export function buildSimultaneousRipplePatch(
  timeline: TimelineState,
  cutRanges: Array<{ startMs: number; endMs: number }>
): RipplePatchResult | null {
  const merged = mergeCutRanges(cutRanges, timeline.durationMs);
  if (merged.length === 0) return null;

  const removedMs = merged.reduce((sum, r) => sum + (r.endMs - r.startMs), 0);
  if (removedMs <= 0) return null;

  const newDurationMs = Math.max(200, timeline.durationMs - removedMs);
  const lockedTrackNames: string[] = [];
  let lockedOverhangMs = 0;
  let affectedClipCount = 0;
  let removedClipCount = 0;

  const nextTracks = timeline.tracks.map((track) => {
    if (track.locked) {
      lockedTrackNames.push(track.name);
      const untouchedClips = track.clips.map((c) => {
        if (c.endMs > newDurationMs) {
          lockedOverhangMs = Math.max(lockedOverhangMs, c.endMs - newDurationMs);
        }
        return cloneClip(c);
      });
      return { ...track, clips: untouchedClips };
    }

    const nextClips: TimelineClip[] = [];
    for (const clip of track.clips) {
      const nextStart = mapTimeAcrossCuts(clip.startMs, merged);
      const nextEnd = mapTimeAcrossCuts(clip.endMs, merged);

      if (nextEnd - nextStart < 50) {
        removedClipCount++;
        affectedClipCount++;
        continue;
      }

      // Calculate leading-edge trim if a cut swallowed the start of the clip
      let leadingTrimMs = 0;
      for (const cut of merged) {
        if (cut.endMs <= clip.startMs) continue;
        if (cut.startMs >= clip.endMs) break;
        if (cut.startMs <= clip.startMs && cut.endMs > clip.startMs) {
          leadingTrimMs += cut.endMs - clip.startMs;
        }
      }

      const changed =
        nextStart !== clip.startMs || nextEnd !== clip.endMs || leadingTrimMs > 0;
      if (changed) affectedClipCount++;

      const cloned = cloneClip(clip);
      cloned.startMs = nextStart;
      cloned.endMs = nextEnd;
      if (leadingTrimMs > 0 && (track.kind === "video" || typeof clip.sourceStartMs === "number")) {
        cloned.sourceStartMs = (clip.sourceStartMs ?? 0) + leadingTrimMs;
      }
      nextClips.push(cloned);
    }

    return { ...track, clips: nextClips };
  });

  const previousStateSnapshot: TimelineState = {
    ...timeline,
    tracks: timeline.tracks.map((t) => ({ ...t, clips: t.clips.map(cloneClip) })),
  };

  const nextStateSnapshot: TimelineState = {
    ...timeline,
    revision: timeline.revision + 1,
    durationMs: newDurationMs,
    tracks: nextTracks,
  };

  const overhangWarning =
    lockedOverhangMs > 0
      ? `Locked track${lockedTrackNames.length === 1 ? "" : "s"} (${lockedTrackNames.join(", ")}) extend +${(lockedOverhangMs / 1000).toFixed(2)}s past the rippled timeline end (${(newDurationMs / 1000).toFixed(2)}s). Trim or unlock to align the outro.`
      : null;

  const patch: TimelinePatch = {
    patchId: `patch_edl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    schemaVersion: "2.0.0",
    baseRevision: timeline.revision,
    source: "manual",
    summary: `Ripple-cut ${merged.length} dead-air range${merged.length === 1 ? "" : "s"} (-${(removedMs / 1000).toFixed(2)}s)`,
    destructive: true,
    requiresApproval: false,
    approvalReasons: [],
    affectedTrackIds: timeline.tracks.filter((t) => !t.locked).map((t) => t.id),
    affectedClipIds: [],
    operations: [],
    previousStateSnapshot,
    nextStateSnapshot,
    createdAt: new Date().toISOString(),
  };

  return {
    patch,
    affectedClipCount,
    removedClipCount,
    removedMs,
    newDurationMs,
    lockedTrackNames,
    lockedOverhangMs,
    overhangWarning,
  };
}
