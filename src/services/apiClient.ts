import type { ExtractedFrame } from "../core/clientVideoExtractor.ts";
import type { PairedBundle, TemplateItem } from "../schemas/template.ts";
import type { TimelinePatch, TimelineState } from "../schemas/timeline.ts";
import type { GeminiVideoAnalysisPayload, VideoLocalStats } from "../schemas/videoAnalysis.ts";
import type { EditingSkillCard, ReelPack } from "../schemas/growth.ts";
import type {
  AudioSongProfile,
  BundleStyleDna,
  VibeOverride,
  VideoBlueprint,
} from "../schemas/director.ts";
import type {
  MediaSearchResponse,
  MediaStatusResponse,
  StockMediaOrientation,
} from "../schemas/media.ts";

export interface HealthStatus {
  ok: boolean;
  geminiConfigured: boolean;
}

export type AnalyzeModelOption = "gemini-helium" | "gemini-3.5-flash-lite";

export class ApiError extends Error {
  status?: number;
  code?: string;
  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

const ANALYZE_TIMEOUT_MS = 120_000;
const PATCH_TIMEOUT_MS = 30_000;
const GROWTH_TIMEOUT_MS = 45_000;
const DIRECTOR_TIMEOUT_MS = 95_000;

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
      throw new ApiError(
        `Request timed out after ${Math.round(timeoutMs / 1000)}s. Click Retry — your saved vault is untouched.`,
        504,
        "TIMEOUT"
      );
    }
    throw new ApiError("Network error reaching the server. Check your connection and retry.");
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
  model?: AnalyzeModelOption;
  autoFallback?: boolean;
  onMeta?: (meta: { modelUsed: string; fallbackUsed: boolean }) => void;
}): Promise<GeminiVideoAnalysisPayload> {
  const res = await fetchWithTimeout(
    "/api/analyze",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sourceTitle: input.sourceTitle,
        localStats: input.localStats,
        model: input.model,
        autoFallback: input.autoFallback,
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
    meta?: { modelUsed?: string; fallbackUsed?: boolean };
    message?: string;
    error?: string;
  };

  if (!res.ok || !data.payload) {
    if (res.status === 429) {
      throw new ApiError(
        data.message ||
          "Gemini rate limit reached (HTTP 429). Queue paused to protect quota — retry later or switch to Flash Lite.",
        429,
        data.error || "RATE_LIMITED"
      );
    }
    if (res.status === 502 || res.status === 504) {
      throw new ApiError(
        data.message ||
          `Temporary model error (HTTP ${res.status}). Click Retry — your saved vault is untouched.`,
        res.status,
        data.error
      );
    }
    throw new ApiError(
      data.message || `Analysis request failed (HTTP ${res.status}).`,
      res.status,
      data.error
    );
  }

  if (data.meta?.modelUsed && input.onMeta) {
    input.onMeta({
      modelUsed: data.meta.modelUsed,
      fallbackUsed: Boolean(data.meta.fallbackUsed),
    });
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
    error?: string;
    message?: string;
  };

  if (!res.ok || !data.patch) {
    if (res.status === 429) {
      throw new ApiError(
        data.message || "Gemini rate limit reached (HTTP 429). Wait a moment before retrying.",
        429,
        data.error || "RATE_LIMITED"
      );
    }
    if (res.status === 502 || res.status === 504) {
      throw new ApiError(
        data.message || `Temporary model error (HTTP ${res.status}). Click Preview AI patch to retry.`,
        res.status,
        data.error
      );
    }
    throw new ApiError(
      data.message || `Chat editor request failed (HTTP ${res.status}).`,
      res.status,
      data.error
    );
  }

  return data.patch;
}

export async function requestReelPack(input: {
  bundleName: string;
  moodTags: string[];
  durationMs: number;
  pacingCutPerMin?: number | null;
  paletteHex?: string[];
  sampleText?: string;
  topic?: string;
  lockedFormula?: {
    id: string;
    name: string;
    pattern: string;
    example: string;
  } | null;
}): Promise<ReelPack> {
  const res = await fetchWithTimeout(
    "/api/growth/reel-pack",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
    GROWTH_TIMEOUT_MS
  );

  const data = (await res.json().catch(() => ({}))) as {
    pack?: ReelPack;
    error?: string;
    message?: string;
  };

  if (!res.ok || !data.pack) {
    throw new ApiError(
      data.message || `Reel Pack request failed (HTTP ${res.status}).`,
      res.status,
      data.error
    );
  }
  return data.pack;
}

export async function requestYtToSkill(input: {
  transcript: string;
  title?: string;
  url?: string;
}): Promise<Omit<EditingSkillCard, "id" | "createdAt">> {
  const res = await fetchWithTimeout(
    "/api/growth/yt-to-skill",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
    GROWTH_TIMEOUT_MS
  );

  const data = (await res.json().catch(() => ({}))) as {
    skill?: Omit<EditingSkillCard, "id" | "createdAt">;
    error?: string;
    message?: string;
  };

  if (!res.ok || !data.skill) {
    throw new ApiError(
      data.message || `Skill conversion failed (HTTP ${res.status}).`,
      res.status,
      data.error
    );
  }
  return data.skill;
}

export async function requestDirectorPlan(input: {
  audioProfile: AudioSongProfile;
  bundleStyleDna: BundleStyleDna;
  vibeOverride: VibeOverride;
  lyrics?: string;
  creativeNote?: string;
  model?: AnalyzeModelOption;
  windowStartMs?: number;
  windowEndMs?: number;
  targetDurationMs?: number;
  cleanedTitle?: string;
  aspectRatio?: "9:16" | "4:5" | "1:1" | "16:9";
}): Promise<VideoBlueprint> {
  const res = await fetchWithTimeout(
    "/api/director/plan",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        audioProfile: input.audioProfile,
        bundleStyleDna: input.bundleStyleDna,
        vibeOverride: input.vibeOverride,
        model: input.model,
        lyrics: input.lyrics?.slice(0, 8_000),
        creativeNote: input.creativeNote?.slice(0, 1_000),
        windowStartMs: input.windowStartMs,
        windowEndMs: input.windowEndMs,
        targetDurationMs: input.targetDurationMs,
        cleanedTitle: input.cleanedTitle,
        aspectRatio: input.aspectRatio,
      }),
    },
    DIRECTOR_TIMEOUT_MS
  );

  const data = (await res.json().catch(() => ({}))) as {
    blueprint?: VideoBlueprint;
    error?: string;
    message?: string;
  };

  if (!res.ok || !data.blueprint) {
    if (res.status === 429) {
      throw new ApiError(
        data.message || "Gemini rate limit reached (HTTP 429). Wait a moment before retrying.",
        429,
        data.error || "RATE_LIMITED"
      );
    }
    if (res.status === 502 || res.status === 504) {
      throw new ApiError(
        data.message || `Temporary model error (HTTP ${res.status}). Click Generate to retry.`,
        res.status,
        data.error
      );
    }
    throw new ApiError(
      data.message || `Director Blueprint request failed (HTTP ${res.status}).`,
      res.status,
      data.error
    );
  }

  return data.blueprint;
}

export async function fetchMediaStatus(): Promise<MediaStatusResponse> {
  try {
    const res = await fetch("/api/media/status");
    if (!res.ok) return { pexels: false, pixabay: false, unsplash: false, openverse: true };
    const data = (await res.json()) as Partial<MediaStatusResponse>;
    return {
      pexels: Boolean(data.pexels),
      pixabay: Boolean(data.pixabay),
      unsplash: Boolean(data.unsplash),
      openverse: data.openverse !== false,
    };
  } catch {
    return { pexels: false, pixabay: false, unsplash: false, openverse: true };
  }
}

export async function searchStockMedia(input: {
  q: string;
  type: "video" | "image" | "both";
  orientation: StockMediaOrientation;
  perPage?: number;
}): Promise<MediaSearchResponse> {
  const params = new URLSearchParams({
    q: input.q.trim(),
    type: input.type,
    orientation: input.orientation,
    perPage: String(Math.max(1, Math.min(15, input.perPage ?? 8))),
  });

  const res = await fetchWithTimeout(`/api/media/search?${params.toString()}`, { method: "GET" }, 14_000);
  const data = (await res.json().catch(() => ({}))) as Partial<MediaSearchResponse> & {
    error?: string;
    message?: string;
  };

  if (!res.ok || !Array.isArray(data.results)) {
    throw new ApiError(
      data.message || `Stock media search failed (HTTP ${res.status}).`,
      res.status,
      data.error
    );
  }

  return {
    query: data.query ?? input.q,
    results: data.results,
    providersUsed: Array.isArray(data.providersUsed) ? data.providersUsed : [],
    warnings: Array.isArray(data.warnings) ? data.warnings : undefined,
    cached: Boolean(data.cached),
  };
}

/**
 * Best-effort Unsplash download_location ping triggered when an Unsplash photo is inserted/used.
 */
export async function triggerUnsplashDownload(downloadLocation?: string): Promise<void> {
  if (!downloadLocation) return;
  try {
    await fetch("/api/media/unsplash/download", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ downloadLocation }),
    });
  } catch {
    // Non-blocking compliance ping
  }
}

export interface LyricsSearchMatch {
  id: number;
  trackName: string;
  artistName: string;
  albumName: string;
  durationSec: number;
  hasSynced: boolean;
  syncedLyrics: string | null;
  plainLyrics: string | null;
}

export interface LyricsSearchResponse {
  matches: LyricsSearchMatch[];
  cached?: boolean;
  error?: string;
  message?: string;
}

export async function searchSyncedLyrics(input: {
  q?: string;
  artist?: string;
  track?: string;
  durationSec?: number;
}): Promise<LyricsSearchResponse> {
  const params = new URLSearchParams();
  if (input.q?.trim()) params.set("q", input.q.trim());
  if (input.artist?.trim()) params.set("artist", input.artist.trim());
  if (input.track?.trim()) params.set("track", input.track.trim());
  if (typeof input.durationSec === "number" && Number.isFinite(input.durationSec) && input.durationSec > 0) {
    params.set("durationSec", String(Math.round(input.durationSec)));
  }

  const res = await fetchWithTimeout(`/api/lyrics/search?${params.toString()}`, { method: "GET" }, 12_000);
  const data = (await res.json().catch(() => ({}))) as Partial<LyricsSearchResponse>;

  if (!res.ok) {
    throw new ApiError(
      data.message || `Synced lyrics search failed (HTTP ${res.status}).`,
      res.status,
      data.error
    );
  }

  return {
    matches: Array.isArray(data.matches) ? data.matches : [],
    cached: Boolean(data.cached),
  };
}


