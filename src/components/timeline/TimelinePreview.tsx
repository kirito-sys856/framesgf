import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, ImagePlus, Scan, X } from "lucide-react";
import type { AspectRatio } from "../../schemas/common.ts";
import type { TemplateItem } from "../../schemas/template.ts";
import type { SessionRawMediaItem, TimelineClip, TimelineState, VisualMode } from "../../schemas/timeline.ts";
import { buildProxiedMediaUrl, clipToStockMediaAsset } from "../../schemas/media.ts";
import { gridToCssTemplate } from "../../core/gridMath.ts";
import { computeDropFlashPolarity, formatKineticIndexStamp } from "../../core/kineticEngine.ts";
import {
  EDITORIAL_LINE_HEIGHT,
  EDITORIAL_MAX_WIDTH_RATIO,
  KINETIC_EXIT_MS,
  applyTextTransform,
  computeBeatPulse,
  computeBeatRing,
  computeEditorialFontSizePx,
  computeKineticTextMotion,
  computeParallaxLayers,
  computeTransitionOverlay,
  computeWordEntryState,
  drawAtmosphereOverlay,
  drawProceduralBackdrop,
  drawPureKineticArchitecture,
  drawPureKineticBackdrop,
  formatCornerTrackLabel,
  layoutStyledWords,
  loadFontReady,
  resolveAmbientPalette,
  resolveKineticClipInfo,
  resolveKineticDesignFromClips,
  resolvePureKineticPolarityColors,
  resolveTextAnimationStyle,
  setCanvasLetterSpacing,
  wrapTextToFit,
} from "../../core/videoExporter.ts";
import type { StyledWordInput } from "../../core/videoExporter.ts";
import {
  TYPOGRAPHY_PRESETS,
  buildPresetFontStack,
  resolveTypographyPreset,
} from "../../core/typographyPresets.ts";
import {
  auditTimelineSafeZones,
  getSafeZoneProfile,
  measureCanvasOverlayRect,
} from "../../core/safeZones.ts";
import type { CanvasOverlayRect, SafeZonePlatform } from "../../core/safeZones.ts";

const SAFE_ZONE_OPTIONS: ReadonlyArray<{ id: SafeZonePlatform; label: string }> = [
  { id: "off", label: "Off" },
  { id: "reels", label: "Reels" },
  { id: "tiktok", label: "TikTok" },
  { id: "shorts", label: "Shorts" },
];

export interface PreviewBackdropMeta {
  paletteHex?: string[];
  moodTags?: string[];
  filterLabel?: string;
  beatMarkersMs?: number[];
  trackTitle?: string;
}

export interface SessionBgMedia {
  fileName: string;
  objectUrl: string;
  kind: "image" | "video";
}

interface TimelinePreviewProps {
  timeline: TimelineState;
  playheadMs: number;
  aspectRatio: AspectRatio;
  templates: TemplateItem[];
  visualMode?: VisualMode;
  playing?: boolean;
  backdropMeta?: PreviewBackdropMeta | null;
  bgMedia?: SessionBgMedia | null;
  rawMediaRegistry?: Record<string, SessionRawMediaItem>;
  showTitleHud?: boolean;
  onAttachBgMedia?: (file: File) => void;
  onClearBgMedia?: () => void;
  onJumpToClip?: (clipId: string, startMs: number) => void;
}

function getMotionTransform(clip: TimelineClip | undefined, progress: number, beatPulse: number): string {
  const beatScale = 1 + beatPulse * 0.018;
  if (!clip) return beatPulse > 0.01 ? `scale(${beatScale.toFixed(3)})` : "none";

  const type = String(clip.params.motionType ?? "push-in");
  const intensity = Number(clip.params.intensity ?? 0.5);
  const k = Math.max(0.05, Math.min(1, Number.isFinite(intensity) ? intensity : 0.5));
  const p = Math.max(0, Math.min(1, progress));

  switch (type) {
    case "push-in":
      return `scale(${((1 + p * k * 0.12) * beatScale).toFixed(3)})`;
    case "pull-out":
      return `scale(${((1 + (1 - p) * k * 0.12) * beatScale).toFixed(3)})`;
    case "pan":
      return `translateX(${((p - 0.5) * k * 32).toFixed(1)}px) scale(${(1.05 * beatScale).toFixed(3)})`;
    case "bounce": {
      const y = Math.sin(p * Math.PI) * -12 * k;
      return `translateY(${y.toFixed(1)}px) scale(${((1.02 + Math.sin(p * Math.PI) * 0.05) * beatScale).toFixed(3)})`;
    }
    case "shake": {
      const x = Math.sin(p * Math.PI * 10) * 5 * k;
      return `translateX(${x.toFixed(1)}px) scale(${(1.03 * beatScale).toFixed(3)})`;
    }
    case "orbit": {
      const rot = (p - 0.5) * 3.5 * k;
      return `rotate(${rot.toFixed(2)}deg) scale(${(1.04 * beatScale).toFixed(3)})`;
    }
    default:
      return beatPulse > 0.01 ? `scale(${beatScale.toFixed(3)})` : "none";
  }
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "").trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return `rgba(229,169,60,${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

export function TimelinePreview({
  timeline,
  playheadMs,
  aspectRatio,
  templates,
  visualMode,
  playing = false,
  backdropMeta,
  bgMedia,
  rawMediaRegistry,
  showTitleHud = false,
  onAttachBgMedia,
  onClearBgMedia,
  onJumpToClip,
}: TimelinePreviewProps) {
  const activeVisualMode: VisualMode = visualMode ?? timeline.visualMode ?? "broll-type";
  const isPureKinetic = activeVisualMode === "pure-kinetic";
  const templateMap = useMemo(() => new Map(templates.map((t) => [t.id, t])), [templates]);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const atmoCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const grainCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const measureCtxRef = useRef<CanvasRenderingContext2D | null>(null);
  const bgVideoRef = useRef<HTMLVideoElement | null>(null);
  const mediaInputRef = useRef<HTMLInputElement | null>(null);
  const [frameSize, setFrameSize] = useState({ width: 180, height: 320 });
  const [fontsReadyTick, setFontsReadyTick] = useState(0);
  const [failedMediaUrl, setFailedMediaUrl] = useState<string | null>(null);
  // Safe-zone state stays strictly isolated inside TimelinePreview (never passed to canvas render or videoExporter).
  const [safeZonePlatform, setSafeZonePlatform] = useState<SafeZonePlatform>("off");
  const [canvasOverlayRect, setCanvasOverlayRect] = useState<CanvasOverlayRect | null>(null);

  // Measure actual frame dimensions so editorial typography & shrink-to-fit match export geometry
  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 40 && rect.height > 40) {
        setFrameSize({ width: rect.width, height: rect.height });
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [aspectRatio]);

  // Track the actual rendered <canvas> rect relative to frameRef for drift-free safe-zone overlays.
  useEffect(() => {
    if (safeZonePlatform === "off") {
      setCanvasOverlayRect(null);
      return;
    }
    const canvasEl = canvasRef.current;
    const containerEl = frameRef.current;
    if (!canvasEl || !containerEl) return;

    const syncOverlayRect = () => {
      const cRect = canvasEl.getBoundingClientRect();
      const fRect = containerEl.getBoundingClientRect();
      const measured = measureCanvasOverlayRect(cRect, fRect);
      if (!measured) {
        setCanvasOverlayRect(null);
        return;
      }
      // Intersect with the clipped viewport frame when Ken Burns scales the canvas in broll-type mode.
      const left = Math.max(0, measured.left);
      const top = Math.max(0, measured.top);
      const right = Math.min(fRect.width, measured.left + measured.width);
      const bottom = Math.min(fRect.height, measured.top + measured.height);
      const width = Math.max(0, right - left);
      const height = Math.max(0, bottom - top);
      setCanvasOverlayRect(width > 0 && height > 0 ? { left, top, width, height } : measured);
    };

    syncOverlayRect();
    window.addEventListener("resize", syncOverlayRect);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncOverlayRect) : null;
    ro?.observe(canvasEl);
    ro?.observe(containerEl);
    return () => {
      window.removeEventListener("resize", syncOverlayRect);
      ro?.disconnect();
    };
  }, [safeZonePlatform, aspectRatio, frameSize.width, frameSize.height]);

  const safeZoneProfile = useMemo(
    () => getSafeZoneProfile(safeZonePlatform),
    [safeZonePlatform]
  );

  const safeZoneAudit = useMemo(
    () => auditTimelineSafeZones(timeline, safeZonePlatform, aspectRatio),
    [timeline, safeZonePlatform, aspectRatio]
  );

  // Preload curated Google Fonts before measuring word wrapping so preview matches exported metrics
  useEffect(() => {
    let cancelled = false;
    const loads: Array<Promise<void>> = [
      loadFontReady("Instrument Serif", 400),
      loadFontReady('italic 400 48px "Instrument Serif"'),
      loadFontReady("Playfair Display", 700),
      loadFontReady('italic 600 48px "Playfair Display"'),
      loadFontReady("IBM Plex Mono", 500),
      loadFontReady("Plus Jakarta Sans", 700),
      ...Object.values(TYPOGRAPHY_PRESETS).map((p) => loadFontReady(p.fontFamily, p.weight)),
    ];
    void Promise.all(loads).then(() => {
      if (!cancelled) setFontsReadyTick((t) => t + 1);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Pre-build a compact procedural film grain tile and offscreen measure context once
  useEffect(() => {
    const tile = document.createElement("canvas");
    tile.width = 96;
    tile.height = 96;
    const ctx = tile.getContext("2d");
    if (ctx) {
      const img = ctx.createImageData(96, 96);
      for (let i = 0; i < img.data.length; i += 4) {
        const v = Math.floor(Math.random() * 255);
        img.data[i] = v;
        img.data[i + 1] = v;
        img.data[i + 2] = v;
        img.data[i + 3] = 28;
      }
      ctx.putImageData(img, 0, 0);
      grainCanvasRef.current = tile;
    }

    const measureCanvas = document.createElement("canvas");
    measureCtxRef.current = measureCanvas.getContext("2d");
  }, []);

  const activeByKind = useMemo(() => {
    const active: {
      video: TimelineClip[];
      text: TimelineClip[];
      fx: TimelineClip[];
      transition: TimelineClip[];
      motion: TimelineClip[];
      sfx: TimelineClip[];
    } = { video: [], text: [], fx: [], transition: [], motion: [], sfx: [] };

    for (const track of timeline.tracks) {
      if (track.muted) continue;
      const hit = track.clips.filter((c) => playheadMs >= c.startMs && playheadMs <= c.endMs);
      if (track.id === "trk_transition") active.transition.push(...hit);
      else if (track.id === "trk_motion") active.motion.push(...hit);
      else if (track.kind === "video") active.video.push(...hit);
      else if (track.kind === "text") active.text.push(...hit);
      else if (track.kind === "fx") active.fx.push(...hit);
      else if (track.kind === "sfx" || track.kind === "audio") active.sfx.push(...hit);
    }
    return active;
  }, [timeline, playheadMs]);

  const activeFilter = activeByKind.fx[0];
  const cssFilter = useMemo(() => {
    if (!activeFilter) return "none";
    const b = Number(activeFilter.params.brightness ?? 1);
    const c = Number(activeFilter.params.contrast ?? 1);
    const s = Number(activeFilter.params.saturation ?? 1);
    const blur = Number(activeFilter.params.blurPx ?? 0);
    return `brightness(${b}) contrast(${c}) saturate(${s})${blur > 0 ? ` blur(${blur}px)` : ""}`;
  }, [activeFilter]);

  const vignette = Number(activeFilter?.params.vignette ?? 0.26);
  const grainIntensity = Number(activeFilter?.params.grain ?? 0.14);

  const effectivePalette = useMemo(() => {
    if (backdropMeta?.paletteHex && backdropMeta.paletteHex.length > 0) {
      return backdropMeta.paletteHex;
    }
    return activeFilter?.templateId ? templateMap.get(activeFilter.templateId)?.paletteHex : undefined;
  }, [backdropMeta?.paletteHex, activeFilter?.templateId, templateMap]);

  const ambientColors = useMemo(() => resolveAmbientPalette(effectivePalette), [effectivePalette]);

  const effectiveMoodTags = backdropMeta?.moodTags ?? [];
  const effectiveFilterLabel = String(
    backdropMeta?.filterLabel ?? activeFilter?.params.label ?? activeFilter?.label ?? ""
  ).toLowerCase();
  const isRetroStyle =
    /crt|vhs|retro|8-?bit|analog|scanline|vintage|pixel/.test(effectiveFilterLabel) ||
    effectiveMoodTags.some((t) => /retro|vintage|analog|crt|vhs|nostalg/.test(t.toLowerCase()));

  const beatMarkers = backdropMeta?.beatMarkersMs ?? [];
  const beatPulse = useMemo(() => computeBeatPulse(playheadMs, beatMarkers), [playheadMs, beatMarkers]);
  const beatRingProgress = useMemo(() => computeBeatRing(playheadMs, beatMarkers), [playheadMs, beatMarkers]);

  const allTextClips = useMemo(
    () => timeline.tracks.filter((t) => !t.muted && t.kind === "text").flatMap((t) => t.clips),
    [timeline.tracks]
  );

  const refTextClip = activeByKind.text[0] ?? allTextClips[0];
  const refTextTpl = refTextClip?.templateId ? templateMap.get(refTextClip.templateId) : undefined;
  const refTextPreset = useMemo(
    () =>
      resolveTypographyPreset(
        String(refTextClip?.params.presetId ?? refTextClip?.params.typographyStyle ?? refTextTpl?.name ?? ""),
        String(refTextClip?.params.fontFamilyGuess ?? refTextTpl?.params.fontFamilyGuess ?? "")
      ),
    [refTextClip?.params.presetId, refTextClip?.params.typographyStyle, refTextClip?.params.fontFamilyGuess, refTextTpl?.name, refTextTpl?.params.fontFamilyGuess]
  );

  const kineticDesign = useMemo(
    () =>
      resolveKineticDesignFromClips({
        activeTextClip: refTextClip,
        activeFxClip: activeFilter,
        presetId: refTextPreset.id,
        ambientColors,
      }),
    [refTextClip, activeFilter, refTextPreset.id, ambientColors]
  );

  const kineticPolarityColors = useMemo(() => {
    const dropFlash = isPureKinetic
      ? computeDropFlashPolarity(allTextClips, playheadMs)
      : { flashStrength: 0, inverted: false };
    return resolvePureKineticPolarityColors({
      baseFillHex:
        typeof refTextClip?.params.colorHex === "string" && refTextClip.params.colorHex.trim()
          ? refTextClip.params.colorHex
          : refTextPreset.fillHex,
      baseAccentHex:
        typeof refTextClip?.params.accentColorHex === "string" && refTextClip.params.accentColorHex.trim()
          ? refTextClip.params.accentColorHex
          : refTextPreset.accentHex,
      ambientColors,
      flashStrength: dropFlash.flashStrength,
      groundHex: kineticDesign.groundHex,
      secondaryWashHex: kineticDesign.secondaryWashHex,
    });
  }, [
    refTextClip?.params.colorHex,
    refTextClip?.params.accentColorHex,
    refTextPreset.fillHex,
    refTextPreset.accentHex,
    allTextClips,
    isPureKinetic,
    playheadMs,
    ambientColors,
    kineticDesign.groundHex,
    kineticDesign.secondaryWashHex,
  ]);

  const activeLayoutClip = isPureKinetic ? undefined : activeByKind.video[0];
  const activeStockMedia = useMemo(
    () => (isPureKinetic ? null : clipToStockMediaAsset(activeLayoutClip)),
    [isPureKinetic, activeLayoutClip]
  );

  const activeRawAsset = useMemo(() => {
    if (isPureKinetic) return null;
    const rawId =
      activeLayoutClip?.rawAssetId ||
      (typeof activeLayoutClip?.params.rawAssetId === "string"
        ? activeLayoutClip.params.rawAssetId
        : "");
    return rawId ? rawMediaRegistry?.[rawId] ?? null : null;
  }, [isPureKinetic, activeLayoutClip, rawMediaRegistry]);

  const resolvedBgMedia: (SessionBgMedia & { clipStartMs?: number; sourceStartMs?: number }) | null =
    useMemo(() => {
      if (isPureKinetic) return null;
      if (bgMedia && bgMedia.objectUrl !== failedMediaUrl) {
        return bgMedia;
      }
      if (activeRawAsset && activeRawAsset.objectUrl !== failedMediaUrl) {
        const sourceStartMs =
          typeof activeLayoutClip?.sourceStartMs === "number"
            ? activeLayoutClip.sourceStartMs
            : Number(activeLayoutClip?.params.sourceStartMs ?? 0);
        return {
          fileName: activeRawAsset.name,
          objectUrl: activeRawAsset.objectUrl,
          kind: activeRawAsset.kind,
          clipStartMs: activeLayoutClip?.startMs ?? 0,
          sourceStartMs: Number.isFinite(sourceStartMs) ? Math.max(0, sourceStartMs) : 0,
        };
      }
      if (activeStockMedia) {
        const proxiedUrl = buildProxiedMediaUrl(activeStockMedia.mediaUrl);
        if (proxiedUrl && proxiedUrl !== failedMediaUrl) {
          return {
            fileName: activeStockMedia.title,
            objectUrl: proxiedUrl,
            kind: activeStockMedia.type,
            clipStartMs: activeLayoutClip?.startMs ?? 0,
            sourceStartMs: 0,
          };
        }
      }
      return null;
    }, [
      isPureKinetic,
      bgMedia,
      activeRawAsset,
      activeStockMedia,
      activeLayoutClip?.startMs,
      activeLayoutClip?.sourceStartMs,
      activeLayoutClip?.params.sourceStartMs,
      failedMediaUrl,
    ]);

  // Sync optional local, raw-clip, or proxied stock background <video> with playhead & sourceStartMs
  useEffect(() => {
    const vid = bgVideoRef.current;
    if (!vid || resolvedBgMedia?.kind !== "video") return;
    const offsetBase = resolvedBgMedia.clipStartMs ?? 0;
    const sourceStartSec = Math.max(0, (resolvedBgMedia.sourceStartMs ?? 0) / 1000);
    const targetSec = sourceStartSec + Math.max(0, (playheadMs - offsetBase) / 1000);
    const dur = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : 0;
    const wrappedTargetSec = dur > 0 ? targetSec % dur : targetSec;
    if (Math.abs(vid.currentTime - wrappedTargetSec) > (playing ? 0.28 : 0.08)) {
      try {
        vid.currentTime = wrappedTargetSec;
      } catch {
        // Ignore seek before metadata ready
      }
    }
    if (playing) {
      void vid.play().catch(() => {});
    } else {
      vid.pause();
    }
  }, [resolvedBgMedia, playing, playheadMs]);

  // Draw live procedural or Pure Kinetic animated backdrop matching the exported MP4
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    if (isPureKinetic) {
      drawPureKineticBackdrop({
        ctx,
        w: canvas.width,
        h: canvas.height,
        playheadMs,
        colors: kineticPolarityColors,
        beatPulse,
        beatRingProgress,
        bgStyle: kineticDesign.bgStyle,
      });
      return;
    }

    drawProceduralBackdrop({
      ctx,
      w: canvas.width,
      h: canvas.height,
      playheadMs,
      paletteHex: effectivePalette,
      beatPulse,
      beatRingProgress,
      grainTile: null, // grain rendered in Layer 2 atmosphere canvas at 1.9x parallax
      grainIntensity: 0,
    });
  }, [isPureKinetic, playheadMs, effectivePalette, kineticPolarityColors, beatPulse, beatRingProgress, kineticDesign.bgStyle]);

  const activeMotion = activeByKind.motion[0];
  const motionTransform = useMemo(() => {
    if (isPureKinetic) return "none";
    if (!activeMotion) return getMotionTransform(undefined, 0, beatPulse);
    const dur = Math.max(100, activeMotion.endMs - activeMotion.startMs);
    return getMotionTransform(activeMotion, (playheadMs - activeMotion.startMs) / dur, beatPulse);
  }, [isPureKinetic, activeMotion, playheadMs, beatPulse]);

  const rawLayout = !isPureKinetic && activeLayoutClip?.templateId
    ? templateMap.get(activeLayoutClip.templateId)?.typedSnapshot?.layout
    : undefined;
  const layoutSpec =
    rawLayout &&
    typeof rawLayout.rows === "number" &&
    typeof rawLayout.columns === "number" &&
    Array.isArray(rawLayout.rowHeights) &&
    Array.isArray(rawLayout.colWidths) &&
    Array.isArray(rawLayout.cells)
      ? {
          rows: rawLayout.rows,
          columns: rawLayout.columns,
          rowHeights: rawLayout.rowHeights,
          colWidths: rawLayout.colWidths,
          cells: rawLayout.cells,
        }
      : undefined;

  const activeTransition = activeByKind.transition[0];
  const transitionOverlay = useMemo(
    () => computeTransitionOverlay(activeTransition, playheadMs),
    [activeTransition, playheadMs]
  );

  const activeVideoIndex = useMemo(() => {
    if (isPureKinetic) {
      const tClip = activeByKind.text[0];
      if (!tClip) return 0;
      return Math.max(0, allTextClips.findIndex((c) => c.id === tClip.id));
    }
    if (!activeLayoutClip) return 0;
    const vTrack = timeline.tracks.find((t) => !t.muted && t.kind === "video");
    return Math.max(0, vTrack?.clips.findIndex((c) => c.id === activeLayoutClip.id) ?? 0);
  }, [isPureKinetic, activeByKind.text, allTextClips, activeLayoutClip, timeline.tracks]);

  const canvasDims =
    aspectRatio === "9:16"
      ? { w: 288, h: 512 }
      : aspectRatio === "4:5"
        ? { w: 320, h: 400 }
        : aspectRatio === "1:1"
          ? { w: 360, h: 360 }
          : { w: 512, h: 288 };

  const parallax = useMemo(
    () =>
      computeParallaxLayers({
        clip: isPureKinetic ? activeByKind.text[0] ?? activeLayoutClip : activeLayoutClip,
        playheadMs,
        beatPulse,
        clipIndex: activeVideoIndex,
        widthPx: Math.max(120, frameSize.width),
        heightPx: Math.max(120, frameSize.height),
      }),
    [isPureKinetic, activeByKind.text, activeLayoutClip, playheadMs, beatPulse, activeVideoIndex, frameSize.width, frameSize.height]
  );

  // Layer 2: Pure Kinetic architectural graphics OR midground atmosphere (bokeh dust, light-leak, film grain)
  useEffect(() => {
    const atmoCanvas = atmoCanvasRef.current;
    if (!atmoCanvas) return;
    const ctx = atmoCanvas.getContext("2d");
    if (!ctx) return;

    ctx.clearRect(0, 0, atmoCanvas.width, atmoCanvas.height);
    const scaleX = atmoCanvas.width / Math.max(1, frameSize.width);
    const scaleY = atmoCanvas.height / Math.max(1, frameSize.height);

    if (isPureKinetic) {
      const activeTextClip = activeByKind.text[0];
      const activeInfo = activeTextClip
        ? resolveKineticClipInfo(
            activeTextClip,
            Math.max(0, allTextClips.findIndex((c) => c.id === activeTextClip.id)),
            allTextClips.length
          )
        : null;
      drawPureKineticArchitecture({
        ctx,
        w: atmoCanvas.width,
        h: atmoCanvas.height,
        playheadMs,
        colors: kineticPolarityColors,
        grainTile: grainCanvasRef.current,
        grainIntensity,
        parallaxX: parallax.atmosphere.xPx * scaleX,
        parallaxY: parallax.atmosphere.yPx * scaleY,
        indexStamp: activeInfo ? formatKineticIndexStamp(activeInfo.index, activeInfo.total) : null,
        showGrid: kineticDesign.showGrid,
        showCornerMarks: kineticDesign.showCornerMarks,
        isEndTag: activeInfo?.isEndTag ?? false,
      });
      return;
    }

    drawAtmosphereOverlay({
      ctx,
      w: atmoCanvas.width,
      h: atmoCanvas.height,
      playheadMs,
      paletteHex: effectivePalette,
      beatPulse,
      grainTile: grainCanvasRef.current,
      grainIntensity,
      parallaxX: parallax.atmosphere.xPx * scaleX,
      parallaxY: parallax.atmosphere.yPx * scaleY,
    });
  }, [
    isPureKinetic,
    activeByKind.text,
    allTextClips,
    kineticPolarityColors,
    playheadMs,
    effectivePalette,
    beatPulse,
    grainIntensity,
    parallax.atmosphere.xPx,
    parallax.atmosphere.yPx,
    frameSize.width,
    frameSize.height,
    kineticDesign.showGrid,
    kineticDesign.showCornerMarks,
  ]);

  const combinedBgTransform = useMemo(() => {
    if (isPureKinetic) return "none";
    const parts: string[] = [];
    const hasBgMedia = Boolean(resolvedBgMedia);
    if (hasBgMedia && (parallax.bg.xPx !== 0 || parallax.bg.yPx !== 0)) {
      parts.push(`translate(${parallax.bg.xPx.toFixed(1)}px, ${parallax.bg.yPx.toFixed(1)}px)`);
    }
    const bgScale = hasBgMedia ? parallax.bg.scale : 1 + beatPulse * 0.025;
    const extraScale = bgScale * (transitionOverlay?.zoomPunchScale ?? 1);
    if (Math.abs(extraScale - 1) > 0.002) {
      parts.push(`scale(${extraScale.toFixed(3)})`);
    }
    if (motionTransform !== "none") {
      parts.push(motionTransform);
    }
    return parts.length > 0 ? parts.join(" ") : "none";
  }, [isPureKinetic, resolvedBgMedia, parallax.bg, beatPulse, transitionOverlay?.zoomPunchScale, motionTransform]);

  const trackLabel = formatCornerTrackLabel(backdropMeta?.trackTitle);
  const progressPct = Math.max(0, Math.min(100, (playheadMs / Math.max(1, timeline.durationMs)) * 100));

  const frameAspectClass =
    aspectRatio === "9:16"
      ? "h-[320px] aspect-[9/16]"
      : aspectRatio === "4:5"
        ? "h-[300px] aspect-[4/5]"
        : aspectRatio === "1:1"
          ? "h-[280px] aspect-square"
          : "w-full max-w-[560px] aspect-video";

  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-[#242B35] bg-[#0B0D10] p-5 min-h-[340px]">
      <div
        ref={frameRef}
        className={`relative shrink-0 overflow-hidden rounded-md border border-[#2A3340] bg-[#10141C] ${frameAspectClass} ${
          aspectRatio === "16:9" ? "w-full" : "mx-auto"
        }`}
      >
        {/* Background + Grade + Ken Burns + Kinetic Motion Layer */}
        <div
          className="absolute inset-0 transition-transform duration-75"
          style={{
            filter: cssFilter,
            transform: combinedBgTransform,
          }}
        >
          {/* Live Procedural Canvas Backdrop (shared renderer with MP4 export) */}
          <canvas
            ref={canvasRef}
            width={canvasDims.w}
            height={canvasDims.h}
            aria-hidden="true"
            className="absolute inset-0 h-full w-full object-cover"
          />

          {/* Optional Session-Only Local, Raw-Clip, or Proxied Stock Background Photo / Video */}
          {resolvedBgMedia?.kind === "image" && (
            <img
              key={resolvedBgMedia.objectUrl}
              src={resolvedBgMedia.objectUrl}
              crossOrigin={resolvedBgMedia.objectUrl.startsWith("blob:") ? undefined : "anonymous"}
              alt={resolvedBgMedia.fileName}
              onError={() => setFailedMediaUrl(resolvedBgMedia.objectUrl)}
              className="absolute inset-0 h-full w-full object-cover"
            />
          )}
          {resolvedBgMedia?.kind === "video" && (
            <video
              key={resolvedBgMedia.objectUrl}
              ref={bgVideoRef}
              src={resolvedBgMedia.objectUrl}
              crossOrigin={resolvedBgMedia.objectUrl.startsWith("blob:") ? undefined : "anonymous"}
              muted
              playsInline
              loop
              onError={() => setFailedMediaUrl(resolvedBgMedia.objectUrl)}
              className="absolute inset-0 h-full w-full object-cover"
            />
          )}

          {/* Subtle beat-reactive tint over media so beat pulse stays visible */}
          {resolvedBgMedia && beatPulse > 0.04 && (
            <div
              className="pointer-events-none absolute inset-0"
              style={{
                background: `radial-gradient(circle, ${hexToRgba(
                  ambientColors[2],
                  beatPulse * 0.16
                )} 0%, transparent 72%)`,
              }}
            />
          )}

          {/* Active Grid Layout overlay */}
          {layoutSpec && (
            <div
              className="relative grid h-full w-full gap-1.5 p-3"
              style={gridToCssTemplate(layoutSpec)}
            >
              {layoutSpec.cells.map((cell) => (
                <div
                  key={cell.id}
                  style={{
                    gridColumn: `${cell.col + 1} / span ${cell.colSpan}`,
                    gridRow: `${cell.row + 1} / span ${cell.rowSpan}`,
                  }}
                  className="flex items-center justify-center rounded-sm border border-[#2F3A4A]/70 bg-[#1B222C]/45 font-mono text-[10px] text-[#CBD5E1]"
                >
                  {cell.role}
                </div>
              ))}
            </div>
          )}

          {/* Optional CRT scanlines for retro / analog / VHS styles */}
          {isRetroStyle && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 opacity-20"
              style={{
                backgroundImage:
                  "repeating-linear-gradient(to bottom, rgba(255,255,255,0.14) 0px, rgba(255,255,255,0.14) 1px, transparent 1px, transparent 3px)",
              }}
            />
          )}

          {/* Soft vignette (suppressed during polarity-inverted drop flashes) */}
          {vignette > 0 && !kineticPolarityColors.inverted && (
            <div
              className="pointer-events-none absolute inset-0"
              style={{
                background: `radial-gradient(circle, transparent 48%, rgba(6,8,12,${Math.min(0.72, vignette).toFixed(2)}) 100%)`,
              }}
            />
          )}
        </div>

        {/* Layer 2: Midground Atmosphere or Pure Kinetic Architecture */}
        <canvas
          ref={atmoCanvasRef}
          width={canvasDims.w}
          height={canvasDims.h}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full object-cover"
        />

        {/* Optional corner track title overlay (hidden by default; suppressed in Pure Kinetic mode) */}
        {!isPureKinetic && showTitleHud && trackLabel && (
          <div className="pointer-events-none absolute left-2.5 top-2.5 flex max-w-[78%] items-center gap-1.5 rounded-full border border-white/15 bg-[#0B0D12]/45 px-2 py-0.5 text-[8px] font-medium uppercase tracking-[0.08em] text-[#EEF1F5]/88 backdrop-blur-[2px]">
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{
                backgroundColor: ambientColors[2],
                opacity: 0.65 + beatPulse * 0.35,
              }}
            />
            <span className="truncate">{trackLabel}</span>
          </div>
        )}

        {/* Layer 3: Typography counter-drifting at -0.45x opposite Layer 1 + 5 Pure Kinetic compositions */}
        <div
          className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1.5"
          style={{
            transform: `translate(${parallax.text.xPx.toFixed(1)}px, ${parallax.text.yPx.toFixed(1)}px)`,
          }}
        >
          {/* Bright-photo readability: soft wide radial dark scrim over B-roll (skipped in Pure Kinetic) */}
          {!isPureKinetic && activeByKind.text.length > 0 && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute left-1/2 top-1/2 h-[66%] w-[124%] -translate-x-1/2 -translate-y-1/2"
              style={{
                background:
                  "radial-gradient(ellipse at center, rgba(0,0,0,0.42) 0%, rgba(0,0,0,0.22) 50%, rgba(0,0,0,0) 100%)",
              }}
            />
          )}
          {activeByKind.text.map((clip) => {
            const tpl = clip.templateId ? templateMap.get(clip.templateId) : undefined;
            const textTrackRef = timeline.tracks.find((t) => !t.muted && t.kind === "text");
            const trackIdx = textTrackRef?.clips.findIndex((c) => c.id === clip.id) ?? -1;
            const clipIndex = Math.max(
              0,
              trackIdx >= 0 ? trackIdx : allTextClips.findIndex((c) => c.id === clip.id)
            );
            const kineticInfo = isPureKinetic
              ? resolveKineticClipInfo(clip, clipIndex, allTextClips.length)
              : null;
            const comp = kineticInfo?.composition ?? "hero-center";
            const isLeftComp = isPureKinetic && (comp === "left-rule" || comp === "corner-stack");
            const role = String(clip.params.role ?? "");
            const styleHint = String(
              clip.params.presetId ?? clip.params.typographyStyle ?? tpl?.name ?? ""
            );
            const fontGuess = String(clip.params.fontFamilyGuess ?? tpl?.params.fontFamilyGuess ?? "");
            const preset = resolveTypographyPreset(styleHint, fontGuess);
            const fontStack = buildPresetFontStack(preset);
            const animationStyle =
              clip.params.animationStyle || tpl?.params.animationStyle
                ? resolveTextAnimationStyle(clip, tpl, clipIndex)
                : preset.defaultAnimation;

            const baseColor =
              typeof clip.params.colorHex === "string" &&
              clip.params.colorHex.trim() &&
              !/^#(eef1f5|f4f6f9|f8fafc)$/i.test(clip.params.colorHex.trim())
                ? clip.params.colorHex
                : preset.fillHex;
            const baseAccentHex =
              typeof clip.params.accentColorHex === "string" && clip.params.accentColorHex.trim()
                ? clip.params.accentColorHex
                : preset.accentHex;
            const color = isPureKinetic ? kineticPolarityColors.fgHex : baseColor;
            const accentHex = isPureKinetic ? kineticPolarityColors.accentHex : baseAccentHex;
            const weight = preset.weight;
            const explicitTransform = String(clip.params.textTransform ?? tpl?.params.textTransform ?? "");
            const transform =
              explicitTransform && explicitTransform !== "none"
                ? explicitTransform
                : preset.uppercase
                  ? "uppercase"
                  : "none";
            const text = String(clip.params.sampleText ?? clip.label);

            const tplScale = tpl ? Number(tpl.params.relativeScale) : NaN;
            const paramScale = Number(clip.params.relativeScale);
            const rawScale =
              Number.isFinite(paramScale) && paramScale > 0
                ? paramScale
                : Number.isFinite(tplScale) && tplScale > 0
                  ? tplScale
                  : undefined;

            const initialFontSizePx = Math.round(
              computeEditorialFontSizePx(
                frameSize.width,
                frameSize.height,
                rawScale,
                role,
                Boolean(kineticInfo?.isDropFlash)
              ) * preset.sizeMultiplier
            );
            const maxWidthPx =
              frameSize.width *
              (isPureKinetic
                ? comp === "left-rule"
                  ? 0.73
                  : comp === "split-wipe"
                    ? 0.72
                    : isLeftComp
                      ? 0.75
                      : 0.78
                : EDITORIAL_MAX_WIDTH_RATIO);

            const mCtx = measureCtxRef.current;
            const fontReadyVersion = fontsReadyTick;
            const fitted = wrapTextToFit({
              text: transform === "uppercase" ? text.toUpperCase() : text,
              maxWidthPx,
              initialFontSizePx,
              minFontSizePx: 10,
              maxLines: 5,
              measureWidthAtSize: (segment, sizePx) => {
                if (!mCtx) return segment.length * sizePx * 0.56 + fontReadyVersion * 0;
                mCtx.font = `${preset.italic && animationStyle !== "editorial-duo" ? "italic " : ""}${weight} ${sizePx}px ${fontStack}`;
                setCanvasLetterSpacing(mCtx, `${(sizePx * preset.letterSpacingEm).toFixed(2)}px`);
                return (
                  mCtx.measureText(segment).width +
                  sizePx * (preset.italic ? 0.1 : 0.03) +
                  fontReadyVersion * 0
                );
              },
            });

            const kinetic = computeKineticTextMotion(
              playheadMs,
              clip.startMs,
              clip.endMs,
              beatMarkers,
              kineticDesign.motionCurve,
              kineticDesign.transition
            );
            const motionScale = frameSize.height / 1280;
            const previewTrackingSpreadPx = kinetic.trackingSpreadPx * (frameSize.width / 720);
            const exitShiftY =
              kinetic.durationMs - kinetic.elapsedMs < KINETIC_EXIT_MS
                ? -Math.max(
                    0,
                    1 -
                      Math.max(0, kinetic.durationMs - kinetic.elapsedMs) /
                        Math.min(KINETIC_EXIT_MS, kinetic.durationMs * 0.35)
                  ) * 18
                : 0;
            const previewSwayX = kinetic.swayXPx * motionScale;
            const previewSwayY = kinetic.swayYPx * motionScale;
            const previewTranslateY = kinetic.translateYPx * motionScale;
            const previewExitShiftY = exitShiftY * motionScale;
            const lineHeight = Math.max(1.14, preset.lineHeight || EDITORIAL_LINE_HEIGHT);
            const textTransformCss =
              transform === "uppercase" || transform === "lowercase"
                ? transform
                : transform === "title"
                  ? "capitalize"
                  : "none";
            const strokeCss =
              !kineticPolarityColors.inverted && preset.strokeHex && preset.strokeWidthRatio
                ? `${Math.max(1, fitted.fontSizePx * preset.strokeWidthRatio).toFixed(1)}px ${preset.strokeHex}`
                : undefined;
            const shadowCss = kineticPolarityColors.inverted
              ? "none"
              : preset.hardOffsetShadow
                ? `${Math.max(2, Math.round(fitted.fontSizePx * (preset.shadowOffsetYRatio ?? 0.06)))}px ${Math.max(
                    2,
                    Math.round(fitted.fontSizePx * (preset.shadowOffsetYRatio ?? 0.06))
                  )}px 0 ${preset.shadowHex ?? "#0B0D10"}`
                : `0 ${Math.max(2, Math.round(fitted.fontSizePx * (preset.shadowOffsetYRatio ?? 0.06)))}px ${Math.max(
                    8,
                    Math.round(fitted.fontSizePx * Math.max(0.36, preset.shadowBlurRatio ?? 0.42))
                  )}px ${preset.shadowHex ?? "rgba(0,0,0,0.76)"}`;

            const sharedTextDecor = {
              textShadow: shadowCss,
              ...(strokeCss
                ? ({ WebkitTextStroke: strokeCss, paintOrder: "stroke fill" } as const)
                : {}),
            };

            const enterRatio = Math.max(
              0,
              Math.min(1, kinetic.elapsedMs / Math.min(360, kinetic.durationMs * 0.45))
            );
            const enterEase = 1 - Math.pow(1 - enterRatio, 3);
            const exitRem = Math.max(0, kinetic.durationMs - kinetic.elapsedMs);
            const exitRatio = exitRem < 240 ? exitRem / 240 : 1;
            const compAnimFactor = Math.max(0, Math.min(1, enterEase * exitRatio));

            const wordsPerLine = fitted.lines.map((l) => l.split(/\s+/).filter(Boolean));
            const allBlockWords = wordsPerLine.flat();
            const totalWords = Math.max(1, allBlockWords.length);
            const edPreset = TYPOGRAPHY_PRESETS["editorial-noir"];

            const ghostWord =
              isPureKinetic && comp === "ghost-depth" && allBlockWords.length > 0
                ? allBlockWords[Math.abs(kineticInfo?.accentWordIndex ?? 0) % allBlockWords.length] ??
                  allBlockWords[0]
                : null;
            const cornerIsUpper = (kineticInfo?.index ?? 0) % 2 === 0;
            const wrapperPosStyle =
              isPureKinetic && comp === "corner-stack" && activeByKind.text.length === 1
                ? {
                    position: "absolute" as const,
                    left: "11%",
                    top: cornerIsUpper ? "31%" : "67%",
                    transform: "translateY(-50%)",
                    width: "75%",
                    textAlign: "left" as const,
                  }
                : isPureKinetic && comp === "split-wipe"
                  ? {
                      position: "relative" as const,
                      width: "100%",
                      paddingLeft: "14%",
                      paddingRight: "14%",
                      textAlign: "center" as const,
                    }
                  : isLeftComp
                    ? {
                        position: "relative" as const,
                        alignSelf: "flex-start" as const,
                        marginLeft: comp === "left-rule" ? "14.5%" : "11%",
                        width: comp === "left-rule" ? "73%" : "75%",
                        textAlign: "left" as const,
                      }
                    : {
                        position: "relative" as const,
                        maxWidth: isPureKinetic ? "78%" : `${Math.round(EDITORIAL_MAX_WIDTH_RATIO * 100)}%`,
                        textAlign: "center" as const,
                      };

            const renderBody = () => {
              if (animationStyle === "typewriter") {
                const totalChars = Math.max(1, fitted.lines.join("").length);
                const revealWindowMs = Math.min(kinetic.durationMs * 0.5, Math.max(480, totalChars * 40));
                const charProgress = Math.max(0, Math.min(1, kinetic.elapsedMs / revealWindowMs));
                let remaining = Math.ceil(totalChars * charProgress);
                const isNativeTypePreset =
                  preset.id === "dark-ui-code" || preset.id === "win95-bitmap";
                const typeSize = isNativeTypePreset
                  ? fitted.fontSizePx
                  : Math.max(9, Math.round(fitted.fontSizePx * 0.88));
                return (
                  <div
                    className="relative"
                    style={{
                      fontFamily: isNativeTypePreset
                        ? fontStack
                        : '"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
                      fontWeight: isNativeTypePreset ? weight : 500,
                      fontSize: `${typeSize}px`,
                      lineHeight,
                      letterSpacing: `calc(${Math.max(0.015, preset.letterSpacingEm)}em + ${(previewTrackingSpreadPx * 0.6).toFixed(2)}px)`,
                      color,
                      opacity: kinetic.opacity,
                      transform: `translate(${previewSwayX.toFixed(1)}px, ${previewTranslateY.toFixed(1)}px) scale(${kinetic.scale.toFixed(3)})`,
                      ...sharedTextDecor,
                    }}
                  >
                    {fitted.lines.map((line, idx) => {
                      if (remaining <= 0) return null;
                      const slice = line.slice(0, Math.min(line.length, remaining));
                      const isActive = remaining <= line.length && charProgress < 1;
                      remaining -= line.length;
                      const showCursor =
                        isActive ||
                        (charProgress >= 1 &&
                          idx === fitted.lines.length - 1 &&
                          Math.floor(playheadMs / 420) % 2 === 0);
                      return (
                        <div
                          key={`${clip.id}_tw_${idx}`}
                          className="whitespace-pre"
                          style={{
                            color: idx === 0 && preset.id === "dark-ui-code" ? accentHex : color,
                          }}
                        >
                          {slice}
                          {showCursor && (
                            <span
                              className="ml-0.5 inline-block h-[0.95em] w-[0.1em] align-middle"
                              style={{ backgroundColor: accentHex }}
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              }

              let wordCounter = 0;
              return (
                <div
                  className="relative"
                  style={{
                    opacity: kinetic.opacity,
                    transform: `translate(${previewSwayX.toFixed(1)}px, ${(previewSwayY + previewExitShiftY).toFixed(1)}px) scale(${kinetic.beatScale.toFixed(3)})`,
                    lineHeight,
                    ...sharedTextDecor,
                  }}
                >
                  {wordsPerLine.map((words, lIdx) => {
                    const lineStartWordIdx = wordCounter;
                    const baseTrackingPx = fitted.fontSizePx * preset.letterSpacingEm + previewTrackingSpreadPx;
                    const styledLineInputs: StyledWordInput[] = words.map((word, wIdx) => {
                      const absWordIdx = lineStartWordIdx + wIdx;
                      const isDuoItalic =
                        animationStyle === "editorial-duo" &&
                        (lIdx === 0 ||
                          (wordsPerLine.length === 1 && wIdx === words.length - 1 && words.length > 1) ||
                          (Boolean(kineticInfo) && absWordIdx === kineticInfo!.accentWordIndex));
                      const wordItalic =
                        animationStyle === "editorial-duo" ? isDuoItalic : Boolean(preset.italic);
                      const wordFontSize = isDuoItalic
                        ? Math.round(fitted.fontSizePx * 1.12)
                        : fitted.fontSizePx;
                      const wordFamily =
                        animationStyle === "editorial-duo"
                          ? isDuoItalic
                            ? buildPresetFontStack(edPreset)
                            : '"Plus Jakarta Sans", "Inter", system-ui, sans-serif'
                          : fontStack;
                      const wordWeight =
                        animationStyle === "editorial-duo" ? (isDuoItalic ? 400 : 700) : weight;
                      return {
                        text: isDuoItalic ? word : applyTextTransform(word, transform),
                        fontSpec: `${wordItalic ? "italic " : ""}${wordWeight} ${wordFontSize}px ${wordFamily}`,
                        isItalic: wordItalic,
                      };
                    });

                    const laidOutLine = layoutStyledWords({
                      words: styledLineInputs,
                      fontSizePx: fitted.fontSizePx,
                      extraTrackingPx: previewTrackingSpreadPx,
                      align: isLeftComp ? "left" : "center",
                      measureWord: (word, spec) => {
                        if (!mCtx) return word.length * fitted.fontSizePx * 0.56;
                        mCtx.font = spec;
                        setCanvasLetterSpacing(mCtx, `${baseTrackingPx.toFixed(2)}px`);
                        return mCtx.measureText(word).width;
                      },
                      measureSpace: (spec) => {
                        if (!mCtx) return fitted.fontSizePx * 0.28;
                        mCtx.font = spec;
                        setCanvasLetterSpacing(mCtx, "0px");
                        return mCtx.measureText(" ").width;
                      },
                    });

                    const maxLineSpan = isLeftComp
                      ? frameSize.width * (comp === "left-rule" ? 0.795 : 0.83)
                      : comp === "split-wipe"
                        ? frameSize.width * 0.8
                        : frameSize.width * 0.88;
                    const fitScale =
                      laidOutLine.totalWidthPx > maxLineSpan && laidOutLine.totalWidthPx > 0
                        ? maxLineSpan / laidOutLine.totalWidthPx
                        : 1;

                    return (
                      <div
                        key={`${clip.id}_kl_${lIdx}`}
                        className={`flex flex-nowrap whitespace-nowrap items-baseline ${
                          isLeftComp ? "justify-start" : "justify-center"
                        } ${animationStyle === "mask-rise" ? "overflow-hidden" : ""}`}
                        style={{
                          transform: fitScale < 1 ? `scale(${fitScale.toFixed(4)})` : undefined,
                          transformOrigin: isLeftComp ? "left center" : "center center",
                        }}
                      >
                        {words.map((word, wIdx) => {
                          const absWordIdx = lineStartWordIdx + wIdx;
                          const entry = computeWordEntryState(
                            kinetic.elapsedMs,
                            wordCounter,
                            totalWords,
                            kinetic.durationMs,
                            kineticDesign.motionCurve,
                            kineticDesign.transition
                          );
                          wordCounter++;
                          const isLast = wIdx === words.length - 1;
                          const isDuoItalic =
                            animationStyle === "editorial-duo" &&
                            (lIdx === 0 ||
                              (wordsPerLine.length === 1 && wIdx === words.length - 1 && words.length > 1) ||
                              (Boolean(kineticInfo) && absWordIdx === kineticInfo!.accentWordIndex));
                          const isAccent = kineticInfo
                            ? animationStyle === "editorial-duo"
                              ? isDuoItalic
                              : absWordIdx === kineticInfo.accentWordIndex
                            : animationStyle === "editorial-duo"
                              ? isDuoItalic
                              : animationStyle === "word-pop"
                                ? lIdx === 0 && wIdx === 0 && totalWords > 2
                                : lIdx === 0 && wordsPerLine.length > 1;
                          const wordFontSize = isDuoItalic
                            ? Math.round(fitted.fontSizePx * 1.12)
                            : fitted.fontSizePx;
                          const wordItalic =
                            animationStyle === "editorial-duo" ? isDuoItalic : Boolean(preset.italic);
                          const gapAfterPx = isLast
                            ? 0
                            : Math.max(fitted.fontSizePx * 0.28, wordFontSize * 0.28) +
                              (wordItalic ? fitted.fontSizePx * 0.08 : 0) +
                              previewTrackingSpreadPx * 0.5;

                          return (
                            <span
                              key={`${clip.id}_kw_${lIdx}_${wIdx}`}
                              style={{
                                display: "inline-block",
                                fontFamily:
                                  animationStyle === "editorial-duo"
                                    ? isDuoItalic
                                      ? buildPresetFontStack(edPreset)
                                      : '"Plus Jakarta Sans", "Inter", system-ui, sans-serif'
                                    : fontStack,
                                fontStyle: wordItalic ? "italic" : "normal",
                                fontWeight:
                                  animationStyle === "editorial-duo"
                                    ? isDuoItalic
                                      ? 400
                                      : 700
                                    : weight,
                                fontSize: `${wordFontSize}px`,
                                letterSpacing: `calc(${preset.letterSpacingEm}em + ${previewTrackingSpreadPx.toFixed(2)}px)`,
                                textTransform: isDuoItalic ? "none" : textTransformCss,
                                color: isAccent ? accentHex : color,
                                opacity: entry.opacity,
                                filter:
                                  entry.blurPx > 0.35 ? `blur(${entry.blurPx.toFixed(1)}px)` : "none",
                                marginRight: `${gapAfterPx.toFixed(2)}px`,
                                transform: `translateY(${(entry.translateYPx * motionScale).toFixed(1)}px) scale(${entry.scale.toFixed(3)})`,
                              }}
                            >
                              {word}
                            </span>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              );
            };

            const ruleW = Math.max(1.5, Math.round(frameSize.width * 0.004));
            const topTickW = Math.round(frameSize.width * 0.032);
            const topTickH = Math.max(1.5, ruleW * 0.7);

            return (
              <div key={clip.id} style={wrapperPosStyle}>
                {/* Pure Kinetic Composition Underlays */}
                {isPureKinetic && kineticInfo?.isEndTag && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none mx-auto mb-2"
                    style={{
                      width: `${Math.round(frameSize.width * 0.16 * compAnimFactor)}px`,
                      height: `${Math.max(1.5, Math.round(frameSize.height * 0.002))}px`,
                      backgroundColor: accentHex,
                      opacity: kinetic.opacity * 0.65,
                    }}
                  />
                )}

                {isPureKinetic && !kineticInfo?.isEndTag && comp === "ghost-depth" && ghostWord && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute left-1/2 top-1/2 whitespace-nowrap select-none"
                    style={{
                      fontFamily: fontStack,
                      fontWeight: weight,
                      fontStyle: preset.italic ? "italic" : "normal",
                      fontSize: `${Math.round(Math.min(frameSize.height * 0.23, fitted.fontSizePx * 2.85))}px`,
                      color,
                      opacity: kinetic.opacity * 0.048,
                      transform: `translate(calc(-50% - ${(parallax.text.xPx * 1.4 + previewSwayX * 2.4).toFixed(1)}px), calc(-50% - ${(parallax.text.yPx * 0.9 + fitted.fontSizePx * 0.42).toFixed(1)}px))`,
                    }}
                  >
                    {ghostWord}
                  </div>
                )}

                {isPureKinetic && !kineticInfo?.isEndTag && comp === "split-wipe" && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-[-10px] left-[3.5%]"
                    style={{
                      width: `${(93 * compAnimFactor).toFixed(1)}%`,
                      backgroundColor: hexToRgba(
                        accentHex,
                        (kineticPolarityColors.inverted ? 0.14 : 0.16) * kinetic.opacity
                      ),
                      borderTop: `1px solid ${hexToRgba(accentHex, 0.55 * kinetic.opacity)}`,
                      borderBottom: `1px solid ${hexToRgba(accentHex, 0.55 * kinetic.opacity)}`,
                      transform: `translate(${previewSwayX.toFixed(1)}px, ${previewSwayY.toFixed(1)}px)`,
                    }}
                  />
                )}

                {isPureKinetic && !kineticInfo?.isEndTag && comp === "left-rule" && (
                  <>
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute -left-[6%] top-[-6%] bottom-[-6%] origin-top"
                      style={{
                        width: `${ruleW}px`,
                        backgroundColor: accentHex,
                        opacity: kinetic.opacity,
                        transform: `translate(${previewSwayX.toFixed(1)}px, ${previewSwayY.toFixed(1)}px) scaleY(${compAnimFactor.toFixed(3)})`,
                      }}
                    />
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute -left-[6%] top-[-6%] origin-left"
                      style={{
                        width: `${topTickW}px`,
                        height: `${topTickH}px`,
                        backgroundColor: accentHex,
                        opacity: kinetic.opacity,
                        transform: `translate(${previewSwayX.toFixed(1)}px, ${previewSwayY.toFixed(1)}px) scaleX(${compAnimFactor.toFixed(3)})`,
                      }}
                    />
                  </>
                )}

                {renderBody()}
              </div>
            );
          })}

          {activeByKind.text.length === 0 && !layoutSpec && (
            <p
              className="px-3 text-center text-[10px] tracking-wide"
              style={{
                color: isPureKinetic
                  ? hexToRgba(kineticPolarityColors.fgHex, 0.55)
                  : "rgba(203,213,225,0.65)",
              }}
            >
              {timeline.tracks.every((t) => t.clips.length === 0)
                ? "Add a template or load a Song Director plan to preview"
                : isPureKinetic
                  ? "Pure Kinetic canvas active"
                  : activeLayoutClip
                    ? activeLayoutClip.label
                    : "Ambient backdrop active"}
            </p>
          )}
        </div>

        {/* Soft dissolve / flash overlay across transition clips */}
        {transitionOverlay && transitionOverlay.opacity > 0.015 && (
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              backgroundColor: transitionOverlay.color,
              opacity: transitionOverlay.opacity,
            }}
          />
        )}

        {/* Active SFX cue footer strip */}
        {activeByKind.sfx.length > 0 && (
          <div className="pointer-events-none absolute inset-x-0 bottom-3 bg-gradient-to-t from-black/55 to-transparent px-3 py-1 text-[9px] font-mono text-[#E5A93C]/90 truncate">
            Audio: {activeByKind.sfx.map((s) => s.label).join(" · ")}
          </div>
        )}

        {/* Minimal bottom audio-progress hairline */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute bottom-2 left-[6%] right-[6%] h-[2px] overflow-hidden rounded-full"
          style={{
            backgroundColor: isPureKinetic
              ? hexToRgba(kineticPolarityColors.fgHex, 0.2)
              : "rgba(255,255,255,0.16)",
          }}
        >
          <div
            className="h-full rounded-full"
            style={{
              width: `${progressPct.toFixed(2)}%`,
              background: isPureKinetic
                ? `linear-gradient(to right, ${kineticPolarityColors.accentHex}, ${kineticPolarityColors.fgHex})`
                : `linear-gradient(to right, ${ambientColors[1]}, ${ambientColors[2]})`,
            }}
          />
        </div>

        {/* Canvas-locked 9:16 Safe Zone overlay (DOM only, pointer-events-none, excluded from export) */}
        {safeZoneProfile && canvasOverlayRect && aspectRatio === "9:16" && (
          <div
            data-testid="safe-zone-overlay"
            aria-hidden="true"
            className="pointer-events-none absolute z-20"
            style={{
              left: `${canvasOverlayRect.left}px`,
              top: `${canvasOverlayRect.top}px`,
              width: `${canvasOverlayRect.width}px`,
              height: `${canvasOverlayRect.height}px`,
            }}
          >
            {/* Top danger band */}
            <div
              className="absolute inset-x-0 top-0 flex items-end justify-center border-b border-dashed border-[#E5A93C]/65 bg-[#0B0D10]/45 pb-0.5"
              style={{ height: `${(safeZoneProfile.insets.top * 100).toFixed(2)}%` }}
            >
              <span className="font-mono text-[7px] uppercase tracking-wider text-[#E5A93C]/90">
                {safeZoneProfile.labels.top}
              </span>
            </div>

            {/* Bottom danger band */}
            <div
              className="absolute inset-x-0 bottom-0 flex items-start justify-center border-t border-dashed border-[#E5A93C]/65 bg-[#0B0D10]/50 pt-1"
              style={{ height: `${(safeZoneProfile.insets.bottom * 100).toFixed(2)}%` }}
            >
              <span className="font-mono text-[7px] uppercase tracking-wider text-[#E5A93C]/90">
                {safeZoneProfile.labels.bottom}
              </span>
            </div>

            {/* Right action rail band (between top and bottom bands) */}
            <div
              className="absolute right-0 flex items-center justify-center border-l border-dashed border-[#E5A93C]/65 bg-[#0B0D10]/45"
              style={{
                top: `${(safeZoneProfile.insets.top * 100).toFixed(2)}%`,
                bottom: `${(safeZoneProfile.insets.bottom * 100).toFixed(2)}%`,
                width: `${(safeZoneProfile.insets.right * 100).toFixed(2)}%`,
              }}
            >
              <span
                className="font-mono text-[7px] uppercase tracking-wider text-[#E5A93C]/90 whitespace-nowrap"
                style={{ writingMode: "vertical-rl", transform: "rotate(180deg)" }}
              >
                {safeZoneProfile.labels.right}
              </span>
            </div>

            {/* Left hairline margin */}
            <div
              className="absolute left-0 border-r border-dashed border-[#E5A93C]/45 bg-[#0B0D10]/25"
              style={{
                top: `${(safeZoneProfile.insets.top * 100).toFixed(2)}%`,
                bottom: `${(safeZoneProfile.insets.bottom * 100).toFixed(2)}%`,
                width: `${(safeZoneProfile.insets.left * 100).toFixed(2)}%`,
              }}
            />

            {/* Inner safe-rect corner border */}
            <div
              className="absolute border border-[#34D399]/60"
              style={{
                top: `${(safeZoneProfile.insets.top * 100).toFixed(2)}%`,
                right: `${(safeZoneProfile.insets.right * 100).toFixed(2)}%`,
                bottom: `${(safeZoneProfile.insets.bottom * 100).toFixed(2)}%`,
                left: `${(safeZoneProfile.insets.left * 100).toFixed(2)}%`,
              }}
            />
          </div>
        )}
      </div>

      {/* Compact 9:16 Safe Zone selector (preview-only guide, excluded from exports) */}
      <div className="flex w-full flex-col items-center gap-2">
        <div
          role="radiogroup"
          aria-label="9:16 Safe Zone Guide"
          className="inline-flex items-center gap-0.5 rounded-md border border-[#242B35] bg-[#12161B] p-0.5"
        >
          <span className="inline-flex items-center gap-1 px-2 text-[10px] font-mono uppercase tracking-wider text-[#7A8494]">
            <Scan className="h-3 w-3 text-[#9AA4B2]" aria-hidden="true" />
            Safe Zone
          </span>
          {SAFE_ZONE_OPTIONS.map((opt) => {
            const active = safeZonePlatform === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setSafeZonePlatform(opt.id)}
                className={`rounded px-2 py-1 text-[10px] font-medium transition-colors ${
                  active
                    ? "bg-[#E5A93C] text-[#0B0D10]"
                    : "text-[#9AA4B2] hover:bg-[#1A2029] hover:text-[#EEF1F5]"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* Concise Safe Zone margin audit status */}
        {safeZonePlatform !== "off" && (
          <div
            data-testid="safe-zone-audit-status"
            className="flex max-w-full flex-wrap items-center justify-center gap-1.5 text-[10px]"
          >
            {!safeZoneAudit.applicable ? (
              <span className="text-[#8B95A5]">{safeZoneAudit.reason}</span>
            ) : safeZoneAudit.violations.length === 0 ? (
              <span className="inline-flex items-center gap-1 text-[#34D399]">
                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                All text inside 9:16 safe zone
              </span>
            ) : (
              <>
                <span className="inline-flex items-center gap-1 font-medium text-[#FBBF24]">
                  <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                  {safeZoneAudit.violations.length}{" "}
                  {safeZoneAudit.violations.length === 1 ? "clip" : "clips"} near UI edge:
                </span>
                {safeZoneAudit.violations.map((v) => (
                  <button
                    key={v.clipId}
                    type="button"
                    onClick={() => onJumpToClip?.(v.clipId, v.startMs)}
                    title={`Jump to "${v.label}" in Inspector`}
                    className="inline-flex items-center gap-1 rounded border border-[#5C3D18] bg-[#1D1610] px-1.5 py-0.5 font-mono text-[10px] text-[#FCD34D] hover:border-[#E5A93C] hover:text-[#FEF3C7]"
                  >
                    <span className="max-w-[120px] truncate">{v.label}</span>
                    <span className="text-[#E5A93C]/80">· {v.edges.join("/")}</span>
                    <span className="text-[#FCA5A5]">+{v.maxOverflowPct.toFixed(1)}%</span>
                  </button>
                ))}
              </>
            )}
          </div>
        )}
      </div>

      {/* Optional local background photo / video control (hidden in Pure Kinetic mode) */}
      {!isPureKinetic && onAttachBgMedia && (
        <div className="flex flex-wrap items-center justify-center gap-2 text-[11px]">
          <input
            ref={mediaInputRef}
            type="file"
            accept="image/*,video/*"
            className="sr-only"
            id="timeline-bg-media-input"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onAttachBgMedia(f);
              e.target.value = "";
            }}
          />
          <label
            htmlFor="timeline-bg-media-input"
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#2A3340] bg-[#12161B] px-2.5 py-1 text-[#CBD5E1] hover:border-[#E5A93C] hover:text-[#EEF1F5]"
          >
            <ImagePlus className="h-3.5 w-3.5 text-[#E5A93C]" aria-hidden="true" />
            {bgMedia ? "Swap Background Media" : "Add Background Photo / Video"}
          </label>
          {bgMedia && onClearBgMedia && (
            <button
              type="button"
              onClick={onClearBgMedia}
              aria-label="Remove background media"
              className="inline-flex items-center gap-1 rounded-md border border-[#2A3340] bg-[#12161B] px-2 py-1 text-[#9AA4B2] hover:border-[#5B2929] hover:text-[#FCA5A5]"
            >
              <X className="h-3 w-3" aria-hidden="true" />
              <span className="max-w-[140px] truncate">{bgMedia.fileName}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
