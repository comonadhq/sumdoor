import { expect, test } from "bun:test";

import { checkFields } from "./checks";
import { merge, retryFields } from "./merge";
import { answers, quality } from "./quality";

const exponents = new Map([
  ["GBP", 2],
  ["JPY", 0],
]);
const receipt = answers.receipt.parse({
  type: "receipt",
  currency: "GBP",
  merchant: "Synthetic A",
  total: "1.20",
  date: "2026-10-10",
  subtotal: "1.00",
  tax: "0.20",
  taxRate: "0.2",
  lineItems: [{ name: "paper", amount: "1.00" }],
});

test("[control:CASCADE-SCORE] critical fields carry 80 points and details carry 20", () => {
  expect(quality(receipt, exponents)).toBe(100);
  expect(quality({ ...receipt, merchant: null }, exponents)).toBe(80);
  expect(quality({ ...receipt, total: null, tax: null, taxRate: null }, exponents)).toBe(70);
  expect(
    quality(
      { ...receipt, total: null, tax: null, taxRate: null, confidence: { date: 95 } },
      exponents,
    ),
  ).toBe(69);
  expect(quality({ ...receipt, currency: "ZZZ" }, exponents)).toBe(45);
});

test("[control:CASCADE-MERGE] only valid higher confidence fields replace valid answers", () => {
  const first = { ...receipt, confidence: { merchant: 70, total: 50, date: 80 } };
  const second = {
    ...receipt,
    merchant: "Synthetic B",
    date: null,
    total: "9007199254740992",
    confidence: { merchant: 75, date: 95, total: 95 },
  };
  const merged = merge(first, second, exponents);
  expect(merged).toMatchObject({
    ...first,
    merchant: "Synthetic B",
    confidence: { merchant: 75, total: 50, date: 80 },
  });
  expect(
    merge(merged, { ...second, total: "1.25", confidence: { merchant: 70, total: 90 } }, exponents),
  ).toMatchObject({ total: "1.25", merchant: "Synthetic B" });
  expect(merge(first, { ...second, currency: "JPY", total: "425" }, exponents)).toMatchObject({
    total: "1.20",
    currency: "GBP",
  });
  expect(merge(first, { merchant: "Synthetic C" }, exponents)).toMatchObject({
    merchant: "Synthetic A",
  });
  expect(merge({ ...receipt, currency: "ZZZ" }, { currency: "JPY" }, exponents)).toMatchObject({
    currency: "JPY",
    total: null,
    subtotal: null,
    tax: null,
    lineItems: [{ name: "paper", amount: null }],
  });
  expect(retryFields(merged, exponents)).toBeNull();
});

test("[control:CASCADE-SELECT] retry asks for missing critical fields before invalid details", () => {
  const partial = {
    ...receipt,
    date: null,
    total: null,
    lineItems: [{ name: "paper", amount: null }],
  };
  const retry = retryFields(partial, exponents);
  if (!retry) throw new Error("Expected missing fields");
  expect(Object.keys(retry.schema.shape)).toEqual(["total", "date", "lineItems"]);
  expect(retry.schema.safeParse({ date: "2026-10-12", merchant: "Synthetic B" }).success).toBe(
    false,
  );
  expect(retry.schema.safeParse({ date: "2026-02-30" }).success).toBe(false);
  expect(checkFields(partial, exponents)).toMatchObject({
    missing: ["date", "lineItems"],
    reasons: { date: "missing", lineItems: "invalid" },
    repairs: ["total"],
    flags: [],
  });
});

test("[control:CASCADE-CHECK] exact arithmetic repairs only deterministic missing values", () => {
  expect(
    checkFields(
      { ...receipt, total: "9007199254740992", subtotal: null, taxRate: null },
      exponents,
    ),
  ).toMatchObject({
    fields: { total: 120, subtotal: 100, taxRate: "0.2" },
    repairs: ["subtotal", "total", "taxRate"],
    flags: [],
  });
  expect(checkFields({ ...receipt, total: "0.50", tax: null }, exponents)).toMatchObject({
    fields: { total: 50, subtotal: 100, tax: null },
    repairs: [],
    flags: ["total"],
  });
  expect(checkFields({ ...receipt, tax: null }, exponents)).toMatchObject({
    fields: { tax: 20 },
    repairs: ["tax"],
  });
  expect(checkFields({ ...receipt, subtotal: null, total: "1.40" }, exponents)).toMatchObject({
    fields: { subtotal: null, total: 140 },
    repairs: [],
    flags: ["subtotal"],
  });
  expect(
    checkFields({ ...receipt, subtotal: "0", tax: "0", total: "0", lineItems: null }, exponents),
  ).toMatchObject({
    fields: { taxRate: "0.2" },
    flags: ["taxRate"],
    repairs: [],
  });
  expect(
    checkFields(
      { ...receipt, subtotal: "0.03", tax: "0.01", total: "0.04", taxRate: null, lineItems: null },
      exponents,
    ),
  ).toMatchObject({
    fields: { taxRate: null },
    flags: [],
    repairs: [],
  });
  expect(
    checkFields(
      {
        ...receipt,
        subtotal: "90071992547409.91",
        tax: "1",
        total: null,
        lineItems: null,
        taxRate: null,
      },
      exponents,
    ),
  ).toMatchObject({
    fields: { total: null },
    repairs: [],
  });
});

test("the tax check compares padded decimals without changing the printed rate", () => {
  for (const taxRate of ["000.2000", "0.2" + "0".repeat(10000)]) {
    expect(checkFields({ ...receipt, taxRate }, exponents)).toMatchObject({
      fields: { taxRate },
      repairs: [],
      flags: [],
    });
  }
  expect(
    checkFields({ ...receipt, tax: "10", taxRate: "010.00", total: "11" }, exponents).flags,
  ).toEqual([]);
});

test.each([
  { ...receipt, total: null, date: null },
  answers.invoice.parse({
    type: "invoice",
    currency: "GBP",
    total: null,
    issuer: "Synthetic A",
    invoiceDate: "2026-10-10",
    dueDate: null,
  }),
])("a selective retry ignores an undefined total for $type", (first) => {
  const retry = retryFields(first, exponents);
  if (!retry) throw new Error("Expected missing fields");
  const date = first.type === "receipt" ? { date: "2026-10-12" } : { dueDate: "2026-10-12" };
  const parsed = retry.schema.safeParse({ total: undefined, ...date });
  if (!parsed.success) throw parsed.error;
  expect(merge(first, parsed.data, exponents)).toMatchObject({ ...first, ...date });
});

const malformed: Partial<typeof receipt>[] = [
  { date: "2026-02-30" },
  { merchant: " " },
  { total: "-1.00" },
  {
    lineItems: [
      { name: "paper", amount: "1" },
      { name: "", amount: "-1" },
    ],
  },
  { merchant: "Synthetic B", confidence: { merchant: 101, tax: 90 } },
];

test.each(malformed)("a valid tax survives a malformed field %j", (bad) => {
  const first = { ...receipt, tax: null, confidence: { merchant: 80, lineItems: 80 } };
  expect(
    merge(first, { ...receipt, confidence: { merchant: 70 }, ...bad }, exponents),
  ).toMatchObject({
    ...receipt,
    tax: "0.20",
    confidence: { merchant: 80, tax: bad.confidence?.tax ?? 100 },
  });
});

test.each([null, "EUR", "ZZZ", "bad"])(
  "a second currency of %s governs money but leaves the tax rate independent",
  (currency) => {
    const units = new Map(exponents).set("EUR", 2);
    const first = {
      ...receipt,
      total: null,
      subtotal: null,
      tax: null,
      taxRate: null,
      lineItems: null,
      confidence: { currency: 80 },
    };
    expect(quality(first, units)).toBeLessThan(70);
    const money = {
      total: "12.00",
      subtotal: "10.00",
      tax: "2.00",
      lineItems: [{ name: "paper", amount: "10.00" }],
    };
    const merged = merge(first, { ...receipt, currency, ...money, taxRate: "0.20" }, units);
    expect(merged).toMatchObject({
      ...first,
      ...(currency === null ? money : {}),
      taxRate: "0.20",
    });
  },
);

test.each([NaN, -500, 500, Infinity, 99.5])(
  "invalid confidence %s earns no points and cannot suppress escalation",
  (total) => {
    const answer = { ...receipt, confidence: { total } };
    expect(quality(answer, exponents)).toBe(80);
    const score = quality({ ...answer, merchant: null }, exponents);
    expect(score).toBe(60);
    expect(score).toBeLessThan(70);
  },
);

test.each([
  ["1.03", "0.21", "1.24", "0.20"],
  ["1.05", "0.10", "1.15", "0.1"],
  ["1.15", "0.12", "1.27", "0.1"],
  ["1.05", "0.11", "1.16", "0.100000000000000000000001"],
])("the printed rate on %s rounds to %s in minor units", (subtotal, tax, total, taxRate) => {
  const invoice = { ...receipt, subtotal, tax, total, taxRate, lineItems: null };
  expect(checkFields(invoice, exponents)).toMatchObject({
    fields: { taxRate },
    flags: [],
    repairs: [],
  });
  expect(checkFields({ ...invoice, taxRate: null }, exponents)).toMatchObject({
    fields: { taxRate: null },
    repairs: [],
  });
});

test("the printed tax rate on SYN-42 still conflicts with the tax", () => {
  const input = {
    ...receipt,
    subtotal: "8",
    tax: "1",
    total: "9",
    taxRate: "0.20",
    lineItems: null,
  };
  expect(checkFields(input, exponents).flags).toEqual(["taxRate"]);
});

test("an empty line list is invalid with or without a known currency", () => {
  for (const currency of ["GBP", "ZZZ"]) {
    expect(checkFields({ ...receipt, currency, lineItems: [] }, exponents).reasons.lineItems).toBe(
      "invalid",
    );
  }
});
