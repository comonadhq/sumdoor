import { mappingGoldens } from "@sumdoor/import/goldens";
import { type ExtractionProvider, fakeProvider } from "@sumdoor/llm";
import { gatewayProvider } from "@sumdoor/llm/gateway";
import { z } from "zod";

export const extractionEnv = z.object({
  NODE_ENV: z.string().optional(),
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
    return config.NODE_ENV === "production" ? null : fakeProvider(mappingGoldens);
  }
  return gatewayProvider({
    apiKey: config.AI_GATEWAY_API_KEY,
    models: { fast: config.SUMDOOR_MODEL_FAST || "anthropic/claude-haiku-5.5" },
    fetch,
    timeoutMs,
  });
}

export const extractionProvider = createExtractionProvider(process.env);
