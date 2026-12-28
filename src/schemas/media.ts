import type { TimelineClip } from "./timeline.ts";

export type StockMediaProvider = "pexels" | "pixabay" | "unsplash" | "openverse";
export type StockMediaType = "video" | "image";
export type StockMediaOrientation = "portrait" | "square" | "landscape";

export interface StockMediaAsset {
  id: string;
  provider: StockMediaProvider;
  type: StockMediaType;
  title: string;
  thumbnailUrl: string;
  mediaUrl: string;
  width: number;
  height: number;
  durationSec?: number;
  authorName: string;
  sourceUrl: string;
  license?: string;
  downloadLocation?: string;
}

export interface MediaStatusResponse {
  pexels: boolean;
  pixabay: boolean;
  unsplash: boolean;
  openverse: boolean;
}

export interface MediaSearchResponse {
  query: string;
  results: StockMediaAsset[];
  providersUsed: StockMediaProvider[];
  warnings?: string[];
  cached?: boolean;
}

/** Append required Unsplash referral UTM parameters to Unsplash links. */
export function appendUnsplashUtm(rawUrl: string): string {
  if (!rawUrl) return "";
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname.toLowerCase().endsWith("unsplash.com")) {
      parsed.searchParams.set("utm_source", "FrameVault");
      parsed.searchParams.set("utm_medium", "referral");
      return parsed.toString();
    }
    return rawUrl;
  } catch {
    return rawUrl;
  }
}

/** Encode a stock CDN URL through the allowlisted server proxy for CORS-safe Canvas export. */
export function buildProxiedMediaUrl(rawUrl: string): string {
  if (!rawUrl) return "";
  if (rawUrl.startsWith("/api/media/proxy?") || rawUrl.startsWith("blob:")) return rawUrl;
  return `/api/media/proxy?url=${encodeURIComponent(rawUrl)}`;
}

/**
 * Convert a StockMediaAsset into lightweight primitive TimelineClip.params fields
 * suitable for localStorage persistence (never stores media bytes or blob: URLs).
 */
export function stockMediaToClipParams(
  asset: StockMediaAsset
): Record<string, string | number | boolean | null> {
  return {
    stockMediaId: asset.id,
    stockProvider: asset.provider,
    stockMediaType: asset.type,
    stockTitle: asset.title.slice(0, 80),
    stockThumbnailUrl: asset.thumbnailUrl,
    stockMediaUrl: asset.mediaUrl,
    stockWidth: asset.width,
    stockHeight: asset.height,
    stockDurationSec: typeof asset.durationSec === "number" ? asset.durationSec : null,
    stockAuthorName: asset.authorName.slice(0, 60),
    stockSourceUrl: asset.sourceUrl,
    stockLicense: asset.license ? asset.license.slice(0, 40) : null,
    stockDownloadLocation: asset.downloadLocation ? asset.downloadLocation.slice(0, 400) : null,
  };
}

/** Rehydrate a StockMediaAsset from TimelineClip.params if valid metadata exists. */
export function clipToStockMediaAsset(clip: TimelineClip | undefined): StockMediaAsset | null {
  if (!clip) return null;
  const p = clip.params;
  const id = typeof p.stockMediaId === "string" ? p.stockMediaId : "";
  const provider =
    p.stockProvider === "pexels" ||
    p.stockProvider === "pixabay" ||
    p.stockProvider === "unsplash" ||
    p.stockProvider === "openverse"
      ? p.stockProvider
      : null;
  const type = p.stockMediaType === "video" || p.stockMediaType === "image" ? p.stockMediaType : null;
  const mediaUrl = typeof p.stockMediaUrl === "string" ? p.stockMediaUrl : "";
  if (!id || !provider || !type || !mediaUrl || mediaUrl.startsWith("blob:")) return null;

  return {
    id,
    provider,
    type,
    title: typeof p.stockTitle === "string" ? p.stockTitle : clip.label,
    thumbnailUrl: typeof p.stockThumbnailUrl === "string" ? p.stockThumbnailUrl : mediaUrl,
    mediaUrl,
    width: typeof p.stockWidth === "number" ? p.stockWidth : 720,
    height: typeof p.stockHeight === "number" ? p.stockHeight : 1280,
    durationSec: typeof p.stockDurationSec === "number" ? p.stockDurationSec : undefined,
    authorName: typeof p.stockAuthorName === "string" ? p.stockAuthorName : provider,
    sourceUrl: typeof p.stockSourceUrl === "string" ? p.stockSourceUrl : "",
    license: typeof p.stockLicense === "string" ? p.stockLicense : undefined,
    downloadLocation:
      typeof p.stockDownloadLocation === "string" ? p.stockDownloadLocation : undefined,
  };
}
