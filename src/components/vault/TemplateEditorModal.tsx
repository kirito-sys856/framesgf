import { useState } from "react";
import { Lock, Unlock, X } from "lucide-react";
import type { MoodVector } from "../../schemas/common.ts";
import type { TemplateItem, TemplateParamValue } from "../../schemas/template.ts";
import {
  applyManualTemplateEdit,
  getCategoryLabel,
  unlockTemplateField,
} from "../../core/templateExtractor.ts";

interface TemplateEditorModalProps {
  item: TemplateItem;
  onClose: () => void;
  onSave: (updated: TemplateItem) => void;
}

export function TemplateEditorModal({ item, onClose, onSave }: TemplateEditorModalProps) {
  const [name, setName] = useState(item.name);
  const [durationMs, setDurationMs] = useState(item.defaultDurationMs);
  const [tagsText, setTagsText] = useState(item.tags.join(", "));
  const [mood, setMood] = useState<MoodVector>({ ...item.mood });
  const [paramDrafts, setParamDrafts] = useState<Record<string, string>>(() => {
    const drafts: Record<string, string> = {};
    for (const [k, v] of Object.entries(item.params)) {
      drafts[k] = typeof v === "string" ? v : JSON.stringify(v);
    }
    return drafts;
  });
  const [showRawJson, setShowRawJson] = useState(false);

  const isLocked = (field: string) => item.lockedFields.includes(field);
  const getSource = (field: string) => item.fieldSource[field] ?? "default";

  const handleUnlock = (field: string) => {
    const unlocked = unlockTemplateField(item, field);
    onSave(unlocked);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const paramUpdates: Record<string, TemplateParamValue> = {};

    for (const [key, originalVal] of Object.entries(item.params)) {
      const raw = paramDrafts[key];
      const originalStr = typeof originalVal === "string" ? originalVal : JSON.stringify(originalVal);
      if (raw === originalStr) continue;

      if (typeof originalVal === "number") {
        const parsedNum = Number(raw);
        paramUpdates[key] = Number.isFinite(parsedNum) ? parsedNum : originalVal;
      } else if (typeof originalVal === "boolean") {
        paramUpdates[key] = raw.trim().toLowerCase() === "true";
      } else if (Array.isArray(originalVal) || (originalVal && typeof originalVal === "object")) {
        try {
          paramUpdates[key] = JSON.parse(raw) as TemplateParamValue;
        } catch {
          paramUpdates[key] = raw;
        }
      } else if (originalVal === null && raw.trim() === "null") {
        paramUpdates[key] = null;
      } else {
        paramUpdates[key] = raw;
      }
    }

    const nextTags = tagsText
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    const tagsChanged = nextTags.join(",") !== item.tags.join(",");
    const moodChanged =
      mood.energy !== item.mood.energy ||
      mood.valence !== item.mood.valence ||
      mood.tension !== item.mood.tension ||
      mood.warmth !== item.mood.warmth ||
      mood.polish !== item.mood.polish;

    const updated = applyManualTemplateEdit(item, {
      name: name !== item.name ? name : undefined,
      defaultDurationMs: durationMs !== item.defaultDurationMs ? durationMs : undefined,
      tags: tagsChanged ? nextTags : undefined,
      mood: moodChanged ? mood : undefined,
      paramUpdates: Object.keys(paramUpdates).length > 0 ? paramUpdates : undefined,
    });

    onSave(updated);
    onClose();
  };

  const renderLockMeta = (field: string) => {
    const locked = isLocked(field);
    const source = getSource(field);
    return (
      <span className="inline-flex items-center gap-1.5 text-[11px] font-mono">
        <span className={source === "user" ? "text-[#E5A93C]" : "text-[#6C7684]"}>
          {source}
        </span>
        {locked && (
          <button
            type="button"
            onClick={() => handleUnlock(field)}
            title={`Unlock ${field}`}
            aria-label={`Unlock field ${field}`}
            className="inline-flex items-center gap-0.5 text-[#E5A93C] hover:text-[#F0B84E]"
          >
            <Lock className="h-3 w-3" aria-hidden="true" />
            <span>unlock</span>
          </button>
        )}
      </span>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="editor-modal-title"
    >
      <div className="flex max-h-[88vh] w-full max-w-2xl flex-col rounded-lg border border-[#242B35] bg-[#12161B]">
        <div className="flex items-center justify-between border-b border-[#242B35] px-6 py-4">
          <div>
            <h2 id="editor-modal-title" className="text-base font-semibold text-[#EEF1F5]">
              Edit Template
            </h2>
            <p className="mt-0.5 text-xs text-[#9AA4B2]">
              {getCategoryLabel(item.category)} · {item.origin} · Any edit locks the field as{" "}
              <span className="font-mono text-[#E5A93C]">user</span>
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowRawJson((v) => !v)}
              className="rounded border border-[#2A3340] px-2.5 py-1 text-xs font-medium text-[#9AA4B2] hover:bg-[#181D24] hover:text-[#EEF1F5]"
            >
              {showRawJson ? "Form view" : "JSON"}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close editor"
              className="rounded p-1.5 text-[#9AA4B2] hover:bg-[#181D24] hover:text-[#EEF1F5]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {showRawJson ? (
          <div className="overflow-auto p-6">
            <pre className="rounded-md border border-[#242B35] bg-[#0B0D10] p-4 font-mono text-xs leading-relaxed text-[#CBD5E1]">
              {JSON.stringify(item, null, 2)}
            </pre>
          </div>
        ) : (
          <form onSubmit={handleSave} className="flex flex-1 flex-col overflow-hidden">
            <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
              {/* Name & Duration */}
              <div className="grid gap-4 sm:grid-cols-[1fr_140px]">
                <div>
                  <div className="flex items-center justify-between">
                    <label htmlFor="edit-tpl-name" className="text-xs font-medium text-[#9AA4B2]">
                      Name
                    </label>
                    {renderLockMeta("name")}
                  </div>
                  <input
                    id="edit-tpl-name"
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="mt-1.5 w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-2 text-sm text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between">
                    <label htmlFor="edit-tpl-duration" className="text-xs font-medium text-[#9AA4B2]">
                      Duration (ms)
                    </label>
                    {renderLockMeta("defaultDurationMs")}
                  </div>
                  <input
                    id="edit-tpl-duration"
                    type="number"
                    min={100}
                    step={50}
                    value={durationMs}
                    onChange={(e) => setDurationMs(Number(e.target.value))}
                    className="mt-1.5 w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-2 font-mono text-sm text-[#EEF1F5] tabular-nums focus:border-[#E5A93C] focus:outline-none"
                  />
                </div>
              </div>

              {/* Tags */}
              <div>
                <div className="flex items-center justify-between">
                  <label htmlFor="edit-tpl-tags" className="text-xs font-medium text-[#9AA4B2]">
                    Tags (comma-separated)
                  </label>
                  {renderLockMeta("tags")}
                </div>
                <input
                  id="edit-tpl-tags"
                  type="text"
                  value={tagsText}
                  onChange={(e) => setTagsText(e.target.value)}
                  className="mt-1.5 w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-2 text-sm text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none"
                />
              </div>

              {/* Mood vector */}
              <div className="space-y-2 border-t border-[#242B35] pt-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-[#9AA4B2]">Mood Vector</span>
                  {renderLockMeta("mood")}
                </div>
                {(["energy", "valence", "tension", "warmth", "polish"] as Array<keyof MoodVector>).map(
                  (dim) => (
                    <div key={dim} className="grid grid-cols-[72px_1fr_40px] items-center gap-3 text-xs">
                      <span className="capitalize text-[#9AA4B2]">{dim}</span>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={mood[dim]}
                        onChange={(e) =>
                          setMood((prev) => ({ ...prev, [dim]: Number(e.target.value) }))
                        }
                        aria-label={`Mood ${dim}`}
                        className="accent-[#E5A93C]"
                      />
                      <span className="text-right font-mono text-[#EEF1F5] tabular-nums">
                        {mood[dim].toFixed(2)}
                      </span>
                    </div>
                  )
                )}
              </div>

              {/* Parameters */}
              <div className="space-y-3 border-t border-[#242B35] pt-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-[#9AA4B2]">Template Parameters</span>
                  <span className="inline-flex items-center gap-1 text-[11px] text-[#6C7684]">
                    <Unlock className="h-3 w-3" aria-hidden="true" />
                    {item.lockedFields.length} locked field(s)
                  </span>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  {Object.keys(item.params).map((key) => (
                    <div key={key}>
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor={`param-${key}`}
                          className="truncate font-mono text-[11px] text-[#9AA4B2]"
                        >
                          {key}
                        </label>
                        {renderLockMeta(key)}
                      </div>
                      <input
                        id={`param-${key}`}
                        type="text"
                        value={paramDrafts[key] ?? ""}
                        onChange={(e) =>
                          setParamDrafts((prev) => ({ ...prev, [key]: e.target.value }))
                        }
                        className="mt-1 w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-2.5 py-1.5 font-mono text-xs text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none"
                      />
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 border-t border-[#242B35] px-6 py-4">
              <button
                type="button"
                onClick={onClose}
                className="rounded-md border border-[#2A3340] px-4 py-2 text-sm text-[#9AA4B2] transition-colors hover:bg-[#181D24] hover:text-[#EEF1F5]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-md bg-[#E5A93C] px-4 py-2 text-sm font-semibold text-[#0B0D10] transition-colors hover:bg-[#F0B84E]"
              >
                Save &amp; lock changes
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
