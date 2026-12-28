import { useEffect, useRef, useState } from "react";
import { Lock, Paperclip, Play, Square, Scissors, Trash2, Unlock, Volume2, VolumeX, X } from "lucide-react";
import type { ResolvedAudioAsset } from "../../schemas/videoAnalysis.ts";
import type { TimelineClip, TimelinePatch } from "../../schemas/timeline.ts";
import { normalizeSfxParams } from "../../core/sfxAudioMath.ts";
import { sfxEngine } from "../../audio/sfxEngine.ts";

interface ClipInspectorProps {
  clip: TimelineClip | null;
  revision: number;
  durationMs: number;
  playheadMs: number;
  onApplyManualPatch: (patch: TimelinePatch) => void;
  onUnlockClipField: (clipId: string, field: string) => void;
  onSetClipAudio: (clipId: string, asset: ResolvedAudioAsset | null) => void;
  onToggleClipMute: (clipId: string) => void;
}

export function ClipInspector({
  clip,
  revision,
  durationMs,
  playheadMs,
  onApplyManualPatch,
  onUnlockClipField,
  onSetClipAudio,
  onToggleClipMute,
}: ClipInspectorProps) {
  const [label, setLabel] = useState("");
  const [startMs, setStartMs] = useState(0);
  const [endMs, setEndMs] = useState(1000);
  const [paramDrafts, setParamDrafts] = useState<Record<string, string>>({});
  const [isTestingSound, setIsTestingSound] = useState(false);
  const [audioNote, setAudioNote] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const isTestingRef = useRef(false);

  useEffect(() => {
    setAudioNote(null);
    if (isTestingRef.current) {
      sfxEngine.stopAll();
      isTestingRef.current = false;
      setIsTestingSound(false);
    }
    if (!clip) return;
    setLabel(clip.label);
    setStartMs(clip.startMs);
    setEndMs(clip.endMs);
    const next: Record<string, string> = {};
    for (const [k, v] of Object.entries(clip.params)) {
      next[k] = v === null ? "null" : String(v);
    }
    setParamDrafts(next);
  }, [clip]);

  useEffect(() => {
    return () => {
      if (isTestingRef.current) {
        sfxEngine.stopAll();
        isTestingRef.current = false;
      }
    };
  }, []);

  if (!clip) {
    return (
      <div className="rounded-lg border border-[#242B35] bg-[#12161B] p-5 text-sm text-[#6C7684]">
        Select any clip on the timeline to inspect parameters, override values manually (auto-locking them as{" "}
        <span className="font-mono text-[#9AA4B2]">user</span>), split at playhead, or delete.
      </div>
    );
  }

  const isSfxClip =
    clip.trackId === "trk_sfx" ||
    typeof clip.params.category === "string" ||
    Boolean(clip.params.layer) ||
    Boolean(clip.params.bedType);

  const sfxParams = isSfxClip ? normalizeSfxParams(clip) : null;
  const isClipMuted = Boolean(clip.params.muted);
  const hasLocalAsset = Boolean(clip.resolvedAsset && clip.resolvedAsset.provider === "local");
  const isLocalAssetLive = hasLocalAsset && sfxEngine.hasLiveLocalUrl(clip.resolvedAsset?.previewUrl);

  const canSplit = playheadMs > clip.startMs + 150 && playheadMs < clip.endMs - 150;

  const handleTestSound = async () => {
    if (isTestingSound) {
      sfxEngine.stopAll();
      isTestingRef.current = false;
      setIsTestingSound(false);
      return;
    }

    setAudioNote(null);
    await sfxEngine.unlockAudioContext();
    isTestingRef.current = true;
    setIsTestingSound(true);

    const mode = await sfxEngine.playSfxClip(clip, {
      onEnded: () => {
        isTestingRef.current = false;
        setIsTestingSound(false);
      },
      onLocalFallback: () => {
        setAudioNote("Local file unavailable in this session — playing synth preview instead.");
      },
    });

    if (mode === "silent") {
      isTestingRef.current = false;
      setIsTestingSound(false);
      setAudioNote(isClipMuted ? "Clip is muted. Unmute to preview sound." : "Silent cue — nothing to play.");
    }
  };

  const handleAttachFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    const previewUrl = URL.createObjectURL(file);
    sfxEngine.registerLocalUrl(previewUrl);
    setAudioNote(null);

    const asset: ResolvedAudioAsset = {
      provider: "local",
      assetId: `local_${Date.now()}`,
      title: file.name,
      previewUrl,
      license: "local-file",
      attribution: "Attached locally (current session)",
    };

    onSetClipAudio(clip.id, asset);
  };

  const handleRemoveLocalAudio = () => {
    if (isTestingRef.current) {
      sfxEngine.stopAll();
      isTestingRef.current = false;
      setIsTestingSound(false);
    }
    setAudioNote(null);
    onSetClipAudio(clip.id, null);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const operations: TimelinePatch["operations"] = [];
    const now = Date.now();

    if (startMs !== clip.startMs || endMs !== clip.endMs) {
      operations.push({
        opId: `op_trim_${now}`,
        type: "trim_clip",
        targetClipId: clip.id,
        startMs: Math.max(0, Math.min(durationMs - 150, startMs)),
        endMs: Math.max(Math.max(0, startMs) + 150, Math.min(durationMs, endMs)),
        isDestructive: false,
      });
    }

    const updatedTypography: Record<string, string | number | null> = {};
    const updatedFilter: Record<string, string | number | null> = {};
    const updatedMotion: Record<string, string | number | null> = {};
    const updatedAudio: Record<string, string | number | null> = {};

    for (const [key, origVal] of Object.entries(clip.params)) {
      const raw = paramDrafts[key];
      const origStr = origVal === null ? "null" : String(origVal);
      if (raw === undefined || raw === origStr) continue;

      let typedVal: string | number | null = raw;
      if (typeof origVal === "number") {
        const n = Number(raw);
        if (Number.isFinite(n)) typedVal = n;
      } else if (raw.trim() === "null") {
        typedVal = null;
      }

      if (["brightness", "contrast", "saturation", "temperature", "vignette", "grain"].includes(key)) {
        updatedFilter[key] = typedVal;
      } else if (["motionType", "easing", "intensity", "loopMode"].includes(key)) {
        updatedMotion[key] = typedVal;
      } else if (["volumeDb", "fadeInMs", "fadeOutMs", "pan"].includes(key)) {
        updatedAudio[key] = typedVal;
      } else {
        updatedTypography[key] = typedVal;
      }
    }

    const hasParamEdits =
      Object.keys(updatedTypography).length > 0 ||
      Object.keys(updatedFilter).length > 0 ||
      Object.keys(updatedMotion).length > 0 ||
      Object.keys(updatedAudio).length > 0;

    if (label.trim() !== clip.label || hasParamEdits) {
      operations.push({
        opId: `op_upd_${now}`,
        type: "update_clip_params",
        targetClipId: clip.id,
        label: label.trim() !== clip.label ? label.trim() : undefined,
        mergeMode: "merge",
        overrides: {
          typographyParams: Object.keys(updatedTypography).length > 0 ? (updatedTypography as Record<string, string>) : null,
          filterParams: Object.keys(updatedFilter).length > 0 ? (updatedFilter as Record<string, number>) : null,
          motionParams: Object.keys(updatedMotion).length > 0 ? (updatedMotion as Record<string, string>) : null,
          audioParams: Object.keys(updatedAudio).length > 0 ? (updatedAudio as Record<string, number>) : null,
        },
        isDestructive: false,
      });
    }

    if (operations.length === 0) return;

    onApplyManualPatch({
      patchId: `patch_man_${now}`,
      schemaVersion: "2.0.0",
      baseRevision: revision,
      source: "manual",
      summary: `Manual edit on "${clip.label}"`,
      destructive: false,
      requiresApproval: false,
      approvalReasons: [],
      affectedTrackIds: [clip.trackId],
      affectedClipIds: [clip.id],
      operations,
      createdAt: new Date().toISOString(),
    });
  };

  const handleSplit = () => {
    if (!canSplit) return;
    const now = Date.now();
    onApplyManualPatch({
      patchId: `patch_spl_${now}`,
      schemaVersion: "2.0.0",
      baseRevision: revision,
      source: "manual",
      summary: `Split "${clip.label}" at ${(playheadMs / 1000).toFixed(1)}s`,
      destructive: false,
      requiresApproval: false,
      approvalReasons: [],
      affectedTrackIds: [clip.trackId],
      affectedClipIds: [clip.id],
      operations: [
        {
          opId: `op_spl_${now}`,
          type: "split_clip",
          targetClipId: clip.id,
          splitAtMs: playheadMs,
          outputClipIds: [`${clip.id}_a_${now}`, `${clip.id}_b_${now}`],
          isDestructive: false,
        },
      ],
      createdAt: new Date().toISOString(),
    });
  };

  const handleDelete = () => {
    if (isTestingRef.current) {
      sfxEngine.stopAll();
      isTestingRef.current = false;
      setIsTestingSound(false);
    }
    const now = Date.now();
    onApplyManualPatch({
      patchId: `patch_del_${now}`,
      schemaVersion: "2.0.0",
      baseRevision: revision,
      source: "manual",
      summary: `Delete "${clip.label}"`,
      destructive: true,
      requiresApproval: false,
      approvalReasons: [],
      affectedTrackIds: [clip.trackId],
      affectedClipIds: [clip.id],
      operations: [
        {
          opId: `op_del_${now}`,
          type: "remove_clip",
          targetClipId: clip.id,
          isDestructive: true,
        },
      ],
      createdAt: new Date().toISOString(),
    });
  };

  const renderFieldMeta = (field: string) => {
    const source = clip.fieldSource[field] ?? "default";
    const locked = clip.lockedFields.includes(field);
    return (
      <span className="inline-flex items-center gap-1 font-mono text-[10px]">
        <span className={source === "user" ? "text-[#E5A93C]" : "text-[#6C7684]"}>{source}</span>
        {locked && (
          <button
            type="button"
            onClick={() => onUnlockClipField(clip.id, field)}
            title={`Unlock ${field}`}
            aria-label={`Unlock clip field ${field}`}
            className="text-[#E5A93C] hover:text-[#F0B84E]"
          >
            <Lock className="h-2.5 w-2.5" aria-hidden="true" />
          </button>
        )}
      </span>
    );
  };

  return (
    <form onSubmit={handleSave} className="space-y-4 rounded-lg border border-[#242B35] bg-[#12161B] p-5">
      <div className="flex items-start justify-between gap-2 border-b border-[#242B35] pb-3">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-semibold text-[#EEF1F5]">Clip Inspector</h3>
          <p className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[#6C7684]">
            <Unlock className="h-3 w-3" aria-hidden="true" />
            {clip.lockedFields.length} locked field(s)
          </p>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={!canSplit}
            onClick={handleSplit}
            title={canSplit ? "Split at playhead" : "Move playhead inside clip to split"}
            aria-label="Split clip at playhead"
            className="rounded p-1.5 text-[#9AA4B2] hover:bg-[#1E252F] hover:text-[#EEF1F5] disabled:opacity-35"
          >
            <Scissors className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={handleDelete}
            aria-label={`Delete clip ${clip.label}`}
            className="rounded p-1.5 text-[#6C7684] hover:bg-[#2A1919] hover:text-[#F87171]"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {isSfxClip && sfxParams && (
        <div className="space-y-2.5 rounded-md border border-[#2A3340] bg-[#0B0D10] p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-[#EEF1F5]">Audio Preview</span>
            <span className="font-mono text-[10px] text-[#6C7684]">
              {hasLocalAsset ? "local" : `synth · ${sfxParams.category}`}
              {isClipMuted ? " · muted" : ""}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleTestSound()}
              className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                isTestingSound
                  ? "border-[#E5A93C] bg-[#3A2E16] text-[#F0B84E]"
                  : "border-[#313A47] bg-[#181D24] text-[#EEF1F5] hover:border-[#E5A93C] hover:text-[#E5A93C]"
              }`}
            >
              {isTestingSound ? (
                <>
                  <Square className="h-3 w-3" aria-hidden="true" />
                  Stop
                </>
              ) : (
                <>
                  <Play className="h-3 w-3" aria-hidden="true" />
                  Test Sound
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                if (!isClipMuted && isTestingRef.current) {
                  sfxEngine.stopAll();
                  isTestingRef.current = false;
                  setIsTestingSound(false);
                }
                onToggleClipMute(clip.id);
              }}
              aria-label={isClipMuted ? "Unmute SFX clip" : "Mute SFX clip"}
              title={isClipMuted ? "Unmute clip" : "Mute clip"}
              className={`inline-flex items-center justify-center gap-1 rounded border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                isClipMuted
                  ? "border-[#5B2929] bg-[#1E1212] text-[#FCA5A5]"
                  : "border-[#313A47] bg-[#181D24] text-[#9AA4B2] hover:text-[#EEF1F5]"
              }`}
            >
              {isClipMuted ? (
                <>
                  <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
                  Unmute
                </>
              ) : (
                <>
                  <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Mute
                </>
              )}
            </button>
          </div>

          <div className="space-y-2 border-t border-[#1E242D] pt-2.5">
            <input
              ref={fileInputRef}
              type="file"
              accept=".mp3,.wav,audio/*"
              onChange={handleAttachFile}
              className="hidden"
              aria-label="Upload local audio file"
            />

            {hasLocalAsset && clip.resolvedAsset ? (
              <div className="flex items-center justify-between gap-2 rounded border border-[#242B35] bg-[#12161B] px-2.5 py-1.5">
                <div className="min-w-0">
                  <p className="truncate font-mono text-[11px] text-[#EEF1F5]">{clip.resolvedAsset.title}</p>
                  <p className="text-[10px] text-[#6C7684]">
                    {isLocalAssetLive ? "local · overrides synth fallback" : "session link expired · re-attach"}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleRemoveLocalAudio}
                  aria-label="Remove local audio file"
                  className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-[10px] text-[#9AA4B2] hover:bg-[#2A1919] hover:text-[#F87171]"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                  Remove
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded border border-dashed border-[#313A47] bg-[#12161B] px-2.5 py-1.5 text-[11px] font-medium text-[#9AA4B2] transition-colors hover:border-[#E5A93C] hover:text-[#EEF1F5]"
              >
                <Paperclip className="h-3 w-3" aria-hidden="true" />
                Attach Audio (.mp3/.wav)
              </button>
            )}

            {hasLocalAsset && (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-full text-center text-[10px] text-[#9AA4B2] hover:text-[#E5A93C]"
              >
                Replace audio file
              </button>
            )}

            {audioNote && (
              <p className="text-[10px] text-[#E5A93C]">{audioNote}</p>
            )}
          </div>
        </div>
      )}

      <div>
        <div className="flex items-center justify-between">
          <label htmlFor="clip-insp-label" className="text-xs text-[#9AA4B2]">Label</label>
          {renderFieldMeta("label")}
        </div>
        <input
          id="clip-insp-label"
          type="text"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          className="mt-1 w-full rounded border border-[#2A3340] bg-[#0B0D10] px-2.5 py-1.5 text-sm text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none"
        />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <div className="flex items-center justify-between">
            <label htmlFor="clip-insp-start" className="text-xs text-[#9AA4B2]">Start (ms)</label>
            {renderFieldMeta("timing")}
          </div>
          <input
            id="clip-insp-start"
            type="number"
            min={0}
            step={50}
            value={startMs}
            onChange={(e) => setStartMs(Number(e.target.value))}
            className="mt-1 w-full rounded border border-[#2A3340] bg-[#0B0D10] px-2.5 py-1.5 font-mono text-xs text-[#EEF1F5] tabular-nums focus:border-[#E5A93C] focus:outline-none"
          />
        </div>
        <div>
          <div className="flex items-center justify-between">
            <label htmlFor="clip-insp-end" className="text-xs text-[#9AA4B2]">End (ms)</label>
            <span className="font-mono text-[10px] text-[#6C7684]">ms</span>
          </div>
          <input
            id="clip-insp-end"
            type="number"
            min={100}
            step={50}
            value={endMs}
            onChange={(e) => setEndMs(Number(e.target.value))}
            className="mt-1 w-full rounded border border-[#2A3340] bg-[#0B0D10] px-2.5 py-1.5 font-mono text-xs text-[#EEF1F5] tabular-nums focus:border-[#E5A93C] focus:outline-none"
          />
        </div>
      </div>

      {Object.keys(clip.params).filter((key) => key !== "muted").length > 0 && (
        <div className="space-y-2.5 border-t border-[#242B35] pt-3 max-h-56 overflow-y-auto pr-1">
          {Object.keys(clip.params)
            .filter((key) => key !== "muted")
            .map((key) => (
            <div key={key}>
              <div className="flex items-center justify-between gap-2">
                <label htmlFor={`clip-param-${key}`} className="truncate font-mono text-[11px] text-[#9AA4B2]">
                  {key}
                </label>
                {renderFieldMeta(key)}
              </div>
              <input
                id={`clip-param-${key}`}
                type="text"
                value={paramDrafts[key] ?? ""}
                onChange={(e) => setParamDrafts((prev) => ({ ...prev, [key]: e.target.value }))}
                className="mt-0.5 w-full rounded border border-[#2A3340] bg-[#0B0D10] px-2 py-1 font-mono text-xs text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none"
              />
            </div>
          ))}
        </div>
      )}

      <button
        type="submit"
        className="w-full rounded-md bg-[#E5A93C] px-3 py-2 text-xs font-semibold text-[#0B0D10] transition-colors hover:bg-[#F0B84E]"
      >
        Apply &amp; lock edits
      </button>
    </form>
  );
}

