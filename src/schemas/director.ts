import type { MoodVector } from "./common.ts";

export type SongSectionRole = "intro" | "verse" | "build" | "drop" | "outro";

export interface SongSection {
  id: string;
  role: SongSectionRole;
  startMs: number;
  endMs: number;
  avgEnergy: number;
}

export interface AudioSongProfile {
  fileName: string;
  durationMs: number;
  estimatedBpm: number;
  bpmConfidence: number; // 0..1
  energyBuckets: number[]; // ~1s normalized 0..1 RMS loudness curve
  sections: SongSection[];
  beatMarkersMs: number[]; // peak onset timestamps spaced >=350ms apart, max 60
}

export type VibeOverride =
  | "auto"
  | "dark/moody"
  | "high-energy"
  | "warm/nostalgic"
  | "clean/editorial";

export interface BundleStyleDna {
  bundleId: string;
  bundleName: string;
  mood: MoodVector;
  moodTags: string[];
  paletteHex: string[];
  typographyStyle: string;
  filterLabel: string;
  layoutType: string;
  avgTransitionMs: number;
}

export interface DirectorSegment {
  startMs: number;
  endMs: number;
  role: SongSectionRole;
  visualConcept: string;
  onScreenText: string;
  typographyStyle: string;
  transitionIn: string;
  sfxCue: string;
  energyNote: string;
}

export interface VideoBlueprint {
  title: string;
  styleDirection: string;
  colorStrategy: string;
  pacingRule: string;
  whyStyleFits: string;
  hookPlan: string;
  segments: DirectorSegment[];
  cutMomentsMs: number[];
}

export type TargetReelDuration = 15_000 | 30_000 | 45_000 | "full";

export interface ReelWindowSelection {
  startMs: number;
  endMs: number;
  targetDurationMs: number;
  reason: string;
}

export interface SavedDirectorPlan {
  id: string;
  createdAt: string;
  songTitle: string;
  vibeOverride: VibeOverride;
  bundleId: string;
  bundleName: string;
  targetAspectRatio?: "9:16" | "4:5" | "1:1" | "16:9";
  targetDurationMs?: number;
  windowStartMs?: number;
  windowEndMs?: number;
  audioOffsetMs?: number;
  windowReason?: string;
  audioProfile: AudioSongProfile;
  blueprint: VideoBlueprint;
}

export const VIDEO_BLUEPRINT_RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string", description: "Short punchy creative concept title for the edit." },
    styleDirection: {
      type: "string",
      description: "2-3 sentence cohesive visual direction anchored to the selected Vault Bundle.",
    },
    colorStrategy: {
      type: "string",
      description: "How to deploy the bundle's paletteHex and filter mood across low vs high energy sections.",
    },
    pacingRule: {
      type: "string",
      description: "Concrete cut cadence rule tied to the song's estimated BPM and energy curve.",
    },
    whyStyleFits: {
      type: "string",
      description: "Why the selected Vault Bundle matches this track's tempo, mood, and structure.",
    },
    hookPlan: {
      type: "string",
      description: "First 0-3s visual + on-screen text hook designed to stop the scroll immediately.",
    },
    segments: {
      type: "array",
      description: "One director segment per song section, strictly matching section startMs, endMs, and role.",
      items: {
        type: "object",
        properties: {
          startMs: { type: "integer" },
          endMs: { type: "integer" },
          role: { type: "string", enum: ["intro", "verse", "build", "drop", "outro"] },
          visualConcept: { type: "string" },
          onScreenText: { type: "string" },
          typographyStyle: { type: "string" },
          transitionIn: { type: "string" },
          sfxCue: { type: "string" },
          energyNote: { type: "string" },
        },
        required: [
          "startMs",
          "endMs",
          "role",
          "visualConcept",
          "onScreenText",
          "typographyStyle",
          "transitionIn",
          "sfxCue",
          "energyNote",
        ],
      },
    },
    cutMomentsMs: {
      type: "array",
      description: "Key hero cut timestamps in ms snapped to the provided beatMarkersMs.",
      items: { type: "integer" },
    },
  },
  required: [
    "title",
    "styleDirection",
    "colorStrategy",
    "pacingRule",
    "whyStyleFits",
    "hookPlan",
    "segments",
    "cutMomentsMs",
  ],
} as const;
