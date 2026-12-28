import type { Request, Response } from "express";
import { VIDEO_BLUEPRINT_RESPONSE_SCHEMA } from "../../src/schemas/director.ts";
import type { AudioSongProfile, BundleStyleDna, VibeOverride } from "../../src/schemas/director.ts";
import { validateVideoBlueprint } from "../../src/core/directorTools.ts";
import {
  ALLOWED_ANALYZE_MODELS,
  DEFAULT_GEMINI_MODEL,
  FAST_GEMINI_MODEL,
  getGeminiClient,
  isGeminiConfigured,
} from "../gemini.ts";
import type { AnalyzeModelId } from "../gemini.ts";

const DIRECTOR_TIMEOUT_MS = 90_000;
const MAX_LYRICS_CHARS = 8_000;
const MAX_NOTE_CHARS = 1_000;
const MAX_SECTIONS = 10;
const MAX_BEAT_MARKERS = 25;

interface DirectorPlanRequestBody {
  audioProfile?: Partial<AudioSongProfile>;
  bundleStyleDna?: Partial<BundleStyleDna>;
  vibeOverride?: VibeOverride;
  lyrics?: string;
  creativeNote?: string;
  model?: string;
  windowStartMs?: number;
  windowEndMs?: number;
  targetDurationMs?: number;
  cleanedTitle?: string;
  aspectRatio?: string;
}

const DIRECTOR_SYSTEM_INSTRUCTION = `You are FrameVault's Short-Form Viral Reel Director & Edit Strategist.
Turn a song's sliced timing/energy window and a chosen Vault Bundle's style DNA into a tight, beat-synced Video Director Blueprint matching the strict JSON schema.

Rules:
1. Return strictly valid JSON matching the schema.
2. Create EXACTLY ONE segment per provided song section, copying each section's exact startMs, endMs, and role in order — stay STRICTLY inside the provided [windowStartMs, windowEndMs] range.
3. hookPlan MUST describe a crisp 0-3s visual + on-screen text hook designed to stop the scroll immediately.
4. EVERY segment MUST include a punchy, scroll-stopping short-form onScreenText line (2-6 words, spaced across the ENTIRE window — never just 1 title and never leaving all segments blank).
5. Ground styleDirection, colorStrategy, typographyStyle, and transitionIn directly in the chosen Vault Bundle's paletteHex, typographyStyle, filterLabel, layoutType, and avgTransitionMs.
6. Set cutMomentsMs to key hero cut timestamps picked from the provided beatMarkersMs (stay strictly inside [windowStartMs, windowEndMs]).
7. Keep sfxCue practical and honest (creative edit pairings such as riser, impact, whoosh, vinyl click — never claim raw audio was heard).
8. Keep writing concrete, punchy, and free of hype filler.`;

function buildWindowScopedSections(
  rawSections: Array<{ role?: string; startMs?: number; endMs?: number; avgEnergy?: number }>,
  windowStartMs: number,
  windowEndMs: number
): Array<{ role: string; startMs: number; endMs: number; avgEnergy: number }> {
  const windowDur = Math.max(1_000, windowEndMs - windowStartMs);
  const clipped: Array<{ role: string; startMs: number; endMs: number; avgEnergy: number }> = [];

  for (const s of rawSections) {
    const rawStart = Math.round(Number(s.startMs ?? 0));
    const rawEnd = Math.round(Number(s.endMs ?? windowEndMs));
    const startMs = Math.max(windowStartMs, Math.min(windowEndMs, rawStart));
    const endMs = Math.max(windowStartMs, Math.min(windowEndMs, rawEnd));
    if (endMs - startMs < 400) continue;
    clipped.push({
      role: String(s.role || "verse"),
      startMs,
      endMs,
      avgEnergy: Number(Math.max(0, Math.min(1, Number(s.avgEnergy ?? 0.5))).toFixed(2)),
    });
  }

  if (clipped.length === 0) {
    clipped.push({ role: "drop", startMs: windowStartMs, endMs: windowEndMs, avgEnergy: 0.75 });
  }

  // Subdivide sparse windows (e.g. a single 30s chorus/drop) into 4-5 distinct beat phrases
  // so Gemini writes spaced short-form visual concepts + on-screen text across the entire Reel.
  const targetMinSlices = windowDur <= 16_000 ? 3 : windowDur <= 35_000 ? 4 : 5;
  if (clipped.length < targetMinSlices) {
    const result: Array<{ role: string; startMs: number; endMs: number; avgEnergy: number }> = [];
    for (const sec of clipped) {
      const share = (sec.endMs - sec.startMs) / windowDur;
      const parts = Math.max(1, Math.round(share * targetMinSlices));
      if (parts <= 1) {
        result.push(sec);
      } else {
        for (let p = 0; p < parts; p++) {
          const pStart = Math.round(sec.startMs + ((sec.endMs - sec.startMs) * p) / parts);
          const pEnd =
            p === parts - 1
              ? sec.endMs
              : Math.round(sec.startMs + ((sec.endMs - sec.startMs) * (p + 1)) / parts);
          if (pEnd - pStart >= 500) {
            result.push({
              role: sec.role,
              startMs: pStart,
              endMs: pEnd,
              avgEnergy: sec.avgEnergy,
            });
          }
        }
      }
    }
    return result.slice(0, MAX_SECTIONS);
  }

  return clipped.slice(0, MAX_SECTIONS);
}

function sampleEvenly<T>(items: T[], cap: number): T[] {
  if (items.length <= cap) return items;
  if (cap <= 1) return items.slice(0, 1);
  const out: T[] = [];
  const step = (items.length - 1) / (cap - 1);
  const seen = new Set<number>();
  for (let i = 0; i < cap; i++) {
    const idx = Math.round(i * step);
    if (!seen.has(idx)) {
      seen.add(idx);
      out.push(items[idx]);
    }
  }
  return out;
}

function classifyDirectorError(err: unknown): {
  status: number;
  code: string;
  message: string;
  isRateLimit: boolean;
} {
  const raw = err instanceof Error ? err.message : "Failed to generate Director Blueprint.";
  const isRateLimit = /429|RESOURCE_EXHAUSTED|rate limit/i.test(raw);
  if (isRateLimit) {
    return {
      status: 429,
      code: "RATE_LIMITED",
      message: "Gemini rate limit reached (429). Wait a moment or switch to 3.5 Flash Lite and retry.",
      isRateLimit: true,
    };
  }
  if (/timeout|ETIMEDOUT|AbortError|aborted/i.test(raw)) {
    return {
      status: 504,
      code: "TIMEOUT",
      message: "Director Blueprint timed out after 90s. Click Generate to retry.",
      isRateLimit: false,
    };
  }
  if (/401|403|API_KEY_INVALID|PERMISSION_DENIED/i.test(raw)) {
    return {
      status: 403,
      code: "AUTH_ERROR",
      message: "Check your GEMINI_API_KEY in Settings > Secrets.",
      isRateLimit: false,
    };
  }
  return { status: 500, code: "DIRECTOR_FAILED", message: raw, isRateLimit: false };
}

export async function handleDirectorPlan(req: Request, res: Response): Promise<void> {
  const startedAt = Date.now();
  let segmentCount = 0;
  let activeModel: AnalyzeModelId = FAST_GEMINI_MODEL;

  const logResult = (status: number | string, extra = "") => {
    console.log(
      `[director/plan] model=${activeModel} segments=${segmentCount} status=${status} ms=${Date.now() - startedAt}${extra ? ` ${extra}` : ""}`
    );
  };

  if (!isGeminiConfigured()) {
    logResult(503, "missing_key");
    res.status(503).json({
      error: "GEMINI_API_KEY_MISSING",
      message: "Add GEMINI_API_KEY in Settings > Secrets to generate Song Director blueprints.",
    });
    return;
  }

  const body = req.body as DirectorPlanRequestBody | undefined;
  const profile = body?.audioProfile;
  const dna = body?.bundleStyleDna;

  if (
    !profile ||
    typeof profile.durationMs !== "number" ||
    !Number.isFinite(profile.durationMs) ||
    profile.durationMs <= 0 ||
    !Array.isArray(profile.sections) ||
    profile.sections.length === 0
  ) {
    logResult(400, "invalid_profile");
    res.status(400).json({
      error: "INVALID_AUDIO_PROFILE",
      message: "Provide a valid analyzed AudioSongProfile with durationMs and sections.",
    });
    return;
  }

  if (!dna || typeof dna.bundleName !== "string" || !dna.bundleName.trim()) {
    logResult(400, "missing_bundle");
    res.status(400).json({
      error: "MISSING_BUNDLE_DNA",
      message: "Select a Vault Bundle to direct the edit style.",
    });
    return;
  }

  const requestedModel: AnalyzeModelId =
    typeof body?.model === "string" && ALLOWED_ANALYZE_MODELS.has(body.model)
      ? (body.model as AnalyzeModelId)
      : FAST_GEMINI_MODEL;
  activeModel = requestedModel;
  const allowFallback = requestedModel === DEFAULT_GEMINI_MODEL;

  const fullDurationMs = Math.max(1_000, Math.min(600_000, Math.round(profile.durationMs)));
  const rawWinStart =
    typeof body?.windowStartMs === "number" && Number.isFinite(body.windowStartMs)
      ? Math.round(body.windowStartMs)
      : 0;
  const rawWinEnd =
    typeof body?.windowEndMs === "number" && Number.isFinite(body.windowEndMs)
      ? Math.round(body.windowEndMs)
      : fullDurationMs;
  const windowStartMs = Math.max(0, Math.min(fullDurationMs - 1_000, rawWinStart));
  const windowEndMs = Math.max(windowStartMs + 1_000, Math.min(fullDurationMs, rawWinEnd));
  const windowDurationMs = windowEndMs - windowStartMs;
  const isSliced = windowDurationMs < fullDurationMs - 200;

  const estimatedBpm =
    typeof profile.estimatedBpm === "number" && Number.isFinite(profile.estimatedBpm)
      ? Math.max(60, Math.min(180, Math.round(profile.estimatedBpm)))
      : 112;
  const bpmConfidence =
    typeof profile.bpmConfidence === "number" && Number.isFinite(profile.bpmConfidence)
      ? Math.max(0, Math.min(1, Number(profile.bpmConfidence.toFixed(2))))
      : 0.5;

  const safeSections = isSliced
    ? buildWindowScopedSections(profile.sections, windowStartMs, windowEndMs)
    : profile.sections.slice(0, MAX_SECTIONS).map((s) => ({
        role: String(s.role || "verse"),
        startMs: Math.max(0, Math.min(fullDurationMs, Math.round(Number(s.startMs ?? 0)))),
        endMs: Math.max(0, Math.min(fullDurationMs, Math.round(Number(s.endMs ?? fullDurationMs)))),
        avgEnergy: Number(Math.max(0, Math.min(1, Number(s.avgEnergy ?? 0.5))).toFixed(2)),
      }));

  const rawBeats = Array.isArray(profile.beatMarkersMs)
    ? profile.beatMarkersMs
        .filter((n): n is number => typeof n === "number" && Number.isFinite(n))
        .map((n) => Math.max(0, Math.min(fullDurationMs, Math.round(n))))
        .filter((n) => n >= windowStartMs && n <= windowEndMs)
    : [];
  const beatMarkersMs = sampleEvenly(rawBeats, MAX_BEAT_MARKERS);

  const lyrics = typeof body?.lyrics === "string" ? body.lyrics.trim().slice(0, MAX_LYRICS_CHARS) : "";
  const creativeNote =
    typeof body?.creativeNote === "string" ? body.creativeNote.trim().slice(0, MAX_NOTE_CHARS) : "";
  const vibeOverride = typeof body?.vibeOverride === "string" ? body.vibeOverride : "auto";
  const songLabel =
    typeof body?.cleanedTitle === "string" && body.cleanedTitle.trim()
      ? body.cleanedTitle.trim().slice(0, 100)
      : String(profile.fileName || "Untitled Track").slice(0, 120);
  const aspectRatio =
    body?.aspectRatio === "9:16" ||
    body?.aspectRatio === "4:5" ||
    body?.aspectRatio === "1:1" ||
    body?.aspectRatio === "16:9"
      ? body.aspectRatio
      : "9:16";

  const compactStyle = [
    `Bundle: ${dna.bundleName.slice(0, 80)}`,
    `Tags: ${Array.isArray(dna.moodTags) ? dna.moodTags.slice(0, 6).join(", ") : "none"}`,
    `Palette: ${Array.isArray(dna.paletteHex) ? dna.paletteHex.slice(0, 5).join(", ") : "none"}`,
    `Typography: ${String(dna.typographyStyle ?? "Clean Sans").slice(0, 100)}`,
    `Filter: ${String(dna.filterLabel ?? "Neutral").slice(0, 80)}`,
    `Layout: ${String(dna.layoutType ?? "single").slice(0, 32)}`,
    `Avg Transition: ${typeof dna.avgTransitionMs === "number" ? Math.round(dna.avgTransitionMs) : 320}ms`,
  ].join(" | ");

  const compactContext = [
    `Song: ${songLabel}`,
    `Format: ${aspectRatio} viral Reel | Window: ${windowStartMs}ms–${windowEndMs}ms (${Math.round(windowDurationMs / 1000)}s of ${Math.round(fullDurationMs / 1000)}s track)`,
    `BPM: ${estimatedBpm} (${Math.round(bpmConfidence * 100)}%) | Vibe: ${vibeOverride}`,
    `Directive: Plan strictly inside [${windowStartMs}, ${windowEndMs}]. Give every segment a punchy 2-6 word onScreenText line spaced across the entire window.`,
    `Sections (1 segment per section, exact startMs/endMs/role): ${JSON.stringify(safeSections)}`,
    `BeatMarkersMs (pick cutMomentsMs from these): [${beatMarkersMs.join(",")}]`,
    `StyleDNA: ${compactStyle}`,
    creativeNote ? `CreativeNote: ${creativeNote}` : "",
    lyrics ? `Lyrics:\n${lyrics}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const abortController = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) {
      abortController.abort(new Error("Client disconnected"));
    }
  };
  res.on("close", onClose);

  const callModel = async (model: AnalyzeModelId) => {
    const ai = getGeminiClient();
    const thinkingLevel = model === FAST_GEMINI_MODEL ? "minimal" : "low";
    return ai.interactions.create(
      {
        model,
        system_instruction: DIRECTOR_SYSTEM_INSTRUCTION,
        input: compactContext,
        generation_config: { thinking_level: thinkingLevel },
        store: false,
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: VIDEO_BLUEPRINT_RESPONSE_SCHEMA,
        },
      },
      {
        maxRetries: 0,
        timeout: DIRECTOR_TIMEOUT_MS,
        signal: abortController.signal,
      }
    );
  };

  try {
    let interaction;
    let fallbackUsed = false;

    try {
      interaction = await callModel(requestedModel);
    } catch (primaryErr: unknown) {
      if (abortController.signal.aborted) {
        logResult("aborted");
        return;
      }
      const classified = classifyDirectorError(primaryErr);
      if (allowFallback && classified.isRateLimit) {
        logResult(429, "fallback_to_flash_lite");
        activeModel = FAST_GEMINI_MODEL;
        fallbackUsed = true;
        interaction = await callModel(FAST_GEMINI_MODEL);
      } else {
        throw primaryErr;
      }
    }

    if (abortController.signal.aborted || res.writableEnded) {
      logResult("aborted");
      return;
    }

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      logResult(502, "empty_output");
      res.status(502).json({
        error: "EMPTY_MODEL_OUTPUT",
        message: "Gemini returned an empty Director Blueprint. Please retry.",
      });
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      logResult(502, "invalid_json");
      res.status(502).json({
        error: "INVALID_MODEL_JSON",
        message: "Gemini returned malformed JSON for the blueprint. Please retry.",
      });
      return;
    }

    const validated = validateVideoBlueprint(parsed, windowEndMs, beatMarkersMs, windowStartMs);
    if (!validated.ok) {
      logResult(502, "invalid_schema");
      res.status(502).json({
        error: "INVALID_MODEL_SCHEMA",
        message: validated.error,
      });
      return;
    }

    segmentCount = validated.blueprint.segments.length;
    logResult(200, `win=${windowStartMs}-${windowEndMs}${fallbackUsed ? " fallback=true" : ""}`);
    res.json({
      blueprint: validated.blueprint,
      meta: {
        modelUsed: activeModel,
        fallbackUsed,
        windowStartMs,
        windowEndMs,
        windowDurationMs,
      },
    });
  } catch (err: unknown) {
    if (abortController.signal.aborted || res.writableEnded) {
      logResult("aborted");
      return;
    }
    const classified = classifyDirectorError(err);
    logResult(classified.status);
    res.status(classified.status).json({
      error: classified.code,
      message: classified.message,
    });
  } finally {
    res.off("close", onClose);
  }
}
