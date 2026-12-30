import type { Request, Response } from "express";
import { Readable } from "node:stream";
import type { ReadableStream as NodeWebReadableStream } from "node:stream/web";
import type {
  MediaSearchResponse,
  MediaStatusResponse,
  StockMediaAsset,
  StockMediaOrientation,
  StockMediaProvider,
  StockMediaType,
} from "../../src/schemas/media.ts";
import {
  validateProxyMediaUrl,
  validateUnsplashDownloadUrl,
} from "../../src/core/mediaKeywords.ts";

const SEARCH_TIMEOUT_MS = 10_000;
const PROXY_TIMEOUT_MS = 15_000;
const SEARCH_CACHE_TTL_MS = 10 * 60_000;
const SEARCH_CACHE_MAX_ENTRIES = 100;
export const UNSPLASH_HOURLY_CAP = 45;
export const UNSPLASH_MIN_REMAINING_BUFFER = 5;
const ONE_HOUR_MS = 60 * 60_000;

export interface UnsplashRateLimiter {
  canRequest: (nowMs?: number) => { allowed: boolean; reason?: string; remaining?: number };
  recordRequest: (remainingHeader?: string | null, status?: number, nowMs?: number) => void;
  getUsedInWindow: (nowMs?: number) => number;
}

/**
 * Pure rolling 1-hour Unsplash rate budget guard enforcing <=45 req/hr
 * and honoring Unsplash's X-Ratelimit-Remaining header with a safe reserve buffer.
 */
export function createUnsplashRateLimiter(
  hourlyCap = UNSPLASH_HOURLY_CAP,
  minRemainingBuffer = UNSPLASH_MIN_REMAINING_BUFFER
): UnsplashRateLimiter {
  let timestamps: number[] = [];
  let lastRemaining: number | null = null;
  let lastRemainingAt = 0;
  let blockedUntilMs = 0;

  const prune = (nowMs: number) => {
    const cutoff = nowMs - ONE_HOUR_MS;
    timestamps = timestamps.filter((t) => t > cutoff);
    if (lastRemaining !== null && nowMs - lastRemainingAt > ONE_HOUR_MS) {
      lastRemaining = null;
    }
  };

  return {
    canRequest(nowMs = Date.now()) {
      prune(nowMs);
      if (nowMs < blockedUntilMs) {
        return {
          allowed: false,
          reason: "Unsplash rate limit cooldown active — serving keyless Openverse instead.",
          remaining: 0,
        };
      }
      if (timestamps.length >= hourlyCap) {
        return {
          allowed: false,
          reason: `Unsplash hourly safety cap (${hourlyCap}/hr) reached — serving keyless Openverse instead.`,
          remaining: 0,
        };
      }
      if (lastRemaining !== null && lastRemaining <= minRemainingBuffer) {
        return {
          allowed: false,
          reason: `Unsplash rate-limit reserve reached (${lastRemaining} remaining) — serving keyless Openverse instead.`,
          remaining: lastRemaining,
        };
      }
      return {
        allowed: true,
        remaining: lastRemaining ?? Math.max(0, hourlyCap - timestamps.length),
      };
    },
    recordRequest(remainingHeader?: string | null, status?: number, nowMs = Date.now()) {
      prune(nowMs);
      timestamps.push(nowMs);
      if (typeof remainingHeader === "string" && remainingHeader.trim() !== "") {
        const parsed = Number(remainingHeader);
        if (Number.isFinite(parsed) && parsed >= 0) {
          lastRemaining = Math.floor(parsed);
          lastRemainingAt = nowMs;
        }
      }
      if (status === 429) {
        lastRemaining = null;
        lastRemainingAt = 0;
        blockedUntilMs = nowMs + 15 * 60_000;
      }
    },
    getUsedInWindow(nowMs = Date.now()) {
      prune(nowMs);
      return timestamps.length;
    },
  };
}

const unsplashLimiter = createUnsplashRateLimiter();
const searchCache = new Map<string, { expiresAt: number; payload: MediaSearchResponse }>();

function getCachedSearch(key: string): MediaSearchResponse | null {
  const hit = searchCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    searchCache.delete(key);
    return null;
  }
  return hit.payload;
}

function setCachedSearch(key: string, payload: MediaSearchResponse): void {
  if (searchCache.size >= SEARCH_CACHE_MAX_ENTRIES) {
    const oldestKey = searchCache.keys().next().value;
    if (oldestKey) searchCache.delete(oldestKey);
  }
  searchCache.set(key, { expiresAt: Date.now() + SEARCH_CACHE_TTL_MS, payload });
}

function getPexelsKey(): string {
  return (process.env.PEXELS_API_KEY ?? "").trim();
}

function getPixabayKey(): string {
  return (process.env.PIXABAY_API_KEY ?? "").trim();
}

function getUnsplashKey(): string {
  return (process.env.UNSPLASH_ACCESS_KEY ?? "").trim();
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === "AbortError") ||
    (err instanceof Error && err.name === "AbortError")
  );
}

async function fetchJsonWithTimeout(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<globalThis.Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }
  try {
    return await fetch(url, { headers, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", onExternalAbort);
  }
}

interface PexelsVideoFile {
  link?: string;
  width?: number;
  height?: number;
  file_type?: string;
  quality?: string;
}

interface PexelsVideo {
  id?: number;
  width?: number;
  height?: number;
  duration?: number;
  url?: string;
  image?: string;
  user?: { name?: string };
  video_files?: PexelsVideoFile[];
}

interface PexelsPhoto {
  id?: number;
  width?: number;
  height?: number;
  url?: string;
  alt?: string;
  photographer?: string;
  src?: {
    large?: string;
    large2x?: string;
    medium?: string;
    portrait?: string;
    landscape?: string;
  };
}

function pickBestPexelsVideoFile(
  files: PexelsVideoFile[] | undefined,
  orientation: StockMediaOrientation
): PexelsVideoFile | null {
  if (!Array.isArray(files) || files.length === 0) return null;
  const mp4s = files.filter(
    (f) => f.link && (!f.file_type || f.file_type.includes("mp4"))
  );
  if (mp4s.length === 0) return null;

  // Prefer HD-friendly ~720p-1080p files, avoiding massive 4K streams that stall export
  const targetShortSide = 720;
  const scored = mp4s
    .map((f) => {
      const w = Number(f.width ?? 0);
      const h = Number(f.height ?? 0);
      const shortSide = Math.min(w, h) || 720;
      const longSide = Math.max(w, h) || 1280;
      let score = 100 - Math.abs(shortSide - targetShortSide) / 15;
      if (longSide > 1920) score -= 50; // Penalize 4K/2.7K
      if (shortSide < 360) score -= 40; // Penalize tiny previews
      if (f.quality === "hd") score += 8;
      if (orientation === "portrait" && h >= w) score += 10;
      if (orientation === "landscape" && w >= h) score += 10;
      return { file: f, score };
    })
    .sort((a, b) => b.score - a.score);

  return scored[0]?.file ?? null;
}

async function searchPexels(
  query: string,
  type: "video" | "image" | "both",
  orientation: StockMediaOrientation,
  perPage: number,
  apiKey: string,
  signal?: AbortSignal
): Promise<{ items: StockMediaAsset[]; warning?: string }> {
  const items: StockMediaAsset[] = [];
  const warnings: string[] = [];
  const headers = { Authorization: apiKey };

  const tasks: Array<Promise<void>> = [];

  if (type === "video" || type === "both") {
    const count = type === "both" ? Math.max(2, Math.ceil(perPage / 2)) : perPage;
    const url = `https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&orientation=${orientation}&per_page=${count}`;
    tasks.push(
      (async () => {
        const res = await fetchJsonWithTimeout(url, headers, SEARCH_TIMEOUT_MS, signal);
        if (res.status === 429) {
          warnings.push("Pexels video rate limit reached (HTTP 429).");
          return;
        }
        if (!res.ok) {
          warnings.push(`Pexels video search failed (HTTP ${res.status}).`);
          return;
        }
        const data = (await res.json()) as { videos?: PexelsVideo[] };
        for (const v of data.videos ?? []) {
          const picked = pickBestPexelsVideoFile(v.video_files, orientation);
          if (!v.id || !picked?.link || !v.image) continue;
          items.push({
            id: `pexels_v_${v.id}`,
            provider: "pexels",
            type: "video",
            title: `${query} clip`,
            thumbnailUrl: v.image,
            mediaUrl: picked.link,
            width: Number(picked.width ?? v.width ?? 720),
            height: Number(picked.height ?? v.height ?? 1280),
            durationSec: typeof v.duration === "number" ? v.duration : undefined,
            authorName: v.user?.name?.trim() || "Pexels Creator",
            sourceUrl: v.url || "https://www.pexels.com",
          });
        }
      })()
    );
  }

  if (type === "image" || type === "both") {
    const count = type === "both" ? Math.max(2, Math.ceil(perPage / 2)) : perPage;
    const url = `https://api.pexels.com/v1/search?query=${encodeURIComponent(query)}&orientation=${orientation}&per_page=${count}`;
    tasks.push(
      (async () => {
        const res = await fetchJsonWithTimeout(url, headers, SEARCH_TIMEOUT_MS, signal);
        if (res.status === 429) {
          warnings.push("Pexels image rate limit reached (HTTP 429).");
          return;
        }
        if (!res.ok) {
          warnings.push(`Pexels image search failed (HTTP ${res.status}).`);
          return;
        }
        const data = (await res.json()) as { photos?: PexelsPhoto[] };
        for (const p of data.photos ?? []) {
          const mediaUrl =
            orientation === "portrait"
              ? p.src?.portrait || p.src?.large
              : orientation === "landscape"
                ? p.src?.landscape || p.src?.large
                : p.src?.large || p.src?.medium;
          const thumbUrl = p.src?.medium || mediaUrl;
          if (!p.id || !mediaUrl || !thumbUrl) continue;
          items.push({
            id: `pexels_i_${p.id}`,
            provider: "pexels",
            type: "image",
            title: p.alt?.trim() || `${query} photo`,
            thumbnailUrl: thumbUrl,
            mediaUrl,
            width: Number(p.width ?? 720),
            height: Number(p.height ?? 1280),
            authorName: p.photographer?.trim() || "Pexels Photographer",
            sourceUrl: p.url || "https://www.pexels.com",
          });
        }
      })()
    );
  }

  await Promise.all(tasks);
  return { items, warning: warnings.length > 0 ? warnings.join(" ") : undefined };
}

interface PixabayVideoRendition {
  url?: string;
  width?: number;
  height?: number;
  thumbnail?: string;
}

interface PixabayVideoHit {
  id?: number;
  tags?: string;
  duration?: number;
  user?: string;
  pageURL?: string;
  videos?: {
    large?: PixabayVideoRendition;
    medium?: PixabayVideoRendition;
    small?: PixabayVideoRendition;
    tiny?: PixabayVideoRendition;
  };
}

interface PixabayImageHit {
  id?: number;
  tags?: string;
  user?: string;
  pageURL?: string;
  webformatURL?: string;
  largeImageURL?: string;
  previewURL?: string;
  imageWidth?: number;
  imageHeight?: number;
}

async function searchPixabay(
  query: string,
  type: "video" | "image" | "both",
  orientation: StockMediaOrientation,
  perPage: number,
  apiKey: string,
  signal?: AbortSignal
): Promise<{ items: StockMediaAsset[]; warning?: string }> {
  const items: StockMediaAsset[] = [];
  const warnings: string[] = [];
  const pxOrientation = orientation === "portrait" ? "vertical" : orientation === "landscape" ? "horizontal" : "all";
  const tasks: Array<Promise<void>> = [];

  if (type === "video" || type === "both") {
    const count = Math.max(3, Math.min(15, type === "both" ? Math.ceil(perPage / 2) : perPage));
    const url = `https://pixabay.com/api/videos/?key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(query)}&per_page=${count}&safesearch=true`;
    tasks.push(
      (async () => {
        const res = await fetchJsonWithTimeout(url, {}, SEARCH_TIMEOUT_MS, signal);
        if (res.status === 429) {
          warnings.push("Pixabay video rate limit reached (HTTP 429).");
          return;
        }
        if (!res.ok) {
          warnings.push(`Pixabay video search failed (HTTP ${res.status}).`);
          return;
        }
        const data = (await res.json()) as { hits?: PixabayVideoHit[] };
        for (const hit of data.hits ?? []) {
          // Prefer medium/small (~720p-1080p) over large 4K
          const chosen = hit.videos?.medium?.url
            ? hit.videos.medium
            : hit.videos?.small?.url
              ? hit.videos.small
              : hit.videos?.large?.url
                ? hit.videos.large
                : hit.videos?.tiny;
          const mediaUrl = chosen?.url;
          const thumbUrl = chosen?.thumbnail || hit.videos?.small?.thumbnail || hit.videos?.tiny?.thumbnail;
          if (!hit.id || !mediaUrl || !thumbUrl) continue;
          items.push({
            id: `pixabay_v_${hit.id}`,
            provider: "pixabay",
            type: "video",
            title: hit.tags?.split(",").slice(0, 3).join(",").trim() || `${query} clip`,
            thumbnailUrl: thumbUrl,
            mediaUrl,
            width: Number(chosen?.width ?? 720),
            height: Number(chosen?.height ?? 1280),
            durationSec: typeof hit.duration === "number" ? hit.duration : undefined,
            authorName: hit.user?.trim() || "Pixabay Creator",
            sourceUrl: hit.pageURL || "https://pixabay.com",
          });
        }
      })()
    );
  }

  if (type === "image" || type === "both") {
    const count = Math.max(3, Math.min(15, type === "both" ? Math.ceil(perPage / 2) : perPage));
    const url = `https://pixabay.com/api/?key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(query)}&image_type=photo&orientation=${pxOrientation}&per_page=${count}&safesearch=true`;
    tasks.push(
      (async () => {
        const res = await fetchJsonWithTimeout(url, {}, SEARCH_TIMEOUT_MS, signal);
        if (res.status === 429) {
          warnings.push("Pixabay image rate limit reached (HTTP 429).");
          return;
        }
        if (!res.ok) {
          warnings.push(`Pixabay image search failed (HTTP ${res.status}).`);
          return;
        }
        const data = (await res.json()) as { hits?: PixabayImageHit[] };
        for (const hit of data.hits ?? []) {
          const mediaUrl = hit.largeImageURL || hit.webformatURL;
          const thumbUrl = hit.webformatURL || hit.previewURL || mediaUrl;
          if (!hit.id || !mediaUrl || !thumbUrl) continue;
          items.push({
            id: `pixabay_i_${hit.id}`,
            provider: "pixabay",
            type: "image",
            title: hit.tags?.split(",").slice(0, 3).join(",").trim() || `${query} photo`,
            thumbnailUrl: thumbUrl,
            mediaUrl,
            width: Number(hit.imageWidth ?? 720),
            height: Number(hit.imageHeight ?? 1280),
            authorName: hit.user?.trim() || "Pixabay Creator",
            sourceUrl: hit.pageURL || "https://pixabay.com",
          });
        }
      })()
    );
  }

  await Promise.all(tasks);
  return { items, warning: warnings.length > 0 ? warnings.join(" ") : undefined };
}

interface OpenverseResult {
  id?: string;
  title?: string;
  creator?: string;
  url?: string;
  thumbnail?: string;
  foreign_landing_url?: string;
  width?: number;
  height?: number;
  license?: string;
  license_version?: string;
}

async function searchOpenverse(
  query: string,
  orientation: StockMediaOrientation,
  perPage: number,
  signal?: AbortSignal
): Promise<{ items: StockMediaAsset[]; warning?: string }> {
  const aspectRatio =
    orientation === "portrait" ? "tall" : orientation === "landscape" ? "wide" : "square";
  const count = Math.max(1, Math.min(15, perPage));
  const url = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(query)}&page_size=${count}&aspect_ratio=${aspectRatio}`;

  const res = await fetchJsonWithTimeout(
    url,
    {
      Accept: "application/json",
      "User-Agent": "FrameVault/1.0 (+https://openverse.org)",
    },
    SEARCH_TIMEOUT_MS,
    signal
  );
  if (res.status === 429) {
    return { items: [], warning: "Openverse rate limit reached (HTTP 429)." };
  }
  if (!res.ok) {
    return { items: [], warning: `Openverse search failed (HTTP ${res.status}).` };
  }

  const data = (await res.json()) as { results?: OpenverseResult[] };
  const items: StockMediaAsset[] = [];

  for (const r of data.results ?? []) {
    if (!r.id) continue;
    const rawDirect = r.url || "";
    const rawThumb = r.thumbnail || "";
    const directAllowed = rawDirect ? validateProxyMediaUrl(rawDirect).ok : false;
    const thumbAllowed = rawThumb ? validateProxyMediaUrl(rawThumb).ok : false;

    // Prefer allowlisted direct URL, fall back to Openverse's own proxied thumbnail so 100% export cleanly
    const mediaUrl = directAllowed ? rawDirect : thumbAllowed ? rawThumb : "";
    const thumbnailUrl = thumbAllowed ? rawThumb : mediaUrl;
    if (!mediaUrl || !thumbnailUrl) continue;

    const licenseLabel = r.license
      ? `${r.license.toUpperCase()}${r.license_version ? ` ${r.license_version}` : ""}`
      : undefined;

    items.push({
      id: `openverse_i_${r.id}`,
      provider: "openverse",
      type: "image",
      title: r.title?.trim().slice(0, 80) || `${query} photo`,
      thumbnailUrl,
      mediaUrl,
      width: Number(r.width ?? 720),
      height: Number(r.height ?? 1080),
      authorName: r.creator?.trim() || "Openverse Contributor",
      sourceUrl: r.foreign_landing_url || "https://openverse.org",
      license: licenseLabel,
    });
  }

  return { items };
}

interface UnsplashPhoto {
  id?: string;
  description?: string | null;
  alt_description?: string | null;
  width?: number;
  height?: number;
  urls?: {
    regular?: string;
    small?: string;
    thumb?: string;
  };
  links?: {
    html?: string;
    download_location?: string;
  };
  user?: {
    name?: string;
  };
}

async function searchUnsplash(
  query: string,
  orientation: StockMediaOrientation,
  perPage: number,
  apiKey: string,
  signal?: AbortSignal
): Promise<{ items: StockMediaAsset[]; warning?: string }> {
  const budget = unsplashLimiter.canRequest();
  if (!budget.allowed) {
    return { items: [], warning: budget.reason };
  }

  const unOrientation =
    orientation === "portrait" ? "portrait" : orientation === "landscape" ? "landscape" : "squarish";
  const count = Math.max(1, Math.min(15, perPage));
  const url = `https://api.unsplash.com/search/photos?query=${encodeURIComponent(query)}&per_page=${count}&orientation=${unOrientation}`;

  const res = await fetchJsonWithTimeout(
    url,
    {
      Authorization: `Client-ID ${apiKey}`,
      "Accept-Version": "v1",
    },
    SEARCH_TIMEOUT_MS,
    signal
  );
  unsplashLimiter.recordRequest(res.headers.get("x-ratelimit-remaining"), res.status);

  if (res.status === 429) {
    return { items: [], warning: "Unsplash rate limit reached (HTTP 429) — serving keyless Openverse instead." };
  }
  if (!res.ok) {
    return { items: [], warning: `Unsplash search failed (HTTP ${res.status}).` };
  }

  const data = (await res.json()) as { results?: UnsplashPhoto[] };
  const items: StockMediaAsset[] = [];

  for (const p of data.results ?? []) {
    const mediaUrl = p.urls?.regular || p.urls?.small;
    const thumbnailUrl = p.urls?.small || p.urls?.thumb || mediaUrl;
    if (!p.id || !mediaUrl || !thumbnailUrl) continue;
    const downloadLoc =
      typeof p.links?.download_location === "string" && validateUnsplashDownloadUrl(p.links.download_location).ok
        ? p.links.download_location
        : undefined;
    items.push({
      id: `unsplash_i_${p.id}`,
      provider: "unsplash",
      type: "image",
      title: (p.alt_description || p.description || `${query} photo`).trim().slice(0, 80),
      thumbnailUrl,
      mediaUrl,
      width: Number(p.width ?? 1080),
      height: Number(p.height ?? 1350),
      authorName: p.user?.name?.trim() || "Unsplash Photographer",
      sourceUrl: p.links?.html || "https://unsplash.com",
      license: "Unsplash License",
      ...(downloadLoc ? { downloadLocation: downloadLoc } : {}),
    });
  }

  return { items };
}

/**
 * Triggers Unsplash's required download_location tracking ping server-side
 * without ever exposing UNSPLASH_ACCESS_KEY to the browser.
 */
export async function handleUnsplashDownload(req: Request, res: Response): Promise<void> {
  const unsplashKey = getUnsplashKey();
  if (!unsplashKey) {
    res.status(200).json({ ok: false, skipped: "not_configured" });
    return;
  }

  const body = req.body as { downloadLocation?: unknown } | undefined;
  const rawUrl = typeof body?.downloadLocation === "string" ? body.downloadLocation : "";
  const validated = validateUnsplashDownloadUrl(rawUrl);
  if (!validated.ok) {
    res.status(400).json({ error: "INVALID_DOWNLOAD_LOCATION", message: validated.error });
    return;
  }

  const budget = unsplashLimiter.canRequest();
  if (!budget.allowed) {
    res.status(200).json({ ok: false, skipped: "rate_budget" });
    return;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  const onClose = () => {
    if (!res.writableEnded) {
      controller.abort();
    }
  };
  res.on("close", onClose);
  try {
    const resp = await fetch(validated.url, {
      method: "GET",
      redirect: "manual",
      headers: {
        Authorization: `Client-ID ${unsplashKey}`,
        "Accept-Version": "v1",
      },
      signal: controller.signal,
    });
    unsplashLimiter.recordRequest(resp.headers.get("x-ratelimit-remaining"), resp.status);
    if (!controller.signal.aborted && !res.writableEnded && !res.headersSent) {
      res.status(200).json({ ok: resp.ok, status: resp.status });
    }
  } catch {
    if (!controller.signal.aborted && !res.writableEnded && !res.headersSent) {
      res.status(200).json({ ok: false, skipped: "upstream_error" });
    }
  } finally {
    clearTimeout(timer);
    res.off("close", onClose);
  }
}

export function handleMediaStatus(_req: Request, res: Response): void {
  const payload: MediaStatusResponse = {
    pexels: Boolean(getPexelsKey()),
    pixabay: Boolean(getPixabayKey()),
    unsplash: Boolean(getUnsplashKey()),
    openverse: true,
  };
  res.json(payload);
}

export async function handleMediaSearch(req: Request, res: Response): Promise<void> {
  const pexelsKey = getPexelsKey();
  const pixabayKey = getPixabayKey();
  const unsplashKey = getUnsplashKey();

  const rawQ = typeof req.query.q === "string" ? req.query.q.trim() : "";
  if (!rawQ) {
    res.status(400).json({ error: "INVALID_QUERY", message: "Search query 'q' is required." });
    return;
  }
  const query = rawQ.slice(0, 120);

  const rawType = typeof req.query.type === "string" ? req.query.type.toLowerCase() : "both";
  const type: "video" | "image" | "both" =
    rawType === "video" || rawType === "image" ? rawType : "both";

  const rawOrientation =
    typeof req.query.orientation === "string" ? req.query.orientation.toLowerCase() : "portrait";
  const orientation: StockMediaOrientation =
    rawOrientation === "square" || rawOrientation === "landscape" ? rawOrientation : "portrait";

  const parsedPerPage = Number(req.query.perPage ?? 8);
  const perPage = Math.max(1, Math.min(15, Number.isFinite(parsedPerPage) ? Math.round(parsedPerPage) : 8));

  const normalizedCacheQuery = query.toLowerCase().replace(/\s+/g, " ").trim();
  const cacheKey = `${normalizedCacheQuery}|${type}|${orientation}|${perPage}`;
  const cached = getCachedSearch(cacheKey);
  if (cached) {
    res.json({ ...cached, cached: true });
    return;
  }

  const reqAbortController = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) {
      reqAbortController.abort();
    }
  };
  res.on("close", onClose);

  try {
    const providersUsed: StockMediaProvider[] = [];
    const warnings: string[] = [];
    const tasks: Array<Promise<{ items: StockMediaAsset[]; warning?: string }>> = [];

    if (pexelsKey) {
      providersUsed.push("pexels");
      tasks.push(
        searchPexels(query, type, orientation, perPage, pexelsKey, reqAbortController.signal).catch((err) => ({
          items: [],
          warning: isAbortError(err)
            ? "Pexels search timed out after 10s."
            : "Pexels search failed upstream.",
        }))
      );
    }
    if (pixabayKey) {
      providersUsed.push("pixabay");
      tasks.push(
        searchPixabay(query, type, orientation, perPage, pixabayKey, reqAbortController.signal).catch((err) => ({
          items: [],
          warning: isAbortError(err)
            ? "Pixabay search timed out after 10s."
            : "Pixabay search failed upstream.",
        }))
      );
    }

    // Unsplash & keyless Openverse serve images cleanly on "image" or "both" (or when no video keys exist)
    const includePhotos = type === "image" || type === "both" || (!pexelsKey && !pixabayKey);
    if (includePhotos && unsplashKey) {
      const budget = unsplashLimiter.canRequest();
      if (budget.allowed) {
        providersUsed.push("unsplash");
        tasks.push(
          searchUnsplash(query, orientation, perPage, unsplashKey, reqAbortController.signal).catch((err) => ({
            items: [],
            warning: isAbortError(err)
              ? "Unsplash search timed out after 10s."
              : "Unsplash search failed upstream.",
          }))
        );
      } else if (budget.reason) {
        warnings.push(budget.reason);
      }
    }
    if (includePhotos) {
      providersUsed.push("openverse");
      tasks.push(
        searchOpenverse(query, orientation, perPage, reqAbortController.signal).catch((err) => ({
          items: [],
          warning: isAbortError(err)
            ? "Openverse search timed out after 10s."
            : "Openverse search failed upstream.",
        }))
      );
    }

    if (type === "video" && !pexelsKey && !pixabayKey) {
      warnings.push("No video API key set (PEXELS_API_KEY / PIXABAY_API_KEY) — showing keyless Openverse photos instead.");
    }

    const settled = await Promise.all(tasks);
    if (reqAbortController.signal.aborted || res.writableEnded || res.headersSent) {
      return;
    }

    const merged: StockMediaAsset[] = [];
    const seenIds = new Set<string>();
    const seenUrls = new Set<string>();

    for (const bucket of settled) {
      if (bucket.warning) warnings.push(bucket.warning);
      for (const item of bucket.items) {
        if (seenIds.has(item.id) || seenUrls.has(item.mediaUrl)) continue;
        seenIds.add(item.id);
        seenUrls.add(item.mediaUrl);
        merged.push(item);
      }
    }

    // Keep up to 30 unique items across providers when perPage is 15
    const sorted = merged.slice(0, Math.min(30, perPage * 2));

    if (sorted.length === 0 && warnings.length > 0 && warnings.every((w) => /429/.test(w))) {
      res.status(429).json({
        error: "RATE_LIMITED",
        message: warnings.join(" "),
      });
      return;
    }

    if (sorted.length === 0 && warnings.length > 0 && warnings.every((w) => /failed|timed out/i.test(w))) {
      res.status(502).json({
        error: "UPSTREAM_ERROR",
        message: warnings.join(" "),
      });
      return;
    }

    const payload: MediaSearchResponse = {
      query,
      results: sorted,
      providersUsed,
      ...(warnings.length > 0 ? { warnings } : {}),
    };
    if (sorted.length > 0) {
      setCachedSearch(cacheKey, payload);
    }
    res.json(payload);
  } finally {
    res.off("close", onClose);
  }
}

/**
 * Lightweight streaming proxy strictly allowlisted to trusted Pexels/Pixabay CDN hosts
 * so HTML5 Canvas videoExporter.ts never hits a tainted-canvas SecurityError.
 */
export async function handleMediaProxy(req: Request, res: Response): Promise<void> {
  const rawUrl = typeof req.query.url === "string" ? req.query.url : "";
  const validated = validateProxyMediaUrl(rawUrl);
  if (!validated.ok) {
    res.status(400).json({ error: "INVALID_PROXY_URL", message: validated.error });
    return;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROXY_TIMEOUT_MS);

  let activeStream: Readable | null = null;
  let streaming = false;

  const onClose = () => {
    if (!res.writableEnded) {
      controller.abort();
      if (activeStream && !activeStream.destroyed) {
        activeStream.destroy();
      }
    }
  };
  res.on("close", onClose);

  try {
    const upstreamHeaders: Record<string, string> = {};
    if (typeof req.headers.range === "string" && /^bytes=\d*-\d*$/.test(req.headers.range)) {
      upstreamHeaders.Range = req.headers.range;
    }

    let currentUrl = validated.url;
    let upstream: globalThis.Response | null = null;
    for (let hop = 0; hop <= 3; hop++) {
      const resp = await fetch(currentUrl, {
        headers: upstreamHeaders,
        redirect: "manual",
        signal: controller.signal,
      });

      if (resp.status >= 300 && resp.status < 400) {
        const location = resp.headers.get("location");
        if (!location) {
          res.status(502).json({ error: "INVALID_REDIRECT", message: "Upstream redirect missing location." });
          return;
        }
        const resolved = new URL(location, currentUrl).toString();
        const hopCheck = validateProxyMediaUrl(resolved);
        if (!hopCheck.ok) {
          res.status(400).json({ error: "INVALID_REDIRECT_HOST", message: hopCheck.error });
          return;
        }
        currentUrl = hopCheck.url;
        continue;
      }

      upstream = resp;
      break;
    }
    clearTimeout(timer);

    if (!upstream) {
      res.status(502).json({ error: "TOO_MANY_REDIRECTS", message: "Upstream media redirected too many times." });
      return;
    }

    if (!upstream.ok && upstream.status !== 206) {
      res.status(upstream.status === 429 ? 429 : 502).json({
        error: "PROXY_UPSTREAM_ERROR",
        message: `Media host returned HTTP ${upstream.status}.`,
      });
      return;
    }

    const contentType = upstream.headers.get("content-type") || "application/octet-stream";
    if (!/^(image|video)\//i.test(contentType)) {
      res.status(400).json({
        error: "UNSUPPORTED_CONTENT_TYPE",
        message: "Proxied resource must be an image or video.",
      });
      return;
    }

    res.status(upstream.status);
    res.setHeader("Content-Type", contentType);
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.setHeader("X-Content-Type-Options", "nosniff");

    const contentLength = upstream.headers.get("content-length");
    if (contentLength) res.setHeader("Content-Length", contentLength);
    const contentRange = upstream.headers.get("content-range");
    if (contentRange) res.setHeader("Content-Range", contentRange);
    const acceptRanges = upstream.headers.get("accept-ranges");
    if (acceptRanges) res.setHeader("Accept-Ranges", acceptRanges);

    if (!upstream.body) {
      res.end();
      return;
    }

    const nodeStream = Readable.fromWeb(upstream.body as unknown as NodeWebReadableStream);
    activeStream = nodeStream;
    streaming = true;

    const cleanup = () => {
      res.off("close", onClose);
      res.off("finish", cleanup);
      res.off("close", cleanup);
      nodeStream.off("end", cleanup);
      nodeStream.off("error", onStreamError);
    };

    const onStreamError = () => {
      cleanup();
      if (!res.headersSent) {
        res.status(502).end();
      } else {
        res.destroy();
      }
    };

    nodeStream.on("error", onStreamError);
    nodeStream.on("end", cleanup);
    res.on("finish", cleanup);
    res.on("close", cleanup);
    nodeStream.pipe(res);
  } catch (err) {
    clearTimeout(timer);
    if (!res.headersSent) {
      if (isAbortError(err)) {
        res.status(504).json({ error: "PROXY_TIMEOUT", message: "Upstream media stream timed out." });
      } else {
        res.status(502).json({ error: "PROXY_FAILED", message: "Failed to stream upstream media." });
      }
    }
  } finally {
    if (!streaming) {
      res.off("close", onClose);
    }
  }
}

export type { StockMediaType };
