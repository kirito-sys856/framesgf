import type { Request, Response } from "express";
import { TIMELINE_PATCH_RESPONSE_SCHEMA } from "../../src/schemas/timeline.ts";
import type { TimelinePatch, TimelinePatchOpType, TimelineState } from "../../src/schemas/timeline.ts";
import type { PairedBundle, TemplateItem } from "../../src/schemas/template.ts";
import { DEFAULT_GEMINI_MODEL, getGeminiClient, isGeminiConfigured } from "../gemini.ts";

const EDITOR_PATCH_TIMEOUT_MS = 30_000;
const MAX_PROMPT_CHARS = 2_000;

const ALLOWED_OP_TYPES = new Set<TimelinePatchOpType>([
  "add_track",
  "remove_track",
  "add_clip",
  "remove_clip",
  "move_clip",
  "trim_clip",
  "split_clip",
  "update_clip_params",
  "apply_template",
  "set_transition",
  "set_filter",
  "add_audio_cue",
  "set_duration",
]);

interface EditorPatchRequestBody {
  prompt?: string;
  timelineState?: TimelineState;
  templates?: Array<Pick<TemplateItem, "id" | "name" | "category" | "defaultDurationMs" | "moodTags">>;
  bundles?: Array<Pick<PairedBundle, "id" | "name" | "moodTags">>;
}

const SYSTEM_INSTRUCTION = `You are FrameVault's Chat Auto-Editor.
Translate the user's plain-English timeline editing command into a strict TimelinePatch JSON matching the provided schema.

Rules:
1. Always echo the exact baseRevision from the provided TimelineState.
2. Reference ONLY existing track IDs, clip IDs, and template IDs from the provided context (unless adding a new clip).
3. Respect user-locked fields listed on each clip: only include a locked field in overrides if the user explicitly asked to change that exact property (our pure-code validator will still require user confirmation).
4. Set isDestructive: true for remove_clip or remove_track operations.
5. Keep timestamps (startMs, endMs, splitAtMs, durationMs) within 0..durationMs and realistic (minimum clip length 150ms).
6. Use typed overrides sub-objects (typographyParams, filterParams, motionParams, audioParams) with null for untouched fields.
7. Give every operation a unique short opId (e.g., "op_1", "op_2").`;

function classifyPatchError(err: unknown): { status: number; code: string; message: string } {
  const raw = err instanceof Error ? err.message : "Failed to generate timeline patch.";
  if (/429|RESOURCE_EXHAUSTED|rate limit/i.test(raw)) {
    return {
      status: 429,
      code: "RATE_LIMITED",
      message: "Gemini rate limit reached (429). Wait a moment before retrying the Chat Editor.",
    };
  }
  if (/timeout|ETIMEDOUT|AbortError|aborted/i.test(raw)) {
    return {
      status: 504,
      code: "TIMEOUT",
      message: "Chat Auto-Editor timed out after 30s. Click Preview AI patch to retry.",
    };
  }
  if (/401|403|API_KEY_INVALID|PERMISSION_DENIED/i.test(raw)) {
    return {
      status: 403,
      code: "AUTH_ERROR",
      message: "Check your GEMINI_API_KEY in Settings > Secrets.",
    };
  }
  return { status: 500, code: "PATCH_FAILED", message: raw };
}

function isValidOperationsArray(ops: unknown): ops is Array<Record<string, unknown>> {
  if (!Array.isArray(ops)) return false;
  return ops.every(
    (op) =>
      op !== null &&
      typeof op === "object" &&
      typeof (op as Record<string, unknown>).type === "string" &&
      ALLOWED_OP_TYPES.has((op as Record<string, unknown>).type as TimelinePatchOpType)
  );
}

export async function handleEditorPatch(req: Request, res: Response): Promise<void> {
  const startedAt = Date.now();
  let opsCount = 0;

  const logResult = (status: number | string, extra = "") => {
    console.log(
      `[editor/patch] model=${DEFAULT_GEMINI_MODEL} ops=${opsCount} status=${status} ms=${Date.now() - startedAt}${extra ? ` ${extra}` : ""}`
    );
  };

  if (!isGeminiConfigured()) {
    logResult(503, "missing_key");
    res.status(503).json({
      error: "GEMINI_API_KEY_MISSING",
      message: "Add GEMINI_API_KEY in Settings > Secrets to use the Chat Auto-Editor.",
    });
    return;
  }

  const body = req.body as EditorPatchRequestBody | undefined;
  const rawPrompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
  const state = body?.timelineState;

  if (!rawPrompt || !state || !Array.isArray(state.tracks)) {
    logResult(400, "invalid_request");
    res.status(400).json({
      error: "INVALID_REQUEST",
      message: "Provide a non-empty prompt and current timelineState.",
    });
    return;
  }

  if (rawPrompt.length > MAX_PROMPT_CHARS) {
    logResult(400, "prompt_too_long");
    res.status(400).json({
      error: "PROMPT_TOO_LONG",
      message: `Editing prompt must be ${MAX_PROMPT_CHARS} characters or fewer.`,
    });
    return;
  }

  const prompt = rawPrompt.slice(0, MAX_PROMPT_CHARS);

  const compactTimeline = {
    revision: state.revision,
    durationMs: state.durationMs,
    tracks: state.tracks.map((t) => ({
      id: t.id,
      kind: t.kind,
      name: t.name,
      locked: t.locked,
      clips: t.clips.map((c) => ({
        id: c.id,
        label: c.label,
        startMs: c.startMs,
        endMs: c.endMs,
        templateId: c.templateId ?? null,
        lockedFields: c.lockedFields,
        params: c.params,
      })),
    })),
  };

  const contextText = [
    `User Editing Command: "${prompt}"`,
    ``,
    `Current TimelineState (baseRevision = ${state.revision}):`,
    JSON.stringify(compactTimeline),
    ``,
    `Available Vault Templates:`,
    JSON.stringify((body?.templates ?? []).slice(0, 40)),
    ``,
    `Return ONLY a valid TimelinePatch JSON object.`,
  ].join("\n");

  const abortController = new AbortController();
  const onClientClose = () => {
    if (!res.writableEnded) {
      abortController.abort(new Error("Client disconnected"));
    }
  };
  res.on("close", onClientClose);

  try {
    const ai = getGeminiClient();
    const interaction = await ai.interactions.create(
      {
        model: DEFAULT_GEMINI_MODEL,
        system_instruction: SYSTEM_INSTRUCTION,
        input: contextText,
        generation_config: { thinking_level: "low" },
        store: false,
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: TIMELINE_PATCH_RESPONSE_SCHEMA,
        },
      },
      {
        maxRetries: 0,
        timeout: EDITOR_PATCH_TIMEOUT_MS,
        signal: abortController.signal,
      }
    );

    if (abortController.signal.aborted || res.writableEnded) {
      logResult("aborted");
      return;
    }

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      logResult(502, "empty_output");
      res.status(502).json({
        error: "EMPTY_MODEL_OUTPUT",
        message: "Gemini returned an empty patch response.",
      });
      return;
    }

    let parsed: Omit<
      TimelinePatch,
      "patchId" | "schemaVersion" | "source" | "destructive" | "requiresApproval" | "approvalReasons" | "createdAt"
    >;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      logResult(502, "invalid_json");
      res.status(502).json({
        error: "INVALID_MODEL_JSON",
        message: "Gemini returned malformed patch JSON.",
      });
      return;
    }

    if (!parsed || typeof parsed !== "object" || !isValidOperationsArray(parsed.operations)) {
      logResult(502, "invalid_operations");
      res.status(502).json({
        error: "INVALID_MODEL_SCHEMA",
        message: "Gemini returned an invalid TimelinePatch operations list. Please retry.",
      });
      return;
    }

    opsCount = parsed.operations.length;

    const normalizedPatch: TimelinePatch = {
      patchId: `patch_ai_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      schemaVersion: "2.0.0",
      baseRevision:
        typeof parsed.baseRevision === "number" ? parsed.baseRevision : state.revision,
      source: "ai_chat",
      summary: typeof parsed.summary === "string" ? parsed.summary : prompt.slice(0, 80),
      reasoning: typeof parsed.reasoning === "string" ? parsed.reasoning : undefined,
      destructive: parsed.operations.some(
        (op) => op.isDestructive || op.type === "remove_clip" || op.type === "remove_track"
      ),
      requiresApproval: true, // Always preview & require explicit confirmation before applying AI edits
      approvalReasons: [],
      affectedTrackIds: Array.isArray(parsed.affectedTrackIds) ? parsed.affectedTrackIds : [],
      affectedClipIds: Array.isArray(parsed.affectedClipIds) ? parsed.affectedClipIds : [],
      operations: parsed.operations.map((op, i) => ({
        ...op,
        opId: typeof op.opId === "string" && op.opId ? op.opId : `op_ai_${i + 1}`,
        targetTrackId: op.targetTrackId ?? undefined,
        targetClipId: op.targetClipId ?? undefined,
        templateId: op.templateId ?? undefined,
        startMs: typeof op.startMs === "number" ? op.startMs : undefined,
        endMs: typeof op.endMs === "number" ? op.endMs : undefined,
        splitAtMs: typeof op.splitAtMs === "number" ? op.splitAtMs : undefined,
        durationMs: typeof op.durationMs === "number" ? op.durationMs : undefined,
        trackKind: op.trackKind ?? undefined,
        label: op.label ?? undefined,
        mergeMode: op.mergeMode ?? undefined,
        unsetKeys: Array.isArray(op.unsetKeys) ? op.unsetKeys : undefined,
        overrides: op.overrides ?? undefined,
        isDestructive: Boolean(op.isDestructive || op.type === "remove_clip" || op.type === "remove_track"),
      })),
      createdAt: new Date().toISOString(),
    };

    logResult(200);
    res.json({ patch: normalizedPatch });
  } catch (err: unknown) {
    if (abortController.signal.aborted || res.writableEnded) {
      logResult("aborted");
      return;
    }
    const classified = classifyPatchError(err);
    logResult(classified.status);
    res.status(classified.status).json({
      error: classified.code,
      message: classified.message,
    });
  } finally {
    res.off("close", onClientClose);
  }
}
