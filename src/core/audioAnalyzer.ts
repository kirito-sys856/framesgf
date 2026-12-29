import type { MoodVector } from "../schemas/common";
import type {
  AudioSongProfile,
  SongSection,
  SongSectionRole,
  VibeOverride,
} from "../schemas/director";

export const MIN_BPM = 60;
export const MAX_BPM = 180;
export const MIN_BEAT_GAP_MS = 350;
export const MAX_BEAT_MARKERS = 120;

/**
 * Strips download-site noise, video/lyric labels, extensions, underscores,
 * and repeated hyphens so filenames never pollute prompts or UI labels.
 */
export function cleanSongTitle(fileName: string): string {
  const withoutExt = String(fileName ?? "")
    .trim()
    .replace(/\.[a-z0-9]{2,5}$/i, "");

  let cleaned = withoutExt
    // Drop bracketed/parenthesized noise tags (e.g. [Official Video], (vidssave.com), [dQw4w9WgXcQ])
    .replace(
      /[\[(][^\]\)]*(?:vidssave|y2mate|ssstik|snaptik|savefrom|ytmp3|mp3juice|official|lyric|music\s*video|visualizer|audio|remaster|hd|4k|1080p|720p|hq|320\s*kbps|128\s*kbps|www\.|\.com|\.net|\.org)[^\]\)]*[\])]/gi,
      " "
    )
    // Remove bare YouTube-style ID brackets like [abc123XYZ_-]
    .replace(/\[[a-zA-Z0-9_-]{8,14}\]/g, " ")
    // Replace underscores and separating dots/tildes with spaces
    .replace(/[_~]+/g, " ")
    .replace(/(?<=\w)\.(?=\w)/g, " ")
    // Strip known download site domains/tokens and generic video labels
    .replace(/\b(?:https?:\/\/\S+|www\.\S+)\b/gi, " ")
    .replace(
      /\b(?:vidssave(?:\.com)?|y2mate(?:\.com|\.is)?|ssstik(?:\.io)?|snaptik(?:\.app)?|savefrom(?:\.net)?|ytmp3(?:\.cc)?|mp3juice(?:\.cc)?|official\s+music\s+video|official\s+lyric\s+video|official\s+video|official\s+audio|music\s+video|lyric\s+video|lyrics\s+video|lyrics|visualizer|full\s+audio|audio\s+only|remastered|320kbps|128kbps|1080p|720p|4k|hd|hq)\b/gi,
      " "
    )
    // Strip stray empty brackets left behind
    .replace(/[\[\]()]/g, " ")
    // Normalize repeated hyphens/dashes into a single spaced separator
    .replace(/\s*[-–—]{2,}\s*/g, " - ")
    .replace(/\s*[-–—]\s*[-–—]\s*/g, " - ")
    .replace(/\s+/g, " ")
    // Trim dangling separators/punctuation on edges
    .replace(/^[\s\-–—|:.,]+|[\s\-–—|:.,]+$/g, "")
    .trim();

  if (!cleaned) return "Untitled Track";
  return cleaned;
}

/**
 * Deterministically picks the highest-energy viral Reel window of length targetDurationMs
 * using energyBuckets, section roles (strongly favoring drop & build->drop), and beat density.
 */
export function pickViralWindow(
  profile: AudioSongProfile,
  targetDurationMs: number
): { startMs: number; endMs: number; reason: string } {
  const safeDuration = Math.max(1_000, Math.round(profile.durationMs));
  const safeTarget = Math.round(targetDurationMs);

  if (!Number.isFinite(targetDurationMs) || safeTarget <= 0 || safeTarget >= safeDuration) {
    return {
      startMs: 0,
      endMs: safeDuration,
      reason: "Full track selected",
    };
  }

  const maxStart = Math.max(0, safeDuration - safeTarget);
  const buckets = profile.energyBuckets.length > 0 ? profile.energyBuckets : [0.5];
  const bucketMs = safeDuration / buckets.length;
  const beats = profile.beatMarkersMs ?? [];
  const sections = profile.sections ?? [];

  // Build candidate start timestamps: 1s grid + section-aligned starts (drop and build->drop lead-ins)
  const candidateSet = new Set<number>([0, maxStart]);
  const stepMs = 1_000;
  for (let s = 0; s <= maxStart; s += stepMs) {
    candidateSet.add(s);
  }
  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    const prev = i > 0 ? sections[i - 1] : undefined;
    if (sec.role === "drop") {
      candidateSet.add(Math.max(0, Math.min(maxStart, Math.round(sec.startMs))));
      // Also test a 3-5s lead-in so build->drop payoff lands cleanly near the start
      candidateSet.add(Math.max(0, Math.min(maxStart, Math.round(sec.startMs - Math.min(4_000, safeTarget * 0.2)))));
      if (prev && prev.role === "build") {
        candidateSet.add(Math.max(0, Math.min(maxStart, Math.round(prev.startMs))));
      }
    }
  }

  const candidates = Array.from(candidateSet).sort((a, b) => a - b);

  // Precompute max beat count in any candidate window for normalized beat density scoring
  let maxBeatsInWindow = 0;
  const beatCounts = new Map<number, number>();
  for (const wStart of candidates) {
    const wEnd = wStart + safeTarget;
    let count = 0;
    for (const b of beats) {
      if (b >= wStart && b <= wEnd) count++;
    }
    beatCounts.set(wStart, count);
    if (count > maxBeatsInWindow) maxBeatsInWindow = count;
  }

  let bestStart = 0;
  let bestScore = -Infinity;
  let bestHasBuildToDrop = false;
  let bestDropRatio = 0;
  let bestBeatNorm = 0;

  for (const wStart of candidates) {
    const wEnd = wStart + safeTarget;

    // 1. Average normalized RMS energy across overlapping buckets
    let energyWeighted = 0;
    let energyWeight = 0;
    const firstB = Math.max(0, Math.floor(wStart / bucketMs));
    const lastB = Math.min(buckets.length - 1, Math.floor((wEnd - 1) / bucketMs));
    for (let b = firstB; b <= lastB; b++) {
      const bStart = b * bucketMs;
      const bEnd = (b + 1) * bucketMs;
      const overlap = Math.max(0, Math.min(wEnd, bEnd) - Math.max(wStart, bStart));
      if (overlap > 0) {
        energyWeighted += (buckets[b] ?? 0) * overlap;
        energyWeight += overlap;
      }
    }
    const avgEnergy = energyWeight > 0 ? energyWeighted / energyWeight : 0;

    // 2. Section role weighting (strongly favor drop + build->drop transition)
    let dropOverlap = 0;
    let buildOverlap = 0;
    let verseOverlap = 0;
    let introOutroOverlap = 0;
    let hasBuildToDrop = false;

    for (let i = 0; i < sections.length; i++) {
      const sec = sections[i];
      const overlap = Math.max(0, Math.min(wEnd, sec.endMs) - Math.max(wStart, sec.startMs));
      if (overlap <= 0) continue;

      if (sec.role === "drop") dropOverlap += overlap;
      else if (sec.role === "build") buildOverlap += overlap;
      else if (sec.role === "verse") verseOverlap += overlap;
      else introOutroOverlap += overlap;

      if (i > 0) {
        const prev = sections[i - 1];
        if (prev.role === "build" && sec.role === "drop") {
          const transitionMs = sec.startMs;
          // Reward build->drop transition occurring inside the window, especially before 70% mark
          if (transitionMs >= wStart && transitionMs <= wStart + safeTarget * 0.78) {
            hasBuildToDrop = true;
          }
        }
      }
    }

    const dropRatio = dropOverlap / safeTarget;
    const buildRatio = buildOverlap / safeTarget;
    const verseRatio = verseOverlap / safeTarget;
    const introOutroRatio = introOutroOverlap / safeTarget;

    // 3. Beat density inside window
    const beatCount = beatCounts.get(wStart) ?? 0;
    const beatNorm = maxBeatsInWindow > 0 ? beatCount / maxBeatsInWindow : 0;

    // Slight nudge favoring earlier hook positions only on near-ties
    const earlyTieBreak = 1 - (wStart / Math.max(1, maxStart)) * 0.01;

    const score =
      avgEnergy * 42 +
      dropRatio * 48 +
      (hasBuildToDrop ? 26 : 0) +
      buildRatio * 14 +
      verseRatio * 6 -
      introOutroRatio * 14 +
      beatNorm * 20 +
      earlyTieBreak;

    if (score > bestScore) {
      bestScore = score;
      bestStart = wStart;
      bestHasBuildToDrop = hasBuildToDrop;
      bestDropRatio = dropRatio;
      bestBeatNorm = beatNorm;
    }
  }

  let reason: string;
  if (bestHasBuildToDrop && bestBeatNorm >= 0.7) {
    reason = "Build-to-drop payoff + peak beat density";
  } else if (bestHasBuildToDrop) {
    reason = "Build-to-drop transition + high energy";
  } else if (bestDropRatio >= 0.35 && bestBeatNorm >= 0.75) {
    reason = "Strongest drop + peak beat density";
  } else if (bestDropRatio >= 0.2) {
    reason = "Strongest drop + peak loudness";
  } else if (bestBeatNorm >= 0.8) {
    reason = "Peak energy + tightest beat density";
  } else {
    reason = "Highest sustained energy section";
  }

  return {
    startMs: Math.round(bestStart),
    endMs: Math.min(safeDuration, Math.round(bestStart + safeTarget)),
    reason,
  };
}

/**
 * Pure-code ~1s normalized (0..1) RMS loudness curve from mono PCM samples.
 */
export function computeEnergyBuckets(
  samples: Float32Array,
  sampleRate: number,
  bucketSec = 1
): number[] {
  if (samples.length === 0 || sampleRate <= 0) return [0];
  const bucketSize = Math.max(1, Math.round(sampleRate * bucketSec));
  const raw: number[] = [];

  for (let start = 0; start < samples.length; start += bucketSize) {
    const end = Math.min(samples.length, start + bucketSize);
    let sumSq = 0;
    for (let i = start; i < end; i++) {
      const s = samples[i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, end - start));
    raw.push(rms);
  }

  const maxRms = raw.reduce((m, v) => (v > m ? v : m), 0);
  if (maxRms <= 1e-6) {
    return raw.map(() => 0);
  }
  return raw.map((v) => Number(Math.max(0, Math.min(1, v / maxRms)).toFixed(3)));
}

/**
 * Computes a compact short-window positive-diff onset envelope (default ~20 Hz)
 * for BPM autocorrelation and peak beat marker detection.
 */
export function computeOnsetEnvelope(
  samples: Float32Array,
  sampleRate: number,
  envelopeHz = 20
): number[] {
  if (samples.length === 0 || sampleRate <= 0) return [];
  const hop = Math.max(1, Math.round(sampleRate / envelopeHz));
  const energies: number[] = [];

  for (let start = 0; start < samples.length; start += hop) {
    const end = Math.min(samples.length, start + hop);
    let sumSq = 0;
    for (let i = start; i < end; i++) {
      const s = samples[i];
      sumSq += s * s;
    }
    energies.push(Math.sqrt(sumSq / Math.max(1, end - start)));
  }

  const onset: number[] = new Array(energies.length).fill(0);
  for (let i = 1; i < energies.length; i++) {
    onset[i] = Math.max(0, energies[i] - energies[i - 1]);
  }

  // Normalize 0..1
  const maxVal = onset.reduce((m, v) => (v > m ? v : m), 0);
  if (maxVal <= 1e-6) return onset;
  return onset.map((v) => v / maxVal);
}

/**
 * Estimates tempo using energy-onset peak autocorrelation, clamped strictly to 60..180 BPM.
 */
export function estimateBpmFromOnsets(
  onsetEnvelope: number[],
  envelopeHz = 20
): { estimatedBpm: number; bpmConfidence: number } {
  const minLag = Math.max(1, Math.round((60 / MAX_BPM) * envelopeHz));
  const maxLag = Math.max(minLag + 1, Math.round((60 / MIN_BPM) * envelopeHz));

  if (onsetEnvelope.length <= maxLag + 2) {
    return { estimatedBpm: 112, bpmConfidence: 0.15 };
  }

  const mean = onsetEnvelope.reduce((a, b) => a + b, 0) / onsetEnvelope.length;
  const centered = onsetEnvelope.map((v) => v - mean);
  const zeroLag = centered.reduce((a, v) => a + v * v, 0);

  if (zeroLag <= 1e-6) {
    return { estimatedBpm: 112, bpmConfidence: 0.1 };
  }

  let bestLag = minLag;
  let bestScore = -Infinity;
  let secondScore = -Infinity;

  for (let lag = minLag; lag <= maxLag && lag < centered.length; lag++) {
    let sum = 0;
    const count = centered.length - lag;
    for (let i = 0; i < count; i++) {
      sum += centered[i] * centered[i + lag];
    }
    // Scale lightly by overlap count so shorter lags aren't unfairly favored
    const score = sum / Math.max(1, count);
    if (score > bestScore) {
      secondScore = bestScore;
      bestScore = score;
      bestLag = lag;
    } else if (score > secondScore) {
      secondScore = score;
    }
  }

  const rawBpm = (60 * envelopeHz) / bestLag;
  const estimatedBpm = Math.max(MIN_BPM, Math.min(MAX_BPM, Math.round(rawBpm)));

  const normalizedPeak = Math.max(0, Math.min(1, (bestScore * onsetEnvelope.length) / zeroLag));
  const margin =
    bestScore > 0 && Number.isFinite(secondScore)
      ? Math.max(0, (bestScore - Math.max(0, secondScore)) / bestScore)
      : 0;
  const bpmConfidence = Number(
    Math.max(0.1, Math.min(1, normalizedPeak * 0.75 + margin * 0.25)).toFixed(2)
  );

  return { estimatedBpm, bpmConfidence };
}

/**
 * Picks top onset peaks distributed across ~15s time buckets (so quieter verses are never starved
 * by louder chorus peaks), spaced at least `minGapMs` apart, capped at `maxMarkers`, sorted by time.
 */
export function detectBeatMarkersMs(
  onsetEnvelope: number[],
  envelopeHz: number,
  durationMs: number,
  minGapMs = MIN_BEAT_GAP_MS,
  maxMarkers = MAX_BEAT_MARKERS
): number[] {
  if (onsetEnvelope.length < 3 || envelopeHz <= 0 || durationMs <= 0 || maxMarkers <= 0) return [];

  const mean = onsetEnvelope.reduce((a, b) => a + b, 0) / onsetEnvelope.length;
  const threshold = Math.max(0.18, mean * 1.35);

  const peaks: Array<{ tMs: number; score: number }> = [];
  for (let i = 1; i < onsetEnvelope.length - 1; i++) {
    const val = onsetEnvelope[i];
    if (val >= threshold && val >= onsetEnvelope[i - 1] && val >= onsetEnvelope[i + 1]) {
      const tMs = Math.round((i / envelopeHz) * 1000);
      if (tMs >= 0 && tMs <= durationMs) {
        peaks.push({ tMs, score: val });
      }
    }
  }

  // Bucket peaks per ~15s window so quiet verses retain beats, then backfill remaining quota globally
  const BUCKET_MS = 15_000;
  const bucketCount = Math.max(1, Math.ceil(durationMs / BUCKET_MS));
  const buckets: Array<Array<{ tMs: number; score: number }>> = Array.from(
    { length: bucketCount },
    () => []
  );
  for (const peak of peaks) {
    const bIdx = Math.min(bucketCount - 1, Math.max(0, Math.floor(peak.tMs / BUCKET_MS)));
    buckets[bIdx].push(peak);
  }

  const selected: number[] = [];
  const perBucketQuota = Math.max(3, Math.floor(maxMarkers / bucketCount));

  for (const bucketPeaks of buckets) {
    bucketPeaks.sort((a, b) => b.score - a.score);
    let pickedInBucket = 0;
    for (const peak of bucketPeaks) {
      if (selected.length >= maxMarkers || pickedInBucket >= perBucketQuota) break;
      const tooClose = selected.some((existing) => Math.abs(existing - peak.tMs) < minGapMs);
      if (!tooClose) {
        selected.push(peak.tMs);
        pickedInBucket++;
      }
    }
  }

  if (selected.length < maxMarkers) {
    peaks.sort((a, b) => b.score - a.score);
    for (const peak of peaks) {
      if (selected.length >= maxMarkers) break;
      const tooClose = selected.some((existing) => Math.abs(existing - peak.tMs) < minGapMs);
      if (!tooClose) {
        selected.push(peak.tMs);
      }
    }
  }

  return selected.sort((a, b) => a - b);
}

/**
 * Deterministically segments the normalized ~1s energy curve into
 * `intro | verse | build | drop | outro` spanning strictly 0..durationMs.
 */
export function segmentSongSections(
  energyBuckets: number[],
  durationMs: number
): SongSection[] {
  const safeDuration = Math.max(1_000, Math.round(durationMs));
  if (energyBuckets.length === 0) {
    return [{ id: "sec_1", role: "verse", startMs: 0, endMs: safeDuration, avgEnergy: 0.5 }];
  }

  // Choose 3..6 clean structural segments scaled to clip length
  const bucketCount = energyBuckets.length;
  const targetSegments =
    safeDuration <= 15_000
      ? Math.min(3, bucketCount)
      : safeDuration <= 35_000
        ? Math.min(4, bucketCount)
        : safeDuration <= 75_000
          ? Math.min(5, bucketCount)
          : Math.min(6, bucketCount);

  if (targetSegments <= 1) {
    const avg = energyBuckets.reduce((a, b) => a + b, 0) / bucketCount;
    return [
      {
        id: "sec_1",
        role: avg >= 0.7 ? "drop" : "verse",
        startMs: 0,
        endMs: safeDuration,
        avgEnergy: Number(avg.toFixed(2)),
      },
    ];
  }

  // Compute bucket deltas to place boundaries near energy shifts within each target slice
  const rawBounds: number[] = [0];
  for (let s = 1; s < targetSegments; s++) {
    const ideal = Math.round((s / targetSegments) * bucketCount);
    const searchRadius = Math.max(1, Math.floor(bucketCount / (targetSegments * 3)));
    const prevBound = rawBounds[rawBounds.length - 1];
    const lo = Math.max(prevBound + 1, ideal - searchRadius);
    const hi = Math.min(bucketCount - (targetSegments - s), ideal + searchRadius);

    let bestIdx = Math.max(lo, Math.min(hi, ideal));
    let bestDelta = -1;
    for (let idx = lo; idx <= hi; idx++) {
      const delta = Math.abs((energyBuckets[idx] ?? 0) - (energyBuckets[idx - 1] ?? 0));
      if (delta > bestDelta) {
        bestDelta = delta;
        bestIdx = idx;
      }
    }
    rawBounds.push(bestIdx);
  }
  rawBounds.push(bucketCount);

  const slices = rawBounds.slice(0, -1).map((startB, i) => {
    const endB = rawBounds[i + 1];
    const segBuckets = energyBuckets.slice(startB, endB);
    const avgEnergy =
      segBuckets.length > 0
        ? segBuckets.reduce((a, b) => a + b, 0) / segBuckets.length
        : 0;
    const startMs = Math.round((startB / bucketCount) * safeDuration);
    const endMs =
      i === rawBounds.length - 2
        ? safeDuration
        : Math.round((endB / bucketCount) * safeDuration);
    return { startMs, endMs: Math.max(startMs + 100, endMs), avgEnergy };
  });

  const maxEnergy = slices.reduce((m, s) => (s.avgEnergy > m ? s.avgEnergy : m), 0);
  const roles: SongSectionRole[] = slices.map((slice, i) => {
    if (i === 0 && slices.length >= 3) return "intro";
    if (i === slices.length - 1 && slices.length >= 3) return "outro";

    const isPeak = slice.avgEnergy >= Math.max(0.68, maxEnergy * 0.9);
    if (isPeak) return "drop";

    const next = slices[i + 1];
    if (next && next.avgEnergy - slice.avgEnergy >= 0.14) return "build";
    return "verse";
  });

  // Ensure at least one drop when peak energy is noticeably higher than intro/outro
  if (!roles.includes("drop") && slices.length >= 3) {
    let midPeakIdx = 1;
    for (let i = 1; i < slices.length - 1; i++) {
      if (slices[i].avgEnergy > slices[midPeakIdx].avgEnergy) midPeakIdx = i;
    }
    if (slices[midPeakIdx].avgEnergy >= 0.45) {
      roles[midPeakIdx] = "drop";
    }
  }

  return slices.map((slice, i) => ({
    id: `sec_${i + 1}`,
    role: roles[i],
    startMs: i === 0 ? 0 : slice.startMs,
    endMs: i === slices.length - 1 ? safeDuration : slice.endMs,
    avgEnergy: Number(Math.max(0, Math.min(1, slice.avgEnergy)).toFixed(2)),
  }));
}

/**
 * Pure entry point testable directly in Node with synthetic Float32Array samples.
 */
export function buildAudioSongProfileFromSamples(
  fileName: string,
  monoSamples: Float32Array,
  sampleRate: number,
  durationMs: number
): AudioSongProfile {
  const envelopeHz = 20;
  const safeDuration = Math.max(1_000, Math.round(durationMs));
  const energyBuckets = computeEnergyBuckets(monoSamples, sampleRate, 1);
  const onsetEnvelope = computeOnsetEnvelope(monoSamples, sampleRate, envelopeHz);
  const { estimatedBpm, bpmConfidence } = estimateBpmFromOnsets(onsetEnvelope, envelopeHz);
  const beatMarkersMs = detectBeatMarkersMs(
    onsetEnvelope,
    envelopeHz,
    safeDuration,
    MIN_BEAT_GAP_MS,
    MAX_BEAT_MARKERS
  );
  const sections = segmentSongSections(energyBuckets, safeDuration);

  return {
    fileName,
    durationMs: safeDuration,
    estimatedBpm,
    bpmConfidence,
    energyBuckets,
    sections,
    beatMarkersMs,
  };
}

/**
 * Maps an AudioSongProfile (plus optional user vibe override) to a normalized 0..1 MoodVector
 * for pure-code compatibility matching against saved Vault Bundles.
 */
export function deriveSongMoodVector(
  profile: AudioSongProfile,
  vibeOverride: VibeOverride = "auto"
): MoodVector {
  const avgEnergy =
    profile.energyBuckets.length > 0
      ? profile.energyBuckets.reduce((a, b) => a + b, 0) / profile.energyBuckets.length
      : 0.5;
  const peakEnergy =
    profile.energyBuckets.length > 0 ? Math.max(...profile.energyBuckets) : 0.6;
  const minEnergy =
    profile.energyBuckets.length > 0 ? Math.min(...profile.energyBuckets) : 0.2;
  const dynamicRange = Math.max(0, Math.min(1, peakEnergy - minEnergy));
  const bpmNorm = Math.max(0, Math.min(1, (profile.estimatedBpm - MIN_BPM) / (MAX_BPM - MIN_BPM)));

  const base: MoodVector = {
    energy: Number(Math.max(0, Math.min(1, avgEnergy * 0.55 + bpmNorm * 0.45)).toFixed(3)),
    valence: Number(Math.max(0.2, Math.min(0.85, 0.35 + bpmNorm * 0.4)).toFixed(3)),
    tension: Number(Math.max(0.15, Math.min(0.95, dynamicRange * 0.7 + bpmNorm * 0.25)).toFixed(3)),
    warmth: Number(Math.max(0.2, Math.min(0.8, 0.7 - bpmNorm * 0.35)).toFixed(3)),
    polish: 0.72,
  };

  switch (vibeOverride) {
    case "dark/moody":
      return {
        energy: Math.min(base.energy, 0.62),
        valence: 0.22,
        tension: 0.8,
        warmth: 0.3,
        polish: 0.75,
      };
    case "high-energy":
      return {
        energy: 0.92,
        valence: 0.62,
        tension: 0.78,
        warmth: 0.48,
        polish: 0.8,
      };
    case "warm/nostalgic":
      return {
        energy: Math.min(base.energy, 0.55),
        valence: 0.64,
        tension: 0.28,
        warmth: 0.88,
        polish: 0.68,
      };
    case "clean/editorial":
      return {
        energy: Math.max(0.4, Math.min(0.7, base.energy)),
        valence: 0.58,
        tension: 0.35,
        warmth: 0.5,
        polish: 0.92,
      };
    case "auto":
    default:
      return base;
  }
}

/**
 * Browser-only decoder for local .mp3 / .wav / .m4a files.
 * Decodes via Web Audio API, mixes down to mono, immediately releases the AudioBuffer,
 * and closes the AudioContext so tab RAM stays flat. Zero network calls.
 */
export async function analyzeLocalAudioFile(file: File): Promise<AudioSongProfile> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) {
    throw new Error("Web Audio API is not supported in this browser.");
  }

  let ctx: AudioContext | null = new AudioCtx();
  let arrayBuffer: ArrayBuffer | null = null;
  let audioBuffer: AudioBuffer | null = null;
  let mono: Float32Array | null = null;

  try {
    arrayBuffer = await file.arrayBuffer();
    audioBuffer = await ctx.decodeAudioData(arrayBuffer);
    arrayBuffer = null; // Release raw file bytes early

    const sampleRate = audioBuffer.sampleRate;
    const length = audioBuffer.length;
    const channels = audioBuffer.numberOfChannels;
    const durationMs = Math.max(1_000, Math.round(audioBuffer.duration * 1000));

    // Mix down to mono while keeping a single compact Float32Array
    mono = new Float32Array(length);
    for (let ch = 0; ch < channels; ch++) {
      const chData = audioBuffer.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        mono[i] += chData[i] / channels;
      }
    }

    // Immediately drop reference to decoded AudioBuffer before computing profile
    audioBuffer = null;

    return buildAudioSongProfileFromSamples(file.name, mono, sampleRate, durationMs);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Could not decode this audio file.";
    throw new Error(`Audio analysis failed: ${msg}`);
  } finally {
    mono = null;
    audioBuffer = null;
    arrayBuffer = null;
    if (ctx) {
      await ctx.close().catch(() => {});
      ctx = null;
    }
  }
}
