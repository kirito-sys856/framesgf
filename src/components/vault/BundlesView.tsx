import { useState } from "react";
import { Check, Edit3, Trash2, X } from "lucide-react";
import type { PairedBundle, TemplateItem } from "../../schemas/template.ts";

interface BundlesViewProps {
  bundles: PairedBundle[];
  templates: TemplateItem[];
  onRenameBundle: (id: string, nextName: string) => void;
  onDeleteBundle: (id: string) => void;
  onOpenVault: () => void;
}

export function BundlesView({
  bundles,
  templates,
  onRenameBundle,
  onDeleteBundle,
  onOpenVault,
}: BundlesViewProps) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState("");

  const templateMap = new Map(templates.map((t) => [t.id, t]));

  const commitRename = (id: string) => {
    const trimmed = nameDraft.trim();
    if (trimmed) {
      onRenameBundle(id, trimmed);
    }
    setRenamingId(null);
  };

  const countSlots = (bundle: PairedBundle) =>
    (bundle.slots.layoutId ? 1 : 0) +
    (bundle.slots.typographyId ? 1 : 0) +
    (bundle.slots.filterId ? 1 : 0) +
    (bundle.slots.atmosphereId ? 1 : 0) +
    bundle.slots.transitionIds.length +
    bundle.slots.motionIds.length +
    bundle.slots.sfxIds.length;

  return (
    <div className="space-y-6">
      <div className="border-b border-[#242B35] pb-5">
        <h1 className="text-3xl font-semibold tracking-tight text-[#EEF1F5]">Mood-Paired Bundles</h1>
        <p className="mt-1.5 text-sm text-[#9AA4B2]">
          Compatibility scores are computed deterministically from mood distance, pacing variance, palette cohesion, and slot coverage.
        </p>
      </div>

      {bundles.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-[#2A3340] bg-[#12161B] px-6 py-16 text-center">
          <h2 className="text-base font-semibold text-[#EEF1F5]">No bundles paired yet</h2>
          <p className="mt-1.5 max-w-md text-sm text-[#9AA4B2]">
            Analyze a clip to auto-create a paired bundle, or select 2 or more templates inside the Vault to pair them manually.
          </p>
          <button
            type="button"
            onClick={onOpenVault}
            className="mt-6 rounded-md bg-[#E5A93C] px-4 py-2 text-sm font-semibold text-[#0B0D10] hover:bg-[#F0B84E]"
          >
            Go to Vault
          </button>
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-2">
          {bundles.map((bundle) => {
            const linkedIds = [
              bundle.slots.typographyId,
              bundle.slots.filterId,
              bundle.slots.layoutId,
              bundle.slots.atmosphereId,
              ...bundle.slots.transitionIds,
              ...bundle.slots.motionIds,
              ...bundle.slots.sfxIds,
            ].filter((id): id is string => Boolean(id));

            return (
              <article
                key={bundle.id}
                className="flex flex-col justify-between rounded-lg border border-[#242B35] bg-[#12161B] p-6"
              >
                <div>
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      {renamingId === bundle.id ? (
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            value={nameDraft}
                            onChange={(e) => setNameDraft(e.target.value)}
                            aria-label="Rename bundle"
                            onKeyDown={(e) => {
                              if (e.key === "Enter") commitRename(bundle.id);
                              if (e.key === "Escape") setRenamingId(null);
                            }}
                            autoFocus
                            className="w-full rounded border border-[#E5A93C] bg-[#0B0D10] px-2.5 py-1 text-sm text-[#EEF1F5] focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => commitRename(bundle.id)}
                            aria-label="Save bundle name"
                            className="rounded p-1 text-[#34D399] hover:bg-[#1E252F]"
                          >
                            <Check className="h-4 w-4" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setRenamingId(null)}
                            aria-label="Cancel rename"
                            className="rounded p-1 text-[#9AA4B2] hover:bg-[#1E252F]"
                          >
                            <X className="h-4 w-4" aria-hidden="true" />
                          </button>
                        </div>
                      ) : (
                        <h2 className="truncate text-base font-semibold text-[#EEF1F5]">
                          {bundle.name}
                        </h2>
                      )}
                      <p className="mt-1 text-xs text-[#9AA4B2]">
                        {bundle.namingSource.replace("_", " ")} · {countSlots(bundle)} items ·{" "}
                        {bundle.moodTags.join(" · ")}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-mono text-2xl font-semibold text-[#E5A93C] tabular-nums">
                        {bundle.compatibilityScore}
                      </p>
                      <p className="text-[11px] text-[#6C7684]">match / 100</p>
                    </div>
                  </div>

                  {/* Pure-code breakdown */}
                  <dl className="mt-5 grid grid-cols-4 gap-3 border-t border-[#1E242D] pt-4 text-xs">
                    <div>
                      <dt className="text-[#6C7684]">Mood</dt>
                      <dd className="mt-0.5 font-mono text-[#EEF1F5] tabular-nums">
                        {bundle.scoreBreakdown.moodHarmony}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[#6C7684]">Pacing</dt>
                      <dd className="mt-0.5 font-mono text-[#EEF1F5] tabular-nums">
                        {bundle.scoreBreakdown.pacingAlignment}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[#6C7684]">Palette</dt>
                      <dd className="mt-0.5 font-mono text-[#EEF1F5] tabular-nums">
                        {bundle.scoreBreakdown.paletteCohesion}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[#6C7684]">Coverage</dt>
                      <dd className="mt-0.5 font-mono text-[#EEF1F5] tabular-nums">
                        {bundle.scoreBreakdown.coverageScore}
                      </dd>
                    </div>
                  </dl>

                  {/* Included template names */}
                  <ul className="mt-4 divide-y divide-[#1A2029] text-xs">
                    {linkedIds.slice(0, 6).map((tid) => {
                      const tpl = templateMap.get(tid);
                      return (
                        <li key={tid} className="flex items-center justify-between py-1.5 text-[#CBD5E1]">
                          <span className="truncate">{tpl ? tpl.name : tid}</span>
                          <span className="ml-2 shrink-0 text-[#6C7684]">
                            {tpl ? tpl.category : "missing"}
                          </span>
                        </li>
                      );
                    })}
                    {linkedIds.length > 6 && (
                      <li className="pt-1.5 text-[#6C7684]">+{linkedIds.length - 6} more items</li>
                    )}
                  </ul>
                </div>

                <div className="mt-5 flex items-center justify-end gap-2 border-t border-[#1E242D] pt-3">
                  <button
                    type="button"
                    onClick={() => {
                      setRenamingId(bundle.id);
                      setNameDraft(bundle.name);
                    }}
                    aria-label={`Rename ${bundle.name}`}
                    className="inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs text-[#CBD5E1] hover:bg-[#1E252F] hover:text-[#EEF1F5]"
                  >
                    <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                    Rename
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteBundle(bundle.id)}
                    aria-label={`Delete ${bundle.name}`}
                    className="rounded p-1.5 text-[#6C7684] hover:bg-[#2A1919] hover:text-[#F87171]"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
