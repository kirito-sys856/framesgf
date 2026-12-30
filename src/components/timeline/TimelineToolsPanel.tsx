import { useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileText,
  Scissors,
  TrendingDown,
  Upload,
} from "lucide-react";
import type { SessionRawMediaItem, TimelinePatch, TimelineState } from "../../schemas/timeline.ts";
import { MOTION_EASING_PRESETS, runTimelineQc } from "../../core/timelineQc.ts";
import {
  buildSimultaneousRipplePatch,
  detectEdlCuts,
  type EdlAnalysisResult,
} from "../../core/transcriptEdl.ts";
import { parseRetentionCsv, type RetentionCsvResult } from "../../core/retentionCsv.ts";

type ToolTab = "qc" | "edl" | "retention";

interface TimelineToolsPanelProps {
  timeline: TimelineState;
  rawMediaRegistry?: Record<string, SessionRawMediaItem>;
  onJumpToTime: (startMs: number, clipId?: string | null) => void;
  onApplyPatch: (
    patch: TimelinePatch,
    options?: { approvalGranted?: boolean; allowLockedOverride?: boolean }
  ) => { ok: boolean; error?: string };
  onRetentionResult?: (result: RetentionCsvResult | null) => void;
  retentionResult: RetentionCsvResult | null;
}

function formatSec(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(2)}s`;
}

function EasingSpark({ presetId }: { presetId: (typeof MOTION_EASING_PRESETS)[number]["id"] }) {
  const preset = MOTION_EASING_PRESETS.find((p) => p.id === presetId) ?? MOTION_EASING_PRESETS[0];
  const points: string[] = [];
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    const y = preset.evaluate(t);
    const xPx = 4 + t * 44;
    const yPx = 22 - y * 16;
    points.push(`${xPx.toFixed(1)},${yPx.toFixed(1)}`);
  }
  return (
    <svg viewBox="0 0 52 28" className="h-6 w-12 shrink-0" aria-hidden="true">
      <line x1="4" y1="22" x2="48" y2="22" stroke="#242B35" strokeWidth="1" />
      <line x1="4" y1="6" x2="4" y2="22" stroke="#242B35" strokeWidth="1" />
      <polyline
        fill="none"
        stroke="#E5A93C"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={points.join(" ")}
      />
    </svg>
  );
}

function RetentionSparkline({
  result,
  onJump,
}: {
  result: Extract<RetentionCsvResult, { ok: true }>;
  onJump: (ms: number) => void;
}) {
  const width = 260;
  const height = 82;
  const padX = 6;
  const padY = 8;
  const maxRet = Math.max(100, ...result.points.map((p) => p.retentionPct));
  const dur = Math.max(1, result.mappedToDurationMs);

  const path = result.points
    .map((p, idx) => {
      const x = padX + Math.min(1, p.timeMs / dur) * (width - padX * 2);
      const y = height - padY - (p.retentionPct / maxRet) * (height - padY * 2);
      return `${idx === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  return (
    <div className="rounded border border-[#242B35] bg-[#0B0D10] p-2">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-20" role="img" aria-label="Audience retention curve">
        <line x1={padX} y1={height - padY} x2={width - padX} y2={height - padY} stroke="#242B35" strokeWidth="1" />
        <line x1={padX} y1={padY + (height - padY * 2) * 0.5} x2={width - padX} y2={padY + (height - padY * 2) * 0.5} stroke="#1B222C" strokeDasharray="3 3" strokeWidth="1" />
        <path d={path} fill="none" stroke="#34D399" strokeWidth="1.75" strokeLinejoin="round" strokeLinecap="round" />
        {result.dropOffs.map((drop) => {
          const x = padX + Math.min(1, drop.startMs / dur) * (width - padX * 2);
          const y = height - padY - (drop.fromRetentionPct / maxRet) * (height - padY * 2);
          return (
            <circle
              key={drop.id}
              cx={x}
              cy={y}
              r="3.2"
              fill="#F87171"
              className="cursor-pointer"
              onClick={() => onJump(drop.startMs)}
            >
              <title>{drop.label}</title>
            </circle>
          );
        })}
      </svg>
    </div>
  );
}

export function TimelineToolsPanel({
  timeline,
  rawMediaRegistry,
  onJumpToTime,
  onApplyPatch,
  onRetentionResult,
  retentionResult,
}: TimelineToolsPanelProps) {
  const [tab, setTab] = useState<ToolTab>("qc");

  // Phase D: Transcript EDL state
  const [transcriptRaw, setTranscriptRaw] = useState("");
  const [selectedCutIds, setSelectedCutIds] = useState<Set<string>>(new Set());
  const [edlBanner, setEdlBanner] = useState<{ kind: "ok" | "warn" | "error"; text: string } | null>(null);
  const srtInputRef = useRef<HTMLInputElement | null>(null);

  // Phase D: Retention CSV state
  const [csvRaw, setCsvRaw] = useState("");
  const csvInputRef = useRef<HTMLInputElement | null>(null);

  // Phase C: Media-aware QC analysis
  const qc = useMemo(() => runTimelineQc(timeline, rawMediaRegistry), [timeline, rawMediaRegistry]);

  // Phase D: Parsed EDL analysis
  const edlAnalysis: EdlAnalysisResult | null = useMemo(() => {
    if (!transcriptRaw.trim()) return null;
    return detectEdlCuts(transcriptRaw);
  }, [transcriptRaw]);

  const highConfCuts = useMemo(
    () => (edlAnalysis ? edlAnalysis.cuts.filter((c) => c.autoSelectable) : []),
    [edlAnalysis]
  );

  const lowConfFlags = useMemo(
    () => (edlAnalysis ? edlAnalysis.cuts.filter((c) => !c.autoSelectable) : []),
    [edlAnalysis]
  );

  const activeSelectedHighConf = useMemo(
    () => highConfCuts.filter((c) => selectedCutIds.has(c.id)),
    [highConfCuts, selectedCutIds]
  );

  const loadTranscriptText = (text: string) => {
    setTranscriptRaw(text);
    setEdlBanner(null);
    const parsed = detectEdlCuts(text);
    // Auto-select ONLY high-confidence inter-cue gaps; low-confidence padded cues are never auto-selected.
    setSelectedCutIds(new Set(parsed.cuts.filter((c) => c.autoSelectable).map((c) => c.id)));
  };

  const handleToggleCut = (id: string) => {
    setSelectedCutIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleApplyRipple = () => {
    if (activeSelectedHighConf.length === 0) return;
    const ripple = buildSimultaneousRipplePatch(timeline, activeSelectedHighConf);
    if (!ripple) {
      setEdlBanner({ kind: "error", text: "No valid cut ranges inside timeline bounds." });
      return;
    }
    const res = onApplyPatch(ripple.patch, { approvalGranted: true });
    if (!res.ok) {
      setEdlBanner({ kind: "error", text: res.error ?? "Failed to apply ripple cut." });
      return;
    }
    setSelectedCutIds(new Set());
    if (ripple.overhangWarning) {
      setEdlBanner({
        kind: "warn",
        text: `Cut -${(ripple.removedMs / 1000).toFixed(2)}s across unlocked tracks (Undo available). ${ripple.overhangWarning}`,
      });
    } else {
      setEdlBanner({
        kind: "ok",
        text: `Rippled -${(ripple.removedMs / 1000).toFixed(2)}s across all unlocked tracks (${ripple.affectedClipCount} clip${ripple.affectedClipCount === 1 ? "" : "s"} adjusted). Undo available.`,
      });
    }
  };

  const handleParseCsv = (text: string) => {
    setCsvRaw(text);
    if (!text.trim()) {
      onRetentionResult?.(null);
      return;
    }
    onRetentionResult?.(parseRetentionCsv(text, timeline.durationMs));
  };

  return (
    <div className="space-y-3 rounded-lg border border-[#242B35] bg-[#12161B] p-3.5 text-xs">
      {/* Sub-navigation */}
      <div className="grid grid-cols-3 gap-1 rounded-md border border-[#1E242D] bg-[#0B0D10] p-0.5">
        <button
          type="button"
          onClick={() => setTab("qc")}
          className={`inline-flex items-center justify-center gap-1 rounded px-2 py-1 text-[10px] font-medium transition-colors ${
            tab === "qc" ? "bg-[#222934] text-[#EEF1F5]" : "text-[#9AA4B2] hover:text-[#EEF1F5]"
          }`}
        >
          <Activity className="h-3 w-3" aria-hidden="true" />
          QC ({qc.summary.total})
        </button>
        <button
          type="button"
          onClick={() => setTab("edl")}
          className={`inline-flex items-center justify-center gap-1 rounded px-2 py-1 text-[10px] font-medium transition-colors ${
            tab === "edl" ? "bg-[#222934] text-[#EEF1F5]" : "text-[#9AA4B2] hover:text-[#EEF1F5]"
          }`}
        >
          <Scissors className="h-3 w-3" aria-hidden="true" />
          EDL
        </button>
        <button
          type="button"
          onClick={() => setTab("retention")}
          className={`inline-flex items-center justify-center gap-1 rounded px-2 py-1 text-[10px] font-medium transition-colors ${
            tab === "retention" ? "bg-[#222934] text-[#EEF1F5]" : "text-[#9AA4B2] hover:text-[#EEF1F5]"
          }`}
        >
          <TrendingDown className="h-3 w-3" aria-hidden="true" />
          CSV
        </button>
      </div>

      {/* PHASE C: Anti-Static Timeline QC */}
      {tab === "qc" && (
        <div className="space-y-3">
          <div className="flex items-center justify-between text-[10px] text-[#7A8494]">
            <span>Holds: 4.5s image/text · 9.0s video</span>
            <span className="font-mono tabular-nums">
              {qc.summary.staticHolds}H · {qc.summary.varietyWarnings}V · {qc.summary.visualGaps}G
            </span>
          </div>

          {qc.issues.length === 0 ? (
            <div className="flex items-center gap-2 rounded-md border border-[#1E3B30] bg-[#101C18] p-2.5 text-[11px] text-[#6EE7B7]">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Clean pacing — no static holds, repeats, or gaps flagged.</span>
            </div>
          ) : (
            <ul className="max-h-56 space-y-1.5 overflow-y-auto pr-0.5">
              {qc.issues.map((issue) => (
                <li key={issue.id}>
                  <button
                    type="button"
                    onClick={() => onJumpToTime(issue.startMs, issue.clipId)}
                    className={`w-full rounded-md border p-2 text-left transition-colors ${
                      issue.severity === "warn"
                        ? "border-[#4B381B] bg-[#1A150D] hover:border-[#E5A93C]"
                        : "border-[#242B35] bg-[#0E1217] hover:border-[#3A4352]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex min-w-0 items-center gap-1 font-medium text-[#EEF1F5]">
                        {issue.severity === "warn" ? (
                          <AlertTriangle className="h-3 w-3 shrink-0 text-[#E5A93C]" aria-hidden="true" />
                        ) : (
                          <Clock className="h-3 w-3 shrink-0 text-[#9AA4B2]" aria-hidden="true" />
                        )}
                        <span className="truncate">{issue.label}</span>
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-[#E5A93C] tabular-nums">
                        {formatSec(issue.startMs)}
                      </span>
                    </div>
                    <p className="mt-1 text-[10px] leading-snug text-[#9AA4B2]">{issue.detail}</p>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {/* Motion Easing Curve Reference */}
          <div className="space-y-1.5 border-t border-[#1E242D] pt-2.5">
            <p className="text-[10px] font-medium uppercase tracking-wider text-[#6C7684]">
              Motion Easing Reference
            </p>
            <div className="space-y-1">
              {MOTION_EASING_PRESETS.map((preset) => (
                <div
                  key={preset.id}
                  className="flex items-center gap-2 rounded border border-[#1E242D] bg-[#0B0D10] px-2 py-1"
                >
                  <EasingSpark presetId={preset.id} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[10px] font-medium text-[#CBD5E1]">{preset.label}</p>
                    <p className="truncate text-[9px] text-[#6C7684]">{preset.useCase}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* PHASE D: Auto-Caption-Aware Transcript-to-EDL */}
      {tab === "edl" && (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-[#CBD5E1]">Transcript (.srt / .vtt)</span>
            <input
              ref={srtInputRef}
              type="file"
              accept=".srt,.vtt,.txt"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                void file.text().then(loadTranscriptText);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              onClick={() => srtInputRef.current?.click()}
              className="inline-flex items-center gap-1 rounded border border-[#2A3340] bg-[#0B0D10] px-2 py-1 text-[10px] text-[#CBD5E1] hover:border-[#E5A93C]"
            >
              <Upload className="h-3 w-3" aria-hidden="true" />
              Load File
            </button>
          </div>

          <textarea
            value={transcriptRaw}
            onChange={(e) => loadTranscriptText(e.target.value)}
            rows={4}
            placeholder={"1\n00:00:00,000 --> 00:00:02,000\nPaste .srt or .vtt cues here…"}
            className="w-full rounded-md border border-[#2A3340] bg-[#0B0D10] p-2 font-mono text-[10px] text-[#EEF1F5] placeholder:text-[#6C7684] focus:border-[#E5A93C] focus:outline-none"
          />

          {edlBanner && (
            <div
              role="status"
              className={`rounded-md border p-2 text-[10px] leading-snug ${
                edlBanner.kind === "warn"
                  ? "border-[#5C3D18] bg-[#1D1610] text-[#FCD34D]"
                  : edlBanner.kind === "error"
                    ? "border-[#5B2929] bg-[#1E1212] text-[#FCA5A5]"
                    : "border-[#1E3B30] bg-[#101C18] text-[#6EE7B7]"
              }`}
            >
              {edlBanner.text}
            </div>
          )}

          {edlAnalysis && (
            <div className="space-y-2 border-t border-[#1E242D] pt-2">
              <div className="flex items-center justify-between text-[10px] text-[#9AA4B2] tabular-nums">
                <span>{edlAnalysis.stats.totalCues} cues parsed</span>
                <span>
                  {highConfCuts.length} gap{highConfCuts.length === 1 ? "" : "s"} · {lowConfFlags.length} review
                </span>
              </div>

              {highConfCuts.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-[10px] font-medium text-[#CBD5E1]">
                    Inter-Cue Dead Air (&ge; 0.7s · High Confidence)
                  </p>
                  <ul className="max-h-32 space-y-1 overflow-y-auto">
                    {highConfCuts.map((cut) => (
                      <li
                        key={cut.id}
                        className="flex items-center gap-2 rounded border border-[#242B35] bg-[#0B0D10] px-2 py-1 text-[10px]"
                      >
                        <input
                          type="checkbox"
                          checked={selectedCutIds.has(cut.id)}
                          onChange={() => handleToggleCut(cut.id)}
                          className="accent-[#E5A93C]"
                        />
                        <button
                          type="button"
                          onClick={() => onJumpToTime(cut.startMs)}
                          className="min-w-0 flex-1 text-left text-[#CBD5E1] hover:text-[#EEF1F5]"
                        >
                          <span className="font-mono text-[#E5A93C]">
                            {formatSec(cut.startMs)}–{formatSec(cut.endMs)}
                          </span>{" "}
                          <span className="text-[#9AA4B2]">({(cut.durationMs / 1000).toFixed(2)}s)</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                  <button
                    type="button"
                    disabled={activeSelectedHighConf.length === 0}
                    onClick={handleApplyRipple}
                    className="w-full rounded-md bg-[#E5A93C] px-3 py-1.5 text-[11px] font-semibold text-[#0B0D10] transition-colors hover:bg-[#F0B84E] disabled:opacity-40"
                  >
                    Ripple-Cut {activeSelectedHighConf.length} Selected (-
                    {(activeSelectedHighConf.reduce((s, c) => s + c.durationMs, 0) / 1000).toFixed(2)}s)
                  </button>
                </div>
              )}

              {lowConfFlags.length > 0 && (
                <div className="space-y-1.5 border-t border-[#1E242D] pt-2">
                  <p className="inline-flex items-center gap-1 text-[10px] font-medium text-[#FBBF24]">
                    <FileText className="h-3 w-3" aria-hidden="true" />
                    Padded Auto-Captions (Low Confidence · Manual Review)
                  </p>
                  <ul className="max-h-32 space-y-1 overflow-y-auto">
                    {lowConfFlags.map((flag) => (
                      <li key={flag.id}>
                        <button
                          type="button"
                          onClick={() => onJumpToTime(flag.startMs)}
                          className="w-full rounded border border-[#4B381B] bg-[#1A150D] p-1.5 text-left text-[10px] hover:border-[#E5A93C]"
                        >
                          <div className="flex items-center justify-between text-[#FCD34D]">
                            <span className="truncate font-medium">{flag.label}</span>
                            <span className="font-mono text-[9px]">{formatSec(flag.startMs)}</span>
                          </div>
                          <p className="mt-0.5 text-[9px] text-[#B8AA8F]">
                            {flag.detail}
                          </p>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {highConfCuts.length === 0 && lowConfFlags.length === 0 && (
                <p className="text-[10px] text-[#6EE7B7]">No silence gaps or padded cues detected.</p>
              )}
            </div>
          )}
        </div>
      )}

      {/* PHASE D: Resilient Retention CSV Reader */}
      {tab === "retention" && (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-[#CBD5E1]">YouTube Retention CSV</span>
            <input
              ref={csvInputRef}
              type="file"
              accept=".csv,text/csv"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                void file.text().then(handleParseCsv);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              onClick={() => csvInputRef.current?.click()}
              className="inline-flex items-center gap-1 rounded border border-[#2A3340] bg-[#0B0D10] px-2 py-1 text-[10px] text-[#CBD5E1] hover:border-[#E5A93C]"
            >
              <Upload className="h-3 w-3" aria-hidden="true" />
              Load CSV
            </button>
          </div>

          <textarea
            value={csvRaw}
            onChange={(e) => handleParseCsv(e.target.value)}
            rows={4}
            placeholder={"Video position (%),Absolute audience retention (%)\n0,100\n25,82\n50,61"}
            className="w-full rounded-md border border-[#2A3340] bg-[#0B0D10] p-2 font-mono text-[10px] text-[#EEF1F5] placeholder:text-[#6C7684] focus:border-[#E5A93C] focus:outline-none"
          />

          {retentionResult && !retentionResult.ok && (
            <div
              role="alert"
              className="rounded-md border border-[#5B2929] bg-[#1E1212] p-2 text-[10px] leading-snug text-[#FCA5A5]"
            >
              {retentionResult.error}
            </div>
          )}

          {retentionResult && retentionResult.ok && (
            <div className="space-y-2 border-t border-[#1E242D] pt-2">
              <div className="flex items-center justify-between text-[10px] text-[#9AA4B2] tabular-nums">
                <span>
                  {retentionResult.points.length} pts ({retentionResult.unit})
                </span>
                <span className="font-mono text-[#34D399]">
                  Avg {retentionResult.averageRetentionPct.toFixed(1)}%
                </span>
              </div>

              <RetentionSparkline
                result={retentionResult}
                onJump={(ms) => onJumpToTime(ms)}
              />

              <p className="text-[9px] text-[#6C7684]">
                Mapped to {(retentionResult.mappedToDurationMs / 1000).toFixed(1)}s · Columns:{" "}
                {retentionResult.positionHeader} / {retentionResult.retentionHeader}
              </p>

              {retentionResult.dropOffs.length > 0 ? (
                <div className="space-y-1">
                  <p className="text-[10px] font-medium text-[#FCA5A5]">Steepest Drop-Offs (click to seek)</p>
                  <div className="flex flex-wrap gap-1">
                    {retentionResult.dropOffs.map((drop) => (
                      <button
                        key={drop.id}
                        type="button"
                        onClick={() => onJumpToTime(drop.startMs)}
                        className="rounded border border-[#5B2929] bg-[#1E1212] px-1.5 py-0.5 font-mono text-[10px] text-[#FCA5A5] hover:border-[#F87171]"
                      >
                        {drop.label}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="text-[10px] text-[#6EE7B7]">No drop-offs &ge; 6% between adjacent samples.</p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
