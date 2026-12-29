import { describe, expect, test } from "bun:test";

import { ABSENT_FX_SNAPSHOT } from "@sumdoor/ledger/fx";
import type { SankeyQuery, SankeyReport, SankeyRow, SankeyTransfer } from "@sumdoor/ledger/sankey";
import { z } from "zod";

import frozen from "../../../../../packages/ledger/goldens/sankey/goldens.json";
import projections from "../../../../../packages/ledger/goldens/sankey/projections.json";
import {
  baseCurrency,
  card,
  facts,
  february,
  january,
  pair,
  row,
} from "./__tests__/report-fixture";
import { reportFigures, SAVINGS_RATE } from "./reports";
import { buildSankey, SANKEY } from "./sankey";

const columns = { source: 0, band: 1, category: 2, merchant: 3 };

function checkGraph(report: SankeyReport) {
  const nodes = new Map(
    report.nodes.map((node) => [
      node.id,
      { ...node, incoming: 0n, outgoing: 0n, next: new Set<string>() },
    ]),
  );
  const visiting = new Set<string>();
  const done = new Set<string>();
  function visit(id: string) {
    if (visiting.has(id)) throw new Error("cycle");
    if (done.has(id)) return;
    visiting.add(id);
    for (const target of nodes.get(id)?.next ?? []) visit(target);
    visiting.delete(id);
    done.add(id);
  }
  for (const { source, target, amountMinor } of report.links) {
    const from = nodes.get(source);
    const to = nodes.get(target);
    if (!from || !to) throw new Error("dangling link");
    from.next.add(target);
    from.outgoing += BigInt(amountMinor);
    to.incoming += BigInt(amountMinor);
    expect(amountMinor).toBeGreaterThan(0);
  }
  for (const id of nodes.keys()) visit(id);
  let sources = 0n;
  let sinks = 0n;
  for (const node of nodes.values()) {
    for (const id of node.next) {
      const target = nodes.get(id);
      if (!target) throw new Error("missing target");
      expect(columns[node.column]).toBeLessThan(columns[target.column]);
    }
    const value = BigInt(node.amountMinor);
    if (node.column === "source") sources += value;
    else expect(node.incoming).toBe(value);
    if (node.next.size) expect(node.outgoing).toBe(value);
    else sinks += value;
  }
  expect(sources).toBe(sinks);
  expect(sources).toBe(BigInt(report.summary?.sourcesMinor ?? 0));
  expect(sinks).toBe(BigInt(report.summary?.sinksMinor ?? 0));
}

function project(input: SankeyQuery) {
  const report = buildSankey(input);
  checkGraph(report);
  return report;
}

describe("I3_hidden_kinds_never_spend", () => {
  test.each([
    "transfer",
    "cc_payment",
    "cash_advance",
    "balance_transfer",
    "loan_payment",
    "cash_withdrawal",
  ] as const)("[control:B15-HIDDEN] %s stays hidden despite a locked band", (kind) => {
    const locked = { kind, lockedFields: ["flow_type"] };
    const result = project(
      facts([row("out", -100, locked), row("in", 100, locked), row("visible", -1)]),
    );
    expect(result.summary).toMatchObject({ incomeMinor: 0, spendMinor: 1 });
  });
});

const date = z.iso.date();
const money = z.int().positive();
const movement = z.tuple([date, money, money]);

function syntheticMonths() {
  const rows: SankeyRow[] = [];
  const transfers: SankeyTransfer[] = [];
  for (const [effectiveDate, salary, interest] of movement.array().parse(projections.deposits)) {
    rows.push(
      row("salary" + effectiveDate, salary, { effectiveDate }),
      row("interest" + effectiveDate, interest, { effectiveDate }),
    );
  }
  for (const [effectiveDate, ...amounts] of z
    .tuple([date, money, money, money, money])
    .array()
    .parse(projections.purchases)) {
    amounts.forEach((amount, i) =>
      rows.push(
        row(effectiveDate + i, -amount, {
          effectiveDate,
          flowType: i < 2 ? "essential_regular" : "discretionary_irregular",
        }),
      ),
    );
  }
  const savings = { accountId: "s", accountKind: "savings" };
  for (const [effectiveDate, deposit, withdrawal] of movement.array().parse(projections.savings)) {
    const a = row("deposit" + effectiveDate, -deposit, { effectiveDate });
    const b = row("received" + effectiveDate, deposit, { ...savings, effectiveDate });
    const c = row("withdrawal" + effectiveDate, -withdrawal, { ...savings, effectiveDate });
    const d = row("returned" + effectiveDate, withdrawal, { effectiveDate });
    rows.push(a, b, c, d);
    transfers.push(pair(a.id, b.id), pair(c.id, d.id));
  }
  const paid = "2026-04-02";
  const bought = "2026-03-28";
  const loan = { accountId: "loan", accountKind: "loan" };
  rows.push(
    row("bank", -10000),
    row("loan", 10000, loan),
    row("interest", -480, { ...loan, kind: "loan_interest", flowType: "fees_interest" }),
    row("fx", -20000),
    row("converted", 23000, { currency: "EUR", accountId: "wallet" }),
    row("fee", -113, { flowType: "fees_interest" }),
    row("card-bill", -154168, { ...card, effectiveDate: bought, flowType: "essential_regular" }),
    row("card-goods", -393170, { ...card, effectiveDate: bought }),
    row("payment", -547338, { effectiveDate: paid }),
    row("receipt", 547338, { ...card, effectiveDate: paid }),
  );
  transfers.push(
    pair("bank", "loan", { kind: "loan_payment" }),
    pair("payment", "receipt", { kind: "cc_payment" }),
    pair("fx", "converted", {
      fxSpreadMinor: 248,
      fxSpreadCurrency: baseCurrency.code,
      feeTxnIds: ["fee"],
    }),
  );
  return {
    rows,
    transfers,
    statements: [{ paymentId: "payment", purchaseIds: ["card-bill", "card-goods"] }],
  };
}

describe("I3b_sankey_balances", () => {
  test("[control:B15-P10] synthetic rows reproduce every frozen monthly total on both bases", () => {
    const months = syntheticMonths();
    const results = z
      .array(
        z.object({
          period: z.object({ from: date, to: date }),
          basis: SANKEY.query.shape.basis,
          summary: SANKEY.report.shape.summary,
          impliedFxCostMinor: z.int(),
        }),
      )
      .length(6)
      .parse(frozen.results);
    for (const { period, basis, summary, impliedFxCostMinor } of results) {
      const report = project(facts(months.rows, { ...months, period, basis }));
      expect(report.summary).toEqual(summary);
      expect(report.impliedFxCostMinor).toBe(impliedFxCostMinor);
      expect(report.coverage.status).toBe("complete");
      if (!summary) throw new Error("Missing P10 figures");
      const read = {
        state: "ready" as const,
        data: { ...report, categories: [], merchants: [], sourceRevision: "a".repeat(64) },
      };
      const context = { period, basis, baseCurrency, coverage: report.coverage };
      const { bands, incomeMinor, spendMinor } = summary;
      expect(reportFigures(read, "fixedVsVariable")).toMatchObject({
        data: {
          ...context,
          summary: {
            fixedMinor: bands.essential_regular,
            variableMinor: bands.discretionary_irregular,
            feesAndInterestMinor: bands.fees_interest,
          },
        },
      });
      expect(reportFigures(read, "savingsRate")).toMatchObject({
        data: {
          ...context,
          summary: {
            numeratorMinor: incomeMinor - spendMinor,
            denominatorMinor: incomeMinor,
            rateState: "ready",
          },
        },
      });
      expect(reportFigures(read, "feesAndInterest")).toMatchObject({
        data: {
          ...context,
          summary: { feesAndInterestMinor: bands.fees_interest, impliedFxCostMinor },
        },
      });
    }
    const whole = project(
      facts(months.rows, { ...months, period: { from: january.from, to: "2026-04-30" } }),
    );
    expect(whole.summary).toMatchObject({
      fromSavingsCreditMinor: 0,
      keptInAccountsMinor: 1437786,
    });
  });

  test.each([0, -60, 180])("[control:S6-RATE] excess refunds stay out of income %i", (income) => {
    const report = project(
      facts([
        ...(income ? [row("salary", income, { flowType: "income" })] : []),
        row("return", 210, { kind: "refund", flowType: "refund" }),
        row("fee", -45, { flowType: "fees_interest", categoryId: "fees" }),
      ]),
    );
    expect(report.summary?.refundsMinor).toBe(210);
    const data = { ...report, categories: [], merchants: [], sourceRevision: "a".repeat(64) };
    expect(
      SAVINGS_RATE.parse(reportFigures({ state: "ready", data }, "savingsRate")),
    ).toMatchObject({
      state: "ready",
      data: {
        summary: {
          numeratorMinor: income - 45,
          denominatorMinor: income,
          rateState: income > 0 ? "ready" : "not_available",
        },
      },
    });
  });

  test("[control:B15-NET] negative income, a class withdrawal and a three-Account cycle", () => {
    const { credit, reversal, incomeMinor, fromSavingsCreditMinor } = projections.negativeIncome;
    expect(
      project(facts([row("receipt", credit), row("reversal", reversal, { flowType: "income" })]))
        .summary,
    ).toMatchObject({ incomeMinor, fromSavingsCreditMinor, spendMinor: 0 });
    const kinds = new Map([
      ["a", "checking"],
      ["b", "savings"],
      ["c", "investment"],
    ]);
    const rows: SankeyRow[] = [];
    const transfers: SankeyTransfer[] = [];
    for (const [from, to] of z.array(z.tuple([z.string(), z.string()])).parse(projections.cycle)) {
      const amount = from === "b" ? 120 : 100;
      rows.push(
        row(from + "-out", -amount, { accountId: from, accountKind: kinds.get(from) ?? "other" }),
        row(to + "-in", amount, { accountId: to, accountKind: kinds.get(to) ?? "other" }),
      );
      transfers.push(pair(from + "-out", to + "-in"));
    }
    expect(project(facts(rows, { transfers })).summary).toMatchObject({
      spendMinor: 0,
      fromSavingsCreditMinor: 20,
      keptInAccountsMinor: 0,
      bands: { savings_investment: 20 },
    });
  });

  test("[control:B15-REFUND] a cross-Account return nets at the purchase rate before the excess", () => {
    const { purchase, spend, refund, refundsMinor } = projections.otherAccount;
    const rows = [
      row("purchase", purchase),
      row("groceries", spend, { effectiveDate: february.from }),
      row("return", refund, {
        accountId: "another",
        effectiveDate: february.to,
        kind: "refund",
        flowType: "refund",
        purchaseId: "purchase",
        categoryId: "other",
        refundFxDeltaMinor: 3,
      }),
    ];
    expect(project(facts(rows, { period: february })).summary).toMatchObject({
      incomeMinor: 0,
      spendMinor: 0,
      refundsMinor,
      keptInAccountsMinor: 20,
      refundFxDeltaMinor: 3,
    });
  });

  test.each(["purchase", "prior refund"])(
    "[control:B15-REFUND-PERIOD] February omits only current refunds when the %s lacks a rate",
    (missing) => {
      const purchase = row("p", -100, {
        effectiveDate: "2026-01-05",
        ...(missing === "purchase" ? { snapshot: ABSENT_FX_SNAPSHOT } : {}),
      });
      const refund = { kind: "refund", flowType: "refund", purchaseId: purchase.id } as const;
      const prior = row("r1", 10, {
        ...refund,
        effectiveDate: "2026-01-10",
        ...(missing === "prior refund" ? { currency: "EUR", snapshot: ABSENT_FX_SNAPSHOT } : {}),
      });
      const current = row("r2", 20, { ...refund, effectiveDate: "2026-02-10" });
      const ok = row("ok", -50, { effectiveDate: february.from });
      const report = project(facts([purchase, prior, current, ok], { period: february }));
      expect(report.coverage).toMatchObject(
        missing === "purchase"
          ? { status: "partial", reasons: ["missing_rate"], countedRows: 1, omittedRows: 1 }
          : { status: "complete", reasons: [], countedRows: 2, omittedRows: 0 },
      );
      expect(report).toEqual(project(facts([purchase, current, ok], { period: february })));
      expect(report.summary?.spendMinor).toBe(missing === "purchase" ? 50 : 30);
    },
  );

  test("[control:B15-FEES] one real fee, one estimate and one principal reduction", () => {
    const months = syntheticMonths();
    const report = project(facts(months.rows, months));
    expect(report.summary?.bands).toMatchObject({ fees_interest: 593, loan_principal: 9520 });
    expect(report.impliedFxCostMinor).toBe(248);
    expect(
      report.links.find((link) => link.source === "band:fees_interest")?.transactionIds,
    ).toEqual(["fee", "interest"]);
  });

  test("[control:B15-SPLITS] stable remainder or an explicit unavailable breakdown", () => {
    const splits = [
      { id: "b", amountMinor: -50, flowType: "fees_interest", categoryId: "fees" },
      { id: "a", amountMinor: -50, flowType: "essential_regular", categoryId: "rent" },
    ] as const;
    const parent = row("purchase", -100, {
      splits,
      currency: "EUR",
      snapshot: {
        baseAmountMinor: -73,
        fxRate: "0.73",
        fxRateDate: january.to,
        baseCurrency: baseCurrency.code,
      },
    });
    expect(project(facts([parent])).summary).toMatchObject({
      spendMinor: 73,
      bands: { essential_regular: 37, fees_interest: 36 },
    });
    const mixed = [
      { ...splits[0], amountMinor: 10 },
      { ...splits[1], amountMinor: -110 },
    ];
    for (const changed of [
      { ...parent, splits: mixed },
      row("purchase", 0, { splits }),
      { ...parent, snapshot: ABSENT_FX_SNAPSHOT },
    ]) {
      const result = project(facts([changed]));
      expect(result.coverage.unavailableSplitIds).toEqual(["purchase"]);
      expect(result.coverage.reasons).toContain("split_unavailable");
    }
  });
});

describe("I3b_sankey_balances", () => {
  test("[control:B15-PROPERTY] every cut conserves money across 200 seeded ledgers", () => {
    let seed = 401;
    const next = (width: number) => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return seed % width;
    };
    for (let i = 0; i < 200; i++) {
      const rows = [row("income", next(4000) - 500, { flowType: "income" })];
      const transfers: SankeyTransfer[] = [];
      for (let j = 0; j < 15; j++) {
        const id = String(j);
        const amount = next(400) + 1;
        if (next(5) === 0) {
          rows.push(
            row("out" + id, -amount),
            row("in" + id, amount, { accountKind: "savings", accountId: "save" }),
          );
          transfers.push(pair("out" + id, "in" + id));
          continue;
        }
        const purchase = row(id, -amount, {
          categoryId: "c" + next(4),
          merchantId: next(5) ? "m" + next(8) : null,
          flowType: next(2) ? "essential_regular" : "discretionary_irregular",
        });
        rows.push(next(7) ? purchase : { ...purchase, snapshot: ABSENT_FX_SNAPSHOT });
        if (next(4) === 0)
          rows.push(
            row("return" + id, 1 + next(amount), {
              kind: "refund",
              flowType: "refund",
              purchaseId: id,
            }),
          );
      }
      const query = facts(rows, { transfers, basis: next(2) ? "cash" : "accrual" });
      const actual = project(query);
      expect(project({ ...query, rows: [...rows].reverse() })).toEqual(actual);
    }
  });

  test("[control:B15-CYCLE] DFS and the report schema reject a reverse link", () => {
    const report = project(facts([row("one", -3)]));
    const first = report.links[0];
    if (!first) throw new Error("missing link");
    const cyclic = {
      ...report,
      links: [...report.links, { ...first, source: first.target, target: first.source }],
    };
    expect(() => checkGraph(cyclic)).toThrow("cycle");
    expect(SANKEY.report.safeParse(cyclic).success).toBe(false);
  });

  test("[control:B15-OVERFLOW] #254 guards each aggregate and allows the last exact unit", () => {
    const max = 9007199254740991;
    function cases(first: number) {
      const income = row("income", first);
      const debit = row("debit", -first);
      const extra = row("extra", -2);
      const saving = { accountKind: "savings", accountId: "save" };
      const fx = { currency: "EUR", accountId: "wallet" };
      const refund = { kind: "refund", flowType: "refund" } as const;
      const legs = [pair("debit", "plus"), pair("extra", "more")];
      return [
        facts([income, row("bonus", 2)]),
        facts([debit, extra]),
        facts([debit, { ...extra, flowType: "essential_regular" }]),
        facts([{ ...debit, flowType: "fees_interest" }, extra]),
        facts([{ ...debit, flowType: "loan_principal" }, extra]),
        facts([{ ...debit, flowType: "savings_investment" }, extra]),
        facts([income, row("return", 2, refund)]),
        facts([row("r", first, refund), row("s", 2, refund)]),
        facts([debit, row("plus", first, saving), extra, row("more", 2, saving)], {
          transfers: legs,
        }),
        facts(
          [{ ...debit, ...saving }, row("plus", first), { ...extra, ...saving }, row("more", 2)],
          { transfers: legs },
        ),
        facts([row("debit", -1), row("plus", 1, fx), extra, row("more", 2, fx)], {
          transfers: legs.map((leg, i) => ({
            ...leg,
            fxSpreadMinor: i === 0 ? first : 2,
            fxSpreadCurrency: baseCurrency.code,
          })),
        }),
        facts([
          row("p1", -1),
          row("p2", -1),
          row("r1", 1, { ...refund, purchaseId: "p1", refundFxDeltaMinor: first }),
          row("r2", 1, { ...refund, purchaseId: "p2", refundFxDeltaMinor: 2 }),
        ]),
        facts(
          [{ ...debit, ...card }, { ...extra, ...card }, row("pay", -1), row("receipt", 1, card)],
          {
            basis: "cash",
            transfers: [pair("pay", "receipt", { kind: "cc_payment" })],
            statements: [{ paymentId: "pay", purchaseIds: ["debit", "extra"] }],
          },
        ),
      ] satisfies SankeyQuery[];
    }
    for (const input of cases(max - 2))
      expect(JSON.parse(JSON.stringify(project(input)))).toEqual(buildSankey(input));
    for (const input of cases(max))
      expect(() => buildSankey(input)).toThrow(expect.objectContaining({ code: "out_of_range" }));
  });
});

test("I3b_sankey_balances [control:B15-TAIL] an unresolved Category and each Merchant tail conserve the Category amount", () => {
  const report = project(
    facts(
      [
        row("first", -17),
        row("second", -13, { merchantId: "second" }),
        row("third", -7, { merchantId: "third" }),
        row("unknown", -5, { merchantId: null, categoryId: "travel" }),
      ],
      { topMerchantsPerCategory: 1 },
    ),
  );
  expect(report.nodes.find((node) => node.id.endsWith(":food:other"))?.amountMinor).toBe(20);
  expect(report.nodes.find((node) => node.id.endsWith(":travel:unresolved"))?.amountMinor).toBe(5);
});
