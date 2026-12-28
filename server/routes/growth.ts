import type { Request, Response } from "express";
import {
  REEL_PACK_RESPONSE_SCHEMA,
  YT_TO_SKILL_RESPONSE_SCHEMA,
} from "../../src/schemas/growth.ts";
import type { EditingSkillCard, ReelPack } from "../../src/schemas/growth.ts";
import { DEFAULT_GEMINI_MODEL, getGeminiClient, isGeminiConfigured } from "../gemini.ts";

const GROWTH_TIMEOUT_MS = 45_000;
const MAX_TRANSCRIPT_CHARS = 24_000;

interface ReelPackRequestBody {
  bundleName?: string;
  moodTags?: string[];
  durationMs?: number;
  pacingCutPerMin?: number | null;
  paletteHex?: string[];
  sampleText?: string;
  topic?: string;
  lockedFormula?: {
    id: string;
    name: string;
    pattern: string;
    example: string;
  } | null;
}

interface YtToSkillRequestBody {
  transcript?: string;
  title?: string;
  url?: string;
}

const REEL_PACK_SYSTEM_INSTRUCTION = `You are FrameVault's Reel strategist.
Write sharp, natural, human-sounding packaging for short-form video edits.
Rules:
1. Return strictly valid JSON matching the schema.
2. Provide exactly 3 hook suggestions scored 0-100. If a lockedFormula is provided, make hook #1 follow that exact formulaId and pattern closely.
3. Align timedBeatSheet strictly inside 0..durationMs with sequential, non-overlapping beats.
4. Keep readyCaption crisp and human: NEVER use "it's not just X, it's Y", rule-of-three triads, "in this video" / "watch till the end", emoji bullet lists, 3+ ALL-CAPS shouted words, or follow/like bait ("follow for more", "double tap"). Vary sentence lengths naturally.
5. Return at most 5 specific, niche hashtags.
6. Cover text idea must be 2 to 5 words. Never invent URLs or fake view counts.`;

const YT_TO_SKILL_SYSTEM_INSTRUCTION = `You are FrameVault's tutorial distiller.
Strip filler narration, sponsor reads, greetings, and repetition from a raw YouTube editing transcript and extract a concise, reusable Editing Skill Card as strict JSON matching the schema.
Rules:
1. slug must be lowercase hyphenated (e.g. "split-blur-lyric-stack").
2. description must start with an action verb.
3. steps must be concrete, imperative editing instructions in execution order (no timestamps unless critical to technique).
4. frameVaultTip must explain how to apply this technique in a short-form edit or timeline template.
5. Do not invent external URLs, sponsor links, or software claims absent from the transcript.`;

function classifyGrowthError(err: unknown): { status: number; code: string; message: string } {
  const raw = err instanceof Error ? err.message : "Gemini request failed.";
  if (/429|RESOURCE_EXHAUSTED|rate limit/i.test(raw)) {
    return {
      status: 429,
      code: "RATE_LIMITED",
      message: "Gemini rate limit reached (429). Wait a moment and click Retry.",
    };
  }
  if (/timeout|ETIMEDOUT|AbortError|aborted/i.test(raw)) {
    return {
      status: 504,
      code: "TIMEOUT",
      message: "Request timed out. Click Retry to try again.",
    };
  }
  if (/401|403|API_KEY_INVALID|PERMISSION_DENIED/i.test(raw)) {
    return {
      status: 403,
      code: "AUTH_ERROR",
      message: "Check your GEMINI_API_KEY in Settings > Secrets.",
    };
  }
  return { status: 500, code: "GROWTH_FAILED", message: raw };
}

function sanitizeHttpUrl(raw?: string): string | undefined {
  if (!raw || typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export async function handleGenerateReelPack(req: Request, res: Response): Promise<void> {
  const startedAt = Date.now();
  const log = (status: number | string) => {
    console.log(`[growth/reel-pack] model=${DEFAULT_GEMINI_MODEL} status=${status} ms=${Date.now() - startedAt}`);
  };

  if (!isGeminiConfigured()) {
    log(503);
    res.status(503).json({
      error: "GEMINI_API_KEY_MISSING",
      message: "Add GEMINI_API_KEY in Settings > Secrets to generate Reel Packs.",
    });
    return;
  }

  const body = req.body as ReelPackRequestBody | undefined;
  if (!body || typeof body.durationMs !== "number" || body.durationMs <= 0) {
    log(400);
    res.status(400).json({
      error: "INVALID_REQUEST",
      message: "Provide a bundle or analysis duration (durationMs > 0).",
    });
    return;
  }

  const durationMs = Math.max(2000, Math.min(180_000, Math.round(body.durationMs)));
  const contextLines = [
    `Bundle / Analysis: ${String(body.bundleName || "Untitled Edit").slice(0, 120)}`,
    `Duration: ${durationMs} ms`,
    `Mood Tags: ${Array.isArray(body.moodTags) && body.moodTags.length > 0 ? body.moodTags.slice(0, 8).join(", ") : "editorial"}`,
    `Pacing: ${typeof body.pacingCutPerMin === "number" ? `${body.pacingCutPerMin} cuts/min` : "not specified"}`,
    `Palette: ${Array.isArray(body.paletteHex) && body.paletteHex.length > 0 ? body.paletteHex.slice(0, 6).join(", ") : "none provided"}`,
    body.sampleText ? `Sample On-Screen Text / Lyrics: "${String(body.sampleText).slice(0, 300)}"` : "",
    body.topic ? `User Topic / Note: "${String(body.topic).slice(0, 400)}"` : "",
    body.lockedFormula
      ? `LOCKED HOOK FORMULA (use for hook #1): id="${body.lockedFormula.id}", name="${body.lockedFormula.name}", pattern="${body.lockedFormula.pattern}", example="${body.lockedFormula.example}"`
      : "No locked formula — pick 3 distinct strong hook formulas (e.g. hf_01..hf_26).",
  ].filter(Boolean);

  const abortController = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) abortController.abort(new Error("Client disconnected"));
  };
  res.on("close", onClose);

  try {
    const ai = getGeminiClient();
    const interaction = await ai.interactions.create(
      {
        model: DEFAULT_GEMINI_MODEL,
        system_instruction: REEL_PACK_SYSTEM_INSTRUCTION,
        input: contextLines.join("\n"),
        generation_config: { thinking_level: "low" },
        store: false,
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: REEL_PACK_RESPONSE_SCHEMA,
        },
      },
      {
        maxRetries: 0,
        timeout: GROWTH_TIMEOUT_MS,
        signal: abortController.signal,
      }
    );

    if (abortController.signal.aborted || res.writableEnded) {
      log("aborted");
      return;
    }

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      log(502);
      res.status(502).json({
        error: "EMPTY_MODEL_OUTPUT",
        message: "Gemini returned an empty Reel Pack. Please retry.",
      });
      return;
    }

    let parsed: Partial<ReelPack>;
    try {
      parsed = JSON.parse(rawText) as Partial<ReelPack>;
    } catch {
      log(502);
      res.status(502).json({
        error: "INVALID_MODEL_JSON",
        message: "Gemini returned malformed JSON. Please retry.",
      });
      return;
    }

    if (!Array.isArray(parsed.hooks) || !Array.isArray(parsed.timedBeatSheet) || typeof parsed.readyCaption !== "string") {
      log(502);
      res.status(502).json({
        error: "INVALID_MODEL_SCHEMA",
        message: "Incomplete Reel Pack returned. Please retry.",
      });
      return;
    }

    const normalized: ReelPack = {
      hooks: parsed.hooks.slice(0, 3).map((h, i) => ({
        formulaId: typeof h.formulaId === "string" && h.formulaId.trim() ? h.formulaId.trim() : `hf_0${i + 1}`,
        hookText: String(h.hookText ?? "").trim(),
        score: Math.max(0, Math.min(100, Math.round(Number(h.score ?? 70)))),
        whyItWorks: String(h.whyItWorks ?? "").trim(),
      })),
      timedBeatSheet: parsed.timedBeatSheet.map((b) => ({
        startMs: Math.max(0, Math.min(durationMs, Math.round(Number(b.startMs ?? 0)))),
        endMs: Math.max(0, Math.min(durationMs, Math.round(Number(b.endMs ?? durationMs)))),
        visualCue: String(b.visualCue ?? "").trim(),
        onScreenText: String(b.onScreenText ?? "").trim(),
      })),
      readyCaption: parsed.readyCaption.trim(),
      hashtags: (Array.isArray(parsed.hashtags) ? parsed.hashtags : [])
        .slice(0, 5)
        .map((t) => String(t).trim())
        .filter(Boolean)
        .map((t) => (t.startsWith("#") ? t : `#${t.replace(/\s+/g, "")}`)),
      coverTextIdea: String(parsed.coverTextIdea ?? "Hold the Cut").trim().slice(0, 60),
    };

    log(200);
    res.json({ pack: normalized });
  } catch (err: unknown) {
    if (abortController.signal.aborted || res.writableEnded) {
      log("aborted");
      return;
    }
    const classified = classifyGrowthError(err);
    log(classified.status);
    res.status(classified.status).json({ error: classified.code, message: classified.message });
  } finally {
    res.off("close", onClose);
  }
}

export async function handleYtToSkill(req: Request, res: Response): Promise<void> {
  const startedAt = Date.now();
  const log = (status: number | string) => {
    console.log(`[growth/yt-to-skill] model=${DEFAULT_GEMINI_MODEL} status=${status} ms=${Date.now() - startedAt}`);
  };

  if (!isGeminiConfigured()) {
    log(503);
    res.status(503).json({
      error: "GEMINI_API_KEY_MISSING",
      message: "Add GEMINI_API_KEY in Settings > Secrets to convert transcripts into Skill Cards.",
    });
    return;
  }

  const body = req.body as YtToSkillRequestBody | undefined;
  const transcript = typeof body?.transcript === "string" ? body.transcript.trim() : "";
  if (transcript.length < 20) {
    log(400);
    res.status(400).json({
      error: "INVALID_REQUEST",
      message: "Paste at least a short editing tutorial transcript (20+ characters).",
    });
    return;
  }

  const clippedTranscript = transcript.slice(0, MAX_TRANSCRIPT_CHARS);
  const safeTitle = typeof body?.title === "string" ? body.title.trim().slice(0, 140) : "";
  const safeUrl = sanitizeHttpUrl(body?.url);

  const promptText = [
    safeTitle ? `Tutorial Title: ${safeTitle}` : "",
    `Raw Transcript (strip all filler narration):`,
    clippedTranscript,
  ]
    .filter(Boolean)
    .join("\n\n");

  const abortController = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) abortController.abort(new Error("Client disconnected"));
  };
  res.on("close", onClose);

  try {
    const ai = getGeminiClient();
    const interaction = await ai.interactions.create(
      {
        model: DEFAULT_GEMINI_MODEL,
        system_instruction: YT_TO_SKILL_SYSTEM_INSTRUCTION,
        input: promptText,
        generation_config: { thinking_level: "low" },
        store: false,
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: YT_TO_SKILL_RESPONSE_SCHEMA,
        },
      },
      {
        maxRetries: 0,
        timeout: GROWTH_TIMEOUT_MS,
        signal: abortController.signal,
      }
    );

    if (abortController.signal.aborted || res.writableEnded) {
      log("aborted");
      return;
    }

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      log(502);
      res.status(502).json({
        error: "EMPTY_MODEL_OUTPUT",
        message: "Gemini returned an empty Skill Card. Please retry.",
      });
      return;
    }

    let parsed: Partial<EditingSkillCard>;
    try {
      parsed = JSON.parse(rawText) as Partial<EditingSkillCard>;
    } catch {
      log(502);
      res.status(502).json({
        error: "INVALID_MODEL_JSON",
        message: "Gemini returned malformed JSON. Please retry.",
      });
      return;
    }

    if (typeof parsed.title !== "string" || !Array.isArray(parsed.steps) || parsed.steps.length === 0) {
      log(502);
      res.status(502).json({
        error: "INVALID_MODEL_SCHEMA",
        message: "Incomplete Skill Card returned. Please retry.",
      });
      return;
    }

    const rawSlug = typeof parsed.slug === "string" ? parsed.slug : parsed.title;
    const slug =
      rawSlug
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 64) || "editing-skill";

    const skill: Omit<EditingSkillCard, "id" | "createdAt"> = {
      slug,
      title: parsed.title.trim(),
      description: String(parsed.description ?? "").trim(),
      prerequisites: Array.isArray(parsed.prerequisites)
        ? parsed.prerequisites.map((p) => String(p).trim()).filter(Boolean)
        : [],
      steps: parsed.steps.map((s) => String(s).trim()).filter(Boolean),
      frameVaultTip: String(parsed.frameVaultTip ?? "").trim(),
      troubleshooting: Array.isArray(parsed.troubleshooting)
        ? parsed.troubleshooting.map((t) => String(t).trim()).filter(Boolean)
        : [],
      ...(safeTitle ? { sourceTitle: safeTitle } : {}),
      ...(safeUrl ? { sourceUrl: safeUrl } : {}),
    };

    log(200);
    res.json({ skill });
  } catch (err: unknown) {
    if (abortController.signal.aborted || res.writableEnded) {
      log("aborted");
      return;
    }
    const classified = classifyGrowthError(err);
    log(classified.status);
    res.status(classified.status).json({ error: classified.code, message: classified.message });
  } finally {
    res.off("close", onClose);
  }
}
