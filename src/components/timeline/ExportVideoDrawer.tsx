import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Download, Film, VolumeX, X } from "lucide-react";
import type { TemplateItem } from "../../schemas/template.ts";
import type { SessionRawMediaItem, TimelineState, VisualMode } from "../../schemas/timeline.ts";
import type { PreviewBackdropMeta, SessionBgMedia } from "./TimelinePreview.tsx";
import type { SessionSongAsset } from "./TimelineEditorView.tsx";
import {
  EXPORT_PRESETS,
  clampExportRange,
  detectSupportedExportFormat,
  exportTimelineVideo,
  formatExportClock,
  parseExportClockInput,
} from "../../core/videoExporter.ts";
import { collectExportSfxCues } from "../../core/sfxAudioMath.ts";
import type { ExportAspectRatio, ExportProgress, ExportResult } from "../../core/videoExporter.ts";

interface ExportVideoDrawerProps {
  timeline: TimelineState;
  templates: TemplateItem[];
  visualMode?: VisualMode;
  onChangeVisualMode?: (mode: VisualMode) => void;
  sessionSong?: SessionSongAsset | null;
  songMuted?: boolean;
  backdropMeta?: PreviewBackdropMeta | null;
  bgMedia?: SessionBgMedia | null;
  rawMediaRegistry?: Record<string, SessionRawMediaItem>;
  defaultAspectRatio: ExportAspectRatio;
  onClose: () => void;
  onPausePreview: () => void;
}

function triggerBrowserDownload(url: string, fileName: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export function ExportVideoDrawer({
  timeline,
  templates,
  visualMode,
  onChangeVisualMode,
  sessionSong = null,
  songMuted = false,
  backdropMeta = null,
  bgMedia = null,
  rawMediaRegistry,
  defaultAspectRatio,
  onClose,
  onPausePreview,
}: ExportVideoDrawerProps) {
  const detectedFormat = useMemo(() => detectSupportedExportFormat(), []);

  const [aspectRatio, setAspectRatio] = useState<ExportAspectRatio>(defaultAspectRatio);
  const [localVisualMode, setLocalVisualMode] = useState<VisualMode>(
    visualMode ?? timeline.visualMode ?? "broll-type"
  );
  const [rangeMode, setRangeMode] = useState<"full" | "custom">("full");
  const [showTitleHud, setShowTitleHud] = useState(false);
  const [customStartText, setCustomStartText] = useState("0:00");
  const [customEndText, setCustomEndText] = useState(() =>
    formatExportClock(timeline.durationMs)
  );
  const [customRangeDirty, setCustomRangeDirty] = useState(false);

  useEffect(() => {
    setAspectRatio(defaultAspectRatio);
  }, [defaultAspectRatio]);

  useEffect(() => {
    setLocalVisualMode(visualMode ?? timeline.visualMode ?? "broll-type");
  }, [visualMode, timeline.visualMode]);

  useEffect(() => {
    if (!customRangeDirty) {
      setCustomEndText(formatExportClock(timeline.durationMs));
    }
  }, [timeline.durationMs, customRangeDirty]);

  const effectiveVisualMode: VisualMode = visualMode ?? localVisualMode;

  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ExportResult | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const resultUrlRef = useRef<string | null>(null);

  useEffect(() => {
    resultUrlRef.current = result?.objectUrl ?? null;
  }, [result?.objectUrl]);

  // Cancel active export and revoke download blob URL on unmount
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (resultUrlRef.current) {
        URL.revokeObjectURL(resultUrlRef.current);
        resultUrlRef.current = null;
      }
    };
  }, []);

  const clearPreviousResult = () => {
    if (resultUrlRef.current) {
      URL.revokeObjectURL(resultUrlRef.current);
      resultUrlRef.current = null;
    }
    setResult(null);
  };

  const resolvedRange = useMemo(() => {
    if (rangeMode === "full") {
      return clampExportRange(0, timeline.durationMs, timeline.durationMs);
    }
    const s = parseExportClockInput(customStartText) ?? 0;
    const e = parseExportClockInput(customEndText) ?? timeline.durationMs;
    return clampExportRange(s, e, timeline.durationMs);
  }, [rangeMode, customStartText, customEndText, timeline.durationMs]);

  const hasUnmutedSong = Boolean(sessionSong?.objectUrl && !songMuted);
  const hasUnmutedSfx = useMemo(
    () => collectExportSfxCues(timeline, resolvedRange.startMs, resolvedRange.endMs).length > 0,
    [timeline, resolvedRange.startMs, resolvedRange.endMs]
  );
  const hasRawVideoClips = useMemo(
    () =>
      timeline.tracks.some(
        (t) =>
          !t.muted &&
          t.kind === "video" &&
          t.clips.some((c) => {
            const rawId =
              c.rawAssetId || (typeof c.params.rawAssetId === "string" ? c.params.rawAssetId : "");
            if (!rawId) return false;
            return c.params.rawKind === "video" || rawMediaRegistry?.[rawId]?.kind === "video";
          })
      ),
    [timeline.tracks, rawMediaRegistry]
  );

  const handleStartExport = async () => {
    if (!detectedFormat.supported || exporting) return;
    setError(null);
    clearPreviousResult();
    onPausePreview();

    const controller = new AbortController();
    abortRef.current = controller;
    setExporting(true);
    setProgress({
      progress: 0,
      elapsedMs: 0,
      totalMs: resolvedRange.durationMs,
      phase: "preparing",
    });

    try {
      const exported = await exportTimelineVideo({
        timeline,
        templates,
        aspectRatio,
        visualMode: effectiveVisualMode,
        startMs: resolvedRange.startMs,
        endMs: resolvedRange.endMs,
        sessionSongUrl: hasUnmutedSong ? sessionSong?.objectUrl : null,
        includeAudio: hasUnmutedSong || hasUnmutedSfx,
        backdropMeta,
        bgMedia,
        rawMediaRegistry,
        fileBaseName:
          backdropMeta?.trackTitle?.trim() || sessionSong?.fileName || "framevault-edit",
        showTitleHud: effectiveVisualMode === "pure-kinetic" ? false : showTitleHud,
        signal: controller.signal,
        onProgress: (p) => setProgress(p),
      });

      resultUrlRef.current = exported.objectUrl;
      setResult(exported);
      triggerBrowserDownload(exported.objectUrl, exported.fileName);
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setError("Export canceled.");
      } else {
        setError(err instanceof Error ? err.message : "Video export failed.");
      }
    } finally {
      abortRef.current = null;
      setExporting(false);
    }
  };

  const handleCancel = () => {
    abortRef.current?.abort();
  };

  const handleDismissDrawer = () => {
    if (exporting) {
      abortRef.current?.abort();
    }
    clearPreviousResult();
    onClose();
  };

  const pct = progress ? Math.round(progress.progress * 100) : 0;

  return (
    <section
      aria-label="Export video settings"
      className="rounded-lg border border-[#2F3A4A] bg-[#12161B] p-4 space-y-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Film className="h-4 w-4 text-[#E5A93C]" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-[#EEF1F5]">Export Video</h2>
            <span className="rounded border border-[#2A3340] bg-[#0B0D10] px-2 py-0.5 font-mono text-[10px] text-[#E5A93C]">
              {detectedFormat.supported
                ? `Will export as ${detectedFormat.label}`
                : "Export unsupported"}
            </span>
          </div>
          <p className="mt-1 text-[11px] text-[#9AA4B2]">
            Pure-browser render at 30 fps · 0 API calls · 0 uploads · runs in real time for the selected range.
          </p>
        </div>

        <button
          type="button"
          onClick={handleDismissDrawer}
          aria-label="Close export drawer"
          className="rounded border border-[#2A3340] bg-[#0B0D10] p-1 text-[#9AA4B2] hover:text-[#EEF1F5]"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {!detectedFormat.supported && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-[#5B2929] bg-[#1E1212] px-3 py-2 text-xs text-[#FCA5A5]"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            This browser does not expose <code className="font-mono">MediaRecorder</code> video encoding.
            Try a recent version of Chrome, Edge, Firefox, or Safari.
          </span>
        </div>
      )}

      {/* Notices for silent or SFX-only export */}
      {!sessionSong && !hasUnmutedSfx && (
        <div className="flex items-center gap-2 rounded-md border border-[#3B321F] bg-[#1A1610] px-3 py-2 text-[11px] text-[#FCD34D]">
          <VolumeX className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            {hasRawVideoClips
              ? "Raw video clips are muted on export — attach a song in the transport bar to bake music in."
              : "No song attached — export will produce a silent visual video. Attach a song in the transport bar to bake audio in."}
          </span>
        </div>
      )}
      {!sessionSong && hasUnmutedSfx && (
        <div className="flex items-center gap-2 rounded-md border border-[#3B321F] bg-[#1A1610] px-3 py-2 text-[11px] text-[#FCD34D]">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            {hasRawVideoClips
              ? "No song attached (raw clip audio is muted) — exporting with timeline SFX cues only."
              : "No song attached — exporting with timeline SFX cues only. Attach a song in the transport bar to mix music in."}
          </span>
        </div>
      )}
      {sessionSong && songMuted && (
        <div className="flex items-center gap-2 rounded-md border border-[#3B321F] bg-[#1A1610] px-3 py-2 text-[11px] text-[#FCD34D]">
          <VolumeX className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            Song is currently muted — {hasUnmutedSfx ? "export will include timeline SFX cues only." : "unmute it to bake audio into the exported file."}
          </span>
        </div>
      )}

      {/* Aspect / Resolution & Range controls */}
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <p className="text-[11px] font-medium text-[#CBD5E1]">Aspect / Resolution</p>
          <div className="flex flex-wrap gap-1.5">
            {(Object.keys(EXPORT_PRESETS) as ExportAspectRatio[]).map((key) => {
              const preset = EXPORT_PRESETS[key];
              const active = aspectRatio === key;
              return (
                <button
                  key={key}
                  type="button"
                  disabled={exporting}
                  onClick={() => setAspectRatio(key)}
                  className={`rounded-md border px-2.5 py-1.5 font-mono text-[11px] transition-colors disabled:opacity-50 ${
                    active
                      ? "border-[#E5A93C] bg-[#2D2414] text-[#FDE68A]"
                      : "border-[#2A3340] bg-[#0B0D10] text-[#9AA4B2] hover:text-[#EEF1F5]"
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-1.5">
          <p className="text-[11px] font-medium text-[#CBD5E1]">Export Range</p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={exporting}
              onClick={() => setRangeMode("full")}
              className={`rounded-md border px-2.5 py-1.5 text-[11px] disabled:opacity-50 ${
                rangeMode === "full"
                  ? "border-[#E5A93C] bg-[#2D2414] text-[#FDE68A]"
                  : "border-[#2A3340] bg-[#0B0D10] text-[#9AA4B2] hover:text-[#EEF1F5]"
              }`}
            >
              Full ({formatExportClock(timeline.durationMs)})
            </button>
            <button
              type="button"
              disabled={exporting}
              onClick={() => setRangeMode("custom")}
              className={`rounded-md border px-2.5 py-1.5 text-[11px] disabled:opacity-50 ${
                rangeMode === "custom"
                  ? "border-[#E5A93C] bg-[#2D2414] text-[#FDE68A]"
                  : "border-[#2A3340] bg-[#0B0D10] text-[#9AA4B2] hover:text-[#EEF1F5]"
              }`}
            >
              Custom
            </button>
            {rangeMode === "custom" && (
              <div className="flex items-center gap-1.5 text-[11px]">
                <input
                  type="text"
                  value={customStartText}
                  disabled={exporting}
                  aria-label="Export start time (m:ss)"
                  onChange={(e) => {
                    setCustomRangeDirty(true);
                    setCustomStartText(e.target.value);
                  }}
                  placeholder="0:43"
                  className="w-16 rounded border border-[#2A3340] bg-[#0B0D10] px-2 py-1 font-mono text-[11px] text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none disabled:opacity-50"
                />
                <span className="text-[#6C7684]">–</span>
                <input
                  type="text"
                  value={customEndText}
                  disabled={exporting}
                  aria-label="Export end time (m:ss)"
                  onChange={(e) => {
                    setCustomRangeDirty(true);
                    setCustomEndText(e.target.value);
                  }}
                  placeholder="1:14"
                  className="w-16 rounded border border-[#2A3340] bg-[#0B0D10] px-2 py-1 font-mono text-[11px] text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none disabled:opacity-50"
                />
              </div>
            )}
          </div>
          <p className="font-mono text-[10px] text-[#6C7684] tabular-nums">
            Selected: {formatExportClock(resolvedRange.startMs)}–{formatExportClock(resolvedRange.endMs)} (
            {(resolvedRange.durationMs / 1000).toFixed(1)}s)
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-medium text-[#CBD5E1]">Visual Mode:</span>
          <div
            role="radiogroup"
            aria-label="Export visual mode"
            className="inline-flex rounded-md border border-[#2A3340] bg-[#0B0D10] p-0.5"
          >
            <button
              type="button"
              role="radio"
              aria-checked={effectiveVisualMode === "pure-kinetic"}
              disabled={exporting}
              onClick={() => {
                setLocalVisualMode("pure-kinetic");
                onChangeVisualMode?.("pure-kinetic");
              }}
              className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 ${
                effectiveVisualMode === "pure-kinetic"
                  ? "bg-[#2D2414] text-[#FDE68A]"
                  : "text-[#9AA4B2] hover:text-[#EEF1F5]"
              }`}
            >
              Pure Kinetic
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={effectiveVisualMode === "broll-type"}
              disabled={exporting}
              onClick={() => {
                setLocalVisualMode("broll-type");
                onChangeVisualMode?.("broll-type");
              }}
              className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 ${
                effectiveVisualMode === "broll-type"
                  ? "bg-[#2D2414] text-[#FDE68A]"
                  : "text-[#9AA4B2] hover:text-[#EEF1F5]"
              }`}
            >
              B-Roll + Type
            </button>
          </div>
        </div>

        {effectiveVisualMode !== "pure-kinetic" && (
          <label className="flex cursor-pointer items-center gap-2 text-[11px] text-[#CBD5E1]">
            <input
              type="checkbox"
              checked={showTitleHud}
              disabled={exporting}
              onChange={(e) => setShowTitleHud(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-[#2A3340] bg-[#0B0D10] accent-[#E5A93C]"
            />
            <span>Show title HUD overlay</span>
          </label>
        )}
      </div>

      {/* Live Progress */}
      {exporting && progress && (
        <div className="space-y-1.5 rounded-md border border-[#2A3340] bg-[#0B0D10] p-3">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium text-[#EEF1F5]">
              {progress.phase === "preparing"
                ? "Preparing canvas & audio…"
                : progress.phase === "finalizing"
                  ? "Finalizing video container…"
                  : "Rendering & encoding…"}
            </span>
            <span className="font-mono text-[#E5A93C] tabular-nums">
              {formatExportClock(progress.elapsedMs)} / {formatExportClock(progress.totalMs)} · {pct}%
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-[#1E242D]">
            <div
              className="h-full rounded-full bg-[#E5A93C] transition-[width] duration-100"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      )}

      {/* Error banner */}
      {error && (
        <div
          role="alert"
          className="rounded-md border border-[#5B2929] bg-[#1E1212] px-3 py-2 text-xs text-[#FCA5A5]"
        >
          {error}
        </div>
      )}

      {/* Visible audio decoding / resume warning */}
      {result?.audioWarning && !exporting && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-[#5B451F] bg-[#1E180F] px-3 py-2 text-xs text-[#FCD34D]"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{result.audioWarning}</span>
        </div>
      )}

      {/* Completed download link */}
      {result && !exporting && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#1F4A3B] bg-[#101C18] px-3 py-2 text-xs text-[#86EFAC]"
        >
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            Exported <strong className="font-mono">{result.fileName}</strong> (
            {(result.blob.size / 1_048_576).toFixed(2)} MB · {result.hasAudio ? "with audio" : "silent"})
          </span>
          <div className="flex items-center gap-2">
            <a
              href={result.objectUrl}
              download={result.fileName}
              className="inline-flex items-center gap-1 rounded border border-[#1F4A3B] bg-[#0B0D10] px-2.5 py-1 text-[11px] font-medium text-[#86EFAC] hover:border-[#34D399]"
            >
              <Download className="h-3 w-3" aria-hidden="true" />
              Download again
            </a>
            <button
              type="button"
              onClick={clearPreviousResult}
              aria-label="Dismiss download link"
              className="text-[11px] underline opacity-80 hover:opacity-100"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Action buttons */}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {exporting ? (
          <button
            type="button"
            onClick={handleCancel}
            className="rounded-md border border-[#5B2929] bg-[#1E1212] px-3 py-1.5 text-xs font-medium text-[#FCA5A5] hover:bg-[#2A1717]"
          >
            Cancel
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={handleDismissDrawer}
              className="rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-1.5 text-xs text-[#9AA4B2] hover:text-[#EEF1F5]"
            >
              Close
            </button>
            <button
              type="button"
              disabled={!detectedFormat.supported}
              onClick={() => void handleStartExport()}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#E5A93C] px-3.5 py-1.5 text-xs font-semibold text-[#0B0D10] hover:bg-[#F0B84E] disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Render &amp; Download {detectedFormat.supported ? detectedFormat.label : ""}
            </button>
          </>
        )}
      </div>
    </section>
  );
}
