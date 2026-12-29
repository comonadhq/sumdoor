import { afterAll, expect, test } from "bun:test";

import { createAccount } from "@sumdoor/db/queries/accounts";
import { inRole } from "@sumdoor/db/test/roles";
import { sql } from "drizzle-orm";

import { ADMIN_ID, openDatabase, OTHER_ID } from "../../../__tests__/harness";
import { systemCategoryBySlug } from "../../enrichment/read-contracts";
import { openRecomputeStores } from "../../ledger/__tests__/recompute-commits";
import { insertInBase, type MintedAccount } from "../../ledger/__tests__/recompute-fixture";
import { insertRow, mintAccount } from "../../ledger/__tests__/snapshot-fixture";
import { reportRows } from "../../ledger/read-contracts";
import { linkPair } from "../../ledger/transfers";
import {
  buildSankey,
  readFeesAndInterest,
  readFixedVsVariable,
  readSankey,
  readSavingsRate,
  type ReportRead,
} from "../read-contracts";

const stores = openRecomputeStores(1);
const api = openDatabase();
const period = { from: "2026-10-01", to: "2026-10-31" };
const november = { from: "2026-11-01", to: "2026-11-30" };

afterAll(async () => {
  await stores.close();
  await api.$client.end();
});

async function completeHistory(spaceId: string) {
  await stores.owner.execute(sql`update public.accounts set history_complete_from = ${period.from}
    where space_id = ${spaceId}`);
}

test.each(["accrual", "cash"] as const)(
  "I3b_sankey_balances [control:B15-HELD] a held row with only skipped rows is unavailable on %s",
  async (basis) => {
    await stores.withCommittedSpace("EUR", "EUR", async (space) => {
      const { spaceId, accountId, currency } = space;
      await insertRow(stores.owner, {
        spaceId,
        accountId,
        currency,
        status: "needs_review",
        amountMinor: null,
      });
      const { account } = await createAccount(stores.owner, spaceId, {
        name: "Other",
        currency,
        kind: basis === "cash" ? "credit_card" : "checking",
        classification: basis === "cash" ? "liability" : "asset",
      });
      const other = { ...space, accountId: account.id };
      if (basis === "cash") {
        await insertInBase(stores.owner, other, { amountMinor: -100 });
      } else {
        const outflowId = await insertInBase(stores.owner, space, { amountMinor: -100 });
        const inflowId = await insertInBase(stores.owner, other, { amountMinor: 100 });
        await stores.owner.transaction((db) => linkPair(db, spaceId, { outflowId, inflowId }));
      }
      await completeHistory(spaceId);
      const query = { ...period, basis };
      const source = await reportRows(stores.jobs, spaceId, query);
      if (source.state !== "partial") throw new Error(source.state);
      const report = buildSankey(source.data, {
        held: source.data.coverage.heldIds.length,
        estimateGaps: [],
      });
      const read = await readSankey(stores.jobs, spaceId, query);
      const coverage = { status: "not_available", countedRows: 0, omittedRows: 1 };
      expect({ read, report }).toMatchObject({
        read: { state: "not_available", reason: "needs_review", coverage },
        report: { coverage, summary: null, nodes: [], links: [], impliedFxCostMinor: null },
      });
      expect("data" in read).toBe(false);
    });
  },
);

async function fxTransfer(
  space: MintedAccount,
  received: string,
  spread?: "missing" | "previous currency",
) {
  const { spaceId } = space;
  const accountId = await mintAccount(stores.owner, spaceId, "USD");
  const outflowId = await insertInBase(stores.owner, space, {
    amountMinor: -100,
    bookedDate: period.to,
    ...(spread && { originalAmountMinor: -100, originalCurrency: "EUR" }),
  });
  const inflowId = await insertRow(stores.owner, {
    spaceId,
    accountId,
    currency: "USD",
    bookedDate: received,
    amountMinor: 125,
    ...(spread && { originalAmountMinor: 125, originalCurrency: "USD" }),
    baseCurrency: "EUR",
    baseAmountMinor: 100,
    fxRate: "0.8000000000",
    fxRateDate: received,
  });
  await stores.owner.transaction((db) => linkPair(db, spaceId, { outflowId, inflowId }));
  if (spread) {
    const previous = spread === "previous currency";
    await stores.owner.execute(sql`update public.transfers
      set fx_spread_minor = ${previous ? 2 : null}, fx_spread_currency = ${previous ? "GBP" : null}
      where space_id = ${spaceId} and outflow_txn_id = ${outflowId}`);
  }
  await completeHistory(spaceId);
}

function completeIncome(incomeMinor: number) {
  return {
    state: "ready",
    data: {
      coverage: { status: "complete", reasons: [], countedRows: 1, omittedRows: 0 },
      summary: { incomeMinor, spendMinor: 0 },
    },
  };
}

const octoberCash = { ...period, basis: "cash" } as const;
const statementGap = {
  state: "not_available",
  reason: "needs_review",
  coverage: { reasons: ["statement_gap"], countedRows: 0, omittedRows: 1 },
};

async function cardPurchase(space: MintedAccount) {
  const { spaceId, currency } = space;
  const { account } = await createAccount(stores.owner, spaceId, {
    name: "Card",
    currency,
    kind: "credit_card",
    classification: "liability",
  });
  const card = { ...space, accountId: account.id };
  const shop = {
    merchantId: "b1800000-0000-4000-8000-000000000001",
    merchantSource: "exact",
    merchantConfidence: 100,
  } as const;
  await insertInBase(stores.owner, card, {
    ...shop,
    bookedDate: "2026-09-20",
    amountMinor: -100,
    flowType: "essential_regular",
  });
  await completeHistory(spaceId);
  return {
    refund: () =>
      insertInBase(stores.owner, card, {
        ...shop,
        bookedDate: "2026-10-05",
        amountMinor: 100,
        kind: "refund",
        flowType: "refund",
      }),
    async pay(bookedDate = "2026-09-25", received = bookedDate) {
      const outflowId = await insertInBase(stores.owner, space, { bookedDate, amountMinor: -100 });
      const inflowId = await insertInBase(stores.owner, card, {
        bookedDate: received,
        amountMinor: 100,
      });
      const linked = await stores.owner.transaction((db) =>
        linkPair(db, spaceId, { outflowId, inflowId }),
      );
      expect(linked.payload).toMatchObject({ kind: "cc_payment" });
      return { outflowId, inflowId };
    },
  };
}

test("I3_hidden_kinds_never_spend [control:B15-REFUND-GAP] a September payment leaves an October card refund without Statement evidence", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const card = await cardPurchase(space);
    const payment = await card.pay();
    await card.refund();
    await api.transaction((tx) =>
      inRole(tx, { role: "authenticated", userId: space.userId }, async (db) => {
        expect(await readSankey(db, space.spaceId, octoberCash)).toMatchObject(statementGap);
        expect(await reportRows(db, space.spaceId, octoberCash)).toMatchObject({
          data: { transfers: [{ ...payment, kind: "cc_payment", inPeriod: false }] },
        });
      }),
    );
  });
});

test("I3b_sankey_balances [control:B15-REFUND-INCOME] a late September payment changes October coverage and the source revision", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const card = await cardPurchase(space);
    await card.refund();
    await insertInBase(stores.owner, space, { amountMinor: 1000, flowType: "income" });
    const read = () => readSankey(stores.jobs, space.spaceId, octoberCash);
    const unpaid = await read();
    expect(unpaid).toMatchObject(completeIncome(1000));
    if (unpaid.state !== "ready") throw new Error(unpaid.state);
    const { outflowId } = await card.pay();
    const paid = await read();
    expect(paid).toMatchObject({
      state: "partial",
      data: {
        coverage: { status: "partial", reasons: ["statement_gap"], countedRows: 1, omittedRows: 1 },
        summary: { incomeMinor: 1000 },
      },
    });
    if (paid.state !== "partial") throw new Error(paid.state);
    expect(paid.data.sourceRevision).not.toBe(unpaid.data.sourceRevision);
    expect(await read()).toEqual(paid);
    await stores.owner.execute(sql`update public.transactions set splits_stale = true
      where space_id = ${space.spaceId} and id = ${outflowId}`);
    const stale = await read();
    if (stale.state !== "partial") throw new Error(stale.state);
    expect(stale.data.sourceRevision).not.toBe(paid.data.sourceRevision);
    expect(stale.data.coverage).toEqual(paid.data.coverage);
  });
});

test("I3_hidden_kinds_never_spend [control:B15-REFUND-UNPAID] a payment before the purchase leaves the refund fully absorbed", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const card = await cardPurchase(space);
    await card.refund();
    const read = () => readSankey(stores.jobs, space.spaceId, octoberCash);
    expect(await read()).toMatchObject({ state: "empty" });
    await card.pay("2026-09-10");
    await card.pay(november.from);
    expect(await read()).toMatchObject({ state: "empty" });
    expect(await reportRows(stores.jobs, space.spaceId, octoberCash)).toMatchObject({
      state: "ready",
      data: { transfers: [] },
    });
    await insertInBase(stores.owner, space, { amountMinor: 1000, flowType: "income" });
    expect(await read()).toMatchObject(completeIncome(1000));
    await card.pay("2026-09-20");
    expect(await read()).toMatchObject({
      state: "partial",
      data: { coverage: { reasons: ["statement_gap"], countedRows: 1, omittedRows: 1 } },
    });
  });
});

test.each(["outflowId", "inflowId"] as const)(
  "I3_hidden_kinds_never_spend [control:B15-REFUND-STALE] a stale September %s affects only the matched October refund",
  async (leg) => {
    await stores.withCommittedSpace("EUR", "EUR", async (space) => {
      const card = await cardPurchase(space);
      const payment = await card.pay();
      await stores.owner.execute(sql`update public.transactions set splits_stale = true
        where space_id = ${space.spaceId} and id = ${payment[leg]}`);
      await insertInBase(stores.owner, space, { amountMinor: 1000, flowType: "income" });
      const read = () => readSankey(stores.jobs, space.spaceId, octoberCash);
      expect(await read()).toMatchObject(completeIncome(1000));
      await card.refund();
      expect(await read()).toMatchObject({
        state: "partial",
        data: { coverage: { reasons: ["statement_gap"], omittedRows: 1, countedRows: 1 } },
      });
      expect(await reportRows(stores.jobs, space.spaceId, octoberCash)).toMatchObject({
        data: { coverage: { heldIds: [], omittedRows: 0 } },
      });
    });
  },
);

test("I3b_sankey_balances [control:B15-REFUND-ACCRUAL] the October card refund stays on accrual after a September payment", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const card = await cardPurchase(space);
    await card.pay();
    await card.refund();
    const query = { ...period, basis: "accrual" } as const;
    expect(await readSankey(stores.jobs, space.spaceId, query)).toMatchObject({
      state: "ready",
      data: { summary: { refundsMinor: 100, keptInAccountsMinor: 100 } },
    });
    expect(await reportRows(stores.jobs, space.spaceId, query)).toMatchObject({
      data: { transfers: [] },
    });
  });
});

test("I3_hidden_kinds_never_spend [control:B15-REFUND-EMPTY] a September payment credited in October leaves cash empty without a refund", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const card = await cardPurchase(space);
    await card.pay("2026-09-30", period.from);
    expect(await readSankey(stores.jobs, space.spaceId, octoberCash)).toMatchObject({
      state: "empty",
    });
    await card.refund();
    expect(await readSankey(stores.jobs, space.spaceId, octoberCash)).toMatchObject(statementGap);
  });
});

async function staleTransfer(
  space: MintedAccount,
  kind: "transfer" | "cc_payment",
  stale: "outflow" | "inflow",
) {
  const { spaceId, currency } = space;
  const payment = kind === "cc_payment";
  const { account } = await createAccount(stores.owner, spaceId, {
    name: payment ? "Card" : "Savings",
    currency,
    kind: payment ? "credit_card" : "savings",
    classification: payment ? "liability" : "asset",
  });
  const other = { ...space, accountId: account.id };
  if (payment)
    await insertInBase(stores.owner, other, {
      bookedDate: "2026-09-30",
      amountMinor: -100,
      flowType: "essential_regular",
    });
  const outflowId = await insertInBase(stores.owner, payment ? space : other, {
    bookedDate: period.to,
    amountMinor: -100,
  });
  const inflowId = await insertInBase(stores.owner, payment ? other : space, {
    bookedDate: november.from,
    amountMinor: 100,
  });
  const linked = await stores.owner.transaction((db) =>
    linkPair(db, spaceId, { outflowId, inflowId }),
  );
  expect(linked.payload).toMatchObject({ kind });
  await stores.owner.execute(sql`update public.transactions set splits_stale = true
    where space_id = ${spaceId} and id = ${stale === "inflow" ? inflowId : outflowId}`);
  await completeHistory(spaceId);
  return outflowId;
}

test.each(["accrual", "cash"] as const)(
  "I3b_sankey_balances [control:B15-STALE-ONLY] a stale November inflow makes October unavailable on %s",
  async (basis) => {
    await stores.withCommittedSpace("EUR", "EUR", async (space) => {
      await staleTransfer(space, basis === "cash" ? "cc_payment" : "transfer", "inflow");
      const read = await readSankey(stores.jobs, space.spaceId, { ...period, basis });
      expect(read).toMatchObject({
        state: "not_available",
        reason: "needs_review",
        coverage: { countedRows: 0, omittedRows: 1 },
      });
      expect("data" in read).toBe(false);
    });
  },
);

test("I3b_sankey_balances [control:B15-STALE-INCOME] a stale November inflow leaves October income partial", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const outflowId = await staleTransfer(space, "transfer", "inflow");
    await insertInBase(stores.owner, space, { amountMinor: 1000, flowType: "income" });
    const query = { ...period, basis: "accrual" } as const;
    expect(await readSankey(stores.jobs, space.spaceId, query)).toMatchObject({
      state: "partial",
      reason: "needs_review",
      data: {
        coverage: { status: "partial", reasons: ["needs_review"], countedRows: 1, omittedRows: 1 },
        summary: { incomeMinor: 1000 },
      },
    });
    for (const to of [period.to, november.to]) {
      expect(await reportRows(stores.jobs, space.spaceId, { ...query, to })).toMatchObject({
        state: "partial",
        data: { coverage: { heldIds: [outflowId], omittedRows: 1 } },
      });
    }
  });
});

test("I3b_sankey_balances [control:B15-STALE-OUTFLOW] a stale October outflow leaves November complete", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    await staleTransfer(space, "transfer", "outflow");
    await insertInBase(stores.owner, space, {
      bookedDate: november.from,
      amountMinor: 500,
      flowType: "income",
    });
    const query = { ...november, basis: "accrual" } as const;
    expect(await readSankey(stores.jobs, space.spaceId, query)).toMatchObject(completeIncome(500));
    expect(await reportRows(stores.jobs, space.spaceId, query)).toMatchObject({
      state: "ready",
      data: { coverage: { heldIds: [], omittedRows: 0 } },
    });
    expect(await readSankey(stores.jobs, space.spaceId, period)).toMatchObject({
      state: "not_available",
      reason: "needs_review",
      coverage: { countedRows: 0, omittedRows: 1 },
    });
  });
});

test("I3b_sankey_balances [control:B15-FX-DATE] only the outflow month reports missing original amounts", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    await fxTransfer(space, november.from);
    await insertInBase(stores.owner, space, {
      bookedDate: november.from,
      amountMinor: 500,
      flowType: "income",
    });
    expect(await readSankey(stores.jobs, space.spaceId, period)).toMatchObject({
      state: "partial",
      reason: "no_original_amount",
      data: { impliedFxCostMinor: null, coverage: { reasons: ["no_original_amount"] } },
    });
    expect(await readSankey(stores.jobs, space.spaceId, november)).toMatchObject(
      completeIncome(500),
    );
  });
});

test.each(["missing", "previous currency"] as const)(
  "I3b_sankey_balances [control:B15-SPREAD] the rate gap stays in the outflow month (%s)",
  async (spread) => {
    await stores.withCommittedSpace("EUR", "EUR", async (space) => {
      await fxTransfer(space, november.from, spread);
      await insertInBase(stores.owner, space, { amountMinor: 1000, flowType: "income" });
      await insertInBase(stores.owner, space, {
        bookedDate: november.from,
        amountMinor: 500,
        flowType: "income",
      });
      expect(await readSankey(stores.jobs, space.spaceId, november)).toMatchObject(
        completeIncome(500),
      );
      expect(await readSankey(stores.jobs, space.spaceId, period)).toMatchObject({
        state: "partial",
        reason: "missing_rate",
        data: {
          coverage: {
            status: "partial",
            reasons: ["missing_rate"],
            countedRows: 1,
            omittedRows: 0,
          },
          summary: { incomeMinor: 1000, spendMinor: 0 },
          impliedFxCostMinor: null,
        },
      });
    });
  },
);

test("I3b_sankey_balances [control:B15-SPREAD-ONLY] a missing spread alone has no contributing rows", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    await fxTransfer(space, period.to, "missing");
    const read = await readSankey(stores.jobs, space.spaceId, period);
    expect(read).toMatchObject({
      state: "not_available",
      reason: "missing_rate",
      coverage: {
        status: "not_available",
        reasons: ["missing_rate"],
        countedRows: 0,
        omittedRows: 0,
      },
    });
    expect("currencySwitch" in read).toBe(false);
  });
});

test("I3b_sankey_balances [control:B15-SPREAD-CLASS] a savings withdrawal counts with both estimate gaps", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { account } = await createAccount(stores.owner, space.spaceId, {
      name: "Savings",
      currency: space.currency,
      kind: "savings",
      classification: "asset",
    });
    await fxTransfer({ ...space, accountId: account.id }, period.to, "missing");
    await fxTransfer(space, period.to);
    expect(await readSankey(stores.jobs, space.spaceId, period)).toMatchObject({
      state: "partial",
      reason: "missing_rate",
      data: {
        coverage: {
          status: "partial",
          reasons: ["missing_rate", "no_original_amount"],
          countedRows: 1,
        },
        summary: { fromSavingsCreditMinor: 100, spendMinor: 0 },
        impliedFxCostMinor: null,
      },
    });
  });
});

test.each(["with income", "alone"])(
  "I3_hidden_kinds_never_spend [control:B15-UNPAID] an unpaid card needs no cash rate %s",
  async (scenario) => {
    const withIncome = scenario === "with income";
    await stores.withCommittedSpace("EUR", "EUR", async (space) => {
      const { spaceId } = space;
      const { account } = await createAccount(stores.owner, spaceId, {
        kind: "credit_card",
        classification: "liability",
        currency: "USD",
        name: "Card",
      });
      await insertRow(stores.owner, {
        spaceId,
        accountId: account.id,
        currency: "USD",
        amountMinor: -100,
        flowType: "essential_regular",
      });
      await completeHistory(spaceId);
      if (withIncome)
        await insertInBase(stores.owner, space, { amountMinor: 1000, flowType: "income" });
      expect(await readSankey(stores.jobs, spaceId, { ...period, basis: "accrual" })).toMatchObject(
        {
          state: withIncome ? "partial" : "not_available",
          reason: "missing_rate",
        },
      );
      expect(await readSankey(stores.jobs, spaceId, { ...period, basis: "cash" })).toMatchObject(
        withIncome ? completeIncome(1000) : { state: "empty" },
      );
    });
  },
);

test("I3_hidden_kinds_never_spend [control:B15-EMPTY-CASH] an unpaid card preserves the empty cash report during a switch", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId, currency } = space;
    const { account } = await createAccount(stores.owner, spaceId, {
      name: "Card",
      currency,
      kind: "credit_card",
      classification: "liability",
    });
    await completeHistory(spaceId);
    await stores.owner.execute(
      sql`insert into public.base_currency_runs(space_id,from_currency,to_currency) values (${spaceId},'EUR','GBP')`,
    );
    const read = () => readSankey(stores.jobs, spaceId, { ...period, basis: "cash" });
    const empty = {
      state: "empty",
      period,
      basis: "cash",
      baseCurrency: { code: currency, exponent: 2 },
      currencySwitch: { status: "updating", to: "GBP" },
    } satisfies ReportRead;
    expect(await read()).toEqual(empty);
    await insertInBase(
      stores.owner,
      { ...space, accountId: account.id },
      {
        amountMinor: -100,
        flowType: "essential_regular",
      },
    );
    expect(await read()).toEqual(empty);
  });
});

test("I3_hidden_kinds_never_spend [control:B15-HIDDEN-FX] a same-class Transfer needs no snapshots", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const leg = async (amountMinor: number) => {
      const accountId = await mintAccount(stores.owner, spaceId, "USD");
      return insertRow(stores.owner, { spaceId, accountId, currency: "USD", amountMinor });
    };
    const outflowId = await leg(-100);
    const inflowId = await leg(100);
    await stores.owner.transaction((db) => linkPair(db, spaceId, { outflowId, inflowId }));
    await completeHistory(spaceId);
    await insertInBase(stores.owner, space, { amountMinor: 1000, flowType: "income" });
    expect(await readSankey(stores.jobs, spaceId, period)).toMatchObject(completeIncome(1000));
  });
});

test("I3b_sankey_balances [control:B15-GAPS] a review hold preserves a missing original amount", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId, accountId, currency } = space;
    await fxTransfer(space, period.to);
    await insertInBase(stores.owner, space, { amountMinor: 1000, flowType: "income" });
    await insertRow(stores.owner, {
      spaceId,
      accountId,
      currency,
      status: "needs_review",
      amountMinor: null,
    });
    expect(await readSankey(stores.jobs, spaceId, period)).toMatchObject({
      state: "partial",
      reason: "needs_review",
      data: {
        coverage: {
          reasons: ["needs_review", "no_original_amount"],
          countedRows: 1,
          omittedRows: 1,
        },
        impliedFxCostMinor: null,
      },
    });
  });
});

test("I3b_sankey_balances [control:B15-SPACE] only the owner and the addressed job read the report", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId, accountId } = space;
    await stores.owner.execute(sql`update public.accounts set history_complete_from = '2026-10-01'
      where space_id=${spaceId} and id=${accountId}`);
    expect(await readSankey(stores.jobs, spaceId, period)).toMatchObject({ state: "empty" });
    const purchase = await insertInBase(stores.owner, space, {
      amountMinor: -120,
      flowType: "essential_regular",
    });
    const original = await readSankey(stores.jobs, spaceId, period);
    expect(original).toMatchObject({
      state: "ready",
      data: { basis: "accrual", summary: { spendMinor: 120, sourcesMinor: 120 } },
    });
    if (original.state !== "ready") throw new Error(original.state);
    await stores.owner.execute(
      sql`update public.spaces set settings='{"sankey_basis":"cash"}' where id=${spaceId}`,
    );
    await stores.owner.execute(sql`update public.transactions set locked_fields = array['flow_type']
      where space_id=${spaceId} and id=${purchase}`);
    const locked = await readSankey(stores.jobs, spaceId, { ...period, basis: "accrual" });
    if (locked.state !== "ready") throw new Error(locked.state);
    expect(locked.data.sourceRevision).not.toBe(original.data.sourceRevision);
    expect(locked.data.summary).toEqual(original.data.summary);
    expect(await readSankey(stores.jobs, spaceId, { ...period, basis: "accrual" })).toEqual(locked);
    await insertRow(stores.owner, {
      spaceId,
      accountId,
      currency: space.currency,
      status: "needs_review",
      amountMinor: null,
    });
    await insertInBase(stores.owner, space, { status: "excluded" });
    await insertInBase(stores.owner, space, { removedAt: "2026-10-31T00:00:00Z" });
    const expected = await readSankey(stores.jobs, spaceId, period);
    expect(expected).toMatchObject({
      state: "partial",
      reason: "needs_review",
      data: {
        basis: "cash",
        coverage: { countedRows: 1, omittedRows: 1 },
        summary: { spendMinor: 120 },
      },
    });
    for (const userId of [space.userId, OTHER_ID, ADMIN_ID]) {
      await api.transaction((tx) =>
        inRole(tx, { role: "authenticated", userId, aal: "aal2" }, async (db) => {
          const result = await readSankey(db, spaceId, period);
          if (userId === space.userId) expect(result).toEqual(expected);
          else expect(result).toEqual({ state: "not_available", reason: "onboarding_incomplete" });
        }),
      );
    }
    expect(await readSankey(stores.jobs, crypto.randomUUID(), period)).toEqual({
      state: "not_available",
      reason: "onboarding_incomplete",
    });
  });
});

test("I3b_sankey_balances [control:B15-RATES] preserve history and switch status through missing and locked snapshots", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId, accountId, currency } = space;
    await stores.owner.execute(
      sql`update public.accounts set history_complete_from='2026-10-10' where id=${accountId} and space_id=${spaceId}`,
    );
    const current = await insertInBase(stores.owner, space, {
      amountMinor: 250,
      flowType: "income",
    });
    const read = () => readSankey(stores.jobs, spaceId, period);
    expect(await read()).toMatchObject({
      state: "partial",
      reason: "history_shallow",
      completeFrom: "2026-10-10",
      data: { coverage: { accounts: 1, coveredAccounts: 0 }, summary: { incomeMinor: 250 } },
    });
    await insertRow(stores.owner, { spaceId, accountId, currency });
    await insertInBase(stores.owner, space, {
      baseCurrency: "GBP",
      lockedFields: ["base_amount_minor"],
    });
    await stores.owner.execute(
      sql`insert into public.base_currency_runs(space_id,from_currency,to_currency) values (${spaceId},'EUR','GBP')`,
    );
    expect(await read()).toMatchObject({
      state: "partial",
      reason: "missing_rate",
      data: {
        baseCurrency: { code: "EUR" },
        currencySwitch: { status: "updating", to: "GBP" },
        coverage: { countedRows: 1, omittedRows: 2, reasons: ["history_shallow", "missing_rate"] },
        summary: { spendMinor: 0, incomeMinor: 250 },
      },
    });
    await stores.owner.execute(
      sql`update public.base_currency_runs set status='failed',finished_at=now() where space_id=${spaceId}`,
    );
    await stores.owner.execute(
      sql`update public.transactions set status='excluded' where id=${current} and space_id=${spaceId}`,
    );
    const lost = await read();
    expect(lost).toMatchObject({
      state: "not_available",
      reason: "missing_rate",
      baseCurrency: { code: "EUR" },
      coverage: { countedRows: 0, omittedRows: 2, completeFrom: "2026-10-10" },
      currencySwitch: { status: "failed", to: "GBP" },
    });
    expect("data" in lost).toBe(false);
  });
});

test("I3b_sankey_balances [control:B15-RANGE] #254 refuses an unsafe sum through the published read", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const income = (amountMinor: number) =>
      insertInBase(stores.owner, space, { flowType: "income", amountMinor });
    await income(Number.MAX_SAFE_INTEGER - 2);
    await income(2);
    expect(await readSankey(stores.jobs, space.spaceId, period)).toMatchObject({
      data: { summary: { incomeMinor: 9007199254740991 } },
    });
    await income(2);
    for (const read of [readSankey, readFixedVsVariable, readSavingsRate, readFeesAndInterest])
      await expect(read(stores.jobs, space.spaceId, period)).rejects.toThrow(
        expect.objectContaining({ code: "out_of_range" }),
      );
  });
});

test("I3_hidden_kinds_never_spend [control:B15-EVIDENCE] a prior card purchase alone cannot identify a Statement", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId, currency } = space;
    const { account } = await createAccount(stores.owner, spaceId, {
      currency,
      kind: "credit_card",
      classification: "liability",
      name: "Card",
      manual: true,
    });
    const card = { ...space, accountId: account.id };
    await insertInBase(stores.owner, card, {
      bookedDate: "2026-09-30",
      amountMinor: -90,
      flowType: "essential_regular",
    });
    const outflowId = await insertInBase(stores.owner, space, { amountMinor: -45 });
    const inflowId = await insertInBase(stores.owner, card, { amountMinor: 45 });
    await stores.owner.transaction((db) => linkPair(db, spaceId, { outflowId, inflowId }));
    const read = (basis: "cash" | "accrual") =>
      readSankey(stores.jobs, spaceId, { ...period, basis });
    expect(await read("accrual")).toMatchObject({
      data: { summary: { spendMinor: 0, incomeMinor: 0 } },
    });
    expect(await read("cash")).toMatchObject({
      state: "not_available",
      reason: "needs_review",
      detail: expect.stringContaining("statement_gap"),
    });
    await insertInBase(stores.owner, space, { amountMinor: -15, flowType: "fees_interest" });
    expect(await read("cash")).toMatchObject({
      state: "partial",
      reason: "needs_review",
      data: {
        coverage: { reasons: expect.arrayContaining(["statement_gap"]) },
        summary: { spendMinor: 15 },
      },
    });
  });
});

test("I3b_sankey_balances [control:B15-NAMES] resolve only the Space override and preserve the unresolved share", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const categoryId = await systemCategoryBySlug(stores.owner, "cash");
    const merchantId = "b1800000-0000-4000-8000-000000000001";
    await insertInBase(stores.owner, space, {
      amountMinor: -30,
      categoryId,
      merchantId,
      merchantSource: "exact",
      merchantConfidence: 100,
    });
    await insertInBase(stores.owner, space, { amountMinor: -10, categoryId });
    await stores.owner
      .execute(sql`insert into public.space_merchant_overrides (space_id,merchant_id,display_name)
      values(${spaceId},${merchantId},'Test Shop')`);
    const job = await readSankey(stores.jobs, spaceId, period);
    expect(job).toMatchObject({ data: { summary: { spendMinor: 40 }, merchants: [] } });
    const report = await api.transaction((tx) =>
      inRole(tx, { role: "authenticated", userId: space.userId }, (db) =>
        readSankey(db, spaceId, period),
      ),
    );
    if (report.state !== "ready" && report.state !== "partial") throw new Error(report.state);
    expect(report.data.categories.map((c) => c.id)).toEqual([categoryId]);
    expect(report.data.merchants).toEqual([{ id: merchantId, name: "Test Shop" }]);
    expect(report.data.nodes.find((n) => n.id.endsWith(":unresolved"))?.amountMinor).toBe(10);
    expect(report.data.summary?.spendMinor).toBe(40);
    const shop = {
      categoryId,
      merchantId,
      merchantSource: "exact",
      merchantConfidence: 100,
    } as const;
    await insertInBase(stores.owner, space, {
      ...shop,
      bookedDate: "2026-09-28",
      amountMinor: -60,
    });
    await insertInBase(stores.owner, space, {
      ...shop,
      bookedDate: "2026-10-31",
      amountMinor: 50,
      kind: "refund",
      flowType: "refund",
    });
    const ownerRead = await api.transaction((tx) =>
      inRole(tx, { role: "authenticated", userId: space.userId }, (db) =>
        readSankey(db, spaceId, period),
      ),
    );
    for (const read of [ownerRead, await readSankey(stores.jobs, spaceId, period)]) {
      expect(read).toMatchObject({ data: { summary: { spendMinor: 10, refundsMinor: 20 } } });
    }
  });
});
