import type { VideoLocalStats } from "../schemas/videoAnalysis";
import { detectAspectRatio } from "./mood";
import { buildAdaptiveSamplingPlan, calculatePacingCutPerMin } from "./videoSampling";

export interface ExtractedFrame {
  timestampMs: number;
  mimeType: "image/jpeg";
  dataBase64: string; // raw base64 without data: prefix
  dataUrl: string;    // preview URL for UI filmstrip
  isCutWindow: boolean;
}

export interface LocalExtractionResult {
  localStats: VideoLocalStats;
  frames: ExtractedFrame[];
}

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
}

/**
 * Simple lightweight color quantization using 4-bit-per-channel bucketing (max 5 dominant swatches).
 */
function quantizePalette(pixels: Uint8ClampedArray, maxColors = 5): {
  palette: string[];
  avgBrightness: number;
  avgContrast: number;
  avgSaturation: number;
} {
  const buckets = new Map<string, { r: number; g: number; b: number; count: number }>();
  let lumSum = 0;
  let lumSqSum = 0;
  let satSum = 0;
  let sampleCount = 0;

  // Step by 4 pixels (16 bytes) for speed
  for (let i = 0; i < pixels.length; i += 16) {
    const r = pixels[i];
    const g = pixels[i + 1];
    const b = pixels[i + 2];

    const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    lumSum += lum;
    lumSqSum += lum * lum;

    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const sat = maxC === 0 ? 0 : (maxC - minC) / maxC;
    satSum += sat;
    sampleCount++;

    // Quantize into coarse bins (step size 32)
    const qr = Math.floor(r / 32) * 32 + 16;
    const qg = Math.floor(g / 32) * 32 + 16;
    const qb = Math.floor(b / 32) * 32 + 16;
    const key = `${qr},${qg},${qb}`;
    const prev = buckets.get(key);
    if (prev) {
      prev.r += r;
      prev.g += g;
      prev.b += b;
      prev.count++;
    } else {
      buckets.set(key, { r, g, b, count: 1 });
    }
  }

  const sorted = Array.from(buckets.values()).sort((a, b) => b.count - a.count);
  const picked: Array<{ r: number; g: number; b: number }> = [];

  for (const b of sorted) {
    const avgR = b.r / b.count;
    const avgG = b.g / b.count;
    const avgB = b.b / b.count;
    // Skip near-duplicates to keep palette distinct
    const tooClose = picked.some((p) => {
      const dr = p.r - avgR;
      const dg = p.g - avgG;
      const db = p.b - avgB;
      return Math.sqrt(dr * dr + dg * dg + db * db) < 42;
    });
    if (!tooClose) {
      picked.push({ r: avgR, g: avgG, b: avgB });
    }
    if (picked.length >= maxColors) break;
  }

  const palette = picked.map((p) => rgbToHex(p.r, p.g, p.b));
  const meanLum = sampleCount > 0 ? lumSum / sampleCount : 0.5;
  const variance = sampleCount > 0 ? Math.max(0, lumSqSum / sampleCount - meanLum * meanLum) : 0.04;
  const stdDev = Math.sqrt(variance);
  const meanSat = sampleCount > 0 ? satSum / sampleCount : 0.4;

  return {
    palette: palette.length > 0 ? palette : ["#12161B", "#242B35", "#9AA4B2"],
    // Normalize into rough filter multipliers centered around 1.0
    avgBrightness: Number(Math.max(0.5, Math.min(1.6, 0.65 + meanLum * 0.7)).toFixed(2)),
    avgContrast: Number(Math.max(0.6, Math.min(1.7, 0.7 + stdDev * 1.4)).toFixed(2)),
    avgSaturation: Number(Math.max(0.4, Math.min(1.8, 0.55 + meanSat * 1.1)).toFixed(2)),
  };
}

export const DIFF_MEAN_THRESHOLD = 0.1;
export const DIFF_BLOCK_THRESHOLD = 0.22;

export interface FrameDiffMetrics {
  meanDiff: number;
  maxBlockDiff: number;
}

/**
 * Pure normalized pixel difference metrics (0..1) comparing two RGBA frame buffers.
 * Computes both global mean absolute RGB diff and the highest diff across a 4x4 spatial grid,
 * allowing localized changes (dark-background lyric swaps, card replacements) to trigger cuts.
 */
export function computeFrameDiffMetrics(
  prev: Uint8ClampedArray,
  curr: Uint8ClampedArray,
  width: number,
  height: number
): FrameDiffMetrics {
  const pixelCount = Math.min(
    Math.floor(prev.length / 4),
    Math.floor(curr.length / 4),
    width * height
  );
  if (pixelCount <= 0 || width <= 0 || height <= 0) {
    return { meanDiff: 0, maxBlockDiff: 0 };
  }

  const blockSums = new Float64Array(16);
  const blockCounts = new Uint32Array(16);
  let totalDiff = 0;

  for (let p = 0; p < pixelCount; p++) {
    const i = p * 4;
    const d =
      (Math.abs(prev[i] - curr[i]) +
        Math.abs(prev[i + 1] - curr[i + 1]) +
        Math.abs(prev[i + 2] - curr[i + 2])) /
      765;
    totalDiff += d;

    const x = p % width;
    const y = Math.floor(p / width);
    const bx = Math.min(3, Math.floor((x * 4) / width));
    const by = Math.min(3, Math.floor((y * 4) / height));
    const bIdx = by * 4 + bx;
    blockSums[bIdx] += d;
    blockCounts[bIdx]++;
  }

  let maxBlockDiff = 0;
  for (let b = 0; b < 16; b++) {
    if (blockCounts[b] > 0) {
      const avg = blockSums[b] / blockCounts[b];
      if (avg > maxBlockDiff) maxBlockDiff = avg;
    }
  }

  return {
    meanDiff: totalDiff / pixelCount,
    maxBlockDiff,
  };
}

function seekVideo(video: HTMLVideoElement, timeSec: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const clamped = Math.max(0, Math.min(Math.max(0, video.duration - 0.02), timeSec));
    const onSeeked = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error("Could not seek video frame."));
    };
    const cleanup = () => {
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("error", onError);
    };
    video.addEventListener("seeked", onSeeked, { once: true });
    video.addEventListener("error", onError, { once: true });
    video.currentTime = clamped;
  });
}

function releaseVideoElement(video: HTMLVideoElement | null): void {
  if (!video) return;
  try {
    video.pause();
    video.removeAttribute("src");
    video.load();
  } catch {
    // Ignore media teardown errors
  }
}

function loadVideoMetadata(objectUrl: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.crossOrigin = "anonymous";
    const onLoaded = () => {
      cleanup();
      resolve(video);
    };
    const onError = () => {
      cleanup();
      releaseVideoElement(video);
      reject(new Error("Unsupported video format or corrupted file."));
    };
    const cleanup = () => {
      video.removeEventListener("loadedmetadata", onLoaded);
      video.removeEventListener("error", onError);
    };
    video.addEventListener("loadedmetadata", onLoaded, { once: true });
    video.addEventListener("error", onError, { once: true });
    video.src = objectUrl;
  });
}

/**
 * Pure-code client pipeline:
 * 1. Read <video> metadata (duration, resolution, aspect ratio)
 * 2. Low-res canvas pass to detect scene cuts via basic frame diff + quantized palette
 * 3. Compute adaptive sampling plan (1–2 FPS baseline + burst around cuts)
 * 4. Capture compact JPEG frames for Gemini Structured Output analysis
 */
export async function extractVideoLocally(
  file: File,
  onProgress?: (stage: string, pct: number) => void
): Promise<LocalExtractionResult> {
  const objectUrl = URL.createObjectURL(file);
  let video: HTMLVideoElement | null = null;
  let probeCanvas: HTMLCanvasElement | null = null;
  let captureCanvas: HTMLCanvasElement | null = null;
  let prevPixels: Uint8ClampedArray | null = null;

  try {
    onProgress?.("Reading video metadata", 10);
    video = await loadVideoMetadata(objectUrl);
    const durationMs = Math.round((video.duration || 0) * 1000);
    const width = video.videoWidth || 1280;
    const height = video.videoHeight || 720;
    const aspectRatio = detectAspectRatio(width, height);

    if (durationMs <= 0) {
      throw new Error("Video has zero or unreadable duration.");
    }

    // Pass 1: fast tiny canvas (96px wide) for scene-cut diff & palette quantization
    probeCanvas = document.createElement("canvas");
    const probeW = 96;
    const probeH = Math.max(54, Math.round((height / width) * probeW));
    probeCanvas.width = probeW;
    probeCanvas.height = probeH;
    const probeCtx = probeCanvas.getContext("2d", { willReadFrequently: true });
    if (!probeCtx) throw new Error("Canvas 2D context is unavailable.");

    const scanCapMs = Math.min(durationMs, 65_000);
    const scanStepMs = scanCapMs <= 20_000 ? 500 : 1000;
    const probeTimestamps: number[] = [];
    for (let t = 0; t < scanCapMs; t += scanStepMs) {
      probeTimestamps.push(t);
    }

    const sceneCutsMs: number[] = [];
    const pooledSamples: number[] = [];

    for (let i = 0; i < probeTimestamps.length; i++) {
      const tMs = probeTimestamps[i];
      onProgress?.("Scanning frames for scene cuts & palette", 15 + Math.round((i / probeTimestamps.length) * 35));
      await seekVideo(video, tMs / 1000);
      probeCtx.drawImage(video, 0, 0, probeW, probeH);
      const imageData = probeCtx.getImageData(0, 0, probeW, probeH).data;

      if (prevPixels) {
        const { meanDiff, maxBlockDiff } = computeFrameDiffMetrics(
          prevPixels,
          imageData,
          probeW,
          probeH
        );
        const lastCut = sceneCutsMs[sceneCutsMs.length - 1] ?? -1000;
        if (
          (meanDiff >= DIFF_MEAN_THRESHOLD || maxBlockDiff >= DIFF_BLOCK_THRESHOLD) &&
          tMs - lastCut >= 600
        ) {
          sceneCutsMs.push(tMs);
        }
      }
      prevPixels = new Uint8ClampedArray(imageData);

      // Accumulate sparse pixels across clip for representative dominant palette
      if (i % Math.max(1, Math.floor(probeTimestamps.length / 8)) === 0) {
        for (let p = 0; p < imageData.length; p += 64) {
          pooledSamples.push(imageData[p], imageData[p + 1], imageData[p + 2], 255);
        }
      }
    }

    // Release probe canvas early before allocating capture canvas
    probeCanvas.width = 0;
    probeCanvas.height = 0;
    probeCanvas = null;
    prevPixels = null;

    const { palette, avgBrightness, avgContrast, avgSaturation } = quantizePalette(
      new Uint8ClampedArray(pooledSamples),
      5
    );

    const samplingPlan = buildAdaptiveSamplingPlan({
      durationMs,
      sceneCutsMs,
      maxFrames: durationMs < 25_000 ? 16 : 14,
    });
    const pacingCutPerMin = calculatePacingCutPerMin(durationMs, sceneCutsMs);

    // Pass 2: capture compact JPEG frames (max 448px wide, q=0.65) for fast vision analysis
    captureCanvas = document.createElement("canvas");
    const maxDim = 448;
    const scale = Math.min(1, maxDim / Math.max(width, height));
    captureCanvas.width = Math.max(160, Math.round(width * scale));
    captureCanvas.height = Math.max(160, Math.round(height * scale));
    const captureCtx = captureCanvas.getContext("2d");
    if (!captureCtx) throw new Error("Canvas 2D context is unavailable.");

    const frames: ExtractedFrame[] = [];
    for (let i = 0; i < samplingPlan.sampledTimestampsMs.length; i++) {
      const tMs = samplingPlan.sampledTimestampsMs[i];
      onProgress?.(
        "Building adaptive frame pack",
        55 + Math.round((i / samplingPlan.sampledTimestampsMs.length) * 40)
      );
      await seekVideo(video, tMs / 1000);
      captureCtx.drawImage(video, 0, 0, captureCanvas.width, captureCanvas.height);
      const dataUrl = captureCanvas.toDataURL("image/jpeg", 0.65);
      const dataBase64 = dataUrl.split(",")[1] ?? "";
      const isCutWindow = samplingPlan.cutWindowsMs.some((w) => tMs >= w.startMs && tMs <= w.endMs);
      frames.push({
        timestampMs: tMs,
        mimeType: "image/jpeg",
        dataBase64,
        dataUrl,
        isCutWindow,
      });
    }

    onProgress?.("Local extraction complete", 100);

    return {
      localStats: {
        durationMs,
        width,
        height,
        aspectRatio,
        sceneCutsMs,
        pacingCutPerMin,
        dominantPaletteHex: palette,
        baselineBrightness: avgBrightness,
        baselineContrast: avgContrast,
        baselineSaturation: avgSaturation,
        samplingPlan,
      },
      frames,
    };
  } finally {
    prevPixels = null;
    if (probeCanvas) {
      probeCanvas.width = 0;
      probeCanvas.height = 0;
    }
    if (captureCanvas) {
      captureCanvas.width = 0;
      captureCanvas.height = 0;
    }
    releaseVideoElement(video);
    URL.revokeObjectURL(objectUrl);
  }
}
