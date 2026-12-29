import type { Request, Response } from "express";

const LRCLIB_BASE_URL = "https://lrclib.net/api";
const LRCLIB_USER_AGENT = "FrameVault/2.0.0 (local-creator-studio)";
const LYRICS_TIMEOUT_MS = 10_000;
const LYRICS_CACHE_TTL_MS = 15 * 60_000;
const LYRICS_CACHE_MAX_ENTRIES = 50;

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

interface LrclibRawRecord {
  id?: unknown;
  trackName?: unknown;
  name?: unknown;
  artistName?: unknown;
  albumName?: unknown;
  duration?: unknown;
  instrumental?: unknown;
  syncedLyrics?: unknown;
  plainLyrics?: unknown;
}

const lyricsCache = new Map<string, { expiresAt: number; payload: LyricsSearchResponse }>();

function getCachedLyrics(key: string): LyricsSearchResponse | null {
  const entry = lyricsCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    lyricsCache.delete(key);
    return null;
  }
  return entry.payload;
}

function setCachedLyrics(key: string, payload: LyricsSearchResponse): void {
  if (lyricsCache.size >= LYRICS_CACHE_MAX_ENTRIES) {
    const oldest = lyricsCache.keys().next().value;
    if (oldest) lyricsCache.delete(oldest);
  }
  lyricsCache.set(key, {
    expiresAt: Date.now() + LYRICS_CACHE_TTL_MS,
    payload,
  });
}

function clampQueryText(raw: unknown, maxLen = 160): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/\s+/g, " ").trim().slice(0, maxLen);
}

function parseOptionalDurationSec(raw: unknown): number | undefined {
  if (typeof raw !== "string" && typeof raw !== "number") return undefined;
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0 || num > 7_200) return undefined;
  return Math.round(num);
}

/** Splits `"Artist - Track"` queries cleanly so `/api/get` can run before falling back to `/api/search`. */
export function parseArtistTrackQuery(q: string): { artist?: string; track?: string } {
  const cleaned = clampQueryText(q);
  if (!cleaned) return {};
  const parts = cleaned.split(/\s+[-–—]\s+/);
  if (parts.length >= 2) {
    const artist = parts[0].trim();
    const track = parts.slice(1).join(" - ").trim();
    if (artist.length >= 2 && track.length >= 2) {
      return { artist, track };
    }
  }
  return {};
}

export function normalizeLrclibRecord(raw: unknown): LyricsSearchMatch | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as LrclibRawRecord;
  if (rec.instrumental === true) return null;

  const idNum = Number(rec.id);
  const id = Number.isFinite(idNum) && idNum > 0 ? Math.round(idNum) : 0;
  const trackName = clampQueryText(rec.trackName ?? rec.name, 200);
  const artistName = clampQueryText(rec.artistName, 200);
  const albumName = clampQueryText(rec.albumName, 200);
  const durNum = Number(rec.duration);
  const durationSec = Number.isFinite(durNum) && durNum > 0 ? Math.round(durNum) : 0;

  const syncedLyrics =
    typeof rec.syncedLyrics === "string" && rec.syncedLyrics.trim().length > 0
      ? rec.syncedLyrics.replace(/\r\n/g, "\n").trim()
      : null;
  const plainLyrics =
    typeof rec.plainLyrics === "string" && rec.plainLyrics.trim().length > 0
      ? rec.plainLyrics.replace(/\r\n/g, "\n").trim()
      : null;

  if (!syncedLyrics && !plainLyrics) return null;
  if (!trackName && !artistName) return null;

  return {
    id,
    trackName: trackName || "Unknown Track",
    artistName: artistName || "Unknown Artist",
    albumName,
    durationSec,
    hasSynced: Boolean(syncedLyrics),
    syncedLyrics,
    plainLyrics,
  };
}

export function rankLyricsMatches(
  records: unknown[],
  targetDurationSec?: number
): LyricsSearchMatch[] {
  const seenIds = new Set<string>();
  const normalized: LyricsSearchMatch[] = [];

  for (const raw of records) {
    const item = normalizeLrclibRecord(raw);
    if (!item) continue;
    const dedupeKey = item.id > 0 ? `id:${item.id}` : `${item.artistName}|${item.trackName}|${item.durationSec}`;
    if (seenIds.has(dedupeKey)) continue;
    seenIds.add(dedupeKey);
    normalized.push(item);
  }

  return normalized.sort((a, b) => {
    if (a.hasSynced !== b.hasSynced) return a.hasSynced ? -1 : 1;
    if (typeof targetDurationSec === "number" && a.durationSec > 0 && b.durationSec > 0) {
      const diffA = Math.abs(a.durationSec - targetDurationSec);
      const diffB = Math.abs(b.durationSec - targetDurationSec);
      if (diffA !== diffB) return diffA - diffB;
    }
    return 0;
  });
}

async function fetchLrclibJson(
  url: URL,
  signal: AbortSignal
): Promise<{ status: number; data: unknown }> {
  const resp = await fetch(url.toString(), {
    method: "GET",
    signal,
    headers: {
      Accept: "application/json",
      "User-Agent": LRCLIB_USER_AGENT,
    },
  });

  if (resp.status === 404) {
    return { status: 404, data: null };
  }
  if (!resp.ok) {
    return { status: resp.status, data: null };
  }

  const data = await resp.json().catch(() => null);
  return { status: resp.status, data };
}

export async function handleLyricsSearch(req: Request, res: Response): Promise<void> {
  const qRaw = clampQueryText(req.query.q);
  const artistParam = clampQueryText(req.query.artist);
  const trackParam = clampQueryText(req.query.track);
  const durationSec = parseOptionalDurationSec(req.query.durationSec);

  const parsedFromQ = !artistParam && !trackParam ? parseArtistTrackQuery(qRaw) : {};
  const artist = artistParam || parsedFromQ.artist || "";
  const track = trackParam || parsedFromQ.track || "";
  const searchQuery = qRaw || [artist, track].filter(Boolean).join(" ").trim();

  if (!searchQuery && !(artist && track)) {
    res.status(400).json({
      matches: [],
      error: "INVALID_QUERY",
      message: "Provide a song query (q) or artist and track names.",
    } satisfies LyricsSearchResponse);
    return;
  }

  const cacheKey = `${artist.toLowerCase()}|${track.toLowerCase()}|${searchQuery.toLowerCase()}|${durationSec ?? ""}`;
  const cached = getCachedLyrics(cacheKey);
  if (cached) {
    res.json({ ...cached, cached: true });
    return;
  }

  const controller = new AbortController();
  let clientClosed = false;
  const onClose = () => {
    if (!res.writableEnded) {
      clientClosed = true;
      controller.abort();
    }
  };
  res.on("close", onClose);
  const timeout = setTimeout(() => controller.abort(), LYRICS_TIMEOUT_MS);

  try {
    let matches: LyricsSearchMatch[] = [];
    let lastStatus = 200;

    // 1. Prefer exact /api/get when artist + track are known
    if (artist && track) {
      const getUrl = new URL(`${LRCLIB_BASE_URL}/get`);
      getUrl.searchParams.set("artist_name", artist);
      getUrl.searchParams.set("track_name", track);
      if (durationSec) {
        getUrl.searchParams.set("duration", String(durationSec));
      }

      const exact = await fetchLrclibJson(getUrl, controller.signal);
      lastStatus = exact.status;
      if (exact.status === 429) {
        res.status(429).json({
          matches: [],
          error: "RATE_LIMITED",
          message: "LRCLIB rate limit reached. Try again shortly or use Tap to Sync.",
        } satisfies LyricsSearchResponse);
        return;
      }
      if (exact.status === 200 && exact.data) {
        matches = rankLyricsMatches([exact.data], durationSec);
      }
    }

    // 2. Fall back to /api/search?q=... if /api/get missed or returned 404 (or lacked syncedLyrics)
    const hasSyncedExact = matches.some((m) => m.hasSynced);
    if (!hasSyncedExact && searchQuery) {
      const searchUrl = new URL(`${LRCLIB_BASE_URL}/search`);
      searchUrl.searchParams.set("q", searchQuery);

      const searched = await fetchLrclibJson(searchUrl, controller.signal);
      lastStatus = searched.status;
      if (searched.status === 429) {
        res.status(429).json({
          matches: [],
          error: "RATE_LIMITED",
          message: "LRCLIB rate limit reached. Try again shortly or use Tap to Sync.",
        } satisfies LyricsSearchResponse);
        return;
      }
      if (searched.status === 200 && Array.isArray(searched.data)) {
        const combined = [...matches, ...searched.data];
        matches = rankLyricsMatches(combined, durationSec);
      } else if (searched.status >= 500 && matches.length === 0) {
        res.status(502).json({
          matches: [],
          error: "UPSTREAM_ERROR",
          message: `LRCLIB returned HTTP ${searched.status}. Try again or use Tap to Sync.`,
        } satisfies LyricsSearchResponse);
        return;
      }
    }

    if (matches.length === 0 && lastStatus >= 500) {
      res.status(502).json({
        matches: [],
        error: "UPSTREAM_ERROR",
        message: `LRCLIB returned HTTP ${lastStatus}. Try again or use Tap to Sync.`,
      } satisfies LyricsSearchResponse);
      return;
    }

    const payload: LyricsSearchResponse = { matches };
    setCachedLyrics(cacheKey, payload);
    res.json({ ...payload, cached: false });
  } catch (err: unknown) {
    if (clientClosed) return;
    const isAbort = err instanceof Error && err.name === "AbortError";
    if (isAbort) {
      res.status(504).json({
        matches: [],
        error: "TIMEOUT",
        message: "Lyrics lookup timed out after 10s. Paste lyrics or use Tap to Sync.",
      } satisfies LyricsSearchResponse);
      return;
    }
    res.status(502).json({
      matches: [],
      error: "UPSTREAM_ERROR",
      message: "Could not reach LRCLIB right now. Paste lyrics or use Tap to Sync.",
    } satisfies LyricsSearchResponse);
  } finally {
    clearTimeout(timeout);
    res.off("close", onClose);
  }
}
