import { expect, test } from "bun:test";

import { matchDates } from "./payments";

const payment = { id: "a", effectiveDate: "2026-09-10", amountMinor: -50_000n, currency: "EUR" };

test.each(["member", "candidate"] as const)(
  "[control:B20-ONE-PAYMENT-DATES] repeated %s evidence uses one date",
  (evidence) => {
    const dates = ["2026-09-09", "2026-09-15"];
    const expected = [{ payment, dueDate: "2026-09-09" }];
    const second = { ...payment, id: "b" };
    expect(matchDates(dates, [second, payment], 10, evidence)).toEqual([
      ...expected,
      { payment: second, dueDate: "2026-09-15" },
    ]);
    expect(matchDates(dates, [payment], 10, evidence)).toEqual(expected);
    expect(matchDates(dates, [payment, { ...payment }], 10, evidence)).toEqual(expected);
  },
);
