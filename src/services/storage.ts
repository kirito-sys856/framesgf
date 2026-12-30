import type { PairedBundle, TemplateItem } from "../schemas/template.ts";
import type { TimelineState } from "../schemas/timeline.ts";
import type { VideoAnalysis } from "../schemas/videoAnalysis.ts";
import type { EditingSkillCard, SwipeEntry } from "../schemas/growth.ts";
import type { SavedDirectorPlan } from "../schemas/director.ts";
import type { VoiceProfile } from "../core/voiceHumanizer.ts";
import { sanitizeVoiceProfile } from "../core/voiceHumanizer.ts";
import { sanitizeTimelineState } from "../schemas/validators.ts";
import { createDefaultTimelineState } from "../core/patchEngine.ts";

const STORAGE_KEY = "framevault.vault.v2";
const TIMELINE_KEY = "framevault.timeline.v2";
const SKILLS_KEY = "framevault.skills.v1";
const SWIPE_KEY = "framevault.swipe.v1";
const PLANS_KEY = "framevault.plans.v1";
const VOICE_KEY = "framevault.voice.v1";
// Warn proactively around ~3.5MB (typical browser localStorage cap is ~5MB UTF-16/UTF-8)
export const STORAGE_WARN_BYTES = 3_500_000;

export interface VaultState {
  templates: TemplateItem[];
  bundles: PairedBundle[];
  analyses: VideoAnalysis[];
}

export interface StorageWriteResult {
  ok: boolean;
  quotaExceeded: boolean;
  approxBytes: number;
  error?: string;
}

function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: string; code?: number; message?: string };
  return (
    e.name === "QuotaExceededError" ||
    e.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    e.code === 22 ||
    e.code === 1014 ||
    /quota/i.test(e.message ?? "")
  );
}

export function estimateStorageBytes(serialized: string): number {
  return serialized.length * 2; // UTF-16 JS string footprint in localStorage
}

export function loadVaultState(): VaultState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { templates: [], bundles: [], analyses: [] };
    const parsed = JSON.parse(raw) as Partial<VaultState>;
    return {
      templates: Array.isArray(parsed.templates) ? parsed.templates : [],
      bundles: Array.isArray(parsed.bundles) ? parsed.bundles : [],
      analyses: Array.isArray(parsed.analyses) ? parsed.analyses : [],
    };
  } catch {
    return { templates: [], bundles: [], analyses: [] };
  }
}

export function saveVaultState(state: VaultState): StorageWriteResult {
  let serialized = "";
  try {
    serialized = JSON.stringify(state);
    window.localStorage.setItem(STORAGE_KEY, serialized);
    return {
      ok: true,
      quotaExceeded: false,
      approxBytes: estimateStorageBytes(serialized),
    };
  } catch (err: unknown) {
    const quota = isQuotaError(err);
    return {
      ok: false,
      quotaExceeded: quota,
      approxBytes: estimateStorageBytes(serialized),
      error: quota
        ? "Browser storage is full (QuotaExceededError). Export your Vault JSON now and delete older templates to keep saving."
        : err instanceof Error
          ? err.message
          : "Failed to save Vault to local browser storage.",
    };
  }
}

export function loadTimelineState(): TimelineState {
  try {
    const raw = window.localStorage.getItem(TIMELINE_KEY);
    if (!raw) return createDefaultTimelineState(15_000);
    const parsed = JSON.parse(raw) as Partial<TimelineState>;
    if (!parsed || !Array.isArray(parsed.tracks) || parsed.tracks.length === 0) {
      return createDefaultTimelineState(15_000);
    }
    const audioOffsetMs =
      typeof parsed.audioOffsetMs === "number" &&
      Number.isFinite(parsed.audioOffsetMs) &&
      parsed.audioOffsetMs >= 0
        ? Math.round(parsed.audioOffsetMs)
        : 0;
    const visualMode =
      parsed.visualMode === "pure-kinetic" || parsed.visualMode === "broll-type"
        ? parsed.visualMode
        : undefined;
    return {
      id: typeof parsed.id === "string" ? parsed.id : "tl_main",
      revision: typeof parsed.revision === "number" ? parsed.revision : 0,
      durationMs: typeof parsed.durationMs === "number" && parsed.durationMs >= 2000 ? parsed.durationMs : 15_000,
      audioOffsetMs,
      ...(visualMode ? { visualMode } : {}),
      tracks: parsed.tracks,
    };
  } catch {
    return createDefaultTimelineState(15_000);
  }
}

export function saveTimelineState(state: TimelineState): StorageWriteResult {
  let serialized = "";
  try {
    // Strip ephemeral blob: previewUrl strings before persisting to localStorage
    // while keeping resolvedAsset metadata (title, provider, lockedFields) intact.
    const sanitized = sanitizeTimelineState(state);
    serialized = JSON.stringify(sanitized);
    window.localStorage.setItem(TIMELINE_KEY, serialized);
    return {
      ok: true,
      quotaExceeded: false,
      approxBytes: estimateStorageBytes(serialized),
    };
  } catch (err: unknown) {
    const quota = isQuotaError(err);
    return {
      ok: false,
      quotaExceeded: quota,
      approxBytes: estimateStorageBytes(serialized),
      error: quota
        ? "Browser storage is full while saving the Timeline. Export your Vault JSON and free space before refreshing."
        : err instanceof Error
          ? err.message
          : "Failed to save Timeline to local browser storage.",
    };
  }
}

export function loadEditingSkills(): EditingSkillCard[] {
  try {
    const raw = window.localStorage.getItem(SKILLS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as EditingSkillCard[]) : [];
  } catch {
    return [];
  }
}

export function saveEditingSkills(skills: EditingSkillCard[]): StorageWriteResult {
  let serialized = "";
  try {
    serialized = JSON.stringify(skills);
    window.localStorage.setItem(SKILLS_KEY, serialized);
    return {
      ok: true,
      quotaExceeded: false,
      approxBytes: estimateStorageBytes(serialized),
    };
  } catch (err: unknown) {
    const quota = isQuotaError(err);
    return {
      ok: false,
      quotaExceeded: quota,
      approxBytes: estimateStorageBytes(serialized),
      error: quota
        ? "Browser storage is full (QuotaExceededError) while saving Editing Skills. Export your Vault JSON now."
        : err instanceof Error
          ? err.message
          : "Failed to save Editing Skills to local browser storage.",
    };
  }
}

export function loadSwipeEntries(): SwipeEntry[] {
  try {
    const raw = window.localStorage.getItem(SWIPE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SwipeEntry[]) : [];
  } catch {
    return [];
  }
}

export function saveSwipeEntries(entries: SwipeEntry[]): StorageWriteResult {
  let serialized = "";
  try {
    serialized = JSON.stringify(entries);
    window.localStorage.setItem(SWIPE_KEY, serialized);
    return {
      ok: true,
      quotaExceeded: false,
      approxBytes: estimateStorageBytes(serialized),
    };
  } catch (err: unknown) {
    const quota = isQuotaError(err);
    return {
      ok: false,
      quotaExceeded: quota,
      approxBytes: estimateStorageBytes(serialized),
      error: quota
        ? "Browser storage is full (QuotaExceededError) while saving Swipe File entries. Export your Vault JSON now."
        : err instanceof Error
          ? err.message
          : "Failed to save Swipe File entries to local browser storage.",
    };
  }
}

export function loadDirectorPlans(): SavedDirectorPlan[] {
  try {
    const raw = window.localStorage.getItem(PLANS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SavedDirectorPlan[]) : [];
  } catch {
    return [];
  }
}

export function saveDirectorPlans(plans: SavedDirectorPlan[]): StorageWriteResult {
  let serialized = "";
  try {
    serialized = JSON.stringify(plans);
    window.localStorage.setItem(PLANS_KEY, serialized);
    return {
      ok: true,
      quotaExceeded: false,
      approxBytes: estimateStorageBytes(serialized),
    };
  } catch (err: unknown) {
    const quota = isQuotaError(err);
    return {
      ok: false,
      quotaExceeded: quota,
      approxBytes: estimateStorageBytes(serialized),
      error: quota
        ? "Browser storage is full (QuotaExceededError) while saving Director Plans. Export your Vault JSON now."
        : err instanceof Error
          ? err.message
          : "Failed to save Director Plans to local browser storage.",
    };
  }
}

export function loadVoiceProfile(): VoiceProfile {
  try {
    const raw = window.localStorage.getItem(VOICE_KEY);
    if (!raw) return sanitizeVoiceProfile(null);
    return sanitizeVoiceProfile(JSON.parse(raw));
  } catch {
    return sanitizeVoiceProfile(null);
  }
}

export function saveVoiceProfile(profile: VoiceProfile): StorageWriteResult {
  let serialized = "";
  try {
    serialized = JSON.stringify(sanitizeVoiceProfile(profile));
    window.localStorage.setItem(VOICE_KEY, serialized);
    return {
      ok: true,
      quotaExceeded: false,
      approxBytes: estimateStorageBytes(serialized),
    };
  } catch (err: unknown) {
    const quota = isQuotaError(err);
    return {
      ok: false,
      quotaExceeded: quota,
      approxBytes: estimateStorageBytes(serialized),
      error: quota
        ? "Browser storage is full (QuotaExceededError) while saving Voice Profile."
        : err instanceof Error
          ? err.message
          : "Failed to save Voice Profile to local browser storage.",
    };
  }
}
