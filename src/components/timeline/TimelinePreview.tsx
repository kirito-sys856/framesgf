import { useMemo } from "react";
import type { AspectRatio } from "../../schemas/common.ts";
import type { TemplateItem } from "../../schemas/template.ts";
import type { TimelineClip, TimelineState } from "../../schemas/timeline.ts";
import { gridToCssTemplate } from "../../core/gridMath.ts";

interface TimelinePreviewProps {
  timeline: TimelineState;
  playheadMs: number;
  aspectRatio: AspectRatio;
  templates: TemplateItem[];
}

function getMotionTransform(clip: TimelineClip, progress: number): string {
  const type = String(clip.params.motionType ?? "push-in");
  const intensity = Number(clip.params.intensity ?? 0.5);
  const k = Math.max(0.05, Math.min(1, Number.isFinite(intensity) ? intensity : 0.5));
  const p = Math.max(0, Math.min(1, progress));

  switch (type) {
    case "push-in":
      return `scale(${(1 + p * k * 0.16).toFixed(3)})`;
    case "pull-out":
      return `scale(${(1 + (1 - p) * k * 0.16).toFixed(3)})`;
    case "pan":
      return `translateX(${((p - 0.5) * k * 36).toFixed(1)}px) scale(1.06)`;
    case "bounce": {
      const y = Math.sin(p * Math.PI) * -14 * k;
      return `translateY(${y.toFixed(1)}px) scale(${(0.95 + Math.sin(p * Math.PI) * 0.08).toFixed(3)})`;
    }
    case "shake": {
      const x = Math.sin(p * Math.PI * 10) * 6 * k;
      return `translateX(${x.toFixed(1)}px)`;
    }
    case "orbit": {
      const rot = (p - 0.5) * 4 * k;
      return `rotate(${rot.toFixed(2)}deg) scale(1.04)`;
    }
    default:
      return "none";
  }
}

export function TimelinePreview({
  timeline,
  playheadMs,
  aspectRatio,
  templates,
}: TimelinePreviewProps) {
  const templateMap = useMemo(() => new Map(templates.map((t) => [t.id, t])), [templates]);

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

  const vignette = Number(activeFilter?.params.vignette ?? 0.18);

  const activeMotion = activeByKind.motion[0];
  const motionTransform = useMemo(() => {
    if (!activeMotion) return "none";
    const dur = Math.max(100, activeMotion.endMs - activeMotion.startMs);
    return getMotionTransform(activeMotion, (playheadMs - activeMotion.startMs) / dur);
  }, [activeMotion, playheadMs]);

  const activeLayoutClip = activeByKind.video[0];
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
  const transitionOpacity = useMemo(() => {
    if (!activeTransition) return 0;
    const dur = Math.max(120, activeTransition.endMs - activeTransition.startMs);
    const p = (playheadMs - activeTransition.startMs) / dur;
    return Math.max(0, Math.sin(p * Math.PI) * 0.45);
  }, [activeTransition, playheadMs]);

  const frameAspectClass =
    aspectRatio === "9:16"
      ? "h-[320px] aspect-[9/16]"
      : aspectRatio === "4:5"
        ? "h-[300px] aspect-[4/5]"
        : aspectRatio === "1:1"
          ? "h-[280px] aspect-square"
          : "w-full max-w-[560px] aspect-video";

  return (
    <div className="flex flex-col items-center justify-center rounded-lg border border-[#242B35] bg-[#0B0D10] p-5 min-h-[340px]">
      <div
        className={`relative shrink-0 overflow-hidden rounded-md border border-[#2A3340] bg-[#14181F] ${frameAspectClass} ${
          aspectRatio === "16:9" ? "w-full" : "mx-auto"
        }`}
      >
        {/* Background + Grade + Kinetic Motion Layer */}
        <div
          className="absolute inset-0 transition-transform duration-75"
          style={{
            filter: cssFilter,
            transform: motionTransform,
            background:
              "radial-gradient(circle at 30% 25%, #242E3D 0%, #14181F 55%, #0D1015 100%)",
          }}
        >
          {/* Active Grid Layout overlay */}
          {layoutSpec && (
            <div
              className="grid h-full w-full gap-1.5 p-3"
              style={gridToCssTemplate(layoutSpec)}
            >
              {layoutSpec.cells.map((cell) => (
                <div
                  key={cell.id}
                  style={{
                    gridColumn: `${cell.col + 1} / span ${cell.colSpan}`,
                    gridRow: `${cell.row + 1} / span ${cell.rowSpan}`,
                  }}
                  className="flex items-center justify-center rounded-sm border border-[#2F3A4A]/70 bg-[#1B222C]/60 font-mono text-[10px] text-[#9AA4B2]"
                >
                  {cell.role}
                </div>
              ))}
            </div>
          )}

          {/* Subtle vignette */}
          {vignette > 0 && (
            <div
              className="pointer-events-none absolute inset-0"
              style={{
                background: `radial-gradient(circle, transparent 48%, rgba(0,0,0,${Math.min(0.85, vignette).toFixed(2)}) 100%)`,
              }}
            />
          )}
        </div>

        {/* Typography overlay layer */}
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center p-5 text-center">
          {activeByKind.text.map((clip) => {
            const color = String(clip.params.colorHex ?? clip.params.primaryHex ?? "#EEF1F5");
            const weight = Number(clip.params.fontWeight ?? 700);
            const transform = String(clip.params.textTransform ?? "none");
            const text = String(clip.params.sampleText ?? clip.label);
            const dur = Math.max(200, clip.endMs - clip.startMs);
            const localP = Math.min(1, (playheadMs - clip.startMs) / Math.min(350, dur));
            const easeOut = 1 - Math.pow(1 - localP, 3);

            return (
              <div
                key={clip.id}
                style={{
                  color,
                  fontWeight: weight,
                  textTransform: transform as "none" | "uppercase" | "lowercase",
                  opacity: Math.max(0.15, easeOut),
                  transform: `translateY(${((1 - easeOut) * 12).toFixed(1)}px)`,
                }}
                className="max-w-[90%] text-xl font-bold leading-tight tracking-tight drop-shadow-[0_2px_8px_rgba(0,0,0,0.65)] sm:text-2xl"
              >
                {text}
              </div>
            );
          })}

          {activeByKind.text.length === 0 && !layoutSpec && (
            <p className="text-xs text-[#6C7684]">
              {timeline.tracks.every((t) => t.clips.length === 0)
                ? "Add a template or load a bundle to preview"
                : "No active visual layer at playhead"}
            </p>
          )}
        </div>

        {/* Active transition flash overlay */}
        {activeTransition && transitionOpacity > 0.02 && (
          <div
            className="pointer-events-none absolute inset-0 bg-[#EEF1F5]"
            style={{ opacity: transitionOpacity }}
          />
        )}

        {/* Active SFX cue footer strip */}
        {activeByKind.sfx.length > 0 && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent px-3 py-2 text-[10px] font-mono text-[#E5A93C] truncate">
            Audio: {activeByKind.sfx.map((s) => s.label).join(" · ")}
          </div>
        )}
      </div>
    </div>
  );
}
