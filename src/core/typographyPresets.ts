export type ScavengedPresetId =
  | "orange-kinetic"
  | "yellow-story"
  | "airy-spotify"
  | "noir-cinzel"
  | "dark-ui-code"
  | "win95-bitmap"
  | "phosphor-lime"
  | "flipnote-comic";

export type TypographyPresetId = ScavengedPresetId | "editorial-noir";

export type KineticRenderMode = "word-pop" | "mask-rise" | "typewriter" | "editorial-duo";

export interface TypographyPreset {
  id: TypographyPresetId;
  label: string;
  fontFamily: string;
  fallbackStack: string[];
  weight: number;
  italic?: boolean;
  fillHex: string;
  accentHex: string;
  secondaryAccentHex?: string;
  strokeHex?: string;
  strokeWidthRatio?: number;
  shadowHex?: string;
  shadowBlurRatio?: number;
  shadowOffsetYRatio?: number;
  hardOffsetShadow?: boolean;
  letterSpacingEm: number;
  lineHeight: number;
  sizeMultiplier: number;
  uppercase?: boolean;
  defaultAnimation: KineticRenderMode;
}

export const CORE_EIGHT_PRESET_IDS: readonly ScavengedPresetId[] = [
  "orange-kinetic",
  "yellow-story",
  "airy-spotify",
  "noir-cinzel",
  "dark-ui-code",
  "win95-bitmap",
  "phosphor-lime",
  "flipnote-comic",
] as const;

export const TYPOGRAPHY_PRESETS: Record<TypographyPresetId, TypographyPreset> = {
  "orange-kinetic": {
    id: "orange-kinetic",
    label: "Orange Kinetic",
    fontFamily: "Montserrat",
    fallbackStack: ["Plus Jakarta Sans", "system-ui", "sans-serif"],
    weight: 900,
    fillHex: "#FFFFFF",
    accentHex: "#EA761A",
    shadowHex: "rgba(6,8,12,0.72)",
    shadowBlurRatio: 0.34,
    shadowOffsetYRatio: 0.06,
    letterSpacingEm: 0.01,
    lineHeight: 1.06,
    sizeMultiplier: 1.0,
    uppercase: true,
    defaultAnimation: "word-pop",
  },
  "yellow-story": {
    id: "yellow-story",
    label: "Yellow Story",
    fontFamily: "Rubik",
    fallbackStack: ["Plus Jakarta Sans", "system-ui", "sans-serif"],
    weight: 800,
    fillHex: "#FACC15",
    accentHex: "#FFFFFF",
    strokeHex: "#0B0D10",
    strokeWidthRatio: 0.14,
    shadowHex: "rgba(0,0,0,0.65)",
    shadowBlurRatio: 0.2,
    shadowOffsetYRatio: 0.06,
    letterSpacingEm: 0.015,
    lineHeight: 1.12,
    sizeMultiplier: 0.98,
    defaultAnimation: "word-pop",
  },
  "airy-spotify": {
    id: "airy-spotify",
    label: "Airy Spotify",
    fontFamily: "Plus Jakarta Sans",
    fallbackStack: ["Inter", "system-ui", "sans-serif"],
    weight: 500,
    fillHex: "#F8FAFC",
    accentHex: "#CBD5E1",
    shadowHex: "rgba(6,8,12,0.58)",
    shadowBlurRatio: 0.38,
    shadowOffsetYRatio: 0.04,
    letterSpacingEm: 0.11,
    lineHeight: 1.24,
    sizeMultiplier: 0.94,
    uppercase: true,
    defaultAnimation: "mask-rise",
  },
  "noir-cinzel": {
    id: "noir-cinzel",
    label: "Noir Cinzel",
    fontFamily: "Cinzel",
    fallbackStack: ["Playfair Display", "Georgia", "serif"],
    weight: 700,
    fillHex: "#F8FAFC",
    accentHex: "#E2E8F0",
    shadowHex: "rgba(248,250,252,0.42)",
    shadowBlurRatio: 0.45,
    shadowOffsetYRatio: 0.0,
    letterSpacingEm: 0.08,
    lineHeight: 1.18,
    sizeMultiplier: 0.96,
    uppercase: true,
    defaultAnimation: "mask-rise",
  },
  "dark-ui-code": {
    id: "dark-ui-code",
    label: "Dark UI Code",
    fontFamily: "Inter",
    fallbackStack: ["IBM Plex Mono", "system-ui", "sans-serif"],
    weight: 700,
    fillHex: "#D17BA6",
    accentHex: "#7DD3FC",
    secondaryAccentHex: "#F8FAFC",
    shadowHex: "rgba(8,10,16,0.75)",
    shadowBlurRatio: 0.32,
    shadowOffsetYRatio: 0.04,
    letterSpacingEm: 0.015,
    lineHeight: 1.16,
    sizeMultiplier: 0.96,
    defaultAnimation: "typewriter",
  },
  "win95-bitmap": {
    id: "win95-bitmap",
    label: "Win95 Bitmap",
    fontFamily: "Silkscreen",
    fallbackStack: ["IBM Plex Mono", "ui-monospace", "monospace"],
    weight: 400,
    fillHex: "#F4EFE6",
    accentHex: "#88839E",
    strokeHex: "#88839E",
    strokeWidthRatio: 0.06,
    shadowHex: "#88839E",
    shadowBlurRatio: 0,
    shadowOffsetYRatio: 0.075,
    hardOffsetShadow: true,
    letterSpacingEm: 0.02,
    lineHeight: 1.18,
    sizeMultiplier: 0.8,
    uppercase: true,
    defaultAnimation: "typewriter",
  },
  "phosphor-lime": {
    id: "phosphor-lime",
    label: "Phosphor Lime",
    fontFamily: "Barlow Condensed",
    fallbackStack: ["Montserrat", "system-ui", "sans-serif"],
    weight: 700,
    fillHex: "#D9F95B",
    accentHex: "#A855F7",
    shadowHex: "rgba(8,6,16,0.74)",
    shadowBlurRatio: 0.3,
    shadowOffsetYRatio: 0.05,
    letterSpacingEm: 0.03,
    lineHeight: 1.06,
    sizeMultiplier: 1.16,
    uppercase: true,
    defaultAnimation: "word-pop",
  },
  "flipnote-comic": {
    id: "flipnote-comic",
    label: "Flipnote Comic",
    fontFamily: "Permanent Marker",
    fallbackStack: ["Rubik", "cursive", "sans-serif"],
    weight: 400,
    fillHex: "#F4EFE6",
    accentHex: "#E05A47",
    strokeHex: "#141115",
    strokeWidthRatio: 0.09,
    shadowHex: "#E05A47",
    shadowBlurRatio: 0,
    shadowOffsetYRatio: 0.06,
    hardOffsetShadow: true,
    letterSpacingEm: 0.025,
    lineHeight: 1.14,
    sizeMultiplier: 1.02,
    defaultAnimation: "word-pop",
  },
  "editorial-noir": {
    id: "editorial-noir",
    label: "Editorial Noir",
    fontFamily: "Instrument Serif",
    fallbackStack: ["Playfair Display", "Georgia", "serif"],
    weight: 400,
    italic: true,
    fillHex: "#F8FAFC",
    accentHex: "#E5A93C",
    secondaryAccentHex: "#F8FAFC",
    shadowHex: "rgba(6,8,12,0.68)",
    shadowBlurRatio: 0.42,
    shadowOffsetYRatio: 0.06,
    letterSpacingEm: 0.015,
    lineHeight: 1.16,
    sizeMultiplier: 1.08,
    defaultAnimation: "editorial-duo",
  },
};

export function buildPresetFontStack(preset: TypographyPreset): string {
  const quote = (name: string) =>
    /^(system-ui|sans-serif|serif|monospace|cursive|ui-monospace)$/.test(name) || !name.includes(" ")
      ? name
      : `"${name.replace(/"/g, "")}"`;
  return [quote(preset.fontFamily), ...preset.fallbackStack.map(quote)].join(", ");
}

/**
 * Deterministic mapper selecting the closest typography preset when a clip
 * does not explicitly specify a presetId.
 */
export function resolveTypographyPreset(
  styleHint?: string,
  fontFamilyGuess?: string
): TypographyPreset {
  const raw = `${styleHint ?? ""} ${fontFamilyGuess ?? ""}`.toLowerCase().trim();
  if (!raw) return TYPOGRAPHY_PRESETS["editorial-noir"];

  // Direct preset ID matches first
  if (raw in TYPOGRAPHY_PRESETS) {
    return TYPOGRAPHY_PRESETS[raw as TypographyPresetId];
  }
  for (const id of CORE_EIGHT_PRESET_IDS) {
    if (raw.includes(id)) return TYPOGRAPHY_PRESETS[id];
  }

  if (/silkscreen|win95|windows\s*95|bitmap|pixel|8-?bit|arcade|retro\s*ui/.test(raw)) {
    return TYPOGRAPHY_PRESETS["win95-bitmap"];
  }
  if (/permanent\s*marker|flipnote|comic|marker|handwritten|doodle|coral|brush|cartoon/.test(raw)) {
    return TYPOGRAPHY_PRESETS["flipnote-comic"];
  }
  if (/barlow\s*condensed|phosphor|lime|neon\s*lime|condensed|acid|cyber\s*lime/.test(raw)) {
    return TYPOGRAPHY_PRESETS["phosphor-lime"];
  }
  if (/cinzel|monochrome|classic\s*serif|marble|roman|statue|royal|luxury\s*noir/.test(raw)) {
    return TYPOGRAPHY_PRESETS["noir-cinzel"];
  }
  if (/rubik|yellow\s*story|story\s*caption|caption\s*yellow|gold\s*stroke|yellow\s*bold/.test(raw)) {
    return TYPOGRAPHY_PRESETS["yellow-story"];
  }
  if (/montserrat|orange\s*kinetic|signal\s*orange|orange|kinetic\s*bold|impact\s*punch|heavy\s*sans/.test(raw)) {
    return TYPOGRAPHY_PRESETS["orange-kinetic"];
  }
  if (/dark\s*ui|ui\s*code|pink|blue\s*accent|terminal|typewriter|ibm\s*plex|mono|code|\binter\b/.test(raw)) {
    return TYPOGRAPHY_PRESETS["dark-ui-code"];
  }
  if (/spotify|airy|wide\s*track|tracked|minimal\s*lyric|plus\s*jakarta|clean\s*lyric/.test(raw)) {
    return TYPOGRAPHY_PRESETS["airy-spotify"];
  }
  if (/instrument\s*serif|playfair|editorial|noir|italic\s*serif|magazine|duo/.test(raw)) {
    return TYPOGRAPHY_PRESETS["editorial-noir"];
  }

  return TYPOGRAPHY_PRESETS["editorial-noir"];
}

/**
 * Loads a web font via document.fonts.load with a safe timeout fallback so Canvas
 * exports render real Google Fonts and never hang offline or in non-DOM tests.
 * Supports either loadFontReady(fontFamily, weight) or loadFontReady(fullCssFontSpec).
 */
export async function loadFontReady(
  fontFamilyOrSpec: string,
  weight: number | string = 400,
  timeoutMs = 1500
): Promise<void> {
  if (typeof document === "undefined" || !("fonts" in document)) return;
  const fonts = document.fonts;
  if (!fonts || typeof fonts.load !== "function") return;

  const trimmed = fontFamilyOrSpec.trim();
  const isFullSpec = /^\s*(?:italic\s+)?\d{3}\s+\d+px\s+/.test(trimmed);
  const spec = isFullSpec
    ? trimmed
    : `${weight} 48px "${trimmed.replace(/"/g, "")}"`;

  let timer: number | undefined;
  try {
    await Promise.race([
      fonts.load(spec).catch(() => []),
      new Promise<void>((resolve) => {
        timer = window.setTimeout(resolve, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) window.clearTimeout(timer);
  }
}
