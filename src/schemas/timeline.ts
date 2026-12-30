import type { FieldSource } from "./common.ts";
import type {
  FilterGrade,
  GridLayoutSpec,
  KineticMotionCue,
  ResolvedAudioAsset,
  SfxCue,
  TypographyCue,
} from "./videoAnalysis.ts";

export type TimelineTrackKind = "video" | "overlay" | "text" | "fx" | "audio" | "sfx";

export interface SessionRawMediaItem {
  id: string;
  name: string;
  kind: "video" | "image";
  objectUrl: string;
  durationMs: number;
  width: number;
  height: number;
}

export type VisualMode = "pure-kinetic" | "broll-type";

export type KineticComposition =
  | "hero-center"
  | "left-rule"
  | "ghost-depth"
  | "split-wipe"
  | "corner-stack";

export interface KineticClipMeta {
  composition: KineticComposition;
  index: number;
  total: number;
  isDropFlash: boolean;
  accentWordIndex: number;
  isEndTag?: boolean;
}

export interface TimelineClip {
  id: string;
  trackId: string;
  label: string;
  startMs: number;
  endMs: number;
  sourceStartMs?: number;
  rawAssetId?: string;
  templateId?: string;
  kineticMeta?: KineticClipMeta;
  lockedFields: string[];
  fieldSource: Record<string, FieldSource>;
  params: Record<string, string | number | boolean | null>;
  resolvedAsset?: ResolvedAudioAsset | null;
}

export interface TimelineTrack {
  id: string;
  kind: TimelineTrackKind;
  name: string;
  locked: boolean;
  muted: boolean;
  clips: TimelineClip[];
}

export interface TimelineState {
  id: string;
  revision: number; // Monotonically incremented on every applied patch
  durationMs: number;
  audioOffsetMs?: number; // Start offset into attached session song (used for sliced Reel windows)
  visualMode?: VisualMode; // Optional render mode ("pure-kinetic" | "broll-type", defaults to "broll-type")
  tracks: TimelineTrack[];
}

export type TimelinePatchOpType =
  | "add_track"
  | "remove_track"
  | "add_clip"
  | "remove_clip"
  | "move_clip"
  | "trim_clip"
  | "split_clip"
  | "update_clip_params"
  | "apply_template"
  | "set_transition"
  | "set_filter"
  | "add_audio_cue"
  | "set_duration";

export interface TypedTimelineOpOverrides {
  typographyParams?: Partial<TypographyCue> | null;
  filterParams?: Partial<FilterGrade> | null;
  motionParams?: Partial<KineticMotionCue> | null;
  layoutParams?: Partial<GridLayoutSpec> | null;
  audioParams?: Partial<SfxCue> | null;
}

export interface TimelinePatchOp {
  opId: string;
  type: TimelinePatchOpType;
  targetTrackId?: string;
  targetClipId?: string;
  outputClipIds?: string[]; // Pinned deterministically before apply for split/add undo safety
  templateId?: string;
  startMs?: number;
  endMs?: number;
  splitAtMs?: number;
  durationMs?: number;
  trackKind?: TimelineTrackKind;
  label?: string;
  mergeMode?: "merge" | "replace";
  unsetKeys?: string[];
  overrides?: TypedTimelineOpOverrides | null;
  isDestructive: boolean;
}

export interface ClipSnapshot {
  clip: TimelineClip;
  trackId: string;
  index: number;
}

export interface TimelinePatch {
  patchId: string;
  schemaVersion: "2.0.0";
  baseRevision: number; // Concurrency guard: must match TimelineState.revision before apply
  source: "manual" | "ai_chat" | "bundle_apply" | "undo";
  summary: string;
  reasoning?: string;
  destructive: boolean;
  requiresApproval: boolean;
  approvalReasons: string[];
  affectedTrackIds: string[];
  affectedClipIds: string[];
  operations: TimelinePatchOp[];
  // Pre-image snapshots captured deterministically by patchEngine.ts on apply for reliable undo
  previousClips?: ClipSnapshot[];
  previousDurationMs?: number;
  previousStateSnapshot?: TimelineState;
  nextStateSnapshot?: TimelineState;
  createdAt: string;
}

// Replaces unconstrained paramsJson with typed nullable sub-objects
export const TIMELINE_PATCH_RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    baseRevision: { type: "integer" },
    summary: { type: "string" },
    reasoning: { type: "string" },
    affectedTrackIds: { type: "array", items: { type: "string" } },
    affectedClipIds: { type: "array", items: { type: "string" } },
    operations: {
      type: "array",
      items: {
        type: "object",
        properties: {
          opId: { type: "string" },
          type: {
            type: "string",
            enum: [
              "add_track", "remove_track", "add_clip", "remove_clip",
              "move_clip", "trim_clip", "split_clip", "update_clip_params",
              "apply_template", "set_transition", "set_filter",
              "add_audio_cue", "set_duration",
            ],
          },
          targetTrackId: { type: ["string", "null"] },
          targetClipId: { type: ["string", "null"] },
          templateId: { type: ["string", "null"] },
          startMs: { type: ["integer", "null"] },
          endMs: { type: ["integer", "null"] },
          splitAtMs: { type: ["integer", "null"] },
          durationMs: { type: ["integer", "null"] },
          trackKind: { type: ["string", "null"], enum: ["video", "overlay", "text", "fx", "audio", "sfx", null] },
          label: { type: ["string", "null"] },
          mergeMode: { type: ["string", "null"], enum: ["merge", "replace", null] },
          unsetKeys: { type: ["array", "null"], items: { type: "string" } },
          overrides: {
            type: ["object", "null"],
            properties: {
              typographyParams: {
                type: ["object", "null"],
                properties: {
                  fontFamilyGuess: { type: ["string", "null"] },
                  fontWeight: { type: ["integer", "null"] },
                  colorHex: { type: ["string", "null"] },
                  relativeScale: { type: ["number", "null"] },
                  textAlign: { type: ["string", "null"], enum: ["left", "center", "right", null] },
                  textTransform: { type: ["string", "null"], enum: ["none", "uppercase", "lowercase", "title", null] },
                },
              },
              filterParams: {
                type: ["object", "null"],
                properties: {
                  label: { type: ["string", "null"] },
                  brightness: { type: ["number", "null"] },
                  contrast: { type: ["number", "null"] },
                  saturation: { type: ["number", "null"] },
                  temperature: { type: ["number", "null"] },
                  vignette: { type: ["number", "null"] },
                  grain: { type: ["number", "null"] },
                },
              },
              motionParams: {
                type: ["object", "null"],
                properties: {
                  motionType: { type: ["string", "null"] },
                  easing: { type: ["string", "null"] },
                  intensity: { type: ["number", "null"] },
                  loopMode: { type: ["string", "null"], enum: ["once", "ping-pong", "repeat", null] },
                },
              },
              audioParams: {
                type: ["object", "null"],
                properties: {
                  volumeDb: { type: ["number", "null"] },
                  fadeInMs: { type: ["integer", "null"] },
                  fadeOutMs: { type: ["integer", "null"] },
                  pan: { type: ["number", "null"] },
                  searchKeywords: { type: ["array", "null"], items: { type: "string" } },
                },
              },
            },
          },
          isDestructive: { type: "boolean" },
        },
        required: ["opId", "type", "isDestructive"],
      },
    },
  },
  required: ["baseRevision", "summary", "affectedTrackIds", "affectedClipIds", "operations"],
} as const;
