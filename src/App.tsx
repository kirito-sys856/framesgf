import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, AlertTriangle } from "lucide-react";
import type { PairedBundle, TemplateItem } from "./schemas/template.ts";
import type { SessionRawMediaItem, TimelinePatch, TimelineState, VisualMode } from "./schemas/timeline.ts";
import type { ResolvedAudioAsset, VideoAnalysis } from "./schemas/videoAnalysis.ts";
import type { EditingSkillCard, SwipeEntry } from "./schemas/growth.ts";
import type { SavedDirectorPlan } from "./schemas/director.ts";
import type { AspectRatio } from "./schemas/common.ts";
import type { StockMediaAsset } from "./schemas/media.ts";
import { buildProxiedMediaUrl, stockMediaToClipParams } from "./schemas/media.ts";
import { mergeBundlesWithBuiltins, mergeTemplatesWithBuiltins } from "./core/builtinBundles.ts";
import { DEFAULT_TRACK_IDS, applyTimelinePatch, undoTimelinePatch } from "./core/patchEngine.ts";
import { sfxEngine } from "./audio/sfxEngine.ts";
import { mergeVaultData, parseVaultImport, serializeVaultExport } from "./core/vaultIO.ts";
import { fetchHealthStatus } from "./services/apiClient.ts";
import type { VoiceProfile } from "./core/voiceHumanizer.ts";
import {
  STORAGE_WARN_BYTES,
  loadDirectorPlans,
  loadEditingSkills,
  loadSwipeEntries,
  loadTimelineState,
  loadVaultState,
  loadVoiceProfile,
  saveDirectorPlans,
  saveEditingSkills,
  saveSwipeEntries,
  saveTimelineState,
  saveVaultState,
  saveVoiceProfile,
} from "./services/storage.ts";
import { SetupBanner } from "./components/shared/SetupBanner.tsx";
import { VideoAnalyzerView } from "./components/analyzer/VideoAnalyzerView.tsx";
import { TemplateVaultView } from "./components/vault/TemplateVaultView.tsx";
import { BundlesView } from "./components/vault/BundlesView.tsx";
import { TimelineEditorView } from "./components/timeline/TimelineEditorView.tsx";
import type { SessionSongAsset } from "./components/timeline/TimelineEditorView.tsx";
import type { PreviewBackdropMeta, SessionBgMedia } from "./components/timeline/TimelinePreview.tsx";
import { UploadDeskView } from "./components/uploadDesk/UploadDeskView.tsx";
import { SongDirectorView } from "./components/director/SongDirectorView.tsx";

type ActiveTab = "analyze" | "vault" | "bundles" | "timeline" | "director" | "upload-desk";

const MAX_RAW_FILES = 20;
const RAW_PROBE_TIMEOUT_MS = 8_000;

function makeRawAssetId(): string {
  const suffix =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 10)
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  return `raw_${suffix}`;
}

function inferRawMediaKind(file: File): "video" | "image" | null {
  const lower = file.name.toLowerCase();
  if (file.type.startsWith("video/") || /\.(mp4|mov|webm|m4v)$/.test(lower)) {
    return "video";
  }
  if (file.type.startsWith("image/") || /\.(jpe?g|png|webp|gif)$/.test(lower)) {
    return "image";
  }
  return null;
}

async function probeRawMediaFile(
  file: File
): Promise<
  { ok: true; item: SessionRawMediaItem } | { ok: false; fileName: string; reason: string }
> {
  const kind = inferRawMediaKind(file);
  if (!kind) {
    return { ok: false, fileName: file.name, reason: "unsupported file type" };
  }
  const objectUrl = URL.createObjectURL(file);

  if (kind === "image") {
    return await new Promise((resolve) => {
      const img = new Image();
      let settled = false;
      const done = (ok: boolean, reason?: string) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        img.onload = null;
        img.onerror = null;
        if (!ok || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
          URL.revokeObjectURL(objectUrl);
          resolve({ ok: false, fileName: file.name, reason: reason ?? "image could not load" });
        } else {
          resolve({
            ok: true,
            item: {
              id: makeRawAssetId(),
              name: file.name,
              kind: "image",
              objectUrl,
              durationMs: 3_000,
              width: img.naturalWidth,
              height: img.naturalHeight,
            },
          });
        }
      };
      const timer = window.setTimeout(() => done(false, "timed out"), RAW_PROBE_TIMEOUT_MS);
      img.onload = () => done(true);
      img.onerror = () => done(false, "image decode error");
      img.src = objectUrl;
    });
  }

  return await new Promise((resolve) => {
    const video = document.createElement("video");
    video.preload = "metadata";
    video.muted = true;
    video.playsInline = true;

    let settled = false;
    const cleanupVideo = () => {
      video.onloadeddata = null;
      video.onerror = null;
      video.pause();
      video.removeAttribute("src");
      video.load();
    };

    const done = (ok: boolean, reason?: string) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      const width = video.videoWidth;
      const height = video.videoHeight;
      const rawDur = video.duration;
      cleanupVideo();
      if (!ok || width <= 0 || height <= 0) {
        URL.revokeObjectURL(objectUrl);
        resolve({
          ok: false,
          fileName: file.name,
          reason: reason ?? "video codec unsupported in browser (0px frame)",
        });
      } else {
        const durationMs =
          Number.isFinite(rawDur) && rawDur > 0
            ? Math.max(1_200, Math.round(rawDur * 1000))
            : 4_000;
        resolve({
          ok: true,
          item: {
            id: makeRawAssetId(),
            name: file.name,
            kind: "video",
            objectUrl,
            durationMs,
            width,
            height,
          },
        });
      }
    };

    const timer = window.setTimeout(() => {
      done(video.videoWidth > 0 && video.videoHeight > 0, "video load timed out");
    }, RAW_PROBE_TIMEOUT_MS);
    video.onloadeddata = () => done(true);
    video.onerror = () => done(false, "unsupported video codec or corrupt file");
    video.src = objectUrl;
    video.load();
  });
}

function collectReferencedRawIds(
  tl: TimelineState,
  undo: TimelinePatch[],
  redo: TimelinePatch[]
): Set<string> {
  const ids = new Set<string>();
  for (const track of tl.tracks) {
    for (const clip of track.clips) {
      const id =
        clip.rawAssetId || (typeof clip.params.rawAssetId === "string" ? clip.params.rawAssetId : "");
      if (id) ids.add(id);
    }
  }
  for (const patch of [...undo, ...redo]) {
    for (const snap of patch.previousClips ?? []) {
      const id =
        snap.clip.rawAssetId ||
        (typeof snap.clip.params.rawAssetId === "string" ? snap.clip.params.rawAssetId : "");
      if (id) ids.add(id);
    }
  }
  return ids;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>("analyze");
  const [geminiConfigured, setGeminiConfigured] = useState<boolean>(true);
  const [bannerDismissed, setBannerDismissed] = useState(false);

  const [templates, setTemplates] = useState<TemplateItem[]>(() => loadVaultState().templates);
  const [bundles, setBundles] = useState<PairedBundle[]>(() => loadVaultState().bundles);
  const [analyses, setAnalyses] = useState<VideoAnalysis[]>(() => loadVaultState().analyses);
  const [editingSkills, setEditingSkills] = useState<EditingSkillCard[]>(() => loadEditingSkills());
  const [swipeEntries, setSwipeEntries] = useState<SwipeEntry[]>(() => loadSwipeEntries());
  const [directorPlans, setDirectorPlans] = useState<SavedDirectorPlan[]>(() => loadDirectorPlans());
  const [voiceProfile, setVoiceProfile] = useState<VoiceProfile>(() => loadVoiceProfile());

  const [timeline, setTimeline] = useState<TimelineState>(() => loadTimelineState());
  const [undoStack, setUndoStack] = useState<TimelinePatch[]>([]);
  const [redoStack, setRedoStack] = useState<TimelinePatch[]>([]);

  // Session-only media blob URLs (never saved to localStorage; always revoked on swap/reset/unmount)
  const [sessionSong, setSessionSong] = useState<SessionSongAsset | null>(null);
  const [songMuted, setSongMuted] = useState(false);
  const [backdropMeta, setBackdropMeta] = useState<PreviewBackdropMeta | null>(null);
  const [timelineAspectRatio, setTimelineAspectRatio] = useState<AspectRatio>("9:16");
  const [bgMedia, setBgMedia] = useState<SessionBgMedia | null>(null);
  const [rawMediaRegistry, setRawMediaRegistry] = useState<Record<string, SessionRawMediaItem>>({});
  const [activeRawIds, setActiveRawIds] = useState<string[]>([]);
  const [rawMediaWarnings, setRawMediaWarnings] = useState<string[]>([]);
  const [probingRawMedia, setProbingRawMedia] = useState(false);
  const sessionSongUrlRef = useRef<string | null>(null);
  const bgMediaUrlRef = useRef<string | null>(null);
  const rawMediaRegistryRef = useRef<Record<string, SessionRawMediaItem>>({});

  useEffect(() => {
    sessionSongUrlRef.current = sessionSong?.objectUrl ?? null;
  }, [sessionSong]);

  useEffect(() => {
    bgMediaUrlRef.current = bgMedia?.objectUrl ?? null;
  }, [bgMedia]);

  useEffect(() => {
    rawMediaRegistryRef.current = rawMediaRegistry;
  }, [rawMediaRegistry]);

  // Revoke & prune any raw media entries no longer in the active tray AND no longer referenced by timeline/undo/redo
  useEffect(() => {
    const referenced = collectReferencedRawIds(timeline, undoStack, redoStack);
    const activeSet = new Set(activeRawIds);
    const toRemove = Object.keys(rawMediaRegistry).filter(
      (id) => !activeSet.has(id) && !referenced.has(id)
    );
    if (toRemove.length === 0) return;

    for (const id of toRemove) {
      const url = rawMediaRegistry[id]?.objectUrl;
      if (url?.startsWith("blob:")) {
        URL.revokeObjectURL(url);
      }
    }
    setRawMediaRegistry((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const id of toRemove) {
        if (id in next) {
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [timeline, undoStack, redoStack, activeRawIds, rawMediaRegistry]);

  useEffect(() => {
    return () => {
      if (sessionSongUrlRef.current?.startsWith("blob:")) {
        URL.revokeObjectURL(sessionSongUrlRef.current);
      }
      if (bgMediaUrlRef.current?.startsWith("blob:")) {
        URL.revokeObjectURL(bgMediaUrlRef.current);
      }
      for (const item of Object.values(rawMediaRegistryRef.current)) {
        if (item.objectUrl.startsWith("blob:")) {
          URL.revokeObjectURL(item.objectUrl);
        }
      }
    };
  }, []);

  const effectiveTemplates = useMemo(() => mergeTemplatesWithBuiltins(templates), [templates]);
  const effectiveBundles = useMemo(() => mergeBundlesWithBuiltins(bundles), [bundles]);
  const activeRawMediaItems = useMemo(
    () =>
      activeRawIds
        .map((id) => rawMediaRegistry[id])
        .filter((x): x is SessionRawMediaItem => Boolean(x)),
    [activeRawIds, rawMediaRegistry]
  );

  const [storageWarnings, setStorageWarnings] = useState<
    Partial<
      Record<
        "vault" | "timeline" | "skills" | "swipe" | "plans" | "voice",
        { kind: "warn" | "quota"; message: string }
      >
    >
  >({});
  const [storageApproxBytes, setStorageApproxBytes] = useState<number>(0);

  useEffect(() => {
    void fetchHealthStatus().then((status) => {
      setGeminiConfigured(status.geminiConfigured);
    });
  }, []);

  useEffect(() => {
    const res = saveVaultState({ templates, bundles, analyses });
    setStorageApproxBytes(res.approxBytes);
    setStorageWarnings((prev) => {
      const next = { ...prev };
      if (!res.ok) {
        next.vault = {
          kind: "quota",
          message: res.error ?? "Browser storage is full. Export your Vault JSON immediately.",
        };
      } else if (res.approxBytes >= STORAGE_WARN_BYTES) {
        const mb = (res.approxBytes / 1_000_000).toFixed(1);
        next.vault = {
          kind: "warn",
          message: `Local browser storage is getting full (~${mb} MB used). Export a Vault JSON backup soon and prune unused analyses.`,
        };
      } else {
        delete next.vault;
      }
      return next;
    });
  }, [templates, bundles, analyses]);

  useEffect(() => {
    const res = saveTimelineState(timeline);
    setStorageWarnings((prev) => {
      const next = { ...prev };
      if (!res.ok) {
        next.timeline = {
          kind: "quota",
          message: res.error ?? "Browser storage is full while saving timeline. Export your Vault JSON immediately.",
        };
      } else {
        delete next.timeline;
      }
      return next;
    });
  }, [timeline]);

  useEffect(() => {
    const res = saveEditingSkills(editingSkills);
    setStorageWarnings((prev) => {
      const next = { ...prev };
      if (!res.ok) {
        next.skills = {
          kind: "quota",
          message: res.error ?? "Browser storage is full while saving Editing Skills. Export your Vault JSON immediately.",
        };
      } else {
        delete next.skills;
      }
      return next;
    });
  }, [editingSkills]);

  useEffect(() => {
    const res = saveSwipeEntries(swipeEntries);
    setStorageWarnings((prev) => {
      const next = { ...prev };
      if (!res.ok) {
        next.swipe = {
          kind: "quota",
          message: res.error ?? "Browser storage is full while saving Swipe File entries. Export your Vault JSON immediately.",
        };
      } else {
        delete next.swipe;
      }
      return next;
    });
  }, [swipeEntries]);

  useEffect(() => {
    const res = saveVoiceProfile(voiceProfile);
    setStorageWarnings((prev) => {
      const next = { ...prev };
      if (!res.ok) {
        next.voice = {
          kind: "quota",
          message:
            res.error ??
            "Browser storage is full while saving Voice Profile. Export your Vault JSON immediately.",
        };
      } else {
        delete next.voice;
      }
      return next;
    });
  }, [voiceProfile]);

  useEffect(() => {
    const res = saveDirectorPlans(directorPlans);
    setStorageWarnings((prev) => {
      const next = { ...prev };
      if (!res.ok) {
        next.plans = {
          kind: "quota",
          message:
            res.error ??
            "Browser storage is full while saving Director Plans. Export your Vault JSON immediately.",
        };
      } else {
        delete next.plans;
      }
      return next;
    });
  }, [directorPlans]);

  const activeStorageWarnings = Object.values(storageWarnings).filter(
    (w): w is { kind: "warn" | "quota"; message: string } => Boolean(w)
  );
  const storageQuotaExceeded = activeStorageWarnings.some((w) => w.kind === "quota");
  const storageBannerKind: "warn" | "quota" | null =
    activeStorageWarnings.length === 0 ? null : storageQuotaExceeded ? "quota" : "warn";
  const storageBannerMessage = storageBannerKind
    ? activeStorageWarnings
        .filter((w) => w.kind === storageBannerKind)
        .map((w) => w.message)
        .join(" ")
    : "";

  const handleExportVault = () => {
    const json = serializeVaultExport(
      templates,
      bundles,
      analyses,
      editingSkills,
      swipeEntries,
      directorPlans,
      timeline,
      voiceProfile
    );
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `framevault-export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportJsonText = (
    text: string
  ): { ok: true; summary: string } | { ok: false; error: string } => {
    const parsed = parseVaultImport(text);
    if (!parsed.ok) return parsed;
    const merged = mergeVaultData(
      templates,
      bundles,
      analyses,
      parsed.payload,
      editingSkills,
      swipeEntries,
      directorPlans,
      timeline,
      voiceProfile
    );
    setTemplates(merged.templates);
    setBundles(merged.bundles);
    setAnalyses(merged.analyses);
    setEditingSkills(merged.editingSkills);
    setSwipeEntries(merged.swipeEntries);
    setDirectorPlans(merged.directorPlans);
    if (merged.voiceProfile) {
      setVoiceProfile(merged.voiceProfile);
    }
    if (merged.restoredTimeline && merged.timeline) {
      setTimeline(merged.timeline);
      setUndoStack([]);
      setRedoStack([]);
    }
    const parts = [
      `${merged.addedTemplates} new template(s)`,
      `${merged.addedBundles} new bundle(s)`,
    ];
    if (merged.updatedTemplates > 0) parts.push(`${merged.updatedTemplates} updated`);
    if (merged.skippedLockedTemplates > 0) {
      parts.push(`${merged.skippedLockedTemplates} locked kept unchanged`);
    }
    if (merged.addedSkills > 0) parts.push(`${merged.addedSkills} skill(s)`);
    if (merged.addedSwipe > 0) parts.push(`${merged.addedSwipe} swipe card(s)`);
    if (merged.addedPlans > 0) parts.push(`${merged.addedPlans} director plan(s)`);
    if (merged.restoredTimeline) parts.push("timeline restored");
    return {
      ok: true,
      summary: `Imported ${parts.join(" · ")}.`,
    };
  };

  const handleAnalysisComplete = (payload: {
    analysis: VideoAnalysis;
    templates: TemplateItem[];
    bundle: PairedBundle;
  }) => {
    setAnalyses((prev) => [payload.analysis, ...prev]);
    setTemplates((prev) => [...payload.templates, ...prev]);
    setBundles((prev) => [payload.bundle, ...prev]);
  };

  const handleUpdateTemplate = (updated: TemplateItem) => {
    setTemplates((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
  };

  const handleDeleteTemplate = (id: string) => {
    setTemplates((prev) => prev.filter((t) => t.id !== id));
  };

  const handleRenameBundle = (id: string, nextName: string) => {
    setBundles((prev) =>
      prev.map((b) =>
        b.id === id
          ? {
              ...b,
              name: nextName,
              namingSource: "user_custom",
              lockedFields: Array.from(new Set([...b.lockedFields, "name"])),
              fieldSource: { ...b.fieldSource, name: "user" },
              updatedAt: new Date().toISOString(),
            }
          : b
      )
    );
  };

  const handleDeleteBundle = (id: string) => {
    setBundles((prev) => prev.filter((b) => b.id !== id));
  };

  const handleApplyTimelinePatch = useCallback(
    (
      patch: TimelinePatch,
      options?: { approvalGranted?: boolean; allowLockedOverride?: boolean }
    ): { ok: boolean; error?: string } => {
      const res = applyTimelinePatch(timeline, patch, {
        ...options,
        templates: effectiveTemplates,
      });
      if (!res.ok) {
        return { ok: false, error: res.error };
      }
      setTimeline(res.nextState);
      setUndoStack((prev) => [...prev.slice(-29), res.appliedPatch]);
      setRedoStack([]);
      return { ok: true };
    },
    [timeline, effectiveTemplates]
  );

  const handleUndo = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      setTimeline((current) => undoTimelinePatch(current, last));
      setRedoStack((r) => [...r, last]);
      return prev.slice(0, -1);
    });
  }, []);

  const handleRedo = useCallback(() => {
    setRedoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      setTimeline((current) => {
        const rebased: TimelinePatch = { ...last, baseRevision: current.revision };
        const res = applyTimelinePatch(current, rebased, {
          approvalGranted: true,
          allowLockedOverride: true,
          templates: effectiveTemplates,
        });
        if (res.ok) {
          setUndoStack((u) => [...u, res.appliedPatch]);
          return res.nextState;
        }
        return current;
      });
      return prev.slice(0, -1);
    });
  }, [effectiveTemplates]);

  const handleToggleTrackLock = useCallback((trackId: string) => {
    setTimeline((prev) => ({
      ...prev,
      tracks: prev.tracks.map((t) => (t.id === trackId ? { ...t, locked: !t.locked } : t)),
    }));
  }, []);

  const collectReferencedBlobUrls = useCallback(
    (tl: TimelineState, undo: TimelinePatch[], redo: TimelinePatch[], excludeClipId?: string): Set<string> => {
      const urls = new Set<string>();
      for (const track of tl.tracks) {
        for (const clip of track.clips) {
          if (clip.id === excludeClipId) continue;
          const url = clip.resolvedAsset?.previewUrl;
          if (url?.startsWith("blob:")) urls.add(url);
        }
      }
      for (const patch of [...undo, ...redo]) {
        for (const snap of patch.previousClips ?? []) {
          const url = snap.clip.resolvedAsset?.previewUrl;
          if (url?.startsWith("blob:")) urls.add(url);
        }
      }
      return urls;
    },
    []
  );

  const handleToggleTrackMute = useCallback(
    (trackId: string) => {
      const target = timeline.tracks.find((t) => t.id === trackId);
      if (target && !target.muted && (target.id === "trk_sfx" || target.kind === "sfx" || target.kind === "audio")) {
        sfxEngine.stopAll();
      }
      setTimeline((prev) => ({
        ...prev,
        tracks: prev.tracks.map((t) => (t.id === trackId ? { ...t, muted: !t.muted } : t)),
      }));
    },
    [timeline.tracks]
  );

  const handleSetClipAudio = useCallback(
    (clipId: string, asset: ResolvedAudioAsset | null) => {
      const currentClip = timeline.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
      const oldUrl = currentClip?.resolvedAsset?.previewUrl;
      if (oldUrl && oldUrl !== asset?.previewUrl) {
        const stillUsed = collectReferencedBlobUrls(timeline, undoStack, redoStack, clipId);
        if (!stillUsed.has(oldUrl)) {
          sfxEngine.revokeLocalUrl(oldUrl);
        }
      }

      setTimeline((prev) => ({
        ...prev,
        revision: prev.revision + 1,
        tracks: prev.tracks.map((t) => ({
          ...t,
          clips: t.clips.map((c) => {
            if (c.id !== clipId) return c;
            const nextFieldSource = { ...c.fieldSource };
            let nextLocked = c.lockedFields.filter((f) => f !== "resolvedAsset");
            if (asset) {
              nextFieldSource.resolvedAsset = "user";
              nextLocked = [...nextLocked, "resolvedAsset"];
            } else {
              delete nextFieldSource.resolvedAsset;
            }
            return {
              ...c,
              resolvedAsset: asset,
              lockedFields: nextLocked,
              fieldSource: nextFieldSource,
            };
          }),
        })),
      }));
    },
    [timeline, undoStack, redoStack, collectReferencedBlobUrls]
  );

  const handleToggleClipMute = useCallback(
    (clipId: string) => {
      const currentClip = timeline.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
      const willMute = !Boolean(currentClip?.params.muted);
      if (willMute) {
        sfxEngine.stopAll();
      }
      setTimeline((prev) => ({
        ...prev,
        revision: prev.revision + 1,
        tracks: prev.tracks.map((t) => ({
          ...t,
          clips: t.clips.map((c) => {
            if (c.id !== clipId) return c;
            return {
              ...c,
              params: { ...c.params, muted: !Boolean(c.params.muted) },
              fieldSource: { ...c.fieldSource, muted: "user" },
              lockedFields: Array.from(new Set([...c.lockedFields, "muted"])),
            };
          }),
        })),
      }));
    },
    [timeline.tracks]
  );

  const handleUnlockClipField = useCallback((clipId: string, field: string) => {
    setTimeline((prev) => ({
      ...prev,
      revision: prev.revision + 1,
      tracks: prev.tracks.map((t) => ({
        ...t,
        clips: t.clips.map((c) =>
          c.id === clipId
            ? {
                ...c,
                lockedFields: c.lockedFields.filter((f) => f !== field),
                fieldSource: { ...c.fieldSource, [field]: "ai" },
              }
            : c
        ),
      })),
    }));
  }, []);

  const handleAttachSongFile = useCallback((file: File) => {
    const nextUrl = URL.createObjectURL(file);
    setSessionSong((prev) => {
      if (prev?.objectUrl?.startsWith("blob:")) {
        URL.revokeObjectURL(prev.objectUrl);
      }
      return { fileName: file.name, objectUrl: nextUrl };
    });
    setSongMuted(false);
    setTimeline((prev) =>
      prev.audioOffsetMs
        ? { ...prev, revision: prev.revision + 1, audioOffsetMs: 0 }
        : prev
    );
  }, []);

  const handleClearSong = useCallback(() => {
    setSessionSong((prev) => {
      if (prev?.objectUrl?.startsWith("blob:")) {
        URL.revokeObjectURL(prev.objectUrl);
      }
      return null;
    });
  }, []);

  const handleAttachBgMedia = useCallback((file: File) => {
    const kind: "image" | "video" = file.type.startsWith("video/") ? "video" : "image";
    const nextUrl = URL.createObjectURL(file);
    setBgMedia((prev) => {
      if (prev?.objectUrl?.startsWith("blob:")) {
        URL.revokeObjectURL(prev.objectUrl);
      }
      return { fileName: file.name, objectUrl: nextUrl, kind };
    });
  }, []);

  const handleClearBgMedia = useCallback(() => {
    setBgMedia((prev) => {
      if (prev?.objectUrl?.startsWith("blob:")) {
        URL.revokeObjectURL(prev.objectUrl);
      }
      return null;
    });
  }, []);

  const handleSetRemoteBgMedia = useCallback((asset: StockMediaAsset) => {
    const proxied = buildProxiedMediaUrl(asset.mediaUrl);
    setBgMedia((prev) => {
      if (prev?.objectUrl?.startsWith("blob:")) {
        URL.revokeObjectURL(prev.objectUrl);
      }
      return {
        fileName: `${asset.title} (${asset.provider})`,
        objectUrl: proxied,
        kind: asset.type,
      };
    });
  }, []);

  const handleSetClipStockMedia = useCallback((clipId: string, asset: StockMediaAsset) => {
    const mediaParams = stockMediaToClipParams(asset);
    setTimeline((prev) => ({
      ...prev,
      revision: prev.revision + 1,
      tracks: prev.tracks.map((t) => {
        if (t.locked) return t;
        return {
          ...t,
          clips: t.clips.map((c) => {
            if (c.id !== clipId) return c;
            return {
              ...c,
              params: { ...c.params, ...mediaParams },
              fieldSource: { ...c.fieldSource, stockMediaId: "user" },
            };
          }),
        };
      }),
    }));
  }, []);

  const handleApplyAutoFillStockMedia = useCallback(
    (assignments: Array<{ clipId: string; asset: StockMediaAsset }>) => {
      if (assignments.length === 0) return;
      const byClipId = new Map(assignments.map((a) => [a.clipId, stockMediaToClipParams(a.asset)]));
      setTimeline((prev) => ({
        ...prev,
        revision: prev.revision + 1,
        tracks: prev.tracks.map((t) => {
          if (t.locked) return t;
          return {
            ...t,
            clips: t.clips.map((c) => {
              const nextParams = byClipId.get(c.id);
              if (!nextParams) return c;
              return {
                ...c,
                params: { ...c.params, ...nextParams },
                fieldSource: { ...c.fieldSource, stockMediaId: "user" },
              };
            }),
          };
        }),
      }));
    },
    []
  );

  const handleAddStockVideoClip = useCallback((asset: StockMediaAsset, startMs: number) => {
    const mediaParams = stockMediaToClipParams(asset);
    setTimeline((prev) => {
      const clipDur = Math.max(
        2_000,
        Math.min(8_000, asset.durationSec ? Math.round(asset.durationSec * 1000) : 4_000)
      );
      const safeStart = Math.max(0, Math.min(Math.max(0, prev.durationMs - 500), Math.round(startMs)));
      const safeEnd = Math.min(prev.durationMs, safeStart + clipDur);
      const newClipId = `stock_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      return {
        ...prev,
        revision: prev.revision + 1,
        tracks: prev.tracks.map((t) => {
          if (t.id !== DEFAULT_TRACK_IDS.video || t.locked) return t;
          return {
            ...t,
            clips: [
              ...t.clips,
              {
                id: newClipId,
                trackId: t.id,
                label: asset.title.slice(0, 36),
                startMs: safeStart,
                endMs: Math.max(safeStart + 500, safeEnd),
                lockedFields: [],
                fieldSource: { stockMediaId: "user" },
                params: mediaParams,
              },
            ],
          };
        }),
      };
    });
  }, []);

  const handleAddRawMediaFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const incoming = Array.from(fileList);
      if (incoming.length === 0) return;
      const remainingSlots = Math.max(0, MAX_RAW_FILES - activeRawIds.length);
      if (remainingSlots === 0) {
        setRawMediaWarnings((prev) => [
          ...prev,
          `Raw clip limit (${MAX_RAW_FILES}) reached — remove a clip before adding more.`,
        ]);
        return;
      }

      const accepted = incoming.slice(0, remainingSlots);
      const overflowCount = incoming.length - accepted.length;

      setProbingRawMedia(true);
      const nextWarnings: string[] = [];
      const probedItems: SessionRawMediaItem[] = [];

      try {
        for (const file of accepted) {
          const res = await probeRawMediaFile(file);
          if (res.ok) {
            probedItems.push(res.item);
          } else {
            nextWarnings.push(`Skipped "${res.fileName}" (${res.reason})`);
          }
        }
      } finally {
        setProbingRawMedia(false);
      }

      if (overflowCount > 0) {
        nextWarnings.push(`Skipped ${overflowCount} extra file(s) above ${MAX_RAW_FILES}-file cap.`);
      }

      if (probedItems.length > 0) {
        setRawMediaRegistry((prev) => {
          const next = { ...prev };
          for (const item of probedItems) {
            next[item.id] = item;
          }
          return next;
        });
        setActiveRawIds((prev) => [...prev, ...probedItems.map((p) => p.id)]);
      }

      if (nextWarnings.length > 0) {
        setRawMediaWarnings((prev) => [...prev, ...nextWarnings]);
      }
    },
    [activeRawIds.length]
  );

  const handleRemoveRawMediaFile = useCallback((id: string) => {
    setActiveRawIds((prev) => prev.filter((itemId) => itemId !== id));
  }, []);

  const handleClearRawMediaFiles = useCallback(() => {
    setActiveRawIds([]);
    setRawMediaWarnings([]);
  }, []);

  const handleSetVisualMode = useCallback((mode: VisualMode) => {
    setTimeline((prev) =>
      prev.visualMode === mode
        ? prev
        : {
            ...prev,
            revision: prev.revision + 1,
            visualMode: mode,
          }
    );
  }, []);

  const handleResetTimeline = useCallback(
    (nextState: TimelineState, options?: { preserveSong?: boolean; pushUndo?: boolean }) => {
      sfxEngine.stopAll();
      const hasExistingClips = timeline.tracks.some((t) => t.clips.length > 0);
      const shouldPushUndo = Boolean(options?.pushUndo) || (Boolean(options?.preserveSong) && hasExistingClips);

      if (!shouldPushUndo) {
        const urlsToRevoke = collectReferencedBlobUrls(timeline, undoStack, redoStack);
        for (const url of urlsToRevoke) {
          sfxEngine.revokeLocalUrl(url);
        }
      }
      if (!options?.preserveSong) {
        handleClearSong();
        handleClearBgMedia();
        setBackdropMeta(null);
        setTimelineAspectRatio("9:16");
      }
      if (shouldPushUndo) {
        const snapshotPatch: TimelinePatch = {
          patchId: `patch_snap_${Date.now()}`,
          schemaVersion: "2.0.0",
          baseRevision: timeline.revision,
          source: "manual",
          summary:
            nextState.visualMode === "pure-kinetic"
              ? "Build Pure Kinetic Motion-Graphics Timeline"
              : "Load generated Timeline",
          destructive: false,
          requiresApproval: false,
          approvalReasons: [],
          affectedTrackIds: nextState.tracks.map((t) => t.id),
          affectedClipIds: [],
          operations: [],
          previousStateSnapshot: timeline,
          nextStateSnapshot: nextState,
          createdAt: new Date().toISOString(),
        };
        setTimeline({ ...nextState, revision: timeline.revision + 1 });
        setUndoStack((prev) => [...prev.slice(-29), snapshotPatch]);
        setRedoStack([]);
        return;
      }

      setTimeline(nextState);
      setUndoStack([]);
      setRedoStack([]);
    },
    [timeline, undoStack, redoStack, collectReferencedBlobUrls, handleClearSong, handleClearBgMedia]
  );

  return (
    <div className="min-h-screen bg-[#0B0D10] text-[#EEF1F5]">
      {/* Strict 3-zone top bar contract */}
      <header className="sticky top-0 z-40 border-b border-[#242B35] bg-[#0B0D10]/95 backdrop-blur-sm">
        <div className="mx-auto flex h-14 max-w-[1440px] items-center justify-between gap-2 px-3 sm:gap-8 sm:px-6">
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab("analyze");
            }}
            className="shrink-0 whitespace-nowrap text-sm font-bold tracking-tight text-[#EEF1F5] sm:text-lg"
          >
            FrameVault
          </a>

          <nav aria-label="Workspace sections" className="flex items-center gap-2 overflow-x-auto text-xs font-medium sm:gap-5 sm:text-sm">
            {(
              [
                ["analyze", "Analyze", "Analyze"],
                ["vault", "Vault", "Vault"],
                ["bundles", "Bundles", "Bundles"],
                ["timeline", "Timeline", "Timeline"],
                ["director", "Song Director", "Director"],
                ["upload-desk", "Upload Desk", "Desk"],
              ] as Array<[ActiveTab, string, string]>
            ).map(([tabId, label, shortLabel]) => {
              const active = activeTab === tabId;
              return (
                <button
                  key={tabId}
                  type="button"
                  onClick={() => setActiveTab(tabId)}
                  className={`shrink-0 whitespace-nowrap border-b-2 py-4 transition-colors ${
                    active
                      ? "border-[#E5A93C] text-[#EEF1F5]"
                      : "border-transparent text-[#9AA4B2] hover:text-[#EEF1F5]"
                  }`}
                >
                  <span className="sm:hidden">{shortLabel}</span>
                  <span className="hidden sm:inline">{label}</span>
                </button>
              );
            })}
          </nav>

          <button
            type="button"
            onClick={handleExportVault}
            aria-label="Export Vault"
            title="Export Vault JSON"
            className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-md border border-[#313A47] bg-[#12161B] px-2.5 py-1.5 text-xs font-medium text-[#EEF1F5] transition-colors hover:border-[#4A5568] hover:bg-[#181D24] sm:px-3.5"
          >
            <Download className="h-3.5 w-3.5 text-[#E5A93C]" aria-hidden="true" />
            <span className="hidden sm:inline">Export Vault</span>
          </button>
        </div>
      </header>

      {!geminiConfigured && !bannerDismissed && (
        <SetupBanner onDismiss={() => setBannerDismissed(true)} />
      )}

      {storageBannerKind && (
        <div
          role="alert"
          className={`border-b px-4 py-2.5 text-xs sm:px-6 ${
            storageBannerKind === "quota"
              ? "border-[#5B2929] bg-[#1E1212] text-[#FCA5A5]"
              : "border-[#4B381B] bg-[#1A150D] text-[#F5D28B]"
          }`}
        >
          <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3">
            <span className="inline-flex items-center gap-2">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {storageBannerMessage}
            </span>
            <button
              type="button"
              onClick={handleExportVault}
              className="inline-flex shrink-0 items-center gap-1.5 rounded border border-current/30 px-2.5 py-1 font-medium hover:bg-white/5"
            >
              <Download className="h-3 w-3" aria-hidden="true" />
              Export JSON
            </button>
          </div>
        </div>
      )}

      <main className="mx-auto max-w-[1440px] px-4 py-8 sm:px-6 sm:py-10">
        {activeTab === "analyze" && (
          <VideoAnalyzerView
            geminiConfigured={geminiConfigured}
            recentAnalyses={analyses}
            storageApproxBytes={storageApproxBytes}
            storageQuotaExceeded={storageQuotaExceeded}
            onExportVault={handleExportVault}
            onAnalysisComplete={handleAnalysisComplete}
            onOpenVault={() => setActiveTab("vault")}
          />
        )}

        {activeTab === "vault" && (
          <TemplateVaultView
            templates={templates}
            onCreateTemplate={(item) => setTemplates((prev) => [item, ...prev])}
            onUpdateTemplate={handleUpdateTemplate}
            onDeleteTemplate={handleDeleteTemplate}
            onCreateBundle={(bundle) => setBundles((prev) => [bundle, ...prev])}
            onImportJsonText={handleImportJsonText}
            onGoAnalyze={() => setActiveTab("analyze")}
            onOpenTimeline={() => setActiveTab("timeline")}
          />
        )}

        {activeTab === "bundles" && (
          <BundlesView
            bundles={bundles}
            templates={templates}
            onRenameBundle={handleRenameBundle}
            onDeleteBundle={handleDeleteBundle}
            onOpenVault={() => setActiveTab("vault")}
          />
        )}

        {activeTab === "timeline" && (
          <TimelineEditorView
            geminiConfigured={geminiConfigured}
            timeline={timeline}
            templates={effectiveTemplates}
            bundles={effectiveBundles}
            canUndo={undoStack.length > 0}
            canRedo={redoStack.length > 0}
            sessionSong={sessionSong}
            songMuted={songMuted}
            backdropMeta={backdropMeta}
            bgMedia={bgMedia}
            rawMediaRegistry={rawMediaRegistry}
            defaultAspectRatio={timelineAspectRatio}
            onAttachSongFile={handleAttachSongFile}
            onClearSong={handleClearSong}
            onToggleSongMute={() => setSongMuted((m) => !m)}
            onAttachBgMedia={handleAttachBgMedia}
            onClearBgMedia={handleClearBgMedia}
            onSetRemoteBgMedia={handleSetRemoteBgMedia}
            onSetClipStockMedia={handleSetClipStockMedia}
            onApplyAutoFillStockMedia={handleApplyAutoFillStockMedia}
            onAddStockVideoClip={handleAddStockVideoClip}
            onApplyPatch={handleApplyTimelinePatch}
            onUndo={handleUndo}
            onRedo={handleRedo}
            onToggleTrackLock={handleToggleTrackLock}
            onToggleTrackMute={handleToggleTrackMute}
            onUnlockClipField={handleUnlockClipField}
            onSetClipAudio={handleSetClipAudio}
            onToggleClipMute={handleToggleClipMute}
            onSetVisualMode={handleSetVisualMode}
            onResetTimeline={handleResetTimeline}
          />
        )}

        {activeTab === "director" && (
          <SongDirectorView
            geminiConfigured={geminiConfigured}
            userBundles={bundles}
            userTemplates={templates}
            bundles={effectiveBundles}
            templates={effectiveTemplates}
            timeline={timeline}
            savedPlans={directorPlans}
            rawMediaItems={activeRawMediaItems}
            rawMediaWarnings={rawMediaWarnings}
            probingRawMedia={probingRawMedia}
            maxRawFiles={MAX_RAW_FILES}
            onAddRawMediaFiles={handleAddRawMediaFiles}
            onRemoveRawMediaFile={handleRemoveRawMediaFile}
            onClearRawMediaFiles={handleClearRawMediaFiles}
            onDismissRawMediaWarnings={() => setRawMediaWarnings([])}
            onSavePlan={(plan) => setDirectorPlans((prev) => [plan, ...prev])}
            onDeletePlan={(id) => setDirectorPlans((prev) => prev.filter((p) => p.id !== id))}
            onLoadTimelineState={handleResetTimeline}
            sessionSong={sessionSong}
            onAttachSongFile={handleAttachSongFile}
            onSetBackdropMeta={setBackdropMeta}
            onSetAspectRatio={setTimelineAspectRatio}
            onOpenTimeline={() => setActiveTab("timeline")}
            onOpenVault={() => setActiveTab("vault")}
          />
        )}

        {activeTab === "upload-desk" && (
          <UploadDeskView
            geminiConfigured={geminiConfigured}
            bundles={bundles}
            analyses={analyses}
            templates={templates}
            editingSkills={editingSkills}
            swipeEntries={swipeEntries}
            voiceProfile={voiceProfile}
            onChangeVoiceProfile={setVoiceProfile}
            onAddSkill={(skill) => setEditingSkills((prev) => [skill, ...prev])}
            onDeleteSkill={(id) => setEditingSkills((prev) => prev.filter((s) => s.id !== id))}
            onAddSwipe={(entry) => setSwipeEntries((prev) => [entry, ...prev])}
            onDeleteSwipe={(id) => setSwipeEntries((prev) => prev.filter((e) => e.id !== id))}
          />
        )}
      </main>
    </div>
  );
}
