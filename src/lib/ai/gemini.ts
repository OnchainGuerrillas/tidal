import "server-only";

import { createGoogleGenerativeAI } from "@ai-sdk/google";

export const TIDAL_AI_MODEL_MODES = ["fast", "deep"] as const;
export type TidalAiModelMode = (typeof TIDAL_AI_MODEL_MODES)[number];

export const TIDAL_GEMINI_MODELS: Record<TidalAiModelMode, string> = {
  // Default: fast, cost-efficient Gemini 4 Hydrogen ($1.50/$7.50 per 1M tokens)
  fast: "gemini-4-hydrogen",
  // Deep strategy reasoning: Gemini 4 Neon ($3.00/$15.00 per 1M tokens)
  deep: "gemini-4-neon",
};

export function getGeminiApiKey(): string | null {
  const key =
    process.env.GEMINI_API_KEY?.trim() ||
    process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() ||
    "";
  return key.length > 0 ? key : null;
}

export function resolveTidalGeminiModel(mode: TidalAiModelMode = "fast") {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error(
      "Gemini API key is not configured. Set GEMINI_API_KEY or GOOGLE_GENERATIVE_AI_API_KEY in .env.local.",
    );
  }
  const google = createGoogleGenerativeAI({ apiKey });
  const envOverride = process.env.TIDAL_AI_MODEL?.trim();
  const modelId =
    mode === "deep"
      ? TIDAL_GEMINI_MODELS.deep
      : envOverride || TIDAL_GEMINI_MODELS.fast;
  return {
    model: google(modelId),
    modelId,
  };
}
