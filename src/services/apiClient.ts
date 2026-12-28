import type { ExtractedFrame } from "../core/clientVideoExtractor.ts";
import type { PairedBundle, TemplateItem } from "../schemas/template.ts";
import type { TimelinePatch, TimelineState } from "../schemas/timeline.ts";
import type { GeminiVideoAnalysisPayload, VideoLocalStats } from "../schemas/videoAnalysis.ts";

export interface HealthStatus {
  ok: boolean;
  geminiConfigured: boolean;
}

const ANALYZE_TIMEOUT_MS = 75_000;
const PATCH_TIMEOUT_MS = 30_000;

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err: unknown) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw new Error(
        `Request timed out after ${Math.round(timeoutMs / 1000)}s. Click Retry — your saved vault is untouched.`
      );
    }
    throw new Error("Network error reaching the server. Check your connection and retry.");
  } finally {
    window.clearTimeout(timer);
  }
}

export async function fetchHealthStatus(): Promise<HealthStatus> {
  try {
    const res = await fetch("/api/health");
    if (!res.ok) return { ok: false, geminiConfigured: false };
    const data = (await res.json()) as Partial<HealthStatus>;
    return {
      ok: Boolean(data.ok),
      geminiConfigured: Boolean(data.geminiConfigured),
    };
  } catch {
    return { ok: false, geminiConfigured: false };
  }
}

export async function requestVideoAnalysis(input: {
  sourceTitle: string;
  localStats: VideoLocalStats;
  frames: ExtractedFrame[];
}): Promise<GeminiVideoAnalysisPayload> {
  const res = await fetchWithTimeout(
    "/api/analyze",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sourceTitle: input.sourceTitle,
        localStats: input.localStats,
        frames: input.frames.map((f) => ({
          timestampMs: f.timestampMs,
          mimeType: f.mimeType,
          dataBase64: f.dataBase64,
          isCutWindow: f.isCutWindow,
        })),
      }),
    },
    ANALYZE_TIMEOUT_MS
  );

  const data = (await res.json().catch(() => ({}))) as {
    payload?: GeminiVideoAnalysisPayload;
    message?: string;
    error?: string;
  };

  if (!res.ok || !data.payload) {
    if (res.status === 429) {
      throw new Error(
        data.message ||
          "Gemini rate limit reached (HTTP 429). Wait a few seconds and click Retry — your saved vault is untouched."
      );
    }
    if (res.status === 502 || res.status === 504) {
      throw new Error(
        data.message ||
          `Temporary model error (HTTP ${res.status}). Click Retry — your saved vault is untouched.`
      );
    }
    throw new Error(data.message || `Analysis request failed (HTTP ${res.status}).`);
  }

  return data.payload;
}

export async function requestEditorPatch(input: {
  prompt: string;
  timelineState: TimelineState;
  templates: TemplateItem[];
  bundles: PairedBundle[];
}): Promise<TimelinePatch> {
  const res = await fetchWithTimeout(
    "/api/editor/patch",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: input.prompt,
        timelineState: input.timelineState,
        templates: input.templates.map((t) => ({
          id: t.id,
          name: t.name,
          category: t.category,
          defaultDurationMs: t.defaultDurationMs,
          moodTags: t.moodTags,
        })),
        bundles: input.bundles.map((b) => ({
          id: b.id,
          name: b.name,
          moodTags: b.moodTags,
        })),
      }),
    },
    PATCH_TIMEOUT_MS
  );

  const data = (await res.json().catch(() => ({}))) as {
    patch?: TimelinePatch;
    message?: string;
  };

  if (!res.ok || !data.patch) {
    throw new Error(data.message || `Chat editor request failed (HTTP ${res.status}).`);
  }

  return data.patch;
}
