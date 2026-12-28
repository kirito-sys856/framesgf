export const MAX_BATCH_FILES = 10;
export const BATCH_COOLDOWN_MS = 5000;
export const BATCH_STORAGE_WARN_BYTES = 3_500_000;

export type BatchItemStatus = "queued" | "extracting" | "analyzing" | "done" | "failed";

export interface BatchFileLike {
  name: string;
  size: number;
  type: string;
  lastModified?: number;
}

export interface BatchQueueItem<TFile extends BatchFileLike = BatchFileLike> {
  id: string;
  file: TFile;
  title: string;
  status: BatchItemStatus;
  progressPct: number;
  error?: string;
  templatesAdded: number;
  framesSampled: number;
  elapsedMs: number;
  analysisId?: string;
}

export interface BatchSummary {
  totalCount: number;
  succeededCount: number;
  failedCount: number;
  queuedCount: number;
  activeCount: number;
  totalTemplatesAdded: number;
  avgFramesSampled: number;
  avgElapsedMs: number;
  isComplete: boolean;
}

function makeQueueId(index: number): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `bq_${crypto.randomUUID().slice(0, 10)}`;
  }
  return `bq_${Date.now().toString(36)}_${index}_${Math.random().toString(36).slice(2, 8)}`;
}

export function cleanClipTitle(fileName: string): string {
  const cleaned = fileName.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
  return cleaned || "Untitled Clip";
}

function fileSignature(file: BatchFileLike): string {
  return `${file.name}:${file.size}:${file.lastModified ?? 0}`;
}

export function enqueueBatchFiles<TFile extends BatchFileLike>(
  existing: BatchQueueItem<TFile>[],
  incoming: TFile[],
  maxFiles = MAX_BATCH_FILES
): {
  nextQueue: BatchQueueItem<TFile>[];
  addedCount: number;
  skippedNonVideo: number;
  skippedDuplicates: number;
  skippedOverflow: number;
} {
  const seen = new Set(existing.map((item) => fileSignature(item.file)));
  const nextQueue = [...existing];
  let addedCount = 0;
  let skippedNonVideo = 0;
  let skippedDuplicates = 0;
  let skippedOverflow = 0;

  for (let i = 0; i < incoming.length; i++) {
    const file = incoming[i];
    if (!file.type.startsWith("video/")) {
      skippedNonVideo++;
      continue;
    }
    const sig = fileSignature(file);
    if (seen.has(sig)) {
      skippedDuplicates++;
      continue;
    }
    if (nextQueue.length >= maxFiles) {
      skippedOverflow++;
      continue;
    }
    seen.add(sig);
    nextQueue.push({
      id: makeQueueId(i),
      file,
      title: cleanClipTitle(file.name),
      status: "queued",
      progressPct: 0,
      templatesAdded: 0,
      framesSampled: 0,
      elapsedMs: 0,
    });
    addedCount++;
  }

  return { nextQueue, addedCount, skippedNonVideo, skippedDuplicates, skippedOverflow };
}

export function getNextQueuedIndex<TFile extends BatchFileLike>(
  queue: BatchQueueItem<TFile>[]
): number {
  return queue.findIndex((item) => item.status === "queued");
}

export function requeueFailedItems<TFile extends BatchFileLike>(
  queue: BatchQueueItem<TFile>[]
): BatchQueueItem<TFile>[] {
  return queue.map((item) =>
    item.status === "failed"
      ? {
          ...item,
          status: "queued",
          progressPct: 0,
          error: undefined,
          elapsedMs: 0,
          framesSampled: 0,
          templatesAdded: 0,
        }
      : item
  );
}

export function computeBatchSummary<TFile extends BatchFileLike>(
  queue: BatchQueueItem<TFile>[]
): BatchSummary {
  const doneItems = queue.filter((q) => q.status === "done");
  const failedItems = queue.filter((q) => q.status === "failed");
  const queuedItems = queue.filter((q) => q.status === "queued");
  const activeItems = queue.filter((q) => q.status === "extracting" || q.status === "analyzing");

  const totalTemplatesAdded = doneItems.reduce((sum, item) => sum + item.templatesAdded, 0);
  const avgFramesSampled =
    doneItems.length > 0
      ? Number((doneItems.reduce((sum, item) => sum + item.framesSampled, 0) / doneItems.length).toFixed(1))
      : 0;
  const avgElapsedMs =
    doneItems.length > 0
      ? Math.round(doneItems.reduce((sum, item) => sum + item.elapsedMs, 0) / doneItems.length)
      : 0;

  return {
    totalCount: queue.length,
    succeededCount: doneItems.length,
    failedCount: failedItems.length,
    queuedCount: queuedItems.length,
    activeCount: activeItems.length,
    totalTemplatesAdded,
    avgFramesSampled,
    avgElapsedMs,
    isComplete: queue.length > 0 && queuedItems.length === 0 && activeItems.length === 0,
  };
}
