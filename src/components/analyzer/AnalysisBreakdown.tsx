import type { VideoAnalysis } from "../../schemas/videoAnalysis.ts";
import { gridToCssTemplate } from "../../core/gridMath.ts";
import { CheckCircle2, Layers } from "lucide-react";

interface AnalysisBreakdownProps {
  analysis: VideoAnalysis;
  extractedCount: number;
  onOpenVault: () => void;
}

function formatMs(ms: number): string {
  const s = ms / 1000;
  return `${s.toFixed(1)}s`;
}

export function AnalysisBreakdown({ analysis, extractedCount, onOpenVault }: AnalysisBreakdownProps) {
  const moodEntries: Array<[string, number]> = [
    ["Energy", analysis.mood.energy],
    ["Valence", analysis.mood.valence],
    ["Tension", analysis.mood.tension],
    ["Warmth", analysis.mood.warmth],
    ["Polish", analysis.mood.polish],
  ];

  return (
    <section className="space-y-8 border-t border-[#242B35] pt-8">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-medium text-[#34D399] flex items-center gap-1.5">
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            Analysis saved to Vault
          </p>
          <h2 className="mt-1 text-2xl font-semibold tracking-tight text-[#EEF1F5]">
            {analysis.sourceTitle}
          </h2>
          <p className="mt-1 text-sm text-[#9AA4B2] tabular-nums">
            {analysis.aspectRatio}
            <span className="mx-2 text-[#4B5563]">·</span>
            {formatMs(analysis.durationMs)}
            <span className="mx-2 text-[#4B5563]">·</span>
            {analysis.sceneCutsMs.length} cuts ({analysis.pacingCutPerMin}/min)
            <span className="mx-2 text-[#4B5563]">·</span>
            {extractedCount} templates extracted
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenVault}
          className="inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md bg-[#E5A93C] px-4 py-2 text-sm font-semibold text-[#0B0D10] transition-colors hover:bg-[#F0B84E]"
        >
          <Layers className="h-4 w-4" aria-hidden="true" />
          Open in Vault
        </button>
      </div>

      {/* Mood & Atmosphere row */}
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="rounded-lg border border-[#242B35] bg-[#12161B] p-5">
          <div className="flex items-baseline justify-between gap-3">
            <h3 className="text-sm font-semibold text-[#EEF1F5]">Mood Vector</h3>
            <span className="text-xs text-[#9AA4B2]">{analysis.moodTags.join(" · ")}</span>
          </div>
          <div className="mt-4 space-y-3">
            {moodEntries.map(([label, val]) => (
              <div key={label} className="grid grid-cols-[72px_1fr_44px] items-center gap-3 text-xs">
                <span className="text-[#9AA4B2]">{label}</span>
                <div className="h-1.5 overflow-hidden rounded-full bg-[#1F2630]">
                  <div
                    className="h-full rounded-full bg-[#E5A93C]"
                    style={{ width: `${Math.round(val * 100)}%` }}
                  />
                </div>
                <span className="text-right font-mono text-[#EEF1F5] tabular-nums">
                  {Math.round(val * 100)}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-lg border border-[#242B35] bg-[#12161B] p-5">
          <h3 className="text-sm font-semibold text-[#EEF1F5]">Atmosphere &amp; Grade</h3>
          <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 text-xs">
            <div>
              <dt className="text-[#6C7684]">Ambient Bed</dt>
              <dd className="mt-0.5 font-medium text-[#EEF1F5]">{analysis.atmosphere.bedType}</dd>
            </div>
            <div>
              <dt className="text-[#6C7684]">Reverb Tail</dt>
              <dd className="mt-0.5 font-medium text-[#EEF1F5]">{analysis.atmosphere.reverbTail}</dd>
            </div>
            <div>
              <dt className="text-[#6C7684]">Loudness Target</dt>
              <dd className="mt-0.5 font-mono text-[#EEF1F5] tabular-nums">
                {analysis.atmosphere.targetLufs} LUFS
              </dd>
            </div>
            <div>
              <dt className="text-[#6C7684]">Ducking</dt>
              <dd className="mt-0.5 font-mono text-[#EEF1F5] tabular-nums">
                {analysis.atmosphere.duckingDb} dB
              </dd>
            </div>
            <div className="col-span-2 border-t border-[#242B35] pt-3">
              <dt className="text-[#6C7684]">Filter Grade</dt>
              <dd className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[#EEF1F5]">
                <span className="font-medium">{analysis.filter.label}</span>
                <span className="font-mono text-[#9AA4B2] tabular-nums">
                  B {analysis.filter.brightness} · C {analysis.filter.contrast} · S {analysis.filter.saturation}
                </span>
              </dd>
            </div>
          </dl>
          <p className="mt-3 text-xs leading-relaxed text-[#9AA4B2]">{analysis.atmosphere.notes}</p>
        </div>
      </div>

      {/* Typography, Transitions, Motions */}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="rounded-lg border border-[#242B35] bg-[#12161B] p-5">
          <h3 className="text-sm font-semibold text-[#EEF1F5]">
            Typography <span className="ml-1 font-mono text-xs font-normal text-[#6C7684]">{analysis.typography.length}</span>
          </h3>
          {analysis.typography.length === 0 ? (
            <p className="mt-3 text-xs text-[#6C7684]">No on-screen text detected.</p>
          ) : (
            <ul className="mt-3 divide-y divide-[#1E242D]">
              {analysis.typography.map((t) => (
                <li key={t.id} className="py-3 first:pt-0 last:pb-0">
                  <p className="text-sm font-medium text-[#EEF1F5] truncate">&ldquo;{t.sampleText}&rdquo;</p>
                  <p className="mt-1 text-xs text-[#9AA4B2] tabular-nums">
                    {t.fontFamilyGuess} ({t.fontWeight}) · {t.animationStyle}
                  </p>
                  <p className="mt-0.5 font-mono text-[11px] text-[#6C7684] tabular-nums">
                    {t.colorHex} · conf {Math.round((t.fontConfidence ?? 0.55) * 100)}% · {formatMs(t.startMs)}–{formatMs(t.endMs)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded-lg border border-[#242B35] bg-[#12161B] p-5">
          <h3 className="text-sm font-semibold text-[#EEF1F5]">
            Transitions <span className="ml-1 font-mono text-xs font-normal text-[#6C7684]">{analysis.transitions.length}</span>
          </h3>
          {analysis.transitions.length === 0 ? (
            <p className="mt-3 text-xs text-[#6C7684]">No explicit transitions flagged.</p>
          ) : (
            <ul className="mt-3 divide-y divide-[#1E242D]">
              {analysis.transitions.map((tr) => (
                <li key={tr.id} className="flex items-baseline justify-between gap-3 py-2.5 first:pt-0 last:pb-0 text-xs">
                  <div>
                    <span className="font-medium text-[#EEF1F5]">{tr.type}</span>
                    {tr.direction !== "none" && (
                      <span className="ml-1.5 text-[#9AA4B2]">{tr.direction}</span>
                    )}
                    <p className="text-[11px] text-[#6C7684]">{tr.easing}</p>
                  </div>
                  <span className="font-mono text-[#9AA4B2] tabular-nums">
                    {formatMs(tr.timestampMs)} · {tr.durationMs}ms
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded-lg border border-[#242B35] bg-[#12161B] p-5">
          <h3 className="text-sm font-semibold text-[#EEF1F5]">
            Kinetic Motion <span className="ml-1 font-mono text-xs font-normal text-[#6C7684]">{analysis.motions.length}</span>
          </h3>
          {analysis.motions.length === 0 ? (
            <p className="mt-3 text-xs text-[#6C7684]">No kinetic motion cues extracted.</p>
          ) : (
            <ul className="mt-3 divide-y divide-[#1E242D]">
              {analysis.motions.map((m) => (
                <li key={m.id} className="py-2.5 first:pt-0 last:pb-0 text-xs">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-medium text-[#EEF1F5]">
                      {m.target} · {m.motionType}
                    </span>
                    <span className="font-mono text-[#9AA4B2] tabular-nums">
                      {(m.keyframes?.length ?? 0)} kf
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-[#6C7684] tabular-nums">
                    {m.loopMode} · {m.syncTrigger} · spring {m.springConfig?.stiffness ?? 240}/{m.springConfig?.damping ?? 26}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* Layouts & SFX */}
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="rounded-lg border border-[#242B35] bg-[#12161B] p-5">
          <h3 className="text-sm font-semibold text-[#EEF1F5]">
            Grid &amp; Table Layouts <span className="ml-1 font-mono text-xs font-normal text-[#6C7684]">{analysis.layouts.length}</span>
          </h3>
          {analysis.layouts.length === 0 ? (
            <p className="mt-3 text-xs text-[#6C7684]">No structured layouts detected.</p>
          ) : (
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              {analysis.layouts.map((layout) => {
                const css = gridToCssTemplate(layout);
                return (
                  <div key={layout.id} className="space-y-2">
                    <div
                      className="grid h-28 gap-1 rounded border border-[#242B35] bg-[#0B0D10] p-1.5"
                      style={css}
                    >
                      {layout.cells.map((cell) => (
                        <div
                          key={cell.id}
                          style={{
                            gridColumn: `${cell.col + 1} / span ${cell.colSpan}`,
                            gridRow: `${cell.row + 1} / span ${cell.rowSpan}`,
                          }}
                          className="flex items-center justify-center rounded-sm border border-[#2A3340] bg-[#161C24] text-[10px] font-mono text-[#9AA4B2]"
                        >
                          {cell.role}
                        </div>
                      ))}
                    </div>
                    <p className="text-xs text-[#EEF1F5]">
                      {layout.name}{" "}
                      <span className="text-[#6C7684]">
                        · {layout.layoutType} {layout.rows}×{layout.columns}
                      </span>
                    </p>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-[#242B35] bg-[#12161B] p-5">
          <h3 className="text-sm font-semibold text-[#EEF1F5]">
            SFX Cues <span className="ml-1 font-mono text-xs font-normal text-[#6C7684]">{analysis.sfxCues.length}</span>
          </h3>
          {analysis.sfxCues.length === 0 ? (
            <p className="mt-3 text-xs text-[#6C7684]">No SFX cues identified.</p>
          ) : (
            <ul className="mt-3 divide-y divide-[#1E242D]">
              {analysis.sfxCues.map((s) => (
                <li key={s.id} className="flex items-start justify-between gap-3 py-2.5 first:pt-0 last:pb-0 text-xs">
                  <div>
                    <p className="font-medium text-[#EEF1F5]">
                      {s.category}{" "}
                      <span className="font-normal text-[#9AA4B2]">
                        · {s.layer} · {s.syncAnchor} ·{" "}
                        {s.source === "detected" ? "heard in audio" : "suggested for visual"}
                      </span>
                    </p>
                    <p className="mt-0.5 text-[11px] text-[#6C7684]">
                      Search: {s.searchKeywords.join(", ")}
                    </p>
                  </div>
                  <span className="shrink-0 font-mono text-[#9AA4B2] tabular-nums">
                    {formatMs(s.timestampMs)} · {s.volumeDb}dB
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
