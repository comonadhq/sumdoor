import { expect, test } from "bun:test";

import {
  callerMappingSchema,
  type CsvFile,
  mappingAnswerSchema,
  mappingRequest,
  parseImport,
} from "./index";

const currencies = new Map([["EUR", 2]]);
const header = ["Booked", "Memo", "Total", "Unit", "Out", "In", "Account-holder", "Cardholder"];
const answer = { date: "Booked", description: "Memo", amount: "Total", currency: "Unit" };

test.each([
  { date: "Total" },
  { balance: "Total" },
  { currency: "Total" },
  { original_amount: "Out", original_currency: "Out" },
  { original_amount: "Out", original_currency: "Unit" },
  { description: "Booked" },
])("model and caller cannot assign one header to two fields (%j)", (duplicate) => {
  const mapping = { ...answer, ...duplicate };
  expect(mappingAnswerSchema(header, currencies).safeParse(mapping).success).toBe(false);
  expect(callerMappingSchema(header, currencies).safeParse(mapping).success).toBe(false);
});

test("[control:B11-MASK] only the header and two masked rows cross the provider boundary", () => {
  const long = "🌳".repeat(80);
  const result = mappingRequest({
    header: ["Field 42 @ sale", "To header+2@example.test,other@example.test", long + "secret"],
    records: [
      { line: 10, cells: ["1234567890123456", "sample@example.test", "-١٢.３𝟜"] },
      { line: 11, cells: ["Shop 12", "x".repeat(70) + " name@example.test", long + "extra"] },
      { line: 12, cells: ["never send"] },
    ],
  });
  if (result.kind !== "request") throw Error(result.reason);
  expect(result.request.parts).toEqual([
    {
      type: "text",
      text: JSON.stringify({
        header: ["Field 42 @ sale", "To [email],[email]", long],
        samples: [
          ["0".repeat(16), "[email]", "-00.00"],
          ["Shop 00", "x".repeat(70) + " [email]", long],
        ],
      }),
    },
  ]);
  expect(JSON.stringify(result.request)).not.toMatch(
    /@example|1234567890123456|secret|extra|never send/,
  );
});

test("a repeated header stops the builder even if the caller bypassed CSV decoding", () => {
  expect(mappingRequest({ header: ["Total", " \ufeffTotal "], records: [] })).toEqual({
    kind: "refused",
    reason: "duplicate_headers",
  });
});

test("the request, answer and preview agree on padded headers without CSV decoding", () => {
  const file: CsvFile = {
    kind: "file",
    header: [" Booked ", "Memo", "Total", "Unit"],
    header_line: 1,
    delimiter: "comma",
    encoding: "utf-8",
    records: [{ line: 2, cells: ["2026-01-02", "Tea", "-1.70", "EUR"] }],
  };
  const input = mappingRequest(file);
  if (input.kind === "refused") throw Error(input.reason);
  const mapping = mappingAnswerSchema(file.header, currencies).parse(answer);
  const preview = parseImport(file, { currencies, mapping, loadDate: "2026-01-03" });
  expect({ parts: input.request.parts, preview }).toMatchObject({
    parts: [
      {
        type: "text",
        text: JSON.stringify({
          header: ["Booked", "Memo", "Total", "Unit"],
          samples: [["0000-00-00", "Tea", "-0.00", "EUR"]],
        }),
      },
    ],
    preview: {
      kind: "preview",
      rows: [{ bookedDate: "2026-01-02", description: "Tea", amountMinor: -170, currency: "EUR" }],
      invalid: [],
    },
  });
});

test("[control:B11-ANSWER] model and caller must use exact, compatible columns and known codes", () => {
  for (const schema of [
    mappingAnswerSchema(header, currencies),
    callerMappingSchema(header, currencies),
  ]) {
    for (const invalid of [
      { date: "booked" },
      { description: " Memo " },
      { amount: "Invented" },
      { counterparty: "Memo" },
      { counterparty: "Account-holder" },
      { counterparty: "Cardholder" },
      { amount_out: "Out", amount_in: "In" },
      { amount: undefined, amount_in: "In" },
      { currency_code: "EUR" },
      { currency: undefined },
      { currency: undefined, currency_code: "ZZZ" },
      { original_amount: "Total" },
      { header },
      { fee: "Out" },
      { state: "Unit", state_completed: ["ok"] },
      { preset: "forged" },
    ]) {
      expect(schema.safeParse({ ...answer, ...invalid }).success).toBe(false);
    }
    expect(schema.parse(answer)).toEqual(answer);
  }
  const chosen = { ...answer, decimal_separator: "comma", date_format: "mdy" } as const;
  expect(callerMappingSchema(header, currencies).parse(chosen)).toEqual(chosen);
  expect(mappingAnswerSchema(header, currencies).safeParse(chosen).success).toBe(false);
});
