import type { SamplingPlan } from "../schemas/common";

export const MAX_RECOMMENDED_DURATION_MS = 60_000;
export const FAST_CLIP_THRESHOLD_MS = 25_000;
export const DEFAULT_MAX_FRAMES_FOR_GEMINI = 32;

export interface BuildSamplingPlanInput {
  durationMs: number;
  sceneCutsMs: number[];
  baseFps?: 1 | 2;
  cutBurstFps?: number;
  cutWindowRadiusMs?: number;
  maxFrames?: number;
}

/**
 * Pure-code adaptive sampling planner.
 * Uses 2 FPS baseline (<=500ms gap) for clips under 25s so fast opening titles
 * and mid-clip reveals are captured, and 1 FPS for longer clips, adding short
 * burst windows around detected scene cuts while respecting token caps.
 */
export function buildAdaptiveSamplingPlan(input: BuildSamplingPlanInput): SamplingPlan {
  const durationMs = Math.max(0, Math.round(input.durationMs));
  const exceedsRecommendedDuration = durationMs > MAX_RECOMMENDED_DURATION_MS;
  const baseFps: 1 | 2 = input.baseFps ?? (durationMs < FAST_CLIP_THRESHOLD_MS ? 2 : 1);
  const cutBurstFps = Math.max(baseFps, Math.min(6, Math.round(input.cutBurstFps ?? 4)));
  const radius = Math.max(150, Math.min(1000, Math.round(input.cutWindowRadiusMs ?? 450)));
  const defaultCap = durationMs < FAST_CLIP_THRESHOLD_MS ? 36 : 24;
  const maxFrames = Math.max(4, Math.min(50, Math.round(input.maxFrames ?? defaultCap)));

  if (durationMs === 0) {
    return {
      durationMs: 0,
      baseFps,
      cutBurstFps,
      cutWindowsMs: [],
      sampledTimestampsMs: [],
      estimatedFrames: 0,
      exceedsRecommendedDuration: false,
    };
  }

  // Merge overlapping cut windows
  const rawWindows = [...input.sceneCutsMs]
    .filter((t) => Number.isFinite(t) && t >= 0 && t <= durationMs)
    .sort((a, b) => a - b)
    .map((cut) => ({
      startMs: Math.max(0, Math.round(cut - radius)),
      endMs: Math.min(durationMs, Math.round(cut + radius)),
    }));

  const cutWindowsMs: Array<{ startMs: number; endMs: number }> = [];
  for (const w of rawWindows) {
    const prev = cutWindowsMs[cutWindowsMs.length - 1];
    if (prev && w.startMs <= prev.endMs) {
      prev.endMs = Math.max(prev.endMs, w.endMs);
    } else {
      cutWindowsMs.push({ ...w });
    }
  }

  const timestamps = new Set<number>();
  // Always capture opening frame and near-end frame
  timestamps.add(0);
  if (durationMs > 250) {
    timestamps.add(Math.max(0, durationMs - 200));
  }

  // Baseline low-FPS pass
  const baseStepMs = Math.round(1000 / baseFps);
  for (let t = baseStepMs; t < durationMs; t += baseStepMs) {
    timestamps.add(t);
  }

  // Higher density burst frames around scene cuts
  const burstStepMs = Math.round(1000 / cutBurstFps);
  for (const w of cutWindowsMs) {
    for (let t = w.startMs; t <= w.endMs; t += burstStepMs) {
      timestamps.add(Math.min(durationMs, Math.max(0, Math.round(t))));
    }
  }

  let sorted = Array.from(timestamps).sort((a, b) => a - b);

  // Deduplicate frames closer than 120ms
  const deduped: number[] = [];
  for (const t of sorted) {
    if (deduped.length === 0 || t - deduped[deduped.length - 1] >= 120) {
      deduped.push(t);
    }
  }
  sorted = deduped;

  // Enforce hard frame budget while prioritizing cut boundaries + start/end
  if (sorted.length > maxFrames) {
    const selected: number[] = [];
    const step = (sorted.length - 1) / (maxFrames - 1);
    for (let i = 0; i < maxFrames; i++) {
      selected.push(sorted[Math.round(i * step)]);
    }
    sorted = Array.from(new Set(selected)).sort((a, b) => a - b);
  }

  return {
    durationMs,
    baseFps,
    cutBurstFps,
    cutWindowsMs,
    sampledTimestampsMs: sorted,
    estimatedFrames: sorted.length,
    exceedsRecommendedDuration,
  };
}

export function calculatePacingCutPerMin(durationMs: number, sceneCutsMs: number[]): number {
  if (durationMs <= 0) return 0;
  const minutes = durationMs / 60_000;
  return Number((sceneCutsMs.length / minutes).toFixed(1));
}
