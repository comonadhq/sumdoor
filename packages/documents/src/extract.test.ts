import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { fakeProvider, goldenSchema } from "@sumdoor/llm";
import { z } from "zod";

import answers from "../goldens/answers.json";
import corpus from "../goldens/labels.json";
import profile from "../goldens/profile.json";
import {
  amountMinor,
  classificationSchema,
  classifyRequest,
  extractRequest,
  invoiceSchema,
  normalise,
  receiptSchema,
} from "./index";

test.each([
  ["JPY", "82.5", 0, 82],
  ["JPY", "83.5", 0, 84],
  ["GBP", "0.005", 2, 0],
  ["EUR", "7.095", 2, 710],
  ["USD", "7.0850001", 2, 709],
  ["KWD", "1.1235", 3, 1124],
  ["BHD", "0.001", 3, 1],
  ["GBP", "90071992547409.91", 2, Number.MAX_SAFE_INTEGER],
  ["GBP", "90071992547409.915", 2, null],
  ["JPY", "9007199254740992", 0, null],
  ["ZZZ", "1.25", undefined, null],
] as const)("[control:EXTRACT-MONEY] %s %s at exponent %s", (_, value, exponent, expected) => {
  expect(amountMinor(value, exponent)).toBe(expected);
});

test.each(["-1", "1e2", "+4", ".1", "1.", "1,000", " 10", ""])("refuse %s", (value) => {
  expect(amountMinor(value, 2)).toBeNull();
  expect(
    receiptSchema.safeParse({
      type: "receipt",
      total: value,
      merchant: null,
      currency: "GBP",
      date: null,
    }).success,
  ).toBe(false);
});

test("[control:EXTRACT-PARTIAL] an unknown exponent withholds every amount and retains the other fields", () => {
  const answer = invoiceSchema.parse({
    type: "invoice",
    total: "25",
    subtotal: "20",
    tax: "5",
    currency: "ZZZ",
    issuer: "Synthetic D",
    invoiceDate: "2026-09-09",
    dueDate: null,
    lineItems: [{ name: "ink", amount: "20" }],
  });
  expect(normalise(answer, undefined)).toEqual({
    fields: {
      ...answer,
      currency: null,
      total: null,
      subtotal: null,
      tax: null,
      taxRate: null,
      invoiceNumber: null,
      lineItems: [{ name: "ink", amountMinor: null }],
    },
    missing: ["total", "currency", "dueDate", "invoiceNumber", "subtotal", "tax", "taxRate"],
  });
  expect(normalise({ ...answer, currency: null }, 2).fields.total).toBeNull();
  expect(normalise({ ...answer, currency: "XXX" }, 2).fields).toMatchObject({
    currency: null,
    total: null,
    subtotal: null,
    tax: null,
  });
  expect(normalise({ ...answer, total: "9007199254740992" }, 0).missing).toContain("total");
});

const labels = z
  .array(
    z.strictObject({
      id: z.string(),
      text: z.string(),
      expected: z.record(z.string(), z.json()),
    }),
  )
  .parse(corpus);

const baseline = z.strictObject({
  kind: z.literal("synthetic-replay"),
  reviewer: z.string().trim().min(1),
  model: z.literal("anthropic/claude-haiku-5.5"),
  requestVersion: z.literal(1),
  corpusSha256: z.string(),
  metrics: z.record(
    z.string(),
    z.strictObject({
      samples: z.int().positive(),
      correct: z.int().nonnegative(),
      minimum: z.literal(1),
    }),
  ),
});

const exponents = new Map([
  ["GBP", 2],
  ["JPY", 0],
  ["BHD", 3],
  ["EUR", 2],
]);
type Predictions = Map<string, Record<string, unknown>>;

async function replay() {
  const provider = fakeProvider(goldenSchema.array().parse(answers));
  const predictions: Predictions = new Map();
  for (const { id, text } of labels) {
    const part = { type: "text", text } as const;
    const classification = await provider.extract({
      role: "fast",
      schema: classificationSchema,
      request: classifyRequest(part),
    });
    if (!classification.ok) throw new Error(classification.refusal);
    const { type } = classification.answer;
    if (type === "statement" || type === "other") {
      predictions.set(id, { type });
      continue;
    }
    const result = await provider.extract({
      role: "fast",
      schema: type === "receipt" ? receiptSchema : invoiceSchema,
      request: extractRequest(type, part),
    });
    if (!result.ok) throw new Error(result.refusal);
    const { fields } = normalise(result.answer, exponents.get(result.answer.currency ?? ""));
    predictions.set(id, fields);
  }
  return predictions;
}

function evaluate(input: unknown, predictions: Predictions) {
  const parsed = baseline.safeParse(input);
  if (!parsed.success) throw new Error("Missing or invalid field profile");
  const digest = createHash("sha256")
    .update(JSON.stringify([corpus, answers]))
    .digest("hex");
  if (parsed.data.corpusSha256 !== digest) throw new Error("Corpus mismatch");
  const counts = new Map<string, { correct: number; samples: number }>();
  for (const { id, expected } of labels) {
    const prediction = predictions.get(id);
    for (const [key, value] of Object.entries(expected)) {
      const field = key === "type" ? key : expected.type + "." + key;
      const count = counts.get(field) ?? { correct: 0, samples: 0 };
      count.samples++;
      if (isDeepStrictEqual(prediction?.[key], value)) count.correct++;
      counts.set(field, count);
    }
  }
  const { metrics } = parsed.data;
  if (counts.size !== Object.keys(metrics).length) throw new Error("Incomplete field profile");
  for (const [field, { correct, samples }] of counts) {
    const target = metrics[field];
    if (
      !target ||
      target.samples !== samples ||
      correct / samples < target.minimum ||
      correct !== target.correct
    )
      throw new Error("Regression in " + field);
  }
  return counts;
}

test("[control:EXTRACT-PROFILE] each replay field meets its independently reviewed minimum", async () => {
  const predictions = await replay();
  const counts = evaluate(profile, predictions);
  expect(counts.get("type")).toEqual({ correct: 6, samples: 6 });
  expect(counts.get("invoice.dueDate")).toEqual({ correct: 2, samples: 2 });
  expect(() => evaluate(undefined, predictions)).toThrow("Missing or invalid field profile");
  expect(() => evaluate({ ...profile, corpusSha256: "changed" }, predictions)).toThrow(
    "Corpus mismatch",
  );
  expect(() => evaluate({ ...profile, metrics: {} }, predictions)).toThrow(
    "Incomplete field profile",
  );
  const invoice = predictions.get("repair");
  expect(invoice?.total).toBe(9625);
  predictions.set("repair", { ...invoice, dueDate: null });
  expect(() => evaluate(profile, predictions)).toThrow("Regression in invoice.dueDate");
});
