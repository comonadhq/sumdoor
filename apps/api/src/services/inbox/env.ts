import { gatewayProvider } from "@sumdoor/llm/gateway";
import { z } from "zod";

const signingKey = z.base64().min(1);

export function inboundKeys(secret: string | undefined): Buffer[] {
  if (!secret?.trim()) return [];
  const keys: Buffer[] = [];
  for (const value of secret.split(",")) {
    const part = value.trim();
    if (!part.startsWith("whsec_")) return [];
    const encoded = signingKey.safeParse(part.slice("whsec_".length));
    if (!encoded.success) return [];
    keys.push(Buffer.from(encoded.data, "base64"));
  }
  return keys;
}

function modelId(fallback: string) {
  return z
    .string()
    .trim()
    .optional()
    .transform((model) => model || fallback)
    .pipe(
      z
        .string()
        .regex(
          /^anthropic\/claude-(?:haiku|sonnet|opus)-(?:5\.(?:[5-9]|[1-9]\d+)|(?:[6-9]|[1-9]\d+)(?:\.\d+)?)$/,
        ),
    );
}

const extractionEnv = z.object({
  SUMDOOR_MODEL_FAST: modelId("anthropic/claude-haiku-5.5"),
  SUMDOOR_MODEL_SMART: modelId("anthropic/claude-sonnet-5.5"),
  AI_GATEWAY_API_KEY: z.string().trim().min(1),
});

export function inboxProvider(
  env: NodeJS.ProcessEnv = process.env,
  fetch?: typeof globalThis.fetch,
  timeoutMs = 8_000,
) {
  const parsed = extractionEnv.safeParse(env);
  if (!parsed.success) return null;
  return gatewayProvider({
    apiKey: parsed.data.AI_GATEWAY_API_KEY,
    models: { fast: parsed.data.SUMDOOR_MODEL_FAST, smart: parsed.data.SUMDOOR_MODEL_SMART },
    timeoutMs,
    fetch,
  });
}
