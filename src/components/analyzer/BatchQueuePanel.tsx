import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Square,
  Trash2,
  XCircle,
} from "lucide-react";
import { BATCH_STORAGE_WARN_BYTES, computeBatchSummary } from "../../core/batchQueue.ts";
import type { BatchQueueItem } from "../../core/batchQueue.ts";

interface BatchQueuePanelProps {
  queue: BatchQueueItem<File>[];
  isRunning: boolean;
  isPaused: boolean;
  cooldownSec: number;
  geminiConfigured: boolean;
  storageApproxBytes: number;
  storageQuotaExceeded: boolean;
  onStart: () => void;
  onPause: () => void;
  onResume: () => void;
  onCancel: () => void;
  onRetryFailed: () => void;
  onRemoveItem: (id: string) => void;
  onClearQueue: () => void;
  onExportVault: () => void;
  onOpenVault: () => void;
}

function formatDuration(ms: number): string {
  if (ms <= 0) return "0.0s";
  return `${(ms / 1000).toFixed(1)}s`;
}

function statusLabel(status: BatchQueueItem["status"]): string {
  switch (status) {
    case "queued":
      return "Queued";
    case "extracting":
      return "Extracting";
    case "analyzing":
      return "Analyzing";
    case "done":
      return "Done";
    case "failed":
      return "Failed";
  }
}

export function BatchQueuePanel({
  queue,
  isRunning,
  isPaused,
  cooldownSec,
  geminiConfigured,
  storageApproxBytes,
  storageQuotaExceeded,
  onStart,
  onPause,
  onResume,
  onCancel,
  onRetryFailed,
  onRemoveItem,
  onClearQueue,
  onExportVault,
  onOpenVault,
}: BatchQueuePanelProps) {
  if (queue.length === 0) return null;

  const summary = computeBatchSummary(queue);
  const storageNearCap = storageApproxBytes >= BATCH_STORAGE_WARN_BYTES;
  const approxMb = (storageApproxBytes / 1_000_000).toFixed(1);
  const hasQueued = summary.queuedCount > 0;
  const hasFailed = summary.failedCount > 0;

  return (
    <section
      aria-label="Batch Analysis Queue"
      className="space-y-4 rounded-lg border border-[#242B35] bg-[#12161B] p-5"
    >
      {/* Header & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#242B35] pb-3.5">
        <div>
          <h3 className="text-sm font-semibold text-[#EEF1F5]">
            Batch Analysis Queue
            <span className="ml-2 font-mono text-xs font-normal text-[#6C7684] tabular-nums">
              {summary.succeededCount + summary.failedCount}/{summary.totalCount} processed
            </span>
          </h3>
          <p className="mt-0.5 text-xs text-[#6C7684]">
            {isRunning && cooldownSec > 0
              ? `Cooling down ${cooldownSec}s before next clip to avoid rate limits…`
              : isRunning
                ? "Running sequentially · 1 clip at a time · auto-freeing frames after each run"
                : isPaused
                  ? "Queue paused · resume when ready or cancel remaining clips"
                  : "Up to 10 clips processed sequentially with a 5s cooldown between API calls"}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isRunning && !isPaused && hasQueued && (
            <button
              type="button"
              disabled={!geminiConfigured}
              onClick={onStart}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#E5A93C] px-3 py-1.5 text-xs font-semibold text-[#0B0D10] hover:bg-[#F0B84E] disabled:cursor-not-allowed disabled:bg-[#2A3340] disabled:text-[#6C7684]"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              Start Batch
            </button>
          )}

          {isRunning && !isPaused && (
            <button
              type="button"
              onClick={onPause}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#313A47] bg-[#181D24] px-3 py-1.5 text-xs font-medium text-[#EEF1F5] hover:border-[#E5A93C]"
            >
              <Pause className="h-3.5 w-3.5" aria-hidden="true" />
              Pause
            </button>
          )}

          {isPaused && hasQueued && (
            <button
              type="button"
              onClick={onResume}
              disabled={!geminiConfigured || storageQuotaExceeded}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#E5A93C] px-3 py-1.5 text-xs font-semibold text-[#0B0D10] hover:bg-[#F0B84E] disabled:cursor-not-allowed disabled:bg-[#2A3340] disabled:text-[#6C7684]"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              Resume
            </button>
          )}

          {(isRunning || isPaused) && (
            <button
              type="button"
              onClick={onCancel}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#5B2929] bg-[#1E1212] px-3 py-1.5 text-xs font-medium text-[#FCA5A5] hover:bg-[#2A1919]"
            >
              <Square className="h-3 w-3" aria-hidden="true" />
              Cancel Queue
            </button>
          )}

          {!isRunning && hasFailed && (
            <button
              type="button"
              disabled={!geminiConfigured}
              onClick={onRetryFailed}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#4B381B] bg-[#1A150D] px-3 py-1.5 text-xs font-medium text-[#F5D28B] hover:border-[#E5A93C] disabled:opacity-40"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Retry Failed ({summary.failedCount})
            </button>
          )}

          {!isRunning && (
            <button
              type="button"
              onClick={onClearQueue}
              className="rounded-md border border-[#2A3340] px-2.5 py-1.5 text-xs text-[#9AA4B2] hover:bg-[#181D24] hover:text-[#EEF1F5]"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {/* Storage warning */}
      {(storageQuotaExceeded || storageNearCap) && (
        <div
          role="alert"
          className={`flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs ${
            storageQuotaExceeded
              ? "border-[#5B2929] bg-[#1E1212] text-[#FCA5A5]"
              : "border-[#4B381B] bg-[#1A150D] text-[#F5D28B]"
          }`}
        >
          <span className="inline-flex items-center gap-2">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {storageQuotaExceeded
              ? "Storage quota reached — queue paused. Export Vault JSON and delete older templates before resuming."
              : `Storage is at ~${approxMb} MB (approaching ~3.5 MB warning threshold). Consider exporting a backup JSON.`}
          </span>
          <button
            type="button"
            onClick={onExportVault}
            className="inline-flex shrink-0 items-center gap-1 underline hover:opacity-80"
          >
            <Download className="h-3 w-3" aria-hidden="true" />
            Export JSON
          </button>
        </div>
      )}

      {/* Compact queue list */}
      <ul className="divide-y divide-[#1E242D] rounded-md border border-[#1E242D] bg-[#0B0D10]">
        {queue.map((item) => {
          const isActive = item.status === "extracting" || item.status === "analyzing";
          return (
            <li key={item.id} className="px-3.5 py-2.5 text-xs">
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  {item.status === "done" && (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#34D399]" aria-hidden="true" />
                  )}
                  {item.status === "failed" && (
                    <XCircle className="h-3.5 w-3.5 shrink-0 text-[#F87171]" aria-hidden="true" />
                  )}
                  {item.status === "queued" && (
                    <Clock className="h-3.5 w-3.5 shrink-0 text-[#6C7684]" aria-hidden="true" />
                  )}
                  {isActive && (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#E5A93C]" aria-hidden="true" />
                  )}
                  <span className="truncate font-medium text-[#EEF1F5]">{item.title}</span>
                  <span className="hidden shrink-0 font-mono text-[10px] text-[#6C7684] sm:inline">
                    {item.file.name}
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-3">
                  {item.status === "done" && (
                    <span className="hidden font-mono text-[10px] text-[#9AA4B2] tabular-nums sm:inline">
                      {item.templatesAdded} tpl · {item.framesSampled}f · {formatDuration(item.elapsedMs)}
                    </span>
                  )}
                  <span
                    className={`font-mono text-[11px] tabular-nums ${
                      item.status === "done"
                        ? "text-[#34D399]"
                        : item.status === "failed"
                          ? "text-[#F87171]"
                          : isActive
                            ? "text-[#E5A93C]"
                            : "text-[#6C7684]"
                    }`}
                  >
                    {statusLabel(item.status)}
                    {isActive && item.status === "extracting" ? ` ${item.progressPct}%` : ""}
                  </span>
                  {(item.status === "queued" || item.status === "failed") && !isRunning && (
                    <button
                      type="button"
                      onClick={() => onRemoveItem(item.id)}
                      aria-label={`Remove ${item.title} from queue`}
                      className="rounded p-1 text-[#6C7684] hover:bg-[#2A1919] hover:text-[#F87171]"
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>

              {item.status === "failed" && item.error && (
                <p className="mt-1 pl-6 text-[11px] text-[#FCA5A5]">{item.error}</p>
              )}
            </li>
          );
        })}
      </ul>

      {/* Batch Summary Card when queue finishes */}
      {summary.isComplete && (
        <div
          role="status"
          className="space-y-3 rounded-md border border-[#2A3340] bg-[#161B22] p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h4 className="text-sm font-semibold text-[#EEF1F5]">Batch Summary</h4>
              <p className="mt-0.5 text-xs text-[#9AA4B2] tabular-nums">
                {summary.succeededCount} succeeded · {summary.failedCount} failed
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onOpenVault}
                className="rounded-md border border-[#313A47] bg-[#12161B] px-3 py-1.5 text-xs font-medium text-[#EEF1F5] hover:border-[#4A5568]"
              >
                Open Vault
              </button>
              <button
                type="button"
                onClick={onExportVault}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#E5A93C] px-3 py-1.5 text-xs font-semibold text-[#0B0D10] hover:bg-[#F0B84E]"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                Export Vault JSON
              </button>
            </div>
          </div>

          <dl className="grid grid-cols-2 gap-3 border-t border-[#242B35] pt-3 text-xs sm:grid-cols-4">
            <div>
              <dt className="text-[#6C7684]">Succeeded / Failed</dt>
              <dd className="mt-0.5 font-mono text-sm text-[#EEF1F5] tabular-nums">
                {summary.succeededCount} / {summary.failedCount}
              </dd>
            </div>
            <div>
              <dt className="text-[#6C7684]">Templates Added</dt>
              <dd className="mt-0.5 font-mono text-sm text-[#EEF1F5] tabular-nums">
                {summary.totalTemplatesAdded}
              </dd>
            </div>
            <div>
              <dt className="text-[#6C7684]">Avg Frames</dt>
              <dd className="mt-0.5 font-mono text-sm text-[#EEF1F5] tabular-nums">
                {summary.avgFramesSampled}
              </dd>
            </div>
            <div>
              <dt className="text-[#6C7684]">Avg Analysis Time</dt>
              <dd className="mt-0.5 font-mono text-sm text-[#EEF1F5] tabular-nums">
                {formatDuration(summary.avgElapsedMs)}
              </dd>
            </div>
          </dl>
        </div>
      )}
    </section>
  );
}
