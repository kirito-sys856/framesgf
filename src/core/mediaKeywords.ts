export const ALLOWED_MEDIA_PROXY_HOSTS = [
  "images.pexels.com",
  "videos.pexels.com",
  "cdn.pixabay.com",
  "pixabay.com",
  "images.unsplash.com",
  "api.openverse.org",
  "openverse.org",
  "live.staticflickr.com",
  "upload.wikimedia.org",
  "images.rawpixel.com",
  "cdn.stocksnap.io",
  "burst.shopifycdn.com",
  "images.stockcake.com",
] as const;

const ALLOWED_HOST_SET = new Set<string>(ALLOWED_MEDIA_PROXY_HOSTS);

const FILLER_PHRASES = [
  /\bwide\s+shots?\s+of\b/gi,
  /\bclose[\s-]*ups?\s+of\b/gi,
  /\bmedium\s+shots?\s+of\b/gi,
  /\baerial\s+shots?\s+of\b/gi,
  /\bestablishing\s+shots?\s+of\b/gi,
  /\bmatch\s+footage\s+motion\s+to\s+beat\b/gi,
  /\bgraded\s+with\b/gi,
  /\bslow[\s-]*motion\b/gi,
  /\bhigh[\s-]*contrast\b/gi,
  /\bcut\s+on\s+beat\b/gi,
  /\bcut\s+to\b/gi,
  /\bfading\s+into\b/gi,
  /\btransitioning\s+to\b/gi,
  /\bfeaturing\b/gi,
  /\bshot\s+on\b/gi,
];

const STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "but",
  "of",
  "in",
  "on",
  "at",
  "to",
  "for",
  "with",
  "from",
  "into",
  "over",
  "under",
  "through",
  "between",
  "while",
  "as",
  "by",
  "is",
  "are",
  "was",
  "were",
  "be",
  "this",
  "that",
  "these",
  "those",
  "your",
  "their",
  "its",
  "our",
  "cinematic",
  "aesthetic",
  "moody",
  "vibe",
  "vibes",
  "style",
  "styled",
  "shot",
  "shots",
  "clip",
  "clips",
  "video",
  "videos",
  "footage",
  "frame",
  "frames",
  "scene",
  "scenes",
  "visual",
  "visuals",
  "concept",
  "grade",
  "graded",
  "color",
  "palette",
  "look",
  "feel",
  "dynamic",
  "dramatic",
  "subtle",
  "soft",
  "heavy",
  "fast",
  "slow",
  "quick",
  "rapid",
  "steady",
  "beat",
  "beats",
  "rhythm",
  "sync",
  "synced",
  "energy",
  "camera",
  "zoom",
  "pan",
  "push",
  "pull",
  "cut",
  "cuts",
  "transition",
  "overlay",
  "text",
  "title",
  "caption",
  "intro",
  "verse",
  "build",
  "drop",
  "outro",
]);

// Literal equipment/performance nouns that produce cheesy off-vibe stock photos
// unless explicitly requested in the query context.
const OFF_VIBE_NOUNS = new Set([
  "camera",
  "cameras",
  "microphone",
  "microphones",
  "mic",
  "concert",
  "concerts",
  "singer",
  "singers",
  "vocalist",
  "stage",
  "turntable",
  "headphones",
  "speaker",
  "speakers",
  "tripod",
  "studio",
  "band",
  "guitarist",
  "drummer",
  "selfie",
  "crowd",
]);

const ATMOSPHERIC_FALLBACK_TERMS = [
  "night street",
  "rain window",
  "fog silhouette",
  "empty hallway",
  "film grain",
  "soft lighting",
] as const;

export interface GroupedClipQuery {
  query: string;
  clipIds: string[];
}

/**
 * Pure-code converter turning a Song Director visualConcept + moodTags into a crisp
 * 2-4 word atmospheric stock media search query (0 API calls).
 */
export function buildSegmentSearchQuery(
  visualConcept: string,
  moodTags: string[] = [],
  fallbackMood = "night street lighting",
  options?: { allowLiteralNouns?: boolean }
): string {
  let cleaned = visualConcept || "";
  for (const re of FILLER_PHRASES) {
    cleaned = cleaned.replace(re, " ");
  }

  const allowLiteral = Boolean(options?.allowLiteralNouns);
  const rawTokens = cleaned
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .map((t) => t.replace(/^-+|-+$/g, ""))
    .filter(
      (t) =>
        t.length >= 3 &&
        !STOP_WORDS.has(t) &&
        !/^\d+$/.test(t) &&
        (allowLiteral || !OFF_VIBE_NOUNS.has(t))
    );

  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const token of rawTokens) {
    if (seen.has(token)) continue;
    seen.add(token);
    deduped.push(token);
    if (deduped.length >= 4) break;
  }

  if (deduped.length < 2) {
    const moodTokens = [...moodTags, fallbackMood]
      .join(" ")
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !STOP_WORDS.has(t) && !OFF_VIBE_NOUNS.has(t));

    for (const token of moodTokens) {
      if (seen.has(token)) continue;
      seen.add(token);
      deduped.push(token);
      if (deduped.length >= 3) break;
    }
  }

  if (deduped.length === 0) {
    return fallbackMood.trim() || ATMOSPHERIC_FALLBACK_TERMS[0];
  }

  return deduped.slice(0, 4).join(" ");
}

/**
 * Returns a broader moody atmospheric fallback query for retry when a specific query yields 0 hits.
 */
export function buildMoodFallbackQuery(moodTags: string[] = [], bucketIndex = 0): string {
  const moodClean = moodTags
    .map((t) => t.toLowerCase().replace(/[^a-z0-9\s]/g, " ").trim())
    .filter((t) => t.length >= 3 && !STOP_WORDS.has(t) && !OFF_VIBE_NOUNS.has(t))
    .slice(0, 2);
  const atm = ATMOSPHERIC_FALLBACK_TERMS[Math.abs(bucketIndex) % ATMOSPHERIC_FALLBACK_TERMS.length];
  return [...moodClean, atm].join(" ").split(/\s+/).slice(0, 4).join(" ");
}

/**
 * Groups timeline video clips by normalized unique search query so beat-synced sub-cuts
 * sharing the same segment concept only fire ONE stock search request instead of 1 per clip.
 */
export function groupClipsByUniqueQuery(
  clips: Array<{ id: string; label: string; params: Record<string, string | number | boolean | null> }>,
  moodTags: string[] = [],
  fallbackMood = "night street lighting"
): GroupedClipQuery[] {
  const map = new Map<string, GroupedClipQuery>();
  for (const clip of clips) {
    const concept = String(clip.params.note ?? clip.label ?? "");
    const query = buildSegmentSearchQuery(concept, moodTags, fallbackMood);
    const key = query.toLowerCase().trim();
    const existing = map.get(key);
    if (existing) {
      existing.clipIds.push(clip.id);
    } else {
      map.set(key, { query, clipIds: [clip.id] });
    }
  }
  return Array.from(map.values());
}

/**
 * Distributes candidate stock assets across matching clip IDs round-robin,
 * strongly preferring unused unique assets before repeating any item.
 */
export function distributeAssetsRoundRobin<T extends { id: string }>(
  clipIds: string[],
  candidates: T[],
  usedIds: Set<string>
): Array<{ clipId: string; asset: T }> {
  if (clipIds.length === 0 || candidates.length === 0) return [];
  const unused = candidates.filter((c) => !usedIds.has(c.id));
  const pool = unused.length > 0 ? unused : candidates;
  const assignments: Array<{ clipId: string; asset: T }> = [];

  for (let i = 0; i < clipIds.length; i++) {
    const picked = pool[i % pool.length];
    usedIds.add(picked.id);
    assignments.push({ clipId: clipIds[i], asset: picked });
  }
  return assignments;
}

/**
 * Strictly validate an Unsplash download_location tracking URL.
 * Allows only https://api.unsplash.com/photos/... with no credentials or non-standard ports.
 */
export function validateUnsplashDownloadUrl(
  rawUrl: string
): { ok: true; url: string } | { ok: false; error: string } {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    return { ok: false, error: "Missing downloadLocation URL." };
  }
  if (rawUrl.length > 1024) {
    return { ok: false, error: "downloadLocation URL is too long." };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: "Malformed downloadLocation URL." };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, error: "downloadLocation must use https." };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "Embedded credentials are not permitted." };
  }
  if (parsed.port && parsed.port !== "443") {
    return { ok: false, error: "Non-standard port not permitted." };
  }
  if (parsed.hostname.toLowerCase() !== "api.unsplash.com") {
    return { ok: false, error: "Host must be exactly api.unsplash.com." };
  }
  if (!parsed.pathname.startsWith("/photos/")) {
    return { ok: false, error: "downloadLocation path must start with /photos/." };
  }
  return { ok: true, url: parsed.toString() };
}

/**
 * Strictly validate an external stock media proxy URL against trusted CDN hosts.
 * Blocks non-http(s) schemes, embedded credentials, non-standard ports, IPs/localhost,
 * and lookalike subdomains.
 */
export function validateProxyMediaUrl(
  rawUrl: string
): { ok: true; url: string; host: string } | { ok: false; error: string } {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    return { ok: false, error: "Missing url parameter." };
  }
  if (rawUrl.length > 2048) {
    return { ok: false, error: "URL is too long." };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: "Malformed URL." };
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, error: "Only http/https media URLs are allowed." };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "Embedded URL credentials are not permitted." };
  }
  if (parsed.port && parsed.port !== "443" && parsed.port !== "80") {
    return { ok: false, error: "Non-standard ports are not permitted." };
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_HOST_SET.has(host)) {
    return { ok: false, error: `Host "${host}" is not on the stock media allowlist.` };
  }

  return { ok: true, url: parsed.toString(), host };
}
