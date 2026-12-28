import { useEffect, useMemo, useRef, useState } from "react";
import { ImagePlus, X } from "lucide-react";
import type { AspectRatio } from "../../schemas/common.ts";
import type { TemplateItem } from "../../schemas/template.ts";
import type { TimelineClip, TimelineState } from "../../schemas/timeline.ts";
import { buildProxiedMediaUrl, clipToStockMediaAsset } from "../../schemas/media.ts";
import { gridToCssTemplate } from "../../core/gridMath.ts";
import {
  EDITORIAL_LINE_HEIGHT,
  EDITORIAL_MAX_WIDTH_RATIO,
  computeBeatPulse,
  computeBeatRing,
  computeEditorialFontSizePx,
  computeEditorialFontWeight,
  computeTextMotion,
  drawProceduralBackdrop,
  formatCornerTrackLabel,
  resolveAmbientPalette,
  wrapTextToFit,
} from "../../core/videoExporter.ts";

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
  playing?: boolean;
  backdropMeta?: PreviewBackdropMeta | null;
  bgMedia?: SessionBgMedia | null;
  onAttachBgMedia?: (file: File) => void;
  onClearBgMedia?: () => void;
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
  playing = false,
  backdropMeta,
  bgMedia,
  onAttachBgMedia,
  onClearBgMedia,
}: TimelinePreviewProps) {
  const templateMap = useMemo(() => new Map(templates.map((t) => [t.id, t])), [templates]);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const grainCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const measureCtxRef = useRef<CanvasRenderingContext2D | null>(null);
  const bgVideoRef = useRef<HTMLVideoElement | null>(null);
  const mediaInputRef = useRef<HTMLInputElement | null>(null);
  const [frameSize, setFrameSize] = useState({ width: 180, height: 320 });
  const [failedMediaUrl, setFailedMediaUrl] = useState<string | null>(null);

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

  const activeLayoutClip = activeByKind.video[0];
  const activeStockMedia = useMemo(() => clipToStockMediaAsset(activeLayoutClip), [activeLayoutClip]);

  const resolvedBgMedia: (SessionBgMedia & { clipStartMs?: number }) | null = useMemo(() => {
    if (bgMedia && bgMedia.objectUrl !== failedMediaUrl) {
      return bgMedia;
    }
    if (activeStockMedia) {
      const proxiedUrl = buildProxiedMediaUrl(activeStockMedia.mediaUrl);
      if (proxiedUrl && proxiedUrl !== failedMediaUrl) {
        return {
          fileName: activeStockMedia.title,
          objectUrl: proxiedUrl,
          kind: activeStockMedia.type,
          clipStartMs: activeLayoutClip?.startMs ?? 0,
        };
      }
    }
    return null;
  }, [bgMedia, activeStockMedia, activeLayoutClip?.startMs, failedMediaUrl]);

  // Sync optional local or proxied stock background <video> with playhead & play state
  useEffect(() => {
    const vid = bgVideoRef.current;
    if (!vid || resolvedBgMedia?.kind !== "video") return;
    const offsetBase = resolvedBgMedia.clipStartMs ?? 0;
    const targetSec = Math.max(0, (playheadMs - offsetBase) / 1000);
    if (Math.abs(vid.currentTime - targetSec) > (playing ? 0.28 : 0.08)) {
      try {
        vid.currentTime =
          Number.isFinite(vid.duration) && vid.duration > 0 ? targetSec % vid.duration : targetSec;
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

  // Draw live procedural animated backdrop matching the exported MP4
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    drawProceduralBackdrop({
      ctx,
      w: canvas.width,
      h: canvas.height,
      playheadMs,
      paletteHex: effectivePalette,
      beatPulse,
      beatRingProgress,
      grainTile: grainCanvasRef.current,
      grainIntensity,
    });
  }, [playheadMs, effectivePalette, beatPulse, beatRingProgress, grainIntensity]);

  const activeMotion = activeByKind.motion[0];
  const motionTransform = useMemo(() => {
    if (!activeMotion) return getMotionTransform(undefined, 0, beatPulse);
    const dur = Math.max(100, activeMotion.endMs - activeMotion.startMs);
    return getMotionTransform(activeMotion, (playheadMs - activeMotion.startMs) / dur, beatPulse);
  }, [activeMotion, playheadMs, beatPulse]);

  const rawLayout = activeLayoutClip?.templateId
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
  const transitionOverlay = useMemo(() => {
    if (!activeTransition) return null;
    const dur = Math.max(160, activeTransition.endMs - activeTransition.startMs);
    const p = Math.max(0, Math.min(1, (playheadMs - activeTransition.startMs) / dur));
    const curve = Math.sin(p * Math.PI);
    const kind = String(activeTransition.params.type ?? activeTransition.label ?? "dissolve").toLowerCase();
    if (/fade|dip/.test(kind)) {
      return { color: "rgba(16,20,28,1)", opacity: curve * 0.36 };
    }
    if (/flash|strobe|whip/.test(kind)) {
      return { color: "rgba(245,239,226,1)", opacity: curve * 0.3 };
    }
    return { color: "rgba(238,241,245,1)", opacity: curve * 0.22 };
  }, [activeTransition, playheadMs]);

  const trackLabel = formatCornerTrackLabel(backdropMeta?.trackTitle);
  const activeSectionTag = activeLayoutClip?.label
    ? activeLayoutClip.label.replace(/\s*\(\d+s.*\)$/, "").trim().slice(0, 18)
    : effectiveMoodTags[0] ?? "";
  const progressPct = Math.max(0, Math.min(100, (playheadMs / Math.max(1, timeline.durationMs)) * 100));

  const frameAspectClass =
    aspectRatio === "9:16"
      ? "h-[320px] aspect-[9/16]"
      : aspectRatio === "4:5"
        ? "h-[300px] aspect-[4/5]"
        : aspectRatio === "1:1"
          ? "h-[280px] aspect-square"
          : "w-full max-w-[560px] aspect-video";

  const canvasDims =
    aspectRatio === "9:16"
      ? { w: 288, h: 512 }
      : aspectRatio === "4:5"
        ? { w: 320, h: 400 }
        : aspectRatio === "1:1"
          ? { w: 360, h: 360 }
          : { w: 512, h: 288 };

  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-[#242B35] bg-[#0B0D10] p-5 min-h-[340px]">
      <div
        ref={frameRef}
        className={`relative shrink-0 overflow-hidden rounded-md border border-[#2A3340] bg-[#10141C] ${frameAspectClass} ${
          aspectRatio === "16:9" ? "w-full" : "mx-auto"
        }`}
      >
        {/* Background + Grade + Kinetic Motion Layer */}
        <div
          className="absolute inset-0 transition-transform duration-75"
          style={{
            filter: cssFilter,
            transform: motionTransform,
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

          {/* Optional Session-Only Local or Proxied Stock Background Photo / Video */}
          {resolvedBgMedia?.kind === "image" && (
            <img
              key={resolvedBgMedia.objectUrl}
              src={resolvedBgMedia.objectUrl}
              crossOrigin="anonymous"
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
              crossOrigin="anonymous"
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

          {/* Soft vignette */}
          {vignette > 0 && (
            <div
              className="pointer-events-none absolute inset-0"
              style={{
                background: `radial-gradient(circle, transparent 48%, rgba(6,8,12,${Math.min(0.72, vignette).toFixed(2)}) 100%)`,
              }}
            />
          )}
        </div>

        {/* Minimal corner track / section label */}
        <div className="pointer-events-none absolute left-2.5 top-2.5 flex max-w-[78%] items-center gap-1.5 rounded-full border border-white/15 bg-[#0B0D12]/45 px-2 py-0.5 text-[8px] font-medium uppercase tracking-[0.08em] text-[#EEF1F5]/80 backdrop-blur-[2px]">
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full"
            style={{
              backgroundColor: ambientColors[2],
              opacity: 0.65 + beatPulse * 0.35,
            }}
          />
          <span className="truncate">
            {activeSectionTag ? `${trackLabel} · ${activeSectionTag}` : trackLabel}
          </span>
        </div>

        {/* Editorial Typography overlay layer (strict space-only wrap + shrink-to-fit inside 78% width) */}
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-3 text-center">
          {activeByKind.text.map((clip) => {
            const tpl = clip.templateId ? templateMap.get(clip.templateId) : undefined;
            const color = String(clip.params.colorHex ?? clip.params.primaryHex ?? tpl?.params.colorHex ?? "#F4F6F9");
            const role = String(clip.params.role ?? "");
            const weight = computeEditorialFontWeight(
              Number(clip.params.fontWeight ?? tpl?.params.fontWeight),
              role
            );
            const transform = String(clip.params.textTransform ?? tpl?.params.textTransform ?? "none");
            const text = String(clip.params.sampleText ?? clip.label);

            const tplScale = tpl ? Number(tpl.params.relativeScale) : NaN;
            const paramScale = Number(clip.params.relativeScale);
            const rawScale =
              Number.isFinite(paramScale) && paramScale > 0
                ? paramScale
                : Number.isFinite(tplScale) && tplScale > 0
                  ? tplScale
                  : undefined;

            const initialFontSizePx = computeEditorialFontSizePx(
              frameSize.width,
              frameSize.height,
              rawScale,
              role
            );
            const maxWidthPx = frameSize.width * EDITORIAL_MAX_WIDTH_RATIO;

            const mCtx = measureCtxRef.current;
            const fitted = wrapTextToFit({
              text: transform === "uppercase" ? text.toUpperCase() : text,
              maxWidthPx,
              initialFontSizePx,
              minFontSizePx: 10,
              maxLines: 5,
              measureWidthAtSize: (segment, sizePx) => {
                if (!mCtx) return segment.length * sizePx * 0.58;
                mCtx.font = `${weight} ${sizePx}px Inter, system-ui, -apple-system, sans-serif`;
                return mCtx.measureText(segment).width + segment.length * sizePx * 0.025;
              },
            });

            const floatDistancePx = Math.max(8, Math.min(16, Math.round(frameSize.height * 0.032)));
            const motionState = computeTextMotion(
              playheadMs,
              clip.startMs,
              clip.endMs,
              beatPulse,
              floatDistancePx
            );

            return (
              <div
                key={clip.id}
                style={{
                  color,
                  fontWeight: weight,
                  fontSize: `${fitted.fontSizePx}px`,
                  lineHeight: EDITORIAL_LINE_HEIGHT,
                  letterSpacing: "0.025em",
                  maxWidth: `${Math.round(EDITORIAL_MAX_WIDTH_RATIO * 100)}%`,
                  overflowWrap: "normal",
                  wordBreak: "normal",
                  textTransform:
                    transform === "uppercase" || transform === "lowercase"
                      ? transform
                      : transform === "title"
                        ? "capitalize"
                        : "none",
                  opacity: motionState.opacity,
                  transform: `translateY(${motionState.translateYPx.toFixed(1)}px) scale(${motionState.scale.toFixed(3)})`,
                  textShadow: "0 2px 12px rgba(6,8,12,0.58)",
                }}
              >
                {fitted.lines.map((line, idx) => (
                  <div key={`${clip.id}_${idx}`} className="whitespace-pre">
                    {line}
                  </div>
                ))}
              </div>
            );
          })}

          {activeByKind.text.length === 0 && !layoutSpec && (
            <p className="text-[10px] tracking-wide text-[#CBD5E1]/65 drop-shadow-[0_1px_6px_rgba(0,0,0,0.75)]">
              {timeline.tracks.every((t) => t.clips.length === 0)
                ? "Add a template or load a Song Director plan to preview"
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
          className="pointer-events-none absolute bottom-2 left-[6%] right-[6%] h-[2px] overflow-hidden rounded-full bg-white/15"
        >
          <div
            className="h-full rounded-full"
            style={{
              width: `${progressPct.toFixed(2)}%`,
              background: `linear-gradient(to right, ${ambientColors[1]}, ${ambientColors[2]})`,
            }}
          />
        </div>
      </div>

      {/* Optional local background photo / video control (session-only blob URL) */}
      {onAttachBgMedia && (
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
