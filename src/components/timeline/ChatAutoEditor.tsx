import { useMemo, useState } from "react";
import { AlertTriangle, Loader2, Lock, Send } from "lucide-react";
import type { PairedBundle, TemplateItem } from "../../schemas/template.ts";
import type { TimelinePatch, TimelineState } from "../../schemas/timeline.ts";
import { describePatchChanges, validateTimelinePatch } from "../../core/patchEngine.ts";
import { requestEditorPatch } from "../../services/apiClient.ts";

interface ChatAutoEditorProps {
  geminiConfigured: boolean;
  timeline: TimelineState;
  templates: TemplateItem[];
  bundles: PairedBundle[];
  onApplyAiPatch: (patch: TimelinePatch, options: { allowLockedOverride: boolean }) => void;
}

export function ChatAutoEditor({
  geminiConfigured,
  timeline,
  templates,
  bundles,
  onApplyAiPatch,
}: ChatAutoEditorProps) {
  const [prompt, setPrompt] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingPatch, setPendingPatch] = useState<TimelinePatch | null>(null);
  const [allowLockedOverride, setAllowLockedOverride] = useState(false);

  const validation = useMemo(() => {
    if (!pendingPatch) return null;
    return validateTimelinePatch(timeline, pendingPatch);
  }, [timeline, pendingPatch]);

  const diffEntries = useMemo(() => {
    if (!pendingPatch) return [];
    return describePatchChanges(timeline, pendingPatch);
  }, [timeline, pendingPatch]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = prompt.trim();
    if (!cleaned) return;
    setError(null);
    setPendingPatch(null);
    setAllowLockedOverride(false);
    setLoading(true);
    try {
      const patch = await requestEditorPatch({
        prompt: cleaned,
        timelineState: timeline,
        templates,
        bundles,
      });
      setPendingPatch(patch);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to generate timeline patch.");
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmApply = () => {
    if (!pendingPatch || (validation && !validation.canApply)) return;
    onApplyAiPatch(pendingPatch, { allowLockedOverride });
    setPendingPatch(null);
    setAllowLockedOverride(false);
    setPrompt("");
  };

  return (
    <aside className="flex flex-col rounded-lg border border-[#242B35] bg-[#12161B] p-5 space-y-4">
      <div>
        <h3 className="text-sm font-semibold text-[#EEF1F5]">Chat Auto-Editor</h3>
        <p className="mt-1 text-xs text-[#6C7684]">
          Outputs a structured <span className="font-mono text-[#9AA4B2]">TimelinePatch</span> preview. Nothing mutates without your confirmation.
        </p>
      </div>

      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-2.5">
        <label htmlFor="chat-editor-input" className="sr-only">
          Editing command
        </label>
        <textarea
          id="chat-editor-input"
          rows={3}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder='e.g., "Trim the opening title to 1.8s and set its color to #E5A93C"'
          className="w-full resize-none rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-2 text-xs leading-relaxed text-[#EEF1F5] placeholder:text-[#6C7684] focus:border-[#E5A93C] focus:outline-none"
        />
        <button
          type="submit"
          disabled={loading || !prompt.trim() || !geminiConfigured}
          className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-[#1F2630] px-3 py-2 text-xs font-medium text-[#EEF1F5] transition-colors hover:bg-[#2A3340] disabled:cursor-not-allowed disabled:opacity-45"
        >
          {loading ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              Drafting patch…
            </>
          ) : (
            <>
              <Send className="h-3.5 w-3.5 text-[#E5A93C]" aria-hidden="true" />
              Preview AI patch
            </>
          )}
        </button>
        {!geminiConfigured && (
          <p className="text-[11px] text-[#D4A655]">
            Add <span className="font-mono">GEMINI_API_KEY</span> in Settings &gt; Secrets to enable chat editing.
          </p>
        )}
      </form>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-[#5B2929] bg-[#1E1212] p-3 text-xs text-[#FCA5A5]"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#F87171]" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {/* Explicit "What will change" patch diff preview */}
      {pendingPatch && validation && (
        <div className="space-y-3 rounded-md border border-[#3E321D] bg-[#16130E] p-4">
          <div>
            <p className="text-xs font-semibold text-[#F5E6C4]">What will change</p>
            <p className="mt-0.5 text-xs text-[#D5C9B0]">{pendingPatch.summary}</p>
            <p className="mt-0.5 font-mono text-[10px] text-[#9AA4B2]">
              baseRevision {pendingPatch.baseRevision} · {pendingPatch.operations.length} op(s)
            </p>
          </div>

          {validation.approvalReasons.length > 0 && (
            <div className="rounded border border-[#5B2929] bg-[#211313] p-2.5 text-[11px] text-[#FCA5A5] space-y-1">
              {validation.approvalReasons.map((reason, i) => (
                <p key={i} className="flex items-start gap-1.5">
                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                  <span>{reason}</span>
                </p>
              ))}
            </div>
          )}

          <ul className="divide-y divide-[#2B2418] text-xs">
            {diffEntries.map((entry) => (
              <li key={entry.opId} className="py-2 first:pt-0 last:pb-0">
                <p className={entry.isDestructive ? "text-[#FCA5A5]" : "text-[#EEF1F5]"}>
                  {entry.lockedConflict && (
                    <Lock className="mr-1 inline h-3 w-3 text-[#E5A93C]" aria-hidden="true" />
                  )}
                  {entry.summary}
                </p>
                {entry.detail && (
                  <p className="mt-0.5 font-mono text-[10px] text-[#9AA4B2]">{entry.detail}</p>
                )}
              </li>
            ))}
          </ul>

          {validation.lockedFieldConflicts.length > 0 && (
            <label className="flex items-start gap-2 text-[11px] text-[#F5D28B] cursor-pointer">
              <input
                type="checkbox"
                checked={allowLockedOverride}
                onChange={(e) => setAllowLockedOverride(e.target.checked)}
                className="mt-0.5 accent-[#E5A93C]"
              />
              <span>Allow overriding user-locked fields (unchecked preserves your manual edits)</span>
            </label>
          )}

          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => setPendingPatch(null)}
              className="flex-1 rounded border border-[#2A3340] px-3 py-1.5 text-xs text-[#9AA4B2] hover:bg-[#1E252F] hover:text-[#EEF1F5]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!validation.canApply}
              onClick={handleConfirmApply}
              className="flex-1 rounded bg-[#E5A93C] px-3 py-1.5 text-xs font-semibold text-[#0B0D10] hover:bg-[#F0B84E] disabled:cursor-not-allowed disabled:opacity-40"
            >
              Apply Patch
            </button>
          </div>
        </div>
      )}
    </aside>
  );
}
