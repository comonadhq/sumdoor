import { describe, expect, test } from "bun:test";

import { card, facts, february, pair, row } from "./__tests__/report-fixture";
import { resolvePeriod } from "./basis";
import { drillRows } from "./reports";
import { buildSankey } from "./sankey";

describe("I3b_sankey_balances", () => {
  test("[control:B15-PERIOD] inclusive calendar periods, custom bounds and Space defaults", () => {
    const day = "2024-03-01";
    expect(resolvePeriod({}, day, "cash")).toEqual({
      from: "2024-02-01",
      to: "2024-02-29",
      basis: "cash",
    });
    expect(
      resolvePeriod({ period: "quarter", from: "2026-05-01", basis: "accrual" }, day, "cash"),
    ).toEqual({ from: "2026-04-01", to: "2026-06-30", basis: "accrual" });
    expect(resolvePeriod({ period: "year" }, day, "cash")).toEqual({
      from: "2023-01-01",
      to: "2023-12-31",
      basis: "cash",
    });
    expect(resolvePeriod({ from: day, to: day }, day, "cash")).toEqual({
      from: day,
      to: day,
      basis: "cash",
    });
    for (const input of [
      { from: "2026-02-29", to: day },
      { from: day, to: "2024-02-29" },
      { to: day },
      { basis: "plan" },
      { period: "custom", from: day },
      { period: "week" },
      { period: "month", from: day, to: day },
      { spaceId: "foreign" },
    ])
      expect(() => resolvePeriod(input, day, "cash")).toThrow();
  });
});

describe("I3_hidden_kinds_never_spend", () => {
  const rows = [
    row("a", -100, { ...card, flowType: "essential_regular" }),
    row("b", -200, card),
    row("pay", -101, { effectiveDate: february.from, kind: "cc_payment" }),
    row("paid", 101, { ...card, kind: "cc_payment" }),
  ];
  const transfers = [pair("pay", "paid", { kind: "cc_payment" })];
  const statements = [{ paymentId: "pay", purchaseIds: ["b", "a"] }];

  test.each(["ewallet", "savings"])(
    "[control:B15-PAYER] a payment from %s settles the purchase on cash",
    (accountKind) => {
      const query = facts(
        [
          row("purchase", -100, card),
          row("pay", -100, { accountKind, kind: "cc_payment", effectiveDate: february.from }),
          row("paid", 100, { ...card, kind: "cc_payment", effectiveDate: february.from }),
        ],
        {
          basis: "cash",
          period: february,
          transfers,
          statements: [{ paymentId: "pay", purchaseIds: ["purchase"] }],
        },
      );
      expect(buildSankey(query)).toMatchObject({
        coverage: { status: "complete", reasons: [], countedRows: 1, omittedRows: 0 },
        summary: { spendMinor: 100, incomeMinor: 0 },
      });
    },
  );

  test.each(["absent", "paid", "unlinked"])(
    "[control:B15-ORPHAN] reject a Statement without a payment outflow (%s)",
    (paymentId) => {
      const query = facts([...rows, row("unlinked", -25)], {
        basis: "cash",
        period: february,
        transfers,
        statements: [{ paymentId, purchaseIds: ["a"] }],
      });
      expect(() => buildSankey(query)).toThrow("orphan Statement");
    },
  );

  test("[control:B15-CASH] only the payer date and explicit purchases determine a partial payment", () => {
    const query = facts(rows, { transfers, statements });
    expect(buildSankey(query).summary?.spendMinor).toBe(300);
    expect(buildSankey({ ...query, basis: "cash" }).summary?.spendMinor).toBe(0);
    const cash = buildSankey({ ...query, basis: "cash", period: february });
    expect(cash.summary).toMatchObject({
      spendMinor: 101,
      incomeMinor: 0,
      bands: { essential_regular: 34, discretionary_irregular: 67 },
    });
    expect(
      cash.links.find((link) => link.source === "band:essential_regular")?.transactionIds,
    ).toEqual(["a", "pay"]);
    const link = cash.links.find((edge) => edge.source === "band:essential_regular");
    expect(drillRows(rows, link?.transactionIds ?? []).map((row) => row.id)).toEqual(["a"]);
    expect(buildSankey(facts(rows, { transfers, period: february, basis: "cash" }))).toMatchObject({
      summary: null,
      coverage: { status: "not_available", reasons: ["statement_gap"] },
    });
  });
});
