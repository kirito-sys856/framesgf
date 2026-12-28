import { useMemo, useRef, useState } from "react";
import {
  Edit3,
  Lock,
  PackagePlus,
  Plus,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import type { PairedBundle, TemplateCategory, TemplateItem } from "../../schemas/template.ts";
import { buildPairedBundleFromTemplates } from "../../core/compatibilityScorer.ts";
import { getCategoryLabel } from "../../core/templateExtractor.ts";
import { CreateTemplateModal } from "./CreateTemplateModal.tsx";
import { TemplateEditorModal } from "./TemplateEditorModal.tsx";

interface TemplateVaultViewProps {
  templates: TemplateItem[];
  onCreateTemplate: (item: TemplateItem) => void;
  onUpdateTemplate: (item: TemplateItem) => void;
  onDeleteTemplate: (id: string) => void;
  onCreateBundle: (bundle: PairedBundle) => void;
  onImportJsonText: (text: string) => { ok: true; summary: string } | { ok: false; error: string };
  onGoAnalyze: () => void;
  onOpenTimeline?: () => void;
}

const CATEGORY_TABS: Array<{ value: "all" | TemplateCategory; label: string }> = [
  { value: "all", label: "All" },
  { value: "typography", label: "Typography" },
  { value: "filter", label: "Filter" },
  { value: "transition", label: "Transition" },
  { value: "motion", label: "Motion" },
  { value: "layout", label: "Layout" },
  { value: "sfx_cue", label: "SFX" },
  { value: "atmosphere", label: "Atmosphere" },
];

const PAGE_SIZE = 48;

export function TemplateVaultView({
  templates,
  onCreateTemplate,
  onUpdateTemplate,
  onDeleteTemplate,
  onCreateBundle,
  onImportJsonText,
  onGoAnalyze,
  onOpenTimeline,
}: TemplateVaultViewProps) {
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<"all" | TemplateCategory>("all");
  const [moodFilter, setMoodFilter] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [editingItem, setEditingItem] = useState<TemplateItem | null>(null);
  const [creating, setCreating] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const availableMoodTags = useMemo(() => {
    const tags = new Set<string>();
    for (const t of templates) {
      for (const m of t.moodTags) tags.add(m);
    }
    return Array.from(tags).sort();
  }, [templates]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return templates.filter((item) => {
      if (categoryFilter !== "all" && item.category !== categoryFilter) return false;
      if (moodFilter !== "all" && !item.moodTags.includes(moodFilter)) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.tags.some((t) => t.toLowerCase().includes(q)) ||
        item.category.toLowerCase().includes(q)
      );
    });
  }, [templates, categoryFilter, moodFilter, query]);

  const visibleTemplates = useMemo(() => filtered.slice(0, visibleCount), [filtered, visibleCount]);
  const hasMore = filtered.length > visibleCount;

  const resetFilters = () => {
    setCategoryFilter("all");
    setMoodFilter("all");
    setQuery("");
    setVisibleCount(PAGE_SIZE);
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handlePairSelected = () => {
    const picked = templates.filter((t) => selectedIds.has(t.id));
    if (picked.length < 2) return;
    const bundle = buildPairedBundleFromTemplates(picked);
    onCreateBundle(bundle);
    setSelectedIds(new Set());
    setFeedback({
      kind: "ok",
      text: `Created "${bundle.name}" (${bundle.compatibilityScore}/100 compatibility).`,
    });
  };

  const handleImportFile = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    const res = onImportJsonText(text);
    if (res.ok) {
      setFeedback({ kind: "ok", text: res.summary });
    } else {
      setFeedback({ kind: "error", text: res.error });
    }
    if (importInputRef.current) importInputRef.current.value = "";
  };

  return (
    <div className="space-y-6">
      {/* Header & actions */}
      <div className="flex flex-col justify-between gap-4 border-b border-[#242B35] pb-5 md:flex-row md:items-end">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-[#EEF1F5]">Template Vault</h1>
          <p className="mt-1.5 text-sm text-[#9AA4B2] tabular-nums">
            {templates.length} stored item{templates.length === 1 ? "" : "s"} · Stored locally in browser
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <input
            ref={importInputRef}
            type="file"
            accept="application/json,.json"
            onChange={(e) => void handleImportFile(e.target.files?.[0])}
            className="sr-only"
            aria-label="Import Vault JSON file"
          />
          <button
            type="button"
            onClick={() => importInputRef.current?.click()}
            className="inline-flex items-center gap-2 whitespace-nowrap rounded-md border border-[#2A3340] bg-[#12161B] px-3.5 py-2 text-sm text-[#EEF1F5] transition-colors hover:bg-[#181D24]"
          >
            <Upload className="h-4 w-4 text-[#9AA4B2]" aria-hidden="true" />
            Import JSON
          </button>
          {onOpenTimeline && templates.length > 0 && (
            <button
              type="button"
              onClick={onOpenTimeline}
              className="inline-flex items-center gap-2 whitespace-nowrap rounded-md border border-[#2A3340] bg-[#12161B] px-3.5 py-2 text-sm text-[#EEF1F5] transition-colors hover:bg-[#181D24]"
            >
              Open Timeline
            </button>
          )}
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="inline-flex items-center gap-2 whitespace-nowrap rounded-md bg-[#E5A93C] px-3.5 py-2 text-sm font-semibold text-[#0B0D10] transition-colors hover:bg-[#F0B84E]"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            New template
          </button>
        </div>
      </div>

      {feedback && (
        <div
          role={feedback.kind === "error" ? "alert" : "status"}
          className={`flex items-center justify-between rounded-md border px-4 py-2.5 text-sm ${
            feedback.kind === "error"
              ? "border-[#5B2929] bg-[#1E1212] text-[#FCA5A5]"
              : "border-[#1F4A3B] bg-[#101C18] text-[#86EFAC]"
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="ml-4 text-xs underline opacity-80 hover:opacity-100"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Filter toolbar */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-lg border border-[#242B35] bg-[#12161B] p-1">
          {CATEGORY_TABS.map((tab) => {
            const active = categoryFilter === tab.value;
            return (
              <button
                key={tab.value}
                type="button"
                onClick={() => {
                  setCategoryFilter(tab.value);
                  setVisibleCount(PAGE_SIZE);
                }}
                className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  active
                    ? "bg-[#222934] text-[#EEF1F5]"
                    : "text-[#9AA4B2] hover:text-[#EEF1F5]"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6C7684]"
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setVisibleCount(PAGE_SIZE);
              }}
              placeholder="Search name or tag"
              aria-label="Search templates"
              className="w-52 rounded-md border border-[#242B35] bg-[#12161B] py-1.5 pl-8 pr-3 text-sm text-[#EEF1F5] placeholder:text-[#6C7684] focus:border-[#E5A93C] focus:outline-none"
            />
          </div>
          <select
            value={moodFilter}
            onChange={(e) => {
              setMoodFilter(e.target.value);
              setVisibleCount(PAGE_SIZE);
            }}
            aria-label="Filter by mood"
            className="rounded-md border border-[#242B35] bg-[#12161B] px-3 py-1.5 text-sm text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none"
          >
            <option value="all">All moods</option>
            {availableMoodTags.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Multi-select bundle bar */}
      {selectedIds.size > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#3E321D] bg-[#18140E] px-4 py-3">
          <span className="text-sm text-[#F5E6C4] tabular-nums">
            {selectedIds.size} selected for mood pairing
          </span>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="text-xs text-[#9AA4B2] hover:text-[#EEF1F5]"
            >
              Clear
            </button>
            <button
              type="button"
              disabled={selectedIds.size < 2}
              onClick={handlePairSelected}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#E5A93C] px-3 py-1.5 text-xs font-semibold text-[#0B0D10] hover:bg-[#F0B84E] disabled:opacity-40"
            >
              <PackagePlus className="h-3.5 w-3.5" aria-hidden="true" />
              Create Paired Bundle
            </button>
          </div>
        </div>
      )}

      {/* Template grid or empty state */}
      {templates.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-[#2A3340] bg-[#12161B] px-6 py-16 text-center">
          <h2 className="text-base font-semibold text-[#EEF1F5]">Your Vault is empty</h2>
          <p className="mt-1.5 max-w-md text-sm text-[#9AA4B2]">
            Analyze a short video clip to extract templates automatically, import a saved Vault JSON, or create a template manually.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={onGoAnalyze}
              className="rounded-md bg-[#E5A93C] px-4 py-2 text-sm font-semibold text-[#0B0D10] hover:bg-[#F0B84E]"
            >
              Analyze a clip
            </button>
            <button
              type="button"
              onClick={() => setCreating(true)}
              className="rounded-md border border-[#313A47] bg-[#181D24] px-4 py-2 text-sm font-medium text-[#EEF1F5] hover:bg-[#1F252E]"
            >
              Create manually
            </button>
          </div>
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-lg border border-[#242B35] bg-[#12161B] px-6 py-12 text-center text-sm text-[#9AA4B2]">
          <p>No templates match your current filters.</p>
          <button
            type="button"
            onClick={resetFilters}
            className="mt-3 rounded-md border border-[#313A47] bg-[#181D24] px-3 py-1.5 text-xs font-medium text-[#EEF1F5] hover:border-[#E5A93C] hover:text-[#E5A93C]"
          >
            Clear filters
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {visibleTemplates.map((item) => {
            const isSelected = selectedIds.has(item.id);
            return (
              <article
                key={item.id}
                className={`flex flex-col justify-between rounded-lg border bg-[#12161B] p-5 transition-colors ${
                  isSelected ? "border-[#E5A93C]" : "border-[#242B35] hover:border-[#313A47]"
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <label className="flex items-start gap-2.5 cursor-pointer min-w-0">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleSelect(item.id)}
                        aria-label={`Select ${item.name}`}
                        className="mt-1 h-4 w-4 shrink-0 rounded accent-[#E5A93C]"
                      />
                      <div className="min-w-0">
                        <p className="text-xs text-[#9AA4B2]">
                          {getCategoryLabel(item.category)}
                          <span className="mx-1.5 text-[#4B5563]">·</span>
                          {item.origin}
                        </p>
                        <h3 className="mt-0.5 truncate text-sm font-semibold text-[#EEF1F5]">
                          {item.name}
                        </h3>
                      </div>
                    </label>
                    <span className="shrink-0 font-mono text-xs text-[#6C7684] tabular-nums">
                      {(item.defaultDurationMs / 1000).toFixed(1)}s
                    </span>
                  </div>

                  {/* Palette strip */}
                  <div className="mt-4 flex h-2.5 overflow-hidden rounded-sm border border-[#2A3340] bg-[#0B0D10]">
                    {item.paletteHex.slice(0, 5).map((hex, i) => (
                      <div
                        key={`${hex}-${i}`}
                        className="flex-1"
                        style={{ backgroundColor: hex }}
                        title={hex}
                      />
                    ))}
                  </div>

                  {/* Quiet unboxed metadata */}
                  <p className="mt-3 truncate text-xs text-[#9AA4B2]">
                    {item.moodTags.join(" · ")}
                  </p>
                </div>

                <div className="mt-4 flex items-center justify-between border-t border-[#1E242D] pt-3">
                  <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[#6C7684] tabular-nums">
                    {item.lockedFields.length > 0 ? (
                      <>
                        <Lock className="h-3 w-3 text-[#E5A93C]" aria-hidden="true" />
                        <span className="text-[#D4A655]">{item.lockedFields.length} locked</span>
                      </>
                    ) : (
                      <span>unlocked</span>
                    )}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setEditingItem(item)}
                      aria-label={`Edit ${item.name}`}
                      className="inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs text-[#CBD5E1] transition-colors hover:bg-[#1E252F] hover:text-[#EEF1F5]"
                    >
                      <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedIds((prev) => {
                          if (!prev.has(item.id)) return prev;
                          const next = new Set(prev);
                          next.delete(item.id);
                          return next;
                        });
                        onDeleteTemplate(item.id);
                      }}
                      aria-label={`Delete ${item.name}`}
                      className="rounded p-1.5 text-[#6C7684] transition-colors hover:bg-[#2A1919] hover:text-[#F87171]"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
          </div>
          {hasMore && (
            <div className="flex items-center justify-center gap-3 pt-1">
              <span className="font-mono text-xs text-[#6C7684] tabular-nums">
                Showing {visibleTemplates.length} of {filtered.length}
              </span>
              <button
                type="button"
                onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
                className="rounded-md border border-[#313A47] bg-[#12161B] px-4 py-1.5 text-xs font-medium text-[#EEF1F5] hover:border-[#E5A93C] hover:text-[#E5A93C]"
              >
                Show {Math.min(PAGE_SIZE, filtered.length - visibleTemplates.length)} more
              </button>
            </div>
          )}
        </div>
      )}

      {creating && (
        <CreateTemplateModal
          onClose={() => setCreating(false)}
          onCreate={(item) => {
            onCreateTemplate(item);
            setFeedback({ kind: "ok", text: `Saved manual template "${item.name}".` });
          }}
        />
      )}

      {editingItem && (
        <TemplateEditorModal
          item={editingItem}
          onClose={() => setEditingItem(null)}
          onSave={(updated) => {
            onUpdateTemplate(updated);
            setEditingItem(updated);
            setFeedback({
              kind: "ok",
              text: `Updated "${updated.name}" (${updated.lockedFields.length} user-locked field(s)).`,
            });
          }}
        />
      )}
    </div>
  );
}
