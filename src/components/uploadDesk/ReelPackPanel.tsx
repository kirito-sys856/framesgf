import { useMemo, useState } from "react";
import { AlertTriangle, Check, Copy, Loader2, Lock, Sparkles } from "lucide-react";
import { HOOK_FORMULAS, findHookFormulaById } from "../../core/hookFormulas.ts";
import { formatMs, formatPostPackMarkdown } from "../../core/growthTools.ts";
import { lintCaption } from "../../core/captionLinter.ts";
import { requestReelPack } from "../../services/apiClient.ts";
import type { PairedBundle, TemplateItem } from "../../schemas/template.ts";
import type { VideoAnalysis } from "../../schemas/videoAnalysis.ts";
import type { ReelPack } from "../../schemas/growth.ts";

interface SourceOption {
  key: string;
  label: string;
  name: string;
  moodTags: string[];
  durationMs: number;
  pacingCutPerMin?: number | null;
  paletteHex: string[];
  sampleText?: string;
}

interface ReelPackPanelProps {
  geminiConfigured: boolean;
  bundles: PairedBundle[];
  analyses: VideoAnalysis[];
  templates: TemplateItem[];
  lockedFormulaId: string | null;
  onClearLockedFormula: () => void;
  onOpenHookLibrary: () => void;
  onSendToLinter: (caption: string) => void;
}

export function ReelPackPanel({
  geminiConfigured,
  bundles,
  analyses,
  templates,
  lockedFormulaId,
  onClearLockedFormula,
  onOpenHookLibrary,
  onSendToLinter,
}: ReelPackPanelProps) {
  const sourceOptions = useMemo<SourceOption[]>(() => {
    const out: SourceOption[] = [];
    for (const an of analyses) {
      const firstText = an.typography[0]?.sampleText;
      out.push({
        key: `an:${an.id}`,
        label: `Analysis · ${an.sourceTitle} (${formatMs(an.durationMs)})`,
        name: an.sourceTitle,
        moodTags: an.moodTags,
        durationMs: an.durationMs,
        pacingCutPerMin: an.pacingCutPerMin,
        paletteHex: an.dominantPaletteHex,
        sampleText: firstText,
      });
    }
    for (const b of bundles) {
      const linkedPalette = templates
        .filter((t) =>
          [
            b.slots.layoutId,
            b.slots.typographyId,
            b.slots.filterId,
            b.slots.atmosphereId,
            ...b.slots.transitionIds,
            ...b.slots.motionIds,
          ].includes(t.id)
        )
        .flatMap((t) => t.paletteHex);
      const uniquePalette = Array.from(new Set(linkedPalette)).slice(0, 5);
      const linkedType = templates.find((t) => t.id === b.slots.typographyId);
      const sampleText =
        typeof linkedType?.params.sampleText === "string"
          ? linkedType.params.sampleText
          : undefined;
      out.push({
        key: `bd:${b.id}`,
        label: `Bundle · ${b.name}`,
        name: b.name,
        moodTags: b.moodTags,
        durationMs: 15_000,
        pacingCutPerMin: null,
        paletteHex: uniquePalette,
        sampleText,
      });
    }
    return out;
  }, [analyses, bundles, templates]);

  const [selectedKey, setSelectedKey] = useState<string>(sourceOptions[0]?.key ?? "manual");
  const [manualDurationSec, setManualDurationSec] = useState("15");
  const [topic, setTopic] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pack, setPack] = useState<ReelPack | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  const lockedFormula = findHookFormulaById(lockedFormulaId ?? undefined);
  const activeSource = sourceOptions.find((s) => s.key === selectedKey) ?? null;

  const handleGenerate = async () => {
    const manualMs = Math.max(2000, Math.round(Number(manualDurationSec || 15) * 1000));
    const source = activeSource ?? {
      name: topic.trim().slice(0, 48) || "Short Edit",
      moodTags: ["editorial", "crisp"],
      durationMs: manualMs,
      pacingCutPerMin: null,
      paletteHex: [],
      sampleText: undefined,
    };

    setError(null);
    setLoading(true);
    try {
      const result = await requestReelPack({
        bundleName: source.name,
        moodTags: source.moodTags,
        durationMs: source.durationMs,
        pacingCutPerMin: source.pacingCutPerMin,
        paletteHex: source.paletteHex,
        sampleText: source.sampleText,
        topic: topic.trim() || undefined,
        lockedFormula: lockedFormula
          ? {
              id: lockedFormula.id,
              name: lockedFormula.name,
              pattern: lockedFormula.pattern,
              example: lockedFormula.example,
            }
          : null,
      });
      setPack(result);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to generate Reel Pack.");
    } finally {
      setLoading(false);
    }
  };

  const handleCopyPostPack = async () => {
    if (!pack) return;
    const text = formatPostPackMarkdown(pack, {
      bundleName: activeSource?.name ?? (topic.trim() || "Short Edit"),
      hookFormulas: HOOK_FORMULAS,
    });
    setCopyError(null);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
      setCopyError("Copy failed — select text manually");
    }
  };

  const captionLint = useMemo(
    () => (pack ? lintCaption(`${pack.readyCaption}\n${pack.hashtags.join(" ")}`) : null),
    [pack]
  );

  return (
    <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[0.9fr_1.1fr]">
      <div className="min-w-0 space-y-4 rounded-lg border border-[#242B35] bg-[#12161B] p-5">
        <div>
          <h3 className="text-sm font-semibold text-[#EEF1F5]">Reel Post Pack Builder</h3>
          <p className="mt-0.5 text-xs text-[#6C7684]">
            Generates 3 scored hooks, a duration-matched beat sheet, cover title, and human caption on click.
          </p>
        </div>

        <div>
          <label htmlFor="reel-source-select" className="block text-xs text-[#9AA4B2]">
            Source Bundle or Analysis
          </label>
          <select
            id="reel-source-select"
            value={activeSource ? selectedKey : "manual"}
            onChange={(e) => setSelectedKey(e.target.value)}
            className="mt-1 w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-2 text-xs text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none"
          >
            {sourceOptions.map((opt) => (
              <option key={opt.key} value={opt.key}>
                {opt.label}
              </option>
            ))}
            <option value="manual">Manual brief (no saved bundle)</option>
          </select>
        </div>

        {!activeSource && (
          <div>
            <label htmlFor="manual-duration" className="block text-xs text-[#9AA4B2]">
              Target Duration (seconds)
            </label>
            <input
              id="manual-duration"
              type="number"
              min="3"
              max="120"
              value={manualDurationSec}
              onChange={(e) => setManualDurationSec(e.target.value)}
              className="mt-1 w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-2 font-mono text-sm text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none"
            />
          </div>
        )}

        <div>
          <label htmlFor="reel-topic" className="block text-xs text-[#9AA4B2]">
            Topic / Note (optional)
          </label>
          <textarea
            id="reel-topic"
            rows={4}
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            placeholder="What is the edit about, or what angle should the caption highlight?"
            className="mt-1 w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-2 text-xs leading-relaxed text-[#EEF1F5] placeholder:text-[#6C7684] focus:border-[#E5A93C] focus:outline-none"
          />
        </div>

        <div className="rounded-md border border-[#1E242D] bg-[#0B0D10] px-3 py-2.5 text-xs">
          {lockedFormula ? (
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <span className="inline-flex items-center gap-1 font-medium text-[#E5A93C]">
                  <Lock className="h-3 w-3" aria-hidden="true" />
                  Locked Hook: {lockedFormula.name}
                </span>
                <p className="mt-0.5 break-words font-mono text-[11px] text-[#9AA4B2]">
                  {lockedFormula.pattern}
                </p>
              </div>
              <button
                type="button"
                onClick={onClearLockedFormula}
                className="shrink-0 text-[11px] text-[#9AA4B2] underline hover:text-[#EEF1F5]"
              >
                Unlock
              </button>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#6C7684]">No hook formula locked (AI selects 3)</span>
              <button
                type="button"
                onClick={onOpenHookLibrary}
                className="shrink-0 text-[#E5A93C] hover:underline"
              >
                Browse 26
              </button>
            </div>
          )}
        </div>

        {error && (
          <div
            role="alert"
            className="flex items-start justify-between gap-3 rounded-md border border-[#5B2929] bg-[#1E1212] px-3 py-2.5 text-xs text-[#FCA5A5]"
          >
            <span className="inline-flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {error}
            </span>
            {geminiConfigured && !loading && (
              <button
                type="button"
                onClick={() => void handleGenerate()}
                className="shrink-0 rounded border border-[#7F3A3A] bg-[#2B1919] px-2 py-0.5 text-[11px] font-medium text-[#FECACA] hover:bg-[#3A2222]"
              >
                Retry
              </button>
            )}
          </div>
        )}

        <button
          type="button"
          disabled={loading || !geminiConfigured}
          onClick={() => void handleGenerate()}
          className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-[#E5A93C] px-4 py-2.5 text-xs font-semibold text-[#0B0D10] hover:bg-[#F0B84E] disabled:cursor-not-allowed disabled:bg-[#2A3340] disabled:text-[#6C7684]"
        >
          {loading ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              Generating Reel Pack…
            </>
          ) : (
            <>
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              Generate Reel Pack
            </>
          )}
        </button>
      </div>

      <div className="min-w-0 space-y-4 rounded-lg border border-[#242B35] bg-[#12161B] p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-[#EEF1F5]">Generated Output</h3>
          {pack && (
            <div className="flex flex-wrap items-center gap-2">
              {copyError && (
                <span role="alert" className="text-[11px] text-[#FCA5A5]">
                  {copyError}
                </span>
              )}
              <button
                type="button"
                onClick={() => void handleCopyPostPack()}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#4B381B] bg-[#1A150D] px-3 py-1.5 text-xs font-medium text-[#F5D28B] hover:border-[#E5A93C]"
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5 text-[#34D399]" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {copied ? "Copied Post Pack" : "Copy Post Pack"}
              </button>
            </div>
          )}
        </div>

        {!pack ? (
          <p className="border-t border-[#1E242D] pt-4 text-xs leading-relaxed text-[#6C7684]">
            Zero API calls run automatically on page load. Click <strong className="text-[#9AA4B2]">Generate Reel Pack</strong> when you are ready to package a clip for manual upload.
          </p>
        ) : (
          <div className="space-y-4 border-t border-[#1E242D] pt-4 text-xs">
            <div className="rounded-md border border-[#242B35] bg-[#0B0D10] px-3.5 py-2.5">
              <span className="text-[11px] uppercase tracking-wide text-[#6C7684]">Cover Text Idea</span>
              <p className="mt-1 text-base font-semibold text-[#EEF1F5]">{pack.coverTextIdea}</p>
            </div>

            <div className="space-y-2">
              <h4 className="font-medium text-[#9AA4B2]">3 Scored Hooks</h4>
              {pack.hooks.map((h, i) => (
                <div key={i} className="rounded-md border border-[#1E242D] bg-[#0B0D10] p-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-mono text-[10px] text-[#6C7684]">
                      {findHookFormulaById(h.formulaId)?.name ?? h.formulaId}
                    </span>
                    <span className="font-mono text-xs font-semibold text-[#34D399] tabular-nums">
                      {h.score}/100
                    </span>
                  </div>
                  <p className="mt-1 text-sm font-medium text-[#EEF1F5]">“{h.hookText}”</p>
                  <p className="mt-1 text-[11px] text-[#9AA4B2]">{h.whyItWorks}</p>
                </div>
              ))}
            </div>

            <div className="space-y-2">
              <h4 className="font-medium text-[#9AA4B2]">Timed Beat Sheet</h4>
              <ul className="divide-y divide-[#1E242D] rounded-md border border-[#1E242D] bg-[#0B0D10]">
                {pack.timedBeatSheet.map((beat, i) => (
                  <li key={i} className="grid gap-1 px-3 py-2.5 sm:grid-cols-[88px_1fr]">
                    <span className="font-mono text-[11px] text-[#E5A93C] tabular-nums">
                      {formatMs(beat.startMs)}–{formatMs(beat.endMs)}
                    </span>
                    <div className="space-y-0.5">
                      <p className="text-[#EEF1F5]">{beat.visualCue}</p>
                      <p className="text-[11px] text-[#9AA4B2]">Text: {beat.onScreenText}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="font-medium text-[#9AA4B2]">
                  Ready Caption
                  {captionLint && (
                    <span
                      className={`ml-2 font-mono text-[10px] ${
                        captionLint.findings.length === 0 ? "text-[#34D399]" : "text-[#E5A93C]"
                      }`}
                    >
                      ({captionLint.findings.length} lint flag{captionLint.findings.length === 1 ? "" : "s"})
                    </span>
                  )}
                </h4>
                <button
                  type="button"
                  onClick={() =>
                    onSendToLinter(`${pack.readyCaption}\n\n${pack.hashtags.join(" ")}`.trim())
                  }
                  className="text-[11px] text-[#E5A93C] hover:underline"
                >
                  Open in Caption Linter
                </button>
              </div>
              <div className="whitespace-pre-wrap rounded-md border border-[#1E242D] bg-[#0B0D10] p-3 leading-relaxed text-[#EEF1F5]">
                {pack.readyCaption}
                {pack.hashtags.length > 0 && (
                  <p className="mt-2.5 font-mono text-[11px] text-[#9AA4B2]">
                    {pack.hashtags.join(" ")}
                  </p>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
