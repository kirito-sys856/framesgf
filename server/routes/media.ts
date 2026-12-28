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
import { validateProxyMediaUrl } from "../../src/core/mediaKeywords.ts";

const SEARCH_TIMEOUT_MS = 10_000;
const PROXY_TIMEOUT_MS = 15_000;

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

async function fetchJsonWithTimeout(url: string, headers: Record<string, string>, timeoutMs: number): Promise<globalThis.Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { headers, signal: controller.signal });
  } finally {
    clearTimeout(timer);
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
  apiKey: string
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
        const res = await fetchJsonWithTimeout(url, headers, SEARCH_TIMEOUT_MS);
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
        const res = await fetchJsonWithTimeout(url, headers, SEARCH_TIMEOUT_MS);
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
  apiKey: string
): Promise<{ items: StockMediaAsset[]; warning?: string }> {
  const items: StockMediaAsset[] = [];
  const warnings: string[] = [];
  const pxOrientation = orientation === "portrait" ? "vertical" : orientation === "landscape" ? "horizontal" : "all";
  const tasks: Array<Promise<void>> = [];

  if (type === "video" || type === "both") {
    const count = Math.max(3, Math.min(12, type === "both" ? Math.ceil(perPage / 2) : perPage));
    const url = `https://pixabay.com/api/videos/?key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(query)}&per_page=${count}&safesearch=true`;
    tasks.push(
      (async () => {
        const res = await fetchJsonWithTimeout(url, {}, SEARCH_TIMEOUT_MS);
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
    const count = Math.max(3, Math.min(12, type === "both" ? Math.ceil(perPage / 2) : perPage));
    const url = `https://pixabay.com/api/?key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(query)}&image_type=photo&orientation=${pxOrientation}&per_page=${count}&safesearch=true`;
    tasks.push(
      (async () => {
        const res = await fetchJsonWithTimeout(url, {}, SEARCH_TIMEOUT_MS);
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
  perPage: number
): Promise<{ items: StockMediaAsset[]; warning?: string }> {
  const aspectRatio =
    orientation === "portrait" ? "tall" : orientation === "landscape" ? "wide" : "square";
  const count = Math.max(1, Math.min(12, perPage));
  const url = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(query)}&page_size=${count}&aspect_ratio=${aspectRatio}`;

  const res = await fetchJsonWithTimeout(
    url,
    {
      Accept: "application/json",
      "User-Agent": "FrameVault/1.0 (+https://openverse.org)",
    },
    SEARCH_TIMEOUT_MS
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
  };
  user?: {
    name?: string;
  };
}

async function searchUnsplash(
  query: string,
  orientation: StockMediaOrientation,
  perPage: number,
  apiKey: string
): Promise<{ items: StockMediaAsset[]; warning?: string }> {
  const unOrientation =
    orientation === "portrait" ? "portrait" : orientation === "landscape" ? "landscape" : "squarish";
  const count = Math.max(1, Math.min(12, perPage));
  const url = `https://api.unsplash.com/search/photos?query=${encodeURIComponent(query)}&per_page=${count}&orientation=${unOrientation}`;

  const res = await fetchJsonWithTimeout(
    url,
    {
      Authorization: `Client-ID ${apiKey}`,
      "Accept-Version": "v1",
    },
    SEARCH_TIMEOUT_MS
  );
  if (res.status === 429) {
    return { items: [], warning: "Unsplash rate limit reached (HTTP 429)." };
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
    });
  }

  return { items };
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
  const perPage = Math.max(1, Math.min(12, Number.isFinite(parsedPerPage) ? Math.round(parsedPerPage) : 8));

  const providersUsed: StockMediaProvider[] = [];
  const warnings: string[] = [];
  const tasks: Array<Promise<{ items: StockMediaAsset[]; warning?: string }>> = [];

  if (pexelsKey) {
    providersUsed.push("pexels");
    tasks.push(
      searchPexels(query, type, orientation, perPage, pexelsKey).catch((err) => ({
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
      searchPixabay(query, type, orientation, perPage, pixabayKey).catch((err) => ({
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
    providersUsed.push("unsplash");
    tasks.push(
      searchUnsplash(query, orientation, perPage, unsplashKey).catch((err) => ({
        items: [],
        warning: isAbortError(err)
          ? "Unsplash search timed out after 10s."
          : "Unsplash search failed upstream.",
      }))
    );
  }
  if (includePhotos) {
    providersUsed.push("openverse");
    tasks.push(
      searchOpenverse(query, orientation, perPage).catch((err) => ({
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

  // Interleave videos/providers slightly while respecting cap
  const sorted = merged.slice(0, Math.min(24, perPage * 2));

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
  res.json(payload);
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

  const onClose = () => {
    if (!res.writableEnded) {
      controller.abort();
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
    nodeStream.on("error", () => {
      if (!res.headersSent) {
        res.status(502).end();
      } else {
        res.destroy();
      }
    });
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
    res.off("close", onClose);
  }
}

export type { StockMediaType };
