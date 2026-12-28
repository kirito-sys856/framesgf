import type { FieldSource } from "../schemas/common";
import type { PairedBundle, TemplateCategory, TemplateItem } from "../schemas/template";
import type {
  ClipSnapshot,
  TimelineClip,
  TimelinePatch,
  TimelinePatchOp,
  TimelineState,
  TimelineTrack,
  TimelineTrackKind,
} from "../schemas/timeline";

export interface PatchValidationResult {
  canApply: boolean;
  revisionConflict: boolean;
  requiresApproval: boolean;
  approvalReasons: string[];
  lockedFieldConflicts: Array<{ clipId: string; field: string }>;
}

export interface PatchDiffEntry {
  opId: string;
  opType: TimelinePatchOp["type"];
  summary: string;
  detail?: string;
  isDestructive: boolean;
  lockedConflict: boolean;
}

export const DEFAULT_TRACK_IDS = {
  video: "trk_video",
  text: "trk_text",
  fx: "trk_fx",
  transition: "trk_transition",
  motion: "trk_motion",
  sfx: "trk_sfx",
} as const;

export function createDefaultTimelineState(durationMs = 15_000): TimelineState {
  const tracks: TimelineTrack[] = [
    { id: DEFAULT_TRACK_IDS.video, kind: "video", name: "Video & Layout", locked: false, muted: false, clips: [] },
    { id: DEFAULT_TRACK_IDS.text, kind: "text", name: "Typography", locked: false, muted: false, clips: [] },
    { id: DEFAULT_TRACK_IDS.fx, kind: "fx", name: "Filter & Grade", locked: false, muted: false, clips: [] },
    { id: DEFAULT_TRACK_IDS.transition, kind: "overlay", name: "Transitions", locked: false, muted: false, clips: [] },
    { id: DEFAULT_TRACK_IDS.motion, kind: "overlay", name: "Kinetic Motion", locked: false, muted: false, clips: [] },
    { id: DEFAULT_TRACK_IDS.sfx, kind: "sfx", name: "SFX & Atmosphere", locked: false, muted: false, clips: [] },
  ];
  return {
    id: "tl_main",
    revision: 0,
    durationMs,
    tracks,
  };
}

export function trackIdForCategory(category: TemplateCategory): string {
  switch (category) {
    case "layout":
      return DEFAULT_TRACK_IDS.video;
    case "typography":
      return DEFAULT_TRACK_IDS.text;
    case "filter":
      return DEFAULT_TRACK_IDS.fx;
    case "transition":
      return DEFAULT_TRACK_IDS.transition;
    case "motion":
      return DEFAULT_TRACK_IDS.motion;
    case "sfx_cue":
    case "atmosphere":
      return DEFAULT_TRACK_IDS.sfx;
  }
}

export function extractFlatParamsFromTemplate(
  template: TemplateItem
): Record<string, string | number | boolean | null> {
  const flat: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(template.params)) {
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean" || v === null) {
      flat[k] = v;
    } else if (Array.isArray(v) && v.every((x) => typeof x === "string")) {
      flat[k] = (v as string[]).join(", ");
    }
  }
  if (template.category === "typography" && flat.sampleText === undefined) {
    flat.sampleText = template.name.split("·")[0]?.trim() || "Headline";
  }
  return flat;
}

export function createAddTemplatePatch(
  state: TimelineState,
  template: TemplateItem,
  startMs: number
): TimelinePatch {
  const targetTrackId = trackIdForCategory(template.category);
  const clampedStart = Math.max(0, Math.min(Math.max(0, state.durationMs - 200), Math.round(startMs)));
  const duration = Math.max(200, Math.min(state.durationMs, template.defaultDurationMs));
  const endMs = Math.min(state.durationMs, clampedStart + duration);
  const clipId = `clip_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const opId = `op_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;

  return {
    patchId: `patch_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
    schemaVersion: "2.0.0",
    baseRevision: state.revision,
    source: "manual",
    summary: `Add "${template.name}" at ${(clampedStart / 1000).toFixed(1)}s`,
    destructive: false,
    requiresApproval: false,
    approvalReasons: [],
    affectedTrackIds: [targetTrackId],
    affectedClipIds: [clipId],
    operations: [
      {
        opId,
        type: "add_clip",
        targetTrackId,
        outputClipIds: [clipId],
        templateId: template.id,
        label: template.name,
        startMs: clampedStart,
        endMs: Math.max(clampedStart + 200, endMs),
        isDestructive: false,
      },
    ],
    createdAt: new Date().toISOString(),
  };
}

export function bundleToTimelinePatch(
  state: TimelineState,
  bundle: PairedBundle,
  templates: TemplateItem[]
): TimelinePatch {
  const tplMap = new Map(templates.map((t) => [t.id, t]));
  const ids: Array<{ id: string; startMs: number }> = [];

  if (bundle.slots.layoutId) ids.push({ id: bundle.slots.layoutId, startMs: 0 });
  if (bundle.slots.typographyId) ids.push({ id: bundle.slots.typographyId, startMs: 300 });
  if (bundle.slots.filterId) ids.push({ id: bundle.slots.filterId, startMs: 0 });
  if (bundle.slots.atmosphereId) ids.push({ id: bundle.slots.atmosphereId, startMs: 0 });

  bundle.slots.transitionIds.forEach((id, idx) => {
    ids.push({ id, startMs: Math.min(state.durationMs - 500, 2200 + idx * 3200) });
  });
  bundle.slots.motionIds.forEach((id, idx) => {
    ids.push({ id, startMs: Math.min(state.durationMs - 1000, idx * 3000) });
  });
  bundle.slots.sfxIds.forEach((id, idx) => {
    ids.push({ id, startMs: Math.min(state.durationMs - 500, 2000 + idx * 2600) });
  });

  const operations: TimelinePatchOp[] = [];
  const affectedTrackIds = new Set<string>();
  const affectedClipIds: string[] = [];

  ids.forEach((entry, idx) => {
    const tpl = tplMap.get(entry.id);
    if (!tpl) return;
    const targetTrackId = trackIdForCategory(tpl.category);
    const clipId = `clip_bnd_${Date.now()}_${idx}`;
    const startMs = Math.max(0, Math.round(entry.startMs));
    const endMs = Math.min(
      state.durationMs,
      startMs + Math.max(250, Math.min(state.durationMs, tpl.defaultDurationMs))
    );
    affectedTrackIds.add(targetTrackId);
    affectedClipIds.push(clipId);
    operations.push({
      opId: `op_bnd_${Date.now()}_${idx}`,
      type: "add_clip",
      targetTrackId,
      outputClipIds: [clipId],
      templateId: tpl.id,
      label: tpl.name,
      startMs,
      endMs: Math.max(startMs + 250, endMs),
      isDestructive: false,
    });
  });

  return {
    patchId: `patch_bnd_${Date.now()}`,
    schemaVersion: "2.0.0",
    baseRevision: state.revision,
    source: "bundle_apply",
    summary: `Load bundle "${bundle.name}" (${operations.length} clips)`,
    destructive: false,
    requiresApproval: false,
    approvalReasons: [],
    affectedTrackIds: Array.from(affectedTrackIds),
    affectedClipIds,
    operations,
    createdAt: new Date().toISOString(),
  };
}

function flattenOverridesToParams(op: TimelinePatchOp): Record<string, string | number | boolean | null> {
  const flat: Record<string, string | number | boolean | null> = {};
  const ov = op.overrides;
  if (!ov) return flat;
  const groups = [ov.typographyParams, ov.filterParams, ov.motionParams, ov.layoutParams, ov.audioParams];
  for (const group of groups) {
    if (!group || typeof group !== "object") continue;
    for (const [k, v] of Object.entries(group)) {
      if (v === undefined) continue;
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean" || v === null) {
        flat[k] = v;
      } else if (Array.isArray(v) && v.every((x) => typeof x === "string")) {
        flat[k] = (v as string[]).join(", ");
      }
    }
  }
  return flat;
}

function flattenOverrideKeys(op: TimelinePatchOp): string[] {
  return Object.keys(flattenOverridesToParams(op));
}

function findClipEntry(
  state: TimelineState,
  clipId: string
): { clip: TimelineClip; track: TimelineTrack; index: number } | null {
  for (const track of state.tracks) {
    const index = track.clips.findIndex((c) => c.id === clipId);
    if (index !== -1) {
      return { clip: track.clips[index], track, index };
    }
  }
  return null;
}

/**
 * Deterministically evaluates revision conflicts, lockedFields collisions,
 * locked tracks, and compounded destructive edits before any patch mutates TimelineState.
 */
export function validateTimelinePatch(
  state: TimelineState,
  patch: TimelinePatch
): PatchValidationResult {
  const approvalReasons: string[] = [];
  const lockedFieldConflicts: Array<{ clipId: string; field: string }> = [];

  if (patch.baseRevision !== state.revision) {
    return {
      canApply: false,
      revisionConflict: true,
      requiresApproval: true,
      approvalReasons: [
        `Patch targets revision ${patch.baseRevision}, but timeline is at revision ${state.revision}.`,
      ],
      lockedFieldConflicts,
    };
  }

  const originalDurations = new Map<string, number>();
  const cumulativeTrimmedMs = new Map<string, number>();

  for (const op of patch.operations) {
    if (op.type === "remove_track" || op.type === "remove_clip") {
      approvalReasons.push(`Destructive operation: ${op.type} (${op.targetClipId ?? op.targetTrackId ?? "unknown"}).`);
    }

    if (op.targetTrackId) {
      const targetTrack = state.tracks.find((t) => t.id === op.targetTrackId);
      if (targetTrack?.locked && patch.source === "ai_chat") {
        approvalReasons.push(`Targets user-locked track "${targetTrack.name}".`);
      }
    }

    if (op.targetClipId) {
      const entry = findClipEntry(state, op.targetClipId);
      if (entry) {
        if (entry.track.locked && patch.source === "ai_chat") {
          approvalReasons.push(`Targets clip "${entry.clip.label}" on a locked track.`);
        }

        if (op.type === "trim_clip") {
          const origDur = originalDurations.get(op.targetClipId) ?? (entry.clip.endMs - entry.clip.startMs);
          originalDurations.set(op.targetClipId, origDur);
          const nextStart = op.startMs ?? entry.clip.startMs;
          const nextEnd = op.endMs ?? entry.clip.endMs;
          const nextDur = Math.max(0, nextEnd - nextStart);
          const delta = Math.max(0, origDur - nextDur);
          const totalDelta = (cumulativeTrimmedMs.get(op.targetClipId) ?? 0) + delta;
          cumulativeTrimmedMs.set(op.targetClipId, totalDelta);
          if (origDur > 0 && totalDelta / origDur > 0.3) {
            approvalReasons.push(
              `Cumulative trim removes ${Math.round((totalDelta / origDur) * 100)}% of clip "${entry.clip.label}".`
            );
          }
        }

        if (patch.source === "ai_chat" && op.type === "update_clip_params" && op.overrides) {
          for (const key of flattenOverrideKeys(op)) {
            if (entry.clip.lockedFields.includes(key)) {
              lockedFieldConflicts.push({ clipId: entry.clip.id, field: key });
            }
          }
        }
        if (patch.source === "ai_chat" && op.unsetKeys) {
          for (const key of op.unsetKeys) {
            if (entry.clip.lockedFields.includes(key)) {
              lockedFieldConflicts.push({ clipId: entry.clip.id, field: key });
            }
          }
        }
        if (patch.source === "ai_chat" && op.type === "trim_clip" && entry.clip.lockedFields.includes("timing")) {
          lockedFieldConflicts.push({ clipId: entry.clip.id, field: "timing" });
        }
      }
    }
  }

  if (lockedFieldConflicts.length > 0) {
    approvalReasons.push(
      `Touches ${lockedFieldConflicts.length} user-locked field(s): ${lockedFieldConflicts
        .map((c) => c.field)
        .join(", ")}.`
    );
  }

  const requiresApproval = approvalReasons.length > 0 || patch.destructive;

  return {
    canApply: true,
    revisionConflict: false,
    requiresApproval,
    approvalReasons: Array.from(new Set(approvalReasons)),
    lockedFieldConflicts,
  };
}

/**
 * Generates human-readable diff lines ("What will change") for AI patch preview.
 */
export function describePatchChanges(
  state: TimelineState,
  patch: TimelinePatch
): PatchDiffEntry[] {
  const validation = validateTimelinePatch(state, patch);
  const conflictSet = new Set(validation.lockedFieldConflicts.map((c) => c.clipId));

  return patch.operations.map((op) => {
    const entry = op.targetClipId ? findClipEntry(state, op.targetClipId) : null;
    const clipLabel = entry ? `"${entry.clip.label}"` : op.label ? `"${op.label}"` : op.targetClipId ?? "clip";
    const lockedConflict = Boolean(op.targetClipId && conflictSet.has(op.targetClipId));

    switch (op.type) {
      case "add_clip":
      case "add_audio_cue":
        return {
          opId: op.opId,
          opType: op.type,
          summary: `Add ${clipLabel} (${((op.startMs ?? 0) / 1000).toFixed(1)}s–${((op.endMs ?? (op.startMs ?? 0) + (op.durationMs ?? 1200)) / 1000).toFixed(1)}s)`,
          detail: op.targetTrackId ? `Track: ${state.tracks.find((t) => t.id === op.targetTrackId)?.name ?? op.targetTrackId}` : undefined,
          isDestructive: false,
          lockedConflict: false,
        };
      case "remove_clip":
        return {
          opId: op.opId,
          opType: op.type,
          summary: `Delete clip ${clipLabel}`,
          isDestructive: true,
          lockedConflict,
        };
      case "remove_track":
        return {
          opId: op.opId,
          opType: op.type,
          summary: `Delete track "${state.tracks.find((t) => t.id === op.targetTrackId)?.name ?? op.targetTrackId}"`,
          isDestructive: true,
          lockedConflict: false,
        };
      case "trim_clip":
      case "move_clip": {
        const prevRange = entry
          ? `${(entry.clip.startMs / 1000).toFixed(1)}s–${(entry.clip.endMs / 1000).toFixed(1)}s`
          : "?";
        const nextRange = `${((op.startMs ?? entry?.clip.startMs ?? 0) / 1000).toFixed(1)}s–${((op.endMs ?? entry?.clip.endMs ?? 0) / 1000).toFixed(1)}s`;
        return {
          opId: op.opId,
          opType: op.type,
          summary: `${op.type === "trim_clip" ? "Trim" : "Move"} ${clipLabel}: ${prevRange} → ${nextRange}`,
          isDestructive: false,
          lockedConflict,
        };
      }
      case "split_clip":
        return {
          opId: op.opId,
          opType: op.type,
          summary: `Split ${clipLabel} at ${((op.splitAtMs ?? 0) / 1000).toFixed(1)}s`,
          isDestructive: false,
          lockedConflict,
        };
      case "update_clip_params":
      case "set_filter":
      case "set_transition": {
        const incoming = flattenOverridesToParams(op);
        const changes = Object.entries(incoming).map(([k, v]) => {
          const prev = entry?.clip.params[k];
          const lockTag = entry?.clip.lockedFields.includes(k) ? " [locked]" : "";
          return `${k}: ${prev ?? "unset"} → ${v}${lockTag}`;
        });
        return {
          opId: op.opId,
          opType: op.type,
          summary: `Update ${clipLabel} (${op.mergeMode ?? "merge"})`,
          detail: changes.length > 0 ? changes.join(" · ") : op.unsetKeys?.length ? `Unset: ${op.unsetKeys.join(", ")}` : undefined,
          isDestructive: false,
          lockedConflict,
        };
      }
      case "set_duration":
        return {
          opId: op.opId,
          opType: op.type,
          summary: `Set timeline duration: ${(state.durationMs / 1000).toFixed(1)}s → ${((op.durationMs ?? state.durationMs) / 1000).toFixed(1)}s`,
          isDestructive: false,
          lockedConflict: false,
        };
      default:
        return {
          opId: op.opId,
          opType: op.type,
          summary: `${op.type} on ${clipLabel}`,
          isDestructive: op.isDestructive,
          lockedConflict,
        };
    }
  });
}

function cloneState(state: TimelineState): TimelineState {
  return {
    ...state,
    tracks: state.tracks.map((t) => ({
      ...t,
      clips: t.clips.map((c) => ({
        ...c,
        ...(c.kineticMeta ? { kineticMeta: { ...c.kineticMeta } } : {}),
        lockedFields: [...c.lockedFields],
        fieldSource: { ...c.fieldSource },
        params: { ...c.params },
        resolvedAsset: c.resolvedAsset ? { ...c.resolvedAsset } : c.resolvedAsset,
      })),
    })),
  };
}

/**
 * Applies a validated TimelinePatch deterministically, capturing pre-image
 * snapshots so undo/redo works cleanly even after splits, trims, or deletes.
 */
export function applyTimelinePatch(
  state: TimelineState,
  patch: TimelinePatch,
  options?: { allowLockedOverride?: boolean; approvalGranted?: boolean; templates?: TemplateItem[] }
): { ok: true; nextState: TimelineState; appliedPatch: TimelinePatch } | { ok: false; error: string; validation: PatchValidationResult } {
  const validation = validateTimelinePatch(state, patch);
  if (!validation.canApply) {
    return {
      ok: false,
      error: validation.approvalReasons[0] ?? "Timeline revision conflict.",
      validation,
    };
  }
  if (validation.requiresApproval && !options?.approvalGranted && patch.source === "ai_chat") {
    return {
      ok: false,
      error: "Approval required before applying destructive or locked-field edits.",
      validation,
    };
  }

  if (patch.nextStateSnapshot) {
    const nextSnapshot = cloneState(patch.nextStateSnapshot);
    nextSnapshot.revision = state.revision + 1;
    return {
      ok: true,
      nextState: nextSnapshot,
      appliedPatch: {
        ...patch,
        previousStateSnapshot: cloneState(state),
        nextStateSnapshot: cloneState(nextSnapshot),
      },
    };
  }

  const next = cloneState(state);
  const previousClips: ClipSnapshot[] = [];
  const snapshotIds = new Set<string>();
  const pinnedOps: TimelinePatchOp[] = [];
  const templateMap = new Map((options?.templates ?? []).map((t) => [t.id, t]));

  const recordSnapshot = (trackId: string, clip: TimelineClip, index: number) => {
    if (snapshotIds.has(clip.id)) return;
    snapshotIds.add(clip.id);
    previousClips.push({
      trackId,
      index,
      clip: {
        ...clip,
        ...(clip.kineticMeta ? { kineticMeta: { ...clip.kineticMeta } } : {}),
        lockedFields: [...clip.lockedFields],
        fieldSource: { ...clip.fieldSource },
        params: { ...clip.params },
        resolvedAsset: clip.resolvedAsset ? { ...clip.resolvedAsset } : clip.resolvedAsset,
      },
    });
  };

  for (const rawOp of patch.operations) {
    const op: TimelinePatchOp = { ...rawOp };
    switch (op.type) {
      case "set_duration": {
        if (typeof op.durationMs === "number" && op.durationMs > 0) {
          next.durationMs = Math.max(2000, Math.round(op.durationMs));
        }
        break;
      }
      case "add_track": {
        const trackId = op.targetTrackId ?? `trk_${op.opId}`;
        op.targetTrackId = trackId;
        if (!next.tracks.some((t) => t.id === trackId)) {
          next.tracks.push({
            id: trackId,
            kind: (op.trackKind ?? "overlay") as TimelineTrackKind,
            name: op.label ?? "New Track",
            locked: false,
            muted: false,
            clips: [],
          });
        }
        break;
      }
      case "remove_track": {
        const idx = next.tracks.findIndex((t) => t.id === op.targetTrackId);
        if (idx !== -1) {
          next.tracks[idx].clips.forEach((c, ci) => recordSnapshot(next.tracks[idx].id, c, ci));
          next.tracks.splice(idx, 1);
        }
        break;
      }
      case "add_clip":
      case "add_audio_cue": {
        const fallbackTrack = op.type === "add_audio_cue" ? DEFAULT_TRACK_IDS.sfx : DEFAULT_TRACK_IDS.text;
        const track = next.tracks.find((t) => t.id === (op.targetTrackId ?? fallbackTrack)) ?? next.tracks[0];
        if (track) {
          const tpl = op.templateId ? templateMap.get(op.templateId) : undefined;
          const clipId = op.outputClipIds?.[0] ?? `clip_${op.opId}`;
          op.outputClipIds = [clipId];
          op.targetTrackId = track.id;

          const baseParams = tpl ? extractFlatParamsFromTemplate(tpl) : {};
          const incoming = flattenOverridesToParams(op);
          const merged = { ...baseParams, ...incoming };
          const sources: Record<string, FieldSource> = {};
          for (const k of Object.keys(baseParams)) sources[k] = tpl?.fieldSource[k] ?? "default";
          for (const k of Object.keys(incoming)) sources[k] = patch.source === "manual" ? "user" : "ai";

          const startMs = Math.max(0, Math.round(op.startMs ?? 0));
          const dur = op.durationMs ?? tpl?.defaultDurationMs ?? 1500;
          const endMs = Math.max(startMs + 150, Math.round(op.endMs ?? startMs + dur));

          track.clips.push({
            id: clipId,
            trackId: track.id,
            label: op.label ?? tpl?.name ?? "Clip",
            startMs,
            endMs,
            templateId: op.templateId,
            lockedFields: tpl ? [...tpl.lockedFields] : [],
            fieldSource: sources,
            params: merged,
          });
        }
        break;
      }
      case "remove_clip": {
        for (const track of next.tracks) {
          const ci = track.clips.findIndex((c) => c.id === op.targetClipId);
          if (ci !== -1) {
            recordSnapshot(track.id, track.clips[ci], ci);
            track.clips.splice(ci, 1);
            break;
          }
        }
        break;
      }
      case "trim_clip":
      case "move_clip": {
        for (const track of next.tracks) {
          const ci = track.clips.findIndex((c) => c.id === op.targetClipId);
          if (ci !== -1) {
            const clip = track.clips[ci];
            recordSnapshot(track.id, clip, ci);
            if (typeof op.startMs === "number") clip.startMs = Math.max(0, Math.round(op.startMs));
            if (typeof op.endMs === "number") clip.endMs = Math.max(clip.startMs + 100, Math.round(op.endMs));
            if (patch.source === "manual") {
              clip.fieldSource.timing = "user";
              if (!clip.lockedFields.includes("timing")) clip.lockedFields.push("timing");
            }
            break;
          }
        }
        break;
      }
      case "split_clip": {
        for (const track of next.tracks) {
          const ci = track.clips.findIndex((c) => c.id === op.targetClipId);
          if (ci !== -1) {
            const orig = track.clips[ci];
            if (typeof op.splitAtMs === "number" && op.splitAtMs > orig.startMs + 100 && op.splitAtMs < orig.endMs - 100) {
              recordSnapshot(track.id, orig, ci);
              const leftId = op.outputClipIds?.[0] ?? `${orig.id}_a_${op.opId}`;
              const rightId = op.outputClipIds?.[1] ?? `${orig.id}_b_${op.opId}`;
              op.outputClipIds = [leftId, rightId];
              const leftClip: TimelineClip = { ...orig, id: leftId, endMs: Math.round(op.splitAtMs) };
              const rightClip: TimelineClip = { ...orig, id: rightId, startMs: Math.round(op.splitAtMs) };
              track.clips.splice(ci, 1, leftClip, rightClip);
            }
            break;
          }
        }
        break;
      }
      case "update_clip_params":
      case "set_filter":
      case "set_transition": {
        for (const track of next.tracks) {
          const ci = track.clips.findIndex((c) => c.id === op.targetClipId);
          if (ci !== -1) {
            const clip = track.clips[ci];
            recordSnapshot(track.id, clip, ci);
            const incoming = flattenOverridesToParams(op);
            const sourceTag: FieldSource = patch.source === "manual" ? "user" : "ai";
            const baseParams = op.mergeMode === "replace" ? {} : { ...clip.params };

            if (typeof op.label === "string" && op.label.trim()) {
              if (patch.source !== "ai_chat" || !clip.lockedFields.includes("label") || options?.allowLockedOverride) {
                clip.label = op.label.trim();
                clip.fieldSource.label = sourceTag;
                if (patch.source === "manual" && !clip.lockedFields.includes("label")) {
                  clip.lockedFields.push("label");
                }
              }
            }

            for (const key of op.unsetKeys ?? []) {
              if (patch.source === "ai_chat" && clip.lockedFields.includes(key) && !options?.allowLockedOverride) {
                continue;
              }
              delete baseParams[key];
            }

            for (const [k, v] of Object.entries(incoming)) {
              if (patch.source === "ai_chat" && clip.lockedFields.includes(k) && !options?.allowLockedOverride) {
                continue;
              }
              baseParams[k] = v;
              clip.fieldSource[k] = sourceTag;
              if (patch.source === "manual" && !clip.lockedFields.includes(k)) {
                clip.lockedFields.push(k);
              }
            }
            clip.params = baseParams;
            break;
          }
        }
        break;
      }
      default:
        break;
    }
    pinnedOps.push(op);
  }

  next.revision = state.revision + 1;

  return {
    ok: true,
    nextState: next,
    appliedPatch: {
      ...patch,
      operations: pinnedOps,
      destructive: validation.requiresApproval,
      requiresApproval: validation.requiresApproval,
      approvalReasons: validation.approvalReasons,
      previousClips,
      previousDurationMs: state.durationMs,
    },
  };
}

/**
 * Deterministic Undo powered by `previousClips` pre-image snapshots + pinned `outputClipIds`.
 */
export function undoTimelinePatch(
  state: TimelineState,
  appliedPatch: TimelinePatch
): TimelineState {
  if (appliedPatch.previousStateSnapshot) {
    const restoredFull = cloneState(appliedPatch.previousStateSnapshot);
    restoredFull.revision = state.revision + 1;
    return restoredFull;
  }

  const next = cloneState(state);

  // Remove any clips created by add_clip, add_audio_cue, or split_clip
  const createdIds = new Set<string>();
  for (const op of appliedPatch.operations) {
    if (op.type === "add_clip" || op.type === "add_audio_cue" || op.type === "split_clip") {
      for (const cid of op.outputClipIds ?? []) {
        createdIds.add(cid);
      }
    }
    if (op.type === "add_track" && op.targetTrackId) {
      next.tracks = next.tracks.filter((t) => t.id !== op.targetTrackId);
    }
  }

  if (createdIds.size > 0) {
    for (const track of next.tracks) {
      track.clips = track.clips.filter((c) => !createdIds.has(c.id));
    }
  }

  // Restore exact pre-image clip snapshots
  const snapshots = [...(appliedPatch.previousClips ?? [])].sort((a, b) => a.index - b.index);
  for (const snap of snapshots) {
    const track = next.tracks.find((t) => t.id === snap.trackId);
    if (!track) continue;
    const restored: TimelineClip = {
      ...snap.clip,
      ...(snap.clip.kineticMeta ? { kineticMeta: { ...snap.clip.kineticMeta } } : {}),
      lockedFields: [...snap.clip.lockedFields],
      fieldSource: { ...snap.clip.fieldSource },
      params: { ...snap.clip.params },
      resolvedAsset: snap.clip.resolvedAsset ? { ...snap.clip.resolvedAsset } : snap.clip.resolvedAsset,
    };
    const existingIdx = track.clips.findIndex((c) => c.id === restored.id);
    if (existingIdx !== -1) {
      track.clips[existingIdx] = restored;
    } else {
      const insertAt = Math.min(track.clips.length, Math.max(0, snap.index));
      track.clips.splice(insertAt, 0, restored);
    }
  }

  if (typeof appliedPatch.previousDurationMs === "number" && appliedPatch.previousDurationMs > 0) {
    next.durationMs = appliedPatch.previousDurationMs;
  }

  next.revision = state.revision + 1;
  return next;
}
