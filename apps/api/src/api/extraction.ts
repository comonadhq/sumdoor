import { mappingGoldens } from "@sumdoor/import/goldens";
import { type ExtractionProvider, fakeProvider } from "@sumdoor/llm";
import { gatewayProvider } from "@sumdoor/llm/gateway";
import { z } from "zod";

export const extractionEnv = z.object({
  NODE_ENV: z.string().optional(),
  FLY_APP_NAME: z.string().trim().optional(),
  SUMDOOR_MODEL_FAST: z.string().trim().optional(),
  AI_GATEWAY_API_KEY: z.string().trim().optional(),
});

export function createExtractionProvider(
  env: z.input<typeof extractionEnv>,
  fetch?: typeof globalThis.fetch,
  timeoutMs = 8_000,
): ExtractionProvider | null {
  const config = extractionEnv.parse(env);
  if (!config.AI_GATEWAY_API_KEY) {
    const replayGoldens =
      config.NODE_ENV !== "production" ||
      config.FLY_APP_NAME === "sumdoor-api-staging" ||
      /^sumdoor-api-pr-[a-z0-9-]+$/i.test(config.FLY_APP_NAME ?? "");
    return replayGoldens ? fakeProvider(mappingGoldens) : null;
  }
  return gatewayProvider({
    apiKey: config.AI_GATEWAY_API_KEY,
    models: { fast: config.SUMDOOR_MODEL_FAST || "anthropic/claude-haiku-5.5" },
    fetch,
    timeoutMs,
  });
}

export const extractionProvider = createExtractionProvider(process.env);
