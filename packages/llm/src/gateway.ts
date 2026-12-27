import { createGateway, GatewayError, type GatewayProvider } from "@ai-sdk/gateway";
import {
  APICallError,
  type FilePart,
  generateText,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  Output,
  RetryError,
  type TextPart,
  wrapLanguageModel,
} from "ai";
import { z } from "zod";

import { gatewayOptions } from "./gateway-options";
import type { ExtractionProvider, ExtractionRefusal, ModelRole } from "./provider";
import type { ExtractionPart } from "./request";

export type GatewaySettings = {
  readonly apiKey: string | undefined;
  readonly models: { readonly [Role in ModelRole]?: string | undefined };
  readonly timeoutMs?: number;
  readonly fetch?: typeof globalThis.fetch;
};

export type GatewayModel =
  | { readonly ok: true; readonly model: ReturnType<GatewayProvider> }
  | { readonly ok: false; readonly refusal: "unavailable" };

const BLANK_VERCEL_TOKEN = { "x-vercel-oidc-token": "" };

const SDK_REJECTED_KEY_ERROR_NAMES: ReadonlySet<string> = new Set([
  "GatewayAuthenticationError",
  "GatewayError",
]);

const TIME_LIMIT_ERROR_NAMES: ReadonlySet<string> = new Set(["AbortError", "TimeoutError"]);

const PARTS_NO_EXTRACTION_ASKS_FOR: ReadonlySet<string> = new Set([
  "file",
  "reasoning-file",
  "tool-approval-request",
  "tool-result",
]);

const replyPart = z.union([
  z.looseObject({ type: z.literal("text"), text: z.string() }),
  z.looseObject({
    type: z.string().refine((type) => type !== "text" && !PARTS_NO_EXTRACTION_ASKS_FOR.has(type)),
  }),
]);

const gatewayReply = z.object({
  content: z.array(replyPart),
  finishReason: z.looseObject({ unified: z.string() }),
  usage: z.looseObject({ inputTokens: z.looseObject({}), outputTokens: z.looseObject({}) }),
});

class MalformedReplyError extends Error {}

const isPresent = (value: string | undefined): value is string =>
  value !== undefined && value.trim() !== "";

export function gatewayModel(settings: GatewaySettings, role: ModelRole): GatewayModel {
  const { apiKey, fetch } = settings;
  const modelId = settings.models[role];
  if (!isPresent(apiKey) || !isPresent(modelId)) return { ok: false, refusal: "unavailable" };
  const provider = createGateway({ apiKey, fetch, headers: BLANK_VERCEL_TOKEN });
  return { ok: true, model: provider(modelId) };
}

function toMessagePart(part: ExtractionPart): TextPart | FilePart {
  switch (part.type) {
    case "text":
      return { type: "text", text: part.text };
    case "document":
      return {
        type: "file",
        mediaType: part.mediaType,
        data: { type: "data", data: part.data },
      };
    default: {
      const unknown: never = part;
      return unknown;
    }
  }
}

function refusalOf(error: unknown): ExtractionRefusal | undefined {
  if (NoObjectGeneratedError.isInstance(error) || NoOutputGeneratedError.isInstance(error)) {
    return "invalid_answer";
  }
  const unavailable =
    (error instanceof Error && SDK_REJECTED_KEY_ERROR_NAMES.has(error.name)) ||
    GatewayError.isInstance(error) ||
    APICallError.isInstance(error) ||
    RetryError.isInstance(error) ||
    error instanceof MalformedReplyError ||
    (error instanceof DOMException && TIME_LIMIT_ERROR_NAMES.has(error.name));
  return unavailable ? "unavailable" : undefined;
}

export function gatewayProvider(settings: GatewaySettings): ExtractionProvider {
  return {
    extract: async ({ role, schema, request }) => {
      const handle = gatewayModel(settings, role);
      if (!handle.ok) return handle;
      try {
        const { output } = await generateText({
          model: wrapLanguageModel({
            model: handle.model,
            middleware: {
              wrapGenerate: async ({ doGenerate }) => {
                const reply = await doGenerate();
                if (!gatewayReply.safeParse(reply).success) throw new MalformedReplyError();
                return reply;
              },
            },
          }),
          instructions: request.instructions,
          messages: [{ role: "user", content: request.parts.map(toMessagePart) }],
          output: Output.object<z.output<typeof schema>>({ schema }),
          timeout: settings.timeoutMs,
          telemetry: { isEnabled: false },
          onWarning: () => undefined,
          providerOptions: gatewayOptions(),
        });
        return { ok: true, answer: output };
      } catch (error) {
        const refusal = refusalOf(error);
        if (refusal === undefined) throw error;
        return { ok: false, refusal };
      }
    },
  };
}
