import { useState } from "react";
import type { PairedBundle, TemplateItem } from "../../schemas/template.ts";
import type { VideoAnalysis } from "../../schemas/videoAnalysis.ts";
import type { EditingSkillCard, SwipeEntry } from "../../schemas/growth.ts";
import type { VoiceProfile } from "../../core/voiceHumanizer.ts";
import { HookLibraryPanel } from "./HookLibraryPanel.tsx";
import { CaptionLinterPanel } from "./CaptionLinterPanel.tsx";
import { SwipeFilePanel } from "./SwipeFilePanel.tsx";
import { ReelPackPanel } from "./ReelPackPanel.tsx";
import { SkillExtractorPanel } from "./SkillExtractorPanel.tsx";

type DeskSection = "reel-pack" | "hooks" | "linter" | "swipe" | "skills";

interface UploadDeskViewProps {
  geminiConfigured: boolean;
  bundles: PairedBundle[];
  analyses: VideoAnalysis[];
  templates: TemplateItem[];
  editingSkills: EditingSkillCard[];
  swipeEntries: SwipeEntry[];
  voiceProfile?: VoiceProfile;
  onChangeVoiceProfile?: (next: VoiceProfile) => void;
  onAddSkill: (skill: EditingSkillCard) => void;
  onDeleteSkill: (id: string) => void;
  onAddSwipe: (entry: SwipeEntry) => void;
  onDeleteSwipe: (id: string) => void;
}

const SECTIONS: Array<[DeskSection, string]> = [
  ["reel-pack", "Reel Pack"],
  ["hooks", "Hook Library (26)"],
  ["linter", "Caption Linter"],
  ["swipe", "Swipe File"],
  ["skills", "YT → Skill"],
];

export function UploadDeskView({
  geminiConfigured,
  bundles,
  analyses,
  templates,
  editingSkills,
  swipeEntries,
  voiceProfile,
  onChangeVoiceProfile,
  onAddSkill,
  onDeleteSkill,
  onAddSwipe,
  onDeleteSwipe,
}: UploadDeskViewProps) {
  const [section, setSection] = useState<DeskSection>("reel-pack");
  const [lockedFormulaId, setLockedFormulaId] = useState<string | null>(null);
  const [captionDraft, setCaptionDraft] = useState("");

  const handleToggleLock = (id: string) => {
    setLockedFormulaId((prev) => (prev === id ? null : id));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-[#242B35] pb-5 md:flex-row md:items-end">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-[#EEF1F5]">Upload Desk</h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[#9AA4B2]">
            Zero-touch packaging for manual Instagram and YouTube uploads — no logins, no OAuth, no scraping. Pure-code tools run instantly; Gemini runs only when you click Generate or Convert.
          </p>
        </div>
        <div className="shrink-0 text-xs text-[#6C7684] tabular-nums">
          {editingSkills.length} skill{editingSkills.length === 1 ? "" : "s"} · {swipeEntries.length} swipe card{swipeEntries.length === 1 ? "" : "s"}
        </div>
      </div>

      {/* Sub-navigation */}
      <div
        role="tablist"
        aria-label="Upload Desk tools"
        className="flex flex-wrap items-center gap-2 border-b border-[#242B35] pb-4"
      >
        {SECTIONS.map(([id, label]) => {
          const active = section === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSection(id)}
              className={`rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                active
                  ? "border-[#E5A93C] bg-[#1C180F] text-[#F5D28B]"
                  : "border-[#242B35] bg-[#12161B] text-[#9AA4B2] hover:border-[#3A4352] hover:text-[#EEF1F5]"
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>

      {section === "reel-pack" && (
        <ReelPackPanel
          geminiConfigured={geminiConfigured}
          bundles={bundles}
          analyses={analyses}
          templates={templates}
          lockedFormulaId={lockedFormulaId}
          onClearLockedFormula={() => setLockedFormulaId(null)}
          onOpenHookLibrary={() => setSection("hooks")}
          onSendToLinter={(text) => {
            setCaptionDraft(text);
            setSection("linter");
          }}
        />
      )}

      {section === "hooks" && (
        <HookLibraryPanel lockedFormulaId={lockedFormulaId} onToggleLock={handleToggleLock} />
      )}

      {section === "linter" && (
        <CaptionLinterPanel
          value={captionDraft}
          onChange={setCaptionDraft}
          voiceProfile={voiceProfile}
          onChangeVoiceProfile={onChangeVoiceProfile}
        />
      )}

      {section === "swipe" && (
        <SwipeFilePanel
          entries={swipeEntries}
          onAddEntry={onAddSwipe}
          onDeleteEntry={onDeleteSwipe}
        />
      )}

      {section === "skills" && (
        <SkillExtractorPanel
          geminiConfigured={geminiConfigured}
          skills={editingSkills}
          onAddSkill={onAddSkill}
          onDeleteSkill={onDeleteSkill}
        />
      )}
    </div>
  );
}
