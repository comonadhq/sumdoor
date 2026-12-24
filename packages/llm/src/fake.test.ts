import { describe, expect, test } from "bun:test";

import { z } from "zod";

import { type ExtractionRequest, fakeProvider, type Golden, goldenSchema } from "./index";

const MAPPING = z.strictObject({ date: z.string(), amount: z.string() });

const REQUEST: ExtractionRequest = {
  instructions: "Name the column of each field.",
  parts: [
    { type: "text", text: "Booked,Total" },
    { type: "document", mediaType: "application/pdf", data: "aGVhZGVy" },
  ],
};

const GOLDEN: Golden = { request: REQUEST, answer: { date: "Booked", amount: "Total" } };

const extract = (request: ExtractionRequest, goldens: readonly Golden[] = [GOLDEN]) =>
  fakeProvider(goldens).extract({ role: "fast", schema: MAPPING, request });

describe("fakeProvider", () => {
  test("[control:T33-FAKE-REPLAY] answers a request equal to a golden's with that golden's parsed answer", async () => {
    const reordered: ExtractionRequest = {
      parts: [
        { text: "Booked,Total", type: "text" },
        { data: "aGVhZGVy", mediaType: "application/pdf", type: "document" },
      ],
      instructions: "Name the column of each field.",
    };
    expect(await extract(reordered)).toEqual({
      ok: true,
      answer: { date: "Booked", amount: "Total" },
    });
  });

  test("gives the output of the schema, not the stored answer", async () => {
    const schema = z.object({ amount: z.string().transform((column) => column.length) });
    expect(
      await fakeProvider([GOLDEN]).extract({ role: "smart", schema, request: REQUEST }),
    ).toEqual({ ok: true, answer: { amount: 5 } });
  });

  test.each<[string, ExtractionRequest]>([
    ["changed instructions", { ...REQUEST, instructions: "Name each column." }],
    ["a changed text", { ...REQUEST, parts: [{ type: "text", text: "Booked,Total " }] }],
    ["a missing part", { ...REQUEST, parts: REQUEST.parts.slice(0, 1) }],
    ["parts in another order", { ...REQUEST, parts: [...REQUEST.parts].reverse() }],
    [
      "another media type",
      {
        ...REQUEST,
        parts: [
          { type: "text", text: "Booked,Total" },
          { type: "document", mediaType: "image/png", data: "aGVhZGVy" },
        ],
      },
    ],
    [
      "other document data",
      {
        ...REQUEST,
        parts: [
          { type: "text", text: "Booked,Total" },
          { type: "document", mediaType: "application/pdf", data: "Zm9vdGVy" },
        ],
      },
    ],
  ])("[control:T33-FAKE-NO-GOLDEN] refuses %s with no_golden", async (_, request) => {
    expect(await extract(request)).toEqual({ ok: false, refusal: "no_golden" });
  });

  test("refuses with invalid_answer when the golden's answer does not match the schema", async () => {
    const golden: Golden = { request: REQUEST, answer: { date: "Booked" } };
    expect(await extract(REQUEST, [golden])).toEqual({ ok: false, refusal: "invalid_answer" });
  });

  test.each([
    ["a date", z.date()],
    ["a coerced date", z.coerce.date()],
  ])("throws on a schema with %s, as the Gateway provider does", async (_, amount) => {
    const call = fakeProvider([GOLDEN]).extract({
      role: "fast",
      schema: z.object({ amount }),
      request: REQUEST,
    });
    await expect(call).rejects.toThrow("Date cannot be represented in JSON Schema");
  });

  test("refuses two goldens for one request, so neither answer hides the other", () => {
    expect(() => fakeProvider([GOLDEN, { ...GOLDEN, answer: null }])).toThrow(
      "fakeProvider: two goldens hold the same request",
    );
  });
});

describe("goldenSchema", () => {
  test("parses a golden file", () => {
    expect(goldenSchema.parse(JSON.parse(JSON.stringify(GOLDEN)))).toEqual(GOLDEN);
  });

  test.each([
    ["an email", { email: "owner@example.com" }],
    ["a user id", { userId: "u1" }],
    ["a Space id", { spaceId: "s1" }],
    ["a sampling option", { temperature: 0 }],
  ])("[control:T33-REQUEST-ANONYMOUS] refuses a request that carries %s", (_, extra) => {
    const golden = { ...GOLDEN, request: { ...REQUEST, ...extra } };
    expect(goldenSchema.safeParse(golden).success).toBe(false);
  });

  test.each([
    ["a text part", { type: "text", text: "Booked,Total", userId: "u1" }],
    [
      "a document part",
      { type: "document", mediaType: "application/pdf", data: "aGVhZGVy", filename: "owner.pdf" },
    ],
  ])("refuses an extra field on %s", (_, part) => {
    const golden = { ...GOLDEN, request: { ...REQUEST, parts: [part] } };
    expect(goldenSchema.safeParse(golden).success).toBe(false);
  });

  test("refuses a document that is a URL and not inline base64", () => {
    const part = {
      type: "document",
      mediaType: "application/pdf",
      data: "https://example.com/a.pdf",
    };
    const golden = { ...GOLDEN, request: { ...REQUEST, parts: [part] } };
    expect(goldenSchema.safeParse(golden).success).toBe(false);
  });
});
