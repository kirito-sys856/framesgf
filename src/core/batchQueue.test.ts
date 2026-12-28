import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_BATCH_FILES,
  computeBatchSummary,
  enqueueBatchFiles,
  getNextQueuedIndex,
  requeueFailedItems,
} from "./batchQueue";
import type { BatchFileLike } from "./batchQueue";

function makeFile(name: string, size = 1024, type = "video/mp4", lastModified = 1000): BatchFileLike {
  return { name, size, type, lastModified };
}

test("enqueueBatchFiles filters non-videos, deduplicates, and enforces max 10 cap", () => {
  const files: BatchFileLike[] = [
    makeFile("clip_1.mp4", 100),
    makeFile("clip_1.mp4", 100), // duplicate
    makeFile("notes.txt", 50, "text/plain"), // non-video
    ...Array.from({ length: 12 }, (_, i) => makeFile(`vid_${i + 2}.mov`, 200 + i)),
  ];

  const res = enqueueBatchFiles([], files, MAX_BATCH_FILES);
  assert.equal(res.nextQueue.length, MAX_BATCH_FILES);
  assert.equal(res.addedCount, MAX_BATCH_FILES);
  assert.equal(res.skippedDuplicates, 1);
  assert.equal(res.skippedNonVideo, 1);
  assert.equal(res.skippedOverflow, 3);
  assert.equal(res.nextQueue[0]?.title, "clip 1");
});

test("getNextQueuedIndex and requeueFailedItems manage sequential retries cleanly", () => {
  const { nextQueue } = enqueueBatchFiles([], [
    makeFile("a.mp4", 10),
    makeFile("b.mp4", 20),
    makeFile("c.mp4", 30),
  ]);

  nextQueue[0].status = "done";
  nextQueue[1].status = "failed";
  nextQueue[1].error = "HTTP 429 rate limit";
  nextQueue[2].status = "queued";

  assert.equal(getNextQueuedIndex(nextQueue), 2);

  nextQueue[2].status = "done";
  assert.equal(getNextQueuedIndex(nextQueue), -1);

  const retried = requeueFailedItems(nextQueue);
  assert.equal(retried[0].status, "done");
  assert.equal(retried[1].status, "queued");
  assert.equal(retried[1].error, undefined);
  assert.equal(retried[2].status, "done");
  assert.equal(getNextQueuedIndex(retried), 1);
});

test("computeBatchSummary calculates exact succeeded/failed counts and averages", () => {
  const { nextQueue } = enqueueBatchFiles([], [
    makeFile("a.mp4", 10),
    makeFile("b.mp4", 20),
    makeFile("c.mp4", 30),
  ]);

  nextQueue[0] = {
    ...nextQueue[0],
    status: "done",
    templatesAdded: 24,
    framesSampled: 18,
    elapsedMs: 6000,
  };
  nextQueue[1] = {
    ...nextQueue[1],
    status: "done",
    templatesAdded: 36,
    framesSampled: 26,
    elapsedMs: 10000,
  };
  nextQueue[2] = {
    ...nextQueue[2],
    status: "failed",
    error: "Timeout",
  };

  const summary = computeBatchSummary(nextQueue);
  assert.equal(summary.totalCount, 3);
  assert.equal(summary.succeededCount, 2);
  assert.equal(summary.failedCount, 1);
  assert.equal(summary.queuedCount, 0);
  assert.equal(summary.totalTemplatesAdded, 60);
  assert.equal(summary.avgFramesSampled, 22);
  assert.equal(summary.avgElapsedMs, 8000);
  assert.equal(summary.isComplete, true);
});
