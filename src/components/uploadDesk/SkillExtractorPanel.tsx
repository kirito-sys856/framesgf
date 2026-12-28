import { useState } from "react";
import { AlertTriangle, Check, Copy, Download, Loader2, Sparkles, Trash2 } from "lucide-react";
import { formatSkillMarkdown, makeGrowthId } from "../../core/growthTools.ts";
import { requestYtToSkill } from "../../services/apiClient.ts";
import type { EditingSkillCard } from "../../schemas/growth.ts";

interface SkillExtractorPanelProps {
  geminiConfigured: boolean;
  skills: EditingSkillCard[];
  onAddSkill: (skill: EditingSkillCard) => void;
  onDeleteSkill: (id: string) => void;
}

export function SkillExtractorPanel({
  geminiConfigured,
  skills,
  onAddSkill,
  onDeleteSkill,
}: SkillExtractorPanelProps) {
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [transcript, setTranscript] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copyErrorId, setCopyErrorId] = useState<string | null>(null);

  const handleConvert = async () => {
    if (transcript.trim().length < 20) {
      setError("Paste at least a short editing tutorial transcript (20+ characters).");
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const result = await requestYtToSkill({
        transcript: transcript.trim(),
        title: title.trim() || undefined,
        url: url.trim() || undefined,
      });
      onAddSkill({
        ...result,
        id: makeGrowthId("sk"),
        createdAt: new Date().toISOString(),
      });
      setTitle("");
      setUrl("");
      setTranscript("");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to extract skill card.");
    } finally {
      setLoading(false);
    }
  };

  const handleDownloadSkill = (skill: EditingSkillCard) => {
    const md = formatSkillMarkdown(skill);
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const dlUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = dlUrl;
    a.download = `${skill.slug || "editing-skill"}-SKILL.md`;
    a.click();
    URL.revokeObjectURL(dlUrl);
  };

  const handleCopySkill = async (skill: EditingSkillCard) => {
    setCopyErrorId(null);
    try {
      await navigator.clipboard.writeText(formatSkillMarkdown(skill));
      setCopiedId(skill.id);
      window.setTimeout(() => setCopiedId((prev) => (prev === skill.id ? null : prev)), 1500);
    } catch {
      setCopiedId((prev) => (prev === skill.id ? null : prev));
      setCopyErrorId(skill.id);
    }
  };

  return (
    <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[0.95fr_1.05fr]">
      <div className="min-w-0 space-y-4 rounded-lg border border-[#242B35] bg-[#12161B] p-5">
        <div>
          <h3 className="text-sm font-semibold text-[#EEF1F5]">YouTube Transcript → Skill Card</h3>
          <p className="mt-0.5 text-xs text-[#6C7684]">
            Paste any tutorial transcript. Gemini strips filler narration and returns a clean reusable SKILL.md card (button-triggered only).
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="skill-title" className="block text-xs text-[#9AA4B2]">
              Tutorial Title (optional)
            </label>
            <input
              id="skill-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Speed-ramping lyric pops"
              className="mt-1 w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-2 text-xs text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="skill-url" className="block text-xs text-[#9AA4B2]">
              Source URL (optional)
            </label>
            <input
              id="skill-url"
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://youtube.com/watch?v=…"
              className="mt-1 w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-2 text-xs text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none"
            />
          </div>
        </div>

        <div>
          <label htmlFor="skill-transcript" className="block text-xs text-[#9AA4B2]">
            Pasted Transcript
          </label>
          <textarea
            id="skill-transcript"
            rows={8}
            value={transcript}
            onChange={(e) => setTranscript(e.target.value)}
            placeholder="Paste raw YouTube tutorial captions/transcript here…"
            className="mt-1 w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-2.5 text-xs leading-relaxed text-[#EEF1F5] placeholder:text-[#6C7684] focus:border-[#E5A93C] focus:outline-none"
          />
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
                onClick={() => void handleConvert()}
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
          onClick={() => void handleConvert()}
          className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-[#E5A93C] px-4 py-2.5 text-xs font-semibold text-[#0B0D10] hover:bg-[#F0B84E] disabled:cursor-not-allowed disabled:bg-[#2A3340] disabled:text-[#6C7684]"
        >
          {loading ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              Extracting Skill Card…
            </>
          ) : (
            <>
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              Convert to Skill Card
            </>
          )}
        </button>
      </div>

      <div className="min-w-0 space-y-3 rounded-lg border border-[#242B35] bg-[#12161B] p-5">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-[#EEF1F5]">Saved Editing Skills</h3>
          <span className="font-mono text-xs text-[#6C7684] tabular-nums">
            {skills.length} skill{skills.length === 1 ? "" : "s"}
          </span>
        </div>

        {skills.length === 0 ? (
          <p className="border-t border-[#1E242D] pt-4 text-xs text-[#6C7684]">
            Saved in their own localStorage key (never overwriting templates, bundles, or analyses) and included in Vault JSON exports.
          </p>
        ) : (
          <div className="space-y-3 border-t border-[#1E242D] pt-3">
            {skills.map((skill) => (
              <article
                key={skill.id}
                className="space-y-3 rounded-md border border-[#1E242D] bg-[#0B0D10] p-4 text-xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-mono text-[10px] text-[#E5A93C]">{skill.slug}</span>
                    <h4 className="text-sm font-semibold text-[#EEF1F5]">{skill.title}</h4>
                    <p className="mt-0.5 text-[#9AA4B2]">{skill.description}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleCopySkill(skill)}
                      className="inline-flex items-center gap-1 rounded border border-[#2A3340] bg-[#12161B] px-2 py-1 text-[11px] text-[#EEF1F5] hover:border-[#4A5568]"
                    >
                      {copiedId === skill.id ? (
                        <Check className="h-3 w-3 text-[#34D399]" aria-hidden="true" />
                      ) : (
                        <Copy className="h-3 w-3" aria-hidden="true" />
                      )}
                      {copiedId === skill.id ? "Copied" : "Copy"}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownloadSkill(skill)}
                      className="inline-flex items-center gap-1 rounded border border-[#4B381B] bg-[#1A150D] px-2 py-1 text-[11px] font-medium text-[#F5D28B] hover:border-[#E5A93C]"
                    >
                      <Download className="h-3 w-3" aria-hidden="true" />
                      SKILL.md
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteSkill(skill.id)}
                      aria-label={`Delete ${skill.title}`}
                      className="rounded p-1 text-[#6C7684] hover:bg-[#2A1919] hover:text-[#F87171]"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {copyErrorId === skill.id && (
                  <p role="alert" className="text-[11px] text-[#FCA5A5]">
                    Copy failed — select text manually
                  </p>
                )}

                {skill.steps.length > 0 && (
                  <ol className="list-decimal space-y-1 pl-4 text-[#CBD5E1]">
                    {skill.steps.map((step, i) => (
                      <li key={i}>{step}</li>
                    ))}
                  </ol>
                )}

                {skill.frameVaultTip && (
                  <p className="rounded border border-[#242B35] bg-[#12161B] px-2.5 py-2 text-[11px] text-[#E5D2AE]">
                    <span className="font-semibold text-[#E5A93C]">FrameVault Tip: </span>
                    {skill.frameVaultTip}
                  </p>
                )}

                {skill.troubleshooting.length > 0 && (
                  <div className="text-[11px] text-[#9AA4B2]">
                    <span className="font-medium text-[#6C7684]">Troubleshooting: </span>
                    {skill.troubleshooting.join(" · ")}
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
