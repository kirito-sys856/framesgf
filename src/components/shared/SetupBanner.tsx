import { KeyRound, X } from "lucide-react";

interface SetupBannerProps {
  onDismiss: () => void;
}

export function SetupBanner({ onDismiss }: SetupBannerProps) {
  return (
    <div
      role="status"
      className="border-b border-[#3A2E1A] bg-[#19150E] px-4 py-3 sm:px-6"
    >
      <div className="mx-auto flex max-w-[1440px] items-start justify-between gap-4 sm:items-center">
        <div className="flex items-start gap-3 sm:items-center">
          <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-[#E5A93C] sm:mt-0" aria-hidden="true" />
          <p className="text-sm leading-relaxed text-[#E7DEC8]">
            <span className="font-semibold text-[#F5E6C4]">Gemini API key not configured.</span>{" "}
            Local metadata, scene-cut detection, palette extraction, and the Template Vault work right now.
            To run video analysis, add <span className="font-mono text-xs text-[#F5D28B]">GEMINI_API_KEY</span>{" "}
            in <span className="font-medium text-[#F5E6C4]">Settings &gt; Secrets</span> and reload.
          </p>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss API key setup banner"
          className="shrink-0 rounded-md p-1.5 text-[#9AA4B2] transition-colors hover:bg-[#242B35] hover:text-[#EEF1F5]"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
