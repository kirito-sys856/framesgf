import type { Request, Response } from "express";
import { VIDEO_ANALYSIS_RESPONSE_SCHEMA } from "../../src/schemas/videoAnalysis.ts";
import type { VideoLocalStats } from "../../src/schemas/videoAnalysis.ts";
import {
  ALLOWED_ANALYZE_MODELS,
  DEFAULT_GEMINI_MODEL,
  FAST_GEMINI_MODEL,
  getGeminiClient,
  isGeminiConfigured,
} from "../gemini.ts";
import type { AnalyzeModelId } from "../gemini.ts";

interface IncomingFrame {
  timestampMs: number;
  mimeType: string;
  dataBase64: string;
  isCutWindow?: boolean;
}

interface AnalyzeRequestBody {
  sourceTitle?: string;
  localStats?: VideoLocalStats;
  frames?: IncomingFrame[];
  model?: string;
  autoFallback?: boolean;
}

const MAX_ANALYZE_FRAMES = 16;
const UPSTREAM_TIMEOUT_MS = 110_000;

const SYSTEM_INSTRUCTION = `You are FrameVault's video reverse-engineering engine.
Analyze the provided low-FPS adaptive frame sequence from a short video clip and extract ONLY semantic creative attributes as strict JSON matching the provided schema.

Guardrails:
1. Do NOT invent durationMs, aspectRatio, sceneCutsMs, pacingCutPerMin, or dominantPaletteHex—those are computed deterministically outside this prompt and provided only as read-only context.
2. For fine-grained numeric estimates where visual evidence is insufficient (fontConfidence, springConfig, keyframes, targetLufs, tableHeaders), return null instead of guessing.
3. For typography, capture visible headlines/captions with clean colorHex, stroke/shadow/backgroundBox when present, fontCategory, and normalized bounds (0..1). Set relativeScale as normalized font height as a fraction of frame height, strictly 0.02 to 0.25 (e.g., 0.04 subtitle, 0.08 lyric, 0.14 hero title) — NEVER output CSS em multipliers like 1.0.
4. For layouts, specify canonical rowHeights and colWidths proportional arrays and cells with row/col/rowSpan/colSpan/role/zIndex (do NOT compute pixel rects).
5. For sfxCues, align cues with visible cuts/text pops/motion peaks and include descriptive searchKeywords suitable for Freesound or Pixabay Audio lookup. Because you are inspecting sampled visual frames without an audio track, NEVER claim a visual prop (like a clock, vinyl record, or moving text) produced an audible SFX—always set source to "suggested_for_visual" for visual-paired audio ideas. Only use source: "detected" if audio evidence was actually provided and heard.
6. Return atmosphere with bedType, reverbTail, ambientKeywords, and a 4–8 point energyCurve (0..1).`;

function sampleEvenly<T>(items: T[], cap: number): T[] {
  if (items.length <= cap) return items;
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

function classifyError(err: unknown): { status: number; message: string; isRateLimit: boolean } {
  const message = err instanceof Error ? err.message : "Failed to analyze video with Gemini.";
  const isRateLimit = /429|RESOURCE_EXHAUSTED|rate limit/i.test(message);
  const status = isRateLimit
    ? 429
    : /timeout|ETIMEDOUT|AbortError|aborted/i.test(message)
      ? 504
      : /401|403|API_KEY_INVALID|PERMISSION_DENIED/i.test(message)
        ? 403
        : 500;
  return { status, message, isRateLimit };
}

function validateAnalysisPayload(parsed: unknown): boolean {
  const obj = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  return Boolean(
    obj &&
      obj.mood &&
      typeof obj.mood === "object" &&
      obj.atmosphere &&
      typeof obj.atmosphere === "object" &&
      obj.filter &&
      typeof obj.filter === "object" &&
      Array.isArray(obj.typography) &&
      Array.isArray(obj.transitions) &&
      Array.isArray(obj.motions) &&
      Array.isArray(obj.objects) &&
      Array.isArray(obj.layouts) &&
      Array.isArray(obj.sfxCues)
  );
}

export async function handleAnalyzeVideo(req: Request, res: Response): Promise<void> {
  const startedAt = Date.now();
  let frameCount = 0;
  let approxBytes = 0;
  let activeModel: AnalyzeModelId = DEFAULT_GEMINI_MODEL;

  const logResult = (status: number | string, extra = "") => {
    console.log(
      `[analyze] model=${activeModel} frames=${frameCount} bytes=${approxBytes} status=${status} ms=${Date.now() - startedAt}${extra ? ` ${extra}` : ""}`
    );
  };

  if (!isGeminiConfigured()) {
    logResult(503, "missing_key");
    res.status(503).json({
      error: "GEMINI_API_KEY_MISSING",
      message: "Add GEMINI_API_KEY in Settings > Secrets to run video analysis.",
    });
    return;
  }

  const body = req.body as AnalyzeRequestBody | undefined;
  if (!body || !Array.isArray(body.frames) || body.frames.length === 0 || !body.localStats) {
    logResult(400, "invalid_request");
    res.status(400).json({
      error: "INVALID_REQUEST",
      message: "Request must include localStats and at least one extracted frame.",
    });
    return;
  }

  const validFrames = body.frames.filter(
    (f) =>
      typeof f.dataBase64 === "string" &&
      f.dataBase64.length > 0 &&
      typeof f.timestampMs === "number" &&
      Number.isFinite(f.timestampMs)
  );

  // Evenly spread across clip when capping to MAX_ANALYZE_FRAMES (16)
  const safeFrames = sampleEvenly(validFrames, MAX_ANALYZE_FRAMES);
  frameCount = safeFrames.length;
  approxBytes = safeFrames.reduce((sum, f) => sum + f.dataBase64.length, 0);

  if (safeFrames.length === 0) {
    logResult(400, "invalid_frames");
    res.status(400).json({
      error: "INVALID_FRAMES",
      message: "No valid image frames were provided for analysis.",
    });
    return;
  }

  const requestedModel =
    typeof body.model === "string" && ALLOWED_ANALYZE_MODELS.has(body.model)
      ? (body.model as AnalyzeModelId)
      : DEFAULT_GEMINI_MODEL;
  const allowFallback = body.autoFallback !== false && requestedModel === DEFAULT_GEMINI_MODEL;
  activeModel = requestedModel;

  const stats = body.localStats;
  const contextSummary = [
    `Clip Title: ${String(body.sourceTitle || "Untitled Clip").slice(0, 120)}`,
    `Read-only local metadata (already computed in pure code):`,
    `- Duration: ${stats.durationMs} ms`,
    `- Aspect ratio: ${stats.aspectRatio} (${stats.width}x${stats.height})`,
    `- Detected scene cuts (ms): [${stats.sceneCutsMs.join(", ")}]`,
    `- Pacing: ${stats.pacingCutPerMin} cuts/min`,
    `- Quantized dominant palette: [${stats.dominantPaletteHex.join(", ")}]`,
    `- Frame baseline brightness=${stats.baselineBrightness}, contrast=${stats.baselineContrast}, saturation=${stats.baselineSaturation}`,
    `- Sampled timestamps (ms): [${safeFrames.map((f) => Math.round(f.timestampMs)).join(", ")}]`,
    `Extract mood, atmosphere, typography, transitions, filter grade, kinetic motions, key objects, grid/table layouts, and SFX cues aligned to these timestamps.`,
  ].join("\n");

  const inputBlocks: Array<
    | { type: "text"; text: string }
    | { type: "image"; mime_type: string; data: string }
  > = [{ type: "text", text: contextSummary }];

  for (const frame of safeFrames) {
    inputBlocks.push({
      type: "text",
      text: `Frame @ ${Math.round(frame.timestampMs)}ms${frame.isCutWindow ? " (near cut)" : ""}:`,
    });
    inputBlocks.push({
      type: "image",
      mime_type: frame.mimeType === "image/png" ? "image/png" : "image/jpeg",
      data: frame.dataBase64,
    });
  }

  // Abort upstream Gemini call immediately if the client disconnects before response completes
  const abortController = new AbortController();
  const onClientClose = () => {
    if (!res.writableEnded) {
      abortController.abort(new Error("Client disconnected"));
    }
  };
  res.on("close", onClientClose);

  const callModel = async (model: AnalyzeModelId) => {
    const ai = getGeminiClient();
    const thinkingLevel = model === FAST_GEMINI_MODEL ? "minimal" : "low";
    return ai.interactions.create(
      {
        model,
        system_instruction: SYSTEM_INSTRUCTION,
        input: inputBlocks,
        generation_config: { thinking_level: thinkingLevel },
        store: false,
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: VIDEO_ANALYSIS_RESPONSE_SCHEMA,
        },
      },
      {
        maxRetries: 0,
        timeout: UPSTREAM_TIMEOUT_MS,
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
      const classified = classifyError(primaryErr);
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
        message: "Gemini returned an empty response. Please try again with a shorter clip.",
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
        message: "Gemini returned malformed JSON. Please retry the analysis.",
      });
      return;
    }

    if (!validateAnalysisPayload(parsed)) {
      logResult(502, "invalid_schema");
      res.status(502).json({
        error: "INVALID_MODEL_SCHEMA",
        message: "Gemini returned an incomplete analysis structure. Please retry the clip.",
      });
      return;
    }

    logResult(200, fallbackUsed ? "fallback=true" : "");
    res.json({
      payload: parsed,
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
    const { status, message } = classifyError(err);
    logResult(status);
    res.status(status).json({
      error:
        status === 429
          ? "RATE_LIMITED"
          : status === 504
            ? "TIMEOUT"
            : status === 403
              ? "AUTH_ERROR"
              : "ANALYSIS_FAILED",
      message:
        status === 429
          ? "Gemini rate limit reached (429). Queue paused to protect quota — retry later or switch to Flash Lite."
          : status === 504
            ? "Analysis timed out on the server. Click Retry to try again — your saved vault is untouched."
            : message,
    });
  } finally {
    res.off("close", onClientClose);
  }
}
