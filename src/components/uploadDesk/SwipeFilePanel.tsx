import { useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { HOOK_FORMULAS, findHookFormulaById } from "../../core/hookFormulas.ts";
import { calculateOutlierMultiple, makeGrowthId } from "../../core/growthTools.ts";
import type { SwipeEntry } from "../../schemas/growth.ts";

interface SwipeFilePanelProps {
  entries: SwipeEntry[];
  onAddEntry: (entry: SwipeEntry) => void;
  onDeleteEntry: (id: string) => void;
}

export function SwipeFilePanel({ entries, onAddEntry, onDeleteEntry }: SwipeFilePanelProps) {
  const [title, setTitle] = useState("");
  const [medianInput, setMedianInput] = useState("");
  const [reelInput, setReelInput] = useState("");
  const [formulaId, setFormulaId] = useState("");
  const [notes, setNotes] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const multiple = useMemo(() => {
    const med = Number(medianInput.replace(/,/g, "").trim());
    const views = Number(reelInput.replace(/,/g, "").trim());
    return calculateOutlierMultiple(med, views);
  }, [medianInput, reelInput]);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const med = Number(medianInput.replace(/,/g, "").trim());
    const views = Number(reelInput.replace(/,/g, "").trim());
    const calc = calculateOutlierMultiple(med, views);
    if (!title.trim()) {
      setFormError("Add a short reference title.");
      return;
    }
    if (calc === null) {
      setFormError("Enter a positive median views count and valid Reel views count.");
      return;
    }
    setFormError(null);
    onAddEntry({
      id: makeGrowthId("sw"),
      title: title.trim(),
      medianViews: Math.round(med),
      reelViews: Math.round(views),
      outlierMultiple: calc,
      formulaId: formulaId || undefined,
      notes: notes.trim(),
      createdAt: new Date().toISOString(),
    });
    setTitle("");
    setMedianInput("");
    setReelInput("");
    setFormulaId("");
    setNotes("");
  };

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[0.95fr_1.05fr]">
      <form
        onSubmit={handleSave}
        className="min-w-0 space-y-4 rounded-lg border border-[#242B35] bg-[#12161B] p-5"
      >
        <div>
          <h3 className="text-sm font-semibold text-[#EEF1F5]">Outlier Calculator</h3>
          <p className="mt-0.5 text-xs text-[#6C7684]">
            Manually log viral references against an account&apos;s baseline median views. No scraping.
          </p>
        </div>

        <div>
          <label htmlFor="swipe-title" className="block text-xs text-[#9AA4B2]">
            Reference Title
          </label>
          <input
            id="swipe-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Frosted glass calendar lyric cut"
            className="mt-1 w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-2 text-sm text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="swipe-median" className="block text-xs text-[#9AA4B2]">
              Account Median Views
            </label>
            <input
              id="swipe-median"
              type="number"
              min="1"
              inputMode="numeric"
              value={medianInput}
              onChange={(e) => setMedianInput(e.target.value)}
              placeholder="12000"
              className="mt-1 w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-2 font-mono text-sm text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="swipe-views" className="block text-xs text-[#9AA4B2]">
              Reference Reel Views
            </label>
            <input
              id="swipe-views"
              type="number"
              min="0"
              inputMode="numeric"
              value={reelInput}
              onChange={(e) => setReelInput(e.target.value)}
              placeholder="50400"
              className="mt-1 w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-2 font-mono text-sm text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none"
            />
          </div>
        </div>

        <div className="flex items-baseline justify-between rounded-md border border-[#1E242D] bg-[#0B0D10] px-3.5 py-2.5">
          <span className="text-xs text-[#6C7684]">Outlier Multiple</span>
          <span
            className={`font-mono text-lg font-semibold tabular-nums ${
              multiple === null
                ? "text-[#6C7684]"
                : multiple >= 3
                  ? "text-[#34D399]"
                  : multiple >= 1.5
                    ? "text-[#E5A93C]"
                    : "text-[#EEF1F5]"
            }`}
          >
            {multiple === null ? "—" : `${multiple.toFixed(1)}× median`}
          </span>
        </div>

        <div>
          <label htmlFor="swipe-formula" className="block text-xs text-[#9AA4B2]">
            Hook Formula (optional)
          </label>
          <select
            id="swipe-formula"
            value={formulaId}
            onChange={(e) => setFormulaId(e.target.value)}
            className="mt-1 w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-2 text-xs text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none"
          >
            <option value="">None / Unclassified</option>
            {HOOK_FORMULAS.map((f) => (
              <option key={f.id} value={f.id}>
                {f.id} · {f.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="swipe-notes" className="block text-xs text-[#9AA4B2]">
            Notes (what worked?)
          </label>
          <textarea
            id="swipe-notes"
            rows={3}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="First 0.6s frame, pacing change, SFX hit, caption hook…"
            className="mt-1 w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-2 text-xs text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none"
          />
        </div>

        {formError && <p className="text-xs text-[#FCA5A5]">{formError}</p>}

        <button
          type="submit"
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#0B0D10] hover:bg-[#F0B84E]"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          Save Reference Card
        </button>
      </form>

      <div className="min-w-0 space-y-3 rounded-lg border border-[#242B35] bg-[#12161B] p-5">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-[#EEF1F5]">Saved Swipe File</h3>
          <span className="font-mono text-xs text-[#6C7684] tabular-nums">
            {entries.length} card{entries.length === 1 ? "" : "s"}
          </span>
        </div>

        {entries.length === 0 ? (
          <p className="border-t border-[#1E242D] pt-4 text-xs text-[#6C7684]">
            No reference cards yet. Save standout Reels to track which hook formulas and cuts reliably beat baseline views.
          </p>
        ) : (
          <ul className="space-y-2.5 border-t border-[#1E242D] pt-3">
            {entries.map((entry) => {
              const formula = findHookFormulaById(entry.formulaId);
              return (
                <li
                  key={entry.id}
                  className="space-y-1.5 rounded-md border border-[#1E242D] bg-[#0B0D10] p-3.5 text-xs"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h4 className="truncate font-semibold text-[#EEF1F5]">{entry.title}</h4>
                      <p className="mt-0.5 font-mono text-[11px] text-[#6C7684] tabular-nums">
                        {entry.reelViews.toLocaleString()} vs {entry.medianViews.toLocaleString()} median
                        {formula ? ` · ${formula.name}` : ""}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span
                        className={`font-mono text-xs font-semibold tabular-nums ${
                          entry.outlierMultiple >= 3 ? "text-[#34D399]" : "text-[#E5A93C]"
                        }`}
                      >
                        {entry.outlierMultiple.toFixed(1)}×
                      </span>
                      <button
                        type="button"
                        onClick={() => onDeleteEntry(entry.id)}
                        aria-label={`Delete ${entry.title}`}
                        className="rounded p-1 text-[#6C7684] hover:bg-[#2A1919] hover:text-[#F87171]"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                  {entry.notes && <p className="text-[#9AA4B2]">{entry.notes}</p>}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
