import { afterAll, expect, spyOn, test } from "bun:test";

import { createAccount } from "@sumdoor/db/queries/accounts";
import type { Db } from "@sumdoor/db/queries/db";
import { absentSnapshotIds } from "@sumdoor/db/queries/fx_snapshots";
import { getTransactionById } from "@sumdoor/db/queries/transactions";
import { activities, categories, merchants, ruleRuns, transactions } from "@sumdoor/db/schema";
import { inRole } from "@sumdoor/db/test/roles";
import { projectSankeyReport } from "@sumdoor/ledger/sankey";
import { and, eq, isNull, sql } from "drizzle-orm";

import { ADMIN_ID, OTHER_ID } from "../../../__tests__/harness";
import { sqlstateOf } from "../../../api/errors";
import { emit } from "../../emission";
import { assignMerchant } from "../../enrichment/merchants";
import { applyRule, previewRule, run as runRule } from "../../enrichment/rules";
import { openFxStores } from "../../fx/__tests__/fx-store";
import * as fx from "../fx";
import { fillAbsentSnapshots, resnapshotTransactions } from "../fx";
import { run as recompute } from "../jobs/recompute-base";
import { run as retry } from "../jobs/retry-snapshots-space";
import {
  ASSIGNMENT_ROWS,
  assignRows,
  restoreAssignmentRows,
  writeMerchantPatches,
} from "../merchant-patches";
import { budgetRows, enrichmentRows, reportRows } from "../read-contracts";
import * as refundHistory from "../refund-history";
import { classifyTransactions } from "../refunds";
import { applyRuleChanges, checkRuleChanges, restoreRuleChanges } from "../rule-changes";
import {
  checkPostedUndo,
  createTransaction,
  excludeTransactions,
  POSTED_UNDO,
  splitTransaction,
  updateTransaction,
} from "../transactions";
import { detectTransfers, linkPair, unlink } from "../transfers";
import { openRecomputeStores } from "./recompute-commits";
import { insertInBase, mintSpaceWithAccount, recomputeRunIn, switchOf } from "./recompute-fixture";
import {
  insertRow,
  mintAccount,
  mintSpace,
  NO_SNAPSHOT,
  retryRunIn,
  storedSnapshot,
} from "./snapshot-fixture";

const stores = openFxStores();
afterAll(() => stores.close());
const date = "2026-10-30";
const dayBefore = "2026-10-29";
const merchant = {
  merchantId: "b1800000-0000-4000-8000-000000000001",
  merchantSource: "exact" as const,
  merchantConfidence: 100,
};
const hooks = { requestId: crypto.randomUUID(), triggerAfterCommit: () => {} };

test("refund locks reject a credit that appears after the purchase was locked", () => {
  const locked = new Set(["purchase"]);
  const purchase = { id: "purchase" };
  refundHistory.requireLocked(locked, [purchase]);
  try {
    refundHistory.requireLocked(locked, [purchase, { id: "credit" }]);
  } catch (error) {
    expect(error).toMatchObject({ code: "CONFLICT", reason: "refund_inputs_changed" });
    expect(error).toBeInstanceOf(refundHistory.RefundInputsChangedError);
    return;
  }
  throw new Error("Expected a conflict for the unlocked credit");
});

test("refund locks turn only a changed input into a write refusal", async () => {
  const write = refundHistory.withRefundRefusal(async (locked: Set<string>) => {
    refundHistory.requireLocked(locked, [{ id: "credit" }]);
    return { ok: true } as const;
  });
  expect(await write(new Set())).toEqual({
    ok: false,
    refusal: { code: "CONFLICT", reason: "refund_inputs_changed" },
  });
  expect(await write(new Set(["credit"]))).toEqual({ ok: true });
  const failure = new Error("Unexpected write failure");
  const fail = refundHistory.withRefundRefusal(async () => {
    throw failure;
  });
  await expect(fail()).rejects.toBe(failure);
});

async function fixture(db: Db) {
  const [rent] = await db
    .select({ id: categories.id })
    .from(categories)
    .where(
      and(
        isNull(categories.spaceId),
        eq(categories.slug, "rent"),
        eq(categories.flowTypeDefault, "essential_regular"),
      ),
    );
  if (!rent) throw new Error("Missing global rent Category");
  const space = await mintSpace(db, "GBP");
  const accountId = await mintAccount(db, space.spaceId, "EUR");
  const { account } = await createAccount(db, space.spaceId, {
    name: "Card",
    kind: "credit_card",
    classification: "liability",
    currency: "EUR",
    manual: true,
  });
  return { ...space, accountId, categoryId: rent.id, card: account.id, currency: "EUR" };
}

async function assign(db: Db, spaceId: string, transactionId: string) {
  const [expected] = await enrichmentRows(db, spaceId, { transactionId });
  if (!expected) throw new Error("Expected a visible Transaction");
  return writeMerchantPatches(db, spaceId, [
    { expected, patch: merchant, flowFor: () => "income" },
  ]);
}

test("I6_flow_type_precedence a manual liability credit needs no Merchant", async () => {
  await stores.withRolledBack(async (db) => {
    const { spaceId, card } = await fixture(db);
    const created = await createTransaction(
      db,
      spaceId,
      {
        accountId: card,
        description: "Card credit",
        currency: "EUR",
        amountMinor: 1000,
        bookedDate: date,
      },
      hooks,
    );
    expect(created).toMatchObject({ ok: true, result: { kind: "refund", flowType: "refund" } });
  });
});

test("I3_hidden_kinds_never_spend [control:B14-RATE] Merchant assignment nets a debit chargeback at the purchase rate", async () => {
  await stores.withRolledBack(async (db) => {
    const { spaceId, accountId, card, currency, categoryId } = await fixture(db);
    const purchase = await insertRow(db, {
      spaceId,
      accountId: card,
      currency,
      ...merchant,
      bookedDate: date,
      authorizedDate: dayBefore,
      amountMinor: -20000,
      categoryId,
      flowType: "essential_regular",
    });
    const credit = await insertRow(db, {
      spaceId,
      accountId,
      currency,
      amountMinor: 10000,
      flowType: "income",
    });
    await resnapshotTransactions(db, spaceId, [credit, purchase]);
    expect((await storedSnapshot(db, credit))?.baseAmountMinor).toBe(8338);
    const result = await assign(db, spaceId, credit);
    expect(result.changed).toMatchObject([{ id: credit, kind: "refund", flowType: "refund" }]);
    expect(await storedSnapshot(db, credit)).toEqual({
      baseAmountMinor: 8358,
      baseCurrency: "GBP",
      fxRate: "0.8357800000",
      fxRateDate: dayBefore,
    });
    expect(await budgetRows(db, spaceId, { transactionIds: [credit] })).toMatchObject([
      { refundOfId: purchase },
    ]);
    for (const from of [dayBefore, date]) {
      const read = await reportRows(db, spaceId, { from, to: date, basis: "accrual" });
      if (read.state !== "ready" && read.state !== "partial") throw new Error(read.state);
      expect(read.data.rows.find((row) => row.id === credit)).toMatchObject({
        purchaseId: purchase,
        refundOfId: purchase,
        refundFxDeltaMinor: -20,
        spendOrIncome: false,
      });
      const { summary } = projectSankeyReport(read.data);
      expect(summary).toMatchObject({
        incomeMinor: 0,
        spendMinor: from === date ? 0 : 8358,
        refundFxDeltaMinor: -20,
      });
    }
    expect(await resnapshotTransactions(db, spaceId, [credit])).toEqual([]);
    expect((await getTransactionById(db, spaceId, credit))?.lockedFields).toEqual([]);
  });
});

test.each([
  ["2026-08-01", "refund", true],
  ["2026-07-31", "refund", false],
  ["2026-05-03", "refund", false],
  ["2026-05-02", "standard", false],
] as const)(
  "I6_flow_type_precedence [control:B14-HISTORY] an outflow on %s",
  async (bookedDate, kind, match) => {
    await stores.withRolledBack(async (db) => {
      const { spaceId, accountId, currency } = await fixture(db);
      const row = { spaceId, accountId, currency, ...merchant };
      const id = await insertRow(db, { ...row, amountMinor: 500 });
      const purchase = await insertRow(db, { ...row, bookedDate });
      await classifyTransactions(db, spaceId, [id]);
      const [credit] = await budgetRows(db, spaceId, { transactionIds: [id] });
      expect(credit?.kind).toBe(kind);
      expect(credit?.refundOfId).toBe(match ? purchase : undefined);
      expect(credit?.flowType).toBe(kind === "refund" ? "refund" : "income");
      expect(await classifyTransactions(db, spaceId, [id])).toEqual([]);
    });
  },
);

test("I6_flow_type_precedence [control:B14-LOCK] fees, taxes, overrides and structural Kinds survive a retest", async () => {
  await stores.withRolledBack(async (db) => {
    const { spaceId, card, currency } = await fixture(db);
    const row = { spaceId, accountId: card, currency, amountMinor: 500 };
    const ids = [];
    for (const patch of [
      { kind: "loan_payment" as const },
      { kind: "balance_transfer" as const },
      { kind: "loan_interest" as const },
      { providerCategory: "BANK_FEES_ATM_FEES" },
      { providerCategory: "fees_and_charges.provider_fee" },
      { providerMode: "fee" as const },
      { providerCategory: "fees_and_charges.taxes", providerMode: "fee" as const },
      { providerCategory: "GOVERNMENT_AND_NON_PROFIT_TAX_PAYMENT", providerMode: "fee" as const },
      { providerCategory: "fees_and_charges.service_fee" },
      { providerCategory: "fees_and_charges.loans" },
      { lockedFields: ["kind"] },
      { lockedFields: ["flow_type"], flowType: "essential_regular" as const },
      { flowTypeOverride: "savings_investment" as const, lockedFields: ["flow_type_override"] },
    ])
      ids.push(await insertRow(db, { ...row, ...patch }));
    await classifyTransactions(db, spaceId, ids);
    const stored = await budgetRows(db, spaceId, { transactionIds: ids });
    expect(
      ids.map((id) => {
        const record = stored.find((r) => r.id === id);
        return [record?.kind, record?.flowType];
      }),
    ).toEqual([
      ["loan_payment", "transfer"],
      ["balance_transfer", "transfer"],
      ["loan_interest", "fees_interest"],
      ["refund", "fees_interest"],
      ["refund", "fees_interest"],
      ["refund", "fees_interest"],
      ["refund", "refund"],
      ["refund", "refund"],
      ["refund", "refund"],
      ["refund", "refund"],
      ["standard", "income"],
      ["refund", "essential_regular"],
      ["refund", "savings_investment"],
    ]);
    expect(await classifyTransactions(db, spaceId, ids)).toEqual([]);
  });
});

test("I3_hidden_kinds_never_spend [control:B14-SPLIT] link and unlink preserve Split identity, signs, Category, locks and total", async () => {
  await stores.withRolledBack(async (db) => {
    const { spaceId, accountId, card, currency, categoryId } = await fixture(db);
    const row = { spaceId, accountId, currency };
    const out = await insertRow(db, {
      ...row,
      amountMinor: -1000,
      lockedFields: ["category_id"],
      flowType: "uncategorised",
    });
    const id = await insertRow(db, {
      ...row,
      accountId: card,
      amountMinor: 1000,
      kind: "refund",
      flowType: "refund",
    });
    const excluded = await insertRow(db, { ...row, status: "excluded" });
    const held = await insertRow(db, { ...row, status: "needs_review" });
    const parts = [
      { categoryId, amountMinor: -600 },
      { categoryId: null, amountMinor: -400 },
    ];
    const saved = await splitTransaction(db, spaceId, { id: out, splits: parts });
    if (!saved.ok) throw new Error("Expected Splits");
    const before = saved.result.splits;
    expect(before.map((part) => part.flowType).sort()).toEqual([
      "essential_regular",
      "uncategorised",
    ]);
    await resnapshotTransactions(db, spaceId, [out, id, excluded, held]);
    const link = await linkPair(db, spaceId, { outflowId: out, inflowId: id });
    const pairId = link.payload.transferId;
    if (typeof pairId !== "string") throw new Error("Expected pair");
    expect((await getTransactionById(db, spaceId, out))?.splits).toMatchObject(
      before.map((part) => ({ ...part, flowType: "transfer" })),
    );
    const report = await reportRows(db, spaceId, { from: date, to: date, basis: "accrual" });
    if (report.state !== "partial") throw new Error(report.state);
    expect(report.data.rows.map((r) => [r.kind, r.spendOrIncome])).toEqual([
      ["cc_payment", false],
      ["cc_payment", false],
    ]);
    expect(report.data.coverage.heldIds).toEqual([held]);
    expect(projectSankeyReport(report.data).summary).toMatchObject({
      spendMinor: 0,
      incomeMinor: 0,
    });
    expect(
      (await budgetRows(db, spaceId, { transactionIds: [id, excluded, held] })).map((r) => r.id),
    ).toEqual([id]);
    await unlink(db, spaceId, pairId, hooks);
    expect(await getTransactionById(db, spaceId, id)).toMatchObject({
      kind: "refund",
      flowType: "refund",
    });
    expect(await getTransactionById(db, spaceId, out)).toMatchObject({
      lockedFields: ["category_id"],
      splits: before,
    });
    const edited = await updateTransaction(db, spaceId, {
      id: out,
      flowTypeOverride: "fees_interest",
    });
    expect(edited).toMatchObject({
      ok: true,
      result: {
        flowType: "fees_interest",
        splits: before.map((part) => ({ ...part, flowType: "fees_interest" })),
      },
    });
    await db.execute(sql`set constraints all immediate`);
  });
});

test("I6_flow_type_precedence [control:B14-RETRY] a purchase fill revisits an earlier refund chunk and respects every snapshot lock", async () => {
  await stores.withRolledBack(async (db) => {
    const { spaceId, accountId, card, currency } = await fixture(db);
    const row = { spaceId, accountId, currency, ...merchant };
    const purchase = await insertRow(db, { ...row, bookedDate: dayBefore });
    const credit = {
      ...row,
      accountId: card,
      amountMinor: 1000,
      kind: "refund" as const,
      flowType: "refund" as const,
    };
    const id = await insertRow(db, credit);
    const locked = [];
    for (const field of ["base_amount_minor", "base_currency", "fx_rate", "fx_rate_date"])
      locked.push(await insertRow(db, { ...credit, lockedFields: [field] }));
    expect(await fillAbsentSnapshots(db, spaceId, [id])).toEqual({
      events: [],
      unconvertibleIds: [],
    });
    expect(await storedSnapshot(db, id)).toEqual(NO_SNAPSHOT);
    const filled = await fillAbsentSnapshots(db, spaceId, [purchase]);
    expect(filled.events.map((event) => event.keyParts[0])).toEqual([purchase, id]);
    expect(await storedSnapshot(db, id)).toMatchObject({
      baseAmountMinor: 836,
      fxRateDate: dayBefore,
    });
    const { ctx } = retryRunIn(db, "sumdoor_jobs", { healthy: [spaceId] });
    expect(await retry({ spaceId }, ctx)).toEqual({ spaceId, filled: 0 });
    for (const key of locked) expect(await storedSnapshot(db, key)).toEqual(NO_SNAPSHOT);
  });
});

test("I6_flow_type_precedence [control:B14-SWITCH] a refund converts in the target Base currency before its purchase in another Account", async () => {
  await stores.withRolledBack(async (db) => {
    const { spaceId, accountId, card, currency } = await fixture(db);
    const [first, last] = [card, accountId].sort();
    if (!first || !last) throw new Error("Expected two Accounts");
    const purchase = await insertRow(db, {
      spaceId,
      accountId: last,
      currency,
      ...merchant,
      bookedDate: dayBefore,
      amountMinor: -20000,
    });
    const id = await insertRow(db, {
      spaceId,
      accountId: first,
      currency,
      ...merchant,
      amountMinor: 10000,
      kind: "refund",
      flowType: "refund",
    });
    await resnapshotTransactions(db, spaceId, [id, purchase]);
    const { ctx } = recomputeRunIn(db, "sumdoor_jobs");
    expect(await recompute(switchOf(spaceId, { from: "GBP", to: "USD" }), ctx)).toMatchObject({
      outcome: "completed",
      rowsRecomputed: 2,
    });
    expect(await storedSnapshot(db, id)).toEqual({
      baseCurrency: "USD",
      baseAmountMinor: 11130,
      fxRate: "1.1130000000",
      fxRateDate: dayBefore,
    });
  });
});

test("I3_hidden_kinds_never_spend [control:B14-SPACE] owner, other User, Platform Admin and job respect the same Space", async () => {
  await stores.withRolledBack(async (db) => {
    const { spaceId, userId, card, currency } = await fixture(db);
    const foreign = await fixture(db);
    const purchase = await insertRow(db, {
      spaceId: foreign.spaceId,
      accountId: foreign.accountId,
      currency,
      ...merchant,
      bookedDate: dayBefore,
    });
    await resnapshotTransactions(db, foreign.spaceId, [purchase]);
    const id = await insertRow(db, {
      spaceId,
      accountId: card,
      currency,
      ...merchant,
      amountMinor: 500,
      kind: "refund",
      flowType: "refund",
    });
    const read = () => budgetRows(db, spaceId, { transactionIds: [id, purchase] });
    for (const actor of [OTHER_ID, ADMIN_ID])
      expect(await inRole(db, { role: "authenticated", userId: actor, aal: "aal2" }, read)).toEqual(
        [],
      );
    for (const actor of [
      { role: "authenticated" as const, userId },
      { role: "sumdoor_service" as const },
    ]) {
      const rows = await inRole(db, actor, read);
      expect(rows.map((r) => [r.id, r.refundOfId])).toEqual([[id, undefined]]);
    }
    const { ctx } = retryRunIn(db, "sumdoor_jobs", { healthy: [spaceId] });
    expect(await retry({ spaceId }, ctx)).toEqual({ spaceId, filled: 1 });
    expect(await storedSnapshot(db, id)).toMatchObject({ fxRateDate: date, baseAmountMinor: 417 });
    const report = await reportRows(db, spaceId, { from: date, to: date, basis: "accrual" });
    if (report.state !== "partial" && report.state !== "ready") throw new Error(report.state);
    expect(projectSankeyReport(report.data).summary).toMatchObject({
      incomeMinor: 0,
      refundsMinor: 417,
    });
  });
});

test("I6_flow_type_precedence [control:B14-REPLAY] assignment rollback and replay leave no extra Activity", async () => {
  await stores.withRolledBack(async (db) => {
    const { spaceId, accountId, currency } = await fixture(db);
    await insertRow(db, { spaceId, accountId, currency, ...merchant, bookedDate: dayBefore });
    const id = await insertRow(db, {
      spaceId,
      accountId,
      currency,
      amountMinor: 500,
      flowType: "income",
    });
    await expect(
      db.transaction(async (tx) => {
        const result = await assign(tx, spaceId, id);
        expect(result.events).toMatchObject([{ event: "transaction.updated", keyParts: [id] }]);
        throw new Error("Rollback");
      }),
    ).rejects.toThrow("Rollback");
    expect(await getTransactionById(db, spaceId, id)).toMatchObject({
      kind: "standard",
      merchantId: null,
    });
    expect(
      await db
        .select({ type: activities.type })
        .from(activities)
        .where(eq(activities.spaceId, spaceId)),
    ).toEqual([{ type: "space_created" }]);
    await assign(db, spaceId, id);
    expect(await classifyTransactions(db, spaceId, [id])).toEqual([]);
    await db.update(transactions).set({ merchantId: null }).where(eq(transactions.id, id));
    const changed = await classifyTransactions(db, spaceId, [id]);
    expect(changed).toMatchObject([{ event: "transaction.updated", keyParts: [id] }]);
    expect(await getTransactionById(db, spaceId, id)).toMatchObject({
      kind: "standard",
      flowType: "income",
      fxRateDate: date,
    });
  });
});

test("I6_flow_type_precedence Category and Split writes retest an existing credit", async () => {
  await stores.withRolledBack(async (db) => {
    const { spaceId, card, currency, categoryId } = await fixture(db);
    const row = {
      spaceId,
      accountId: card,
      currency,
      amountMinor: 900,
      flowType: "income" as const,
    };
    const first = await insertRow(db, row);
    const second = await insertRow(db, row);
    expect(await updateTransaction(db, spaceId, { id: first, categoryId })).toMatchObject({
      ok: true,
      result: { kind: "refund", flowType: "refund", lockedFields: ["category_id"] },
    });
    expect(
      await splitTransaction(db, spaceId, {
        id: second,
        splits: [
          { categoryId, amountMinor: 400 },
          { categoryId: null, amountMinor: 500 },
        ],
      }),
    ).toMatchObject({
      ok: true,
      result: {
        kind: "refund",
        flowType: "refund",
        splits: [{ flowType: "refund" }, { flowType: "refund" }],
      },
    });
  });
});

test("I3_hidden_kinds_never_spend an unmatched refund nets against its Category across Merchants", async () => {
  await stores.withRolledBack(async (db) => {
    const { spaceId, accountId, card, currency, categoryId } = await fixture(db);
    const debit = await insertRow(db, {
      spaceId,
      accountId,
      currency,
      categoryId,
      ...merchant,
      amountMinor: -1000,
      flowType: "essential_regular",
    });
    const credit = await insertRow(db, {
      spaceId,
      accountId: card,
      currency,
      categoryId,
      kind: "refund",
      flowType: "refund",
      amountMinor: 500,
    });
    await resnapshotTransactions(db, spaceId, [debit, credit]);
    const report = await reportRows(db, spaceId, { from: date, to: date, basis: "accrual" });
    if (report.state !== "partial" && report.state !== "ready") throw new Error(report.state);
    expect(projectSankeyReport(report.data).summary).toMatchObject({
      spendMinor: 417,
      refundsMinor: 0,
      incomeMinor: 0,
    });
  });
});

test("I6_flow_type_precedence assigning a purchase after its credit and undoing the assignment refresh both rows", async () => {
  await stores.withRolledBack(async (db) => {
    const { spaceId, accountId, currency } = await fixture(db);
    const purchase = await insertRow(db, {
      spaceId,
      accountId,
      currency,
      rawDescription: "Test shop",
      bookedDate: dayBefore,
    });
    const credit = await insertRow(db, {
      spaceId,
      accountId,
      currency,
      amountMinor: 500,
      flowType: "income",
      ...merchant,
    });
    await resnapshotTransactions(db, spaceId, [purchase, credit]);
    const { event } = await assignMerchant(
      db,
      spaceId,
      { transactionId: purchase, merchantId: merchant.merchantId, applyToSimilar: false },
      assignRows,
    );
    expect(await getTransactionById(db, spaceId, credit)).toMatchObject({
      kind: "refund",
      flowType: "refund",
      fxRateDate: dayBefore,
    });
    await restoreAssignmentRows(db, spaceId, ASSIGNMENT_ROWS.parse(event.undo?.rows));
    expect(await getTransactionById(db, spaceId, credit)).toMatchObject({
      kind: "standard",
      flowType: "income",
      fxRateDate: date,
    });
  });
});

test("I3_hidden_kinds_never_spend the detector can pair a card credit before it has a Merchant", async () => {
  await stores.withRolledBack(async (db) => {
    const { spaceId, accountId, currency, card } = await fixture(db);
    const incoming = await insertRow(db, {
      spaceId,
      accountId: card,
      currency,
      amountMinor: 1000,
      kind: "refund",
      flowType: "refund",
    });
    const out = await insertRow(db, { spaceId, accountId, currency, method: "transfer" });
    await detectTransfers(db, spaceId, { transactionId: out });
    expect(await getTransactionById(db, spaceId, incoming)).toMatchObject({
      kind: "cc_payment",
      flowType: "transfer",
    });
  });
});

test("I3_hidden_kinds_never_spend excluding and restoring a purchase audits the dependent credit", async () => {
  await stores.withRolledBack(async (db) => {
    const { spaceId, accountId, currency } = await fixture(db);
    const row = { spaceId, accountId, currency, ...merchant };
    const purchase = await insertRow(db, { ...row, bookedDate: dayBefore });
    const id = await insertRow(db, { ...row, amountMinor: 500 });
    await resnapshotTransactions(db, spaceId, [purchase]);
    await classifyTransactions(db, spaceId, [id]);
    for (const excluded of [true, false]) {
      const result = await excludeTransactions(db, spaceId, { ids: [purchase], excluded }, hooks);
      if (!result.ok) throw new Error("Purchase edit failed");
      expect(result.events).toMatchObject([
        { event: "transaction.updated", keyParts: [purchase] },
        { event: "transaction.updated", keyParts: [id], undo: null },
      ]);
      expect(await getTransactionById(db, spaceId, id)).toMatchObject({
        kind: excluded ? "standard" : "refund",
        flowType: excluded ? "income" : "refund",
        fxRateDate: excluded ? date : dayBefore,
      });
    }
  });
});

test("I6_flow_type_precedence automatic Merchant assignment preserves manual Undo and rejects a later edit", async () => {
  await stores.withRolledBack(async (db) => {
    const { spaceId, userId, card, currency } = await fixture(db);
    const purchase = await insertRow(db, {
      spaceId,
      accountId: card,
      currency,
      ...merchant,
      bookedDate: dayBefore,
    });
    await resnapshotTransactions(db, spaceId, [purchase]);
    const { account } = await createAccount(db, spaceId, {
      name: "Debit",
      kind: "checking",
      classification: "asset",
      currency,
      manual: true,
    });
    const result = await createTransaction(
      db,
      spaceId,
      {
        accountId: account.id,
        description: "Credit",
        amountMinor: 500,
        currency,
        bookedDate: date,
      },
      hooks,
    );
    if (!result.ok) throw new Error("Credit failed");
    const id = result.result.id;
    const change = POSTED_UNDO.parse(result.events[0]);
    await assign(db, spaceId, id);
    await emit(
      db,
      {
        actorKind: "user",
        actorId: userId,
        spaceId,
        door: "rest",
        correlationId: crypto.randomUUID(),
      },
      [
        {
          event: "transaction.enriched",
          keyParts: [id, id],
          payload: { transactionIds: [id] },
          undo: null,
        },
      ],
    );
    expect(await checkPostedUndo(db, spaceId, change)).toMatchObject({ ok: true });
    await updateTransaction(db, spaceId, { id, notes: "Checked" });
    expect(await checkPostedUndo(db, spaceId, change)).toMatchObject({ ok: false });
  });
});

test.each([
  ["credit_card", "cc_payment"],
  ["loan", "loan_payment"],
  ["savings", "transfer"],
] as const)(
  "I3_hidden_kinds_never_spend a %s credit can pair after Merchant resolution",
  async (kind, expected) => {
    await stores.withRolledBack(async (db) => {
      const { spaceId, accountId, currency } = await fixture(db);
      const { account } = await createAccount(db, spaceId, {
        name: kind,
        kind,
        classification: kind === "savings" ? "asset" : "liability",
        currency,
      });
      const row = { spaceId, accountId, currency };
      const purchase = await insertRow(db, {
        ...row,
        ...merchant,
        bookedDate: dayBefore,
        amountMinor: -20000,
      });
      const incoming = await insertRow(db, { ...row, accountId: account.id, amountMinor: 1000 });
      const out = await insertRow(db, { ...row, method: "transfer" });
      await resnapshotTransactions(db, spaceId, [purchase, out, incoming]);
      await assign(db, spaceId, incoming);
      expect(await getTransactionById(db, spaceId, incoming)).toMatchObject({
        kind: "refund",
        merchantId: merchant.merchantId,
        fxRateDate: dayBefore,
      });
      const { events } = await detectTransfers(db, spaceId, { transactionId: out });
      expect(events).toHaveLength(1);
      const transferId = events[0]?.payload.transferId;
      expect(transferId).toBeString();
      for (const id of [out, incoming]) {
        expect(await getTransactionById(db, spaceId, id)).toMatchObject({
          kind: expected,
          flowType: "transfer",
          transferId,
          fxRateDate: date,
        });
      }
    });
  },
);

test("I6_flow_type_precedence the User can set and clear an override on a locked Flow type", async () => {
  await stores.withRolledBack(async (db) => {
    const { spaceId, accountId, currency, categoryId } = await fixture(db);
    const id = await insertRow(db, {
      spaceId,
      accountId,
      currency,
      categoryId,
      flowType: "uncategorised",
      lockedFields: ["flow_type"],
    });
    for (const flowTypeOverride of ["fees_interest", null] as const) {
      expect(await updateTransaction(db, spaceId, { id, flowTypeOverride })).toMatchObject({
        ok: true,
        result: {
          flowTypeOverride,
          flowType: flowTypeOverride ?? "essential_regular",
          lockedFields: ["flow_type", "flow_type_override"],
        },
      });
    }
  });
});

test("I6_flow_type_precedence a locked parent preserves each Split Flow type", async () => {
  await stores.withRolledBack(async (db) => {
    const { spaceId, accountId, currency, categoryId } = await fixture(db);
    const id = await insertRow(db, { spaceId, accountId, currency, flowType: "fees_interest" });
    const splits = [
      { categoryId, amountMinor: -600 },
      { categoryId: null, amountMinor: -400 },
    ];
    const saved = await splitTransaction(db, spaceId, { id, splits });
    if (!saved.ok) throw new Error("Expected Splits");
    await db
      .update(transactions)
      .set({ lockedFields: ["flow_type"], flowType: "fees_interest" })
      .where(eq(transactions.id, id));
    await classifyTransactions(db, spaceId, [id]);
    expect(await getTransactionById(db, spaceId, id)).toMatchObject({
      flowType: "fees_interest",
      splits: saved.result.splits,
    });
    expect(await splitTransaction(db, spaceId, { id, splits })).toMatchObject({
      ok: true,
      result: {
        flowType: "fees_interest",
        splits: expect.arrayContaining([
          expect.objectContaining({ categoryId, flowType: "essential_regular" }),
          expect.objectContaining({ categoryId: null, flowType: "uncategorised" }),
        ]),
      },
    });
  });
});

test.each([
  "classify",
  "resnapshot",
  "retry",
  "update",
  "split",
  "merchant",
  "rule",
  "Rule Undo",
  "link",
  "detect",
] as const)(
  "An ascending writer can lock a credit before its purchase during %s",
  async (operation) => {
    const connections = openRecomputeStores(1);
    const { owner } = connections;
    try {
      await connections.withCommittedSpace(
        "GBP",
        "EUR",
        async ({ spaceId, accountId, currency }) => {
          const row = { spaceId, accountId, currency };
          const credit = await insertRow(owner, {
            ...row,
            ...merchant,
            id: "0" + crypto.randomUUID().slice(1),
            bookedDate: "2026-11-25",
            amountMinor: 500,
            kind: operation === "rule" ? "standard" : "refund",
            flowType: operation === "rule" ? "income" : "refund",
          });
          const purchase = await insertRow(owner, {
            ...row,
            ...(operation === "merchant" || operation === "rule" ? {} : merchant),
            id: "f" + crypto.randomUUID().slice(1),
            bookedDate: dayBefore,
            method: "transfer",
          });
          const incoming = await insertRow(owner, {
            ...row,
            accountId: await mintAccount(owner, spaceId, currency),
            bookedDate: dayBefore,
            amountMinor: 1000,
          });
          const held = Promise.withResolvers<void>();
          const writer = Promise.withResolvers<number>();
          const outcomes = await Promise.allSettled([
            owner.transaction(async (tx) => {
              await tx.execute(
                sql`select id from public.transactions where id = ${credit} for update`,
              );
              held.resolve();
              const pid = await writer.promise;
              const deadline = Date.now() + 3000;
              for (;;) {
                const [wait] = await tx.execute(
                  sql`select pg_backend_pid() = any(pg_blocking_pids(${pid}::int)) as blocked`,
                );
                if (wait?.blocked) break;
                if (Date.now() > deadline)
                  throw new Error("The writer did not wait for the credit");
                await Bun.sleep(5);
              }
              await tx.execute(
                sql`select id from public.transactions where id = ${purchase} for update`,
              );
            }),
            owner.transaction(async (tx) => {
              const [backend] = await tx.execute(sql`select pg_backend_pid() as pid`);
              writer.resolve(Number(backend?.pid));
              await held.promise;
              switch (operation) {
                case "classify":
                  return classifyTransactions(tx, spaceId, [purchase]);
                case "resnapshot":
                  return resnapshotTransactions(tx, spaceId, [purchase]);
                case "retry":
                  return fillAbsentSnapshots(tx, spaceId, [purchase]);
                case "update":
                  return updateTransaction(tx, spaceId, { id: purchase, categoryId: null });
                case "split":
                  return splitTransaction(tx, spaceId, { id: purchase, splits: [] });
                case "link":
                  return linkPair(tx, spaceId, { outflowId: purchase, inflowId: incoming });
                case "detect":
                  return detectTransfers(tx, spaceId, { transactionId: purchase });
                case "merchant":
                  return assign(tx, spaceId, purchase);
                case "Rule Undo": {
                  const result = await checkRuleChanges(tx, spaceId, {
                    rows: [
                      {
                        id: purchase,
                        before: { merchantId: null },
                        after: { merchantId: merchant.merchantId },
                      },
                    ],
                  });
                  expect(result).toMatchObject({ ok: false, refusal: { reason: "undo_stale" } });
                  return result;
                }
                case "rule": {
                  const input = merchantRule(merchant.merchantId, purchase);
                  const { previewRevision } = await previewRule(tx, spaceId, input);
                  const { runId } = await applyRule(tx, spaceId, {
                    ...input,
                    previewRevision,
                    mutationId: crypto.randomUUID(),
                  });
                  await tx
                    .update(ruleRuns)
                    .set({ status: "running" })
                    .where(eq(ruleRuns.id, runId));
                  const result = await runRule(tx, { spaceId, ruleRunId: runId }, applyRuleChanges);
                  expect(result.affectedCount).toBe(2);
                  return result;
                }
              }
            }),
          ]);
          for (const result of outcomes) {
            if (result.status === "rejected") {
              const code = sqlstateOf(result.reason);
              if (code) throw new Error(code, { cause: result.reason });
              throw result.reason;
            }
          }
        },
      );
    } finally {
      await connections.close();
    }
  },
  10000,
);

test.each(["earlier", "later", "smaller"] as const)(
  "A refund follows its new match when the purchase is %s",
  async (edit) => {
    await stores.withRolledBack(async (db) => {
      const { spaceId, accountId, card, currency } = await fixture(db);
      const row = { spaceId, accountId, currency, ...merchant };
      const purchase = await insertRow(db, { ...row, bookedDate: dayBefore });
      const alternative =
        edit === "earlier" ? await insertRow(db, { ...row, bookedDate: "2026-10-28" }) : undefined;
      const credit = await insertRow(db, {
        ...row,
        accountId: card,
        kind: "refund",
        flowType: "refund",
        amountMinor: 1000,
      });
      await resnapshotTransactions(db, spaceId, [
        purchase,
        credit,
        ...(alternative ? [alternative] : []),
      ]);
      expect(await storedSnapshot(db, credit)).toMatchObject({
        fxRateDate: dayBefore,
        fxRate: "0.8357800000",
      });
      const patch =
        edit === "smaller"
          ? { amountMinor: -999 }
          : { bookedDate: edit === "earlier" ? "2026-10-20" : "2026-10-31" };
      await db.update(transactions).set(patch).where(eq(transactions.id, purchase));
      const changes = await resnapshotTransactions(db, spaceId, [purchase]);
      expect(await storedSnapshot(db, credit)).toMatchObject(
        alternative
          ? { fxRateDate: "2026-10-28", fxRate: "0.8378500000", baseAmountMinor: 838 }
          : { fxRateDate: date, fxRate: "0.8338000000", baseAmountMinor: 834 },
      );
      expect(changes.map((event) => event.keyParts[0])).toEqual([purchase, credit]);
      expect(await resnapshotTransactions(db, spaceId, [purchase])).toEqual([]);
    });
  },
);

test("A refund can lose a purchase that had no snapshot before the edit", async () => {
  await stores.withRolledBack(async (db) => {
    const { spaceId, accountId, currency } = await fixture(db);
    const row = { spaceId, accountId, currency, ...merchant };
    const purchase = await insertRow(db, { ...row, bookedDate: dayBefore });
    const credit = await insertRow(db, {
      ...row,
      amountMinor: 1000,
      kind: "refund",
      flowType: "refund",
    });
    await resnapshotTransactions(db, spaceId, [credit]);
    expect(await storedSnapshot(db, credit)).toEqual(NO_SNAPSHOT);
    await db
      .update(transactions)
      .set({ bookedDate: "2026-10-31" })
      .where(eq(transactions.id, purchase));
    await resnapshotTransactions(db, spaceId, [purchase]);
    expect(await storedSnapshot(db, credit)).toMatchObject({
      fxRateDate: date,
      baseAmountMinor: 834,
    });
  });
});

test("One retry fills hidden refunds in a chunk before their purchase", async () => {
  await stores.withRolledBack(async (db) => {
    const { spaceId, accountId, currency } = await fixture(db);
    const row = { spaceId, accountId, currency };
    const purchase = await insertRow(db, {
      ...row,
      ...merchant,
      bookedDate: dayBefore,
      id: "f" + crypto.randomUUID().slice(1),
    });
    const hidden = [];
    for (const state of [
      { removedAt: "2026-10-31T00:00:00Z" },
      { mergedIntoId: purchase },
      { supersededById: purchase },
    ]) {
      hidden.push(
        await insertRow(db, {
          ...row,
          ...merchant,
          ...state,
          id: "0" + crypto.randomUUID().slice(1),
          amountMinor: 500,
          kind: "refund",
          flowType: "refund",
        }),
      );
    }
    await db.insert(transactions).values(
      Array.from({ length: 197 }, () => ({
        ...row,
        bookedDate: date,
        id: "8" + crypto.randomUUID().slice(1),
        amountMinor: -100,
        status: "posted" as const,
      })),
    );
    const before = await absentSnapshotIds(db, spaceId);
    expect(before.indexOf(purchase)).toBe(200);
    const { ctx } = retryRunIn(db, "sumdoor_jobs", { healthy: [spaceId] });
    const { filled } = await retry({ spaceId }, ctx);
    const absent = await absentSnapshotIds(db, spaceId);
    expect({ filled, absent: absent.length }).toEqual({ filled: 201, absent: 0 });
    for (const id of hidden)
      expect(await storedSnapshot(db, id)).toMatchObject({
        fxRateDate: dayBefore,
        baseAmountMinor: 418,
      });
    expect(await budgetRows(db, spaceId, { transactionIds: hidden })).toEqual([]);
    expect(await retry({ spaceId }, ctx)).toEqual({ spaceId, filled: 0 });
  });
}, 30000);

test("Uppercase source IDs send each refund to the snapshot writer once", async () => {
  await stores.withRolledBack(async (db) => {
    const { spaceId, accountId, currency } = await fixture(db);
    const row = { spaceId, accountId, currency, ...merchant };
    const purchase = await insertRow(db, { ...row, bookedDate: dayBefore });
    const credit = await insertRow(db, {
      ...row,
      id: "a" + crypto.randomUUID().slice(1),
      amountMinor: 500,
      flowType: "income",
    });
    await resnapshotTransactions(db, spaceId, [purchase]);
    const writer = spyOn(fx, "resnapshotTransactions");
    try {
      const changes = await classifyTransactions(db, spaceId, [
        purchase.toUpperCase(),
        credit.toUpperCase(),
      ]);
      expect(writer.mock.calls.map((call) => call[2])).toEqual([[credit]]);
      expect(changes.map((change) => change.keyParts[0])).toEqual([credit]);
      expect(await storedSnapshot(db, credit)).toMatchObject({
        fxRateDate: dayBefore,
        baseAmountMinor: 418,
      });
    } finally {
      writer.mockRestore();
    }
    expect(await resnapshotTransactions(db, spaceId, [credit.toUpperCase()])).toEqual([]);
  });
});

function merchantRule(merchantId: string, transactionId: string) {
  return {
    transactionIds: [transactionId],
    draft: {
      draftId: crypto.randomUUID(),
      name: "Shop",
      priority: 1,
      effectiveFrom: dayBefore,
      conditions: { all: [{ field: "currency" as const, values: ["EUR"] }] },
      actions: { merchantId },
    },
  };
}

test("another Rule may replace Merchant evidence until a manual assignment locks it", async () => {
  await stores.withRolledBack(async (db) => {
    const { spaceId, accountId, currency } = await fixture(db);
    const id = await insertRow(db, { spaceId, accountId, currency, rawDescription: "Test shop" });
    const second = crypto.randomUUID();
    await db
      .insert(merchants)
      .values({ id: second, slug: second, canonicalName: "Another shop", status: "approved" });
    const apply = async (merchantId: string) => {
      const { changes } = await previewRule(db, spaceId, merchantRule(merchantId, id));
      expect(changes).toMatchObject([{ id, actions: { merchantId } }]);
      await applyRuleChanges(db, spaceId, { runId: crypto.randomUUID(), changes });
      expect(await getTransactionById(db, spaceId, id)).toMatchObject({
        merchantId,
        merchantSource: "user",
        lockedFields: [],
      });
    };
    await apply(merchant.merchantId);
    await apply(second);
    await assignMerchant(
      db,
      spaceId,
      { transactionId: id, merchantId: merchant.merchantId, applyToSimilar: false },
      assignRows,
    );
    const manual = await getTransactionById(db, spaceId, id);
    expect(manual?.lockedFields).toContain("merchant_id");
    expect((await previewRule(db, spaceId, merchantRule(second, id))).skipped).toEqual([
      { id, reason: "locked" },
    ]);
  });
});

test("a Merchant Rule previews, writes and reverses a refund at the purchase rate", async () => {
  await stores.withRolledBack(async (db) => {
    const { spaceId, accountId, currency } = await fixture(db);
    const purchase = await insertRow(db, {
      spaceId,
      accountId,
      currency,
      ...merchant,
      bookedDate: dayBefore,
      amountMinor: -20000,
    });
    const id = await insertRow(db, {
      spaceId,
      accountId,
      currency,
      amountMinor: 10000,
      flowType: "income",
    });
    await resnapshotTransactions(db, spaceId, [purchase, id]);
    const original = await storedSnapshot(db, id);
    expect(original?.baseAmountMinor).toBe(8338);
    const request = merchantRule(merchant.merchantId, id);
    const { changes } = await previewRule(db, spaceId, request);
    const snapshot = {
      baseAmountMinor: 8358,
      baseCurrency: "GBP",
      fxRate: "0.8357800000",
      fxRateDate: dayBefore,
    };
    expect(changes).toMatchObject([
      {
        id,
        actions: { merchantId: merchant.merchantId, flowType: "refund" },
        derived: { kind: "refund", refundOfId: purchase, snapshot },
      },
    ]);
    expect(await storedSnapshot(db, id)).toEqual(original);
    const { undo } = await applyRuleChanges(db, spaceId, { runId: crypto.randomUUID(), changes });
    const read = async () => (await budgetRows(db, spaceId, { transactionIds: [id] }))[0];
    expect(await read()).toMatchObject({
      kind: "refund",
      flowType: "refund",
      refundOfId: purchase,
    });
    expect(await storedSnapshot(db, id)).toEqual(snapshot);
    const checked = await checkRuleChanges(db, spaceId, undo);
    if (!checked.ok) throw new Error("Undo refused");
    await restoreRuleChanges(db, spaceId, checked.prepared);
    expect(await getTransactionById(db, spaceId, id)).toMatchObject({
      merchantId: null,
      kind: "standard",
      flowType: "income",
    });
    expect((await read())?.refundOfId).toBeUndefined();
    expect(await storedSnapshot(db, id)).toEqual(original);
  });
});

test(
  "I3_hidden_kinds_never_spend monthly statements count card purchases net of refunds once after replay",
  () =>
    stores.withRolledBack(async (db) => {
      const bank = await mintSpaceWithAccount(db, "GBP", "GBP");
      const { spaceId } = bank;
      const { account } = await createAccount(db, spaceId, {
        name: "Card",
        kind: "credit_card",
        classification: "liability",
        currency: "GBP",
        manual: true,
      });
      const card = { ...bank, accountId: account.id };
      const statements = [
        ["2025-11", 3201, 200, 3001],
        ["2025-12", 4178, 178, 4000],
        ["2026-01", 5612, 60, 5552],
        ["2026-02", 2200, 2200, 0],
        ["2026-03", 1750, 25, 1725],
        ["2026-04", 6149, 230, 5919],
        ["2026-05", 3600, 499, 3101],
        ["2026-06", 8750, 131, 8619],
        ["2026-07", 1925, 903, 1022],
        ["2026-08", 4100, 277, 3823],
        ["2026-09", 7500, 1, 7499],
        ["2026-10", 1900, 1899, 1],
      ] as const;
      for (const [month, purchase, refund] of statements) {
        await insertInBase(db, card, {
          bookedDate: month + "-02",
          amountMinor: -purchase,
          ...merchant,
          flowType: "discretionary_irregular",
        });
        const credit = await insertInBase(db, card, {
          bookedDate: month + "-05",
          amountMinor: refund,
        });
        await assign(db, spaceId, credit);
        const payment = { bookedDate: month + "-15", method: "transfer" } as const;
        const transactionId = await insertInBase(db, bank, { ...payment, amountMinor: -10000 });
        await insertInBase(db, card, { ...payment, amountMinor: 10000 });
        const replay = () => detectTransfers(db, spaceId, { transactionId });
        expect((await replay()).events).toMatchObject([
          { event: "transfer.linked", payload: { kind: "cc_payment" } },
        ]);
        expect((await replay()).events).toEqual([]);
      }
      for (const [month, , , spendMinor] of statements) {
        const to = new Date(month + "-01");
        to.setUTCMonth(to.getUTCMonth() + 1, 0);
        const read = await reportRows(db, spaceId, {
          from: month + "-01",
          to: to.toISOString().slice(0, 10),
          basis: "accrual",
        });
        if (read.state !== "ready" && read.state !== "partial") throw new Error(read.state);
        expect(read.data.rows.filter((row) => row.inPeriod && row.spendOrIncome)).toHaveLength(1);
        expect(projectSankeyReport(read.data).summary).toMatchObject({
          incomeMinor: 0,
          spendMinor,
        });
      }
    }),
  20000,
);
