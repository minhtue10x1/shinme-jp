import type { GoogleGenAI } from "@google/genai";

// Cache discovered active models for 10 minutes per serverless instance
let cachedModels: { names: string[]; fetchedAt: number } | null = null;
const MODEL_CACHE_TTL_MS = 10 * 60 * 1000;

/**
 * Dynamically discovers currently active Gemini models via `ai.models.list()`,
 * strictly filtering out retired/deprecated models (`gemini-1.*`, `gemini-2.0-*`,
 * `gemini-2.5-flash*`) and non-content specialized endpoints.
 */
export async function resolveActiveGeminiModels(ai: GoogleGenAI): Promise<string[]> {
  const customPrimary = process.env.GEMINI_MODEL?.trim();
  const now = Date.now();

  if (cachedModels && now - cachedModels.fetchedAt < MODEL_CACHE_TTL_MS) {
    return customPrimary
      ? Array.from(new Set([customPrimary, ...cachedModels.names]))
      : cachedModels.names;
  }

  const discovered: string[] = [];
  try {
    const pager = await ai.models.list();
    for await (const m of pager) {
      const rawName = (m.name || "").replace(/^models\//, "");
      if (!rawName.startsWith("gemini-")) continue;
      // Skip non-text/non-multimodal specialized models (embeddings, image gen, video, tts, live, etc.)
      if (/(embed|image|veo|tts|audio|live|aqa|bisociat|robotics|computer-use|learnlm)/i.test(rawName)) {
        continue;
      }
      // Strictly skip retired/deprecated 1.x / 2.0 / 2.5-flash models
      if (/^gemini-(1\.|2\.0|2\.5-flash)/i.test(rawName)) {
        continue;
      }
      const actions = (m as { supportedActions?: string[] }).supportedActions;
      if (Array.isArray(actions) && actions.length > 0 && !actions.includes("generateContent")) {
        continue;
      }
      discovered.push(rawName);
    }
  } catch (err) {
    console.warn("[gemini-models] ListModels failed, using active defaults:", err);
  }

  const scoreModel = (name: string): number => {
    let score = 0;
    if (name.includes("flash-lite")) score += 30;
    else if (name.includes("flash")) score += 25;
    else if (name.includes("pro")) score += 15;
    if (name.includes("3.8")) score += 10;
    else if (name.includes("3.5")) score += 9;
    else if (name.includes("3.0") || name.includes("3-")) score += 8;
    else if (name.includes("2.5")) score += 5;
    if (name.includes("exp") || name.includes("preview")) score -= 3;
    return score;
  };

  const flashModels = discovered
    .filter((n) => n.includes("flash"))
    .sort((a, b) => scoreModel(b) - scoreModel(a));
  const proModels = discovered
    .filter((n) => n.includes("pro"))
    .sort((a, b) => scoreModel(b) - scoreModel(a));
  const mixedTop = [...flashModels.slice(0, 3), ...proModels.slice(0, 3)];

  const fallbackDefaults = [
    "gemini-3.5-flash-lite",
    "gemini-3.8-flash",
    "gemini-2.5-pro",
  ];

  const finalList = Array.from(
    new Set([
      ...(customPrimary ? [customPrimary] : []),
      ...(mixedTop.length > 0 ? mixedTop : fallbackDefaults),
    ])
  );

  cachedModels = { names: finalList, fetchedAt: now };
  return finalList;
}
