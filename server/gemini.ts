import { GoogleGenAI } from "@google/genai";

export const DEFAULT_GEMINI_MODEL = "gemini-helium";
export const FAST_GEMINI_MODEL = "gemini-3.5-flash-lite";
export type AnalyzeModelId = typeof DEFAULT_GEMINI_MODEL | typeof FAST_GEMINI_MODEL;
export const ALLOWED_ANALYZE_MODELS = new Set<string>([DEFAULT_GEMINI_MODEL, FAST_GEMINI_MODEL]);

export function isGeminiConfigured(): boolean {
  const key = process.env.GEMINI_API_KEY?.trim();
  return Boolean(key && key !== "MY_GEMINI_API_KEY");
}

let cachedClient: GoogleGenAI | null = null;
let cachedKey = "";

export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    throw new Error("GEMINI_API_KEY is not configured in server secrets.");
  }
  if (!cachedClient || cachedKey !== apiKey) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
    cachedKey = apiKey;
  }
  return cachedClient;
}
