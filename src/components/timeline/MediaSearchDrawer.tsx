import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ExternalLink,
  Film,
  Image as ImageIcon,
  Loader2,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import type { AspectRatio } from "../../schemas/common.ts";
import type { TimelineClip, TimelineState } from "../../schemas/timeline.ts";
import type {
  MediaStatusResponse,
  StockMediaAsset,
  StockMediaOrientation,
} from "../../schemas/media.ts";
import { appendUnsplashUtm } from "../../schemas/media.ts";
import {
  buildMoodFallbackQuery,
  buildSegmentSearchQuery,
  distributeAssetsRoundRobin,
  groupClipsByUniqueQuery,
} from "../../core/mediaKeywords.ts";
import {
  fetchMediaStatus,
  searchStockMedia,
  triggerUnsplashDownload,
} from "../../services/apiClient.ts";

interface MediaSearchDrawerProps {
  timeline: TimelineState;
  aspectRatio: AspectRatio;
  selectedClip: TimelineClip | null;
  playheadMs: number;
  moodTags: string[];
  onClose: () => void;
  onAttachClipMedia: (clipId: string, asset: StockMediaAsset) => void;
  onAddNewClipMedia: (asset: StockMediaAsset, startMs: number) => void;
  onApplyAutoFill: (assignments: Array<{ clipId: string; asset: StockMediaAsset }>) => void;
  onSetBackgroundMedia: (asset: StockMediaAsset) => void;
}

function defaultOrientationForAspect(aspect: AspectRatio): StockMediaOrientation {
  if (aspect === "16:9") return "landscape";
  if (aspect === "1:1") return "square";
  return "portrait";
}

function formatDuration(sec?: number): string {
  if (!sec || !Number.isFinite(sec)) return "";
  const whole = Math.max(0, Math.round(sec));
  const m = Math.floor(whole / 60);
  const s = whole % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function safeExternalUrl(raw?: string): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function MediaSearchDrawer({
  timeline,
  aspectRatio,
  selectedClip,
  playheadMs,
  moodTags,
  onClose,
  onAttachClipMedia,
  onAddNewClipMedia,
  onApplyAutoFill,
  onSetBackgroundMedia,
}: MediaSearchDrawerProps) {
  const [status, setStatus] = useState<MediaStatusResponse | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);

  const [query, setQuery] = useState(() =>
    buildSegmentSearchQuery(
      selectedClip?.params.note ? String(selectedClip.params.note) : selectedClip?.label ?? "",
      moodTags,
      "neon city night"
    )
  );
  const [mediaType, setMediaType] = useState<"video" | "image" | "both">("both");
  const [orientation, setOrientation] = useState<StockMediaOrientation>(() =>
    defaultOrientationForAspect(aspectRatio)
  );

  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<StockMediaAsset[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [autoFilling, setAutoFilling] = useState(false);
  const [autoFillStatus, setAutoFillStatus] = useState<string | null>(null);
  const cancelAutoFillRef = useRef(false);
  const pingedDownloadIdsRef = useRef<Set<string>>(new Set());

  const trackAssetUse = (asset: StockMediaAsset) => {
    if (asset.provider !== "unsplash" || !asset.downloadLocation) return;
    if (pingedDownloadIdsRef.current.has(asset.id)) return;
    pingedDownloadIdsRef.current.add(asset.id);
    void triggerUnsplashDownload(asset.downloadLocation);
  };

  useEffect(() => {
    let alive = true;
    setLoadingStatus(true);
    void fetchMediaStatus().then((s) => {
      if (!alive) return;
      setStatus(s);
      if (!s.pexels && !s.pixabay) {
        setMediaType("image");
      }
      setLoadingStatus(false);
    });
    return () => {
      alive = false;
      cancelAutoFillRef.current = true;
    };
  }, []);

  const videoTrack = useMemo(
    () => timeline.tracks.find((t) => t.id === "trk_video" || t.kind === "video"),
    [timeline.tracks]
  );

  const targetVideoClip = useMemo(() => {
    if (!videoTrack) return null;
    if (selectedClip && selectedClip.trackId === videoTrack.id) return selectedClip;
    return videoTrack.clips.find((c) => playheadMs >= c.startMs && playheadMs <= c.endMs) ?? null;
  }, [videoTrack, selectedClip, playheadMs]);

  const blueprintVideoClips = useMemo(() => {
    if (!videoTrack || videoTrack.locked) return [];
    return videoTrack.clips;
  }, [videoTrack]);

  // Openverse works keyless out of the box, so search & Auto-Fill are never blocked.
  const hasAnyProvider = true;
  const activeProviderLabels = [
    status?.pexels ? "Pexels" : null,
    status?.pixabay ? "Pixabay" : null,
    status?.unsplash ? "Unsplash" : null,
    status?.openverse !== false ? "Openverse (keyless)" : null,
  ].filter(Boolean);

  const handleSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = query.trim();
    if (!trimmed || !hasAnyProvider || searching) return;
    setError(null);
    setWarnings([]);
    setSearching(true);
    try {
      const resp = await searchStockMedia({
        q: trimmed,
        type: mediaType,
        orientation,
        perPage: 8,
      });
      setResults(resp.results);
      setWarnings(resp.warnings ?? []);
      if (resp.results.length === 0 && (!resp.warnings || resp.warnings.length === 0)) {
        setError(`No stock media found for "${trimmed}". Try broader keywords.`);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Stock media search failed.");
    } finally {
      setSearching(false);
    }
  };

  const handleAutoFill = async () => {
    if (!hasAnyProvider || blueprintVideoClips.length === 0 || autoFilling) return;
    setError(null);
    setWarnings([]);
    setAutoFilling(true);
    cancelAutoFillRef.current = false;

    const grouped = groupClipsByUniqueQuery(blueprintVideoClips, moodTags, "night street lighting");
    const assignments: Array<{ clipId: string; asset: StockMediaAsset }> = [];
    const usedIds = new Set<string>();
    const skippedMessages: string[] = [];

    try {
      for (let g = 0; g < grouped.length; g++) {
        if (cancelAutoFillRef.current) break;
        const group = grouped[g];
        setAutoFillStatus(
          `Batch ${g + 1}/${grouped.length}: "${group.query}" (${group.clipIds.length} cut${group.clipIds.length === 1 ? "" : "s"})…`
        );

        let candidates: StockMediaAsset[] = [];
        try {
          const resp = await searchStockMedia({
            q: group.query,
            type: mediaType,
            orientation,
            perPage: 15,
          });
          candidates = resp.results;
          if (resp.warnings?.length) {
            setWarnings((prev) => Array.from(new Set([...prev, ...resp.warnings!])));
          }
        } catch {
          candidates = [];
        }

        // Fall back to a broader moody atmospheric query so no cut becomes a blank dark screen
        if (candidates.length === 0 && !cancelAutoFillRef.current) {
          const fallbackQuery = buildMoodFallbackQuery(moodTags, g);
          setAutoFillStatus(
            `Fallback ${g + 1}/${grouped.length}: "${fallbackQuery}" (${group.clipIds.length} cut${group.clipIds.length === 1 ? "" : "s"})…`
          );
          try {
            const fallbackResp = await searchStockMedia({
              q: fallbackQuery,
              type: mediaType,
              orientation,
              perPage: 15,
            });
            candidates = fallbackResp.results;
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : "lookup failed";
            skippedMessages.push(`"${group.query}" (${msg})`);
          }
        }

        if (candidates.length > 0) {
          const batchAssigned = distributeAssetsRoundRobin(group.clipIds, candidates, usedIds);
          assignments.push(...batchAssigned);
          for (const entry of batchAssigned) {
            trackAssetUse(entry.asset);
          }
        } else {
          skippedMessages.push(`${group.clipIds.length} cut(s) for "${group.query}"`);
        }
      }

      if (assignments.length > 0) {
        onApplyAutoFill(assignments);
      }

      if (skippedMessages.length > 0) {
        setWarnings((prev) => [
          ...prev,
          `Filled ${assignments.length}/${blueprintVideoClips.length} cut(s) using ${grouped.length} batched search(es). Skipped: ${skippedMessages.slice(0, 3).join("; ")}`,
        ]);
      } else {
        setAutoFillStatus(
          `Auto-filled ${assignments.length} cut(s) using ${grouped.length} batched search${grouped.length === 1 ? "" : "es"}.`
        );
      }
    } finally {
      setAutoFilling(false);
    }
  };

  return (
    <section
      aria-label="Stock B-roll search"
      className="rounded-lg border border-[#2F3A4A] bg-[#12161B] p-4 space-y-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Film className="h-4 w-4 text-[#E5A93C]" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-[#EEF1F5]">Find B-Roll</h2>
            {!loadingStatus && (
              <span className="rounded border border-[#2A3340] bg-[#0B0D10] px-2 py-0.5 font-mono text-[10px] text-[#34D399]">
                {activeProviderLabels.join(" + ")}
              </span>
            )}
          </div>
          <p className="mt-1 text-[11px] text-[#9AA4B2]">
            0 Gemini API calls · Keyless Openverse photos ready out of the box · Proxied safely for Canvas MP4/WebM export.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            cancelAutoFillRef.current = true;
            onClose();
          }}
          aria-label="Close B-roll drawer"
          className="rounded border border-[#2A3340] bg-[#0B0D10] p-1 text-[#9AA4B2] hover:text-[#EEF1F5]"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {/* Optional upgrade hint for Unsplash editorial photos / video keys */}
      {!loadingStatus && !status?.unsplash && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-md border border-[#2A3340] bg-[#0E1217] px-3 py-2 text-[11px] text-[#CBD5E1]"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#E5A93C]" aria-hidden="true" />
          <p>
            Openverse works immediately with no API key. Optional: add{" "}
            <code className="font-mono text-[#FDE68A]">UNSPLASH_ACCESS_KEY</code> in server Secrets to unlock
            higher-aesthetic editorial photos
            {!status?.pexels && !status?.pixabay ? (
              <>
                {" "}
                (or <code className="font-mono text-[#FDE68A]">PEXELS_API_KEY</code> /{" "}
                <code className="font-mono text-[#FDE68A]">PIXABAY_API_KEY</code> for stock videos).
              </>
            ) : (
              "."
            )}
          </p>
        </div>
      )}

      {/* Search bar + filters */}
      <form onSubmit={(e) => void handleSearch(e)} className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6C7684]"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="e.g. neon street rain night"
            disabled={!hasAnyProvider || searching || autoFilling}
            aria-label="Search stock B-roll keywords"
            className="w-full rounded-md border border-[#2A3340] bg-[#0B0D10] py-1.5 pl-8 pr-3 text-xs text-[#EEF1F5] placeholder:text-[#6C7684] focus:border-[#E5A93C] focus:outline-none disabled:opacity-50"
          />
        </div>

        <select
          value={mediaType}
          aria-label="Stock media type"
          disabled={searching || autoFilling}
          onChange={(e) => setMediaType(e.target.value as "video" | "image" | "both")}
          className="rounded-md border border-[#2A3340] bg-[#0B0D10] px-2.5 py-1.5 text-xs text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none disabled:opacity-50"
        >
          <option value="video">Videos</option>
          <option value="image">Images</option>
          <option value="both">Both</option>
        </select>

        <select
          value={orientation}
          aria-label="Stock media orientation"
          disabled={searching || autoFilling}
          onChange={(e) => setOrientation(e.target.value as StockMediaOrientation)}
          className="rounded-md border border-[#2A3340] bg-[#0B0D10] px-2.5 py-1.5 text-xs text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none disabled:opacity-50"
        >
          <option value="portrait">Portrait (9:16)</option>
          <option value="square">Square (1:1)</option>
          <option value="landscape">Landscape (16:9)</option>
        </select>

        <button
          type="submit"
          disabled={!hasAnyProvider || searching || autoFilling || !query.trim()}
          className="inline-flex items-center gap-1.5 rounded-md bg-[#E5A93C] px-3 py-1.5 text-xs font-semibold text-[#0B0D10] hover:bg-[#F0B84E] disabled:opacity-40"
        >
          {searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Search className="h-3.5 w-3.5" aria-hidden="true" />}
          Search
        </button>

        {blueprintVideoClips.length > 0 && (
          <button
            type="button"
            disabled={!hasAnyProvider || searching || autoFilling}
            onClick={() => void handleAutoFill()}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#E5A93C]/60 bg-[#2D2414] px-3 py-1.5 text-xs font-semibold text-[#FDE68A] hover:bg-[#3A2E1A] disabled:opacity-40"
          >
            {autoFilling ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            Auto-Fill B-Roll ({blueprintVideoClips.length})
          </button>
        )}
      </form>

      {targetVideoClip && (
        <p className="text-[11px] text-[#9AA4B2]">
          Target slot for <strong className="text-[#EEF1F5]">Attach to Timeline</strong>:{" "}
          <span className="text-[#E5A93C]">{targetVideoClip.label}</span>
        </p>
      )}

      {autoFillStatus && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-2 text-[11px] text-[#CBD5E1]"
        >
          {autoFilling && <Loader2 className="h-3.5 w-3.5 animate-spin text-[#E5A93C]" aria-hidden="true" />}
          <span>{autoFillStatus}</span>
        </div>
      )}

      {warnings.length > 0 && (
        <div className="rounded-md border border-[#4B381B] bg-[#1A150D] px-3 py-2 text-[11px] text-[#F5D28B]">
          {warnings.join(" ")}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-md border border-[#5B2929] bg-[#1E1212] px-3 py-2 text-xs text-[#FCA5A5]"
        >
          {error}
        </div>
      )}

      {/* Results Grid */}
      {results.length > 0 && (
        <div className="grid max-h-[340px] gap-3 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-4">
          {results.map((asset) => {
            const safeSourceUrl = safeExternalUrl(
              asset.provider === "unsplash" ? appendUnsplashUtm(asset.sourceUrl) : asset.sourceUrl
            );
            return (
              <article
                key={asset.id}
                className="flex flex-col overflow-hidden rounded-md border border-[#242B35] bg-[#0B0D10]"
              >
                <div className="relative aspect-[4/3] w-full overflow-hidden bg-[#14181F]">
                  <img
                    src={asset.thumbnailUrl}
                    alt={asset.title}
                    loading="lazy"
                    className="h-full w-full object-cover"
                  />
                  <span className="absolute left-1.5 top-1.5 inline-flex items-center gap-1 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[9px] uppercase text-[#EEF1F5]">
                    {asset.type === "video" ? (
                      <Film className="h-2.5 w-2.5 text-[#E5A93C]" aria-hidden="true" />
                    ) : (
                      <ImageIcon className="h-2.5 w-2.5 text-[#34D399]" aria-hidden="true" />
                    )}
                    {asset.provider}
                  </span>
                  {typeof asset.durationSec === "number" && (
                    <span className="absolute bottom-1.5 right-1.5 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[9px] text-[#EEF1F5] tabular-nums">
                      {formatDuration(asset.durationSec)}
                    </span>
                  )}
                </div>

                <div className="flex flex-1 flex-col justify-between gap-2 p-2.5">
                  <div className="min-w-0">
                    <p className="truncate text-[11px] font-medium text-[#EEF1F5]">{asset.title}</p>
                    <p className="mt-0.5 flex items-center gap-1 truncate text-[10px] text-[#6C7684]">
                      <span className="truncate">
                        by {asset.authorName}
                        {asset.license ? ` · ${asset.license}` : ""}
                      </span>
                      {safeSourceUrl && (
                        <a
                          href={safeSourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`Open source on ${asset.provider}`}
                          className="shrink-0 text-[#9AA4B2] hover:text-[#E5A93C]"
                        >
                          <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                        </a>
                      )}
                    </p>
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        trackAssetUse(asset);
                        if (targetVideoClip) {
                          onAttachClipMedia(targetVideoClip.id, asset);
                        } else {
                          onAddNewClipMedia(asset, playheadMs);
                        }
                      }}
                      className="w-full rounded border border-[#E5A93C]/60 bg-[#2D2414] px-2 py-1 text-[10px] font-semibold text-[#FDE68A] hover:bg-[#3A2E1A]"
                    >
                      {targetVideoClip ? "Attach to Timeline" : "Add to Timeline"}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        trackAssetUse(asset);
                        onSetBackgroundMedia(asset);
                      }}
                      className="w-full rounded border border-[#2A3340] bg-[#12161B] px-2 py-1 text-[10px] font-medium text-[#CBD5E1] hover:border-[#4A5568] hover:text-[#EEF1F5]"
                    >
                      Set as Background
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
