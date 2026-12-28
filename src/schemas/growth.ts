export interface HookFormula {
  id: string;
  name: string;
  pattern: string;
  bestForMoods: string[];
  example: string;
}

export interface ReelHookSuggestion {
  formulaId: string;
  hookText: string;
  score: number; // 0..100
  whyItWorks: string;
}

export interface TimedBeat {
  startMs: number;
  endMs: number;
  visualCue: string;
  onScreenText: string;
}

export interface ReelPack {
  hooks: ReelHookSuggestion[];
  timedBeatSheet: TimedBeat[];
  readyCaption: string;
  hashtags: string[]; // <= 5 targeted hashtags
  coverTextIdea: string; // short 2-5 word cover/thumbnail title
}

export interface EditingSkillCard {
  id: string;
  slug: string;
  title: string;
  description: string;
  prerequisites: string[];
  steps: string[];
  frameVaultTip: string;
  troubleshooting: string[];
  sourceTitle?: string;
  sourceUrl?: string;
  createdAt: string;
}

export interface SwipeEntry {
  id: string;
  title: string;
  medianViews: number;
  reelViews: number;
  outlierMultiple: number;
  formulaId?: string;
  notes: string;
  createdAt: string;
}

export const REEL_PACK_RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    hooks: {
      type: "array",
      description: "Exactly 3 scored Reel hook options tailored to the edit mood and duration.",
      items: {
        type: "object",
        properties: {
          formulaId: { type: "string" },
          hookText: { type: "string" },
          score: { type: "integer" },
          whyItWorks: { type: "string" },
        },
        required: ["formulaId", "hookText", "score", "whyItWorks"],
      },
    },
    timedBeatSheet: {
      type: "array",
      description: "Sequential visual and text beats spanning 0 to durationMs.",
      items: {
        type: "object",
        properties: {
          startMs: { type: "integer" },
          endMs: { type: "integer" },
          visualCue: { type: "string" },
          onScreenText: { type: "string" },
        },
        required: ["startMs", "endMs", "visualCue", "onScreenText"],
      },
    },
    readyCaption: {
      type: "string",
      description: "Natural human-sounding caption without clichés, hype, emoji bullet lists, or follow bait.",
    },
    hashtags: {
      type: "array",
      description: "Up to 5 targeted niche hashtags without spam tags.",
      items: { type: "string" },
    },
    coverTextIdea: {
      type: "string",
      description: "Short 2 to 5 word thumbnail or cover frame title.",
    },
  },
  required: ["hooks", "timedBeatSheet", "readyCaption", "hashtags", "coverTextIdea"],
} as const;

export const YT_TO_SKILL_RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    slug: {
      type: "string",
      description: "Lowercase hyphenated identifier, e.g. kinetic-word-pop-sync.",
    },
    title: { type: "string" },
    description: {
      type: "string",
      description: "Concise action-verb summary of what this editing skill accomplishes.",
    },
    prerequisites: {
      type: "array",
      items: { type: "string" },
    },
    steps: {
      type: "array",
      description: "Imperative, concrete step-by-step instructions stripped of filler narration.",
      items: { type: "string" },
    },
    frameVaultTip: {
      type: "string",
      description: "How to apply this technique inside an edit or timeline template.",
    },
    troubleshooting: {
      type: "array",
      items: { type: "string" },
    },
  },
  required: [
    "slug",
    "title",
    "description",
    "prerequisites",
    "steps",
    "frameVaultTip",
    "troubleshooting",
  ],
} as const;
