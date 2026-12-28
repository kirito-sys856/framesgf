import type { MoodVector } from "./common.ts";

export type StoryboardNodeType =
  | "root"
  | "scene"
  | "mood"
  | "template"
  | "bundle"
  | "branch"
  | "hook"
  | "audio_cue"
  | "note";

export type StoryboardEdgeRelation =
  | "leads_to"
  | "alternate_path"
  | "uses_template"
  | "sets_mood"
  | "triggered_by"
  | "inspired_by";

export interface StoryboardEdge {
  id: string;
  targetNodeId: string;
  relation: StoryboardEdgeRelation;
  label?: string;
}

// Pure-code local schema (Phase 3 Mind-Map).
// Intentionally has NO Gemini responseSchema to prevent accidental AI calls.
export interface StoryboardNode {
  id: string;
  schemaVersion: "2.0.0";
  nodeType: StoryboardNodeType;
  title: string;
  summary: string;
  position: { x: number; y: number };
  mood?: MoodVector;
  status: "draft" | "approved" | "archived";
  colorToken: string;
  tags: string[];
  links: {
    analysisId?: string;
    templateIds: string[];
    bundleId?: string;
    timelineClipIds: string[];
    sceneRangeMs?: { startMs: number; endMs: number };
  };
  edges: StoryboardEdge[];
  createdAt: string;
  updatedAt: string;
}
