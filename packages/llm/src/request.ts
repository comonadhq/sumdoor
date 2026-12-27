import { z } from "zod";

const textPart = z.strictObject({ type: z.literal("text"), text: z.string() });

const documentPart = z.strictObject({
  type: z.literal("document"),
  mediaType: z.string().regex(/^[a-z]+\/[a-z0-9.+-]+$/),
  data: z.base64(),
});

export const extractionRequestSchema = z.strictObject({
  instructions: z.string(),
  parts: z.array(z.discriminatedUnion("type", [textPart, documentPart])).readonly(),
});

export type ExtractionRequest = Readonly<z.infer<typeof extractionRequestSchema>>;
export type ExtractionPart = ExtractionRequest["parts"][number];
