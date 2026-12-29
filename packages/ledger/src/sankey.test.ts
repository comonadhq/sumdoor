import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { ABSENT_FX_SNAPSHOT, snapshotAtEffectiveDate } from "./fx";
import {
  projectSankeyReport,
  type SankeyQuery,
  type SankeyReport,
  type SankeyRow,
  sankeySchemas,
  type SankeyTransfer,
  toSankeyProps,
} from "./sankey";
import { scoreTransferCandidates, type TransferPair } from "./transfers";

const baseCurrency = { code: "GBP", exponent: 2 };
const january = { from: "2026-01-01", to: "2026-01-31" };
const february = { from: "2026-02-01", to: "2026-02-28" };
function row(id: string, amountMinor: number, changes: Partial<SankeyRow> = {}): SankeyRow {
  return {
    id,
    spaceId: "space",
    accountId: "current",
    accountKind: "checking",
    currency: "GBP",
    exponent: 2,
    amountMinor,
    effectiveDate: january.from,
    status: "posted",
    synthetic: false,
    kind: "standard",
    flowType: amountMinor > 0 ? "income" : "discretionary_irregular",
    categoryId: "food",
    merchantId: "shop",
    snapshot: {
      baseAmountMinor: amountMinor,
      baseCurrency: "GBP",
      fxRate: "1",
      fxRateDate: january.from,
    },
    ...changes,
  };
}
function query(rows: SankeyRow[], changes: Partial<SankeyQuery> = {}): SankeyQuery {
  return { period: january, basis: "accrual", baseCurrency, rows, ...changes };
}
const schemas = sankeySchemas(z);

describe("I3_hidden_kinds_never_spend", () => {
  test.each([
    "transfer",
    "cc_payment",
    "cash_advance",
    "balance_transfer",
    "loan_payment",
    "cash_withdrawal",
  ] as const)("[control:P10-ROWS] %s never counts as spend or income", (kind) => {
    const report = projectSankeyReport(
      query([row("a", 50, { kind }), row("b", -50, { kind }), row("c", -1)]),
    );
    expect(report.summary).toMatchObject({
      incomeMinor: 0,
      spendMinor: 1,
      fromSavingsCreditMinor: 1,
    });
    expect(report.links.flatMap((link) => link.transactionIds)).not.toContain("a");
  });
});

describe("I3b_sankey_balances", () => {
  test("[control:P10-BALANCE] one residual for the whole period", () => {
    const rows = [row("a", 50), row("b", -30, { effectiveDate: february.to })];
    const report: SankeyReport = projectSankeyReport(
      query(rows, { period: { from: january.from, to: february.to } }),
    );
    expect(report.summary).toMatchObject({
      incomeMinor: 50,
      spendMinor: 30,
      keptInAccountsMinor: 20,
      fromSavingsCreditMinor: 0,
    });
    expect(schemas.props.parse(toSankeyProps(report, { mask: true }))).toMatchObject({
      mask: true,
      partial: false,
    });
  });
});

function pair(
  outflowId: string,
  inflowId: string,
  kind: SankeyTransfer["kind"] = "transfer",
): SankeyTransfer {
  return {
    outflowId,
    inflowId,
    kind,
    status: "confirmed",
    feeTxnIds: [],
    fxSpreadMinor: null,
    fxSpreadCurrency: null,
  };
}

test("[control:P10-NET] loan interest, class withdrawals and a three-Account cycle", () => {
  const savings = { accountKind: "savings", accountId: "save" };
  const loan = { accountKind: "loan", accountId: "loan" };
  const report = projectSankeyReport(
    query(
      [
        row("out", -75),
        row("in", 75, savings),
        row("paid", -120, savings),
        row("received", 120, loan),
        row("debit", -20, loan),
        row("credit", 20),
        row("interest", -10, {
          ...loan,
          kind: "loan_interest",
          flowType: "fees_interest",
          categoryId: "interest",
        }),
      ],
      {
        transfers: [
          pair("out", "in"),
          pair("paid", "received", "loan_payment"),
          pair("debit", "credit"),
        ],
      },
    ),
  );
  expect(report.summary).toMatchObject({
    spendMinor: 10,
    incomeMinor: 0,
    fromSavingsCreditMinor: 100,
    bands: { fees_interest: 10, loan_principal: 90, savings_investment: 0 },
  });
  expect(report.links.find((l) => l.source === "band:loan_principal")?.transactionIds).toEqual(
    ["debit", "interest", "paid", "received", "credit"].sort(),
  );
  checkGraph(report);
});

test("[control:P10-REFUND] a cross-Account refund reuses the purchase rate and excess never becomes income", () => {
  const purchase = row("p", -100, {
    currency: "EUR",
    snapshot: {
      baseCurrency: "GBP",
      baseAmountMinor: -75,
      fxRate: "0.75",
      fxRateDate: january.from,
    },
  });
  const refund = row("r", 50, {
    kind: "refund",
    purchaseId: "p",
    accountId: "other",
    categoryId: "other",
    currency: "EUR",
    snapshot: { baseCurrency: "GBP", baseAmountMinor: 40, fxRate: "0.8", fxRateDate: january.to },
  });
  const unmatched = row("u", 60, { kind: "refund", merchantId: null });
  expect(projectSankeyReport(query([purchase, refund])).summary).toMatchObject({
    incomeMinor: 0,
    spendMinor: 37,
    refundFxDeltaMinor: 2,
  });
  const unresolved = projectSankeyReport(query([purchase, refund, unmatched]));
  expect(unresolved.summary).toMatchObject({
    incomeMinor: 0,
    spendMinor: 37,
    refundsMinor: 60,
    keptInAccountsMinor: 23,
    refundFxDeltaMinor: 2,
  });
  checkGraph(unresolved);
  const report = projectSankeyReport(
    query([purchase, refund, { ...unmatched, merchantId: purchase.merchantId }]),
  );
  expect(report.summary).toMatchObject({
    incomeMinor: 0,
    spendMinor: 0,
    refundsMinor: 23,
    keptInAccountsMinor: 23,
    refundFxDeltaMinor: 2,
  });
  checkGraph(report);
});

describe("P2-1 successive refunds without Splits", () => {
  const purchase = row("purchase", -100);
  const refund = { kind: "refund", purchaseId: purchase.id } as const;
  const first = row("r1", 75, { ...refund, effectiveDate: january.to });

  test("two refunds cannot consume another purchase at the same Merchant", () => {
    const others = [
      row("r2", 75, { ...refund, effectiveDate: january.to }),
      first,
      row("other", -100),
    ];
    const report = projectSankeyReport(query([purchase, ...others]));
    const split = { ...purchase, splits: [{ ...purchase, id: "full" }] };
    expect(report.summary).toMatchObject({ spendMinor: 100, refundsMinor: 50 });
    expect(report).toEqual(projectSankeyReport(query([split, ...others])));
    checkGraph(report);
  });

  test("[control:P10-UNSPLIT] January leaves only 25 for the February refund", () => {
    const second = row("r2", 75, { ...refund, effectiveDate: february.from });
    const other = row("other", -100, { effectiveDate: february.to });
    const report = projectSankeyReport(
      query([second, purchase, other, first], { period: february }),
    );
    expect(report.summary).toMatchObject({ spendMinor: 75, refundsMinor: 50 });
    expect(report.coverage.countedRows).toBe(2);
    expect(report.links.find((link) => link.source === "source:refunds")?.amountMinor).toBe(50);
    checkGraph(report);
  });
});

describe("P2-A successive refunds of a split purchase", () => {
  const purchase = row("purchase", -2, {
    splits: [
      { id: "a", amountMinor: -1, categoryId: "bill", flowType: "essential_regular" },
      { id: "b", amountMinor: -1, categoryId: "food", flowType: "discretionary_irregular" },
    ],
  });
  const refund = { kind: "refund", purchaseId: purchase.id } as const;
  const first = row("r1", 1, { ...refund, effectiveDate: january.to });
  const second = row("r2", 1, { ...refund, effectiveDate: february.from });

  test("two refunds of one unit exhaust both Splits in one period", () => {
    const report = projectSankeyReport(
      query([{ ...second, effectiveDate: january.to }, purchase, first]),
    );
    expect(report.summary).toMatchObject({
      spendMinor: 0,
      refundsMinor: 0,
      bands: { essential_regular: 0, discretionary_irregular: 0 },
    });
    expect(report.nodes).toEqual([]);
    checkGraph(report);
  });

  test("the February refund uses the Split left after January", () => {
    const rows = [second, purchase, first];
    const jan = projectSankeyReport(query(rows));
    expect(jan.summary?.bands).toMatchObject({ essential_regular: 0, discretionary_irregular: 1 });
    const feb = projectSankeyReport(
      query([...rows, row("food", -1, { effectiveDate: february.to })], { period: february }),
    );
    expect(feb.summary).toMatchObject({ spendMinor: 0, refundsMinor: 0 });
    expect(feb.coverage.countedRows).toBe(2);
    const both = projectSankeyReport(query(rows, { period: { ...january, to: february.to } }));
    expect(both.summary).toMatchObject({ spendMinor: 0, refundsMinor: 0 });
    for (const report of [jan, feb, both]) checkGraph(report);
  });

  test("the excess goes to Refunds after the last Split", () => {
    const extra = row("r3", 1, { ...refund, effectiveDate: second.effectiveDate });
    const report = projectSankeyReport(
      query([extra, second, purchase, first, row("food", -1)], {
        period: { ...january, to: february.to },
      }),
    );
    expect(report.summary).toMatchObject({ spendMinor: 1, refundsMinor: 1, incomeMinor: 0 });
    expect(report.links.find((link) => link.source === "source:refunds")?.amountMinor).toBe(1);
    expect(
      report.links.find((link) => link.source === "band:discretionary_irregular")?.transactionIds,
    ).toEqual(["food", "purchase", "r2"]);
    checkGraph(report);
  });
});

test("[control:P10-SPLIT] stable split remainder, invalid signs and missing snapshots", () => {
  const first = {
    id: "a",
    amountMinor: -1,
    categoryId: "bill",
    flowType: "essential_regular",
  } as const;
  const second = { ...first, id: "b", categoryId: "fee", flowType: "fees_interest" } as const;
  const split = row("s", -2, {
    splits: [second, first],
    snapshot: { baseCurrency: "GBP", baseAmountMinor: -3, fxRate: "1.5", fxRateDate: january.from },
  });
  expect(projectSankeyReport(query([split])).summary).toMatchObject({
    spendMinor: 3,
    bands: { essential_regular: 2, fees_interest: 1 },
  });
  const report = projectSankeyReport(
    query([
      { ...split, splits: [first, { ...second, amountMinor: 1 }] },
      row("zero", 0, { splits: [first] }),
      row("missing", -1, { splits: [first], snapshot: ABSENT_FX_SNAPSHOT }),
    ]),
  );
  expect(report.coverage).toMatchObject({
    status: "partial",
    unavailableSplitIds: ["missing", "s", "zero"],
  });
  expect(report.summary?.spendMinor).toBe(3);
});

const card = { accountKind: "credit_card", accountId: "card" };
const statementRows = [
  row("a", -100, { ...card, flowType: "essential_regular" }),
  row("b", -200, card),
  row("payment", -101, { effectiveDate: february.from, kind: "cc_payment" }),
  row("receipt", 101, { ...card, effectiveDate: february.from, kind: "cc_payment" }),
];
const statement = { paymentId: "payment", purchaseIds: ["b", "a"] };
const payment = pair("payment", "receipt", "cc_payment");
test("[control:P10-CASH] a partial payment moves only its shares on the paying leg date", () => {
  const facts = { statements: [statement], transfers: [payment] };
  expect(projectSankeyReport(query(statementRows, facts)).summary?.spendMinor).toBe(300);
  expect(
    projectSankeyReport(query(statementRows, { ...facts, basis: "cash" })).summary?.spendMinor,
  ).toBe(0);
  const paid = projectSankeyReport(
    query(statementRows, { ...facts, period: february, basis: "cash" }),
  );
  expect(paid.summary).toMatchObject({
    spendMinor: 101,
    bands: { essential_regular: 34, discretionary_irregular: 67 },
  });
  expect(paid.links.find((l) => l.source === "band:essential_regular")?.transactionIds).toEqual([
    "a",
    "payment",
  ]);
  checkGraph(paid);
  const gap = projectSankeyReport(
    query(statementRows, { basis: "cash", period: february, transfers: [payment] }),
  );
  expect(gap.coverage).toMatchObject({ status: "not_available", reasons: ["statement_gap"] });
  expect(gap.summary).toBeNull();
});

function checkGraph(report: SankeyReport) {
  const props = toSankeyProps(schemas.report.parse(report), { mask: false });
  expect(schemas.props.parse(props)).toEqual(props);
  const nodes = new Map(props.nodes.map((node) => [node.id, node]));
  expect(nodes.size).toBe(props.nodes.length);
  const incoming = new Map<string, bigint>();
  const outgoing = new Map<string, bigint>();
  const columns = { source: 0, band: 1, category: 2, merchant: 3 };
  const seen = new Set<string>();
  for (const link of props.links) {
    const source = nodes.get(link.source);
    const target = nodes.get(link.target);
    if (!source || !target) throw new Error("missing node");
    expect(columns[target.column]).toBe(columns[source.column] + 1);
    const key = JSON.stringify([source.id, target.id]);
    expect(seen.has(key)).toBe(false);
    seen.add(key);
    expect(link.transactionIds).toEqual([...new Set(link.transactionIds)].sort());
    incoming.set(target.id, (incoming.get(target.id) ?? 0n) + BigInt(link.amountMinor));
    outgoing.set(source.id, (outgoing.get(source.id) ?? 0n) + BigInt(link.amountMinor));
  }
  let sources = 0n,
    sinks = 0n;
  for (const node of nodes.values()) {
    const amount = BigInt(node.amountMinor);
    if (node.column === "source") sources += amount;
    else expect(incoming.get(node.id)).toBe(amount);
    if (outgoing.has(node.id)) expect(outgoing.get(node.id)).toBe(amount);
    else {
      expect(node.column).not.toBe("source");
      sinks += amount;
    }
  }
  expect(sources).toBe(sinks);
  if (report.summary) {
    expect(BigInt(report.summary.sourcesMinor)).toBe(sources);
    expect(BigInt(report.summary.sinksMinor)).toBe(sinks);
  } else expect(nodes.size).toBe(0);
}

test("a purchase credit on the Statement reduces the amount still payable only once", () => {
  const credit = row("credit", 99, { ...card, kind: "refund", purchaseId: "a" });
  const facts = {
    transfers: [payment],
    statements: [{ paymentId: "payment", purchaseIds: ["b"], creditIds: ["credit"] }],
  };
  const paid = projectSankeyReport(
    query([row("b", -200, card), { ...credit, purchaseId: "b" }, ...statementRows.slice(2)], {
      ...facts,
      period: { ...january, to: february.to },
      basis: "cash",
    }),
  );
  expect(paid.summary).toMatchObject({ spendMinor: 101, refundsMinor: 0 });
});

const months = [
  january,
  { from: "2026-03-01", to: "2026-03-31" },
  { from: "2026-04-01", to: "2026-04-30" },
];
const historySchema = z.array(
  z.object({
    line: z.int(),
    bookedDate: z.iso.date(),
    currency: z.enum(["GBP", "EUR", "USD"]),
    amountMinor: z.int(),
    counterparty: z.string().nullable(),
    description: z.string().nullable(),
  }),
);
const cardGroups = [
  { payment: 1127, purchases: [828, 835, 990] },
  { payment: 1154, purchases: [821, 851, 869, 969] },
  { payment: 1193, purchases: [941, 943, 959, 1024] },
];
const refunds = new Map([
  ["amex-uk-5", "amex-uk-3"],
  ["chase-5", "chase-4"],
  ["starling-7", "starling-2"],
]);
const rates = { GBP: "1", EUR: "0.85", USD: "0.75" };
const fees = new Set(["barclays-6", "chase-3"]);
const bills = new Set([
  "n26-3",
  "starling-3",
  "barclays-3",
  "monzo-838",
  "monzo-1070",
  "monzo-1090",
  "monzo-1179",
  "monzo-851",
]);

function readGolden(path: string): unknown {
  return JSON.parse(readFileSync(join(import.meta.dir, path), "utf8"));
}

function importRows() {
  const rows = new Map<string, SankeyRow>();
  const merchants = new Map<string, string>();
  for (const bank of [
    "monzo",
    "starling",
    "amex-uk",
    "barclays",
    "chase",
    "n26",
    "wise",
    "revolut",
  ]) {
    const history = historySchema.parse(readGolden("../../import/goldens/" + bank + ".rows.json"));
    for (const source of history) {
      const { line, amountMinor, currency, bookedDate: effectiveDate } = source;
      if (!months.some(({ from, to }) => effectiveDate >= from && effectiveDate <= to)) continue;
      const id = bank + "-" + line;
      const group =
        bank === "monzo" ? cardGroups.find((group) => group.purchases.includes(line)) : undefined;
      const isCard = bank === "amex-uk" || bank === "chase" || group !== undefined;
      const key = source.counterparty ?? source.description;
      if (key && !merchants.has(key)) merchants.set(key, "m" + merchants.size);
      const purchaseId = refunds.get(id);
      const flowType = purchaseId
        ? "refund"
        : amountMinor > 0
          ? "income"
          : fees.has(id)
            ? "fees_interest"
            : bills.has(id)
              ? "essential_regular"
              : "discretionary_irregular";
      const categoryId =
        flowType === "income"
          ? "receipts"
          : flowType === "fees_interest"
            ? "charges"
            : flowType === "essential_regular"
              ? "bills"
              : "purchases";
      rows.set(
        id,
        row(id, amountMinor, {
          effectiveDate,
          currency,
          accountKind: isCard ? "credit_card" : "checking",
          accountId: group ? "card-" + group.payment : bank + "-" + currency,
          kind: purchaseId ? "refund" : "standard",
          purchaseId,
          flowType,
          categoryId,
          merchantId: key ? (merchants.get(key) ?? null) : null,
          snapshot: snapshotAtEffectiveDate({
            amountMinor,
            currency: { code: currency, exponent: 2 },
            base: baseCurrency,
            effectiveDate,
            rate: { rate: rates[currency], rateDate: effectiveDate },
          }),
        }),
      );
    }
  }
  return rows;
}

function t10() {
  const rows = importRows();
  const historyCount = rows.size;
  function get(id: string) {
    const source = rows.get(id);
    if (!source) throw new Error("missing fixture row " + id);
    return source;
  }
  const pairs: TransferPair[] = [];
  function leg(source: SankeyRow) {
    return {
      ...source,
      institutionId: null,
      method: "transfer",
      originalCurrency: source.currency,
      originalAmountMinor: source.amountMinor,
    };
  }
  function opposite(id: string, accountKind: string, accountId: string) {
    const source = get(id);
    const oppositeId = "mirror-" + id;
    const snapshot = source.snapshot;
    if (snapshot.baseAmountMinor === null) throw new Error("missing snapshot");
    const counterpart = {
      ...source,
      id: oppositeId,
      accountKind,
      accountId,
      amountMinor: -source.amountMinor,
      snapshot: { ...snapshot, baseAmountMinor: -snapshot.baseAmountMinor },
    };
    pairs.push({ a: leg(source), b: leg(counterpart) });
    rows.set(oppositeId, counterpart);
    return oppositeId;
  }
  const savings = z
    .object({ monzoSavingsLines: z.array(z.int()) })
    .parse(readGolden("../goldens/transfers/goldens.json"));
  for (const line of savings.monzoSavingsLines) {
    const id = "monzo-" + line;
    if (rows.has(id)) opposite(id, "savings", "savings");
  }
  const statements: NonNullable<SankeyQuery["statements"]>[number][] = [];
  for (const { payment, purchases } of cardGroups) {
    const paymentId = "monzo-" + payment;
    const purchaseIds = purchases.map((line) => "monzo-" + line);
    expect(purchaseIds.reduce((sum, id) => sum + get(id).amountMinor, 0)).toBe(
      get(paymentId).amountMinor,
    );
    opposite(paymentId, "credit_card", "card-" + payment);
    statements.push({ paymentId, purchaseIds });
  }
  for (const bank of ["amex-uk", "chase"]) {
    const paymentId = opposite(bank + "-6", "checking", "pay-" + bank);
    statements.push({
      paymentId,
      purchaseIds: [2, 3, 4].map((line) => bank + "-" + line),
      creditIds: [bank + "-5"],
    });
  }
  opposite("starling-5", "loan", "loan");
  const a = leg(get("revolut-4"));
  const b = leg(get("revolut-7"));
  pairs.push({
    a,
    b,
    fx: {
      base: baseCurrency,
      rates: new Map([["EUR", { rate: rates.EUR, rateDate: a.effectiveDate }]]),
    },
  });
  const transfers = scoreTransferCandidates(pairs).map((verdict) => {
    if (verdict.status !== "auto") throw new Error("unexpected " + verdict.status);
    return verdict;
  });
  return { historyCount, transfers, statements, rows: [...rows.values()] };
}

function replay() {
  const { rows, transfers, statements, historyCount } = t10();
  const validIds = new Set(rows.map((r) => r.id));
  const results = months.flatMap((period) =>
    (["accrual", "cash"] as const).map((basis) => {
      const input = query(rows, {
        period,
        basis,
        transfers,
        statements,
        topMerchantsPerCategory: 3,
      });
      const report = projectSankeyReport(input);
      checkGraph(report);
      expect(
        projectSankeyReport({
          ...input,
          rows: [...rows].reverse(),
          transfers: [...transfers].reverse(),
        }),
      ).toEqual(report);
      expect(report.coverage.status).toBe("complete");
      const props = toSankeyProps(report, { mask: false });
      const drill = props.links.map((link) => link.transactionIds);
      expect(drill.flat().every((id) => validIds.has(id))).toBe(true);
      const drillSha256 = createHash("sha256").update(JSON.stringify(drill)).digest("hex");
      return {
        ...report,
        links: props.links.map(({ transactionIds, ...link }) => ({
          ...link,
          count: transactionIds.length,
        })),
        drillSha256,
      };
    }),
  );
  return { historyCount, paired: transfers.length, results };
}

test("I3b_sankey_balances [control:P10-GOLDENS] three T10 months through both bases", () => {
  const actual = replay();
  expect(readGolden("../goldens/sankey/goldens.json")).toEqual(actual);
});

test("I3_hidden_kinds_never_spend skips invisible rows and keeps a locked Flow type", () => {
  const omitted: Partial<SankeyRow>[] = [
    { removedAt: january.from },
    { mergedIntoId: "live" },
    { supersededById: "live" },
    { status: "excluded" },
    { status: "needs_review" },
    { held: true },
  ];
  const rows = omitted.map((change, i) => row(String(i), i % 2 ? 40 : -40, change));
  const kept = row("live", -25, {
    flowType: "essential_regular",
    status: "pending",
    lockedFields: ["flow_type"],
  });
  const report = projectSankeyReport(query([...rows, kept]));
  expect(report.summary).toMatchObject({
    incomeMinor: 0,
    spendMinor: 25,
    bands: { essential_regular: 25 },
  });
  expect(report.coverage.countedRows).toBe(1);
  checkGraph(report);
});

test("I3b_sankey_balances hides same-class moves and nets savings separately from investment", () => {
  const savings = { accountId: "s", accountKind: "savings" };
  const rows = [
    row("a", -200, savings),
    row("b", 200, { ...savings, accountId: "t" }),
    row("c", -70),
    row("d", 70, { accountId: "another" }),
    row("e", -50, savings),
    row("f", 50, { accountKind: "investment", accountId: "fund" }),
    row("g", -10),
    row("h", 10, savings),
  ];
  const report = projectSankeyReport(
    query(rows, { transfers: [pair("a", "b"), pair("c", "d"), pair("e", "f"), pair("g", "h")] }),
  );
  expect(report.summary).toMatchObject({
    incomeMinor: 0,
    spendMinor: 0,
    sourcesMinor: 50,
    bands: { savings_investment: 50 },
  });
  expect(report.links.find((l) => l.source === "band:savings_investment")?.transactionIds).toEqual([
    "e",
    "f",
  ]);
  checkGraph(report);
});

test("[control:P10-FX] the linked real fee counts once and the estimate stays outside cash flow", () => {
  const rows = [
    row("out", -1000),
    row("in", 1140, { currency: "EUR", accountId: "pocket" }),
    row("fee", -10, { flowType: "fees_interest" }),
  ];
  const transfer = {
    ...pair("out", "in"),
    feeTxnIds: ["fee"],
    fxSpreadCurrency: "GBP",
    fxSpreadMinor: 21,
  };
  const report = projectSankeyReport(query(rows, { transfers: [transfer] }));
  expect(report.impliedFxCostMinor).toBe(21);
  expect(report.summary).toMatchObject({
    incomeMinor: 0,
    spendMinor: 10,
    sinksMinor: 10,
    bands: { fees_interest: 10 },
  });
  expect(new Set(report.links.flatMap((l) => l.transactionIds))).toEqual(new Set(["fee"]));
  expect(
    projectSankeyReport(query(rows, { transfers: [{ ...transfer, fxSpreadMinor: null }] }))
      .impliedFxCostMinor,
  ).toBeNull();
  checkGraph(report);
});

test("[control:P10-COVERAGE] unavailable and partial snapshots differ from an empty period", () => {
  const missing = row("missing", -1, { snapshot: ABSENT_FX_SNAPSHOT });
  const stale = row("stale", 10, {
    lockedFields: ["base_amount_minor"],
    snapshot: { baseCurrency: "EUR", baseAmountMinor: 12, fxRate: "1.2", fxRateDate: january.from },
  });
  const report = projectSankeyReport(query([missing, stale]));
  expect(report.coverage).toMatchObject({
    status: "not_available",
    reasons: ["missing_rate"],
    countedRows: 0,
    omittedRows: 2,
  });
  expect(report.summary).toBeNull();
  checkGraph(report);
  const history = { completeFrom: "2026-01-02", accounts: 5, coveredAccounts: 2 };
  const partial = projectSankeyReport(query([missing, stale, row("ok", 20)], { history }));
  expect(partial.coverage).toMatchObject({
    ...history,
    status: "partial",
    reasons: ["history_shallow", "missing_rate"],
    countedRows: 1,
    omittedRows: 2,
  });
  expect(partial.summary?.incomeMinor).toBe(20);
  expect(toSankeyProps(partial, { mask: true }).partial).toBe(true);
  checkGraph(partial);
  const empty = projectSankeyReport(query([]));
  expect(empty.coverage.status).toBe("complete");
  expect(empty.summary?.sourcesMinor).toBe(0);
  checkGraph(empty);
});

test("a net income reversal is a positive sink outside spend", () => {
  const result = projectSankeyReport(
    query([row("debit", -75, { flowType: "income" }), row("credit", 50)]),
  );
  expect(result.summary).toMatchObject({
    incomeMinor: -25,
    fromSavingsCreditMinor: 25,
    spendMinor: 0,
    refundsMinor: 0,
  });
  checkGraph(result);
});

test("the Other node is local to its Category with separate unresolved amounts", () => {
  const rows = [
    row("a", -70),
    row("b", -20, { merchantId: "other" }),
    row("c", -5, { merchantId: "tail" }),
    row("d", -10, { merchantId: null }),
    row("e", -15, { categoryId: "travel" }),
    row("f", -10, { categoryId: "travel", merchantId: "another" }),
  ];
  const result = projectSankeyReport(query(rows, { topMerchantsPerCategory: 1 }));
  expect(
    result.links
      .filter((l) => l.target.endsWith(":other"))
      .map((l) => [l.amountMinor, l.transactionIds]),
  ).toEqual([
    [25, ["b", "c"]],
    [10, ["f"]],
  ]);
  expect(result.links.find((l) => l.target.endsWith(":unresolved"))?.amountMinor).toBe(10);
  checkGraph(result);
});

test("the report boundary rejects a planted cycle, dangling link and width change", () => {
  const props = toSankeyProps(projectSankeyReport(query([row("a", -100)])), { mask: false });
  const first = props.links[0];
  if (!first) throw new Error("missing test link");
  for (const change of [
    { source: first.target },
    { target: "absent" },
    { amountMinor: 99 },
    { amountMinor: 0 },
  ]) {
    const links = [{ ...first, ...change }, ...props.links.slice(1)];
    expect(schemas.props.safeParse({ ...props, links }).success).toBe(false);
  }
});

test("strict calendar periods, basis and currency at the report boundary", () => {
  for (const from of ["2026-02-29", "2026-02-01", "2026-01-32", "2026-1-01", "0000-00-00"]) {
    const period = { ...january, from };
    expect(() => projectSankeyReport(query([], { period }))).toThrow(RangeError);
    expect(schemas.query.safeParse({ period, basis: "cash", baseCurrency }).success).toBe(false);
  }
  const good = {
    basis: "cash" as const,
    period: { from: "2024-02-29", to: "2024-02-29" },
    baseCurrency,
  };
  expect(schemas.query.parse(good)).toEqual(good);
  expect(schemas.query.safeParse({ ...good, basis: "weekly" }).success).toBe(false);
  expect(
    schemas.query.safeParse({ ...good, baseCurrency: { code: "gbp", exponent: 2 } }).success,
  ).toBe(false);
  expect(() =>
    projectSankeyReport(query([row("invalid", 1, { effectiveDate: "2026-02-29" })])),
  ).toThrow(RangeError);
});

test("[control:P10-RANGE] #254 guards aggregates before conversion", () => {
  const max = Number.MAX_SAFE_INTEGER;
  const exact = projectSankeyReport(query([row("a", max - 2), row("b", 2)]));
  expect(exact.summary?.keptInAccountsMinor).toBe(max);
  checkGraph(exact);
  const cases = [
    query([row("a", max), row("b", 2)]),
    query([row("a", -max), row("b", -2)]),
    query([row("a", -max), row("b", -2, { flowType: "essential_regular" })]),
    query([row("a", max), row("b", 2, { kind: "refund" })]),
    query([row("a", -max, { flowType: "loan_principal" }), row("b", -2)]),
    query(
      [
        row("a", -max),
        row("b", max, { accountId: "s", accountKind: "savings" }),
        row("c", -2),
        row("d", 2, { accountId: "s", accountKind: "savings" }),
      ],
      { transfers: [pair("a", "b"), pair("c", "d")] },
    ),
    query(
      [
        row("a", -1),
        row("b", 1, { accountId: "pocket", currency: "EUR" }),
        row("c", -1),
        row("d", 1, { accountId: "pocket", currency: "EUR" }),
      ],
      {
        transfers: [
          { ...pair("a", "b"), fxSpreadMinor: max, fxSpreadCurrency: "GBP" },
          { ...pair("c", "d"), fxSpreadMinor: 2, fxSpreadCurrency: "GBP" },
        ],
      },
    ),
  ];
  for (const input of cases)
    expect(() => projectSankeyReport(input)).toThrow(
      expect.objectContaining({ code: "out_of_range" }),
    );
});

test("I3b_sankey_balances [control:P10-PROPERTY] generated ledgers preserve every cut", () => {
  let seed = 172;
  function next(bound: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % bound;
  }
  const flows = [
    "essential_regular",
    "discretionary_irregular",
    "fees_interest",
    "loan_principal",
    "savings_investment",
    "income",
    "refund",
  ] as const;
  for (let n = 0; n < 250; n++) {
    const rows = Array.from({ length: next(35) }, (_, i) => {
      const flowType = flows[next(flows.length)] ?? "income";
      const sign = flowType === "refund" || (flowType === "income" && next(5) > 0) ? 1 : -1;
      const r = row("r" + i, sign * next(50000), {
        categoryId: "c" + next(5),
        merchantId: next(4) ? "m" + next(12) : null,
        flowType,
      });
      return next(8) ? r : { ...r, snapshot: ABSENT_FX_SNAPSHOT };
    });
    const data = query(rows, {
      basis: n % 2 ? "accrual" : "cash",
      topMerchantsPerCategory: next(4),
    });
    const report = projectSankeyReport(data);
    checkGraph(report);
    expect(projectSankeyReport({ ...data, rows: [...rows].reverse() })).toEqual(report);
  }
});

test("the previous Base currency and switch status are independent of coverage", () => {
  const rows = [row("paid", -50)];
  for (const status of ["running", "failed"] as const) {
    const report = projectSankeyReport(query(rows, { baseCurrencyRun: { status, to: "EUR" } }));
    expect(schemas.report.parse(report)).toMatchObject({
      baseCurrency,
      coverage: { status: "complete" },
      summary: { spendMinor: 50 },
      currencySwitch: { status: status === "running" ? "updating" : "failed", to: "EUR" },
    });
  }
});

test("two partial payments exhaust a rounded foreign purchase at its original snapshot", () => {
  const purchase = row("purchase", -4, {
    ...card,
    currency: "EUR",
    snapshot: {
      baseCurrency: "GBP",
      baseAmountMinor: -3,
      fxRate: "0.75",
      fxRateDate: january.from,
    },
  });
  const rows = [purchase];
  const transfers: SankeyTransfer[] = [];
  const statements: NonNullable<SankeyQuery["statements"]>[number][] = [];
  for (const effectiveDate of [january.to, february.from]) {
    const id = "payment-" + effectiveDate;
    rows.push(
      row(id, -2, { currency: "EUR", effectiveDate }),
      row("to-" + id, 2, { ...card, currency: "EUR", effectiveDate }),
    );
    transfers.push(pair(id, "to-" + id, "cc_payment"));
    statements.push({ paymentId: id, purchaseIds: ["purchase"] });
  }
  const spend = (period: typeof january) =>
    projectSankeyReport(query(rows, { period, basis: "cash", statements, transfers })).summary
      ?.spendMinor;
  expect([spend(january), spend(february), spend({ ...january, to: february.to })]).toEqual([
    2, 1, 3,
  ]);
});

test("a later Statement credit cannot change the allocation of an earlier payment", () => {
  const credit = row("refund", 100, {
    ...card,
    kind: "refund",
    purchaseId: "a",
    effectiveDate: "2026-03-01",
  });
  const paymentTwo = row("pay-2", -99, { effectiveDate: "2026-03-02" });
  const creditTwo = row("card-2", 99, { ...card, effectiveDate: "2026-03-02" });
  const facts = {
    statements: [statement, { ...statement, paymentId: "pay-2", creditIds: ["refund"] }],
    transfers: [payment, pair("pay-2", "card-2", "cc_payment")],
  };
  const report = projectSankeyReport(
    query([...statementRows, credit, paymentTwo, creditTwo], {
      ...facts,
      period: february,
      basis: "cash",
    }),
  );
  expect(report.summary?.bands.essential_regular).toBe(34);
});

const cardRefund = { ...card, kind: "refund", purchaseId: "purchase" } as const;
test.each([0, 100])(
  "C1 cash ignores a returned unpaid purchase with %i in checking spend",
  (spend) => {
    const rows = [row("purchase", -100, card), row("refund", 100, cardRefund)];
    if (spend) rows.push(row("groceries", -spend));
    const report = projectSankeyReport(query(rows, { basis: "cash" }));
    expect(report.summary).toMatchObject({
      spendMinor: spend,
      refundsMinor: 0,
      keptInAccountsMinor: 0,
    });
    checkGraph(report);
  },
);

test("C1 an unmatched card refund leaves a gap in cash coverage", () => {
  const report = projectSankeyReport(
    query([row("refund", 100, { ...card, kind: "refund" })], { basis: "cash" }),
  );
  expect(report.coverage).toMatchObject({ status: "not_available", reasons: ["statement_gap"] });
  expect(report.summary).toBeNull();
  checkGraph(report);
});

function cardPayment(amount: number, currency = "GBP") {
  return [
    row("payment", -amount, { currency, effectiveDate: january.to }),
    row("receipt", amount, { ...card, currency, effectiveDate: january.to }),
  ];
}

describe("P2-cross [control:P10-CROSS-CARD] a refund on another card", () => {
  const credit = row("refund", 50, {
    ...cardRefund,
    accountId: "card-b",
    effectiveDate: "2026-01-15",
  });

  test.each(["paid", "unpaid", "checking"])("keeps the %s purchase intact on cash", (kind) => {
    const purchase = row("purchase", -100, kind === "checking" ? {} : card);
    const input = query([purchase, credit, ...(kind === "paid" ? cardPayment(100) : [])], {
      transfers: kind === "paid" ? [payment] : [],
      statements: kind === "paid" ? [{ paymentId: "payment", purchaseIds: [purchase.id] }] : [],
    });
    const accrual = projectSankeyReport(input);
    expect(accrual.coverage.status).toBe("complete");
    expect(accrual.summary).toMatchObject({ spendMinor: 50, refundsMinor: 0 });
    checkGraph(accrual);

    const cash = projectSankeyReport({ ...input, basis: "cash" });
    expect(cash.coverage).toMatchObject({
      status: kind === "unpaid" ? "not_available" : "partial",
      reasons: ["statement_gap"],
      omittedRows: 1,
    });
    if (kind === "unpaid") expect(cash.summary).toBeNull();
    else expect(cash.summary).toMatchObject({ spendMinor: 100, refundsMinor: 0 });
    checkGraph(cash);
  });
});

describe("H5-I1 mixed refunds on a card purchase", () => {
  const period = { from: january.from, to: february.to };
  const purchase = row("p1", -100, card);
  const other = row("p2", -100, card);
  const match = { kind: "refund", purchaseId: purchase.id } as const;
  function paidQuery(purchases: SankeyRow[], credits: SankeyRow[], paid: number) {
    return query([...credits, ...purchases, ...cardPayment(paid, purchases[0]?.currency)], {
      basis: "cash",
      period,
      transfers: [payment],
      statements: [{ paymentId: "payment", purchaseIds: purchases.map((p) => p.id) }],
    });
  }

  function compare(input: SankeyQuery, spendMinor: number, refundsMinor: number, fx = 0) {
    for (const basis of ["accrual", "cash"] as const) {
      const report = projectSankeyReport({ ...input, basis });
      expect(report.coverage.status).toBe("complete");
      expect(report.summary).toMatchObject({ spendMinor, refundsMinor, refundFxDeltaMinor: fx });
      checkGraph(report);
    }
  }

  for (const first of ["card", "checking"]) {
    function mixed(amount: number, changes: Partial<SankeyRow> = {}) {
      const attrs = { ...match, ...changes };
      return [
        row("checking", amount, {
          ...attrs,
          effectiveDate: first === "checking" ? february.from : february.to,
        }),
        row("credit", amount, {
          ...card,
          ...attrs,
          effectiveDate: first === "card" ? february.from : february.to,
        }),
      ];
    }

    test(`[control:P10-MIXED] ${first} first keeps the other purchase intact`, () => {
      const input = paidQuery([purchase, other], mixed(75), 200);
      compare(input, 100, 50);
      const refund = projectSankeyReport(input).links.find(
        (link) => link.source === "source:refunds",
      );
      expect(refund?.transactionIds).toContain(first === "card" ? "checking" : "credit");
    });

    test(`${first} first rounds the two EUR refunds together`, () => {
      const euro = row("pFx", -100, {
        ...card,
        currency: "EUR",
        snapshot: {
          baseCurrency: "GBP",
          baseAmountMinor: -75,
          fxRate: "0.75",
          fxRateDate: january.from,
        },
      });
      const credits = mixed(50, {
        currency: "EUR",
        purchaseId: euro.id,
        snapshot: {
          baseCurrency: "GBP",
          baseAmountMinor: 40,
          fxRate: "0.80",
          fxRateDate: february.from,
        },
      });
      const input = paidQuery([euro], credits, 100);
      compare(input, 0, 0, 5);
      const last = projectSankeyReport({ ...input, period: { ...february, from: february.to } });
      expect(last.summary).toMatchObject({ refundsMinor: 37, refundFxDeltaMinor: 3 });
      checkGraph(last);
    });

    test(`${first} first reverses each Split once`, () => {
      const split = row("p1", -2, {
        ...card,
        splits: [
          { id: "a", amountMinor: -1, categoryId: "bill", flowType: "essential_regular" },
          { id: "b", amountMinor: -1, categoryId: "food", flowType: "discretionary_irregular" },
        ],
      });
      compare(paidQuery([split], mixed(1), 2), 0, 0);
    });
  }

  test("a checking refund after partial payment leaves the unpaid principal for the card credit", () => {
    const credits = [
      row("credit", 75, { ...card, ...match, effectiveDate: february.to }),
      row("checking", 50, { ...match, effectiveDate: february.from }),
    ];
    const input = paidQuery([purchase, other], credits, 120);
    const cash = projectSankeyReport(input);
    expect(cash.summary).toMatchObject({ spendMinor: 60, refundsMinor: 25 });
    expect(cash.coverage.status).toBe("complete");
    checkGraph(cash);
    const last = projectSankeyReport({ ...input, period: { ...february, from: february.to } });
    expect(last.summary).toMatchObject({ spendMinor: 0, refundsMinor: 35 });
    checkGraph(last);
  });

  test("a checking refund before payment leaves the card balance payable", () => {
    const credits = [
      row("checking", 75, { ...match, effectiveDate: "2026-01-15" }),
      row("credit", 50, { ...card, ...match, effectiveDate: february.from }),
    ];
    compare(paidQuery([purchase, other], credits, 200), 100, 25);
  });

  test("a card credit cancels debt already refunded to checking without reducing other spend", () => {
    const credits = [
      row("checking", 75, { ...match, effectiveDate: february.from }),
      row("credit", 75, { ...card, ...match, effectiveDate: february.to }),
    ];
    const input = paidQuery([purchase, other], credits, 120);
    const cash = projectSankeyReport(input);
    expect(cash.summary).toMatchObject({ spendMinor: 60, refundsMinor: 50 });
    checkGraph(cash);
    const last = projectSankeyReport({ ...input, period: { ...february, from: february.to } });
    expect(last.summary).toMatchObject({ spendMinor: 0, refundsMinor: 35 });
    checkGraph(last);
  });

  test.each(["checking", "card"])(
    "a credit on another card uses the %s purchase cap once",
    (kind) => {
      const credits = [
        row("checking", 75, { ...match, effectiveDate: february.to }),
        row("credit", 50, { ...card, ...match, accountId: "card-b", effectiveDate: february.from }),
      ];
      const input =
        kind === "card"
          ? paidQuery([purchase, other], credits, 200)
          : query([row("p1", -100), row("p2", -100), ...credits], { period, basis: "cash" });
      const report = projectSankeyReport(input);
      expect(report.coverage).toMatchObject({ reasons: ["statement_gap"], omittedRows: 1 });
      expect(report.summary).toMatchObject({ spendMinor: 150, refundsMinor: 25 });
      checkGraph(report);
    },
  );
});

describe("H5-M1 [control:P10-INVALID-SPLIT] refunds with an invalid Split", () => {
  const purchase = row("p1", -100, {
    ...card,
    splits: [{ id: "bad", amountMinor: -50, categoryId: "bill", flowType: "essential_regular" }],
  });
  const match = { ...card, kind: "refund", purchaseId: purchase.id } as const;
  const first = row("first", 75, { ...match, effectiveDate: february.from });
  const second = row("second", 75, { ...match, effectiveDate: february.to });

  test("the parent amount protects unrelated spend on both bases", () => {
    const rows = [purchase, row("p2", -100, card), first, second, ...cardPayment(200)];
    for (const basis of ["cash", "accrual"] as const) {
      const report = projectSankeyReport(
        query(rows, {
          basis,
          period: { from: january.from, to: february.to },
          transfers: [payment],
          statements: [{ paymentId: "payment", purchaseIds: ["p1", "p2"] }],
        }),
      );
      expect(report.coverage).toMatchObject({
        status: "partial",
        reasons: ["split_unavailable"],
        unavailableSplitIds: [purchase.id],
      });
      expect(report.summary).toMatchObject({ spendMinor: 100, refundsMinor: 50 });
      checkGraph(report);
    }
  });

  test("a prior refund leaves only 25 of the parent for February", () => {
    const rows = [
      purchase,
      { ...first, effectiveDate: january.to },
      second,
      row("p2", -100, { effectiveDate: february.from }),
    ];
    const report = projectSankeyReport(query(rows, { period: february }));
    expect(report.coverage.unavailableSplitIds).toEqual([purchase.id]);
    expect(report.summary).toMatchObject({ spendMinor: 75, refundsMinor: 50 });
    checkGraph(report);
  });

  test("an absorbed credit flags the invalid Split only in its own period on cash", () => {
    const input = query([purchase, first], { basis: "cash" });
    expect(projectSankeyReport(input).coverage.reasons).toEqual([]);
    const report = projectSankeyReport({ ...input, period: february });
    expect(report.coverage.reasons).toEqual(["split_unavailable"]);
    expect(report.coverage.unavailableSplitIds).toEqual([purchase.id]);
    expect(report.summary).toMatchObject({ spendMinor: 0, refundsMinor: 0 });
    checkGraph(report);
  });
});

describe("P2-D stored Flow types for fees and loan interest", () => {
  const loan = { accountKind: "loan", accountId: "loan" };
  const interest = { ...loan, kind: "loan_interest", flowType: "fees_interest" } as const;
  const paymentRows = [row("paid", -100), row("received", 100, loan)];
  const transfer = pair("paid", "received", "loan_payment");

  test("locked interest stays essential and reduces principal once", () => {
    const locked = row("interest", -10, {
      ...interest,
      flowType: "essential_regular",
      lockedFields: ["flow_type"],
    });
    const report = projectSankeyReport(query([...paymentRows, locked], { transfers: [transfer] }));
    expect(report.summary).toMatchObject({
      spendMinor: 10,
      bands: { essential_regular: 10, fees_interest: 0, loan_principal: 90 },
    });
    checkGraph(report);
  });

  test("interest uses Split bands and deducts each parent once", () => {
    const split = row("split", -10, {
      ...interest,
      splits: [
        { id: "a", amountMinor: -4, categoryId: "bill", flowType: "essential_regular" },
        { id: "b", amountMinor: -6, categoryId: "food", flowType: "discretionary_irregular" },
      ],
    });
    const report = projectSankeyReport(
      query([...paymentRows, split, row("ordinary", -5, interest)], { transfers: [transfer] }),
    );
    expect(report.summary).toMatchObject({
      spendMinor: 15,
      bands: {
        essential_regular: 4,
        discretionary_irregular: 6,
        fees_interest: 5,
        loan_principal: 85,
      },
    });
    checkGraph(report);
  });

  test.each(["cash", "accrual"] as const)("a linked card fee keeps its override on %s", (basis) => {
    const rows = [
      row("override", -7, { ...card, flowType: "discretionary_irregular" }),
      row("ordinary", -3, { ...card, flowType: "fees_interest" }),
      ...cardPayment(10),
    ];
    const feeTxnIds = ["override", "ordinary"];
    const report = projectSankeyReport(
      query(rows, {
        basis,
        transfers: [{ ...payment, feeTxnIds }],
        statements: [{ paymentId: "payment", purchaseIds: feeTxnIds }],
      }),
    );
    expect(report.summary).toMatchObject({
      spendMinor: 10,
      bands: { discretionary_irregular: 7, fees_interest: 3 },
    });
    checkGraph(report);
  });
});

describe("P2-C card credit FX on cash basis", () => {
  const purchase = row("purchase", -100, {
    ...card,
    currency: "EUR",
    snapshot: {
      baseCurrency: "GBP",
      baseAmountMinor: -75,
      fxRate: "0.75",
      fxRateDate: january.from,
    },
  });
  const credit = row("refund", 40, {
    ...cardRefund,
    currency: "EUR",
    effectiveDate: february.from,
    snapshot: {
      baseCurrency: "GBP",
      baseAmountMinor: 34,
      fxRate: "0.85",
      fxRateDate: february.from,
    },
  });
  const facts = {
    basis: "cash" as const,
    transfers: [payment],
    statements: [{ paymentId: "payment", purchaseIds: [purchase.id] }],
  };
  const paid = [purchase, ...cardPayment(100, "EUR")];

  test("a refund of 34 reverses 30 and reports 4 outside cash flow", () => {
    const rows = [...paid, credit];
    const report = projectSankeyReport(query(rows, { ...facts, period: february }));
    expect(report.summary).toMatchObject({
      incomeMinor: 0,
      spendMinor: 0,
      refundsMinor: 30,
      keptInAccountsMinor: 30,
      sourcesMinor: 30,
      sinksMinor: 30,
      refundFxDeltaMinor: 4,
    });
    checkGraph(report);
    const both = projectSankeyReport(
      query(rows, { ...facts, period: { ...january, to: february.to } }),
    );
    expect(both.summary).toMatchObject({
      spendMinor: 45,
      incomeMinor: 0,
      refundsMinor: 0,
      refundFxDeltaMinor: 4,
    });
    checkGraph(both);
    for (const period of [january, march]) {
      expect(
        projectSankeyReport(query(rows, { ...facts, period })).summary?.refundFxDeltaMinor,
      ).toBe(0);
    }
  });

  test("the FX difference uses the whole credit even when it reduces unpaid principal", () => {
    const rows = [
      purchase,
      ...cardPayment(80, "EUR"),
      {
        ...credit,
        snapshot: {
          baseCurrency: "GBP",
          baseAmountMinor: 28,
          fxRate: "0.7",
          fxRateDate: february.from,
        },
      },
    ];
    const report = projectSankeyReport(query(rows, { ...facts, period: february }));
    expect(report.summary).toMatchObject({ refundsMinor: 15, refundFxDeltaMinor: -2 });
    checkGraph(report);
  });

  test("a missing credit snapshot leaves a gap without a fabricated FX difference", () => {
    const rows = [...paid, { ...credit, snapshot: ABSENT_FX_SNAPSHOT }];
    const report = projectSankeyReport(query(rows, { ...facts, period: february }));
    expect(report.coverage).toMatchObject({
      status: "not_available",
      reasons: ["missing_rate"],
      omittedRows: 1,
    });
    expect(report.summary).toBeNull();
    const both = projectSankeyReport(
      query(rows, { ...facts, period: { ...january, to: february.to } }),
    );
    expect(both.coverage.status).toBe("partial");
    expect(both.summary).toMatchObject({ spendMinor: 75, refundFxDeltaMinor: 0 });
    checkGraph(both);
  });
});

describe("P2-2 half-even card credits", () => {
  const purchase = row("purchase", -100, {
    ...card,
    currency: "EUR",
    snapshot: {
      baseCurrency: "GBP",
      baseAmountMinor: -75,
      fxRate: "0.75",
      fxRateDate: january.from,
    },
  });
  const credits = [february, march].map(({ from }) =>
    row("refund-" + from, 50, {
      ...cardRefund,
      currency: "EUR",
      effectiveDate: from,
      snapshot: { baseCurrency: "GBP", baseAmountMinor: 40, fxRate: "0.80", fxRateDate: from },
    }),
  );
  function report(paid: number, period: typeof january, basis: SankeyQuery["basis"]) {
    const result = projectSankeyReport(
      query([...credits, purchase, ...cardPayment(paid, "EUR")], {
        basis,
        period,
        transfers: [payment],
        statements: [{ paymentId: "payment", purchaseIds: [purchase.id] }],
      }),
    );
    checkGraph(result);
    return result.summary;
  }

  test("[control:P10-ROUND] the first half reverses 38 and leaves 2 in FX on both bases", () => {
    for (const basis of ["accrual", "cash"] as const) {
      expect(report(100, february, basis)).toMatchObject({
        refundsMinor: 38,
        refundFxDeltaMinor: 2,
      });
    }
  });

  test.each(["cash", "accrual"] as const)("the second half exhausts 75 on %s", (basis) => {
    expect(report(100, march, basis)).toMatchObject({ refundsMinor: 37, refundFxDeltaMinor: 3 });
    expect(report(100, { ...february, to: march.to }, basis)).toMatchObject({
      refundsMinor: 75,
      refundFxDeltaMinor: 5,
    });
  });

  test("[control:P10-ABSORB] a payment of 75 leaves 19 unpaid and the first credit reverses another 19", () => {
    expect(report(75, january, "cash")?.spendMinor).toBe(56);
    expect(report(75, february, "cash")).toMatchObject({ refundsMinor: 19, refundFxDeltaMinor: 2 });
    for (const basis of ["cash", "accrual"] as const) {
      expect(report(75, { ...january, to: february.to }, basis)).toMatchObject({
        spendMinor: 37,
        refundFxDeltaMinor: 2,
      });
      expect(report(75, { ...january, to: march.to }, basis)).toMatchObject({
        spendMinor: 0,
        refundsMinor: 0,
        refundFxDeltaMinor: 5,
      });
    }
  });

  test("a credit that clears the unpaid half absorbs exactly the 37 still due", () => {
    expect(report(50, january, "cash")?.spendMinor).toBe(38);
    expect(report(50, february, "cash")).toMatchObject({ refundsMinor: 0, refundFxDeltaMinor: 3 });
    expect(report(50, march, "cash")).toMatchObject({ refundsMinor: 38, refundFxDeltaMinor: 2 });
  });

  test("the excess of a rounded card credit goes to Refunds", () => {
    const extra = row("extra", 50, {
      ...cardRefund,
      currency: "EUR",
      effectiveDate: march.to,
      snapshot: { baseCurrency: "GBP", baseAmountMinor: 40, fxRate: "0.80", fxRateDate: march.to },
    });
    const rows = [purchase, ...cardPayment(100, "EUR"), ...credits, extra, row("other", -100)];
    for (const basis of ["cash", "accrual"] as const) {
      const result = projectSankeyReport(
        query(rows, {
          basis,
          period: { ...january, to: march.to },
          transfers: [payment],
          statements: [{ paymentId: "payment", purchaseIds: [purchase.id] }],
        }),
      );
      expect(result.summary).toMatchObject({
        spendMinor: 100,
        refundsMinor: 37,
        refundFxDeltaMinor: 8,
      });
      checkGraph(result);
    }
  });
});

test("C1 the unpaid half of a foreign purchase leaves no rounding residue", () => {
  const fx = { baseCurrency: "GBP", fxRate: "0.75", fxRateDate: january.from };
  const rows = [
    row("purchase", -100, { ...card, currency: "EUR", snapshot: { ...fx, baseAmountMinor: -75 } }),
    ...cardPayment(50, "EUR"),
    row("refund", 50, {
      ...cardRefund,
      currency: "EUR",
      effectiveDate: february.from,
      snapshot: { ...fx, baseAmountMinor: 38 },
    }),
  ];
  const facts = {
    basis: "cash" as const,
    transfers: [payment],
    statements: [{ paymentId: "payment", purchaseIds: ["purchase"], creditIds: ["refund"] }],
  };
  expect(projectSankeyReport(query(rows, facts)).summary?.spendMinor).toBe(38);
  const report = projectSankeyReport(query(rows, { ...facts, period: february }));
  expect(report.summary).toMatchObject({ spendMinor: 0, refundsMinor: 0, keptInAccountsMinor: 0 });
  checkGraph(report);
});

test.each([
  [100, 40, 40],
  [60, 65, 25],
])("C1 after paying %i a credit of %i returns %i in cash", (paid, credit, returned) => {
  const rows = [
    row("purchase", -100, card),
    ...cardPayment(paid),
    row("refund", credit, { ...cardRefund, effectiveDate: february.from }),
  ];
  const report = projectSankeyReport(
    query(rows, {
      basis: "cash",
      period: february,
      transfers: [payment],
      statements: [{ paymentId: "payment", purchaseIds: ["purchase"] }],
    }),
  );
  expect(report.summary).toMatchObject({
    spendMinor: 0,
    refundsMinor: returned,
    keptInAccountsMinor: returned,
  });
  checkGraph(report);
});

test("C2 cash reports a Statement gap for a Transfer Flow type in the purchase list", () => {
  const rows = [
    row("p1", -100, { ...card, flowType: "transfer" }),
    row("p2", -100, card),
    ...cardPayment(100),
  ];
  const report = projectSankeyReport(
    query(rows, {
      basis: "cash",
      transfers: [payment],
      statements: [{ paymentId: "payment", purchaseIds: ["p1", "p2"] }],
    }),
  );
  expect(report.coverage).toMatchObject({
    status: "not_available",
    reasons: ["statement_gap"],
    countedRows: 0,
  });
  expect(report.summary).toBeNull();
  checkGraph(report);
});

describe("P2-B historical Statement gaps", () => {
  const rows = [
    row("old", -100, { ...card, flowType: "essential_regular" }),
    ...cardPayment(100),
    row("new", -100, { ...card, effectiveDate: february.from }),
    row("debit", -100, { effectiveDate: february.to }),
    row("paid", 100, { ...card, effectiveDate: february.to }),
  ];
  const facts = {
    period: february,
    basis: "cash" as const,
    transfers: [pair("debit", "paid", "cc_payment"), payment],
  };
  const current = { paymentId: "debit", purchaseIds: ["old", "new"] };

  test("February depends on evidence for the January payment", () => {
    const report = projectSankeyReport(query(rows, { ...facts, statements: [current] }));
    expect(report.coverage).toMatchObject({ status: "partial", reasons: ["statement_gap"] });
    checkGraph(report);
    const complete = projectSankeyReport(
      query(rows, {
        ...facts,
        statements: [current, { paymentId: "payment", purchaseIds: ["old"] }],
      }),
    );
    expect(complete.coverage.status).toBe("complete");
    expect(complete.summary?.bands).toMatchObject({
      essential_regular: 0,
      discretionary_irregular: 100,
    });
    checkGraph(complete);
  });

  test("an invalid prior Statement can affect a purchase on the payment date", () => {
    const report = projectSankeyReport(
      query(
        rows.map((r) => (r.id === "old" ? { ...r, effectiveDate: january.to } : r)),
        {
          ...facts,
          statements: [current, { paymentId: "payment", purchaseIds: ["absent"] }],
        },
      ),
    );
    expect(report.coverage.reasons).toEqual(["statement_gap"]);
  });

  test("a later purchase needs no earlier Statement", () => {
    const report = projectSankeyReport(
      query(rows, { ...facts, statements: [{ ...current, purchaseIds: ["new"] }] }),
    );
    expect(report.coverage.status).toBe("complete");
    expect(report.summary?.bands.discretionary_irregular).toBe(100);
  });

  test("a gap on another card leaves coverage complete", () => {
    const other = rows.map((r) => (r.id === "receipt" ? { ...r, accountId: "other" } : r));
    const report = projectSankeyReport(query(other, { ...facts, statements: [current] }));
    expect(report.coverage.status).toBe("complete");
    expect(report.summary?.bands).toMatchObject({
      essential_regular: 50,
      discretionary_irregular: 50,
    });
  });
});

const march = { from: "2026-03-01", to: "2026-03-31" };

describe("Statement gaps across card purchases", () => {
  const januaryRows = [
    row("pJan", -100, { ...card, flowType: "essential_regular" }),
    row("payJan", -100, { effectiveDate: january.to }),
    row("inJan", 100, { ...card, effectiveDate: january.to }),
  ];
  const februaryRows = [
    row("pFeb", -100, { ...card, effectiveDate: february.from }),
    row("payFeb", -100, { effectiveDate: february.to }),
    row("inFeb", 100, { ...card, effectiveDate: february.to }),
  ];
  const jan = pair("payJan", "inJan", "cc_payment");
  const feb = pair("payFeb", "inFeb", "cc_payment");
  const linked = { paymentId: "payFeb", purchaseIds: ["pJan", "pFeb"] };

  function marchPayment(februaryStatement: typeof linked) {
    const rows = [
      ...januaryRows,
      ...februaryRows,
      row("pMar", -100, { ...card, effectiveDate: march.from, flowType: "fees_interest" }),
      row("payMar", -100, { effectiveDate: march.to }),
      row("inMar", 100, { ...card, effectiveDate: march.to }),
    ];
    return projectSankeyReport(
      query(rows, {
        basis: "cash",
        period: march,
        transfers: [jan, feb, pair("payMar", "inMar", "cc_payment")],
        statements: [februaryStatement, { paymentId: "payMar", purchaseIds: ["pFeb", "pMar"] }],
      }),
    );
  }

  test("H4-I1 [control:P10-PAYMENT-GAP] a February Statement carries the January gap into March", () => {
    const report = marchPayment(linked);
    expect(report.coverage).toMatchObject({
      status: "partial",
      reasons: ["statement_gap"],
      omittedRows: 1,
    });
    checkGraph(report);
  });

  test("H4-I1 a February Statement without January purchases leaves March complete", () => {
    const report = marchPayment({ ...linked, purchaseIds: ["pFeb"] });
    expect(report.coverage).toMatchObject({ status: "complete", reasons: [], omittedRows: 0 });
    expect(report.summary?.bands).toMatchObject({ discretionary_irregular: 0, fees_interest: 100 });
    checkGraph(report);
  });

  test("H4-I2 a February credit needs evidence for the January payment", () => {
    const credit = row("rFeb", 100, {
      ...cardRefund,
      purchaseId: "pJan",
      effectiveDate: february.from,
    });
    const report = projectSankeyReport(
      query([...januaryRows, credit], {
        basis: "cash",
        period: february,
        transfers: [jan],
      }),
    );
    expect(report.coverage).toMatchObject({
      status: "not_available",
      reasons: ["statement_gap"],
      omittedRows: 1,
    });
    expect(report.summary).toBeNull();
    checkGraph(report);
  });

  test("H4-I2 [control:P10-CREDIT-GAP] a March credit inherits the gap through the February Statement", () => {
    const credit = row("rMar", 100, {
      ...cardRefund,
      purchaseId: "pFeb",
      effectiveDate: march.from,
    });
    const other = row("other", -100, { effectiveDate: march.to });
    const report = projectSankeyReport(
      query([...januaryRows, ...februaryRows, credit, other], {
        basis: "cash",
        period: march,
        transfers: [jan, feb],
        statements: [linked],
      }),
    );
    expect(report.coverage).toMatchObject({
      status: "partial",
      reasons: ["statement_gap"],
      omittedRows: 1,
      countedRows: 1,
    });
    expect(report.summary).toMatchObject({ spendMinor: 100, refundsMinor: 0 });
    checkGraph(report);
  });

  test("H4-I2 a credit for a later purchase has complete coverage", () => {
    const purchase = row("pFeb", -100, { ...card, effectiveDate: february.from });
    const credit = row("rFeb", 100, {
      ...cardRefund,
      purchaseId: purchase.id,
      effectiveDate: february.to,
    });
    const report = projectSankeyReport(
      query([...januaryRows, purchase, credit], {
        basis: "cash",
        period: february,
        transfers: [jan],
      }),
    );
    expect(report.coverage).toMatchObject({ status: "complete", reasons: [], omittedRows: 0 });
    expect(report.summary).toMatchObject({ spendMinor: 0, refundsMinor: 0 });
    checkGraph(report);
  });
});

function splitCardCash(fees: number, payments: number[], credits: SankeyRow[] = []) {
  const rows = [
    row("purchase", -(4 + fees), {
      ...card,
      splits: [
        { id: "a", amountMinor: -1, categoryId: "bill", flowType: "essential_regular" },
        { id: "b", amountMinor: -3, categoryId: "food", flowType: "discretionary_irregular" },
        { id: "c", amountMinor: -fees, categoryId: "fees", flowType: "fees_interest" },
      ],
    }),
    ...credits,
  ];
  const transfers: SankeyTransfer[] = [];
  const statements: NonNullable<SankeyQuery["statements"]>[number][] = [];
  for (const [index, amount] of payments.entries()) {
    const effectiveDate = [january.to, february.to, march.to][index];
    if (!effectiveDate) throw new Error("missing payment date");
    const paymentId = "payment-" + index;
    const receipt = "receipt-" + index;
    rows.push(
      row(paymentId, -amount, { effectiveDate }),
      row(receipt, amount, { ...card, effectiveDate }),
    );
    transfers.push(pair(paymentId, receipt, "cc_payment"));
    statements.push({ paymentId, purchaseIds: ["purchase"] });
  }
  return (period: typeof january) => {
    const report = projectSankeyReport(
      query(rows, { basis: "cash", period, transfers, statements }),
    );
    expect(report.coverage.status).toBe("complete");
    checkGraph(report);
    if (!report.summary) throw new Error("missing cash summary");
    return report.summary;
  };
}

test.each([
  [3, 3, 3],
  [5, 4, 4],
])("P2 cash payments cannot reverse a Split of 1/3/%i", (fees, first, last) => {
  const cash = splitCardCash(fees, [first, 1, last]);
  const months = [cash(january), cash(february), cash(march)];
  expect(months.map((summary) => [summary.spendMinor, summary.refundsMinor])).toEqual([
    [first, 0],
    [1, 0],
    [last, 0],
  ]);
  const total = (band: "essential_regular" | "discretionary_irregular" | "fees_interest") =>
    months.reduce((sum, summary) => sum + summary.bands[band], 0);
  expect([
    total("essential_regular"),
    total("discretionary_irregular"),
    total("fees_interest"),
  ]).toEqual([1, 3, fees]);
});

test("P2 an unpaid card credit reduces the Splits available to a later payment", () => {
  const cash = splitCardCash(
    3,
    [3, 3],
    [row("credit", 1, { ...cardRefund, effectiveDate: february.from })],
  );
  expect(cash(february)).toMatchObject({
    spendMinor: 3,
    refundsMinor: 0,
    bands: { essential_regular: 0, discretionary_irregular: 1, fees_interest: 2 },
  });
});

test("P2 a card credit cancels unpaid Splits before it reverses cash spend", () => {
  const cash = splitCardCash(
    3,
    [4],
    [row("refund", 4, { ...cardRefund, effectiveDate: february.from })],
  );
  expect(cash(january)).toMatchObject({ spendMinor: 4, refundsMinor: 0 });
  expect(cash(february)).toMatchObject({ spendMinor: 0, refundsMinor: 1, keptInAccountsMinor: 1 });
  expect(cash({ from: january.from, to: february.to })).toMatchObject({
    spendMinor: 3,
    refundsMinor: 0,
    bands: { essential_regular: 0, discretionary_irregular: 1, fees_interest: 2 },
  });
});

test.each([2, 10])("I3 cash preserves the purchase Splits across %i partial payments", (count) => {
  const rows = [
    row("purchase", -100, {
      ...card,
      splits: [
        { id: "a", amountMinor: -1, categoryId: "bill", flowType: "essential_regular" },
        { id: "b", amountMinor: -99, categoryId: "food", flowType: "discretionary_irregular" },
      ],
    }),
  ];
  const transfers: SankeyTransfer[] = [];
  const statements: NonNullable<SankeyQuery["statements"]>[number][] = [];
  for (let i = 0; i < count; i++) {
    const paymentId = "payment-" + i;
    const receipt = "receipt-" + i;
    const effectiveDate = i < count / 2 ? january.to : february.from;
    rows.push(
      row(paymentId, -100 / count, { effectiveDate }),
      row(receipt, 100 / count, { ...card, effectiveDate }),
    );
    transfers.push(pair(paymentId, receipt, "cc_payment"));
    statements.push({ paymentId, purchaseIds: ["purchase"] });
  }
  const cash = (period: typeof january) =>
    projectSankeyReport(query(rows, { basis: "cash", period, transfers, statements }));
  const report = cash({ from: january.from, to: february.to });
  expect(report.summary?.bands).toMatchObject({
    essential_regular: 1,
    discretionary_irregular: 99,
  });
  expect(cash(january).summary?.bands.essential_regular).toBe(1);
  expect(cash(february).summary?.bands.essential_regular).toBe(0);
  checkGraph(report);
});

test("I4 a GBP refund for a EUR purchase nets at its own snapshot in the purchase Category", () => {
  const purchase = row("purchase", -100, {
    currency: "EUR",
    accountId: "euro",
    snapshot: {
      baseCurrency: "GBP",
      baseAmountMinor: -75,
      fxRate: "0.75",
      fxRateDate: january.from,
    },
  });
  const refund = row("refund", 40, {
    kind: "refund",
    purchaseId: purchase.id,
    categoryId: "other",
    merchantId: null,
  });
  const report = projectSankeyReport(query([purchase, refund]));
  expect(report.summary).toMatchObject({ spendMinor: 35, refundFxDeltaMinor: 0, refundsMinor: 0 });
  expect(report.nodes.filter((node) => node.column === "category")).toEqual([
    { id: "category:discretionary_irregular:id:food", column: "category", amountMinor: 35 },
  ]);
  checkGraph(report);
  const missing = projectSankeyReport(
    query([purchase, { ...refund, snapshot: ABSENT_FX_SNAPSHOT }]),
  );
  expect(missing.coverage).toMatchObject({ status: "partial", reasons: ["missing_rate"] });
  expect(missing.summary?.spendMinor).toBe(75);
  checkGraph(missing);
});

describe("I5 report inputs", () => {
  test("the schemas reject XXX for both currencies", () => {
    const invalid = { code: "XXX", exponent: 2 };
    expect(
      schemas.query.safeParse({ period: january, basis: "cash", baseCurrency: invalid }).success,
    ).toBe(false);
    const report = projectSankeyReport(query([]));
    expect(schemas.report.safeParse({ ...report, baseCurrency: invalid }).success).toBe(false);
    expect(
      schemas.report.safeParse({ ...report, currencySwitch: { status: "failed", to: "XXX" } })
        .success,
    ).toBe(false);
  });

  test("the projector rejects XXX as the Base currency", () => {
    expect(() =>
      projectSankeyReport(query([], { baseCurrency: { code: "XXX", exponent: 2 } })),
    ).toThrow(RangeError);
  });
  test.each(["XXX", "gbp", "AA", "USD1"])("rejects row currency %s", (currency) => {
    expect(() => projectSankeyReport(query([row("a", 1, { currency })]))).toThrow(RangeError);
  });
  test.each([-1, 1.5, 19])("rejects exponent %i", (exponent) => {
    expect(() => projectSankeyReport(query([row("a", 1, { currency: "EUR", exponent })]))).toThrow(
      RangeError,
    );
  });
  test.each(["GBP", "EUR"])("requires one exponent for %s", (currency) => {
    const rows = [row("a", 1, { currency, exponent: 3 })];
    if (currency !== "GBP") rows.push(row("b", 1, { currency }));
    expect(() => projectSankeyReport(query(rows))).toThrow(RangeError);
  });

  test.each([-0.5, -Number.MAX_SAFE_INTEGER - 1])(
    "rejects unsafe Split amount %s",
    (amountMinor) => {
      const splits = [row("part", amountMinor)];
      expect(() => projectSankeyReport(query([row("a", -1, { splits })]))).toThrow(
        expect.objectContaining({ code: "not_safe_integer" }),
      );
    },
  );
  test("rejects repeated Split IDs in one Transaction", () => {
    const splits = [row("part", -1), row("part", -1)];
    expect(() => projectSankeyReport(query([row("a", -2, { splits })]))).toThrow(RangeError);
  });
  test.each(["baseAmountMinor", "baseCurrency", "fxRate", "fxRateDate"])(
    "rejects a snapshot with only %s null",
    (field) => {
      const purchase = row("purchase", -100);
      Reflect.set(purchase.snapshot, field, null);
      expect(() => projectSankeyReport(query([purchase]))).toThrow(RangeError);
    },
  );
  test.each([
    { completeFrom: "2026-02-29", accounts: 1, coveredAccounts: 0 },
    { completeFrom: "2026-1-01", accounts: 1, coveredAccounts: 0 },
    { completeFrom: null, accounts: -1, coveredAccounts: 0 },
    { completeFrom: null, accounts: 1, coveredAccounts: -1 },
    { completeFrom: null, accounts: 1, coveredAccounts: 2 },
    { completeFrom: null, accounts: 1.5, coveredAccounts: 1 },
    { completeFrom: null, accounts: 1, coveredAccounts: 0.5 },
    { completeFrom: null, accounts: Number.MAX_SAFE_INTEGER + 1, coveredAccounts: 0 },
  ])("rejects invalid history %j", (history) => {
    expect(() => projectSankeyReport(query([], { history }))).toThrow(RangeError);
  });
  test.each(["XXX", "eur", "EU"])("rejects a switch to %s", (to) => {
    expect(() =>
      projectSankeyReport(query([], { baseCurrencyRun: { status: "running", to } })),
    ).toThrow(RangeError);
  });
  test("rejects an unknown currency switch status", () => {
    const input = query([], { baseCurrencyRun: { status: "running", to: "EUR" } });
    if (input.baseCurrencyRun) Reflect.set(input.baseCurrencyRun, "status", "queued");
    expect(() => projectSankeyReport(input)).toThrow(RangeError);
  });
  test("checks Space before visibility in both orders", () => {
    const visible = row("a", 1);
    const held = row("b", -1, { spaceId: "other", held: true });
    for (const rows of [
      [visible, held],
      [held, visible],
      [held, { ...visible, held: true }],
    ])
      expect(() => projectSankeyReport(query(rows))).toThrow(RangeError);
  });
  test("does not copy unrelated input fields into a strict report", () => {
    const period = { ...january, name: "January" };
    const currency = { ...baseCurrency, symbol: "£" };
    const report = projectSankeyReport(query([], { period, baseCurrency: currency }));
    expect(schemas.report.safeParse(report).success).toBe(true);
  });
  test("valid coverage and switch data survive the report schema", () => {
    const history = { completeFrom: "2024-02-29", accounts: 2, coveredAccounts: 1 };
    const input = query([row("a", 1)], {
      history,
      baseCurrencyRun: { status: "running", to: "EUR" },
    });
    expect(schemas.report.safeParse(projectSankeyReport(input)).success).toBe(true);
  });
});

describe("I6 net amounts retain their original dimensions", () => {
  test("a discretionary refund cannot reduce a fixed commitment in the same Category", () => {
    const rows = [
      row("purchase", -50),
      row("refund", 50, { effectiveDate: february.from, kind: "refund", purchaseId: "purchase" }),
      row("bill", -100, { effectiveDate: february.from, flowType: "essential_regular" }),
    ];
    const report = projectSankeyReport(query(rows, { period: february }));
    expect(report.summary).toMatchObject({
      refundsMinor: 50,
      spendMinor: 100,
      bands: { essential_regular: 100 },
    });
    expect(
      report.links.find((link) => link.source === "band:essential_regular")?.transactionIds,
    ).toEqual(["bill"]);
    checkGraph(report);
  });

  test("a Merchant credit cannot reduce a different Merchant or change its drill IDs", () => {
    const rows = [
      row("groceries", -80, { merchantId: "a_grocer" }),
      row("purchase", -20, { merchantId: "z_shop" }),
      row("return", 70, { kind: "refund", merchantId: "z_shop" }),
    ];
    const report = projectSankeyReport(query(rows));
    expect(report.links.find((link) => link.target.endsWith(":id:a_grocer"))).toMatchObject({
      amountMinor: 80,
      transactionIds: ["groceries"],
    });
    expect(report.summary).toMatchObject({ spendMinor: 80, refundsMinor: 50 });
    checkGraph(report);
  });

  test("an income reversal cannot reduce a different income Category", () => {
    const report = projectSankeyReport(
      query([
        row("salary", 80, { categoryId: "a_salary" }),
        row("reversal", -50, { categoryId: "z_bonus", flowType: "income" }),
      ]),
    );
    expect(report.nodes.find((node) => node.id === "source:income:id:a_salary")?.amountMinor).toBe(
      80,
    );
    expect(report.nodes.find((node) => node.id === "band:income_reversal")?.amountMinor).toBe(50);
    expect(report.summary).toMatchObject({
      incomeMinor: 30,
      spendMinor: 0,
      keptInAccountsMinor: 30,
    });
    checkGraph(report);
  });
});

describe("M7 report invariants", () => {
  const report = projectSankeyReport(query([row("a", -100)]));
  const [first, ...rest] = report.links;
  if (!first) throw new Error("missing link");

  test("two links cannot share a source and target even when their total balances", () => {
    const half = { ...first, amountMinor: 50 };
    const invalid = { ...report, links: [half, half, ...rest] };
    expect(schemas.report.safeParse(invalid).success).toBe(false);
    expect(schemas.props.safeParse(toSankeyProps(invalid, { mask: false })).success).toBe(false);
  });
  test("a link can name each Transaction only once", () => {
    const invalid = { ...report, links: [{ ...first, transactionIds: ["a", "a"] }, ...rest] };
    expect(schemas.report.safeParse(invalid).success).toBe(false);
    expect(schemas.props.safeParse(toSankeyProps(invalid, { mask: true })).success).toBe(false);
  });
  test("coverage cannot exceed the Account count", () => {
    const coverage = { ...report.coverage, coveredAccounts: 2 };
    expect(schemas.report.safeParse({ ...report, coverage }).success).toBe(false);
  });
  test("spend must equal the sum of the three spend bands", () => {
    const summary = { ...report.summary, spendMinor: 99 };
    expect(schemas.report.safeParse({ ...report, summary }).success).toBe(false);
  });
});

describe("M8 invalid links and amounts", () => {
  test.each(["absent", "transfer"])("rejects a Statement credit when the payment is %s", (kind) => {
    const rows = [row("purchase", -100, card), row("credit", 50, cardRefund), ...cardPayment(50)];
    const statements = [{ paymentId: "payment", purchaseIds: ["purchase"], creditIds: ["credit"] }];
    const transfers = kind === "absent" ? [] : [pair("payment", "receipt")];
    expect(() =>
      projectSankeyReport(query(rows, { basis: "cash", statements, transfers })),
    ).toThrow(RangeError);
  });

  test("an unknown FX spread cannot hide a later invalid spread", () => {
    const euro = { currency: "EUR", accountId: "euro" };
    const rows = [row("a", -1), row("b", 1, euro), row("c", -1), row("d", 1, euro)];
    const transfers = [
      pair("a", "b"),
      { ...pair("c", "d"), fxSpreadCurrency: "GBP", fxSpreadMinor: 1.5 },
    ];
    expect(() => projectSankeyReport(query(rows, { transfers }))).toThrow(
      expect.objectContaining({ code: "not_safe_integer" }),
    );
  });

  test("a refund cannot reference itself", () => {
    const refund = row("refund", 1, { kind: "refund", purchaseId: "refund" });
    expect(() => projectSankeyReport(query([refund]))).toThrow(RangeError);
  });
  test.each([0, 1])("a refund cannot reference a purchase of %i", (amount) => {
    const rows = [
      row("purchase", amount),
      row("refund", 1, { kind: "refund", purchaseId: "purchase" }),
    ];
    expect(() => projectSankeyReport(query(rows))).toThrow(RangeError);
  });
  test.each(["accrual", "cash"] as const)("rejects a negative refund on %s", (basis) => {
    const refund = row("refund", -1, { ...card, kind: "refund" });
    expect(() => projectSankeyReport(query([refund], { basis }))).toThrow(RangeError);
  });
});

describe("An unmatched Category refund assigns the last minor unit in a fixed order", () => {
  const refund = row("r", 1, { kind: "refund", flowType: "refund", merchantId: null });
  test("equal amounts at two Merchants", () => {
    const first = row("p1", -100, { merchantId: "m1" });
    const second = row("p2", -100, { merchantId: "m2" });
    const report = projectSankeyReport(query([first, second, refund]));
    expect(report.summary?.spendMinor).toBe(199);
    expect(projectSankeyReport(query([second, first, refund]))).toEqual(report);
  });
  test("equal amounts in two bands", () => {
    const essential = row("p1", -100, { flowType: "essential_regular" });
    const discretionary = row("p2", -100, { flowType: "discretionary_irregular" });
    const report = projectSankeyReport(query([essential, discretionary, refund]));
    expect(report.summary?.spendMinor).toBe(199);
    expect(projectSankeyReport(query([discretionary, essential, refund]))).toEqual(report);
  });
});
