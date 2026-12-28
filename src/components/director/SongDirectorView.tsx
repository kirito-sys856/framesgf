import { useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  Film,
  Image as ImageIcon,
  Loader2,
  Music,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X,
} from "lucide-react";
import { analyzeLocalAudioFile, cleanSongTitle, pickViralWindow } from "../../core/audioAnalyzer.ts";
import {
  BUILTIN_BUNDLES,
  mergeBundlesWithBuiltins,
  mergeTemplatesWithBuiltins,
} from "../../core/builtinBundles.ts";
import {
  buildBundleStyleDna,
  buildStarterTimelineFromPlan,
  findBestBundleMatches,
  formatDirectorSheetMarkdown,
  formatSongMs,
  makeDirectorPlanId,
} from "../../core/directorTools.ts";
import { buildRawAutoEditTimeline } from "../../core/rawAutoEdit.ts";
import { buildKineticTimeline } from "../../core/kineticEngine.ts";
import type { PreviewBackdropMeta } from "../timeline/TimelinePreview.tsx";
import { requestDirectorPlan } from "../../services/apiClient.ts";
import type { AnalyzeModelOption } from "../../services/apiClient.ts";
import type {
  AudioSongProfile,
  SavedDirectorPlan,
  SongSectionRole,
  TargetReelDuration,
  VibeOverride,
} from "../../schemas/director.ts";
import type { AspectRatio } from "../../schemas/common.ts";
import type { PairedBundle, TemplateItem } from "../../schemas/template.ts";
import type { SessionRawMediaItem, TimelineState, VisualMode } from "../../schemas/timeline.ts";

interface SongDirectorViewProps {
  geminiConfigured: boolean;
  userBundles?: PairedBundle[];
  userTemplates?: TemplateItem[];
  bundles: PairedBundle[];
  templates: TemplateItem[];
  timeline: TimelineState;
  savedPlans: SavedDirectorPlan[];
  rawMediaItems?: SessionRawMediaItem[];
  rawMediaWarnings?: string[];
  probingRawMedia?: boolean;
  maxRawFiles?: number;
  onAddRawMediaFiles?: (files: FileList | File[]) => Promise<void> | void;
  onRemoveRawMediaFile?: (id: string) => void;
  onClearRawMediaFiles?: () => void;
  onDismissRawMediaWarnings?: () => void;
  onSavePlan: (plan: SavedDirectorPlan) => void;
  onDeletePlan: (id: string) => void;
  onLoadTimelineState: (
    nextState: TimelineState,
    options?: { preserveSong?: boolean; pushUndo?: boolean }
  ) => void;
  onAttachSongFile: (file: File) => void;
  onSetBackdropMeta: (meta: PreviewBackdropMeta | null) => void;
  onSetAspectRatio?: (ratio: AspectRatio) => void;
  onOpenTimeline: () => void;
  onOpenVault: () => void;
}

const VIBE_OPTIONS: Array<{ value: VibeOverride; label: string }> = [
  { value: "auto", label: "Auto (Song Mood)" },
  { value: "dark/moody", label: "Dark / Moody" },
  { value: "high-energy", label: "High Energy" },
  { value: "warm/nostalgic", label: "Warm / Nostalgic" },
  { value: "clean/editorial", label: "Clean / Editorial" },
];

const TARGET_DURATION_OPTIONS: Array<{ value: TargetReelDuration; label: string }> = [
  { value: 15_000, label: "15s" },
  { value: 30_000, label: "30s" },
  { value: 45_000, label: "45s" },
  { value: "full", label: "Full" },
];

const ASPECT_RATIO_OPTIONS: AspectRatio[] = ["9:16", "4:5", "1:1", "16:9"];

const SECTION_STYLE: Record<SongSectionRole, { bar: string; badge: string; label: string }> = {
  intro: { bar: "bg-[#3B4A62]", badge: "border-[#3B4A62] bg-[#141A24] text-[#CBD5E1]", label: "INTRO" },
  verse: { bar: "bg-[#4F6D8A]", badge: "border-[#4F6D8A] bg-[#131E29] text-[#BAE6FD]", label: "VERSE" },
  build: { bar: "bg-[#D97706]", badge: "border-[#92400E] bg-[#21160A] text-[#FCD34D]", label: "BUILD" },
  drop: { bar: "bg-[#E5A93C]", badge: "border-[#E5A93C] bg-[#241B0B] text-[#FDE68A]", label: "DROP" },
  outro: { bar: "bg-[#475569]", badge: "border-[#475569] bg-[#151A22] text-[#94A3B8]", label: "OUTRO" },
};

function isAcceptedAudioFile(file: File): boolean {
  const lower = file.name.toLowerCase();
  return (
    file.type.startsWith("audio/") ||
    lower.endsWith(".mp3") ||
    lower.endsWith(".wav") ||
    lower.endsWith(".m4a")
  );
}

export function SongDirectorView({
  geminiConfigured,
  userBundles,
  userTemplates,
  bundles,
  templates,
  timeline,
  savedPlans,
  rawMediaItems = [],
  rawMediaWarnings = [],
  probingRawMedia = false,
  maxRawFiles = 20,
  onAddRawMediaFiles,
  onRemoveRawMediaFile,
  onClearRawMediaFiles,
  onDismissRawMediaWarnings,
  onSavePlan,
  onDeletePlan,
  onLoadTimelineState,
  onAttachSongFile,
  onSetBackdropMeta,
  onSetAspectRatio,
  onOpenTimeline,
  onOpenVault,
}: SongDirectorViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const rawFilesInputRef = useRef<HTMLInputElement | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [rawDragOver, setRawDragOver] = useState(false);
  const [analyzingAudio, setAnalyzingAudio] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [audioProfile, setAudioProfile] = useState<AudioSongProfile | null>(null);

  const [vibeOverride, setVibeOverride] = useState<VibeOverride>("auto");
  const [targetDuration, setTargetDuration] = useState<TargetReelDuration>(30_000);
  const [targetAspectRatio, setTargetAspectRatio] = useState<AspectRatio>("9:16");
  const [windowStartMs, setWindowStartMs] = useState(0);
  const [windowEndMs, setWindowEndMs] = useState(30_000);
  const [windowReason, setWindowReason] = useState("Strongest drop + peak beat density");
  const [windowManual, setWindowManual] = useState(false);

  const [selectedBundleId, setSelectedBundleId] = useState<string | null>(null);
  const [lyrics, setLyrics] = useState("");
  const [creativeNote, setCreativeNote] = useState("");
  const [includeOpeningTitle, setIncludeOpeningTitle] = useState(false);

  const [generating, setGenerating] = useState(false);
  const [selectedModel, setSelectedModel] = useState<AnalyzeModelOption>("gemini-3.5-flash-lite");
  const [planError, setPlanError] = useState<string | null>(null);
  const [activePlan, setActivePlan] = useState<SavedDirectorPlan | null>(null);

  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [renderMode, setRenderMode] = useState<VisualMode>(
    timeline.visualMode === "pure-kinetic" ? "pure-kinetic" : "broll-type"
  );
  const [confirmLoadOpen, setConfirmLoadOpen] = useState<false | "blueprint" | "raw" | "kinetic">(false);
  const [loadedNotice, setLoadedNotice] = useState<string | null>(null);

  const effectiveBundles = useMemo(() => mergeBundlesWithBuiltins(bundles), [bundles]);
  const effectiveTemplates = useMemo(() => mergeTemplatesWithBuiltins(templates), [templates]);
  const resolvedUserBundles = useMemo(
    () => userBundles ?? effectiveBundles.filter((b) => !b.isBuiltin),
    [userBundles, effectiveBundles]
  );
  const resolvedUserTemplates = useMemo(
    () => userTemplates ?? effectiveTemplates.filter((t) => !t.isBuiltin),
    [userTemplates, effectiveTemplates]
  );

  const cleanedTitle = useMemo(
    () => (audioProfile ? cleanSongTitle(audioProfile.fileName) : ""),
    [audioProfile]
  );

  const applyAutoWindow = (profile: AudioSongProfile, dur: TargetReelDuration) => {
    const requestedMs = dur === "full" ? profile.durationMs : dur;
    const picked = pickViralWindow(profile, requestedMs);
    setWindowStartMs(picked.startMs);
    setWindowEndMs(picked.endMs);
    setWindowReason(picked.reason);
    setWindowManual(false);
  };

  const handleSelectTargetDuration = (dur: TargetReelDuration) => {
    setTargetDuration(dur);
    if (audioProfile) {
      applyAutoWindow(audioProfile, dur);
    }
  };

  const bundleOptions = useMemo(() => {
    if (audioProfile) {
      return findBestBundleMatches(
        audioProfile,
        vibeOverride,
        effectiveBundles,
        effectiveTemplates,
        6
      );
    }
    return effectiveBundles.map((bundle) => ({
      bundle,
      matchScore: null as number | null,
      styleDna: buildBundleStyleDna(bundle, effectiveTemplates),
    }));
  }, [audioProfile, vibeOverride, effectiveBundles, effectiveTemplates]);

  const effectiveSelection =
    bundleOptions.find((m) => m.bundle.id === selectedBundleId) ??
    bundleOptions.find((m) => !m.bundle.isBuiltin) ??
    bundleOptions.find((m) => m.bundle.id === BUILTIN_BUNDLES[0].id) ??
    bundleOptions[0] ??
    null;

  const existingClipCount = useMemo(
    () => timeline.tracks.reduce((sum, t) => sum + t.clips.length, 0),
    [timeline.tracks]
  );
  const hasRawVideos = useMemo(
    () => rawMediaItems.some((item) => item.kind === "video"),
    [rawMediaItems]
  );
  const canAutoEditRaw = Boolean(audioProfile) || rawMediaItems.length > 0;

  const handleAudioFile = async (file: File | undefined) => {
    if (!file) return;
    if (!isAcceptedAudioFile(file)) {
      setAudioError("Select a local .mp3, .wav, or .m4a audio file.");
      return;
    }
    setAudioError(null);
    setPlanError(null);
    setLoadedNotice(null);
    setAnalyzingAudio(true);
    try {
      const profile = await analyzeLocalAudioFile(file);
      onAttachSongFile(file);
      setAudioProfile(profile);
      applyAutoWindow(profile, targetDuration);
      setSelectedBundleId(null);
    } catch (err: unknown) {
      setAudioError(err instanceof Error ? err.message : "Failed to analyze audio file.");
    } finally {
      setAnalyzingAudio(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleGenerate = async () => {
    if (!audioProfile || !effectiveSelection) return;
    setPlanError(null);
    setLoadedNotice(null);
    setGenerating(true);
    const resolvedTargetMs = targetDuration === "full" ? audioProfile.durationMs : targetDuration;
    const safeWinStart = Math.max(0, Math.min(audioProfile.durationMs - 1_000, Math.round(windowStartMs)));
    const safeWinEnd = Math.max(safeWinStart + 1_000, Math.min(audioProfile.durationMs, Math.round(windowEndMs)));
    const titleClean = cleanSongTitle(audioProfile.fileName);

    try {
      const blueprint = await requestDirectorPlan({
        audioProfile,
        bundleStyleDna: effectiveSelection.styleDna,
        vibeOverride,
        model: selectedModel,
        lyrics: lyrics.trim() || undefined,
        creativeNote: creativeNote.trim() || undefined,
        windowStartMs: safeWinStart,
        windowEndMs: safeWinEnd,
        targetDurationMs: resolvedTargetMs,
        cleanedTitle: titleClean,
        aspectRatio: targetAspectRatio,
      });
      const plan: SavedDirectorPlan = {
        id: makeDirectorPlanId(),
        createdAt: new Date().toISOString(),
        songTitle: titleClean,
        vibeOverride,
        bundleId: effectiveSelection.bundle.id,
        bundleName: effectiveSelection.bundle.name,
        targetAspectRatio,
        targetDurationMs: safeWinEnd - safeWinStart,
        windowStartMs: safeWinStart,
        windowEndMs: safeWinEnd,
        audioOffsetMs: safeWinStart,
        windowReason: windowManual ? "Custom window selected" : windowReason,
        audioProfile,
        blueprint,
      };
      setActivePlan(plan);
      onSavePlan(plan);
    } catch (err: unknown) {
      setPlanError(err instanceof Error ? err.message : "Failed to generate Director Blueprint.");
    } finally {
      setGenerating(false);
    }
  };

  const handleCopyMarkdown = async () => {
    if (!activePlan) return;
    setCopyError(null);
    const md = formatDirectorSheetMarkdown(activePlan);
    try {
      await navigator.clipboard.writeText(md);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
      setCopyError("Copy failed — select text manually");
    }
  };

  const handleDownloadMarkdown = () => {
    if (!activePlan) return;
    const md = formatDirectorSheetMarkdown(activePlan);
    const slug =
      activePlan.blueprint.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48) || "director-sheet";
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${slug}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const commitLoadToTimeline = () => {
    if (!activePlan) return;
    const bundle = effectiveBundles.find((b) => b.id === activePlan.bundleId);
    const dna = bundle ? buildBundleStyleDna(bundle, effectiveTemplates) : null;
    const nextState = buildStarterTimelineFromPlan(
      timeline,
      activePlan,
      bundle,
      effectiveTemplates
    );
    const fullDurationMs = Math.max(2_000, Math.round(activePlan.audioProfile.durationMs));
    const rawWinStart =
      typeof activePlan.windowStartMs === "number" && Number.isFinite(activePlan.windowStartMs)
        ? Math.round(activePlan.windowStartMs)
        : 0;
    const rawWinEnd =
      typeof activePlan.windowEndMs === "number" && Number.isFinite(activePlan.windowEndMs)
        ? Math.round(activePlan.windowEndMs)
        : fullDurationMs;
    const winStart = Math.max(0, Math.min(fullDurationMs - 1_000, rawWinStart));
    const winEnd = Math.max(winStart + 1_000, Math.min(fullDurationMs, rawWinEnd));
    const shiftedBeats = activePlan.audioProfile.beatMarkersMs
      .filter((b) => b >= winStart && b <= winEnd)
      .map((b) => Math.max(0, b - winStart));
    const videoCutCount =
      nextState.tracks.find((t) => t.id === "trk_video")?.clips.length ?? activePlan.blueprint.segments.length;

    onLoadTimelineState(nextState, { preserveSong: true });
    onSetAspectRatio?.(activePlan.targetAspectRatio ?? "9:16");
    onSetBackdropMeta({
      paletteHex: dna?.paletteHex ?? [],
      moodTags: dna?.moodTags ?? [],
      filterLabel: dna?.filterLabel ?? "",
      beatMarkersMs: shiftedBeats,
      trackTitle: activePlan.songTitle,
    });
    setConfirmLoadOpen(false);
    setLoadedNotice(
      `Loaded ${videoCutCount} beat-synced cuts (${formatSongMs(winEnd - winStart)} Reel from ${formatSongMs(winStart)}–${formatSongMs(winEnd)}) with synced chorus audio offset into Timeline.`
    );
  };

  const commitRawAutoEdit = () => {
    if (!canAutoEditRaw) return;
    const result = buildRawAutoEditTimeline({
      existingTimeline: timeline,
      audioProfile,
      rawFiles: rawMediaItems,
      userBundles: resolvedUserBundles,
      userTemplates: resolvedUserTemplates,
      vibeOverride,
      targetDuration,
      preferredBundleId: effectiveSelection?.bundle.id ?? null,
      lyricsText: lyrics,
      includeOpeningTitle,
      openingTitle: cleanedTitle || undefined,
      windowStartMs: audioProfile ? windowStartMs : undefined,
      windowEndMs: audioProfile ? windowEndMs : undefined,
    });

    onLoadTimelineState(result.timeline, { preserveSong: true, pushUndo: true });
    onSetAspectRatio?.(targetAspectRatio);
    onSetBackdropMeta({
      paletteHex: result.styleDna.paletteHex,
      moodTags: result.styleDna.moodTags,
      filterLabel: result.styleDna.filterLabel,
      beatMarkersMs: result.shiftedBeatsMs,
      trackTitle: audioProfile ? cleanedTitle : result.bundle.name,
    });
    setConfirmLoadOpen(false);
    const sourceDesc =
      rawMediaItems.length > 0
        ? `${rawMediaItems.length} raw file${rawMediaItems.length === 1 ? "" : "s"}`
        : "atmospheric backdrop";
    const audioDesc = audioProfile
      ? `synced to ${formatSongMs(result.windowStartMs)}–${formatSongMs(result.windowEndMs)}`
      : "no-song rhythm";
    setLoadedNotice(
      `Auto-edited ${result.videoCutCount} cuts (${formatSongMs(result.durationMs)}, ${audioDesc}) with "${result.bundle.name}" using ${sourceDesc}.`
    );
  };

  const commitKineticEdit = () => {
    if (!lyrics.trim()) return;
    const result = buildKineticTimeline({
      existingTimeline: timeline,
      audioProfile,
      rawLyrics: lyrics,
      userBundles: resolvedUserBundles,
      userTemplates: resolvedUserTemplates,
      vibeOverride,
      targetDuration,
      preferredBundleId: effectiveSelection?.bundle.id ?? null,
      windowStartMs: audioProfile ? windowStartMs : undefined,
      windowEndMs: audioProfile ? windowEndMs : undefined,
    });
    if (result.hits.length === 0) {
      setPlanError("Paste at least one real lyric line (brackets like [Chorus] are stripped automatically).");
      return;
    }

    setPlanError(null);
    onLoadTimelineState(result.timeline, { preserveSong: true, pushUndo: true });
    onSetAspectRatio?.(targetAspectRatio);
    onSetBackdropMeta({
      paletteHex: result.paletteHex,
      moodTags: result.moodTags,
      filterLabel: result.filterLabel,
      beatMarkersMs: result.shiftedBeatsMs,
      trackTitle: audioProfile ? cleanedTitle : result.bundle.name,
    });
    setConfirmLoadOpen(false);
    const audioDesc = audioProfile
      ? `synced to ${formatSongMs(result.windowStartMs)}–${formatSongMs(result.windowEndMs)}`
      : "beat-paced rhythm";
    setLoadedNotice(
      `Built Pure Kinetic edit: ${result.hits.length} typographic hit${result.hits.length === 1 ? "" : "s"} (${formatSongMs(result.durationMs)}, ${audioDesc}) with "${result.bundle.name}" · 0 stock photos · 0 API calls.`
    );
  };

  const handleRequestLoadTimeline = () => {
    if (!activePlan) return;
    if (existingClipCount > 0) {
      setConfirmLoadOpen("blueprint");
    } else {
      commitLoadToTimeline();
    }
  };

  const handleRequestRawAutoEdit = () => {
    if (!canAutoEditRaw) return;
    if (existingClipCount > 0) {
      setConfirmLoadOpen("raw");
    } else {
      commitRawAutoEdit();
    }
  };

  const handleRequestKineticEdit = () => {
    if (!lyrics.trim()) return;
    if (existingClipCount > 0) {
      setConfirmLoadOpen("kinetic");
    } else {
      commitKineticEdit();
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-[#242B35] pb-5 md:flex-row md:items-end">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-[#EEF1F5]">Song Director</h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[#9AA4B2]">
            Analyze a local track or drop raw clips purely in your browser (zero audio uploads), pair a Vault or Starter Style Pack, and build a beat-snapped Timeline or AI Director Blueprint.
          </p>
        </div>
        <div className="shrink-0 text-xs text-[#6C7684] tabular-nums">
          {savedPlans.length} saved plan{savedPlans.length === 1 ? "" : "s"} · {resolvedUserBundles.length} vault + {BUILTIN_BUNDLES.length} starter packs
        </div>
      </div>

      {/* Main 2-column studio grid */}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[0.95fr_1.05fr]">
        {/* Left: Local Audio + Style Match + Inputs */}
        <div className="min-w-0 space-y-5">
          {/* 1. Local Audio Dropzone */}
          <section className="space-y-4 rounded-lg border border-[#242B35] bg-[#12161B] p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#EEF1F5]">1. Local Song Analysis</h2>
              <span className="font-mono text-[10px] text-[#34D399]">0 API calls · Local only</span>
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                void handleAudioFile(e.dataTransfer.files?.[0]);
              }}
              className={`rounded-md border border-dashed p-5 text-center transition-colors ${
                dragOver
                  ? "border-[#E5A93C] bg-[#1A150D]"
                  : "border-[#313A47] bg-[#0B0D10] hover:border-[#4A5568]"
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".mp3,.wav,.m4a,audio/mpeg,audio/wav,audio/mp4,audio/x-m4a"
                className="sr-only"
                id="song-director-file"
                onChange={(e) => void handleAudioFile(e.target.files?.[0])}
              />
              <Music className="mx-auto h-6 w-6 text-[#E5A93C]" aria-hidden="true" />
              <p className="mt-2 text-xs text-[#EEF1F5]">
                Drop a local <span className="font-mono">.mp3</span>, <span className="font-mono">.wav</span>, or <span className="font-mono">.m4a</span> file
              </p>
              <p className="mt-1 text-[11px] text-[#6C7684]">
                Decoded with Web Audio API and immediately freed from memory — audio never leaves your browser.
              </p>
              <label
                htmlFor="song-director-file"
                className="mt-3 inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#313A47] bg-[#12161B] px-3 py-1.5 text-xs font-medium text-[#EEF1F5] hover:border-[#E5A93C]"
              >
                {analyzingAudio ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[#E5A93C]" aria-hidden="true" />
                    Analyzing track…
                  </>
                ) : (
                  <>
                    <Upload className="h-3.5 w-3.5 text-[#E5A93C]" aria-hidden="true" />
                    {audioProfile ? "Swap Song File" : "Choose Audio File"}
                  </>
                )}
              </label>
            </div>

            {audioError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-[#5B2929] bg-[#1E1212] px-3 py-2 text-xs text-[#FCA5A5]"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{audioError}</span>
              </div>
            )}

            {/* Energy Waveform Preview + Viral Reel Window Controls */}
            {audioProfile && (
              <div className="space-y-3 rounded-md border border-[#1E242D] bg-[#0B0D10] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-xs font-medium text-[#EEF1F5]">
                      {cleanedTitle}
                    </p>
                    <p className="font-mono text-[11px] text-[#6C7684] tabular-nums">
                      {formatSongMs(audioProfile.durationMs)} · {audioProfile.beatMarkersMs.length} beat peaks · {audioProfile.sections.length} sections
                    </p>
                  </div>
                  <div className="inline-flex shrink-0 items-center gap-1.5 rounded border border-[#4B381B] bg-[#1A150D] px-2.5 py-1 font-mono text-xs font-semibold text-[#F5D28B] tabular-nums">
                    {audioProfile.estimatedBpm} BPM
                    <span className="text-[10px] font-normal text-[#9AA4B2]">
                      {Math.round(audioProfile.bpmConfidence * 100)}%
                    </span>
                  </div>
                </div>

                {/* Section strip */}
                <div className="flex h-5 w-full overflow-hidden rounded border border-[#242B35]">
                  {audioProfile.sections.map((sec) => {
                    const widthPct = Math.max(
                      4,
                      ((sec.endMs - sec.startMs) / Math.max(1, audioProfile.durationMs)) * 100
                    );
                    const style = SECTION_STYLE[sec.role];
                    return (
                      <div
                        key={sec.id}
                        style={{ width: `${widthPct}%` }}
                        title={`${style.label} · ${formatSongMs(sec.startMs)}–${formatSongMs(sec.endMs)} · Energy ${Math.round(sec.avgEnergy * 100)}%`}
                        className={`flex items-center justify-center border-r border-[#0B0D10] text-[9px] font-semibold tracking-wider text-[#0B0D10] last:border-r-0 ${style.bar}`}
                      >
                        <span className="truncate px-1">{style.label}</span>
                      </div>
                    );
                  })}
                </div>

                {/* RMS Energy bars + beat ticks + viral window highlight */}
                <div className="relative h-20 w-full overflow-hidden rounded bg-[#0E1217] px-1 pt-2 pb-3">
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute top-0 bottom-0 z-10 border-x border-[#E5A93C] bg-[#E5A93C]/12"
                    style={{
                      left: `${Math.max(0, Math.min(100, (windowStartMs / Math.max(1, audioProfile.durationMs)) * 100))}%`,
                      width: `${Math.max(2, Math.min(100, ((windowEndMs - windowStartMs) / Math.max(1, audioProfile.durationMs)) * 100))}%`,
                    }}
                  />
                  <div className="flex h-full items-end gap-[2px]">
                    {audioProfile.energyBuckets.map((val, idx) => {
                      const tMs =
                        ((idx + 0.5) / Math.max(1, audioProfile.energyBuckets.length)) *
                        audioProfile.durationMs;
                      const inWindow = tMs >= windowStartMs && tMs <= windowEndMs;
                      const sec =
                        audioProfile.sections.find((s) => tMs >= s.startMs && tMs <= s.endMs) ??
                        audioProfile.sections[0];
                      const barClass = sec ? SECTION_STYLE[sec.role].bar : "bg-[#E5A93C]";
                      return (
                        <div
                          key={idx}
                          style={{ height: `${Math.max(8, Math.round(val * 100))}%` }}
                          className={`min-w-0 flex-1 rounded-t-sm transition-opacity ${barClass} ${
                            inWindow ? "opacity-95" : "opacity-30"
                          }`}
                          title={`${formatSongMs(tMs)} · Energy ${Math.round(val * 100)}%`}
                        />
                      );
                    })}
                  </div>
                  {/* Beat marker ticks */}
                  <div className="pointer-events-none absolute right-1 bottom-0.5 left-1 h-1.5">
                    {audioProfile.beatMarkersMs.map((ms) => (
                      <span
                        key={ms}
                        style={{
                          left: `${Math.max(0, Math.min(100, (ms / Math.max(1, audioProfile.durationMs)) * 100))}%`,
                        }}
                        className="absolute top-0 h-1.5 w-[1px] bg-[#EEF1F5]/50"
                      />
                    ))}
                  </div>
                </div>

                {/* Target Reel Duration Pills & Aspect Ratio */}
                <div className="space-y-2.5 border-t border-[#1E242D] pt-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div role="radiogroup" aria-label="Target Reel duration" className="flex items-center gap-1">
                      {TARGET_DURATION_OPTIONS.map((opt) => {
                        const active = targetDuration === opt.value;
                        return (
                          <button
                            key={String(opt.value)}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            onClick={() => handleSelectTargetDuration(opt.value)}
                            className={`rounded border px-2 py-1 font-mono text-[11px] font-medium transition-colors ${
                              active
                                ? "border-[#E5A93C] bg-[#1A150D] text-[#F5D28B]"
                                : "border-[#242B35] bg-[#12161B] text-[#9AA4B2] hover:text-[#EEF1F5]"
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>

                    <select
                      aria-label="Target aspect ratio"
                      value={targetAspectRatio}
                      onChange={(e) => setTargetAspectRatio(e.target.value as AspectRatio)}
                      className="rounded border border-[#242B35] bg-[#12161B] px-2 py-1 font-mono text-[11px] text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none"
                    >
                      {ASPECT_RATIO_OPTIONS.map((ar) => (
                        <option key={ar} value={ar}>
                          {ar}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Picked viral window summary */}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="font-mono text-[#F5D28B] tabular-nums">
                      {formatSongMs(windowStartMs)} – {formatSongMs(windowEndMs)}
                      <span className="ml-1.5 font-sans text-[#9AA4B2]">
                        · {windowManual ? "Custom window" : windowReason}
                      </span>
                    </span>
                    {windowManual && (
                      <button
                        type="button"
                        onClick={() => applyAutoWindow(audioProfile, targetDuration)}
                        className="text-[10px] font-medium text-[#E5A93C] underline hover:text-[#F5D28B]"
                      >
                        Auto-pick best
                      </button>
                    )}
                  </div>

                  {/* Simple Start / End adjust sliders */}
                  {audioProfile.durationMs > 2_000 && (
                    <div className="grid grid-cols-2 gap-3 pt-0.5 text-[10px] text-[#6C7684]">
                      <label className="space-y-1">
                        <span className="flex items-center justify-between font-mono tabular-nums">
                          <span>Start</span>
                          <span className="text-[#CBD5E1]">{formatSongMs(windowStartMs)}</span>
                        </span>
                        <input
                          type="range"
                          min={0}
                          max={Math.max(0, windowEndMs - 2_000)}
                          step={500}
                          value={windowStartMs}
                          onChange={(e) => {
                            const nextStart = Math.min(windowEndMs - 2_000, Math.max(0, Number(e.target.value)));
                            setWindowStartMs(nextStart);
                            setWindowManual(true);
                          }}
                          className="w-full accent-[#E5A93C]"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="flex items-center justify-between font-mono tabular-nums">
                          <span>End</span>
                          <span className="text-[#CBD5E1]">{formatSongMs(windowEndMs)}</span>
                        </span>
                        <input
                          type="range"
                          min={Math.min(audioProfile.durationMs, windowStartMs + 2_000)}
                          max={audioProfile.durationMs}
                          step={500}
                          value={windowEndMs}
                          onChange={(e) => {
                            const nextEnd = Math.max(
                              windowStartMs + 2_000,
                              Math.min(audioProfile.durationMs, Number(e.target.value))
                            );
                            setWindowEndMs(nextEnd);
                            setWindowManual(true);
                          }}
                          className="w-full accent-[#E5A93C]"
                        />
                      </label>
                    </div>
                  )}
                </div>
              </div>
            )}
            {/* Drop Raw Clips / Photos (optional multi-file local pool) */}
            <div className="space-y-2.5 border-t border-[#1E242D] pt-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#EEF1F5]">
                  Drop Raw Clips / Photos <span className="font-normal text-[#6C7684]">(optional)</span>
                </span>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[10px] text-[#9AA4B2] tabular-nums">
                    {rawMediaItems.length} / {maxRawFiles}
                  </span>
                  {rawMediaItems.length > 0 && onClearRawMediaFiles && (
                    <button
                      type="button"
                      onClick={onClearRawMediaFiles}
                      className="text-[11px] text-[#9AA4B2] hover:text-[#FCA5A5]"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setRawDragOver(true);
                }}
                onDragLeave={() => setRawDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setRawDragOver(false);
                  if (e.dataTransfer.files?.length && onAddRawMediaFiles) {
                    void onAddRawMediaFiles(e.dataTransfer.files);
                  }
                }}
                className={`rounded-md border border-dashed px-3.5 py-3 text-center transition-colors ${
                  rawDragOver
                    ? "border-[#E5A93C] bg-[#1A150D]"
                    : "border-[#313A47] bg-[#0B0D10] hover:border-[#4A5568]"
                }`}
              >
                <input
                  ref={rawFilesInputRef}
                  type="file"
                  multiple
                  accept="video/*,image/*,.mp4,.mov,.webm,.m4v,.jpg,.jpeg,.png,.webp,.gif"
                  className="sr-only"
                  id="song-director-raw-files"
                  onChange={(e) => {
                    if (e.target.files?.length && onAddRawMediaFiles) {
                      void onAddRawMediaFiles(e.target.files);
                    }
                    e.target.value = "";
                  }}
                />
                <p className="text-[11px] text-[#9AA4B2]">
                  Drop up to {maxRawFiles} local videos or photos — or{" "}
                  <label
                    htmlFor="song-director-raw-files"
                    className="cursor-pointer font-medium text-[#E5A93C] underline hover:text-[#F5D28B]"
                  >
                    {probingRawMedia ? "Probing clips…" : "browse files"}
                  </label>
                </p>
              </div>

              {rawMediaWarnings.length > 0 && (
                <div
                  role="alert"
                  className="flex items-start justify-between gap-2 rounded-md border border-[#4B381B] bg-[#1A150D] px-3 py-2 text-[11px] text-[#FCD34D]"
                >
                  <div className="space-y-0.5">
                    {rawMediaWarnings.map((w, idx) => (
                      <p key={idx}>{w}</p>
                    ))}
                  </div>
                  {onDismissRawMediaWarnings && (
                    <button
                      type="button"
                      onClick={onDismissRawMediaWarnings}
                      aria-label="Dismiss raw file warning"
                      className="shrink-0 text-[#FCD34D]/80 hover:text-[#FDE68A]"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              )}

              {rawMediaItems.length > 0 && (
                <div className="max-h-36 space-y-1 overflow-y-auto pr-0.5">
                  {rawMediaItems.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-2 rounded border border-[#1E242D] bg-[#0B0D10] px-2.5 py-1.5 text-[11px]"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        {item.kind === "video" ? (
                          <Film className="h-3 w-3 shrink-0 text-[#E5A93C]" aria-hidden="true" />
                        ) : (
                          <ImageIcon className="h-3 w-3 shrink-0 text-[#34D399]" aria-hidden="true" />
                        )}
                        <span className="truncate text-[#EEF1F5]">{item.name}</span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2 font-mono text-[10px] text-[#6C7684] tabular-nums">
                        <span>
                          {item.width}×{item.height}
                          {item.kind === "video" ? ` · ${(item.durationMs / 1000).toFixed(1)}s` : ""}
                        </span>
                        {onRemoveRawMediaFile && (
                          <button
                            type="button"
                            onClick={() => onRemoveRawMediaFile(item.id)}
                            aria-label={`Remove ${item.name}`}
                            className="text-[#6C7684] hover:text-[#FCA5A5]"
                          >
                            <X className="h-3 w-3" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {hasRawVideos && (
                <p className="text-[10px] text-[#6C7684]">
                  Raw video clips are muted automatically on preview &amp; export so beat cuts stay glitch-free.
                </p>
              )}
            </div>
          </section>

          {/* 2. Vibe Override & Style Bundle / Starter Pack Selector */}
          <section className="space-y-4 rounded-lg border border-[#242B35] bg-[#12161B] p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-[#EEF1F5]">2. Style Bundle</h2>
                {resolvedUserBundles.length === 0 && (
                  <button
                    type="button"
                    onClick={onOpenVault}
                    className="text-[11px] text-[#9AA4B2] underline hover:text-[#E5A93C]"
                  >
                    Vault empty · using Starter Packs
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                {!audioProfile && (
                  <select
                    aria-label="Target aspect ratio"
                    value={targetAspectRatio}
                    onChange={(e) => setTargetAspectRatio(e.target.value as AspectRatio)}
                    className="rounded-md border border-[#2A3340] bg-[#0B0D10] px-2 py-1 font-mono text-xs text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none"
                  >
                    {ASPECT_RATIO_OPTIONS.map((ar) => (
                      <option key={ar} value={ar}>
                        {ar}
                      </option>
                    ))}
                  </select>
                )}
                <label className="sr-only" htmlFor="director-vibe-select">
                  Vibe Override
                </label>
                <select
                  id="director-vibe-select"
                  value={vibeOverride}
                  onChange={(e) => setVibeOverride(e.target.value as VibeOverride)}
                  className="rounded-md border border-[#2A3340] bg-[#0B0D10] px-2.5 py-1 text-xs text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none"
                >
                  {VIBE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="max-h-72 space-y-2 overflow-y-auto pr-0.5">
              {bundleOptions.map((match) => {
                const selected = effectiveSelection?.bundle.id === match.bundle.id;
                return (
                  <button
                    key={match.bundle.id}
                    type="button"
                    onClick={() => setSelectedBundleId(match.bundle.id)}
                    className={`w-full rounded-md border p-3 text-left transition-colors ${
                      selected
                        ? "border-[#E5A93C] bg-[#1A150D]"
                        : "border-[#242B35] bg-[#0B0D10] hover:border-[#3A4352]"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-[#EEF1F5]">
                          {match.bundle.name}
                        </p>
                        <p className="mt-0.5 truncate text-[11px] text-[#9AA4B2]">
                          {match.styleDna.typographyStyle}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums">
                        {match.bundle.isBuiltin && (
                          <span className="text-[10px] text-[#9AA4B2]">Starter</span>
                        )}
                        {match.matchScore !== null && (
                          <span className="font-semibold text-[#34D399]">
                            {match.matchScore}% match
                          </span>
                        )}
                      </div>
                    </div>
                    {match.styleDna.paletteHex.length > 0 && (
                      <div className="mt-2 flex items-center gap-1.5">
                        {match.styleDna.paletteHex.slice(0, 5).map((hex) => (
                          <span
                            key={hex}
                            title={hex}
                            style={{ backgroundColor: hex }}
                            className="h-3.5 w-3.5 rounded-sm border border-white/15"
                          />
                        ))}
                        <span className="ml-1 font-mono text-[10px] text-[#6C7684]">
                          {match.styleDna.filterLabel}
                        </span>
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </section>

          {/* 3. Render Mode, Lyrics & Creative Note */}
          <section className="space-y-3 rounded-lg border border-[#242B35] bg-[#12161B] p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#EEF1F5]">3. Mode &amp; Lyrics</h2>
              <div
                role="radiogroup"
                aria-label="Visual render mode"
                className="inline-flex rounded-md border border-[#242B35] bg-[#0B0D10] p-0.5"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={renderMode === "pure-kinetic"}
                  onClick={() => setRenderMode("pure-kinetic")}
                  className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    renderMode === "pure-kinetic"
                      ? "bg-[#1A150D] text-[#F5D28B] ring-1 ring-[#E5A93C]/60"
                      : "text-[#9AA4B2] hover:text-[#EEF1F5]"
                  }`}
                >
                  Pure Kinetic (Text Only)
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={renderMode === "broll-type"}
                  onClick={() => setRenderMode("broll-type")}
                  className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    renderMode === "broll-type"
                      ? "bg-[#1A150D] text-[#F5D28B] ring-1 ring-[#E5A93C]/60"
                      : "text-[#9AA4B2] hover:text-[#EEF1F5]"
                  }`}
                >
                  Editorial B-Roll
                </button>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between text-xs text-[#9AA4B2]">
                <label htmlFor="director-lyrics">
                  {renderMode === "pure-kinetic"
                    ? "Pasted Lyrics (required for Pure Kinetic)"
                    : "Pasted Lyrics (optional)"}
                </label>
                <span className="font-mono text-[10px] text-[#6C7684] tabular-nums">
                  {lyrics.length}/8000
                </span>
              </div>
              <textarea
                id="director-lyrics"
                rows={renderMode === "pure-kinetic" ? 5 : 4}
                maxLength={8_000}
                value={lyrics}
                onChange={(e) => setLyrics(e.target.value)}
                placeholder={
                  renderMode === "pure-kinetic"
                    ? "Paste real song lyrics — lines split into 1–4 word beat-synced hits (0 stock photos)…"
                    : "Paste lyrics to align on-screen text cues with each section…"
                }
                className="mt-1 w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-2 text-xs leading-relaxed text-[#EEF1F5] placeholder:text-[#6C7684] focus:border-[#E5A93C] focus:outline-none"
              />
              {renderMode === "pure-kinetic" && (
                <p className="mt-1 text-[11px] text-[#9AA4B2]">
                  Each line splits into 1–4 word beat hits with 5 alternating editorial layouts + drop flashes · 0 stock photos · 0 API calls.
                </p>
              )}
            </div>

            {renderMode === "broll-type" && (
              <>
                <div>
                  <div className="flex items-center justify-between text-xs text-[#9AA4B2]">
                    <label htmlFor="director-note">Creative Direction Note (optional)</label>
                    <span className="font-mono text-[10px] text-[#6C7684] tabular-nums">
                      {creativeNote.length}/1000
                    </span>
                  </div>
                  <textarea
                    id="director-note"
                    rows={2}
                    maxLength={1_000}
                    value={creativeNote}
                    onChange={(e) => setCreativeNote(e.target.value)}
                    placeholder="e.g., Night city street footage, flash transitions on the drop…"
                    className="mt-1 w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-2 text-xs leading-relaxed text-[#EEF1F5] placeholder:text-[#6C7684] focus:border-[#E5A93C] focus:outline-none"
                  />
                </div>

                <label className="flex cursor-pointer items-center gap-2 text-xs text-[#CBD5E1]">
                  <input
                    type="checkbox"
                    checked={includeOpeningTitle}
                    onChange={(e) => setIncludeOpeningTitle(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-[#2A3340] bg-[#0B0D10] accent-[#E5A93C]"
                  />
                  <span>Include opening title on Raw Auto-Edit</span>
                </label>
              </>
            )}

            {planError && (
              <div
                role="alert"
                className="flex items-start justify-between gap-2 rounded-md border border-[#5B2929] bg-[#1E1212] px-3 py-2.5 text-xs text-[#FCA5A5]"
              >
                <span className="inline-flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  {planError}
                </span>
                {geminiConfigured && audioProfile && effectiveSelection && !generating && (
                  <button
                    type="button"
                    onClick={() => void handleGenerate()}
                    className="shrink-0 rounded border border-[#7F3A3A] bg-[#2B1919] px-2 py-0.5 text-[11px] font-medium text-[#FECACA] hover:bg-[#3A2222]"
                  >
                    Retry
                  </button>
                )}
              </div>
            )}

            <div className="space-y-2.5 pt-1">
              {renderMode === "pure-kinetic" ? (
                <button
                  type="button"
                  disabled={!lyrics.trim()}
                  onClick={handleRequestKineticEdit}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-[#E5A93C] px-4 py-2.5 text-xs font-semibold text-[#0B0D10] hover:bg-[#F0B84E] disabled:cursor-not-allowed disabled:bg-[#2A3340] disabled:text-[#6C7684]"
                >
                  <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Build Kinetic Edit (0 API calls)
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!canAutoEditRaw || probingRawMedia}
                  onClick={handleRequestRawAutoEdit}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-[#E5A93C] px-4 py-2.5 text-xs font-semibold text-[#0B0D10] hover:bg-[#F0B84E] disabled:cursor-not-allowed disabled:bg-[#2A3340] disabled:text-[#6C7684]"
                >
                  <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Auto-Edit from Raw Files (0 API calls)
                </button>
              )}

              <div
                role="radiogroup"
                aria-label="Director model"
                className="grid grid-cols-2 gap-1.5 rounded-md border border-[#242B35] bg-[#0B0D10] p-1"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={selectedModel === "gemini-3.5-flash-lite"}
                  onClick={() => setSelectedModel("gemini-3.5-flash-lite")}
                  className={`rounded px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                    selectedModel === "gemini-3.5-flash-lite"
                      ? "bg-[#1A150D] text-[#F5D28B] ring-1 ring-[#E5A93C]/60"
                      : "text-[#9AA4B2] hover:text-[#EEF1F5]"
                  }`}
                >
                  Fast · 3.5 Flash Lite
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={selectedModel === "gemini-helium"}
                  onClick={() => setSelectedModel("gemini-helium")}
                  className={`rounded px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                    selectedModel === "gemini-helium"
                      ? "bg-[#1A150D] text-[#F5D28B] ring-1 ring-[#E5A93C]/60"
                      : "text-[#9AA4B2] hover:text-[#EEF1F5]"
                  }`}
                >
                  Quality · Gemini Helium
                </button>
              </div>

              <button
                type="button"
                disabled={!geminiConfigured || !audioProfile || !effectiveSelection || generating}
                onClick={() => void handleGenerate()}
                className="inline-flex w-full items-center justify-center gap-2 rounded-md border border-[#4B381B] bg-[#1A150D] px-4 py-2 text-xs font-semibold text-[#F5D28B] hover:border-[#E5A93C] disabled:cursor-not-allowed disabled:border-[#242B35] disabled:bg-[#12161B] disabled:text-[#6C7684]"
              >
                {generating ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    Generating Director Blueprint…
                  </>
                ) : (
                  <>
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    Generate AI Director Blueprint
                  </>
                )}
              </button>
            </div>
          </section>
        </div>

        {/* Right: Generated Blueprint + Actions + Saved Plans */}
        <div className="min-w-0 space-y-5">
          <section className="space-y-4 rounded-lg border border-[#242B35] bg-[#12161B] p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#EEF1F5]">Video Director Blueprint</h2>
              {activePlan && (
                <div className="flex flex-wrap items-center gap-2">
                  {copyError && (
                    <span role="alert" className="text-[11px] text-[#FCA5A5]">
                      {copyError}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleCopyMarkdown()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[#313A47] bg-[#0B0D10] px-2.5 py-1.5 text-xs font-medium text-[#EEF1F5] hover:border-[#4A5568]"
                  >
                    {copied ? (
                      <Check className="h-3.5 w-3.5 text-[#34D399]" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    {copied ? "Copied .md" : "Copy Director Sheet (.md)"}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadMarkdown}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[#4B381B] bg-[#1A150D] px-2.5 py-1.5 text-xs font-medium text-[#F5D28B] hover:border-[#E5A93C]"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    Download .md
                  </button>
                  <button
                    type="button"
                    onClick={handleRequestLoadTimeline}
                    className="inline-flex items-center gap-1.5 rounded-md bg-[#E5A93C] px-2.5 py-1.5 text-xs font-semibold text-[#0B0D10] hover:bg-[#F0B84E]"
                  >
                    <Film className="h-3.5 w-3.5" aria-hidden="true" />
                    Load Plan to Timeline
                  </button>
                </div>
              )}
            </div>

            {confirmLoadOpen && (
              <div
                role="alertdialog"
                aria-label="Confirm loading edit to timeline"
                className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[#4B381B] bg-[#1A150D] px-3.5 py-3 text-xs text-[#F5D28B]"
              >
                <span>
                  Timeline currently has {existingClipCount} clip{existingClipCount === 1 ? "" : "s"}. Loading replaces unlocked starter tracks (locked tracks and Vault templates remain safe).
                </span>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmLoadOpen(false)}
                    className="rounded border border-[#313A47] bg-[#0B0D10] px-2.5 py-1 text-[#EEF1F5] hover:bg-[#181D24]"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (confirmLoadOpen === "kinetic") {
                        commitKineticEdit();
                      } else if (confirmLoadOpen === "raw") {
                        commitRawAutoEdit();
                      } else {
                        commitLoadToTimeline();
                      }
                    }}
                    className="rounded bg-[#E5A93C] px-2.5 py-1 font-semibold text-[#0B0D10] hover:bg-[#F0B84E]"
                  >
                    Replace Unlocked Tracks
                  </button>
                </div>
              </div>
            )}

            {loadedNotice && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#1E4638] bg-[#0D1E18] px-3.5 py-2.5 text-xs text-[#6EE7B7]">
                <span>{loadedNotice}</span>
                <button
                  type="button"
                  onClick={onOpenTimeline}
                  className="font-semibold underline hover:text-[#A7F3D0]"
                >
                  Open Timeline
                </button>
              </div>
            )}

            {!activePlan ? (
              <div className="border-t border-[#1E242D] pt-6 text-xs leading-relaxed text-[#6C7684]">
                <p>
                  No blueprint generated yet. Upload a local song, pick one of the Top 3 matching Vault Bundles, and click{" "}
                  <strong className="text-[#9AA4B2]">Generate Director Blueprint</strong>.
                </p>
                <p className="mt-2">
                  Saved blueprints live in <span className="font-mono text-[#9AA4B2]">framevault.plans.v1</span> and are included automatically in Vault JSON exports.
                </p>
              </div>
            ) : (
              <div className="space-y-5 border-t border-[#1E242D] pt-4 text-xs">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-lg font-semibold text-[#EEF1F5]">
                      {activePlan.blueprint.title}
                    </h3>
                    <span className="font-mono text-[11px] text-[#E5A93C] tabular-nums">
                      {activePlan.targetAspectRatio ?? "9:16"} · {activePlan.audioProfile.estimatedBpm} BPM ·{" "}
                      {formatSongMs(
                        typeof activePlan.windowStartMs === "number" &&
                          typeof activePlan.windowEndMs === "number"
                          ? activePlan.windowEndMs - activePlan.windowStartMs
                          : activePlan.audioProfile.durationMs
                      )}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#6C7684]">
                    Song: {activePlan.songTitle}
                    {typeof activePlan.windowStartMs === "number" &&
                    typeof activePlan.windowEndMs === "number" &&
                    activePlan.windowEndMs - activePlan.windowStartMs <
                      activePlan.audioProfile.durationMs - 200
                      ? ` (${formatSongMs(activePlan.windowStartMs)}–${formatSongMs(activePlan.windowEndMs)})`
                      : ""}{" "}
                    · Directed by <span className="text-[#9AA4B2]">{activePlan.bundleName}</span> · Vibe: {activePlan.vibeOverride}
                  </p>
                </div>

                {/* Hook 0-3s */}
                <div className="rounded-md border border-[#4B381B] bg-[#1A150D] p-3.5">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-[#E5A93C]">
                    First 0–3s Hook Plan
                  </span>
                  <p className="mt-1 leading-relaxed text-[#EEF1F5]">
                    {activePlan.blueprint.hookPlan}
                  </p>
                </div>

                {/* Strategy Grid */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="rounded-md border border-[#1E242D] bg-[#0B0D10] p-3">
                    <span className="text-[10px] uppercase tracking-wider text-[#6C7684]">
                      Style Direction
                    </span>
                    <p className="mt-1 leading-relaxed text-[#CBD5E1]">
                      {activePlan.blueprint.styleDirection}
                    </p>
                  </div>
                  <div className="rounded-md border border-[#1E242D] bg-[#0B0D10] p-3">
                    <span className="text-[10px] uppercase tracking-wider text-[#6C7684]">
                      Why This Style Fits
                    </span>
                    <p className="mt-1 leading-relaxed text-[#CBD5E1]">
                      {activePlan.blueprint.whyStyleFits}
                    </p>
                  </div>
                  <div className="rounded-md border border-[#1E242D] bg-[#0B0D10] p-3">
                    <span className="text-[10px] uppercase tracking-wider text-[#6C7684]">
                      Color Strategy
                    </span>
                    <p className="mt-1 leading-relaxed text-[#CBD5E1]">
                      {activePlan.blueprint.colorStrategy}
                    </p>
                  </div>
                  <div className="rounded-md border border-[#1E242D] bg-[#0B0D10] p-3">
                    <span className="text-[10px] uppercase tracking-wider text-[#6C7684]">
                      Pacing Rule
                    </span>
                    <p className="mt-1 leading-relaxed text-[#CBD5E1]">
                      {activePlan.blueprint.pacingRule}
                    </p>
                  </div>
                </div>

                {/* Beat-snapped cut moments */}
                {activePlan.blueprint.cutMomentsMs.length > 0 && (
                  <div className="space-y-1.5">
                    <h4 className="text-[11px] font-medium uppercase tracking-wider text-[#6C7684]">
                      Beat-Snapped Cut Moments ({activePlan.blueprint.cutMomentsMs.length})
                    </h4>
                    <div className="flex flex-wrap gap-1.5">
                      {activePlan.blueprint.cutMomentsMs.map((ms) => (
                        <span
                          key={ms}
                          className="rounded border border-[#242B35] bg-[#0B0D10] px-2 py-0.5 font-mono text-[11px] text-[#E5A93C] tabular-nums"
                        >
                          {formatSongMs(ms)}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {/* Segments */}
                <div className="space-y-2.5">
                  <h4 className="text-[11px] font-medium uppercase tracking-wider text-[#6C7684]">
                    Section-by-Section Plan ({activePlan.blueprint.segments.length})
                  </h4>
                  <div className="space-y-2">
                    {activePlan.blueprint.segments.map((seg, i) => {
                      const st = SECTION_STYLE[seg.role];
                      return (
                        <article
                          key={`${seg.startMs}-${i}`}
                          className="space-y-2 rounded-md border border-[#1E242D] bg-[#0B0D10] p-3.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span
                                className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${st.badge}`}
                              >
                                {st.label}
                              </span>
                              <span className="font-mono text-[11px] text-[#9AA4B2] tabular-nums">
                                {formatSongMs(seg.startMs)}–{formatSongMs(seg.endMs)}
                              </span>
                            </div>
                            <span className="text-[11px] text-[#6C7684]">{seg.energyNote}</span>
                          </div>
                          <p className="leading-relaxed text-[#EEF1F5]">{seg.visualConcept}</p>
                          <div className="grid grid-cols-1 gap-2 border-t border-[#181E27] pt-2 text-[11px] sm:grid-cols-2">
                            <div>
                              <span className="text-[#6C7684]">On-Screen Text: </span>
                              <span className="text-[#CBD5E1]">{seg.onScreenText || "—"}</span>
                            </div>
                            <div>
                              <span className="text-[#6C7684]">Typography: </span>
                              <span className="text-[#CBD5E1]">{seg.typographyStyle}</span>
                            </div>
                            <div>
                              <span className="text-[#6C7684]">Transition In: </span>
                              <span className="text-[#CBD5E1]">{seg.transitionIn}</span>
                            </div>
                            <div>
                              <span className="text-[#6C7684]">SFX Cue: </span>
                              <span className="text-[#CBD5E1]">{seg.sfxCue || "—"}</span>
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* Saved Plans History */}
          {savedPlans.length > 0 && (
            <section className="space-y-3 rounded-lg border border-[#242B35] bg-[#12161B] p-5">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-[#EEF1F5]">Saved Director Plans</h2>
                <span className="font-mono text-[11px] text-[#6C7684] tabular-nums">
                  {savedPlans.length} saved
                </span>
              </div>
              <div className="divide-y divide-[#1E242D] rounded-md border border-[#1E242D] bg-[#0B0D10]">
                {savedPlans.map((plan) => {
                  const isActive = activePlan?.id === plan.id;
                  return (
                    <div
                      key={plan.id}
                      className={`flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs ${
                        isActive ? "bg-[#1A150D]" : ""
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setActivePlan(plan);
                          setLoadedNotice(null);
                          setConfirmLoadOpen(false);
                        }}
                        className="min-w-0 flex-1 text-left"
                      >
                        <p className="truncate font-medium text-[#EEF1F5]">
                          {plan.blueprint.title}
                        </p>
                        <p className="truncate text-[11px] text-[#6C7684]">
                          {plan.songTitle} · {plan.audioProfile.estimatedBpm} BPM · {plan.bundleName}
                        </p>
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete ${plan.blueprint.title}`}
                        onClick={() => {
                          if (activePlan?.id === plan.id) setActivePlan(null);
                          onDeletePlan(plan.id);
                        }}
                        className="shrink-0 rounded p-1 text-[#6C7684] hover:bg-[#2A1919] hover:text-[#F87171]"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
