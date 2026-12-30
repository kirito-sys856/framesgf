import type { AspectRatio, FieldSource, MoodVector } from "./common.ts";
import type {
  AtmosphereSpec,
  FilterGrade,
  GridLayoutSpec,
  KineticMotionCue,
  SfxCue,
  TransitionCue,
  TypographyCue,
} from "./videoAnalysis.ts";

export type TemplateCategory =
  | "typography"
  | "transition"
  | "filter"
  | "motion"
  | "layout"
  | "sfx_cue"
  | "atmosphere";

export type TemplateParamValue =
  | string
  | number
  | boolean
  | null
  | string[]
  | number[]
  | Record<string, unknown>
  | Array<Record<string, unknown>>;

export type TemplateOrigin = "extracted" | "remixed" | "manual";

export interface TemplateItem {
  id: string;
  schemaVersion: "2.0.0";
  name: string;
  category: TemplateCategory;
  origin: TemplateOrigin;
  readonly isBuiltin?: boolean;
  sourceAnalysisId?: string;
  mood: MoodVector;
  moodTags: string[];
  tags: string[];
  paletteHex: string[];
  defaultDurationMs: number;
  // Provenance & manual-override locking (audit fix)
  lockedFields: string[];
  fieldSource: Record<string, FieldSource>;
  // Renderer-agnostic structured parameters (consumed by CSS/Canvas now, Remotion/FFmpeg later)
  params: Record<string, TemplateParamValue>;
  // Typed convenience payload references when applicable
  typedSnapshot?: {
    typography?: Partial<TypographyCue>;
    transition?: Partial<TransitionCue>;
    filter?: Partial<FilterGrade>;
    motion?: Partial<KineticMotionCue>;
    layout?: Partial<GridLayoutSpec>;
    sfxCue?: Partial<SfxCue>;
    atmosphere?: Partial<AtmosphereSpec>;
  };
  previewHint: {
    cssFilter?: string;
    cssTransform?: string;
    easing?: string;
    aspectRatio?: AspectRatio;
  };
  usageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CompatibilityBreakdown {
  moodHarmony: number;     // 0..100
  pacingAlignment: number; // 0..100
  paletteCohesion: number; // 0..100
  coverageScore: number;   // 0..100
}

export type BundleBgStyle =
  | "organic-wash"
  | "editorial-grain"
  | "brutalist-sweep"
  | "terminal-matrix";

export type BundleTransitionStyle =
  | "mask-slide"
  | "hard-cut-flash"
  | "soft-dissolve"
  | "typewriter-snap";

export type BundleAccentRule = "verbs-only" | "contrast-word" | "keyword";

export type BundleMotionCurve = "editorial-ease" | "snappy-spring" | "linear-type";

export interface BundleDesignSystem {
  palette: {
    ground: string;
    secondaryWash: string;
    ink: string;
    accent: string;
  };
  bgStyle: BundleBgStyle;
  showGrid: boolean;
  showCornerMarks: boolean;
  transition: BundleTransitionStyle;
  accentRule: BundleAccentRule;
  motionCurve: BundleMotionCurve;
}

export interface PairedBundle {
  id: string;
  schemaVersion: "2.0.0";
  name: string;
  namingSource: "rule_generated" | "ai_inspected" | "user_custom";
  readonly isBuiltin?: boolean;
  description: string;
  mood: MoodVector;
  moodTags: string[]; // Always derived in pure code from mood vector
  slots: {
    layoutId?: string;
    typographyId?: string;
    transitionIds: string[];
    filterId?: string;
    motionIds: string[];
    sfxIds: string[];
    atmosphereId?: string;
  };
  designSystem?: BundleDesignSystem;
  compatibilityScore: number;
  scoreBreakdown: CompatibilityBreakdown;
  lockedFields: string[];
  fieldSource: Record<string, FieldSource>;
  // Populated ONLY when user manually clicks "Inspect" or "Name this remix" (Phase 4)
  aiEvaluation?: {
    critique: string;
    bestUseCases: string[];
    suggestedTweaks: string[];
    inspectedAt: string;
  };
  createdAt: string;
  updatedAt: string;
}

// Note: TEMPLATE_ITEM_RESPONSE_SCHEMA intentionally removed from Gemini API registry.
// Template extraction and remixing are pure-code operations.

// Used ONLY on manual user click of "Inspect / Name this remix" (Phase 4).
// moodTags removed (derived deterministically from MoodVector in pure code).
export const PAIRED_BUNDLE_INSPECT_RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    suggestedName: { type: "string" },
    critique: { type: "string" },
    bestUseCases: { type: "array", items: { type: "string" } },
    suggestedTweaks: { type: "array", items: { type: "string" } },
  },
  required: ["suggestedName", "critique", "bestUseCases", "suggestedTweaks"],
} as const;
