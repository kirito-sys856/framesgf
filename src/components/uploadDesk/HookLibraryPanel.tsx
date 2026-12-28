import { useMemo, useState } from "react";
import { Lock, Search, Unlock } from "lucide-react";
import { HOOK_FORMULAS, getAllHookMoods } from "../../core/hookFormulas.ts";

interface HookLibraryPanelProps {
  lockedFormulaId: string | null;
  onToggleLock: (formulaId: string) => void;
}

export function HookLibraryPanel({ lockedFormulaId, onToggleLock }: HookLibraryPanelProps) {
  const [query, setQuery] = useState("");
  const [moodFilter, setMoodFilter] = useState<string>("all");
  const allMoods = useMemo(() => getAllHookMoods(), []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return HOOK_FORMULAS.filter((f) => {
      if (moodFilter !== "all" && !f.bestForMoods.includes(moodFilter)) return false;
      if (!q) return true;
      return (
        f.name.toLowerCase().includes(q) ||
        f.pattern.toLowerCase().includes(q) ||
        f.example.toLowerCase().includes(q) ||
        f.bestForMoods.some((m) => m.toLowerCase().includes(q))
      );
    });
  }, [query, moodFilter]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative min-w-[220px] flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6C7684]"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search 26 hook formulas…"
            className="w-full rounded-md border border-[#2A3340] bg-[#0B0D10] py-2 pl-9 pr-3 text-sm text-[#EEF1F5] placeholder:text-[#6C7684] focus:border-[#E5A93C] focus:outline-none"
          />
        </div>

        <select
          aria-label="Filter hooks by mood"
          value={moodFilter}
          onChange={(e) => setMoodFilter(e.target.value)}
          className="rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-2 text-xs text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none"
        >
          <option value="all">All moods ({HOOK_FORMULAS.length})</option>
          {allMoods.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>

        {(query || moodFilter !== "all") && (
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setMoodFilter("all");
            }}
            className="rounded-md border border-[#2A3340] px-2.5 py-2 text-xs text-[#9AA4B2] hover:bg-[#181D24] hover:text-[#EEF1F5]"
          >
            Clear
          </button>
        )}
      </div>

      <p className="text-xs text-[#6C7684] tabular-nums">
        Showing {filtered.length} of {HOOK_FORMULAS.length} formulas · Lock any formula to force it as Hook #1 in Reel Pack generation.
      </p>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {filtered.map((formula) => {
          const isLocked = lockedFormulaId === formula.id;
          return (
            <article
              key={formula.id}
              className={`min-w-0 flex flex-col justify-between gap-3 rounded-lg border p-4 transition-colors ${
                isLocked
                  ? "border-[#E5A93C] bg-[#18150E]"
                  : "border-[#242B35] bg-[#12161B] hover:border-[#313A47]"
              }`}
            >
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="font-mono text-[10px] uppercase tracking-wide text-[#6C7684]">
                      {formula.id}
                    </span>
                    <h3 className="text-sm font-semibold text-[#EEF1F5]">{formula.name}</h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => onToggleLock(formula.id)}
                    aria-pressed={isLocked}
                    className={`inline-flex shrink-0 items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium transition-colors ${
                      isLocked
                        ? "border-[#E5A93C] bg-[#E5A93C] text-[#0B0D10]"
                        : "border-[#2A3340] bg-[#181D24] text-[#9AA4B2] hover:border-[#4A5568] hover:text-[#EEF1F5]"
                    }`}
                  >
                    {isLocked ? (
                      <>
                        <Lock className="h-3 w-3" aria-hidden="true" />
                        Locked
                      </>
                    ) : (
                      <>
                        <Unlock className="h-3 w-3" aria-hidden="true" />
                        Lock
                      </>
                    )}
                  </button>
                </div>

                <p className="font-mono text-xs leading-relaxed text-[#E5D2AE]">{formula.pattern}</p>
                <p className="text-xs leading-relaxed text-[#9AA4B2]">“{formula.example}”</p>
              </div>

              <div className="border-t border-[#1E242D] pt-2 text-[11px] text-[#6C7684]">
                Best for: {formula.bestForMoods.join(" · ")}
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
