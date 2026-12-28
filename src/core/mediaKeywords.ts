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

/**
 * Pure-code converter turning a Song Director visualConcept + moodTags into a crisp
 * 2-4 word stock media search query (0 API calls).
 */
export function buildSegmentSearchQuery(
  visualConcept: string,
  moodTags: string[] = [],
  fallbackMood = "ambient night"
): string {
  let cleaned = visualConcept || "";
  for (const re of FILLER_PHRASES) {
    cleaned = cleaned.replace(re, " ");
  }

  const rawTokens = cleaned
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .map((t) => t.replace(/^-+|-+$/g, ""))
    .filter((t) => t.length >= 3 && !STOP_WORDS.has(t) && !/^\d+$/.test(t));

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
      .filter((t) => t.length >= 3 && !STOP_WORDS.has(t));

    for (const token of moodTokens) {
      if (seen.has(token)) continue;
      seen.add(token);
      deduped.push(token);
      if (deduped.length >= 3) break;
    }
  }

  if (deduped.length === 0) {
    return fallbackMood.trim() || "abstract light";
  }

  return deduped.slice(0, 4).join(" ");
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
