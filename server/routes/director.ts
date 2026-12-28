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
}

const DIRECTOR_SYSTEM_INSTRUCTION = `You are FrameVault's Music Video Director & Edit Strategist.
Turn a song's pure-code timing/energy profile and a chosen Vault Bundle's style DNA into an actionable, shot-by-shot Video Director Blueprint matching the strict JSON schema.

Rules:
1. Return strictly valid JSON matching the schema.
2. Create EXACTLY ONE segment per provided song section, copying each section's exact startMs, endMs, and role in order.
3. hookPlan MUST describe a crisp 0-3s visual + on-screen text hook designed to stop the scroll.
4. Ground styleDirection, colorStrategy, typographyStyle, and transitionIn directly in the chosen Vault Bundle's paletteHex, typographyStyle, filterLabel, layoutType, and avgTransitionMs.
5. Set cutMomentsMs to key hero cut timestamps picked from the provided beatMarkersMs (stay strictly inside 0..durationMs).
6. Keep sfxCue practical and honest (creative edit pairings such as riser, impact, whoosh, vinyl click — never claim raw audio was heard).
7. Keep writing concrete, punchy, and free of hype filler.`;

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

  const durationMs = Math.max(1_000, Math.min(600_000, Math.round(profile.durationMs)));
  const estimatedBpm =
    typeof profile.estimatedBpm === "number" && Number.isFinite(profile.estimatedBpm)
      ? Math.max(60, Math.min(180, Math.round(profile.estimatedBpm)))
      : 112;
  const bpmConfidence =
    typeof profile.bpmConfidence === "number" && Number.isFinite(profile.bpmConfidence)
      ? Math.max(0, Math.min(1, Number(profile.bpmConfidence.toFixed(2))))
      : 0.5;
  const safeSections = profile.sections.slice(0, MAX_SECTIONS).map((s) => ({
    role: String(s.role || "verse"),
    startMs: Math.max(0, Math.min(durationMs, Math.round(Number(s.startMs ?? 0)))),
    endMs: Math.max(0, Math.min(durationMs, Math.round(Number(s.endMs ?? durationMs)))),
    avgEnergy: Number(Math.max(0, Math.min(1, Number(s.avgEnergy ?? 0.5))).toFixed(2)),
  }));
  const rawBeats = Array.isArray(profile.beatMarkersMs)
    ? profile.beatMarkersMs
        .filter((n): n is number => typeof n === "number" && Number.isFinite(n))
        .map((n) => Math.max(0, Math.min(durationMs, Math.round(n))))
    : [];
  const beatMarkersMs = sampleEvenly(rawBeats, MAX_BEAT_MARKERS);

  const lyrics = typeof body?.lyrics === "string" ? body.lyrics.trim().slice(0, MAX_LYRICS_CHARS) : "";
  const creativeNote =
    typeof body?.creativeNote === "string" ? body.creativeNote.trim().slice(0, MAX_NOTE_CHARS) : "";
  const vibeOverride = typeof body?.vibeOverride === "string" ? body.vibeOverride : "auto";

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
    `Song: ${String(profile.fileName || "Untitled Song").slice(0, 120)}`,
    `Duration: ${durationMs}ms | BPM: ${estimatedBpm} (${Math.round(bpmConfidence * 100)}%) | Vibe: ${vibeOverride}`,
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

    const validated = validateVideoBlueprint(parsed, durationMs, beatMarkersMs);
    if (!validated.ok) {
      logResult(502, "invalid_schema");
      res.status(502).json({
        error: "INVALID_MODEL_SCHEMA",
        message: validated.error,
      });
      return;
    }

    segmentCount = validated.blueprint.segments.length;
    logResult(200, fallbackUsed ? "fallback=true" : "");
    res.json({
      blueprint: validated.blueprint,
      meta: {
        modelUsed: activeModel,
        fallbackUsed,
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
