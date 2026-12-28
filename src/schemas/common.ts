export type AspectRatio = "9:16" | "16:9" | "1:1" | "4:5";

export type FieldSource = "ai" | "user" | "default";

export interface NormalizedRect {
  x: number; // 0..1
  y: number; // 0..1
  w: number; // 0..1
  h: number; // 0..1
}

export interface MoodVector {
  energy: number;   // 0 (calm) .. 1 (explosive)
  valence: number;  // 0 (dark/moody) .. 1 (bright/upbeat)
  tension: number;  // 0 (relaxed) .. 1 (urgent/dramatic)
  warmth: number;   // 0 (cool/clinical) .. 1 (warm/organic)
  polish: number;   // 0 (raw/lo-fi) .. 1 (editorial/slick)
}

export interface SamplingPlan {
  durationMs: number;
  baseFps: 1 | 2;
  cutBurstFps: number;
  cutWindowsMs: Array<{ startMs: number; endMs: number }>;
  sampledTimestampsMs: number[];
  estimatedFrames: number;
  exceedsRecommendedDuration: boolean;
}

export interface SafeZoneInsets {
  top: number;    // 0..0.3
  right: number;  // 0..0.3
  bottom: number; // 0..0.3
  left: number;   // 0..0.3
}

export const DEFAULT_MOOD_VECTOR: MoodVector = {
  energy: 0.5,
  valence: 0.5,
  tension: 0.35,
  warmth: 0.5,
  polish: 0.6,
};

export const MOOD_VECTOR_SCHEMA = {
  type: "object",
  properties: {
    energy: { type: "number", description: "0 (calm) to 1 (high energy)" },
    valence: { type: "number", description: "0 (dark/moody) to 1 (bright/upbeat)" },
    tension: { type: "number", description: "0 (relaxed) to 1 (urgent/dramatic)" },
    warmth: { type: "number", description: "0 (cool/clinical) to 1 (warm/organic)" },
    polish: { type: "number", description: "0 (raw/lo-fi) to 1 (editorial/slick)" },
  },
  required: ["energy", "valence", "tension", "warmth", "polish"],
} as const;

export const NORMALIZED_RECT_SCHEMA = {
  type: "object",
  properties: {
    x: { type: "number" },
    y: { type: "number" },
    w: { type: "number" },
    h: { type: "number" },
  },
  required: ["x", "y", "w", "h"],
} as const;
