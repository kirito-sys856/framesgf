import type {
  AudioSongProfile,
  BundleStyleDna,
  SongSectionRole,
  TargetReelDuration,
  VibeOverride,
} from "../schemas/director.ts";
import type { PairedBundle, TemplateItem } from "../schemas/template.ts";
import type {
  SessionRawMediaItem,
  TimelineClip,
  TimelineState,
  TimelineTrack,
} from "../schemas/timeline.ts";
import { cleanSongTitle, pickViralWindow } from "./audioAnalyzer.ts";
import {
  BUILTIN_BUNDLES,
  mergeBundlesWithBuiltins,
  mergeTemplatesWithBuiltins,
} from "./builtinBundles.ts";
import { buildBundleStyleDna, findBestBundleMatches } from "./directorTools.ts";
import { DEFAULT_TRACK_IDS, createDefaultTimelineState } from "./patchEngine.ts";

export type RawMediaInput = SessionRawMediaItem;

export interface BuildRawAutoEditInput {
  existingTimeline: TimelineState;
  audioProfile?: AudioSongProfile | null;
  rawFiles: RawMediaInput[];
  userBundles: PairedBundle[];
  userTemplates: TemplateItem[];
  vibeOverride?: VibeOverride;
  targetDuration?: TargetReelDuration;
  preferredBundleId?: string | null;
  lyricsText?: string;
  includeOpeningTitle?: boolean;
  openingTitle?: string;
  windowStartMs?: number;
  windowEndMs?: number;
}

export interface BuildRawAutoEditResult {
  timeline: TimelineState;
  bundle: PairedBundle;
  styleDna: BundleStyleDna;
  shiftedBeatsMs: number[];
  durationMs: number;
  windowStartMs: number;
  windowEndMs: number;
  hasVideoClips: boolean;
  textCueCount: number;
  videoCutCount: number;
}

interface CutSlot {
  startMs: number;
  endMs: number;
  songStartMs: number;
  songEndMs: number;
  role: SongSectionRole;
}

function getRoleAtSongMs(profile: AudioSongProfile, songMs: number): SongSectionRole {
  const sec = profile.sections.find((s) => songMs >= s.startMs && songMs < s.endMs);
  if (sec) return sec.role;
  const bucketIdx = Math.min(
    Math.max(0, profile.energyBuckets.length - 1),
    Math.floor((songMs / Math.max(1, profile.durationMs)) * profile.energyBuckets.length)
  );
  const e = profile.energyBuckets[bucketIdx] ?? 0.5;
  return e >= 0.72 ? "drop" : "verse";
}

function buildAudioBeatCutSlots(
  profile: AudioSongProfile,
  windowStartMs: number,
  windowEndMs: number
): { slots: CutSlot[]; shiftedBeatsMs: number[] } {
  const durationMs = Math.max(1_000, windowEndMs - windowStartMs);
  const shiftedBeatsMs = Array.from(
    new Set(
      (profile.beatMarkersMs ?? [])
        .filter((b): b is number => typeof b === "number" && Number.isFinite(b))
        .map((b) => Math.round(b))
        .filter((b) => b >= windowStartMs && b <= windowEndMs)
        .map((b) => Math.max(0, Math.min(durationMs, b - windowStartMs)))
    )
  ).sort((a, b) => a - b);

  const bounds: number[] = [0];
  let cursor = 0;

  while (cursor < durationMs) {
    const remaining = durationMs - cursor;
    const role = getRoleAtSongMs(profile, windowStartMs + cursor);
    const highEnergy = role === "drop" || profile.estimatedBpm >= 124;
    const minCutMs = 1_000;
    const idealCutMs = highEnergy ? 1_450 : 2_050;
    const maxCutMs = highEnergy ? 1_850 : 2_550;

    if (remaining <= maxCutMs) {
      bounds.push(durationMs);
      break;
    }

    if (remaining <= maxCutMs + minCutMs) {
      const split = cursor + Math.round(remaining / 2);
      bounds.push(split, durationMs);
      break;
    }

    const minBound = cursor + minCutMs;
    const maxBound = Math.min(durationMs - minCutMs, cursor + maxCutMs);
    const idealBound = Math.max(minBound, Math.min(maxBound, cursor + idealCutMs));

    let chosen = idealBound;
    let bestDiff = Infinity;
    for (const beat of shiftedBeatsMs) {
      if (beat < minBound || beat > maxBound) continue;
      const diff = Math.abs(beat - idealBound);
      if (diff < bestDiff) {
        bestDiff = diff;
        chosen = beat;
      }
    }

    bounds.push(chosen);
    cursor = chosen;
  }

  const slots: CutSlot[] = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const startMs = bounds[i];
    const endMs = bounds[i + 1];
    if (endMs <= startMs) continue;
    const songStartMs = windowStartMs + startMs;
    const songEndMs = windowStartMs + endMs;
    slots.push({
      startMs,
      endMs,
      songStartMs,
      songEndMs,
      role: getRoleAtSongMs(profile, songStartMs),
    });
  }

  return { slots, shiftedBeatsMs };
}

function buildRawOnlyCutSlots(rawFiles: RawMediaInput[]): {
  durationMs: number;
  slots: CutSlot[];
  syntheticBeatsMs: number[];
} {
  const totalRawDurationMs =
    rawFiles.length > 0
      ? rawFiles.reduce(
          (sum, asset) => sum + (asset.kind === "video" ? Math.max(1_200, Math.round(asset.durationMs)) : 3_000),
          0
        )
      : 15_000;

  const durationMs = Math.min(30_000, Math.max(1_200, Math.round(totalRawDurationMs)));
  const bounds: number[] = [0];
  let cursor = 0;

  while (cursor < durationMs) {
    const remaining = durationMs - cursor;
    if (remaining <= 2_500) {
      bounds.push(durationMs);
      break;
    }
    if (remaining < 3_200) {
      bounds.push(cursor + Math.round(remaining / 2), durationMs);
      break;
    }
    const next = cursor + 2_000;
    bounds.push(next);
    cursor = next;
  }

  const slots: CutSlot[] = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const startMs = bounds[i];
    const endMs = bounds[i + 1];
    if (endMs <= startMs) continue;
    slots.push({
      startMs,
      endMs,
      songStartMs: startMs,
      songEndMs: endMs,
      role: "verse",
    });
  }

  const syntheticBeatsMs = bounds.slice(0, -1);
  return { durationMs, slots, syntheticBeatsMs };
}

function selectTargetBundle(
  input: BuildRawAutoEditInput,
  mergedBundles: PairedBundle[],
  mergedTemplates: TemplateItem[]
): PairedBundle {
  if (input.preferredBundleId) {
    const explicit = mergedBundles.find((b) => b.id === input.preferredBundleId);
    if (explicit) return explicit;
  }
  if (input.audioProfile) {
    const best = findBestBundleMatches(
      input.audioProfile,
      input.vibeOverride ?? "auto",
      mergedBundles,
      mergedTemplates,
      1
    )[0]?.bundle;
    if (best) return best;
  }
  const noir = mergedBundles.find((b) => b.id === BUILTIN_BUNDLES[0].id);
  return noir ?? mergedBundles[0] ?? BUILTIN_BUNDLES[0];
}

/**
 * Pure-code (0 Gemini API calls) beat-cut & raw-media timeline builder.
 * Works with or without a song, and with an empty user Vault via Starter Style Packs.
 */
export function buildRawAutoEditTimeline(input: BuildRawAutoEditInput): BuildRawAutoEditResult {
  const mergedBundles = mergeBundlesWithBuiltins(input.userBundles);
  const mergedTemplates = mergeTemplatesWithBuiltins(input.userTemplates);
  const templateById = new Map(mergedTemplates.map((t) => [t.id, t]));
  const bundle = selectTargetBundle(input, mergedBundles, mergedTemplates);
  const styleDna = buildBundleStyleDna(bundle, mergedTemplates);

  let windowStartMs = 0;
  let windowEndMs = 0;
  let durationMs = 15_000;
  let slots: CutSlot[] = [];
  let shiftedBeatsMs: number[] = [];

  if (input.audioProfile) {
    const fullDur = Math.max(1_000, Math.round(input.audioProfile.durationMs));
    if (
      typeof input.windowStartMs === "number" &&
      typeof input.windowEndMs === "number" &&
      Number.isFinite(input.windowStartMs) &&
      Number.isFinite(input.windowEndMs) &&
      input.windowEndMs > input.windowStartMs
    ) {
      windowStartMs = Math.max(0, Math.min(fullDur - 1_000, Math.round(input.windowStartMs)));
      windowEndMs = Math.max(windowStartMs + 1_000, Math.min(fullDur, Math.round(input.windowEndMs)));
    } else {
      const requested =
        input.targetDuration === "full"
          ? fullDur
          : typeof input.targetDuration === "number"
            ? input.targetDuration
            : 30_000;
      const picked = pickViralWindow(input.audioProfile, requested);
      windowStartMs = picked.startMs;
      windowEndMs = picked.endMs;
    }
    durationMs = Math.max(1_000, windowEndMs - windowStartMs);
    const built = buildAudioBeatCutSlots(input.audioProfile, windowStartMs, windowEndMs);
    slots = built.slots;
    shiftedBeatsMs = built.shiftedBeatsMs;
  } else {
    const rawResult = buildRawOnlyCutSlots(input.rawFiles);
    durationMs = rawResult.durationMs;
    windowStartMs = 0;
    windowEndMs = durationMs;
    slots = rawResult.slots;
    shiftedBeatsMs = rawResult.syntheticBeatsMs;
  }

  const base =
    input.existingTimeline.tracks.length > 0
      ? input.existingTimeline
      : createDefaultTimelineState(durationMs);

  const prefix = `raw_${Date.now().toString(36)}`;
  const rawFiles = input.rawFiles;
  const cursorByAssetId = new Map<string, number>();

  const videoClips: TimelineClip[] = [];
  const transitionClips: TimelineClip[] = [];
  const motionClips: TimelineClip[] = [];
  const sfxClips: TimelineClip[] = [];

  const transitionTpl = bundle.slots.transitionIds[0]
    ? templateById.get(bundle.slots.transitionIds[0])
    : undefined;
  const motionTpl = bundle.slots.motionIds[0]
    ? templateById.get(bundle.slots.motionIds[0])
    : undefined;
  const sfxTpl = bundle.slots.sfxIds[0] ? templateById.get(bundle.slots.sfxIds[0]) : undefined;
  const typeTpl = bundle.slots.typographyId
    ? templateById.get(bundle.slots.typographyId)
    : undefined;
  const filterTpl = bundle.slots.filterId ? templateById.get(bundle.slots.filterId) : undefined;

  let lastSfxMs = -10_000;

  slots.forEach((slot, i) => {
    const slotDur = Math.max(100, slot.endMs - slot.startMs);
    const asset = rawFiles.length > 0 ? rawFiles[i % rawFiles.length] : undefined;

    let sourceStartMs = 0;
    if (asset && asset.kind === "video") {
      const prevCursor = cursorByAssetId.get(asset.id) ?? 0;
      if (asset.durationMs > slotDur) {
        const maxStart = Math.max(1, asset.durationMs - slotDur);
        sourceStartMs = prevCursor % maxStart;
      } else {
        sourceStartMs = 0;
      }
      cursorByAssetId.set(asset.id, prevCursor + slotDur);
    }

    const clipLabel = asset
      ? `${asset.name.replace(/\.[^.]+$/, "").slice(0, 28)}${asset.kind === "video" ? ` · ${(sourceStartMs / 1000).toFixed(1)}s` : ""}`
      : `Cut ${i + 1} · ${slot.role.toUpperCase()}`;

    videoClips.push({
      id: `${prefix}_vid_${i}`,
      trackId: DEFAULT_TRACK_IDS.video,
      label: clipLabel,
      startMs: slot.startMs,
      endMs: slot.endMs,
      ...(asset ? { rawAssetId: asset.id, sourceStartMs } : {}),
      templateId: bundle.slots.layoutId,
      lockedFields: [],
      fieldSource: { label: "default", startMs: "default", endMs: "default" },
      params: {
        role: slot.role,
        subCutIndex: i,
        subCutCount: slots.length,
        songStartMs: slot.songStartMs,
        songEndMs: slot.songEndMs,
        ...(asset
          ? {
              rawAssetId: asset.id,
              rawFileName: asset.name,
              rawKind: asset.kind,
              sourceStartMs,
              muted: true,
            }
          : {}),
      },
    });

    if (transitionTpl && i > 0 && (!input.audioProfile || slot.role === "drop" || i % 2 === 1)) {
      const trnType = String(transitionTpl.params.type ?? "dissolve");
      transitionClips.push({
        id: `${prefix}_trn_${i}`,
        trackId: DEFAULT_TRACK_IDS.transition,
        label: trnType,
        startMs: Math.max(0, slot.startMs - 110),
        endMs: Math.min(durationMs, slot.startMs + 190),
        templateId: transitionTpl.id,
        lockedFields: [],
        fieldSource: { type: "default" },
        params: { type: trnType },
      });
    }

    if (motionTpl) {
      motionClips.push({
        id: `${prefix}_mot_${i}`,
        trackId: DEFAULT_TRACK_IDS.motion,
        label: String(motionTpl.params.motionType ?? "push-in"),
        startMs: slot.startMs,
        endMs: slot.endMs,
        templateId: motionTpl.id,
        lockedFields: [],
        fieldSource: { motionType: "default" },
        params: {
          motionType: String(motionTpl.params.motionType ?? "push-in"),
          intensity:
            typeof motionTpl.params.intensity === "number" ? motionTpl.params.intensity : 0.55,
          easing: String(motionTpl.params.easing ?? "ease-out"),
          loopMode: String(motionTpl.params.loopMode ?? "once"),
        },
      });
    }

    if (
      sfxTpl &&
      i > 0 &&
      slot.startMs - lastSfxMs >= 3_500 &&
      (slot.role === "drop" || i % 3 === 0)
    ) {
      const cat = String(sfxTpl.params.category ?? "whoosh");
      const sfxDur = Number(sfxTpl.defaultDurationMs) || 420;
      sfxClips.push({
        id: `${prefix}_sfx_${i}`,
        trackId: DEFAULT_TRACK_IDS.sfx,
        label: `${cat} · Beat ${i + 1}`,
        startMs: slot.startMs,
        endMs: Math.min(durationMs, slot.startMs + sfxDur),
        templateId: sfxTpl.id,
        lockedFields: [],
        fieldSource: { category: "default" },
        params: {
          category: cat,
          durationMs: sfxDur,
          fadeInMs: typeof sfxTpl.params.fadeInMs === "number" ? sfxTpl.params.fadeInMs : 12,
          fadeOutMs: typeof sfxTpl.params.fadeOutMs === "number" ? sfxTpl.params.fadeOutMs : 110,
          volumeDb: -10,
          pan: 0,
          intensity: typeof sfxTpl.params.intensity === "number" ? sfxTpl.params.intensity : 0.55,
        },
      });
      lastSfxMs = slot.startMs;
    }
  });

  // Text track rules: NEVER emit raw section labels ("INTRO", "DROP", "VERSE", "BUILD", "OUTRO").
  const textClips: TimelineClip[] = [];
  const rawLyrics = input.lyricsText?.trim() ?? "";
  const buildTextParams = (text: string): Record<string, string | number | boolean | null> => ({
    sampleText: text,
    presetId: typeof typeTpl?.params.presetId === "string" ? typeTpl.params.presetId : "editorial-noir",
    fontFamilyGuess:
      typeof typeTpl?.params.fontFamilyGuess === "string"
        ? typeTpl.params.fontFamilyGuess
        : "Instrument Serif",
    fontWeight: typeof typeTpl?.params.fontWeight === "number" ? typeTpl.params.fontWeight : 400,
    colorHex: typeof typeTpl?.params.colorHex === "string" ? typeTpl.params.colorHex : "#F8FAFC",
    accentColorHex:
      typeof typeTpl?.params.accentColorHex === "string" ? typeTpl.params.accentColorHex : "#E5A93C",
    relativeScale:
      typeof typeTpl?.params.relativeScale === "number" ? typeTpl.params.relativeScale : 0.068,
    textTransform:
      typeof typeTpl?.params.textTransform === "string" ? typeTpl.params.textTransform : "none",
    animationStyle:
      typeof typeTpl?.params.animationStyle === "string"
        ? typeTpl.params.animationStyle
        : "editorial-duo",
  });

  if (rawLyrics.length > 0) {
    const lyricLines = rawLyrics
      .split(/\r?\n+/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !/^\[[^\]]+\]$/.test(line));
    if (lyricLines.length > 0) {
      const spanMs = durationMs / lyricLines.length;
      lyricLines.forEach((line, idx) => {
        const startMs = Math.round(idx * spanMs);
        const endMs =
          idx === lyricLines.length - 1 ? durationMs : Math.round((idx + 1) * spanMs);
        if (endMs - startMs < 200) return;
        textClips.push({
          id: `${prefix}_txt_${idx}`,
          trackId: DEFAULT_TRACK_IDS.text,
          label: line.slice(0, 40),
          startMs,
          endMs,
          templateId: bundle.slots.typographyId,
          lockedFields: [],
          fieldSource: { sampleText: "user", presetId: "default" },
          params: buildTextParams(line),
        });
      });
    }
  } else if (input.includeOpeningTitle) {
    const resolvedTitle =
      input.openingTitle?.trim() ||
      (input.audioProfile ? cleanSongTitle(input.audioProfile.fileName) : "") ||
      bundle.name;
    if (resolvedTitle) {
      textClips.push({
        id: `${prefix}_txt_title`,
        trackId: DEFAULT_TRACK_IDS.text,
        label: resolvedTitle.slice(0, 40),
        startMs: 0,
        endMs: Math.min(durationMs, 3_200),
        templateId: bundle.slots.typographyId,
        lockedFields: [],
        fieldSource: { sampleText: "default", presetId: "default" },
        params: buildTextParams(resolvedTitle),
      });
    }
  }

  const fxClips: TimelineClip[] = [];
  if (filterTpl) {
    fxClips.push({
      id: `${prefix}_flt_0`,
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
        saturation:
          typeof filterTpl.params.saturation === "number" ? filterTpl.params.saturation : 0.95,
        vignette: typeof filterTpl.params.vignette === "number" ? filterTpl.params.vignette : 0.28,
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
    if (track.id === DEFAULT_TRACK_IDS.fx) return { ...track, clips: fxClips };
    if (track.id === DEFAULT_TRACK_IDS.transition) return { ...track, clips: transitionClips };
    if (track.id === DEFAULT_TRACK_IDS.motion) return { ...track, clips: motionClips };
    if (track.id === DEFAULT_TRACK_IDS.sfx) return { ...track, clips: sfxClips };
    return track;
  });

  const timeline: TimelineState = {
    ...base,
    revision: base.revision + 1,
    durationMs,
    audioOffsetMs: input.audioProfile ? windowStartMs : 0,
    tracks: nextTracks,
  };

  return {
    timeline,
    bundle,
    styleDna,
    shiftedBeatsMs,
    durationMs,
    windowStartMs,
    windowEndMs,
    hasVideoClips: rawFiles.some((f) => f.kind === "video"),
    textCueCount: textClips.length,
    videoCutCount: videoClips.length,
  };
}
