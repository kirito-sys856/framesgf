import type { PairedBundle, TemplateItem } from "../schemas/template";
import type { TimelineClip, TimelineState } from "../schemas/timeline";
import type { VideoAnalysis } from "../schemas/videoAnalysis";
import type { EditingSkillCard, SwipeEntry } from "../schemas/growth";
import type { SavedDirectorPlan } from "../schemas/director";
import type { VoiceProfile } from "./voiceHumanizer";
import { hasVoiceProfileContent, sanitizeVoiceProfile } from "./voiceHumanizer";
import { sanitizeTimelineState, validateVaultExportPayload } from "../schemas/validators";
import type { VaultExportPayload } from "../schemas/validators";

export function serializeVaultExport(
  templates: TemplateItem[],
  bundles: PairedBundle[],
  analyses: VideoAnalysis[],
  editingSkills?: EditingSkillCard[],
  swipeEntries?: SwipeEntry[],
  directorPlans?: SavedDirectorPlan[],
  timeline?: TimelineState,
  voiceProfile?: VoiceProfile
): string {
  const sanitizedTimeline = timeline ? sanitizeTimelineState(timeline) : undefined;
  const cleanVoice = hasVoiceProfileContent(voiceProfile) ? sanitizeVoiceProfile(voiceProfile) : undefined;
  const payload: VaultExportPayload = {
    format: "framevault-vault",
    schemaVersion: "2.0.0",
    exportedAt: new Date().toISOString(),
    templates,
    bundles,
    analyses,
    ...(sanitizedTimeline ? { timeline: sanitizedTimeline } : {}),
    ...(editingSkills && editingSkills.length > 0 ? { editingSkills } : {}),
    ...(swipeEntries && swipeEntries.length > 0 ? { swipeEntries } : {}),
    ...(directorPlans && directorPlans.length > 0 ? { directorPlans } : {}),
    ...(cleanVoice ? { voiceProfile: cleanVoice } : {}),
  };
  return JSON.stringify(payload, null, 2);
}

export function parseVaultImport(
  jsonText: string
): { ok: true; payload: VaultExportPayload } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: "Invalid JSON syntax." };
  }
  return validateVaultExportPayload(parsed);
}

function mergeClipPreservingLocks(
  incomingClip: TimelineClip,
  existingClip: TimelineClip | undefined
): TimelineClip {
  if (!existingClip || existingClip.lockedFields.length === 0) {
    return incomingClip;
  }
  const lockedSet = new Set(existingClip.lockedFields);
  const nextParams = { ...incomingClip.params };
  const nextFieldSource = { ...incomingClip.fieldSource };

  for (const field of lockedSet) {
    if (field in existingClip.params) {
      nextParams[field] = existingClip.params[field];
    }
    if (existingClip.fieldSource[field]) {
      nextFieldSource[field] = existingClip.fieldSource[field];
    }
  }

  return {
    ...incomingClip,
    label: lockedSet.has("label") ? existingClip.label : incomingClip.label,
    startMs: lockedSet.has("startMs") ? existingClip.startMs : incomingClip.startMs,
    endMs: lockedSet.has("endMs") ? existingClip.endMs : incomingClip.endMs,
    templateId: lockedSet.has("templateId") ? existingClip.templateId : incomingClip.templateId,
    resolvedAsset: lockedSet.has("resolvedAsset")
      ? existingClip.resolvedAsset
      : incomingClip.resolvedAsset,
    params: nextParams,
    lockedFields: Array.from(new Set([...incomingClip.lockedFields, ...existingClip.lockedFields])),
    fieldSource: nextFieldSource,
  };
}

/**
 * Merges imported vault items without overwriting user-locked fields on matching IDs.
 */
export function mergeVaultData(
  existingTemplates: TemplateItem[],
  existingBundles: PairedBundle[],
  existingAnalyses: VideoAnalysis[],
  incoming: VaultExportPayload,
  existingSkills: EditingSkillCard[] = [],
  existingSwipe: SwipeEntry[] = [],
  existingPlans: SavedDirectorPlan[] = [],
  existingTimeline?: TimelineState,
  existingVoiceProfile?: VoiceProfile
): {
  templates: TemplateItem[];
  bundles: PairedBundle[];
  analyses: VideoAnalysis[];
  timeline?: TimelineState;
  editingSkills: EditingSkillCard[];
  swipeEntries: SwipeEntry[];
  directorPlans: SavedDirectorPlan[];
  voiceProfile?: VoiceProfile;
  addedTemplates: number;
  updatedTemplates: number;
  skippedLockedTemplates: number;
  addedBundles: number;
  addedAnalyses: number;
  addedSkills: number;
  addedSwipe: number;
  addedPlans: number;
  restoredTimeline: boolean;
} {
  const tplMap = new Map(existingTemplates.map((t) => [t.id, t]));
  let addedTemplates = 0;
  let updatedTemplates = 0;
  let skippedLockedTemplates = 0;

  for (const inc of incoming.templates) {
    const existing = tplMap.get(inc.id);
    if (!existing) {
      tplMap.set(inc.id, inc);
      addedTemplates++;
    } else if (existing.lockedFields.length === 0) {
      tplMap.set(inc.id, inc);
      updatedTemplates++;
    } else {
      skippedLockedTemplates++;
    }
  }

  const bundleMap = new Map(existingBundles.map((b) => [b.id, b]));
  let addedBundles = 0;
  for (const inc of incoming.bundles) {
    const existing = bundleMap.get(inc.id);
    if (!existing) {
      bundleMap.set(inc.id, inc);
      addedBundles++;
    } else if (existing.lockedFields.length === 0) {
      bundleMap.set(inc.id, inc);
    }
  }

  const analysisMap = new Map(existingAnalyses.map((a) => [a.id, a]));
  let addedAnalyses = 0;
  for (const inc of incoming.analyses) {
    if (!analysisMap.has(inc.id)) {
      analysisMap.set(inc.id, inc);
      addedAnalyses++;
    }
  }

  const skillMap = new Map(existingSkills.map((s) => [s.id, s]));
  let addedSkills = 0;
  for (const inc of incoming.editingSkills ?? []) {
    if (!skillMap.has(inc.id)) {
      skillMap.set(inc.id, inc);
      addedSkills++;
    }
  }

  const swipeMap = new Map(existingSwipe.map((e) => [e.id, e]));
  let addedSwipe = 0;
  for (const inc of incoming.swipeEntries ?? []) {
    if (!swipeMap.has(inc.id)) {
      swipeMap.set(inc.id, inc);
      addedSwipe++;
    }
  }

  const planMap = new Map(existingPlans.map((p) => [p.id, p]));
  let addedPlans = 0;
  for (const inc of incoming.directorPlans ?? []) {
    if (!planMap.has(inc.id)) {
      planMap.set(inc.id, inc);
      addedPlans++;
    }
  }

  let restoredTimeline = false;
  let mergedTimeline = existingTimeline;
  if (incoming.timeline) {
    restoredTimeline = true;
    const existingClipMap = new Map<string, TimelineClip>();
    for (const track of existingTimeline?.tracks ?? []) {
      for (const clip of track.clips) {
        existingClipMap.set(clip.id, clip);
      }
    }
    const sanitizedIncoming = sanitizeTimelineState(incoming.timeline);
    mergedTimeline = {
      ...sanitizedIncoming,
      revision: Math.max(sanitizedIncoming.revision, existingTimeline?.revision ?? 0) + 1,
      tracks: sanitizedIncoming.tracks.map((track) => ({
        ...track,
        clips: track.clips.map((clip) => mergeClipPreservingLocks(clip, existingClipMap.get(clip.id))),
      })),
    };
  }

  const mergedVoiceProfile = hasVoiceProfileContent(existingVoiceProfile)
    ? sanitizeVoiceProfile(existingVoiceProfile)
    : hasVoiceProfileContent(incoming.voiceProfile)
      ? sanitizeVoiceProfile(incoming.voiceProfile)
      : undefined;

  return {
    templates: Array.from(tplMap.values()),
    bundles: Array.from(bundleMap.values()),
    analyses: Array.from(analysisMap.values()),
    ...(mergedTimeline ? { timeline: mergedTimeline } : {}),
    editingSkills: Array.from(skillMap.values()),
    swipeEntries: Array.from(swipeMap.values()),
    directorPlans: Array.from(planMap.values()),
    ...(mergedVoiceProfile ? { voiceProfile: mergedVoiceProfile } : {}),
    addedTemplates,
    updatedTemplates,
    skippedLockedTemplates,
    addedBundles,
    addedAnalyses,
    addedSkills,
    addedSwipe,
    addedPlans,
    restoredTimeline,
  };
}
