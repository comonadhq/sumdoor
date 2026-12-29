import { expect, test } from "bun:test";

import { refundHistory } from "./refunds";

const refund = {
  spaceId: "own",
  merchantId: "shop",
  currency: "EUR",
  effectiveDate: "2026-10-31",
  amountMinor: 500,
};
const purchase = {
  ...refund,
  id: "a",
  accountId: "other",
  kind: "standard",
  status: "posted" as const,
  synthetic: false,
  amountMinor: -500,
};

test("I6_flow_type_precedence [control:B14-MATCH] same day, latest date and ascending ID", () => {
  const older = { ...purchase, id: "0", effectiveDate: "2026-10-30" };
  const newer = { ...purchase, id: "b", amountMinor: -800 };
  for (const rows of [
    [older, newer, purchase],
    [purchase, newer, older],
  ]) {
    expect(refundHistory(refund, rows)).toEqual({ days: 0, purchase });
  }
});

test("I6_flow_type_precedence day 90 matches, day 91 only establishes history", () => {
  const day90 = { ...purchase, effectiveDate: "2026-08-02" };
  expect(refundHistory(refund, [day90]).purchase).toEqual(day90);
  for (const change of [
    { effectiveDate: "2026-08-01" },
    { currency: "USD" },
    { amountMinor: -499 },
  ]) {
    const result = refundHistory(refund, [{ ...purchase, ...change }]);
    expect(result).toEqual({ days: "effectiveDate" in change ? 91 : 0, purchase: null });
  }
});

test("I3_hidden_kinds_never_spend only a visible purchase in the Space supplies history", () => {
  const absent = { days: null, purchase: null };
  for (const change of [
    { merchantId: "another" },
    { spaceId: "another" },
    { amountMinor: 1 },
    { removedAt: "2026-10-31" },
    { mergedIntoId: "m" },
    { supersededById: "s" },
    { status: "excluded" as const },
    { status: "needs_review" as const },
    { held: true },
    { kind: "refund" },
    { kind: "cc_payment" },
    { kind: "transfer" },
  ])
    expect(refundHistory(refund, [{ ...purchase, ...change }])).toEqual(absent);
  expect(
    refundHistory({ ...refund, merchantId: null }, [{ ...purchase, merchantId: null }]),
  ).toEqual(absent);
  expect(refundHistory({ ...refund, effectiveDate: "2026-10-30" }, [purchase])).toEqual(absent);
});
