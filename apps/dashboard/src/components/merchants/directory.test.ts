import { expect, test } from "bun:test";

import { directoryOf, paymentName } from "./directory";

function payment(merchantId: string | null, amountMinor: number | null, currency = "EUR") {
  return {
    id: crypto.randomUUID(),
    merchantId,
    displayName: "Cafe",
    rawDescription: "CAFE #1",
    counterpartyName: null,
    logo: null,
    effectiveDate: "2026-10-29",
    baseAmountMinor:
      amountMinor === null
        ? ({ state: "not_available", reason: "missing_rate" } as const)
        : ({ state: "ready", data: { amountMinor, currency } } as const),
  };
}

test("[control:B18-TOTAL] group by Merchant ID, rank spend and retain the latest payment for review", () => {
  const latest = payment("grocer", -327);
  const review = payment(null, -500);
  const { top, unresolved } = directoryOf([
    payment("cafe", -400),
    latest,
    review,
    { ...payment("grocer", -210), rawDescription: "CAFE #2" },
    payment(null, -425),
  ]);
  expect(top.map(({ latest, count, spend }) => [latest.merchantId, count, spend])).toEqual([
    ["grocer", 2, { state: "ready", data: { currency: "EUR", amountMinor: 537 } }],
    ["cafe", 1, { state: "ready", data: { currency: "EUR", amountMinor: 400 } }],
  ]);
  expect(top[0]?.latest).toBe(latest);
  expect(unresolved).toEqual([
    {
      latest: review,
      count: 2,
      spend: { state: "ready", data: { currency: "EUR", amountMinor: 925 } },
    },
  ]);
});

test("[control:B18-NA] missing rates, different base currencies and unsafe sums never become spend", () => {
  const { top } = directoryOf([
    payment("missing", null),
    payment("missing", -123),
    payment("switched", -456),
    payment("switched", -789, "USD"),
    payment("overflow", -Number.MAX_SAFE_INTEGER),
    payment("overflow", -1),
  ]);
  expect(top).toHaveLength(3);
  for (const row of top) expect(row.spend).toEqual({ state: "not_available" });
});

test("blank descriptions use the counterparty or keep unrelated payments separate", () => {
  const blank = { ...payment(null, -250), rawDescription: "", counterpartyName: "  Elms  " };
  const unnamed = { ...payment(null, -300), rawDescription: "  ", counterpartyName: "\t" };
  const { unresolved } = directoryOf([
    blank,
    { ...blank, id: crypto.randomUUID(), rawDescription: "  ", counterpartyName: "Elms" },
    { ...blank, id: crypto.randomUUID(), counterpartyName: "Pines" },
    unnamed,
    { ...unnamed, id: crypto.randomUUID(), displayName: " " },
  ]);
  expect(unresolved.map(({ count }) => count)).toEqual([2, 1, 1, 1]);
});

test("a payment link uses the first non-blank name or its translated fallback", () => {
  const row = { ...payment(null, -250), rawDescription: " ", counterpartyName: "  Elms " };
  expect(paymentName(row, "Unnamed")).toBe("Elms");
  const noBankName = { ...row, rawDescription: "", counterpartyName: "\t", displayName: "  Cafe " };
  expect(paymentName(noBankName, "Unnamed")).toBe("Cafe");
  expect(paymentName({ ...noBankName, displayName: "  " }, "Unnamed")).toBe("Unnamed");
});
