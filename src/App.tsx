import { useCallback, useEffect, useState } from "react";
import { Download, AlertTriangle } from "lucide-react";
import type { PairedBundle, TemplateItem } from "./schemas/template.ts";
import type { TimelinePatch, TimelineState } from "./schemas/timeline.ts";
import type { ResolvedAudioAsset, VideoAnalysis } from "./schemas/videoAnalysis.ts";
import { applyTimelinePatch, undoTimelinePatch } from "./core/patchEngine.ts";
import { sfxEngine } from "./audio/sfxEngine.ts";
import { mergeVaultData, parseVaultImport, serializeVaultExport } from "./core/vaultIO.ts";
import { fetchHealthStatus } from "./services/apiClient.ts";
import {
  STORAGE_WARN_BYTES,
  loadTimelineState,
  loadVaultState,
  saveTimelineState,
  saveVaultState,
} from "./services/storage.ts";
import { SetupBanner } from "./components/shared/SetupBanner.tsx";
import { VideoAnalyzerView } from "./components/analyzer/VideoAnalyzerView.tsx";
import { TemplateVaultView } from "./components/vault/TemplateVaultView.tsx";
import { BundlesView } from "./components/vault/BundlesView.tsx";
import { TimelineEditorView } from "./components/timeline/TimelineEditorView.tsx";

type ActiveTab = "analyze" | "vault" | "bundles" | "timeline";

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>("analyze");
  const [geminiConfigured, setGeminiConfigured] = useState<boolean>(true);
  const [bannerDismissed, setBannerDismissed] = useState(false);

  const [templates, setTemplates] = useState<TemplateItem[]>(() => loadVaultState().templates);
  const [bundles, setBundles] = useState<PairedBundle[]>(() => loadVaultState().bundles);
  const [analyses, setAnalyses] = useState<VideoAnalysis[]>(() => loadVaultState().analyses);

  const [timeline, setTimeline] = useState<TimelineState>(() => loadTimelineState());
  const [undoStack, setUndoStack] = useState<TimelinePatch[]>([]);
  const [redoStack, setRedoStack] = useState<TimelinePatch[]>([]);
  const [storageWarning, setStorageWarning] = useState<{
    kind: "warn" | "quota";
    message: string;
  } | null>(null);
  const [storageApproxBytes, setStorageApproxBytes] = useState<number>(0);

  useEffect(() => {
    void fetchHealthStatus().then((status) => {
      setGeminiConfigured(status.geminiConfigured);
    });
  }, []);

  useEffect(() => {
    const res = saveVaultState({ templates, bundles, analyses });
    setStorageApproxBytes(res.approxBytes);
    if (!res.ok) {
      setStorageWarning({
        kind: "quota",
        message: res.error ?? "Browser storage is full. Export your Vault JSON immediately.",
      });
    } else if (res.approxBytes >= STORAGE_WARN_BYTES) {
      const mb = (res.approxBytes / 1_000_000).toFixed(1);
      setStorageWarning({
        kind: "warn",
        message: `Local browser storage is getting full (~${mb} MB used). Export a Vault JSON backup soon and prune unused analyses.`,
      });
    } else {
      setStorageWarning((prev) => (prev?.kind === "warn" ? null : prev?.kind === "quota" ? null : prev));
    }
  }, [templates, bundles, analyses]);

  useEffect(() => {
    const res = saveTimelineState(timeline);
    if (!res.ok) {
      setStorageWarning({
        kind: "quota",
        message: res.error ?? "Browser storage is full while saving timeline. Export your Vault JSON immediately.",
      });
    }
  }, [timeline]);

  const handleExportVault = () => {
    const json = serializeVaultExport(templates, bundles, analyses);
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
    const merged = mergeVaultData(templates, bundles, analyses, parsed.payload);
    setTemplates(merged.templates);
    setBundles(merged.bundles);
    setAnalyses(merged.analyses);
    const parts = [
      `${merged.addedTemplates} new template(s)`,
      `${merged.addedBundles} new bundle(s)`,
    ];
    if (merged.updatedTemplates > 0) parts.push(`${merged.updatedTemplates} updated`);
    if (merged.skippedLockedTemplates > 0) {
      parts.push(`${merged.skippedLockedTemplates} locked kept unchanged`);
    }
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
        templates,
      });
      if (!res.ok) {
        return { ok: false, error: res.error };
      }
      setTimeline(res.nextState);
      setUndoStack((prev) => [...prev.slice(-29), res.appliedPatch]);
      setRedoStack([]);
      return { ok: true };
    },
    [timeline, templates]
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
          templates,
        });
        if (res.ok) {
          setUndoStack((u) => [...u, res.appliedPatch]);
          return res.nextState;
        }
        return current;
      });
      return prev.slice(0, -1);
    });
  }, [templates]);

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

  const handleResetTimeline = useCallback(
    (nextState: TimelineState) => {
      sfxEngine.stopAll();
      const urlsToRevoke = collectReferencedBlobUrls(timeline, undoStack, redoStack);
      for (const url of urlsToRevoke) {
        sfxEngine.revokeLocalUrl(url);
      }
      setTimeline(nextState);
      setUndoStack([]);
      setRedoStack([]);
    },
    [timeline, undoStack, redoStack, collectReferencedBlobUrls]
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

          <nav aria-label="Workspace sections" className="flex items-center gap-3 text-xs font-medium sm:gap-6 sm:text-sm">
            {(
              [
                ["analyze", "Analyze"],
                ["vault", "Vault"],
                ["bundles", "Bundles"],
                ["timeline", "Timeline"],
              ] as Array<[ActiveTab, string]>
            ).map(([tabId, label]) => {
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
                  {label}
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

      {storageWarning && (
        <div
          role="alert"
          className={`border-b px-4 py-2.5 text-xs sm:px-6 ${
            storageWarning.kind === "quota"
              ? "border-[#5B2929] bg-[#1E1212] text-[#FCA5A5]"
              : "border-[#4B381B] bg-[#1A150D] text-[#F5D28B]"
          }`}
        >
          <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3">
            <span className="inline-flex items-center gap-2">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {storageWarning.message}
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
            storageQuotaExceeded={storageWarning?.kind === "quota"}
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
            templates={templates}
            bundles={bundles}
            canUndo={undoStack.length > 0}
            canRedo={redoStack.length > 0}
            onApplyPatch={handleApplyTimelinePatch}
            onUndo={handleUndo}
            onRedo={handleRedo}
            onToggleTrackLock={handleToggleTrackLock}
            onToggleTrackMute={handleToggleTrackMute}
            onUnlockClipField={handleUnlockClipField}
            onSetClipAudio={handleSetClipAudio}
            onToggleClipMute={handleToggleClipMute}
            onResetTimeline={handleResetTimeline}
          />
        )}
      </main>
    </div>
  );
}
