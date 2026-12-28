import type {
  AudioSongProfile,
  BundleStyleDna,
  DirectorSegment,
  SavedDirectorPlan,
  SongSectionRole,
  VibeOverride,
  VideoBlueprint,
} from "../schemas/director";
import type { PairedBundle, TemplateItem } from "../schemas/template";
import type { TimelineClip, TimelineState, TimelineTrack } from "../schemas/timeline";
import { findBestMoodMatches } from "./compatibilityScorer";
import { deriveSongMoodVector } from "./audioAnalyzer";
import { DEFAULT_TRACK_IDS, createDefaultTimelineState } from "./patchEngine";

const VALID_ROLES = new Set<SongSectionRole>(["intro", "verse", "build", "drop", "outro"]);

export interface MatchedBundleResult {
  bundle: PairedBundle;
  matchScore: number;
  styleDna: BundleStyleDna;
}

export function formatSongMs(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const totalSec = Math.floor(safe / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function makeDirectorPlanId(): string {
  const suffix =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 10)
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  return `plan_${suffix}`;
}

/**
 * Extracts compact creative style DNA from a Vault Bundle and its linked templates
 * to send as grounded context to /api/director/plan (never sending raw Vault dumps).
 */
export function buildBundleStyleDna(
  bundle: PairedBundle,
  templates: TemplateItem[]
): BundleStyleDna {
  const byId = new Map(templates.map((t) => [t.id, t]));
  const slotIds = [
    bundle.slots.layoutId,
    bundle.slots.typographyId,
    bundle.slots.filterId,
    bundle.slots.atmosphereId,
    ...bundle.slots.transitionIds,
    ...bundle.slots.motionIds,
    ...bundle.slots.sfxIds,
  ].filter((id): id is string => Boolean(id));

  const linked = slotIds
    .map((id) => byId.get(id))
    .filter((t): t is TemplateItem => Boolean(t));

  const paletteSet = new Set<string>();
  for (const t of linked) {
    for (const hex of t.paletteHex) {
      if (hex) paletteSet.add(hex.toUpperCase());
      if (paletteSet.size >= 5) break;
    }
    if (paletteSet.size >= 5) break;
  }

  const typeTpl = bundle.slots.typographyId ? byId.get(bundle.slots.typographyId) : undefined;
  const filterTpl = bundle.slots.filterId ? byId.get(bundle.slots.filterId) : undefined;
  const layoutTpl = bundle.slots.layoutId ? byId.get(bundle.slots.layoutId) : undefined;
  const transitions = bundle.slots.transitionIds
    .map((id) => byId.get(id))
    .filter((t): t is TemplateItem => Boolean(t));

  const typographyStyle = typeTpl
    ? `${String(typeTpl.params.fontFamilyGuess ?? typeTpl.name)} · ${String(typeTpl.params.animationStyle ?? "clean")}`
    : "Editorial Sans · Clean Fade";
  const filterLabel = filterTpl
    ? String(filterTpl.params.label ?? filterTpl.name)
    : "Neutral Contrast";
  const layoutType = layoutTpl
    ? String(layoutTpl.params.layoutType ?? "single")
    : "single";
  const avgTransitionMs =
    transitions.length > 0
      ? Math.round(
          transitions.reduce((sum, t) => sum + t.defaultDurationMs, 0) / transitions.length
        )
      : 320;

  return {
    bundleId: bundle.id,
    bundleName: bundle.name,
    mood: bundle.mood,
    moodTags: bundle.moodTags,
    paletteHex: Array.from(paletteSet),
    typographyStyle,
    filterLabel,
    layoutType,
    avgTransitionMs,
  };
}

/**
 * Ranks saved Vault Bundles against the song's derived mood/energy (with optional vibe override)
 * by reusing compatibilityScorer.findBestMoodMatches().
 */
export function findBestBundleMatches(
  profile: AudioSongProfile,
  vibeOverride: VibeOverride,
  bundles: PairedBundle[],
  templates: TemplateItem[],
  limit = 3
): MatchedBundleResult[] {
  if (bundles.length === 0) return [];
  const songMood = deriveSongMoodVector(profile, vibeOverride);
  const now = new Date().toISOString();

  // Anchor uses a category that never collides with the synthetic "layout" bundle candidates
  const anchor: TemplateItem = {
    id: "__song_anchor__",
    schemaVersion: "2.0.0",
    name: profile.fileName,
    category: "atmosphere",
    origin: "manual",
    mood: songMood,
    moodTags: [],
    tags: [],
    paletteHex: [],
    defaultDurationMs: profile.durationMs,
    lockedFields: [],
    fieldSource: {},
    params: {},
    previewHint: {},
    usageCount: 0,
    createdAt: now,
    updatedAt: now,
  };

  const bundleById = new Map(bundles.map((b) => [b.id, b]));
  const pool: TemplateItem[] = bundles.map((b) => ({
    id: b.id,
    schemaVersion: "2.0.0",
    name: b.name,
    category: "layout",
    origin: "manual",
    mood: b.mood,
    moodTags: b.moodTags,
    tags: [],
    paletteHex: [],
    defaultDurationMs: 1000,
    lockedFields: [],
    fieldSource: {},
    params: {},
    previewHint: {},
    usageCount: 0,
    createdAt: b.createdAt,
    updatedAt: b.updatedAt,
  }));

  return findBestMoodMatches(anchor, pool, limit)
    .map((m) => {
      const bundle = bundleById.get(m.item.id);
      if (!bundle) return null;
      return {
        bundle,
        matchScore: m.matchScore,
        styleDna: buildBundleStyleDna(bundle, templates),
      };
    })
    .filter((x): x is MatchedBundleResult => x !== null);
}

/**
 * Snaps cut timestamps to the nearest detected beat marker (within durationMs),
 * deduplicating and sorting ascending.
 */
export function snapCutMomentsToBeats(
  cuts: number[],
  beatMarkersMs: number[],
  durationMs: number
): number[] {
  const safeDuration = Math.max(0, Math.round(durationMs));
  const out = new Set<number>();

  for (const raw of cuts) {
    if (typeof raw !== "number" || !Number.isFinite(raw)) continue;
    const clamped = Math.max(0, Math.min(safeDuration, Math.round(raw)));
    if (beatMarkersMs.length === 0) {
      out.add(clamped);
      continue;
    }
    let nearest = beatMarkersMs[0];
    let bestDiff = Math.abs(beatMarkersMs[0] - clamped);
    for (let i = 1; i < beatMarkersMs.length; i++) {
      const diff = Math.abs(beatMarkersMs[i] - clamped);
      if (diff < bestDiff) {
        bestDiff = diff;
        nearest = beatMarkersMs[i];
      }
    }
    out.add(Math.max(0, Math.min(safeDuration, Math.round(nearest))));
  }

  return Array.from(out).sort((a, b) => a - b);
}

/**
 * Validates and normalizes a VideoBlueprint JSON object returned from Gemini.
 */
export function validateVideoBlueprint(
  raw: unknown,
  songDurationMs: number,
  beatMarkersMs: number[] = []
): { ok: true; blueprint: VideoBlueprint } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "Blueprint payload is not an object." };
  }
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.title !== "string" ||
    !obj.title.trim() ||
    typeof obj.styleDirection !== "string" ||
    typeof obj.hookPlan !== "string" ||
    !Array.isArray(obj.segments) ||
    obj.segments.length === 0
  ) {
    return {
      ok: false,
      error: "Blueprint is missing required title, styleDirection, hookPlan, or segments.",
    };
  }

  const safeDuration = Math.max(1_000, Math.round(songDurationMs));
  const segments: DirectorSegment[] = [];

  for (const item of obj.segments) {
    if (!item || typeof item !== "object") continue;
    const seg = item as Record<string, unknown>;
    const startMs = Math.max(0, Math.min(safeDuration, Math.round(Number(seg.startMs ?? 0))));
    const endMs = Math.max(startMs + 100, Math.min(safeDuration, Math.round(Number(seg.endMs ?? safeDuration))));
    const rawRole = typeof seg.role === "string" ? seg.role : "verse";
    const role: SongSectionRole = VALID_ROLES.has(rawRole as SongSectionRole)
      ? (rawRole as SongSectionRole)
      : "verse";

    segments.push({
      startMs,
      endMs: Math.max(startMs, endMs),
      role,
      visualConcept: String(seg.visualConcept ?? "").trim() || "Match footage motion to beat.",
      onScreenText: String(seg.onScreenText ?? "").trim(),
      typographyStyle: String(seg.typographyStyle ?? "").trim() || "Bundle Typography",
      transitionIn: String(seg.transitionIn ?? "").trim() || "hard-cut",
      sfxCue: String(seg.sfxCue ?? "").trim(),
      energyNote: String(seg.energyNote ?? "").trim(),
    });
  }

  if (segments.length === 0) {
    return { ok: false, error: "Blueprint contained no valid segments." };
  }

  segments.sort((a, b) => a.startMs - b.startMs);

  const rawCuts = Array.isArray(obj.cutMomentsMs)
    ? obj.cutMomentsMs.filter((n): n is number => typeof n === "number" && Number.isFinite(n))
    : [];
  const cutMomentsMs = snapCutMomentsToBeats(
    rawCuts.length > 0 ? rawCuts : beatMarkersMs.slice(0, 12),
    beatMarkersMs,
    safeDuration
  );

  return {
    ok: true,
    blueprint: {
      title: obj.title.trim().slice(0, 120),
      styleDirection: obj.styleDirection.trim(),
      colorStrategy: String(obj.colorStrategy ?? "").trim() || "Use the bundle palette across hero accents.",
      pacingRule: String(obj.pacingRule ?? "").trim() || "Cut on primary beat markers.",
      whyStyleFits: String(obj.whyStyleFits ?? "").trim() || "Matches the track's energy curve.",
      hookPlan: obj.hookPlan.trim(),
      segments,
      cutMomentsMs,
    },
  };
}

/**
 * Formats a clean Markdown Director Sheet ready to copy or download for CapCut / Premiere / AE.
 */
export function formatDirectorSheetMarkdown(input: {
  songTitle: string;
  bundleName: string;
  vibeOverride: VibeOverride;
  audioProfile: AudioSongProfile;
  blueprint: VideoBlueprint;
}): string {
  const { songTitle, bundleName, vibeOverride, audioProfile, blueprint } = input;
  const lines: string[] = [
    `# ${blueprint.title}`,
    ``,
    `- **Song:** ${songTitle}`,
    `- **Duration:** ${formatSongMs(audioProfile.durationMs)} (${audioProfile.durationMs} ms)`,
    `- **Estimated BPM:** ${audioProfile.estimatedBpm} BPM (${Math.round(audioProfile.bpmConfidence * 100)}% confidence)`,
    `- **Style Bundle:** ${bundleName}`,
    `- **Vibe Override:** ${vibeOverride}`,
    ``,
    `## Hook Plan (0:00–0:03)`,
    blueprint.hookPlan,
    ``,
    `## Style Direction`,
    blueprint.styleDirection,
    ``,
    `## Why This Style Fits`,
    blueprint.whyStyleFits,
    ``,
    `## Color Strategy`,
    blueprint.colorStrategy,
    ``,
    `## Pacing Rule`,
    blueprint.pacingRule,
    ``,
    `## Section Blueprint`,
    ``,
    `| Time | Role | Visual Concept | On-Screen Text | Typography | Transition In | SFX Cue | Energy |`,
    `| --- | --- | --- | --- | --- | --- | --- | --- |`,
  ];

  const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\n+/g, " ");
  for (const seg of blueprint.segments) {
    lines.push(
      `| ${formatSongMs(seg.startMs)}–${formatSongMs(seg.endMs)} | ${seg.role.toUpperCase()} | ${esc(seg.visualConcept)} | ${esc(seg.onScreenText || "—")} | ${esc(seg.typographyStyle)} | ${esc(seg.transitionIn)} | ${esc(seg.sfxCue || "—")} | ${esc(seg.energyNote)} |`
    );
  }

  if (blueprint.cutMomentsMs.length > 0) {
    lines.push(
      ``,
      `## Beat-Snapped Cut Moments`,
      blueprint.cutMomentsMs.map((ms) => `\`${formatSongMs(ms)}\` (${ms}ms)`).join(" · ")
    );
  }

  return lines.join("\n");
}

function inferSfxCategory(cueText: string): "whoosh" | "impact" | "riser" | "click" | "foley" | "chime" {
  const lower = cueText.toLowerCase();
  if (/riser|build|swell|sweep up/.test(lower)) return "riser";
  if (/impact|hit|boom|drop|bass|slam/.test(lower)) return "impact";
  if (/chime|bell|sparkle|ping|shimmer/.test(lower)) return "chime";
  if (/click|tick|snap|pop|shutter/.test(lower)) return "click";
  if (/foley|vinyl|paper|room|breath|step/.test(lower)) return "foley";
  return "whoosh";
}

/**
 * Converts a Song Director plan into starter timeline clips/markers without wiping locked tracks
 * or modifying Vault templates.
 */
export function buildStarterTimelineFromPlan(
  existing: TimelineState,
  plan: SavedDirectorPlan,
  bundle: PairedBundle | undefined,
  templates: TemplateItem[]
): TimelineState {
  const base =
    existing.tracks.length > 0 ? existing : createDefaultTimelineState(plan.audioProfile.durationMs);
  const byId = new Map(templates.map((t) => [t.id, t]));
  const durationMs = Math.max(2_000, Math.round(plan.audioProfile.durationMs));
  const prefix = `dir_${Date.now().toString(36)}`;

  const videoClips: TimelineClip[] = [];
  const textClips: TimelineClip[] = [];
  const transitionClips: TimelineClip[] = [];
  const sfxClips: TimelineClip[] = [];

  const typeTpl = bundle?.slots.typographyId ? byId.get(bundle.slots.typographyId) : undefined;
  const baseScaleRaw = Number(typeTpl?.params.relativeScale);
  const baseScale =
    Number.isFinite(baseScaleRaw) && baseScaleRaw >= 0.02
      ? Math.min(0.25, baseScaleRaw)
      : 0.068;

  plan.blueprint.segments.forEach((seg, i) => {
    const startMs = Math.max(0, Math.min(durationMs - 150, Math.round(seg.startMs)));
    const endMs = Math.max(startMs + 150, Math.min(durationMs, Math.round(seg.endMs)));
    const roleLabel = seg.role.toUpperCase();

    videoClips.push({
      id: `${prefix}_vid_${i}`,
      trackId: DEFAULT_TRACK_IDS.video,
      label: `${roleLabel} · ${seg.visualConcept.slice(0, 36)}`,
      startMs,
      endMs,
      templateId: bundle?.slots.layoutId,
      lockedFields: [],
      fieldSource: { label: "ai", startMs: "default", endMs: "default" },
      params: {
        role: seg.role,
        note: seg.visualConcept,
        energyNote: seg.energyNote,
      },
    });

    if (seg.onScreenText) {
      const roleScale =
        seg.role === "drop"
          ? Math.min(0.18, Math.max(0.11, baseScale * 1.45))
          : seg.role === "build"
            ? Math.min(0.14, Math.max(0.085, baseScale * 1.2))
            : Math.min(0.1, Math.max(0.055, baseScale * 0.9));

      textClips.push({
        id: `${prefix}_txt_${i}`,
        trackId: DEFAULT_TRACK_IDS.text,
        label: seg.onScreenText.slice(0, 40),
        startMs,
        endMs: Math.min(endMs, startMs + Math.max(1_200, Math.min(4_000, endMs - startMs))),
        templateId: bundle?.slots.typographyId,
        lockedFields: [],
        fieldSource: { sampleText: "ai", relativeScale: "default" },
        params: {
          sampleText: seg.onScreenText,
          typographyStyle: seg.typographyStyle,
          role: seg.role,
          relativeScale: Number(roleScale.toFixed(3)),
          colorHex:
            typeof typeTpl?.params.colorHex === "string"
              ? typeTpl.params.colorHex
              : "#EEF1F5",
          fontWeight:
            seg.role === "drop"
              ? 800
              : typeof typeTpl?.params.fontWeight === "number"
                ? typeTpl.params.fontWeight
                : 700,
          textTransform:
            typeof typeTpl?.params.textTransform === "string"
              ? typeTpl.params.textTransform
              : seg.role === "drop"
                ? "uppercase"
                : "none",
        },
      });
    }

    if (i > 0 && seg.transitionIn) {
      transitionClips.push({
        id: `${prefix}_trn_${i}`,
        trackId: DEFAULT_TRACK_IDS.transition,
        label: seg.transitionIn.slice(0, 28),
        startMs: Math.max(0, startMs - 150),
        endMs: Math.min(durationMs, startMs + 250),
        templateId: bundle?.slots.transitionIds[0],
        lockedFields: [],
        fieldSource: { label: "ai" },
        params: { type: seg.transitionIn },
      });
    }

    if (seg.sfxCue && !/^(none|silence|—|-)$/i.test(seg.sfxCue.trim())) {
      const cat = inferSfxCategory(seg.sfxCue);
      const sfxDur = cat === "riser" ? 1_200 : cat === "impact" ? 650 : 450;
      sfxClips.push({
        id: `${prefix}_sfx_${i}`,
        trackId: DEFAULT_TRACK_IDS.sfx,
        label: `${cat} · ${seg.sfxCue.slice(0, 28)}`,
        startMs,
        endMs: Math.min(durationMs, startMs + sfxDur),
        lockedFields: [],
        fieldSource: { category: "ai" },
        params: {
          category: cat,
          durationMs: sfxDur,
          fadeInMs: cat === "riser" ? 400 : 10,
          fadeOutMs: 120,
          volumeDb: -8,
          pan: 0,
          intensity: seg.role === "drop" ? 0.85 : 0.6,
          note: seg.sfxCue,
        },
      });
    }
  });

  // Add bundle filter grade across full duration if available
  const fxClips: TimelineClip[] = [];
  const filterTpl = bundle?.slots.filterId ? byId.get(bundle.slots.filterId) : undefined;
  if (filterTpl) {
    fxClips.push({
      id: `${prefix}_flt_1`,
      trackId: DEFAULT_TRACK_IDS.fx,
      label: filterTpl.name,
      startMs: 0,
      endMs: durationMs,
      templateId: filterTpl.id,
      lockedFields: [],
      fieldSource: { label: "default" },
      params: {
        label: String(filterTpl.params.label ?? filterTpl.name),
        brightness: typeof filterTpl.params.brightness === "number" ? filterTpl.params.brightness : 1,
        contrast: typeof filterTpl.params.contrast === "number" ? filterTpl.params.contrast : 1.08,
        saturation: typeof filterTpl.params.saturation === "number" ? filterTpl.params.saturation : 1.05,
        vignette: typeof filterTpl.params.vignette === "number" ? filterTpl.params.vignette : 0.25,
        grain: typeof filterTpl.params.grain === "number" ? filterTpl.params.grain : 0.14,
        blurPx: typeof filterTpl.params.blurPx === "number" ? filterTpl.params.blurPx : 0,
        cssFilterHint:
          typeof filterTpl.params.cssFilterHint === "string"
            ? filterTpl.params.cssFilterHint
            : null,
      },
    });
  }

  const nextTracks: TimelineTrack[] = base.tracks.map((track) => {
    if (track.locked) return track;
    if (track.id === DEFAULT_TRACK_IDS.video) return { ...track, clips: videoClips };
    if (track.id === DEFAULT_TRACK_IDS.text) return { ...track, clips: textClips };
    if (track.id === DEFAULT_TRACK_IDS.fx && fxClips.length > 0) return { ...track, clips: fxClips };
    if (track.id === DEFAULT_TRACK_IDS.transition) return { ...track, clips: transitionClips };
    if (track.id === DEFAULT_TRACK_IDS.sfx) return { ...track, clips: sfxClips };
    return track;
  });

  return {
    ...base,
    revision: base.revision + 1,
    durationMs,
    tracks: nextTracks,
  };
}
