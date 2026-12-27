import type { z } from "zod";

import type { ExtractionRequest } from "./request";

export type ModelRole = "fast" | "smart";

export type ExtractionRefusal = "invalid_answer" | "no_golden" | "unavailable";

export type Extraction<Answer> =
  | { readonly ok: true; readonly answer: Answer }
  | { readonly ok: false; readonly refusal: ExtractionRefusal };

export type AnswerSchema = z.ZodType<object>;

export type ExtractionCall<Schema extends AnswerSchema> = {
  readonly role: ModelRole;
  readonly schema: Schema;
  readonly request: ExtractionRequest;
};

export type ExtractionProvider = {
  readonly extract: <Schema extends AnswerSchema>(
    call: ExtractionCall<Schema>,
  ) => Promise<Extraction<z.output<Schema>>>;
};
