import type { Request, Response } from "express";
import { VIDEO_ANALYSIS_RESPONSE_SCHEMA } from "../../src/schemas/videoAnalysis.ts";
import type { VideoLocalStats } from "../../src/schemas/videoAnalysis.ts";
import { DEFAULT_GEMINI_MODEL, getGeminiClient, isGeminiConfigured } from "../gemini.ts";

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
}

const SYSTEM_INSTRUCTION = `You are FrameVault's video reverse-engineering engine.
Analyze the provided low-FPS adaptive frame sequence from a short video clip and extract ONLY semantic creative attributes as strict JSON matching the provided schema.

Guardrails:
1. Do NOT invent durationMs, aspectRatio, sceneCutsMs, pacingCutPerMin, or dominantPaletteHex—those are computed deterministically outside this prompt and provided only as read-only context.
2. For fine-grained numeric estimates where visual evidence is insufficient (fontConfidence, springConfig, keyframes, targetLufs, tableHeaders), return null instead of guessing.
3. For typography, capture visible headlines/captions with clean colorHex, stroke/shadow/backgroundBox when present, fontCategory, and normalized bounds (0..1).
4. For layouts, specify canonical rowHeights and colWidths proportional arrays and cells with row/col/rowSpan/colSpan/role/zIndex (do NOT compute pixel rects).
5. For sfxCues, align cues with visible cuts/text pops/motion peaks and include descriptive searchKeywords suitable for Freesound or Pixabay Audio lookup. Because you are inspecting sampled visual frames without an audio track, NEVER claim a visual prop (like a clock, vinyl record, or moving text) produced an audible SFX—always set source to "suggested_for_visual" for visual-paired audio ideas. Only use source: "detected" if audio evidence was actually provided and heard.
6. Return atmosphere with bedType, reverbTail, ambientKeywords, and a 4–8 point energyCurve (0..1).`;

export async function handleAnalyzeVideo(req: Request, res: Response): Promise<void> {
  if (!isGeminiConfigured()) {
    res.status(503).json({
      error: "GEMINI_API_KEY_MISSING",
      message: "Add GEMINI_API_KEY in Settings > Secrets to run video analysis.",
    });
    return;
  }

  const body = req.body as AnalyzeRequestBody | undefined;
  if (!body || !Array.isArray(body.frames) || body.frames.length === 0 || !body.localStats) {
    res.status(400).json({
      error: "INVALID_REQUEST",
      message: "Request must include localStats and at least one extracted frame.",
    });
    return;
  }

  // Cap frame count (allowing up to 36 frames for <25s 2 FPS coverage) and validate base64 payloads defensively
  const safeFrames = body.frames.slice(0, 36).filter(
    (f) =>
      typeof f.dataBase64 === "string" &&
      f.dataBase64.length > 0 &&
      typeof f.timestampMs === "number" &&
      Number.isFinite(f.timestampMs)
  );

  if (safeFrames.length === 0) {
    res.status(400).json({
      error: "INVALID_FRAMES",
      message: "No valid image frames were provided for analysis.",
    });
    return;
  }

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

  try {
    const ai = getGeminiClient();
    const interaction = await ai.interactions.create({
      model: DEFAULT_GEMINI_MODEL,
      system_instruction: SYSTEM_INSTRUCTION,
      input: inputBlocks,
      store: false,
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: VIDEO_ANALYSIS_RESPONSE_SCHEMA,
      },
    });

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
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
      res.status(502).json({
        error: "INVALID_MODEL_JSON",
        message: "Gemini returned malformed JSON. Please retry the analysis.",
      });
      return;
    }

    const obj = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
    const hasRequiredShape =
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
      Array.isArray(obj.sfxCues);

    if (!hasRequiredShape) {
      res.status(502).json({
        error: "INVALID_MODEL_SCHEMA",
        message: "Gemini returned an incomplete analysis structure. Please retry the clip.",
      });
      return;
    }

    res.json({ payload: parsed });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to analyze video with Gemini.";
    const status = /429|RESOURCE_EXHAUSTED|rate limit/i.test(message)
      ? 429
      : /timeout|ETIMEDOUT|AbortError/i.test(message)
        ? 504
        : /401|403|API_KEY_INVALID|PERMISSION_DENIED/i.test(message)
          ? 403
          : 500;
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
          ? "Gemini rate limit reached (429). Wait a few seconds and click Retry — your saved vault is untouched."
          : status === 504
            ? "Analysis timed out on the server. Click Retry to try again — your saved vault is untouched."
            : message,
    });
  }
}
