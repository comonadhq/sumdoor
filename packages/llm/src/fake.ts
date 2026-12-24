import { z } from "zod";

import type { AnswerSchema, ExtractionProvider } from "./provider";
import { type ExtractionPart, type ExtractionRequest, extractionRequestSchema } from "./request";

export const goldenSchema = z.strictObject({
  request: extractionRequestSchema,
  answer: z.json(),
});

export type Golden = Readonly<z.infer<typeof goldenSchema>>;

function partKey(part: ExtractionPart): readonly string[] {
  switch (part.type) {
    case "text":
      return [part.type, part.text];
    case "document":
      return [part.type, part.mediaType, part.data];
    default: {
      const unknown: never = part;
      return unknown;
    }
  }
}

function requestKey(request: ExtractionRequest): string {
  return JSON.stringify([request.instructions, request.parts.map(partKey)]);
}

function throwUnlessJsonSchemaExpresses(schema: AnswerSchema): void {
  z.toJSONSchema(schema, { target: "draft-7", io: "input", reused: "inline" });
}

export function fakeProvider(goldens: readonly Golden[]): ExtractionProvider {
  const answers = new Map(goldens.map(({ request, answer }) => [requestKey(request), answer]));
  if (answers.size !== goldens.length) {
    throw new Error("fakeProvider: two goldens hold the same request");
  }
  return {
    extract: async ({ schema, request }) => {
      throwUnlessJsonSchemaExpresses(schema);
      const key = requestKey(request);
      if (!answers.has(key)) return { ok: false, refusal: "no_golden" };
      const parsed = await schema.safeParseAsync(answers.get(key));
      return parsed.success
        ? { ok: true, answer: parsed.data }
        : { ok: false, refusal: "invalid_answer" };
    },
  };
}
