import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Film, Loader2, Sparkles, Upload } from "lucide-react";
import { extractVideoLocally } from "../../core/clientVideoExtractor.ts";
import type { LocalExtractionResult } from "../../core/clientVideoExtractor.ts";
import { assembleVideoAnalysis, extractTemplatesFromAnalysis } from "../../core/templateExtractor.ts";
import { buildPairedBundleFromTemplates } from "../../core/compatibilityScorer.ts";
import {
  BATCH_COOLDOWN_MS,
  MAX_BATCH_FILES,
  cleanClipTitle,
  enqueueBatchFiles,
  getNextQueuedIndex,
  requeueFailedItems,
} from "../../core/batchQueue.ts";
import type { BatchQueueItem } from "../../core/batchQueue.ts";
import { ApiError, requestVideoAnalysis } from "../../services/apiClient.ts";
import type { AnalyzeModelOption } from "../../services/apiClient.ts";
import type { PairedBundle, TemplateItem } from "../../schemas/template.ts";
import type { VideoAnalysis } from "../../schemas/videoAnalysis.ts";
import { AnalysisBreakdown } from "./AnalysisBreakdown.tsx";
import { BatchQueuePanel } from "./BatchQueuePanel.tsx";

interface VideoAnalyzerViewProps {
  geminiConfigured: boolean;
  recentAnalyses: VideoAnalysis[];
  storageApproxBytes: number;
  storageQuotaExceeded: boolean;
  onExportVault: () => void;
  onAnalysisComplete: (payload: {
    analysis: VideoAnalysis;
    templates: TemplateItem[];
    bundle: PairedBundle;
  }) => void;
  onOpenVault: () => void;
}

function formatSec(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export function VideoAnalyzerView({
  geminiConfigured,
  recentAnalyses,
  storageApproxBytes,
  storageQuotaExceeded,
  onExportVault,
  onAnalysisComplete,
  onOpenVault,
}: VideoAnalyzerViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [sourceTitle, setSourceTitle] = useState("");
  const [extraction, setExtraction] = useState<LocalExtractionResult | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [progressStage, setProgressStage] = useState("");
  const [progressPct, setProgressPct] = useState(0);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [completedResult, setCompletedResult] = useState<{
    analysis: VideoAnalysis;
    extractedCount: number;
  } | null>(null);

  const [batchQueue, setBatchQueue] = useState<BatchQueueItem<File>[]>([]);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchPaused, setBatchPaused] = useState(false);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [batchNotice, setBatchNotice] = useState<string | null>(null);
  const [selectedModel, setSelectedModel] = useState<AnalyzeModelOption>("gemini-helium");

  const queueRef = useRef<BatchQueueItem<File>[]>([]);
  const runningRef = useRef(false);
  const pausedRef = useRef(false);
  const cancelledRef = useRef(false);
  const quotaExceededRef = useRef(storageQuotaExceeded);
  const mountedRef = useRef(true);

  useEffect(() => {
    quotaExceededRef.current = storageQuotaExceeded;
  }, [storageQuotaExceeded]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelledRef.current = true;
    };
  }, []);

  const syncQueue = (next: BatchQueueItem<File>[]) => {
    queueRef.current = next;
    if (mountedRef.current) {
      setBatchQueue(next);
    }
  };

  const updateQueueItem = (id: string, patch: Partial<BatchQueueItem<File>>) => {
    const next = queueRef.current.map((item) => (item.id === id ? { ...item, ...patch } : item));
    syncQueue(next);
  };

  const handleFileSelected = async (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith("video/")) {
      setError("Please select a valid video file (MP4, WebM, or MOV).");
      return;
    }

    setError(null);
    setBatchNotice(null);
    setCompletedResult(null);
    setExtracting(true);
    setProgressStage("Reading video metadata");
    setProgressPct(5);

    setSourceTitle(cleanClipTitle(file.name));

    try {
      const result = await extractVideoLocally(file, (stage, pct) => {
        setProgressStage(stage);
        setProgressPct(pct);
      });
      setExtraction(result);
    } catch (err: unknown) {
      setExtraction(null);
      setError(err instanceof Error ? err.message : "Failed to inspect video locally.");
    } finally {
      setExtracting(false);
    }
  };

  const handleFilesSelected = (incomingFiles: File[]) => {
    if (incomingFiles.length === 0) return;
    if (extracting || analyzing) return;

    // Single file with an empty queue keeps the interactive single-clip inspection flow
    if (incomingFiles.length === 1 && queueRef.current.length === 0 && !runningRef.current) {
      void handleFileSelected(incomingFiles[0]);
      return;
    }

    setError(null);
    setExtraction(null);
    const res = enqueueBatchFiles(queueRef.current, incomingFiles, MAX_BATCH_FILES);
    syncQueue(res.nextQueue);

    const notes: string[] = [];
    if (res.skippedNonVideo > 0) notes.push(`${res.skippedNonVideo} non-video skipped`);
    if (res.skippedDuplicates > 0) notes.push(`${res.skippedDuplicates} duplicate skipped`);
    if (res.skippedOverflow > 0) {
      notes.push(`${res.skippedOverflow} over ${MAX_BATCH_FILES}-clip limit skipped`);
    }
    setBatchNotice(notes.length > 0 ? notes.join(" · ") : null);
  };

  const makeAnalysisId = (): string => {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return `an_${crypto.randomUUID().slice(0, 12)}`;
    }
    return `an_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  };

  const waitCooldown = async (ms: number): Promise<boolean> => {
    let remaining = ms;
    while (remaining > 0) {
      if (!mountedRef.current || cancelledRef.current || pausedRef.current || quotaExceededRef.current) {
        if (mountedRef.current) setCooldownSec(0);
        return false;
      }
      if (mountedRef.current) {
        setCooldownSec(Math.ceil(remaining / 1000));
      }
      const step = Math.min(250, remaining);
      await sleep(step);
      remaining -= step;
    }
    if (mountedRef.current) setCooldownSec(0);
    return mountedRef.current && !cancelledRef.current && !pausedRef.current && !quotaExceededRef.current;
  };

  const runBatchQueue = async () => {
    if (runningRef.current || !geminiConfigured) return;
    if (quotaExceededRef.current) {
      pausedRef.current = true;
      setBatchPaused(true);
      setBatchNotice("Storage quota reached — export Vault JSON and clear older items before running.");
      return;
    }

    runningRef.current = true;
    pausedRef.current = false;
    cancelledRef.current = false;
    setBatchRunning(true);
    setBatchPaused(false);
    setError(null);
    setBatchNotice(null);

    try {
      while (
        mountedRef.current &&
        !cancelledRef.current &&
        !pausedRef.current &&
        !quotaExceededRef.current
      ) {
        const nextIdx = getNextQueuedIndex(queueRef.current);
        if (nextIdx === -1) break;

        const target = queueRef.current[nextIdx];
        const targetId = target.id;
        const startedAt = performance.now();
        let localResult: LocalExtractionResult | null = null;

        updateQueueItem(targetId, { status: "extracting", progressPct: 5, error: undefined });

        try {
          localResult = await extractVideoLocally(target.file, (_stage, pct) => {
            if (!mountedRef.current) return;
            updateQueueItem(targetId, { progressPct: pct });
          });

          if (!mountedRef.current || cancelledRef.current) {
            updateQueueItem(targetId, { status: "queued", progressPct: 0 });
            break;
          }

          const framesCount = localResult.frames.length;
          const localStats = localResult.localStats;
          let framesToSend = localResult.frames;

          updateQueueItem(targetId, { status: "analyzing", progressPct: 100 });

          const aiPayload = await requestVideoAnalysis({
            sourceTitle: target.title,
            localStats,
            frames: framesToSend,
            model: selectedModel,
            autoFallback: selectedModel === "gemini-helium",
            onMeta: (meta) => {
              if (meta.fallbackUsed && mountedRef.current) {
                setBatchNotice("Gemini Helium hit quota (429) — automatically fell back to Flash Lite.");
              }
            },
          });

          // Release frame pack immediately before assembling/saving
          framesToSend = [];
          localResult = null;

          if (!mountedRef.current) break;

          const analysisId = makeAnalysisId();
          const analysis = assembleVideoAnalysis(analysisId, target.title, localStats, aiPayload);
          const templates = extractTemplatesFromAnalysis(analysis);
          const bundle = buildPairedBundleFromTemplates(templates, {
            sourceTitle: analysis.sourceTitle,
            curate: true,
          });

          onAnalysisComplete({ analysis, templates, bundle });
          setCompletedResult({ analysis, extractedCount: templates.length });

          updateQueueItem(targetId, {
            status: "done",
            progressPct: 100,
            templatesAdded: templates.length,
            framesSampled: framesCount,
            elapsedMs: Math.round(performance.now() - startedAt),
            analysisId,
          });
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : "Analysis failed.";
          const isRateLimit =
            (err instanceof ApiError && err.status === 429) || /429|rate limit/i.test(message);

          if (mountedRef.current) {
            updateQueueItem(targetId, {
              status: "failed",
              progressPct: 0,
              error: message,
              elapsedMs: Math.round(performance.now() - startedAt),
            });
            if (isRateLimit) {
              pausedRef.current = true;
              setBatchPaused(true);
              setBatchNotice(
                "Batch paused on HTTP 429 to protect your daily quota. Switch model to Flash Lite or retry later."
              );
            }
          }
          if (isRateLimit) {
            break;
          }
        } finally {
          localResult = null;
        }

        // Brief yield so App.tsx persistence effect can flag QuotaExceededError
        await sleep(60);
        if (!mountedRef.current || cancelledRef.current) break;
        if (quotaExceededRef.current) {
          pausedRef.current = true;
          setBatchPaused(true);
          break;
        }
        if (pausedRef.current) break;

        if (getNextQueuedIndex(queueRef.current) !== -1) {
          const completedWait = await waitCooldown(BATCH_COOLDOWN_MS);
          if (!completedWait) break;
        }
      }

      if (cancelledRef.current && mountedRef.current) {
        syncQueue(queueRef.current.filter((item) => item.status !== "queued"));
        setBatchNotice("Queue cancelled — unstarted clips removed.");
      }
    } finally {
      runningRef.current = false;
      if (mountedRef.current) {
        setBatchRunning(false);
        setCooldownSec(0);
      }
    }
  };

  const handlePauseBatch = () => {
    pausedRef.current = true;
    setBatchPaused(true);
  };

  const handleCancelBatch = () => {
    cancelledRef.current = true;
    pausedRef.current = false;
    setBatchPaused(false);
    setCooldownSec(0);
    if (!runningRef.current) {
      syncQueue(queueRef.current.filter((item) => item.status !== "queued"));
      setBatchNotice("Queue cancelled — unstarted clips removed.");
    }
  };

  const handleRetryFailed = () => {
    const next = requeueFailedItems(queueRef.current);
    syncQueue(next);
    setBatchPaused(false);
    pausedRef.current = false;
    void runBatchQueue();
  };

  const handleRemoveQueueItem = (id: string) => {
    if (runningRef.current) return;
    syncQueue(queueRef.current.filter((item) => item.id !== id));
  };

  const handleClearQueue = () => {
    if (runningRef.current) return;
    cancelledRef.current = false;
    pausedRef.current = false;
    setBatchPaused(false);
    setBatchNotice(null);
    syncQueue([]);
  };

  const handleRunAnalysis = async () => {
    if (!extraction) return;
    setError(null);
    setAnalyzing(true);
    try {
      const aiPayload = await requestVideoAnalysis({
        sourceTitle: sourceTitle.trim() || "Untitled Clip",
        localStats: extraction.localStats,
        frames: extraction.frames,
        model: selectedModel,
        autoFallback: selectedModel === "gemini-helium",
        onMeta: (meta) => {
          if (meta.fallbackUsed) {
            setBatchNotice("Gemini Helium hit quota (429) — automatically fell back to Flash Lite.");
          }
        },
      });

      const analysisId = makeAnalysisId();
      const analysis = assembleVideoAnalysis(
        analysisId,
        sourceTitle.trim() || "Untitled Clip",
        extraction.localStats,
        aiPayload
      );
      const templates = extractTemplatesFromAnalysis(analysis);
      const bundle = buildPairedBundleFromTemplates(templates, {
        sourceTitle: analysis.sourceTitle,
        curate: true,
      });

      setCompletedResult({ analysis, extractedCount: templates.length });
      onAnalysisComplete({ analysis, templates, bundle });
      // Free sampled base64 frame pack & dataUrls right after saving so multi-video runs stay lean
      setExtraction(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Gemini analysis failed.");
    } finally {
      setAnalyzing(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col justify-between gap-4 border-b border-[#242B35] pb-6 md:flex-row md:items-end">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-[#EEF1F5]">
            Reverse-engineer a reference clip
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[#9AA4B2]">
            Metadata, scene-cut detection, and dominant palette extraction run locally in your browser.
            Gemini receives only the compact adaptive frame pack to classify typography, layouts,
            motion, filters, and SFX cues.
          </p>
        </div>
        <div className="flex shrink-0 flex-col items-start gap-2 md:items-end">
          <div className="flex items-center gap-2 text-xs">
            <label htmlFor="analyze-model-select" className="text-[#6C7684]">
              Model
            </label>
            <select
              id="analyze-model-select"
              value={selectedModel}
              disabled={analyzing || batchRunning}
              onChange={(e) => setSelectedModel(e.target.value as AnalyzeModelOption)}
              className="rounded-md border border-[#2A3340] bg-[#12161B] px-2.5 py-1 text-xs text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none disabled:opacity-50"
            >
              <option value="gemini-helium">Gemini Helium (low · auto-fallback)</option>
              <option value="gemini-3.5-flash-lite">Flash Lite (minimal · fast)</option>
            </select>
          </div>
          <div className="text-xs text-[#6C7684] tabular-nums">
            Target clip &lt; 60s · cap 16 frames (&lt;25s) / 14 (&ge;25s) · 448px JPEG
          </div>
        </div>
      </div>

      {/* Upload dropzone */}
      <div className="grid gap-6 lg:grid-cols-[1.15fr_0.85fr] items-start">
        <div className="space-y-5">
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              handleFilesSelected(Array.from(e.dataTransfer.files ?? []));
            }}
            className="flex flex-col items-center justify-center rounded-lg border border-dashed border-[#313A47] bg-[#12161B] px-6 py-12 text-center transition-colors hover:border-[#4A5568]"
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="video/*"
              multiple
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = "";
                handleFilesSelected(files);
              }}
              className="sr-only"
              aria-label="Upload reference video clips"
            />
            <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-[#242B35] bg-[#181D24] text-[#E5A93C]">
              {extracting ? (
                <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
              ) : (
                <Upload className="h-5 w-5" aria-hidden="true" />
              )}
            </div>
            <h2 className="mt-4 text-base font-semibold text-[#EEF1F5]">
              {extracting ? progressStage : "Drop 1 clip or up to 10 clips for batch analysis"}
            </h2>
            <p className="mt-1.5 text-sm text-[#9AA4B2]">
              MP4, WebM, or MOV under 60 seconds each. Multi-file drops queue sequentially with a 5s cooldown.
            </p>
            {extracting ? (
              <div className="mt-5 w-full max-w-xs">
                <div className="h-1.5 overflow-hidden rounded-full bg-[#242B35]">
                  <div
                    className="h-full rounded-full bg-[#E5A93C] transition-all duration-150"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
                <p className="mt-2 font-mono text-xs text-[#6C7684] tabular-nums">{progressPct}%</p>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="mt-5 inline-flex items-center gap-2 whitespace-nowrap rounded-md border border-[#313A47] bg-[#181D24] px-4 py-2 text-sm font-medium text-[#EEF1F5] transition-colors hover:border-[#4A5568] hover:bg-[#1F252E]"
              >
                <Film className="h-4 w-4 text-[#E5A93C]" aria-hidden="true" />
                Choose video file(s)
              </button>
            )}
          </div>

          {batchNotice && (
            <p className="rounded-md border border-[#2A3340] bg-[#12161B] px-3.5 py-2 text-xs text-[#9AA4B2]">
              {batchNotice}
            </p>
          )}

          <BatchQueuePanel
            queue={batchQueue}
            isRunning={batchRunning}
            isPaused={batchPaused}
            cooldownSec={cooldownSec}
            geminiConfigured={geminiConfigured}
            storageApproxBytes={storageApproxBytes}
            storageQuotaExceeded={storageQuotaExceeded}
            onStart={() => void runBatchQueue()}
            onPause={handlePauseBatch}
            onResume={() => void runBatchQueue()}
            onCancel={handleCancelBatch}
            onRetryFailed={handleRetryFailed}
            onRemoveItem={handleRemoveQueueItem}
            onClearQueue={handleClearQueue}
            onExportVault={onExportVault}
            onOpenVault={onOpenVault}
          />

          {error && (
            <div
              role="alert"
              className="flex items-start justify-between gap-3 rounded-lg border border-[#5B2929] bg-[#1E1212] px-4 py-3 text-sm text-[#FCA5A5]"
            >
              <div className="flex items-start gap-3">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#F87171]" aria-hidden="true" />
                <span>{error}</span>
              </div>
              {extraction && !analyzing && geminiConfigured && (
                <button
                  type="button"
                  onClick={() => void handleRunAnalysis()}
                  className="shrink-0 rounded border border-[#7F3A3A] bg-[#2B1919] px-2.5 py-1 text-xs font-medium text-[#FECACA] hover:bg-[#3A2222]"
                >
                  Retry
                </button>
              )}
            </div>
          )}

          {/* Local extraction filmstrip */}
          {extraction && (
            <div className="space-y-4 rounded-lg border border-[#242B35] bg-[#12161B] p-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold text-[#EEF1F5]">
                  Adaptive Frame Pack
                </h3>
                <span className="font-mono text-xs text-[#9AA4B2] tabular-nums">
                  {extraction.frames.length} frames · {extraction.localStats.samplingPlan.baseFps} FPS base ·{" "}
                  {extraction.localStats.samplingPlan.cutBurstFps} FPS cut bursts
                </span>
              </div>

              {extraction.localStats.samplingPlan.exceedsRecommendedDuration && (
                <div className="flex items-start gap-2.5 rounded-md border border-[#4B381B] bg-[#1A150D] px-3 py-2.5 text-xs text-[#F5D28B]">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    This clip is {formatSec(extraction.localStats.durationMs)} (&gt;60s). Only the first 65s were scanned
                    and capped to {extraction.frames.length} frames to keep token usage lean.
                  </span>
                </div>
              )}

              <div className="flex gap-2.5 overflow-x-auto pb-2">
                {extraction.frames.map((frame) => (
                  <figure key={frame.timestampMs} className="w-28 shrink-0 space-y-1">
                    <div
                      className={`overflow-hidden rounded border ${
                        frame.isCutWindow ? "border-[#E5A93C]" : "border-[#242B35]"
                      } bg-[#0B0D10]`}
                    >
                      <img
                        src={frame.dataUrl}
                        alt={`Video frame at ${formatSec(frame.timestampMs)}`}
                        className="h-16 w-full object-cover"
                      />
                    </div>
                    <figcaption className="flex items-center justify-between font-mono text-[10px] text-[#9AA4B2] tabular-nums">
                      <span>{formatSec(frame.timestampMs)}</span>
                      {frame.isCutWindow && <span className="text-[#E5A93C]">cut</span>}
                    </figcaption>
                  </figure>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Right column: local stats + analysis trigger */}
        <aside className="space-y-5 rounded-lg border border-[#242B35] bg-[#12161B] p-5">
          <div>
            <h2 className="text-sm font-semibold text-[#EEF1F5]">Local Pre-Analysis</h2>
            <p className="mt-1 text-xs text-[#6C7684]">
              Computed purely in code before any Gemini API request.
            </p>
          </div>

          {!extraction ? (
            <div className="border-t border-[#242B35] pt-5 text-sm text-[#6C7684]">
              Select a clip to extract duration, aspect ratio, frame-diff scene cuts, and dominant palette swatches.
            </div>
          ) : (
            <div className="space-y-5 border-t border-[#242B35] pt-5">
              <div>
                <label htmlFor="clip-title-input" className="block text-xs font-medium text-[#9AA4B2]">
                  Clip Title
                </label>
                <input
                  id="clip-title-input"
                  type="text"
                  value={sourceTitle}
                  onChange={(e) => setSourceTitle(e.target.value)}
                  className="mt-1.5 w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-2 text-sm text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none"
                />
              </div>

              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
                <div>
                  <dt className="text-[#6C7684]">Duration</dt>
                  <dd className="mt-0.5 font-mono text-sm text-[#EEF1F5] tabular-nums">
                    {formatSec(extraction.localStats.durationMs)}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#6C7684]">Aspect Ratio</dt>
                  <dd className="mt-0.5 font-mono text-sm text-[#EEF1F5] tabular-nums">
                    {extraction.localStats.aspectRatio}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#6C7684]">Scene Cuts</dt>
                  <dd className="mt-0.5 font-mono text-sm text-[#EEF1F5] tabular-nums">
                    {extraction.localStats.sceneCutsMs.length} ({extraction.localStats.pacingCutPerMin}/m)
                  </dd>
                </div>
                <div>
                  <dt className="text-[#6C7684]">Resolution</dt>
                  <dd className="mt-0.5 font-mono text-sm text-[#EEF1F5] tabular-nums">
                    {extraction.localStats.width}×{extraction.localStats.height}
                  </dd>
                </div>
              </dl>

              <div>
                <p className="text-xs text-[#6C7684]">Quantized Palette</p>
                <div className="mt-2 flex items-center gap-2">
                  {extraction.localStats.dominantPaletteHex.map((hex) => (
                    <div key={hex} className="flex flex-1 flex-col items-center gap-1">
                      <span
                        className="h-8 w-full rounded border border-[#2A3340]"
                        style={{ backgroundColor: hex }}
                        title={hex}
                      />
                      <span className="font-mono text-[10px] text-[#9AA4B2]">{hex}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="border-t border-[#242B35] pt-4">
                <button
                  type="button"
                  disabled={analyzing || !geminiConfigured}
                  onClick={() => void handleRunAnalysis()}
                  className="inline-flex w-full items-center justify-center gap-2 whitespace-nowrap rounded-md bg-[#E5A93C] px-4 py-2.5 text-sm font-semibold text-[#0B0D10] transition-colors hover:bg-[#F0B84E] disabled:cursor-not-allowed disabled:bg-[#2A3340] disabled:text-[#6C7684]"
                >
                  {analyzing ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      Analyzing with Gemini…
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-4 w-4" aria-hidden="true" />
                      Analyze with Gemini
                    </>
                  )}
                </button>
                {!geminiConfigured && (
                  <p className="mt-2 text-xs text-[#D4A655]">
                    Add <span className="font-mono">GEMINI_API_KEY</span> in Settings &gt; Secrets to enable AI extraction.
                  </p>
                )}
              </div>
            </div>
          )}

          {recentAnalyses.length > 0 && (
            <div className="border-t border-[#242B35] pt-4">
              <h3 className="text-xs font-medium text-[#9AA4B2]">Recent Analyses</h3>
              <ul className="mt-2.5 divide-y divide-[#1E242D]">
                {recentAnalyses.slice(0, 4).map((an) => (
                  <li key={an.id} className="flex items-baseline justify-between gap-2 py-2 text-xs">
                    <button
                      type="button"
                      onClick={() => setCompletedResult({ analysis: an, extractedCount: 0 })}
                      className="truncate text-left font-medium text-[#EEF1F5] hover:text-[#E5A93C]"
                    >
                      {an.sourceTitle}
                    </button>
                    <span className="shrink-0 font-mono text-[#6C7684] tabular-nums">
                      {an.aspectRatio} · {formatSec(an.durationMs)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>
      </div>

      {completedResult && (
        <AnalysisBreakdown
          analysis={completedResult.analysis}
          extractedCount={completedResult.extractedCount}
          onOpenVault={onOpenVault}
        />
      )}
    </div>
  );
}
