import { useMemo } from "react";
import { AlertTriangle, CheckCircle2, Info } from "lucide-react";
import { lintCaption } from "../../core/captionLinter.ts";

interface CaptionLinterPanelProps {
  value: string;
  onChange: (next: string) => void;
}

export function CaptionLinterPanel({ value, onChange }: CaptionLinterPanelProps) {
  const result = useMemo(() => lintCaption(value), [value]);

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1.2fr_0.8fr]">
      <div className="min-w-0 space-y-3 rounded-lg border border-[#242B35] bg-[#12161B] p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#EEF1F5]">Caption Draft</h3>
            <p className="mt-0.5 text-xs text-[#6C7684]">
              Flags cliché or robotic phrasing inline without ever altering your text.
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
          rows={9}
          placeholder="Paste or draft your Instagram Reel / YouTube Shorts caption here…"
          className="w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3.5 py-3 text-sm leading-relaxed text-[#EEF1F5] placeholder:text-[#6C7684] focus:border-[#E5A93C] focus:outline-none"
        />

        <div className="flex flex-wrap items-center gap-4 border-t border-[#1E242D] pt-3 font-mono text-xs text-[#9AA4B2] tabular-nums">
          <span>{result.stats.wordCount} words</span>
          <span>{result.stats.sentenceCount} sentences</span>
          <span className={result.stats.hashtagCount > 6 ? "text-[#F87171]" : ""}>
            {result.stats.hashtagCount} hashtags
          </span>
        </div>
      </div>

      <aside className="min-w-0 space-y-3 rounded-lg border border-[#242B35] bg-[#12161B] p-5">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-[#EEF1F5]">Lint Report</h3>
          <span
            className={`font-mono text-xs tabular-nums ${
              result.findings.length === 0 ? "text-[#34D399]" : "text-[#E5A93C]"
            }`}
          >
            {result.findings.length} flag{result.findings.length === 1 ? "" : "s"}
          </span>
        </div>

        {value.trim().length === 0 ? (
          <p className="border-t border-[#1E242D] pt-4 text-xs leading-relaxed text-[#6C7684]">
            Checks run locally (0 API calls) for: “not just X, it&apos;s Y”, rule-of-three triads,
            generic preambles, emoji bullet lists, 3+ ALL-CAPS shouts, &gt;6 hashtags, reflex
            follow/like bait, and uniform sentence length.
          </p>
        ) : result.findings.length === 0 ? (
          <div className="flex items-start gap-2.5 rounded-md border border-[#1E3B30] bg-[#101C18] p-3 text-xs text-[#6EE7B7]">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Clean voice — no cliché structures, shout chains, or hashtag walls flagged.</span>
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
          </ul>
        )}
      </aside>
    </div>
  );
}
