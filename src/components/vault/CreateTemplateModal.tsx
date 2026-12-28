import { useState } from "react";
import { X } from "lucide-react";
import type { TemplateCategory, TemplateItem } from "../../schemas/template.ts";
import { deriveMoodTags, normalizeMoodVector } from "../../core/mood.ts";
import { getCategoryLabel } from "../../core/templateExtractor.ts";

interface CreateTemplateModalProps {
  onClose: () => void;
  onCreate: (item: TemplateItem) => void;
}

const CATEGORIES: TemplateCategory[] = [
  "typography",
  "transition",
  "filter",
  "motion",
  "layout",
  "sfx_cue",
  "atmosphere",
];

export function CreateTemplateModal({ onClose, onCreate }: CreateTemplateModalProps) {
  const [name, setName] = useState("");
  const [category, setCategory] = useState<TemplateCategory>("typography");
  const [durationMs, setDurationMs] = useState(1200);
  const [primaryHex, setPrimaryHex] = useState("#E5A93C");
  const [energy, setEnergy] = useState(0.6);
  const [valence, setValence] = useState(0.5);
  const [tension, setTension] = useState(0.4);
  const [warmth, setWarmth] = useState(0.6);
  const [polish, setPolish] = useState(0.75);
  const [tagsText, setTagsText] = useState("editorial, crisp");
  const [validationError, setValidationError] = useState<string | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setValidationError("Template name is required.");
      return;
    }
    const now = new Date().toISOString();
    const mood = normalizeMoodVector({ energy, valence, tension, warmth, polish });
    const moodTags = deriveMoodTags(mood);
    const customTags = tagsText
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);

    const manualSuffix =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID().slice(0, 12)
        : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

    const item: TemplateItem = {
      id: `tpl_man_${manualSuffix}`,
      schemaVersion: "2.0.0",
      name: name.trim(),
      category,
      origin: "manual",
      mood,
      moodTags,
      tags: Array.from(new Set([...moodTags, ...customTags])),
      paletteHex: [primaryHex.toUpperCase(), "#12161B", "#EEF1F5"],
      defaultDurationMs: Math.max(100, Math.round(durationMs)),
      lockedFields: ["name", "defaultDurationMs", "mood", "tags"],
      fieldSource: {
        name: "user",
        defaultDurationMs: "user",
        mood: "user",
        tags: "user",
        primaryHex: "user",
      },
      params: {
        primaryHex: primaryHex.toUpperCase(),
        note: "Authored manually in Vault",
      },
      previewHint: {
        aspectRatio: "9:16",
      },
      usageCount: 0,
      createdAt: now,
      updatedAt: now,
    };

    onCreate(item);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-template-title"
    >
      <div className="w-full max-w-lg rounded-lg border border-[#242B35] bg-[#12161B] p-6">
        <div className="flex items-center justify-between border-b border-[#242B35] pb-4">
          <h2 id="create-template-title" className="text-base font-semibold text-[#EEF1F5]">
            New Manual Template
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded p-1 text-[#9AA4B2] hover:bg-[#181D24] hover:text-[#EEF1F5]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label htmlFor="new-tpl-name" className="block text-xs font-medium text-[#9AA4B2]">
              Template Name
            </label>
            <input
              id="new-tpl-name"
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setValidationError(null);
              }}
              placeholder="e.g., Punchy Sans Headline"
              className="mt-1.5 w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-2 text-sm text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none"
            />
            {validationError && (
              <p className="mt-1 text-xs text-[#F87171]">{validationError}</p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="new-tpl-category" className="block text-xs font-medium text-[#9AA4B2]">
                Category
              </label>
              <select
                id="new-tpl-category"
                value={category}
                onChange={(e) => setCategory(e.target.value as TemplateCategory)}
                className="mt-1.5 w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-2 text-sm text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none"
              >
                {CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {getCategoryLabel(cat)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="new-tpl-duration" className="block text-xs font-medium text-[#9AA4B2]">
                Duration (ms)
              </label>
              <input
                id="new-tpl-duration"
                type="number"
                min={100}
                step={50}
                value={durationMs}
                onChange={(e) => setDurationMs(Number(e.target.value))}
                className="mt-1.5 w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-2 font-mono text-sm text-[#EEF1F5] tabular-nums focus:border-[#E5A93C] focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-[120px_1fr] gap-4">
            <div>
              <label htmlFor="new-tpl-hex" className="block text-xs font-medium text-[#9AA4B2]">
                Accent Color
              </label>
              <div className="mt-1.5 flex items-center gap-2">
                <input
                  id="new-tpl-hex"
                  type="color"
                  value={primaryHex}
                  onChange={(e) => setPrimaryHex(e.target.value)}
                  className="h-9 w-10 cursor-pointer rounded border border-[#2A3340] bg-[#0B0D10]"
                />
                <span className="font-mono text-xs text-[#9AA4B2]">{primaryHex.toUpperCase()}</span>
              </div>
            </div>
            <div>
              <label htmlFor="new-tpl-tags" className="block text-xs font-medium text-[#9AA4B2]">
                Tags (comma-separated)
              </label>
              <input
                id="new-tpl-tags"
                type="text"
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                className="mt-1.5 w-full rounded-md border border-[#2A3340] bg-[#0B0D10] px-3 py-2 text-sm text-[#EEF1F5] focus:border-[#E5A93C] focus:outline-none"
              />
            </div>
          </div>

          <div className="space-y-2 border-t border-[#242B35] pt-4">
            <p className="text-xs font-medium text-[#9AA4B2]">Mood Profile</p>
            {(
              [
                ["Energy", energy, setEnergy],
                ["Valence", valence, setValence],
                ["Tension", tension, setTension],
                ["Warmth", warmth, setWarmth],
                ["Polish", polish, setPolish],
              ] as Array<[string, number, (v: number) => void]>
            ).map(([label, val, setter]) => (
              <div key={label} className="grid grid-cols-[72px_1fr_36px] items-center gap-3 text-xs">
                <span className="text-[#9AA4B2]">{label}</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={val}
                  onChange={(e) => setter(Number(e.target.value))}
                  aria-label={label}
                  className="accent-[#E5A93C]"
                />
                <span className="text-right font-mono text-[#EEF1F5] tabular-nums">
                  {val.toFixed(2)}
                </span>
              </div>
            ))}
          </div>

          <div className="flex justify-end gap-3 border-t border-[#242B35] pt-4">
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
              Save to Vault
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
