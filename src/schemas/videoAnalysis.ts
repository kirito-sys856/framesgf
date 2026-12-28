import {
  MOOD_VECTOR_SCHEMA,
  NORMALIZED_RECT_SCHEMA,
} from "./common.ts";
import type {
  AspectRatio,
  MoodVector,
  NormalizedRect,
  SafeZoneInsets,
  SamplingPlan,
} from "./common.ts";

export interface TypographyStroke {
  widthPx: number;
  colorHex: string;
}

export interface TypographyShadow {
  offsetX: number;
  offsetY: number;
  blurPx: number;
  colorRgba: string;
}

export interface TypographyBackgroundBox {
  colorHex: string;
  opacity: number;
  paddingX: number;
  paddingY: number;
  radiusPx: number;
}

export interface TypographyCue {
  id: string;
  sampleText: string;
  fontFamilyGuess: string;
  fontCategory: "sans" | "serif" | "display" | "mono" | "handwritten";
  fontStyle: "normal" | "italic";
  fontWeight: number;
  fontConfidence: number | null; // Optional/nullable from AI; defaulted in pure code
  fallbackStack: string[];
  textTransform: "none" | "uppercase" | "lowercase" | "title";
  textAlign: "left" | "center" | "right";
  relativeScale: number;
  letterSpacingEm: number;
  lineHeight: number;
  colorHex: string;
  accentColorHex?: string | null;
  stroke?: TypographyStroke | null;
  shadow?: TypographyShadow | null;
  backgroundBox?: TypographyBackgroundBox | null;
  wordHighlightMode: "none" | "active-word" | "fill-sweep";
  animationStyle: string;
  bounds: NormalizedRect;
  startMs: number;
  endMs: number;
  defaultedFields?: string[]; // Internal provenance tracker for pure-code fallback defaults
}

export interface TransitionCue {
  id: string;
  timestampMs: number;
  durationMs: number;
  type: "hard-cut" | "whip-pan" | "zoom" | "dissolve" | "flash" | "glitch" | "match-cut" | "mask-wipe";
  direction: "left" | "right" | "up" | "down" | "in" | "out" | "none";
  easing: string;
}

export interface FilterGrade {
  label: string;
  brightness: number;
  contrast: number;
  saturation: number;
  temperature: number;
  tint: number;
  vignette: number;
  grain: number;
  blurPx: number;
  cssFilterHint: string;
}

export interface MotionKeyframe {
  t: number; // 0..1 normalized progress
  x: number;
  y: number;
  scale: number;
  rotationDeg: number;
  opacity: number;
  blurPx: number;
}

export interface SpringConfig {
  stiffness: number;
  damping: number;
  mass: number;
}

export interface KineticMotionCue {
  id: string;
  target: "camera" | "subject" | "text" | "overlay" | "background";
  motionType: "push-in" | "pull-out" | "pan" | "shake" | "parallax" | "bounce" | "orbit" | "freeze";
  easing: string;
  intensity: number;
  anchorPoint: { x: number; y: number };
  loopMode: "once" | "ping-pong" | "repeat";
  syncTrigger: "enter" | "hold" | "exit" | "cut-sync";
  springConfig?: SpringConfig | null;     // Nullable from AI; safe default filled in pure code
  keyframes?: MotionKeyframe[] | null;    // Nullable from AI; derived from motionType in pure code
  startMs: number;
  endMs: number;
  defaultedFields?: string[]; // Internal provenance tracker for pure-code fallback defaults
}

export interface DetectedObjectCue {
  id: string;
  label: string;
  role: "subject" | "prop" | "product" | "ui-card" | "icon" | "background";
  bounds: NormalizedRect;
  startMs: number;
  endMs: number;
}

export interface GridCell {
  id: string;
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
  role: "media" | "headline" | "caption" | "cta" | "b-roll" | "graphic" | "empty";
  zIndex: number;
  // Derived deterministically from rowHeights / colWidths / gutterRatio in gridMath.ts
  computedRect?: NormalizedRect;
}

export interface GridLayoutSpec {
  id: string;
  name: string;
  layoutType: "single" | "split-v" | "split-h" | "grid" | "bento" | "pip" | "table" | "freeform";
  rows: number;
  columns: number;
  rowHeights: number[]; // Canonical proportional weights (length === rows)
  colWidths: number[];  // Canonical proportional weights (length === columns)
  gutterRatio: number;
  borderRadiusPx: number;
  borderStyle: "none" | "hairline" | "solid" | "dashed";
  safeZone: SafeZoneInsets;
  tableHeaders?: string[] | null; // Nullable from AI; only meaningful for table layouts
  cells: GridCell[];
  startMs: number;
  endMs: number;
}

export interface ResolvedAudioAsset {
  provider: "freesound" | "pixabay" | "local";
  assetId: string;
  title: string;
  previewUrl: string;
  license: string;
  attribution: string;
}

export interface SfxCue {
  id: string;
  timestampMs: number;
  durationMs: number;
  source: "detected" | "suggested_for_visual";
  layer: "transient" | "riser" | "bed" | "foley";
  category: "whoosh" | "impact" | "riser" | "click" | "foley" | "chime" | "glitch" | "silence";
  intensity: number;
  fadeInMs: number;
  fadeOutMs: number;
  volumeDb: number;
  pan: number; // -1 (left) .. 1 (right)
  syncAnchor: "cut" | "text_pop" | "motion_peak" | "manual";
  searchKeywords: string[];
  resolvedAsset?: ResolvedAudioAsset | null;
}

export interface AtmosphereSpec {
  bedType: "ambient-drone" | "room-tone" | "lo-fi-hiss" | "vinyl-crackle" | "city-hum" | "wind" | "music-bed" | "minimal";
  reverbTail: "dry" | "room" | "hall" | "vast";
  stereoWidth: number;      // 0 (mono) .. 1 (wide)
  duckingDb: number;        // e.g., -12
  targetLufs: number | null; // Nullable from AI; defaulted to -14 in pure code
  ambientKeywords: string[];
  energyCurve: number[];    // 0..1 checkpoints across clip duration
  notes: string;
  defaultedFields?: string[]; // Internal provenance tracker for pure-code fallback defaults
}

// Computed deterministically in the browser BEFORE calling Gemini
export interface VideoLocalStats {
  durationMs: number;
  width: number;
  height: number;
  aspectRatio: AspectRatio;
  sceneCutsMs: number[];
  pacingCutPerMin: number;
  dominantPaletteHex: string[];
  baselineBrightness: number; // 0..2 (1 = neutral)
  baselineContrast: number;   // 0..2 (1 = neutral)
  baselineSaturation: number; // 0..2 (1 = neutral)
  samplingPlan: SamplingPlan;
}

export interface VideoAnalysis {
  id: string;
  schemaVersion: "2.0.0";
  sourceTitle: string;
  durationMs: number;
  aspectRatio: AspectRatio;
  samplingPlan: SamplingPlan;
  dominantPaletteHex: string[];
  pacingCutPerMin: number;
  sceneCutsMs: number[];
  localBaseline: {
    brightness: number;
    contrast: number;
    saturation: number;
  };
  mood: MoodVector;
  moodTags: string[]; // Derived in pure code from mood vector + aesthetic labels
  atmosphere: AtmosphereSpec;
  typography: TypographyCue[];
  transitions: TransitionCue[];
  filter: FilterGrade;
  motions: KineticMotionCue[];
  objects: DetectedObjectCue[];
  layouts: GridLayoutSpec[];
  sfxCues: SfxCue[];
  analyzedAt: string;
}

// Only semantic/creative fields that Gemini should extract from the adaptive frame pack.
// Pure-code metrics (durationMs, aspectRatio, sceneCutsMs, pacingCutPerMin, dominantPaletteHex)
// are NOT in Gemini's output schema; they are supplied as read-only input context.
// Fine-grained numeric estimates (springConfig, keyframes, targetLufs, fontConfidence, tableHeaders)
// are nullable so the model doesn't hallucinate precision.
export const VIDEO_ANALYSIS_RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    mood: MOOD_VECTOR_SCHEMA,
    atmosphere: {
      type: "object",
      properties: {
        bedType: {
          type: "string",
          enum: ["ambient-drone", "room-tone", "lo-fi-hiss", "vinyl-crackle", "city-hum", "wind", "music-bed", "minimal"],
        },
        reverbTail: { type: "string", enum: ["dry", "room", "hall", "vast"] },
        stereoWidth: { type: "number" },
        duckingDb: { type: "number" },
        targetLufs: {
          type: ["number", "null"],
          description: "Optional loudness target in LUFS. Return null if unsure.",
        },
        ambientKeywords: { type: "array", items: { type: "string" } },
        energyCurve: {
          type: "array",
          items: { type: "number" },
          description: "4 to 8 normalized 0..1 energy checkpoints across the clip.",
        },
        notes: { type: "string" },
      },
      required: ["bedType", "reverbTail", "stereoWidth", "duckingDb", "targetLufs", "ambientKeywords", "energyCurve", "notes"],
    },
    typography: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          sampleText: { type: "string" },
          fontFamilyGuess: { type: "string" },
          fontCategory: { type: "string", enum: ["sans", "serif", "display", "mono", "handwritten"] },
          fontStyle: { type: "string", enum: ["normal", "italic"] },
          fontWeight: { type: "integer" },
          fontConfidence: {
            type: ["number", "null"],
            description: "0..1 confidence score for font family match, or null if uncertain.",
          },
          textTransform: { type: "string", enum: ["none", "uppercase", "lowercase", "title"] },
          textAlign: { type: "string", enum: ["left", "center", "right"] },
          relativeScale: {
            type: "number",
            description:
              "Normalized font height as a fraction of frame height, strictly 0.02 to 0.25 — e.g., 0.04 subtitle, 0.08 lyric, 0.14 hero title. Do NOT output CSS em multipliers like 1.0.",
          },
          letterSpacingEm: { type: "number" },
          lineHeight: { type: "number" },
          colorHex: { type: "string" },
          accentColorHex: { type: ["string", "null"] },
          stroke: {
            type: ["object", "null"],
            properties: {
              widthPx: { type: "number" },
              colorHex: { type: "string" },
            },
            required: ["widthPx", "colorHex"],
          },
          shadow: {
            type: ["object", "null"],
            properties: {
              offsetX: { type: "number" },
              offsetY: { type: "number" },
              blurPx: { type: "number" },
              colorRgba: { type: "string" },
            },
            required: ["offsetX", "offsetY", "blurPx", "colorRgba"],
          },
          backgroundBox: {
            type: ["object", "null"],
            properties: {
              colorHex: { type: "string" },
              opacity: { type: "number" },
              paddingX: { type: "number" },
              paddingY: { type: "number" },
              radiusPx: { type: "number" },
            },
            required: ["colorHex", "opacity", "paddingX", "paddingY", "radiusPx"],
          },
          wordHighlightMode: { type: "string", enum: ["none", "active-word", "fill-sweep"] },
          animationStyle: { type: "string" },
          bounds: NORMALIZED_RECT_SCHEMA,
          startMs: { type: "integer" },
          endMs: { type: "integer" },
        },
        required: [
          "id", "sampleText", "fontFamilyGuess", "fontCategory", "fontStyle",
          "fontWeight", "fontConfidence", "textTransform", "textAlign",
          "relativeScale", "letterSpacingEm", "lineHeight", "colorHex",
          "wordHighlightMode", "animationStyle", "bounds", "startMs", "endMs",
        ],
      },
    },
    transitions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          timestampMs: { type: "integer" },
          durationMs: { type: "integer" },
          type: { type: "string", enum: ["hard-cut", "whip-pan", "zoom", "dissolve", "flash", "glitch", "match-cut", "mask-wipe"] },
          direction: { type: "string", enum: ["left", "right", "up", "down", "in", "out", "none"] },
          easing: { type: "string" },
        },
        required: ["id", "timestampMs", "durationMs", "type", "direction", "easing"],
      },
    },
    filter: {
      type: "object",
      properties: {
        label: { type: "string" },
        brightness: { type: "number" },
        contrast: { type: "number" },
        saturation: { type: "number" },
        temperature: { type: "number" },
        tint: { type: "number" },
        vignette: { type: "number" },
        grain: { type: "number" },
        blurPx: { type: "number" },
        cssFilterHint: { type: "string" },
      },
      required: ["label", "brightness", "contrast", "saturation", "temperature", "tint", "vignette", "grain", "blurPx", "cssFilterHint"],
    },
    motions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          target: { type: "string", enum: ["camera", "subject", "text", "overlay", "background"] },
          motionType: { type: "string", enum: ["push-in", "pull-out", "pan", "shake", "parallax", "bounce", "orbit", "freeze"] },
          easing: { type: "string" },
          intensity: { type: "number" },
          anchorPoint: {
            type: "object",
            properties: {
              x: { type: "number" },
              y: { type: "number" },
            },
            required: ["x", "y"],
          },
          loopMode: { type: "string", enum: ["once", "ping-pong", "repeat"] },
          syncTrigger: { type: "string", enum: ["enter", "hold", "exit", "cut-sync"] },
          springConfig: {
            type: ["object", "null"],
            description: "Optional spring estimate; return null to use pure-code preset.",
            properties: {
              stiffness: { type: "number" },
              damping: { type: "number" },
              mass: { type: "number" },
            },
            required: ["stiffness", "damping", "mass"],
          },
          keyframes: {
            type: ["array", "null"],
            description: "Optional normalized 0..1 keyframes; return null to derive from motionType in pure code.",
            items: {
              type: "object",
              properties: {
                t: { type: "number" },
                x: { type: "number" },
                y: { type: "number" },
                scale: { type: "number" },
                rotationDeg: { type: "number" },
                opacity: { type: "number" },
                blurPx: { type: "number" },
              },
              required: ["t", "x", "y", "scale", "rotationDeg", "opacity", "blurPx"],
            },
          },
          startMs: { type: "integer" },
          endMs: { type: "integer" },
        },
        required: [
          "id", "target", "motionType", "easing", "intensity",
          "anchorPoint", "loopMode", "syncTrigger", "springConfig", "keyframes",
          "startMs", "endMs",
        ],
      },
    },
    objects: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          label: { type: "string" },
          role: { type: "string", enum: ["subject", "prop", "product", "ui-card", "icon", "background"] },
          bounds: NORMALIZED_RECT_SCHEMA,
          startMs: { type: "integer" },
          endMs: { type: "integer" },
        },
        required: ["id", "label", "role", "bounds", "startMs", "endMs"],
      },
    },
    layouts: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          name: { type: "string" },
          layoutType: { type: "string", enum: ["single", "split-v", "split-h", "grid", "bento", "pip", "table", "freeform"] },
          rows: { type: "integer" },
          columns: { type: "integer" },
          rowHeights: { type: "array", items: { type: "number" } },
          colWidths: { type: "array", items: { type: "number" } },
          gutterRatio: { type: "number" },
          borderRadiusPx: { type: "number" },
          borderStyle: { type: "string", enum: ["none", "hairline", "solid", "dashed"] },
          tableHeaders: {
            type: ["array", "null"],
            description: "Header labels for table layouts only; null otherwise.",
            items: { type: "string" },
          },
          cells: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                row: { type: "integer" },
                col: { type: "integer" },
                rowSpan: { type: "integer" },
                colSpan: { type: "integer" },
                role: { type: "string", enum: ["media", "headline", "caption", "cta", "b-roll", "graphic", "empty"] },
                zIndex: { type: "integer" },
              },
              required: ["id", "row", "col", "rowSpan", "colSpan", "role", "zIndex"],
            },
          },
          startMs: { type: "integer" },
          endMs: { type: "integer" },
        },
        required: [
          "id", "name", "layoutType", "rows", "columns", "rowHeights", "colWidths",
          "gutterRatio", "borderRadiusPx", "borderStyle", "tableHeaders", "cells",
          "startMs", "endMs",
        ],
      },
    },
    sfxCues: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          timestampMs: { type: "integer" },
          durationMs: { type: "integer" },
          source: {
            type: "string",
            enum: ["detected", "suggested_for_visual"],
            description: "Use 'detected' only if actually heard in audio; use 'suggested_for_visual' for visual-only props or creative sound pairings.",
          },
          layer: { type: "string", enum: ["transient", "riser", "bed", "foley"] },
          category: { type: "string", enum: ["whoosh", "impact", "riser", "click", "foley", "chime", "glitch", "silence"] },
          intensity: { type: "number" },
          fadeInMs: { type: "integer" },
          fadeOutMs: { type: "integer" },
          volumeDb: { type: "number" },
          pan: { type: "number" },
          syncAnchor: { type: "string", enum: ["cut", "text_pop", "motion_peak", "manual"] },
          searchKeywords: { type: "array", items: { type: "string" } },
        },
        required: [
          "id", "timestampMs", "durationMs", "source", "layer", "category", "intensity",
          "fadeInMs", "fadeOutMs", "volumeDb", "pan", "syncAnchor", "searchKeywords",
        ],
      },
    },
  },
  required: ["mood", "atmosphere", "typography", "transitions", "filter", "motions", "objects", "layouts", "sfxCues"],
} as const;

export interface GeminiVideoAnalysisPayload {
  mood: MoodVector;
  atmosphere: AtmosphereSpec;
  typography: TypographyCue[];
  transitions: TransitionCue[];
  filter: FilterGrade;
  motions: KineticMotionCue[];
  objects: DetectedObjectCue[];
  layouts: Array<Omit<GridLayoutSpec, "safeZone">>;
  sfxCues: Array<Omit<SfxCue, "resolvedAsset">>;
}
