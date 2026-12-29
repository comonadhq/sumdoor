import { z } from "zod";

import { normalise } from "./extract";
import { invoiceSchema, priorities, receiptSchema } from "./schemas";

export const confidencePercent = z.int().min(0).max(100);
const confidence = z
  .record(z.string(), confidencePercent)
  .describe("Confidence per extracted field, as an integer percent.")
  .optional();

export const answers = {
  invoice: invoiceSchema.extend({ confidence }),
  receipt: receiptSchema.extend({ confidence }),
};

export type Answer = z.infer<(typeof answers)[keyof typeof answers]>;
export type Fields = ReturnType<typeof normalise>["fields"];
export type Field = Exclude<
  keyof typeof invoiceSchema.shape | keyof typeof receiptSchema.shape,
  "type"
>;
export type Exponents = ReadonlyMap<string, number>;

export function fieldsOf(input: Answer, exponents: Exponents) {
  const { confidence: _confidence, ...answer } = input;
  return normalise(answer, exponents.get(answer.currency ?? "")).fields;
}

export function missingFields(fields: Fields): Field[] {
  const { critical, details } = priorities[fields.type];
  const values: Partial<Record<Field, unknown>> = fields;
  return [...critical, ...details].filter((field) => {
    if (field === "lineItems")
      return (
        !fields.lineItems?.length || fields.lineItems.some((line) => line.amountMinor === null)
      );
    return values[field] == null;
  });
}

export const SMART_THRESHOLD = 70;

export function quality(answer: Answer, exponents: Exponents) {
  const missing = new Set(missingFields(fieldsOf(answer, exponents)));
  const { critical, details } = priorities[answer.type];
  const score = (fields: readonly Field[], weight: number) =>
    fields.reduce((sum, key) => {
      if (missing.has(key)) return sum;
      const value = answer.confidence?.[key];
      if (value === undefined) return sum + 100;
      const parsed = confidencePercent.safeParse(value);
      return parsed.success ? sum + parsed.data : sum;
    }, 0) *
    (weight / fields.length);
  return Math.floor((score(critical, 80) + score(details, 20)) / 100);
}
