import type { MoodVector } from "../schemas/common.ts";
import type { BundleDesignSystem, PairedBundle, TemplateItem } from "../schemas/template.ts";
import { scoreTemplateBundle } from "./compatibilityScorer.ts";
import { deriveMoodTags } from "./mood.ts";
import { TYPOGRAPHY_PRESETS, type TypographyPresetId } from "./typographyPresets.ts";

const BUILTIN_CREATED_AT = "2026-01-01T00:00:00.000Z";

interface StarterPackSpec {
  slug: string;
  bundleId: string;
  name: string;
  description: string;
  presetId: TypographyPresetId;
  mood: MoodVector;
  layoutType: "single" | "split";
  transitionType: "dissolve" | "flash-cut" | "whip" | "dip";
  transitionDurationMs: number;
  motionType: "push-in" | "pull-out" | "pan" | "shake" | "bounce";
  motionIntensity: number;
  sfxCategory: "whoosh" | "impact" | "chime" | "click" | "glitch" | "foley";
  filterLabel: string;
  filter: {
    brightness: number;
    contrast: number;
    saturation: number;
    vignette: number;
    grain: number;
    temperature: number;
  };
  basePaletteHex: string[];
  designSystem: BundleDesignSystem;
}

const STARTER_PACK_SPECS: StarterPackSpec[] = [
  {
    slug: "midnight_indie_noir",
    bundleId: "builtin_bnd_midnight_indie_noir",
    name: "Midnight Indie Noir",
    description: "Warm editorial serif + sans duo with subtle 35mm film grain for moody night reels.",
    presetId: "editorial-noir",
    mood: { energy: 0.48, valence: 0.25, tension: 0.58, warmth: 0.62, polish: 0.84 },
    layoutType: "single",
    transitionType: "dissolve",
    transitionDurationMs: 320,
    motionType: "push-in",
    motionIntensity: 0.55,
    sfxCategory: "whoosh",
    filterLabel: "Warm Noir Film",
    filter: { brightness: 0.94, contrast: 1.12, saturation: 0.88, vignette: 0.34, grain: 0.18, temperature: 0.14 },
    basePaletteHex: [
      "#0B0D10",
      TYPOGRAPHY_PRESETS["editorial-noir"].accentHex,
      TYPOGRAPHY_PRESETS["editorial-noir"].fillHex,
      "#1A1E26",
    ],
    designSystem: {
      palette: {
        ground: "#0B0D10",
        secondaryWash: "#1D2432",
        ink: TYPOGRAPHY_PRESETS["editorial-noir"].fillHex,
        accent: TYPOGRAPHY_PRESETS["editorial-noir"].accentHex,
      },
      bgStyle: "organic-wash",
      showGrid: false,
      showCornerMarks: false,
      transition: "soft-dissolve",
      accentRule: "contrast-word",
      motionCurve: "editorial-ease",
    },
  },
  {
    slug: "kinetic_orange_punch",
    bundleId: "builtin_bnd_kinetic_orange_punch",
    name: "Kinetic Orange Punch",
    description: "High-impact heavy sans word pops with crisp flash cuts locked to drops.",
    presetId: "orange-kinetic",
    mood: { energy: 0.86, valence: 0.55, tension: 0.78, warmth: 0.68, polish: 0.78 },
    layoutType: "single",
    transitionType: "flash-cut",
    transitionDurationMs: 200,
    motionType: "push-in",
    motionIntensity: 0.85,
    sfxCategory: "impact",
    filterLabel: "Signal Punch Contrast",
    filter: { brightness: 0.98, contrast: 1.16, saturation: 1.08, vignette: 0.26, grain: 0.12, temperature: 0.12 },
    basePaletteHex: [
      "#0B0D10",
      TYPOGRAPHY_PRESETS["orange-kinetic"].accentHex,
      TYPOGRAPHY_PRESETS["orange-kinetic"].fillHex,
      "#24160A",
    ],
    designSystem: {
      palette: {
        ground: "#0D0B0A",
        secondaryWash: "#3B1D0A",
        ink: TYPOGRAPHY_PRESETS["orange-kinetic"].fillHex,
        accent: TYPOGRAPHY_PRESETS["orange-kinetic"].accentHex,
      },
      bgStyle: "brutalist-sweep",
      showGrid: false,
      showCornerMarks: false,
      transition: "hard-cut-flash",
      accentRule: "verbs-only",
      motionCurve: "snappy-spring",
    },
  },
  {
    slug: "clean_music_player_split",
    bundleId: "builtin_bnd_clean_music_player_split",
    name: "Clean Music Player Split",
    description: "Airy wide-tracked lyric typography balanced with clean split-frame breathing room.",
    presetId: "airy-spotify",
    mood: { energy: 0.44, valence: 0.58, tension: 0.32, warmth: 0.52, polish: 0.92 },
    layoutType: "split",
    transitionType: "dissolve",
    transitionDurationMs: 350,
    motionType: "pull-out",
    motionIntensity: 0.42,
    sfxCategory: "chime",
    filterLabel: "Clean Airy Grade",
    filter: { brightness: 1.0, contrast: 1.06, saturation: 0.96, vignette: 0.2, grain: 0.08, temperature: 0.02 },
    basePaletteHex: [
      "#0F172A",
      TYPOGRAPHY_PRESETS["airy-spotify"].accentHex,
      TYPOGRAPHY_PRESETS["airy-spotify"].fillHex,
      "#1E293B",
    ],
    designSystem: {
      palette: {
        ground: "#0F172A",
        secondaryWash: "#1E293B",
        ink: TYPOGRAPHY_PRESETS["airy-spotify"].fillHex,
        accent: TYPOGRAPHY_PRESETS["airy-spotify"].accentHex,
      },
      bgStyle: "editorial-grain",
      showGrid: false,
      showCornerMarks: false,
      transition: "mask-slide",
      accentRule: "keyword",
      motionCurve: "editorial-ease",
    },
  },
  {
    slug: "dark_ui_editorial",
    bundleId: "builtin_bnd_dark_ui_editorial",
    name: "Dark UI Editorial",
    description: "Sleek terminal-pink & sky-blue typewriter titles with crisp whip pans.",
    presetId: "dark-ui-code",
    mood: { energy: 0.56, valence: 0.36, tension: 0.54, warmth: 0.24, polish: 0.9 },
    layoutType: "single",
    transitionType: "whip",
    transitionDurationMs: 240,
    motionType: "pan",
    motionIntensity: 0.6,
    sfxCategory: "click",
    filterLabel: "Cool Dark Studio",
    filter: { brightness: 0.95, contrast: 1.1, saturation: 0.92, vignette: 0.28, grain: 0.1, temperature: -0.18 },
    basePaletteHex: [
      "#090C12",
      TYPOGRAPHY_PRESETS["dark-ui-code"].fillHex,
      TYPOGRAPHY_PRESETS["dark-ui-code"].accentHex,
      TYPOGRAPHY_PRESETS["dark-ui-code"].secondaryAccentHex ?? "#F8FAFC",
    ],
    designSystem: {
      palette: {
        ground: "#090C12",
        secondaryWash: "#172033",
        ink: TYPOGRAPHY_PRESETS["dark-ui-code"].fillHex,
        accent: TYPOGRAPHY_PRESETS["dark-ui-code"].accentHex,
      },
      bgStyle: "terminal-matrix",
      showGrid: true,
      showCornerMarks: true,
      transition: "typewriter-snap",
      accentRule: "keyword",
      motionCurve: "linear-type",
    },
  },
  {
    slug: "retro_crt_loop",
    bundleId: "builtin_bnd_retro_crt_loop",
    name: "Retro CRT Loop",
    description: "Bitmap Win95 pixel titles, muted analog palette, CRT scanlines, and tape grain.",
    presetId: "win95-bitmap",
    mood: { energy: 0.52, valence: 0.42, tension: 0.44, warmth: 0.48, polish: 0.28 },
    layoutType: "single",
    transitionType: "dip",
    transitionDurationMs: 260,
    motionType: "shake",
    motionIntensity: 0.5,
    sfxCategory: "glitch",
    filterLabel: "Retro CRT Film",
    filter: { brightness: 0.94, contrast: 1.14, saturation: 0.86, vignette: 0.36, grain: 0.24, temperature: -0.05 },
    basePaletteHex: [
      "#101218",
      TYPOGRAPHY_PRESETS["win95-bitmap"].accentHex,
      TYPOGRAPHY_PRESETS["win95-bitmap"].fillHex,
      "#232533",
    ],
    designSystem: {
      palette: {
        ground: "#101218",
        secondaryWash: "#232533",
        ink: TYPOGRAPHY_PRESETS["win95-bitmap"].fillHex,
        accent: TYPOGRAPHY_PRESETS["win95-bitmap"].accentHex,
      },
      bgStyle: "terminal-matrix",
      showGrid: true,
      showCornerMarks: true,
      transition: "typewriter-snap",
      accentRule: "keyword",
      motionCurve: "linear-type",
    },
  },
  {
    slug: "raw_paper_comic_cuts",
    bundleId: "builtin_bnd_raw_paper_comic_cuts",
    name: "Raw Paper / Comic Cuts",
    description: "Hand-drawn coral marker captions, punchy bounce cuts, and tactile film texture.",
    presetId: "flipnote-comic",
    mood: { energy: 0.78, valence: 0.62, tension: 0.66, warmth: 0.72, polish: 0.22 },
    layoutType: "single",
    transitionType: "whip",
    transitionDurationMs: 190,
    motionType: "bounce",
    motionIntensity: 0.74,
    sfxCategory: "foley",
    filterLabel: "Raw Warm Paper",
    filter: { brightness: 0.99, contrast: 1.14, saturation: 1.04, vignette: 0.24, grain: 0.22, temperature: 0.16 },
    basePaletteHex: [
      "#141115",
      TYPOGRAPHY_PRESETS["flipnote-comic"].accentHex,
      TYPOGRAPHY_PRESETS["flipnote-comic"].fillHex,
      "#2B2226",
    ],
    designSystem: {
      palette: {
        ground: "#141115",
        secondaryWash: "#2E1C21",
        ink: TYPOGRAPHY_PRESETS["flipnote-comic"].fillHex,
        accent: TYPOGRAPHY_PRESETS["flipnote-comic"].accentHex,
      },
      bgStyle: "brutalist-sweep",
      showGrid: false,
      showCornerMarks: false,
      transition: "hard-cut-flash",
      accentRule: "verbs-only",
      motionCurve: "snappy-spring",
    },
  },
];

function buildStarterPack(spec: StarterPackSpec): {
  bundle: PairedBundle;
  templates: TemplateItem[];
} {
  const preset = TYPOGRAPHY_PRESETS[spec.presetId];
  const moodTags = deriveMoodTags(spec.mood);
  const idPrefix = `builtin_tpl_${spec.slug}`;

  const layoutTpl: TemplateItem = {
    id: `${idPrefix}_layout`,
    schemaVersion: "2.0.0",
    name: `${spec.name} Frame`,
    category: "layout",
    origin: "manual",
    isBuiltin: true,
    mood: spec.mood,
    moodTags,
    tags: ["starter-pack", spec.layoutType],
    paletteHex: spec.basePaletteHex,
    defaultDurationMs: 2_500,
    lockedFields: [],
    fieldSource: { layoutType: "default" },
    params: {
      layoutType: spec.layoutType,
      aspectRatio: "9:16",
    },
    previewHint: { aspectRatio: "9:16" },
    usageCount: 0,
    createdAt: BUILTIN_CREATED_AT,
    updatedAt: BUILTIN_CREATED_AT,
  };

  const typographyTpl: TemplateItem = {
    id: `${idPrefix}_type`,
    schemaVersion: "2.0.0",
    name: `${spec.name} Type (${preset.label})`,
    category: "typography",
    origin: "manual",
    isBuiltin: true,
    mood: spec.mood,
    moodTags,
    tags: ["starter-pack", spec.presetId],
    paletteHex: [preset.fillHex, preset.accentHex],
    defaultDurationMs: 2_800,
    lockedFields: [],
    fieldSource: { presetId: "default" },
    params: {
      presetId: preset.id,
      fontFamilyGuess: preset.fontFamily,
      fontWeight: preset.weight,
      colorHex: preset.fillHex,
      accentColorHex: preset.accentHex,
      relativeScale: 0.068,
      textTransform: preset.uppercase ? "uppercase" : "none",
      animationStyle: preset.defaultAnimation,
    },
    typedSnapshot: {
      typography: {
        fontFamilyGuess: preset.fontFamily,
        fontWeight: preset.weight,
        colorHex: preset.fillHex,
        relativeScale: 0.068,
        textAlign: "center",
        textTransform: preset.uppercase ? "uppercase" : "none",
      },
    },
    previewHint: { aspectRatio: "9:16" },
    usageCount: 0,
    createdAt: BUILTIN_CREATED_AT,
    updatedAt: BUILTIN_CREATED_AT,
  };

  const transitionTpl: TemplateItem = {
    id: `${idPrefix}_trn`,
    schemaVersion: "2.0.0",
    name: `${spec.name} Cut (${spec.transitionType})`,
    category: "transition",
    origin: "manual",
    isBuiltin: true,
    mood: spec.mood,
    moodTags,
    tags: ["starter-pack", spec.transitionType],
    paletteHex: spec.basePaletteHex,
    defaultDurationMs: spec.transitionDurationMs,
    lockedFields: [],
    fieldSource: { type: "default" },
    params: {
      type: spec.transitionType,
    },
    previewHint: { aspectRatio: "9:16" },
    usageCount: 0,
    createdAt: BUILTIN_CREATED_AT,
    updatedAt: BUILTIN_CREATED_AT,
  };

  const filterTpl: TemplateItem = {
    id: `${idPrefix}_flt`,
    schemaVersion: "2.0.0",
    name: spec.filterLabel,
    category: "filter",
    origin: "manual",
    isBuiltin: true,
    mood: spec.mood,
    moodTags,
    tags: ["starter-pack", "grade"],
    paletteHex: spec.basePaletteHex,
    defaultDurationMs: 30_000,
    lockedFields: [],
    fieldSource: { label: "default" },
    params: {
      label: spec.filterLabel,
      brightness: spec.filter.brightness,
      contrast: spec.filter.contrast,
      saturation: spec.filter.saturation,
      vignette: spec.filter.vignette,
      grain: spec.filter.grain,
      temperature: spec.filter.temperature,
      blurPx: 0,
    },
    typedSnapshot: {
      filter: {
        label: spec.filterLabel,
        brightness: spec.filter.brightness,
        contrast: spec.filter.contrast,
        saturation: spec.filter.saturation,
        temperature: spec.filter.temperature,
        vignette: spec.filter.vignette,
        grain: spec.filter.grain,
      },
    },
    previewHint: {
      cssFilter: `brightness(${spec.filter.brightness}) contrast(${spec.filter.contrast}) saturate(${spec.filter.saturation})`,
      aspectRatio: "9:16",
    },
    usageCount: 0,
    createdAt: BUILTIN_CREATED_AT,
    updatedAt: BUILTIN_CREATED_AT,
  };

  const motionTpl: TemplateItem = {
    id: `${idPrefix}_mot`,
    schemaVersion: "2.0.0",
    name: `${spec.name} Motion (${spec.motionType})`,
    category: "motion",
    origin: "manual",
    isBuiltin: true,
    mood: spec.mood,
    moodTags,
    tags: ["starter-pack", spec.motionType],
    paletteHex: spec.basePaletteHex,
    defaultDurationMs: 2_000,
    lockedFields: [],
    fieldSource: { motionType: "default" },
    params: {
      motionType: spec.motionType,
      intensity: spec.motionIntensity,
      easing: "ease-out",
      loopMode: "once",
    },
    previewHint: { aspectRatio: "9:16" },
    usageCount: 0,
    createdAt: BUILTIN_CREATED_AT,
    updatedAt: BUILTIN_CREATED_AT,
  };

  const sfxTpl: TemplateItem = {
    id: `${idPrefix}_sfx`,
    schemaVersion: "2.0.0",
    name: `${spec.name} SFX (${spec.sfxCategory})`,
    category: "sfx_cue",
    origin: "manual",
    isBuiltin: true,
    mood: spec.mood,
    moodTags,
    tags: ["starter-pack", spec.sfxCategory],
    paletteHex: spec.basePaletteHex,
    defaultDurationMs: 420,
    lockedFields: [],
    fieldSource: { category: "default" },
    params: {
      category: spec.sfxCategory,
      volumeDb: -8,
      fadeInMs: 12,
      fadeOutMs: 110,
      pan: 0,
      intensity: Math.min(0.9, spec.motionIntensity),
    },
    previewHint: { aspectRatio: "9:16" },
    usageCount: 0,
    createdAt: BUILTIN_CREATED_AT,
    updatedAt: BUILTIN_CREATED_AT,
  };

  const atmosphereTpl: TemplateItem = {
    id: `${idPrefix}_atmo`,
    schemaVersion: "2.0.0",
    name: `${spec.name} Atmosphere`,
    category: "atmosphere",
    origin: "manual",
    isBuiltin: true,
    mood: spec.mood,
    moodTags,
    tags: ["starter-pack", "atmosphere"],
    paletteHex: spec.basePaletteHex,
    defaultDurationMs: 30_000,
    lockedFields: [],
    fieldSource: { blendMode: "default" },
    params: {
      effectType: spec.filter.grain >= 0.2 ? "grain-dust" : "bokeh-flare",
      opacity: 0.35,
      intensity: 0.6,
    },
    previewHint: { aspectRatio: "9:16" },
    usageCount: 0,
    createdAt: BUILTIN_CREATED_AT,
    updatedAt: BUILTIN_CREATED_AT,
  };

  const templates: TemplateItem[] = [
    layoutTpl,
    typographyTpl,
    transitionTpl,
    filterTpl,
    motionTpl,
    sfxTpl,
    atmosphereTpl,
  ];
  const scored = scoreTemplateBundle(templates);

  const bundle: PairedBundle = {
    id: spec.bundleId,
    schemaVersion: "2.0.0",
    name: spec.name,
    namingSource: "rule_generated",
    isBuiltin: true,
    description: spec.description,
    mood: spec.mood,
    moodTags,
    slots: {
      layoutId: layoutTpl.id,
      typographyId: typographyTpl.id,
      transitionIds: [transitionTpl.id],
      filterId: filterTpl.id,
      motionIds: [motionTpl.id],
      sfxIds: [sfxTpl.id],
      atmosphereId: atmosphereTpl.id,
    },
    designSystem: spec.designSystem,
    compatibilityScore: scored.compatibilityScore,
    scoreBreakdown: scored.scoreBreakdown,
    lockedFields: [],
    fieldSource: { name: "default" },
    createdAt: BUILTIN_CREATED_AT,
    updatedAt: BUILTIN_CREATED_AT,
  };

  return { bundle, templates };
}

const builtPacks = STARTER_PACK_SPECS.map(buildStarterPack);

export const BUILTIN_BUNDLES: readonly PairedBundle[] = builtPacks.map((p) => p.bundle);

export const BUILTIN_TEMPLATES: readonly TemplateItem[] = builtPacks.flatMap((p) => p.templates);

/**
 * In-memory read-only registry of built-in zero-reference Starter Style Packs.
 * Never persisted to localStorage, never overwritten on Vault import/clear.
 */
export const STARTER_BUNDLE_REGISTRY = {
  bundles: BUILTIN_BUNDLES,
  templates: BUILTIN_TEMPLATES,
} as const;

export function mergeBundlesWithBuiltins(userBundles: PairedBundle[]): PairedBundle[] {
  const seen = new Set(userBundles.map((b) => b.id));
  return [...userBundles, ...BUILTIN_BUNDLES.filter((b) => !seen.has(b.id))];
}

export function mergeTemplatesWithBuiltins(userTemplates: TemplateItem[]): TemplateItem[] {
  const seen = new Set(userTemplates.map((t) => t.id));
  return [...userTemplates, ...BUILTIN_TEMPLATES.filter((t) => !seen.has(t.id))];
}

export const DEFAULT_BUNDLE_DESIGN_SYSTEM: BundleDesignSystem = {
  palette: {
    ground: "#0B0D10",
    secondaryWash: "#1D2432",
    ink: "#F8FAFC",
    accent: "#E5A93C",
  },
  bgStyle: "organic-wash",
  showGrid: false,
  showCornerMarks: false,
  transition: "soft-dissolve",
  accentRule: "contrast-word",
  motionCurve: "editorial-ease",
};

/**
 * Safely resolves a complete BundleDesignSystem for any PairedBundle (built-in or user-created),
 * guaranteeing non-tech bundles default to showGrid: false & showCornerMarks: false.
 */
export function resolveBundleDesignSystem(
  bundle?: PairedBundle | null,
  fallbackPresetId?: TypographyPresetId
): BundleDesignSystem {
  if (bundle?.designSystem) {
    return bundle.designSystem;
  }
  const preset = fallbackPresetId ? TYPOGRAPHY_PRESETS[fallbackPresetId] : undefined;
  const isTechPreset =
    fallbackPresetId === "dark-ui-code" || fallbackPresetId === "win95-bitmap";
  return {
    palette: {
      ground: DEFAULT_BUNDLE_DESIGN_SYSTEM.palette.ground,
      secondaryWash: DEFAULT_BUNDLE_DESIGN_SYSTEM.palette.secondaryWash,
      ink: preset?.fillHex ?? DEFAULT_BUNDLE_DESIGN_SYSTEM.palette.ink,
      accent: preset?.accentHex ?? DEFAULT_BUNDLE_DESIGN_SYSTEM.palette.accent,
    },
    bgStyle: isTechPreset ? "terminal-matrix" : "organic-wash",
    showGrid: isTechPreset,
    showCornerMarks: isTechPreset,
    transition: isTechPreset ? "typewriter-snap" : "soft-dissolve",
    accentRule: isTechPreset ? "keyword" : "contrast-word",
    motionCurve: isTechPreset ? "linear-type" : "editorial-ease",
  };
}
