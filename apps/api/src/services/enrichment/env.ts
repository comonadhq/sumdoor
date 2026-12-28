import { gatewayProvider } from "@sumdoor/llm/gateway";

export function enrichmentEnabled() {
  return process.env.SUMDOOR_ENRICHMENT_ENABLED !== "false";
}

export function enrichmentProvider() {
  return gatewayProvider({
    apiKey: process.env.AI_GATEWAY_API_KEY,
    models: { fast: process.env.SUMDOOR_MODEL_FAST?.trim() || "anthropic/claude-haiku-5.5" },
  });
}

export function brandfetchClientId() {
  return process.env.BRANDFETCH_CLIENT_ID?.trim() || undefined;
}
