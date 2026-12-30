import { useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Info,
  Sparkles,
  UserCheck,
} from "lucide-react";
import { lintCaption } from "../../core/captionLinter.ts";
import {
  EMPTY_VOICE_PROFILE,
  auditCaptionHumanizer,
  evaluateHookChecklist,
  hasVoiceProfileContent,
  type VoiceProfile,
} from "../../core/voiceHumanizer.ts";

interface CaptionLinterPanelProps {
  value: string;
  onChange: (next: string) => void;
  voiceProfile?: VoiceProfile;
  onChangeVoiceProfile?: (next: VoiceProfile) => void;
}

function parseListInput(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function CaptionLinterPanel({
  value,
  onChange,
  voiceProfile = EMPTY_VOICE_PROFILE,
  onChangeVoiceProfile,
}: CaptionLinterPanelProps) {
  // Strictly collapsed by default so Upload Desk stays focused and uncluttered.
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [hookOverride, setHookOverride] = useState("");
  const [bannedDraft, setBannedDraft] = useState(() => voiceProfile.bannedWords.join(", "));
  const [sigDraft, setSigDraft] = useState(() => voiceProfile.signaturePhrases.join(", "));

  const result = useMemo(() => lintCaption(value), [value]);
  const humanizer = useMemo(
    () => auditCaptionHumanizer(value, voiceProfile),
    [value, voiceProfile]
  );

  const firstLine = useMemo(() => {
    const line = value
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean);
    return line ?? "";
  }, [value]);

  const activeHook = hookOverride.trim() || firstLine;
  const hookChecklist = useMemo(
    () => evaluateHookChecklist(activeHook, voiceProfile),
    [activeHook, voiceProfile]
  );

  const totalFlags = result.findings.length + humanizer.findings.length;
  const profileSet = hasVoiceProfileContent(voiceProfile);

  const updateProfile = (patch: Partial<VoiceProfile>) => {
    onChangeVoiceProfile?.({
      ...voiceProfile,
      ...patch,
      updatedAt: new Date().toISOString(),
    });
  };

  return (
    <div className="space-y-4">
      {/* Collapsible Voice Profile (closed by default) */}
      <div className="rounded-lg border border-[#242B35] bg-[#12161B]">
        <button
          type="button"
          onClick={() => setVoiceOpen((prev) => !prev)}
          aria-expanded={voiceOpen}
          className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-xs hover:bg-[#161C23]"
        >
          <span className="inline-flex items-center gap-2 font-medium text-[#CBD5E1]">
            {voiceOpen ? (
              <ChevronDown className="h-3.5 w-3.5 text-[#9AA4B2]" aria-hidden="true" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 text-[#9AA4B2]" aria-hidden="true" />
            )}
            <UserCheck className="h-3.5 w-3.5 text-[#E5A93C]" aria-hidden="true" />
            Voice Profile
            {profileSet && (
              <span className="font-mono text-[10px] text-[#34D399]">· configured</span>
            )}
          </span>
          <span className="text-[11px] text-[#6C7684]">
            {voiceOpen ? "Hide" : "Optional brand rules & banned words"}
          </span>
        </button>

        {voiceOpen && (
          <div className="grid grid-cols-1 gap-3 border-t border-[#1E242D] p-4 md:grid-cols-2">
            <label className="space-y-1 text-xs">
              <span className="text-[#9AA4B2]">Tone &amp; style notes</span>
              <input
                type="text"
                value={voiceProfile.brandVoice}
                onChange={(e) => updateProfile({ brandVoice: e.target.value })}
                placeholder="e.g. Dry, concise, editor-direct, zero hype"
                className="w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-1.5 text-xs text-[#EEF1F5] placeholder:text-[#6C7684] focus:border-[#E5A93C] focus:outline-none"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-[#9AA4B2]">Default closing style</span>
              <input
                type="text"
                value={voiceProfile.defaultCtaStyle}
                onChange={(e) => updateProfile({ defaultCtaStyle: e.target.value })}
                placeholder="e.g. Quiet single-line question, no follow bait"
                className="w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-1.5 text-xs text-[#EEF1F5] placeholder:text-[#6C7684] focus:border-[#E5A93C] focus:outline-none"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-[#9AA4B2]">Banned words / phrases (comma-separated)</span>
              <input
                type="text"
                value={bannedDraft}
                onChange={(e) => {
                  setBannedDraft(e.target.value);
                  updateProfile({ bannedWords: parseListInput(e.target.value) });
                }}
                placeholder="e.g. hustle, insane, synergy, viral hack"
                className="w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-1.5 text-xs text-[#EEF1F5] placeholder:text-[#6C7684] focus:border-[#E5A93C] focus:outline-none"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-[#9AA4B2]">Signature phrases to keep (comma-separated)</span>
              <input
                type="text"
                value={sigDraft}
                onChange={(e) => {
                  setSigDraft(e.target.value);
                  updateProfile({ signaturePhrases: parseListInput(e.target.value) });
                }}
                placeholder="e.g. on frame one, clean loop"
                className="w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-1.5 text-xs text-[#EEF1F5] placeholder:text-[#6C7684] focus:border-[#E5A93C] focus:outline-none"
              />
            </label>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1.2fr_0.8fr]">
        <div className="min-w-0 space-y-4 rounded-lg border border-[#242B35] bg-[#12161B] p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[#EEF1F5]">Caption Draft</h3>
              <p className="mt-0.5 text-xs text-[#6C7684]">
                Flags clichés, AI slop, and truncation limits inline without ever altering your text.
              </p>
            </div>
            {value && (
              <button
                type="button"
                onClick={() => onChange("")}
                className="rounded border border-[#2A3340] px-2 py-1 text-xs text-[#9AA4B2] hover:bg-[#181D24] hover:text-[#EEF1F5]"
              >
                Clear
              </button>
            )}
          </div>

          <textarea
            value={value}
            onChange={(e) => onChange(e.target.value)}
            rows={8}
            placeholder="Paste or draft your Instagram Reel / YouTube Shorts caption here…"
            className="w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3.5 py-3 text-sm leading-relaxed text-[#EEF1F5] placeholder:text-[#6C7684] focus:border-[#E5A93C] focus:outline-none"
          />

          <div className="flex flex-wrap items-center gap-4 border-t border-[#1E242D] pt-3 font-mono text-xs text-[#9AA4B2] tabular-nums">
            <span>{result.stats.wordCount} words</span>
            <span>{result.stats.sentenceCount} sentences</span>
            <span>{humanizer.folds.totalChars} chars</span>
            <span className={result.stats.hashtagCount > 6 ? "text-[#F87171]" : ""}>
              {result.stats.hashtagCount} hashtags
            </span>
          </div>

          {/* Dual Instagram Fold Preview: Reels Overlay (~65 chars) vs Feed / Carousel (~125 chars) */}
          {value.trim().length > 0 && (
            <div className="grid grid-cols-1 gap-3 border-t border-[#1E242D] pt-3 sm:grid-cols-2">
              <div className="rounded-md border border-[#242B35] bg-[#0B0D10] p-3 text-xs">
                <div className="mb-1.5 flex items-center justify-between font-mono text-[10px]">
                  <span className="uppercase tracking-wider text-[#E5A93C]">Reels Overlay Fold</span>
                  <span className={humanizer.folds.reelsTruncated ? "text-[#FBBF24]" : "text-[#34D399]"}>
                    {Math.min(humanizer.folds.totalChars, humanizer.folds.reelsLimit)}/{humanizer.folds.reelsLimit}
                  </span>
                </div>
                <p className="break-words leading-snug text-[#EEF1F5]">
                  {humanizer.folds.reelsVisible}
                  {humanizer.folds.reelsTruncated && (
                    <>
                      <span className="font-medium text-[#9AA4B2]"> ...more</span>
                      <span className="block mt-1 text-[11px] text-[#555E6B] line-clamp-2">
                        {humanizer.folds.reelsHidden}
                      </span>
                    </>
                  )}
                </p>
              </div>

              <div className="rounded-md border border-[#242B35] bg-[#0B0D10] p-3 text-xs">
                <div className="mb-1.5 flex items-center justify-between font-mono text-[10px]">
                  <span className="uppercase tracking-wider text-[#9AA4B2]">Feed / Carousel Fold</span>
                  <span className={humanizer.folds.feedTruncated ? "text-[#FBBF24]" : "text-[#34D399]"}>
                    {Math.min(humanizer.folds.totalChars, humanizer.folds.feedLimit)}/{humanizer.folds.feedLimit}
                  </span>
                </div>
                <p className="whitespace-pre-wrap break-words leading-snug text-[#EEF1F5]">
                  {humanizer.folds.feedVisible}
                  {humanizer.folds.feedTruncated && (
                    <>
                      <span className="font-medium text-[#9AA4B2]"> ...more</span>
                      <span className="text-[#555E6B]"> {humanizer.folds.feedHidden.slice(0, 48)}…</span>
                    </>
                  )}
                </p>
              </div>
            </div>
          )}

          {/* Advisory Hook Checklist Score */}
          <div className="space-y-2.5 border-t border-[#1E242D] pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#EEF1F5]">
                <Sparkles className="h-3.5 w-3.5 text-[#E5A93C]" aria-hidden="true" />
                Hook Checklist Score
              </div>
              <span className="text-[10px] text-[#6C7684]">{hookChecklist.disclaimer}</span>
            </div>

            <input
              type="text"
              value={hookOverride}
              onChange={(e) => setHookOverride(e.target.value)}
              placeholder={firstLine ? `Using 1st line: "${firstLine.slice(0, 52)}"` : "Test an opening hook line…"}
              className="w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-1.5 text-xs text-[#EEF1F5] placeholder:text-[#6C7684] focus:border-[#E5A93C] focus:outline-none"
            />

            {activeHook && (
              <div className="space-y-2 rounded-md border border-[#242B35] bg-[#0B0D10] p-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-[#CBD5E1]">{hookChecklist.gradeLabel}</span>
                  <span
                    className={`font-mono text-sm font-semibold tabular-nums ${
                      hookChecklist.score >= 82
                        ? "text-[#34D399]"
                        : hookChecklist.score >= 65
                          ? "text-[#E5A93C]"
                          : "text-[#FCA5A5]"
                    }`}
                  >
                    {hookChecklist.score} / 100
                  </span>
                </div>
                <ul className="space-y-1">
                  {hookChecklist.items.map((item) => (
                    <li key={item.id} className="flex items-start justify-between gap-2 text-[11px]">
                      <span className={item.passed ? "text-[#CBD5E1]" : "text-[#FCD34D]"}>
                        {item.passed ? "✓" : "!"} {item.label}
                        <span className="ml-1 text-[#6C7684]">— {item.note}</span>
                      </span>
                      <span
                        className={`shrink-0 font-mono text-[10px] tabular-nums ${
                          item.delta >= 0 ? "text-[#34D399]" : "text-[#FCA5A5]"
                        }`}
                      >
                        {item.delta >= 0 ? `+${item.delta}` : item.delta}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>

        <aside className="min-w-0 space-y-3 rounded-lg border border-[#242B35] bg-[#12161B] p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#EEF1F5]">Lint &amp; Humanizer Report</h3>
            <span
              className={`font-mono text-xs tabular-nums ${
                totalFlags === 0 ? "text-[#34D399]" : "text-[#E5A93C]"
              }`}
            >
              {totalFlags} flag{totalFlags === 1 ? "" : "s"}
            </span>
          </div>

          {value.trim().length === 0 ? (
            <p className="border-t border-[#1E242D] pt-4 text-xs leading-relaxed text-[#6C7684]">
              Checks run locally (0 API calls) for: 8 classic caption-linter patterns plus AI slop
              lexicon, hedge openers, em-dash clusters, custom Voice Profile banned words, and dual
              65 / 125-char Instagram truncation folds.
            </p>
          ) : totalFlags === 0 ? (
            <div className="flex items-start gap-2.5 rounded-md border border-[#1E3B30] bg-[#101C18] p-3 text-xs text-[#6EE7B7]">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Clean voice — no cliché structures, AI slop, or banned words flagged.</span>
            </div>
          ) : (
            <ul className="space-y-2.5 border-t border-[#1E242D] pt-3">
              {result.findings.map((finding) => (
                <li
                  key={finding.id}
                  className={`rounded-md border p-3 text-xs ${
                    finding.severity === "warn"
                      ? "border-[#4B381B] bg-[#1A150D] text-[#F5D28B]"
                      : "border-[#2A3340] bg-[#161B22] text-[#CBD5E1]"
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-semibold">
                    {finding.severity === "warn" ? (
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#E5A93C]" aria-hidden="true" />
                    ) : (
                      <Info className="h-3.5 w-3.5 shrink-0 text-[#9AA4B2]" aria-hidden="true" />
                    )}
                    <span>{finding.label}</span>
                  </div>
                  <p className="mt-1 font-mono text-[11px] opacity-90">“{finding.match}”</p>
                  <p className="mt-1.5 text-[11px] text-[#9AA4B2]">{finding.hint}</p>
                </li>
              ))}
              {humanizer.findings.map((finding) => (
                <li
                  key={finding.id}
                  className={`rounded-md border p-3 text-xs ${
                    finding.severity === "warn"
                      ? "border-[#4B381B] bg-[#1A150D] text-[#F5D28B]"
                      : "border-[#2A3340] bg-[#161B22] text-[#CBD5E1]"
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-semibold">
                    {finding.severity === "warn" ? (
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#E5A93C]" aria-hidden="true" />
                    ) : (
                      <Info className="h-3.5 w-3.5 shrink-0 text-[#9AA4B2]" aria-hidden="true" />
                    )}
                    <span>{finding.label}</span>
                  </div>
                  <p className="mt-1 font-mono text-[11px] opacity-90">“{finding.match}”</p>
                  <p className="mt-1.5 text-[11px] text-[#9AA4B2]">{finding.hint}</p>
                </li>
              ))}
            </ul>
          )}

          {humanizer.matchedSignaturePhrases.length > 0 && (
            <div className="border-t border-[#1E242D] pt-3 text-[11px] text-[#6EE7B7]">
              Signature voice matched: {humanizer.matchedSignaturePhrases.join(", ")}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
