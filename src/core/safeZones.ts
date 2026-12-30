import type { AspectRatio } from "../schemas/common.ts";
import type { KineticComposition, TimelineClip, TimelineState } from "../schemas/timeline.ts";

export type SafeZonePlatform = "off" | "reels" | "tiktok" | "shorts";

export type SafeZoneEdge = "top" | "right" | "bottom" | "left";

export interface SafeZoneInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface SafeZoneProfile {
  id: Exclude<SafeZonePlatform, "off">;
  label: string;
  insets: SafeZoneInsets;
  labels: {
    top: string;
    right: string;
    bottom: string;
  };
}

export interface NormalizedRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface CanvasOverlayRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SafeZoneViolation {
  clipId: string;
  label: string;
  startMs: number;
  endMs: number;
  edges: SafeZoneEdge[];
  maxOverflowPct: number;
  bounds: NormalizedRect;
}

export interface SafeZoneAuditResult {
  applicable: boolean;
  reason?: string;
  safeRect: NormalizedRect | null;
  violations: SafeZoneViolation[];
}

export const SAFE_ZONE_PROFILES: Record<Exclude<SafeZonePlatform, "off">, SafeZoneProfile> = {
  reels: {
    id: "reels",
    label: "Reels",
    insets: { top: 0.14, right: 0.15, bottom: 0.22, left: 0.06 },
    labels: {
      top: "IG Header",
      right: "Action Rail",
      bottom: "Caption / Audio",
    },
  },
  tiktok: {
    id: "tiktok",
    label: "TikTok",
    insets: { top: 0.12, right: 0.16, bottom: 0.24, left: 0.06 },
    labels: {
      top: "Tabs / Search",
      right: "Action Rail",
      bottom: "Desc / Sound",
    },
  },
  shorts: {
    id: "shorts",
    label: "Shorts",
    insets: { top: 0.11, right: 0.15, bottom: 0.2, left: 0.06 },
    labels: {
      top: "Shorts Header",
      right: "Action Rail",
      bottom: "Channel / Title",
    },
  },
};

export function getSafeZoneProfile(platform: SafeZonePlatform): SafeZoneProfile | null {
  if (platform === "off") return null;
  return SAFE_ZONE_PROFILES[platform];
}

export function getSafeRect(platform: SafeZonePlatform): NormalizedRect | null {
  const profile = getSafeZoneProfile(platform);
  if (!profile) return null;
  const { top, right, bottom, left } = profile.insets;
  return {
    left,
    top,
    right: 1 - right,
    bottom: 1 - bottom,
  };
}

/**
 * Measures the actual rendered <canvas> rect relative to its preview frame container
 * so safe-zone HTML overlays stay strictly aligned after ResizeObserver / panel docking / DPR quirks.
 */
export function measureCanvasOverlayRect(
  canvasRect: { left: number; top: number; width: number; height: number } | null,
  containerRect: { left: number; top: number; width: number; height: number } | null
): CanvasOverlayRect | null {
  if (!canvasRect || !containerRect) return null;
  if (
    !Number.isFinite(canvasRect.width) ||
    !Number.isFinite(canvasRect.height) ||
    canvasRect.width <= 0 ||
    canvasRect.height <= 0
  ) {
    return null;
  }
  return {
    left: canvasRect.left - containerRect.left,
    top: canvasRect.top - containerRect.top,
    width: canvasRect.width,
    height: canvasRect.height,
  };
}

function estimateWrappedLines(text: string, maxCharsPerLine: number): string[] {
  const limit = Math.max(6, Math.floor(maxCharsPerLine));
  const rawParagraphs = text.replace(/\r\n/g, "\n").split("\n");
  const lines: string[] = [];

  for (const para of rawParagraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;
    const words = trimmed.split(/\s+/).filter(Boolean);
    let current = "";
    for (const word of words) {
      if (!current) {
        current = word;
      } else if (current.length + 1 + word.length <= limit) {
        current = `${current} ${word}`;
      } else {
        lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);
  }

  return lines.length > 0 ? lines : [""];
}

export interface TextClipBoundsInput {
  text: string;
  relativeScale?: number;
  composition?: KineticComposition;
  index?: number;
  uppercase?: boolean;
  isPureKinetic?: boolean;
  isEndTag?: boolean;
  isDropFlash?: boolean;
  /** Optional canvas aspect ratio (height / width); defaults to 9:16 vertical (16 / 9). */
  heightOverWidth?: number;
}

/**
 * Estimates a text clip's normalized [0..1] multi-line bounding box using multi-line width/height
 * plus `relativeScale` and composition anchors. Intentionally omits rotation trigonometry because
 * FrameVault's inspector exposes no text rotation controls.
 */
export function estimateTextClipBounds(input: TextClipBoundsInput): NormalizedRect {
  const heightOverWidth = Math.max(0.5, input.heightOverWidth ?? 16 / 9);
  const rawScale =
    typeof input.relativeScale === "number" && Number.isFinite(input.relativeScale) && input.relativeScale > 0
      ? input.relativeScale
      : input.isEndTag
        ? 0.054
        : input.isDropFlash
          ? 0.072
          : 0.058;

  // Mirror FrameVault's editorial height-ratio compression & portrait width cap without importing videoExporter.ts.
  let heightRatio = rawScale;
  if (heightRatio > 0.085 || heightRatio < 0.045) {
    const normalized = Math.max(0, Math.min(1, (heightRatio - 0.03) / 0.17));
    heightRatio = 0.045 + normalized * 0.04;
  }
  const isPortrait = heightOverWidth > 1.15;
  const baseCapHeightNorm = isPortrait
    ? Math.min(0.105 / heightOverWidth, 0.068)
    : 0.085;
  const capHeightNorm = input.isDropFlash ? baseCapHeightNorm * 1.15 : baseCapHeightNorm;
  const fontHeightNorm = Math.min(heightRatio, capHeightNorm);
  const fontWidthNorm = fontHeightNorm * heightOverWidth;

  const isPure = Boolean(input.isPureKinetic);
  const comp: KineticComposition = input.composition ?? "hero-center";
  const isLeftComp = isPure && (comp === "left-rule" || comp === "corner-stack");

  const charWidthNorm = fontWidthNorm * (input.uppercase ? 0.62 : 0.52);
  const lineHeightNorm = fontHeightNorm * 1.24;

  const maxWidthNorm = isPure
    ? comp === "left-rule"
      ? 0.73
      : comp === "split-wipe"
        ? 0.72
        : isLeftComp
          ? 0.75
          : 0.78
    : 0.84;

  const maxCharsPerLine = Math.max(6, maxWidthNorm / Math.max(0.01, charWidthNorm));
  const lines = estimateWrappedLines(input.text, maxCharsPerLine);
  const longestChars = lines.reduce((max, line) => Math.max(max, line.length), 0);

  // Clamp visible line width to container span, except long unbreakable single words that exceed it.
  const naturalLineWidthNorm = longestChars * charWidthNorm;
  const blockWidthNorm =
    naturalLineWidthNorm > maxWidthNorm
      ? lines.length === 1
        ? Math.min(1, naturalLineWidthNorm)
        : maxWidthNorm
      : Math.max(charWidthNorm * 2, naturalLineWidthNorm);

  const blockHeightNorm = Math.min(0.95, Math.max(lineHeightNorm, lines.length * lineHeightNorm));

  let left: number;
  if (isPure && comp === "corner-stack") {
    left = 0.11;
  } else if (isPure && comp === "left-rule") {
    left = 0.145;
  } else {
    left = (1 - blockWidthNorm) * 0.5;
  }

  let centerY = 0.5;
  if (isPure && comp === "corner-stack") {
    centerY = (input.index ?? 0) % 2 === 0 ? 0.31 : 0.67;
  }

  const top = centerY - blockHeightNorm * 0.5;
  const right = left + blockWidthNorm;
  const bottom = top + blockHeightNorm;

  return {
    left: Math.max(0, Math.min(1, left)),
    top: Math.max(0, Math.min(1, top)),
    right: Math.max(0, Math.min(1, right)),
    bottom: Math.max(0, Math.min(1, bottom)),
  };
}

/**
 * Audits all unmuted text clips on the timeline against the selected 9:16 platform safe zone.
 * Returns empty violations with `applicable: false` for non-vertical aspect ratios to prevent false alarms.
 */
export function auditTimelineSafeZones(
  timeline: TimelineState,
  platform: SafeZonePlatform,
  aspectRatio: AspectRatio
): SafeZoneAuditResult {
  const safeRect = getSafeRect(platform);
  if (!safeRect) {
    return { applicable: false, safeRect: null, violations: [] };
  }

  if (aspectRatio !== "9:16") {
    return {
      applicable: false,
      reason: `9:16 ${getSafeZoneProfile(platform)?.label ?? ""} safe zone applies to vertical Reels/TikTok/Shorts.`,
      safeRect: null,
      violations: [],
    };
  }

  const isPureKinetic = (timeline.visualMode ?? "broll-type") === "pure-kinetic";
  const violations: SafeZoneViolation[] = [];

  for (const track of timeline.tracks) {
    if (track.muted || track.kind !== "text") continue;
    for (let i = 0; i < track.clips.length; i++) {
      const clip: TimelineClip = track.clips[i];
      const text = String(clip.params.sampleText ?? clip.label ?? "").trim();
      if (!text) continue;

      const rawScale = Number(clip.params.relativeScale);
      const comp = (clip.kineticMeta?.composition ??
        (typeof clip.params.kineticComposition === "string"
          ? clip.params.kineticComposition
          : undefined)) as KineticComposition | undefined;
      const idx =
        typeof clip.kineticMeta?.index === "number"
          ? clip.kineticMeta.index
          : typeof clip.params.kineticIndex === "number"
            ? clip.params.kineticIndex
            : i;
      const uppercase = String(clip.params.textTransform ?? "") === "uppercase";
      const isEndTag = Boolean(clip.kineticMeta?.isEndTag ?? clip.params.kineticIsEndTag === true);
      const isDropFlash = Boolean(clip.kineticMeta?.isDropFlash ?? clip.params.kineticIsDropFlash === true);

      const bounds = estimateTextClipBounds({
        text,
        relativeScale: Number.isFinite(rawScale) && rawScale > 0 ? rawScale : undefined,
        composition: comp,
        index: idx,
        uppercase,
        isPureKinetic,
        isEndTag,
        isDropFlash,
        heightOverWidth: 16 / 9,
      });

      const edges: SafeZoneEdge[] = [];
      let maxOverflow = 0;

      if (bounds.top < safeRect.top - 0.002) {
        edges.push("top");
        maxOverflow = Math.max(maxOverflow, safeRect.top - bounds.top);
      }
      if (bounds.right > safeRect.right + 0.002) {
        edges.push("right");
        maxOverflow = Math.max(maxOverflow, bounds.right - safeRect.right);
      }
      if (bounds.bottom > safeRect.bottom + 0.002) {
        edges.push("bottom");
        maxOverflow = Math.max(maxOverflow, bounds.bottom - safeRect.bottom);
      }
      if (bounds.left < safeRect.left - 0.002) {
        edges.push("left");
        maxOverflow = Math.max(maxOverflow, safeRect.left - bounds.left);
      }

      if (edges.length > 0) {
        violations.push({
          clipId: clip.id,
          label: clip.label || text.slice(0, 28),
          startMs: clip.startMs,
          endMs: clip.endMs,
          edges,
          maxOverflowPct: Math.round(maxOverflow * 1000) / 10,
          bounds,
        });
      }
    }
  }

  return { applicable: true, safeRect, violations };
}
