import { useEffect, useMemo, useRef, useState } from "react";
import {
  Download,
  Film,
  Lock,
  Music,
  Paperclip,
  Pause,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Undo2,
  Unlock,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import type { AspectRatio } from "../../schemas/common.ts";
import type { PairedBundle, TemplateItem } from "../../schemas/template.ts";
import type { StockMediaAsset } from "../../schemas/media.ts";
import type { ResolvedAudioAsset } from "../../schemas/videoAnalysis.ts";
import type {
  SessionRawMediaItem,
  TimelineClip,
  TimelinePatch,
  TimelineState,
  VisualMode,
} from "../../schemas/timeline.ts";
import {
  bundleToTimelinePatch,
  createAddTemplatePatch,
  createDefaultTimelineState,
} from "../../core/patchEngine.ts";
import { findTriggeredSfxClips } from "../../core/sfxAudioMath.ts";
import { sfxEngine } from "../../audio/sfxEngine.ts";
import { getCategoryLabel } from "../../core/templateExtractor.ts";
import { TimelinePreview } from "./TimelinePreview.tsx";
import type { PreviewBackdropMeta, SessionBgMedia } from "./TimelinePreview.tsx";
import { ClipInspector } from "./ClipInspector.tsx";
import { ChatAutoEditor } from "./ChatAutoEditor.tsx";
import { ExportVideoDrawer } from "./ExportVideoDrawer.tsx";
import { MediaSearchDrawer } from "./MediaSearchDrawer.tsx";
import { TimelineToolsPanel } from "./TimelineToolsPanel.tsx";
import { runTimelineQc } from "../../core/timelineQc.ts";
import type { RetentionCsvResult } from "../../core/retentionCsv.ts";

export interface SessionSongAsset {
  fileName: string;
  objectUrl: string;
}

interface TimelineEditorViewProps {
  geminiConfigured: boolean;
  timeline: TimelineState;
  templates: TemplateItem[];
  bundles: PairedBundle[];
  canUndo: boolean;
  canRedo: boolean;
  sessionSong?: SessionSongAsset | null;
  songMuted?: boolean;
  backdropMeta?: PreviewBackdropMeta | null;
  bgMedia?: SessionBgMedia | null;
  rawMediaRegistry?: Record<string, SessionRawMediaItem>;
  defaultAspectRatio?: AspectRatio;
  onAttachSongFile?: (file: File) => void;
  onClearSong?: () => void;
  onToggleSongMute?: () => void;
  onAttachBgMedia?: (file: File) => void;
  onClearBgMedia?: () => void;
  onSetRemoteBgMedia?: (asset: StockMediaAsset) => void;
  onSetClipStockMedia?: (clipId: string, asset: StockMediaAsset) => void;
  onApplyAutoFillStockMedia?: (assignments: Array<{ clipId: string; asset: StockMediaAsset }>) => void;
  onAddStockVideoClip?: (asset: StockMediaAsset, startMs: number) => void;
  onApplyPatch: (
    patch: TimelinePatch,
    options?: { approvalGranted?: boolean; allowLockedOverride?: boolean }
  ) => { ok: boolean; error?: string };
  onUndo: () => void;
  onRedo: () => void;
  onToggleTrackLock: (trackId: string) => void;
  onToggleTrackMute: (trackId: string) => void;
  onUnlockClipField: (clipId: string, field: string) => void;
  onSetClipAudio: (clipId: string, asset: ResolvedAudioAsset | null) => void;
  onToggleClipMute: (clipId: string) => void;
  onSetVisualMode?: (mode: VisualMode) => void;
  onResetTimeline: (nextState: TimelineState) => void;
}

interface DragSession {
  mode: "move" | "trim-left" | "trim-right";
  clipId: string;
  trackId: string;
  initialX: number;
  origStartMs: number;
  origEndMs: number;
  laneWidthPx: number;
}

function formatClock(ms: number): string {
  const totalSec = Math.max(0, ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = (totalSec % 60).toFixed(1).padStart(4, "0");
  return `${String(mins).padStart(2, "0")}:${secs}`;
}

export function TimelineEditorView({
  geminiConfigured,
  timeline,
  templates,
  bundles,
  canUndo,
  canRedo,
  sessionSong = null,
  songMuted = false,
  backdropMeta = null,
  bgMedia = null,
  rawMediaRegistry,
  defaultAspectRatio = "9:16",
  onAttachSongFile,
  onClearSong,
  onToggleSongMute,
  onAttachBgMedia,
  onClearBgMedia,
  onSetRemoteBgMedia,
  onSetClipStockMedia,
  onApplyAutoFillStockMedia,
  onAddStockVideoClip,
  onApplyPatch,
  onUndo,
  onRedo,
  onToggleTrackLock,
  onToggleTrackMute,
  onUnlockClipField,
  onSetClipAudio,
  onToggleClipMute,
  onSetVisualMode,
  onResetTimeline,
}: TimelineEditorViewProps) {
  const activeVisualMode: VisualMode = timeline.visualMode ?? "broll-type";
  const [playheadMs, setPlayheadMs] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>(defaultAspectRatio);

  useEffect(() => {
    setAspectRatio(defaultAspectRatio);
  }, [defaultAspectRatio]);

  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [rightTab, setRightTab] = useState<"inspector" | "chat" | "qc">("chat");
  const [retentionResult, setRetentionResult] = useState<RetentionCsvResult | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [libraryFilter, setLibraryFilter] = useState<string>("all");
  const [libraryQuery, setLibraryQuery] = useState("");
  const [libraryVisibleCount, setLibraryVisibleCount] = useState(36);
  const [showExportDrawer, setShowExportDrawer] = useState(false);
  const [showMediaDrawer, setShowMediaDrawer] = useState(false);

  const qcBadgeCount = useMemo(
    () => runTimelineQc(timeline, rawMediaRegistry).summary.total,
    [timeline, rawMediaRegistry]
  );

  const [dragPreview, setDragPreview] = useState<{ clipId: string; startMs: number; endMs: number } | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  const lastFrameRef = useRef<number | null>(null);
  const playheadRef = useRef(0);
  const timelineRef = useRef(timeline);
  const justStartedRef = useRef(false);
  const triggeredThisRunRef = useRef<Set<string>>(new Set());
  const songAudioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    timelineRef.current = timeline;
  }, [timeline]);

  // Keep <audio> mute state synced cleanly
  useEffect(() => {
    const audio = songAudioRef.current;
    if (!audio) return;
    audio.muted = Boolean(songMuted);
  }, [songMuted, sessionSong?.objectUrl]);

  // Stop audio & SFX on unmount
  useEffect(() => {
    const audio = songAudioRef.current;
    return () => {
      sfxEngine.stopAll();
      if (audio) {
        audio.pause();
      }
    };
  }, []);

  // Reset playhead if song URL is removed while playing
  useEffect(() => {
    if (!sessionSong && songAudioRef.current) {
      songAudioRef.current.pause();
    }
  }, [sessionSong]);

  // Smooth playback loop with synchronized session song audio + once-per-crossing SFX triggers
  useEffect(() => {
    const audio = songAudioRef.current;

    if (!playing) {
      lastFrameRef.current = null;
      sfxEngine.stopAll();
      if (audio) audio.pause();
      return;
    }

    const audioOffsetMs = Math.max(0, Math.round(timelineRef.current.audioOffsetMs ?? 0));

    if (audio && sessionSong?.objectUrl) {
      const targetSec = Math.max(0, (audioOffsetMs + playheadRef.current) / 1000);
      if (Math.abs(audio.currentTime - targetSec) > 0.08) {
        try {
          audio.currentTime = targetSec;
        } catch {
          // Ignore seek before metadata ready
        }
      }
      audio.muted = Boolean(songMuted);
      void audio.play().catch(() => {
        // Autoplay restriction fallback: visual playback continues cleanly
      });
    }

    let rafId = 0;
    const step = (ts: number) => {
      if (lastFrameRef.current === null) lastFrameRef.current = ts;
      const dt = Math.min(250, Math.max(0, ts - lastFrameRef.current));
      lastFrameRef.current = ts;

      const prevMs = playheadRef.current;
      const activeAudio = songAudioRef.current;
      const offsetMs = Math.max(0, Math.round(timelineRef.current.audioOffsetMs ?? 0));
      const useAudioClock = Boolean(
        activeAudio &&
          sessionSong?.objectUrl &&
          !activeAudio.paused &&
          !activeAudio.ended &&
          activeAudio.readyState >= 2
      );
      const nextRaw = useAudioClock
        ? Math.max(0, activeAudio!.currentTime * 1000 - offsetMs)
        : prevMs + dt;
      const dur = timelineRef.current.durationMs;
      const includeAtStart = justStartedRef.current;
      justStartedRef.current = false;

      if (nextRaw >= dur || activeAudio?.ended) {
        sfxEngine.stopAll();
        if (activeAudio) {
          activeAudio.pause();
          try {
            activeAudio.currentTime = offsetMs / 1000;
          } catch {
            // Ignore seek errors
          }
        }
        triggeredThisRunRef.current.clear();
        playheadRef.current = 0;
        setPlayheadMs(0);
        setPlaying(false);
        return;
      }

      // Trigger any non-muted SFX clips crossed during this forward step (at most once per run)
      const activeSfxClips = timelineRef.current.tracks
        .filter((t) => !t.muted && (t.id === "trk_sfx" || t.kind === "sfx" || t.kind === "audio"))
        .flatMap((t) => t.clips);

      const triggered = findTriggeredSfxClips(activeSfxClips, prevMs, nextRaw, includeAtStart);
      for (const clip of triggered) {
        if (triggeredThisRunRef.current.has(clip.id)) continue;
        triggeredThisRunRef.current.add(clip.id);
        void sfxEngine.playSfxClip(clip);
      }

      playheadRef.current = nextRaw;
      setPlayheadMs(nextRaw);
      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(rafId);
      sfxEngine.stopAll();
      if (audio) audio.pause();
    };
  }, [playing, sessionSong?.objectUrl, songMuted]);

  // Global drag listeners for smooth clip move & trim
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const sess = dragRef.current;
      if (!sess || sess.laneWidthPx <= 0) return;
      const dx = e.clientX - sess.initialX;
      const dtMs = Math.round((dx / sess.laneWidthPx) * timeline.durationMs);

      if (sess.mode === "move") {
        const dur = sess.origEndMs - sess.origStartMs;
        const startMs = Math.max(0, Math.min(timeline.durationMs - dur, sess.origStartMs + dtMs));
        setDragPreview({ clipId: sess.clipId, startMs, endMs: startMs + dur });
      } else if (sess.mode === "trim-left") {
        const startMs = Math.max(0, Math.min(sess.origEndMs - 150, sess.origStartMs + dtMs));
        setDragPreview({ clipId: sess.clipId, startMs, endMs: sess.origEndMs });
      } else {
        const endMs = Math.max(sess.origStartMs + 150, Math.min(timeline.durationMs, sess.origEndMs + dtMs));
        setDragPreview({ clipId: sess.clipId, startMs: sess.origStartMs, endMs });
      }
    };

    const onPointerUp = () => {
      const sess = dragRef.current;
      if (!sess) return;
      dragRef.current = null;
      setDragPreview((current) => {
        if (
          current &&
          (current.startMs !== sess.origStartMs || current.endMs !== sess.origEndMs)
        ) {
          const opType = sess.mode === "move" ? "move_clip" : "trim_clip";
          const res = onApplyPatch({
            patchId: `patch_drag_${Date.now()}`,
            schemaVersion: "2.0.0",
            baseRevision: timeline.revision,
            source: "manual",
            summary: `${opType === "move_clip" ? "Move" : "Trim"} clip`,
            destructive: false,
            requiresApproval: false,
            approvalReasons: [],
            affectedTrackIds: [sess.trackId],
            affectedClipIds: [sess.clipId],
            operations: [
              {
                opId: `op_drag_${Date.now()}`,
                type: opType,
                targetClipId: sess.clipId,
                startMs: current.startMs,
                endMs: current.endMs,
                isDestructive: false,
              },
            ],
            createdAt: new Date().toISOString(),
          });
          if (!res.ok && res.error) setFeedback({ kind: "error", text: res.error });
        }
        return null;
      });
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
    };
  }, [onApplyPatch, timeline.durationMs, timeline.revision]);

  const selectedClip: TimelineClip | null = useMemo(() => {
    if (!selectedClipId) return null;
    for (const track of timeline.tracks) {
      const hit = track.clips.find((c) => c.id === selectedClipId);
      if (hit) return hit;
    }
    return null;
  }, [timeline, selectedClipId]);

  const filteredTemplates = useMemo(() => {
    const q = libraryQuery.trim().toLowerCase();
    return templates.filter((t) => {
      if (libraryFilter !== "all" && t.category !== libraryFilter) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.moodTags.some((m) => m.toLowerCase().includes(q)) ||
        t.tags.some((tag) => tag.toLowerCase().includes(q))
      );
    });
  }, [templates, libraryFilter, libraryQuery]);

  const visibleLibraryTemplates = useMemo(
    () => filteredTemplates.slice(0, libraryVisibleCount),
    [filteredTemplates, libraryVisibleCount]
  );

  const handleLoadBundle = (bundleId: string) => {
    const bundle = bundles.find((b) => b.id === bundleId);
    if (!bundle) return;
    const patch = bundleToTimelinePatch(timeline, bundle, templates);
    const res = onApplyPatch(patch);
    if (res.ok) {
      setFeedback({ kind: "ok", text: `Loaded bundle "${bundle.name}" onto timeline.` });
    } else if (res.error) {
      setFeedback({ kind: "error", text: res.error });
    }
  };

  const handleAddTemplate = (tpl: TemplateItem) => {
    const patch = createAddTemplatePatch(timeline, tpl, playheadMs);
    const res = onApplyPatch(patch);
    if (res.ok) {
      const createdId = patch.operations[0]?.outputClipIds?.[0];
      if (createdId) setSelectedClipId(createdId);
      setRightTab("inspector");
      setFeedback({ kind: "ok", text: `Added "${tpl.name}" at ${formatClock(playheadMs)}.` });
    } else if (res.error) {
      setFeedback({ kind: "error", text: res.error });
    }
  };

  const beginDrag = (
    e: React.PointerEvent,
    mode: DragSession["mode"],
    clip: TimelineClip,
    laneEl: HTMLElement | null
  ) => {
    e.stopPropagation();
    setSelectedClipId(clip.id);
    setRightTab("inspector");
    if (!laneEl) return;
    dragRef.current = {
      mode,
      clipId: clip.id,
      trackId: clip.trackId,
      initialX: e.clientX,
      origStartMs: clip.startMs,
      origEndMs: clip.endMs,
      laneWidthPx: laneEl.getBoundingClientRect().width,
    };
  };

  const handleRulerClick = (e: React.MouseEvent<HTMLDivElement>) => {
    sfxEngine.stopAll();
    triggeredThisRunRef.current.clear();
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const nextMs = Math.round(ratio * timeline.durationMs);
    if (songAudioRef.current) {
      const offsetMs = Math.max(0, Math.round(timelineRef.current.audioOffsetMs ?? 0));
      try {
        songAudioRef.current.currentTime = (offsetMs + nextMs) / 1000;
      } catch {
        // Ignore seek errors
      }
    }
    playheadRef.current = nextMs;
    setPlayheadMs(nextMs);
  };

  const clipColorForTrack = (trackId: string): string => {
    switch (trackId) {
      case "trk_video":
        return "bg-[#1F2C3D] border-[#354B66]";
      case "trk_text":
        return "bg-[#3A2E16] border-[#E5A93C]/70";
      case "trk_fx":
        return "bg-[#1D2F2A] border-[#34D399]/50";
      case "trk_transition":
        return "bg-[#2C2338] border-[#9B87F5]/50";
      case "trk_motion":
        return "bg-[#2E251F] border-[#E59A63]/55";
      default:
        return "bg-[#1F2630] border-[#4B5B70]";
    }
  };

  const ticks = useMemo(() => {
    const count = 6;
    return Array.from({ length: count + 1 }, (_, i) => Math.round((timeline.durationMs / count) * i));
  }, [timeline.durationMs]);

  return (
    <div className="space-y-5">
      {/* Header toolbar */}
      <div className="flex flex-col justify-between gap-4 border-b border-[#242B35] pb-4 lg:flex-row lg:items-center">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#EEF1F5]">Timeline Editor</h1>
          <p className="mt-1 text-xs text-[#9AA4B2] tabular-nums">
            Revision {timeline.revision} · {formatClock(timeline.durationMs)} duration · Manual edits auto-lock fields
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {bundles.length > 0 && (
            <select
              defaultValue=""
              aria-label="Load bundle onto timeline"
              onChange={(e) => {
                if (e.target.value) {
                  handleLoadBundle(e.target.value);
                  e.target.value = "";
                }
              }}
              className="rounded-md border border-[#2A3340] bg-[#12161B] px-3 py-1.5 text-xs text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none"
            >
              <option value="">Load bundle…</option>
              {bundles.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.compatibilityScore}/100)
                </option>
              ))}
            </select>
          )}

          <div
            role="radiogroup"
            aria-label="Timeline visual mode"
            className="inline-flex rounded-md border border-[#2A3340] bg-[#12161B] p-0.5"
          >
            <button
              type="button"
              role="radio"
              aria-checked={activeVisualMode === "pure-kinetic"}
              onClick={() => onSetVisualMode?.("pure-kinetic")}
              className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${
                activeVisualMode === "pure-kinetic"
                  ? "bg-[#2D2414] text-[#FDE68A]"
                  : "text-[#9AA4B2] hover:text-[#EEF1F5]"
              }`}
            >
              Pure Kinetic
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={activeVisualMode === "broll-type"}
              onClick={() => onSetVisualMode?.("broll-type")}
              className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${
                activeVisualMode === "broll-type"
                  ? "bg-[#2D2414] text-[#FDE68A]"
                  : "text-[#9AA4B2] hover:text-[#EEF1F5]"
              }`}
            >
              B-Roll + Type
            </button>
          </div>

          <select
            value={aspectRatio}
            aria-label="Preview aspect ratio"
            onChange={(e) => setAspectRatio(e.target.value as AspectRatio)}
            className="rounded-md border border-[#2A3340] bg-[#12161B] px-2.5 py-1.5 font-mono text-xs text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none"
          >
            <option value="9:16">9:16</option>
            <option value="16:9">16:9</option>
            <option value="4:5">4:5</option>
            <option value="1:1">1:1</option>
          </select>

          <button
            type="button"
            disabled={!canUndo}
            onClick={onUndo}
            aria-label="Undo last patch"
            title="Undo"
            className="inline-flex items-center gap-1 rounded-md border border-[#2A3340] bg-[#12161B] px-2.5 py-1.5 text-xs text-[#EEF1F5] hover:bg-[#181D24] disabled:opacity-35"
          >
            <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
            Undo
          </button>
          <button
            type="button"
            disabled={!canRedo}
            onClick={onRedo}
            aria-label="Redo patch"
            title="Redo"
            className="inline-flex items-center gap-1 rounded-md border border-[#2A3340] bg-[#12161B] px-2.5 py-1.5 text-xs text-[#EEF1F5] hover:bg-[#181D24] disabled:opacity-35"
          >
            <Redo2 className="h-3.5 w-3.5" aria-hidden="true" />
            Redo
          </button>
          <button
            type="button"
            onClick={() => {
              setShowMediaDrawer((v) => !v);
              setShowExportDrawer(false);
            }}
            aria-expanded={showMediaDrawer}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
              showMediaDrawer
                ? "border-[#E5A93C] bg-[#2D2414] text-[#FDE68A]"
                : "border-[#2A3340] bg-[#12161B] text-[#EEF1F5] hover:border-[#E5A93C]/70"
            }`}
          >
            <Film className="h-3.5 w-3.5 text-[#E5A93C]" aria-hidden="true" />
            Find B-Roll
          </button>
          <button
            type="button"
            onClick={() => {
              setShowExportDrawer((v) => !v);
              setShowMediaDrawer(false);
            }}
            aria-expanded={showExportDrawer}
            className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors ${
              showExportDrawer
                ? "border-[#E5A93C] bg-[#2D2414] text-[#FDE68A]"
                : "border-[#E5A93C]/70 bg-[#E5A93C] text-[#0B0D10] hover:bg-[#F0B84E]"
            }`}
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            Export Video
          </button>
          <button
            type="button"
            onClick={() => {
              sfxEngine.stopAll();
              triggeredThisRunRef.current.clear();
              setPlaying(false);
              onResetTimeline(createDefaultTimelineState(15_000));
              setSelectedClipId(null);
              playheadRef.current = 0;
              setPlayheadMs(0);
              setFeedback({ kind: "ok", text: "Timeline cleared." });
            }}
            aria-label="Clear timeline"
            title="Clear timeline"
            className="rounded-md border border-[#2A3340] bg-[#12161B] p-1.5 text-[#9AA4B2] hover:bg-[#181D24] hover:text-[#EEF1F5]"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {feedback && (
        <div
          role={feedback.kind === "error" ? "alert" : "status"}
          className={`flex items-center justify-between rounded-md border px-3.5 py-2 text-xs ${
            feedback.kind === "error"
              ? "border-[#5B2929] bg-[#1E1212] text-[#FCA5A5]"
              : "border-[#1F4A3B] bg-[#101C18] text-[#86EFAC]"
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="ml-4 underline opacity-80 hover:opacity-100"
          >
            Dismiss
          </button>
        </div>
      )}

      {showMediaDrawer && (
        <MediaSearchDrawer
          timeline={timeline}
          aspectRatio={aspectRatio}
          selectedClip={selectedClip}
          playheadMs={playheadMs}
          moodTags={backdropMeta?.moodTags ?? []}
          onClose={() => setShowMediaDrawer(false)}
          onAttachClipMedia={(clipId, asset) => {
            onSetClipStockMedia?.(clipId, asset);
            setFeedback({
              kind: "ok",
              text: `Attached ${asset.provider} ${asset.type} "${asset.title}" to timeline.`,
            });
          }}
          onAddNewClipMedia={(asset, startMs) => {
            onAddStockVideoClip?.(asset, startMs);
            setFeedback({
              kind: "ok",
              text: `Added ${asset.provider} ${asset.type} "${asset.title}" onto Video track.`,
            });
          }}
          onApplyAutoFill={(assignments) => {
            onApplyAutoFillStockMedia?.(assignments);
            setFeedback({
              kind: "ok",
              text: `Auto-filled ${assignments.length} B-roll cut(s) onto Video track.`,
            });
          }}
          onSetBackgroundMedia={(asset) => {
            onSetRemoteBgMedia?.(asset);
            setFeedback({
              kind: "ok",
              text: `Set "${asset.title}" (${asset.provider}) as background.`,
            });
          }}
        />
      )}

      {showExportDrawer && (
        <ExportVideoDrawer
          timeline={timeline}
          templates={templates}
          visualMode={activeVisualMode}
          onChangeVisualMode={onSetVisualMode}
          sessionSong={sessionSong}
          songMuted={songMuted}
          backdropMeta={backdropMeta}
          bgMedia={bgMedia}
          rawMediaRegistry={rawMediaRegistry}
          defaultAspectRatio={aspectRatio}
          onClose={() => setShowExportDrawer(false)}
          onPausePreview={() => {
            sfxEngine.stopAll();
            songAudioRef.current?.pause();
            setPlaying(false);
          }}
        />
      )}

      {/* Main split: Preview + Timeline left, Chat/Inspector right */}
      <div className="grid gap-5 lg:grid-cols-[1fr_340px] items-start">
        <div className="space-y-4 min-w-0">
          {/* Hidden session-only song <audio> element */}
          {sessionSong?.objectUrl && (
            <audio ref={songAudioRef} src={sessionSong.objectUrl} preload="auto" />
          )}

          {/* Live procedural canvas / HTML5 previewer */}
          <TimelinePreview
            timeline={timeline}
            playheadMs={playheadMs}
            aspectRatio={aspectRatio}
            templates={templates}
            visualMode={activeVisualMode}
            playing={playing}
            backdropMeta={backdropMeta}
            bgMedia={bgMedia}
            rawMediaRegistry={rawMediaRegistry}
            onAttachBgMedia={onAttachBgMedia}
            onClearBgMedia={onClearBgMedia}
            onJumpToClip={(clipId, startMs) => {
              setSelectedClipId(clipId);
              setRightTab("inspector");
              playheadRef.current = startMs;
              setPlayheadMs(startMs);
            }}
          />

          {/* Transport bar */}
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[#242B35] bg-[#12161B] px-4 py-2.5">
            <button
              type="button"
              onClick={() => {
                if (playing) {
                  sfxEngine.stopAll();
                  songAudioRef.current?.pause();
                  setPlaying(false);
                } else {
                  void sfxEngine.unlockAudioContext();
                  triggeredThisRunRef.current.clear();
                  justStartedRef.current = true;
                  setPlaying(true);
                }
              }}
              aria-label={playing ? "Pause preview" : "Play preview"}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-[#E5A93C] text-[#0B0D10] hover:bg-[#F0B84E]"
            >
              {playing ? <Pause className="h-4 w-4" aria-hidden="true" /> : <Play className="h-4 w-4" aria-hidden="true" />}
            </button>
            <span className="shrink-0 font-mono text-xs text-[#EEF1F5] tabular-nums">
              {formatClock(playheadMs)} / {formatClock(timeline.durationMs)}
            </span>
            <input
              type="range"
              min={0}
              max={timeline.durationMs}
              step={50}
              value={playheadMs}
              aria-label="Timeline playhead"
              onChange={(e) => {
                sfxEngine.stopAll();
                triggeredThisRunRef.current.clear();
                setPlaying(false);
                const nextMs = Number(e.target.value);
                if (songAudioRef.current) {
                  const offsetMs = Math.max(0, Math.round(timelineRef.current.audioOffsetMs ?? 0));
                  songAudioRef.current.pause();
                  try {
                    songAudioRef.current.currentTime = (offsetMs + nextMs) / 1000;
                  } catch {
                    // Ignore seek errors
                  }
                }
                playheadRef.current = nextMs;
                setPlayheadMs(nextMs);
              }}
              className="min-w-[120px] flex-1 accent-[#E5A93C]"
            />

            {onAttachSongFile && (
              <div className="flex shrink-0 items-center gap-1.5">
                <input
                  id="timeline-song-input"
                  type="file"
                  accept=".mp3,.wav,.m4a,audio/mpeg,audio/wav,audio/mp4,audio/x-m4a"
                  className="sr-only"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) {
                      setPlaying(false);
                      onAttachSongFile(f);
                      setFeedback({ kind: "ok", text: `Attached song "${f.name}" for this session.` });
                    }
                    e.target.value = "";
                  }}
                />
                {sessionSong ? (
                  <>
                    <button
                      type="button"
                      onClick={onToggleSongMute}
                      aria-label={songMuted ? "Unmute song" : "Mute song"}
                      className={`rounded border p-1 ${
                        songMuted
                          ? "border-[#5B2929] bg-[#1E1212] text-[#F87171]"
                          : "border-[#2A3340] bg-[#0B0D10] text-[#34D399]"
                      }`}
                    >
                      {songMuted ? (
                        <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </button>
                    <label
                      htmlFor="timeline-song-input"
                      title={`Change song (${sessionSong.fileName})`}
                      className="inline-flex max-w-[160px] cursor-pointer items-center gap-1.5 rounded border border-[#2A3340] bg-[#0B0D10] px-2 py-1 text-[11px] text-[#CBD5E1] hover:border-[#E5A93C]"
                    >
                      <Music className="h-3 w-3 shrink-0 text-[#E5A93C]" aria-hidden="true" />
                      <span className="truncate">{sessionSong.fileName}</span>
                    </label>
                    {onClearSong && (
                      <button
                        type="button"
                        onClick={() => {
                          setPlaying(false);
                          onClearSong();
                        }}
                        aria-label="Detach song"
                        className="rounded border border-[#2A3340] bg-[#0B0D10] p-1 text-[#6C7684] hover:text-[#FCA5A5]"
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                      </button>
                    )}
                  </>
                ) : (
                  <label
                    htmlFor="timeline-song-input"
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded border border-[#2A3340] bg-[#0B0D10] px-2.5 py-1 text-[11px] font-medium text-[#CBD5E1] hover:border-[#E5A93C] hover:text-[#EEF1F5]"
                  >
                    <Music className="h-3 w-3 text-[#E5A93C]" aria-hidden="true" />
                    Attach / Change Song
                  </label>
                )}
              </div>
            )}
          </div>

          {/* Multi-track timeline lanes */}
          <div className="overflow-x-auto rounded-lg border border-[#242B35] bg-[#12161B]">
            <div className="min-w-[680px]">
              {/* Ruler row */}
              <div className="grid grid-cols-[184px_1fr] border-b border-[#242B35] bg-[#0E1217]">
                <div className="px-3 py-2 text-[11px] font-medium text-[#6C7684]">Tracks</div>
                <div
                  onClick={handleRulerClick}
                  className="relative h-8 cursor-pointer select-none border-l border-[#242B35]"
                >
                  {ticks.map((t, idx) => {
                    const leftPct = (t / Math.max(1, timeline.durationMs)) * 100;
                    const alignClass =
                      idx === 0
                        ? "translate-x-1"
                        : idx === ticks.length - 1
                          ? "-translate-x-[calc(100%+4px)]"
                          : "-translate-x-1/2";
                    return (
                      <span
                        key={t}
                        style={{ left: `${leftPct}%` }}
                        className={`absolute top-1.5 font-mono text-[10px] text-[#6C7684] tabular-nums ${alignClass}`}
                      >
                        {(t / 1000).toFixed(1)}s
                      </span>
                    );
                  })}
                  {retentionResult?.ok &&
                    retentionResult.dropOffs.map((drop) => {
                      const pct = Math.max(0, Math.min(100, (drop.startMs / Math.max(1, timeline.durationMs)) * 100));
                      return (
                        <button
                          key={drop.id}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            playheadRef.current = drop.startMs;
                            setPlayheadMs(drop.startMs);
                          }}
                          title={`Retention drop-off: ${drop.label}`}
                          aria-label={`Jump to retention drop-off ${drop.label}`}
                          style={{ left: `${pct}%` }}
                          className="absolute bottom-1 h-2 w-2 -translate-x-1/2 rounded-full bg-[#F87171] ring-1 ring-[#0B0D10] hover:scale-125"
                        />
                      );
                    })}
                  <div
                    style={{ left: `${(playheadMs / Math.max(1, timeline.durationMs)) * 100}%` }}
                    className="pointer-events-none absolute inset-y-0 w-px bg-[#E5A93C]"
                  />
                </div>
              </div>

              {/* Track rows */}
              {timeline.tracks.map((track) => {
                const laneRef = { current: null as HTMLDivElement | null };
                return (
                  <div
                    key={track.id}
                    className="grid grid-cols-[184px_1fr] border-b border-[#1E242D] last:border-b-0"
                  >
                    <div className="flex items-center justify-between gap-2 px-3 py-2.5 text-xs">
                      <span className="truncate font-medium text-[#CBD5E1]">{track.name}</span>
                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => onToggleTrackLock(track.id)}
                          aria-label={`${track.locked ? "Unlock" : "Lock"} track ${track.name}`}
                          className={`rounded p-1 ${
                            track.locked ? "text-[#E5A93C]" : "text-[#6C7684] hover:text-[#EEF1F5]"
                          }`}
                        >
                          {track.locked ? (
                            <Lock className="h-3 w-3" aria-hidden="true" />
                          ) : (
                            <Unlock className="h-3 w-3" aria-hidden="true" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => onToggleTrackMute(track.id)}
                          aria-label={`${track.muted ? "Unmute" : "Mute"} track ${track.name}`}
                          className={`rounded p-1 ${
                            track.muted ? "text-[#F87171]" : "text-[#6C7684] hover:text-[#EEF1F5]"
                          }`}
                        >
                          {track.muted ? (
                            <VolumeX className="h-3 w-3" aria-hidden="true" />
                          ) : (
                            <Volume2 className="h-3 w-3" aria-hidden="true" />
                          )}
                        </button>
                      </div>
                    </div>

                    <div
                      ref={(el) => {
                        laneRef.current = el;
                      }}
                      className={`relative h-12 border-l border-[#242B35] ${
                        track.muted ? "bg-[#0B0D10]/70 opacity-60" : "bg-[#0B0D10]"
                      }`}
                    >
                      {track.clips.map((clip) => {
                        const liveStart =
                          dragPreview?.clipId === clip.id ? dragPreview.startMs : clip.startMs;
                        const liveEnd =
                          dragPreview?.clipId === clip.id ? dragPreview.endMs : clip.endMs;
                        const leftPct = (liveStart / Math.max(1, timeline.durationMs)) * 100;
                        const widthPct = Math.max(
                          2.2,
                          ((liveEnd - liveStart) / Math.max(1, timeline.durationMs)) * 100
                        );
                        const isSelected = selectedClipId === clip.id;

                        return (
                          <div
                            key={clip.id}
                            onPointerDown={(e) => beginDrag(e, "move", clip, laneRef.current)}
                            role="button"
                            tabIndex={0}
                            aria-label={`Select clip ${clip.label}`}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                setSelectedClipId(clip.id);
                                setRightTab("inspector");
                              }
                            }}
                            style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                            className={`absolute top-1.5 bottom-1.5 flex cursor-grab items-center justify-between overflow-hidden rounded border px-1.5 text-[11px] text-[#EEF1F5] select-none active:cursor-grabbing ${clipColorForTrack(
                              track.id
                            )} ${isSelected ? "ring-1 ring-[#E5A93C]" : ""}`}
                          >
                            {/* Left trim handle */}
                            <div
                              onPointerDown={(e) => beginDrag(e, "trim-left", clip, laneRef.current)}
                              title="Trim start"
                              className="absolute inset-y-0 left-0 w-1.5 cursor-ew-resize hover:bg-[#E5A93C]/60"
                            />
                            <span className={`min-w-0 flex-1 truncate font-medium px-0.5 ${clip.params.muted ? "line-through opacity-60" : ""}`}>
                              {clip.label}
                            </span>
                            <div className="flex shrink-0 items-center gap-1 pr-0.5">
                              {track.id === "trk_sfx" && clip.params.muted && (
                                <VolumeX className="h-2.5 w-2.5 text-[#F87171]" aria-label="Muted" />
                              )}
                              {track.id === "trk_sfx" && !clip.params.muted && clip.resolvedAsset?.provider === "local" && (
                                widthPct >= 18 ? (
                                  <span
                                    title={`Local audio: ${clip.resolvedAsset.title}`}
                                    className="font-mono text-[9px] text-[#34D399]"
                                  >
                                    local
                                  </span>
                                ) : (
                                  <Paperclip
                                    className="h-2.5 w-2.5 text-[#34D399]"
                                    aria-label={`Local audio: ${clip.resolvedAsset.title}`}
                                  />
                                )
                              )}
                              {track.id === "trk_video" && Boolean(clip.params.stockMediaId) && (
                                <span
                                  title={`Stock ${String(clip.params.stockMediaType ?? "media")} (${String(clip.params.stockProvider ?? "")})`}
                                  className="h-1.5 w-1.5 rounded-full bg-[#34D399]"
                                />
                              )}
                              {clip.lockedFields.length > 0 && (
                                <Lock className="h-2.5 w-2.5 text-[#E5A93C]" aria-hidden="true" />
                              )}
                            </div>
                            {/* Right trim handle */}
                            <div
                              onPointerDown={(e) => beginDrag(e, "trim-right", clip, laneRef.current)}
                              title="Trim end"
                              className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize hover:bg-[#E5A93C]/60"
                            />
                          </div>
                        );
                      })}

                      {/* Playhead hairline */}
                      <div
                        style={{ left: `${(playheadMs / Math.max(1, timeline.durationMs)) * 100}%` }}
                        className="pointer-events-none absolute inset-y-0 w-px bg-[#E5A93C]/80"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Template library quick-add strip */}
          <div className="rounded-lg border border-[#242B35] bg-[#12161B] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#EEF1F5]">
                Vault Library <span className="ml-1 font-mono text-xs font-normal text-[#6C7684]">{filteredTemplates.length}</span>
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="search"
                  value={libraryQuery}
                  aria-label="Search library templates"
                  onChange={(e) => {
                    setLibraryQuery(e.target.value);
                    setLibraryVisibleCount(36);
                  }}
                  placeholder="Search templates…"
                  className="w-40 rounded border border-[#2A3340] bg-[#0B0D10] px-2.5 py-1 text-xs text-[#EEF1F5] placeholder:text-[#6C7684] focus:border-[#E5A93C] focus:outline-none"
                />
                <select
                  value={libraryFilter}
                  aria-label="Filter library category"
                  onChange={(e) => {
                    setLibraryFilter(e.target.value);
                    setLibraryVisibleCount(36);
                  }}
                  className="rounded border border-[#2A3340] bg-[#0B0D10] px-2.5 py-1 text-xs text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none"
                >
                  <option value="all">All categories</option>
                  <option value="typography">Typography</option>
                  <option value="filter">Filter &amp; Grade</option>
                  <option value="transition">Transition</option>
                  <option value="motion">Kinetic Motion</option>
                  <option value="layout">Grid Layout</option>
                  <option value="sfx_cue">SFX Cue</option>
                  <option value="atmosphere">Atmosphere</option>
                </select>
              </div>
            </div>

            {filteredTemplates.length === 0 ? (
              <p className="text-xs text-[#6C7684]">
                No templates match your filter. Try clearing the search or add templates in the Vault.
              </p>
            ) : (
              <div className="space-y-2.5">
                <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3 max-h-48 overflow-y-auto pr-1">
                  {visibleLibraryTemplates.map((tpl) => (
                    <div
                      key={tpl.id}
                      className="flex items-center justify-between gap-2 rounded border border-[#242B35] bg-[#0B0D10] px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium text-[#EEF1F5]">{tpl.name}</p>
                        <p className="text-[10px] text-[#6C7684] tabular-nums">
                          {getCategoryLabel(tpl.category)} · {(tpl.defaultDurationMs / 1000).toFixed(1)}s
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleAddTemplate(tpl)}
                        aria-label={`Add ${tpl.name} to timeline`}
                        className="inline-flex shrink-0 items-center gap-1 rounded border border-[#313A47] bg-[#181D24] px-2 py-1 text-[11px] font-medium text-[#EEF1F5] hover:border-[#E5A93C] hover:text-[#E5A93C]"
                      >
                        <Plus className="h-3 w-3" aria-hidden="true" />
                        Add
                      </button>
                    </div>
                  ))}
                </div>
                {filteredTemplates.length > visibleLibraryTemplates.length && (
                  <div className="flex items-center justify-between text-[11px] text-[#6C7684]">
                    <span className="font-mono tabular-nums">
                      Showing {visibleLibraryTemplates.length} of {filteredTemplates.length}
                    </span>
                    <button
                      type="button"
                      onClick={() => setLibraryVisibleCount((c) => c + 36)}
                      className="text-[#E5A93C] hover:text-[#F0B84E]"
                    >
                      Show more
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Right sidebar: Inspector, Chat Auto-Editor & QC / EDL */}
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-1 rounded-lg border border-[#242B35] bg-[#12161B] p-1">
            <button
              type="button"
              onClick={() => setRightTab("chat")}
              className={`rounded-md px-2 py-1.5 text-xs font-medium transition-colors ${
                rightTab === "chat" ? "bg-[#222934] text-[#EEF1F5]" : "text-[#9AA4B2] hover:text-[#EEF1F5]"
              }`}
            >
              Chat
            </button>
            <button
              type="button"
              onClick={() => setRightTab("inspector")}
              className={`rounded-md px-2 py-1.5 text-xs font-medium transition-colors ${
                rightTab === "inspector" ? "bg-[#222934] text-[#EEF1F5]" : "text-[#9AA4B2] hover:text-[#EEF1F5]"
              }`}
            >
              Inspector
            </button>
            <button
              type="button"
              onClick={() => setRightTab("qc")}
              className={`rounded-md px-2 py-1.5 text-xs font-medium transition-colors ${
                rightTab === "qc" ? "bg-[#222934] text-[#EEF1F5]" : "text-[#9AA4B2] hover:text-[#EEF1F5]"
              }`}
            >
              QC / EDL{qcBadgeCount > 0 ? ` (${qcBadgeCount})` : ""}
            </button>
          </div>

          {rightTab === "chat" ? (
            <ChatAutoEditor
              geminiConfigured={geminiConfigured}
              timeline={timeline}
              templates={templates}
              bundles={bundles}
              onApplyAiPatch={(patch, opts) => {
                const res = onApplyPatch(patch, {
                  approvalGranted: true,
                  allowLockedOverride: opts.allowLockedOverride,
                });
                if (res.ok) {
                  setFeedback({ kind: "ok", text: `Applied AI patch: "${patch.summary}".` });
                } else if (res.error) {
                  setFeedback({ kind: "error", text: res.error });
                }
              }}
            />
          ) : rightTab === "qc" ? (
            <TimelineToolsPanel
              timeline={timeline}
              rawMediaRegistry={rawMediaRegistry}
              retentionResult={retentionResult}
              onRetentionResult={setRetentionResult}
              onApplyPatch={onApplyPatch}
              onJumpToTime={(startMs, clipId) => {
                playheadRef.current = startMs;
                setPlayheadMs(startMs);
                if (clipId) {
                  setSelectedClipId(clipId);
                  setRightTab("inspector");
                }
              }}
            />
          ) : (
            <ClipInspector
              clip={selectedClip}
              revision={timeline.revision}
              durationMs={timeline.durationMs}
              playheadMs={playheadMs}
              onApplyManualPatch={(patch) => {
                const res = onApplyPatch(patch);
                if (res.ok) {
                  setFeedback({ kind: "ok", text: `Updated clip (manual fields locked).` });
                } else if (res.error) {
                  setFeedback({ kind: "error", text: res.error });
                }
              }}
              onUnlockClipField={onUnlockClipField}
              onSetClipAudio={onSetClipAudio}
              onToggleClipMute={onToggleClipMute}
            />
          )}
        </div>
      </div>
    </div>
  );
}
