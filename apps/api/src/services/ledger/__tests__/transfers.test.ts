import { afterAll, expect, test } from "bun:test";

import { createAccount } from "@sumdoor/db/queries/accounts";
import type { Db } from "@sumdoor/db/queries/db";
import { createImportBatch } from "@sumdoor/db/queries/import-batches";
import { moveRejections, transferPairs } from "@sumdoor/db/queries/transfers";
import { saveValuation } from "@sumdoor/db/queries/valuations";
import {
  activities,
  rejectedTransfers,
  transactions,
  transferSuggestions,
} from "@sumdoor/db/schema";
import { inRole } from "@sumdoor/db/test/roles";
import { orderedIds } from "@sumdoor/ledger/candidates";
import { fingerprint } from "@sumdoor/ledger/fingerprint";
import { and, eq, sql } from "drizzle-orm";

import { openFourDoors } from "../../../__tests__/four-doors";
import { ADMIN_ID, openDatabase, OTHER_ID, withPinnedDay } from "../../../__tests__/harness";
import { openFxStores } from "../../fx/__tests__/fx-store";
import { jobDispatcherOf } from "../../jobs/dispatcher-of";
import { INLINE_BODIES } from "../../jobs/inline-bodies";
import { emit } from "../../notifications/events";
import { run } from "../jobs/detect-transfers";
import { balanceOn, budgetRows, reportRows } from "../read-contracts";
import {
  checkTransferUndo,
  detectTransfers,
  linkPair,
  moveCanonical,
  reject,
  TRANSFER_UNDO,
  undoTransfer,
  unlink,
} from "../transfers";
import { openRecomputeStores } from "./recompute-commits";
import { insertInBase } from "./recompute-fixture";
import { insertRow, mintAccount, mintSpace } from "./snapshot-fixture";

const stores = openRecomputeStores(3);
const rollback = openFxStores();
const api = openDatabase();
const hooks = {
  requestId: crypto.randomUUID(),
  triggerAfterCommit: () => {
    throw new Error("Unexpected balance refresh");
  },
};
const date = "2026-10-30";
const period = { from: date, to: date, basis: "accrual" } as const;
afterAll(async () => {
  await stores.close();
  await rollback.close();
  await api.$client.end();
});

async function cash(db: Db, spaceId: string) {
  const { account } = await createAccount(db, spaceId, {
    name: "Cash",
    kind: "cash",
    classification: "asset",
    currency: "EUR",
    manual: true,
    historyCompleteFrom: "2026-10-27",
  });
  return account.id;
}

test.each([true, false])(
  "I2 [control:B14-LINK] Import and manual arrival order, replay and two concurrent claims (Import first %s)",
  async (importFirst) => {
    await stores.withCommittedSpace("EUR", "EUR", async (space) => {
      const { spaceId, accountId } = space;
      const other = await mintAccount(stores.owner, spaceId, "EUR");
      const batch = await createImportBatch(stores.owner, spaceId, {
        accountId,
        source: "csv",
        fileSha256: "1".repeat(64),
        signage: "outflow_negative",
        status: "completed",
      });
      if (!batch) throw new Error("Missing batch");
      const addOut = () =>
        insertInBase(stores.owner, space, {
          method: "transfer",
          importBatchId: batch.id,
          amountMinor: -600,
        });
      const addIn = () =>
        insertInBase(
          stores.owner,
          { ...space, accountId: other },
          { amountMinor: 600, bookedDate: "2026-11-01" },
        );
      const first = importFirst ? await addOut() : await addIn();
      const manual = (transactionId: string) => ({ spaceId, transactionId });
      const imported = { spaceId, importBatchId: batch.id };
      const one = importFirst ? imported : manual(first);
      expect(await run(one, stores.jobContext("first"))).toMatchObject({ linked: 0 });
      expect(await budgetRows(stores.jobs, spaceId, { transactionIds: [first] })).toHaveLength(1);
      const last = importFirst ? await addIn() : await addOut();
      const second = importFirst ? manual(last) : imported;
      await Promise.all([
        run(second, stores.jobContext("later")),
        jobDispatcherOf(api).dispatchNow("ledger.detect_transfers", one),
      ]);
      const [outflowId, inflowId] = importFirst ? [first, last] : [last, first];
      const [pair] = await transferPairs(stores.jobs, spaceId);
      if (!pair) throw new Error("Missing pair");
      expect(pair).toMatchObject({
        outflowTxnId: outflowId,
        inflowTxnId: inflowId,
        status: "auto",
        kind: "transfer",
      });
      expect(
        await INLINE_BODIES["ledger.detect_transfers"].run(imported, stores.jobContext("replay")),
      ).toMatchObject({ linked: 0 });
      expect(await transferPairs(stores.jobs, spaceId)).toEqual([pair]);
      const audits = await stores.owner
        .select()
        .from(activities)
        .where(and(eq(activities.spaceId, spaceId), eq(activities.type, "transfer_linked")));
      expect(audits).toHaveLength(1);
      expect(audits[0]?.payload).toEqual({
        transferId: pair.id,
        kind: "transfer",
        outflowId,
        inflowId,
        feeTxnIds: [],
        status: "auto",
      });
      expect(
        await budgetRows(stores.jobs, spaceId, { accountIds: [accountId], from: date, to: date }),
      ).toMatchObject([
        {
          id: outflowId,
          transferId: pair.id,
          counterpartAccountId: other,
          amount: { amountMinor: -600, currency: "EUR" },
        },
      ]);
      for (const basis of ["accrual", "cash"] as const) {
        const read = await reportRows(stores.jobs, spaceId, { ...period, basis });
        if (read.state !== "partial" && read.state !== "ready") throw new Error("Missing report");
        expect(read.data.rows.map((row) => row.id)).toEqual([outflowId, inflowId]);
        expect(read.data.rows.every((row) => !row.spendOrIncome)).toBe(true);
        expect(read.data.transfers).toMatchObject([{ id: pair.id, outflowId, inflowId }]);
      }
      await stores.owner.transaction(async (db) => {
        const undo = TRANSFER_UNDO.parse(audits[0]);
        const checked = await checkTransferUndo(db, spaceId, undo);
        if (!checked.ok) throw new Error("Undo unexpectedly stale");
        const inverse = await undoTransfer(db, spaceId, undo, hooks, checked.prepared);
        expect(inverse.events[0]?.event).toBe("transfer.unlinked");
        expect(await checkTransferUndo(db, spaceId, undo)).toMatchObject({ ok: false });
      });
      expect(await transferPairs(stores.jobs, spaceId)).toEqual([]);
    });
  },
  20000,
);

test("I5_locked_fields_survive [control:B14-CASH] zero, one with a real leg, and two eligible manual cash Accounts", async () => {
  await rollback.withRolledBack(async (db) => {
    const { spaceId } = await mintSpace(db, "EUR");
    const accountId = await mintAccount(db, spaceId, "EUR");
    const atm = (amountMinor: number) =>
      insertInBase(
        db,
        { spaceId, accountId, currency: "EUR" },
        { method: "card_atm", amountMinor },
      );
    const id = await atm(-5000);
    await detectTransfers(db, spaceId, { transactionId: id });
    const [row] = await db.select().from(transactions).where(eq(transactions.id, id));
    const [category] = await db.execute(
      sql`select id from public.categories where space_id is null and slug='cash'`,
    );
    expect(row).toMatchObject({
      categoryId: category?.id,
      kind: "standard",
      flowType: "discretionary_irregular",
    });
    expect(await reportRows(db, spaceId, period)).toMatchObject({
      data: { rows: [{ id, sankeyNode: "cash_unallocated", spendOrIncome: true }] },
    });
    const locked = await atm(-300);
    await db
      .update(transactions)
      .set({ lockedFields: ["category_id", "flow_type"], flowType: "essential_regular" })
      .where(eq(transactions.id, locked));
    await detectTransfers(db, spaceId, { transactionId: locked });
    expect(await budgetRows(db, spaceId, { transactionIds: [locked] })).toMatchObject([
      { categoryId: null, flowType: "essential_regular" },
    ]);
    const cashId = await cash(db, spaceId);
    const real = await insertInBase(
      db,
      { spaceId, accountId: cashId, currency: "EUR" },
      { amountMinor: 5000 },
    );
    const found = await detectTransfers(db, spaceId, { transactionId: real });
    expect(found).toMatchObject({
      inserted: 0,
      events: [{ event: "transfer.linked", payload: { kind: "cash_withdrawal", inflowId: real } }],
    });
    const second = await cash(db, spaceId);
    const next = await atm(-6800);
    const result = await detectTransfers(db, spaceId, { transactionId: next });
    expect(result.choices).toEqual([
      { action: "choose", outflowId: next, accountIds: [cashId, second].sort() },
    ]);
    expect(result.inserted).toBe(0);
    expect(await transferPairs(db, spaceId)).toHaveLength(1);
  });
});

test("I7 [control:B14-MIRROR] committed mirrors retry the same balance key, real replacement keeps the link and hidden predecessor", async () => {
  await withPinnedDay("2026-10-31", () =>
    stores.withCommittedSpace("EUR", "EUR", async (space) => {
      const { spaceId } = space;
      const accountId = await cash(stores.owner, spaceId);
      expect(await balanceOn(stores.jobs, spaceId, accountId, date)).toEqual({
        state: "not_available",
        reason: "no_balance",
      });
      await saveValuation(stores.owner, {
        spaceId,
        accountId,
        currency: "EUR",
        date: "2026-10-27",
        kind: "opening_anchor",
        valueMinor: 700,
        note: null,
      });
      const transactionId = await insertInBase(stores.owner, space, {
        method: "card_atm",
        rawDescription: "Cash withdrawal",
        amountMinor: -1500,
      });
      const keys: Array<string | undefined> = [];
      const ctx = stores.jobContext("mirror");
      const job = {
        ...ctx,
        triggerTask: async (...args: Parameters<typeof ctx.triggerTask>) => {
          keys.push(args[2]?.idempotencyKey);
          expect(args[0]).toBe("ledger.snapshot_balances");
          expect(await transferPairs(stores.owner, spaceId)).toHaveLength(1);
          if (keys.length === 1) throw new Error("balance dispatch failed");
          return jobDispatcherOf(api).dispatchNow(...args);
        },
      };
      const signal = AbortSignal.abort(new Error("rollback"));
      await expect(run({ spaceId, transactionId }, { ...job, signal })).rejects.toThrow("rollback");
      expect(keys).toEqual([]);
      expect(await transferPairs(stores.jobs, spaceId)).toEqual([]);
      await expect(run({ spaceId, transactionId }, job)).rejects.toThrow("balance dispatch failed");
      const [pair] = await transferPairs(stores.jobs, spaceId);
      if (!pair) throw new Error("Missing committed mirror");
      expect(await run({ spaceId, transactionId }, job)).toMatchObject({ linked: 0, inserted: 0 });
      expect(keys).toHaveLength(2);
      expect(keys[1]).toBe(keys[0]);
      const ready = {
        state: "ready" as const,
        data: { amount: { currency: "EUR", amountMinor: 2200 } },
      };
      expect(await balanceOn(stores.jobs, spaceId, accountId, date)).toEqual(ready);
      expect(await balanceOn(stores.jobs, spaceId, accountId, "2026-10-26")).toMatchObject({
        reason: "history_shallow",
      });
      const real = {
        spaceId,
        accountId,
        currency: "EUR",
        amountMinor: 1500,
        description: "Cash withdrawal",
      };
      const id = await insertInBase(stores.owner, real, {
        rawDescription: real.description,
        fingerprint: fingerprint(real),
        amountMinor: 1500,
        bookedDate: "2026-10-28",
      });
      expect(await run({ spaceId, transactionId: id }, job)).toMatchObject({
        replaced: 1,
        inserted: 0,
      });
      expect(keys).toHaveLength(3);
      expect(keys[2]).not.toBe(keys[1]);
      expect(await transferPairs(stores.jobs, spaceId)).toMatchObject([
        { id: pair.id, inflowTxnId: id },
      ]);
      const [hidden] = await stores.owner
        .select()
        .from(transactions)
        .where(eq(transactions.id, pair.inflowTxnId));
      expect(hidden).toMatchObject({
        mergedIntoId: id,
        transferId: null,
        synthetic: true,
        providerTxnId: null,
      });
      expect(await balanceOn(stores.jobs, spaceId, accountId, date)).toEqual(ready);
      expect(
        await budgetRows(stores.jobs, spaceId, { transactionIds: [id, pair.inflowTxnId] }),
      ).toMatchObject([{ id }]);
    }),
  );
}, 20000);

test("I5 [control:B14-CANONICAL] refusals follow supersession, relink and merge, preserving one ordered key", async () => {
  await rollback.withRolledBack(async (db) => {
    const { spaceId } = await mintSpace(db, "EUR");
    const space = { spaceId, accountId: await mintAccount(db, spaceId, "EUR"), currency: "EUR" };
    const at = () => insertInBase(db, space);
    const pending = await insertInBase(db, space, { status: "pending" });
    const other = await mintAccount(db, spaceId, "EUR");
    const incoming = await insertInBase(db, { ...space, accountId: other }, { amountMinor: 1000 });
    const source = { transactionId: pending };
    const result = await detectTransfers(db, spaceId, source);
    expect(result.events).toMatchObject([{ event: "transfer.suggested" }]);
    expect((await detectTransfers(db, spaceId, source)).events).toEqual([]);
    const [suggestion] = await db
      .select()
      .from(transferSuggestions)
      .where(eq(transferSuggestions.spaceId, spaceId));
    if (!suggestion) throw new Error("Missing suggestion");
    const event = await reject(db, spaceId, { suggestionId: suggestion.id }, hooks);
    expect(event.event).toBe("transfer.rejected");
    const posted = await at(),
      relinked = await at(),
      winner = await at();
    await moveCanonical(db, spaceId, pending, posted, "supersession");
    await moveCanonical(db, spaceId, posted, relinked, "relink");
    const [aId, bId] = [winner, incoming].sort();
    if (!aId || !bId) throw new Error("Missing leg");
    await db.insert(rejectedTransfers).values({ spaceId, aId, bId });
    await moveCanonical(db, spaceId, relinked, winner, "merge");
    expect(
      await db.select().from(rejectedTransfers).where(eq(rejectedTransfers.spaceId, spaceId)),
    ).toMatchObject([{ aId, bId }]);
    expect((await detectTransfers(db, spaceId, { transactionId: winner })).events).toEqual([]);
    expect(
      await budgetRows(db, spaceId, { transactionIds: [pending, posted, relinked, winner] }),
    ).toMatchObject([{ id: winner }]);
  });
});

test("I2 [control:B14-MOVE] moves a linked leg, refuses invalid reassignment and undoes a rejection", async () => {
  await rollback.withRolledBack(async (db) => {
    const { spaceId } = await mintSpace(db, "EUR");
    const space = { spaceId, accountId: await mintAccount(db, spaceId, "EUR"), currency: "EUR" };
    const outflowId = await insertInBase(db, space, { status: "pending" });
    const inflowId = await insertInBase(
      db,
      { ...space, accountId: await mintAccount(db, spaceId, "EUR") },
      { amountMinor: 1000 },
    );
    await linkPair(db, spaceId, { outflowId, inflowId });
    const posted = await insertInBase(db, space, { bookedDate: "2026-10-31" });
    await moveCanonical(db, spaceId, outflowId, posted, "supersession");
    const [pair] = await transferPairs(db, spaceId);
    if (!pair) throw new Error("Missing pair");
    expect(pair).toMatchObject({ outflowTxnId: posted, fxRateDate: "2026-10-31" });
    const wrong = await insertInBase(db, space, { amountMinor: 500 });
    await expect(
      db.transaction((tx) => moveCanonical(tx, spaceId, posted, wrong, "merge")),
    ).rejects.toThrow("Inconsistent");
    expect(await transferPairs(db, spaceId)).toEqual([pair]);
    const refusal = await reject(db, spaceId, { transferId: pair.id }, hooks);
    expect(await transferPairs(db, spaceId)).toEqual([]);
    const change = TRANSFER_UNDO.parse(refusal);
    const checked = await checkTransferUndo(db, spaceId, change);
    if (!checked.ok) throw new Error("Cannot restore");
    await undoTransfer(db, spaceId, change, hooks, checked.prepared);
    const [restored] = await transferPairs(db, spaceId);
    if (!restored) throw new Error("Missing restored pair");
    expect(restored).toMatchObject({ outflowTxnId: posted, inflowTxnId: inflowId });
    await unlink(db, spaceId, restored.id, hooks);
    expect(
      (await budgetRows(db, spaceId, { transactionIds: [posted, inflowId] })).every(
        (row) => row.kind === "standard",
      ),
    ).toBe(true);
    await db.execute(sql`set constraints all immediate`);
  });
});

test("I3 [control:B14-READ] coverage, held rows, Splits and Space predicates survive job and User roles", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId, accountId } = space;
    const id = await insertInBase(stores.owner, space);
    const held = await insertRow(stores.owner, {
      spaceId,
      accountId,
      currency: "EUR",
      status: "needs_review",
      amountMinor: null,
    });
    const excluded = await insertInBase(stores.owner, space, { status: "excluded" });
    const removed = await insertInBase(stores.owner, space, { removedAt: "2026-10-31T00:00:00Z" });
    await stores.owner
      .execute(sql`insert into public.transaction_splits (space_id,transaction_id,amount_minor,currency)
      values(${spaceId},${id},-300,'EUR'),(${spaceId},${id},-700,'EUR')`);
    const selector = { transactionIds: [id, held, excluded, removed] };
    const visible = await budgetRows(stores.jobs, spaceId, selector);
    expect(visible).toHaveLength(1);
    expect(visible[0]?.splits.map((s) => s.amountMinor).sort()).toEqual([-300, -700]);
    expect(await reportRows(stores.jobs, spaceId, period)).toMatchObject({
      state: "partial",
      reason: "needs_review",
      data: { coverage: { countedRows: 1, omittedRows: 1, heldIds: [held] } },
    });
    const foreign = crypto.randomUUID();
    expect(await budgetRows(stores.jobs, foreign, selector)).toEqual([]);
    expect(await balanceOn(stores.jobs, foreign, accountId, date)).toEqual({ state: "empty" });
    await expect(balanceOn(stores.jobs, accountId, date)).rejects.toThrow("Explicit Space");
    for (const userId of [space.userId, OTHER_ID, ADMIN_ID]) {
      await api.transaction((tx) =>
        inRole(tx, { role: "authenticated", userId, aal: "aal2" }, async (db) => {
          const mine = userId === space.userId;
          expect(await budgetRows(db, spaceId, selector)).toEqual(mine ? visible : []);
          expect((await balanceOn(db, accountId, date)).state).toBe(
            mine ? "not_available" : "empty",
          );
          const report = await reportRows(db, spaceId, period);
          if (mine) expect(report.state).toBe("partial");
          else expect("data" in report).toBe(false);
        }),
      );
    }
  });
});

async function pairFixture(db: Db, existingSpace?: string) {
  const spaceId = existingSpace ?? (await mintSpace(db, "EUR")).spaceId;
  const source = { spaceId, accountId: await mintAccount(db, spaceId, "EUR"), currency: "EUR" };
  const target = { ...source, accountId: await mintAccount(db, spaceId, "EUR") };
  const outflowId = await insertInBase(db, source);
  const inflowId = await insertInBase(db, target, { amountMinor: 1000 });
  return { spaceId, source, target, outflowId, inflowId };
}

async function onlyPair(db: Db, spaceId: string) {
  const pairs = await transferPairs(db, spaceId);
  const [pair] = pairs;
  if (!pair || pairs.length !== 1) throw new Error("Expected one Transfer");
  return pair;
}

test.each(["reject", "undo unlink"])(
  "A confirmed pair replaces its previous refusal before %s",
  async (action) => {
    await rollback.withRolledBack(async (db) => {
      const legs = await pairFixture(db);
      const { spaceId, outflowId, inflowId } = legs;
      await linkPair(db, spaceId, legs);
      const first = await onlyPair(db, spaceId);
      await reject(db, spaceId, { transferId: first.id }, hooks, "first");
      await linkPair(db, spaceId, legs);
      const second = await onlyPair(db, spaceId);
      const refusals = () =>
        db.select().from(rejectedTransfers).where(eq(rejectedTransfers.spaceId, spaceId));
      if (action === "reject") {
        await reject(db, spaceId, { transferId: second.id }, hooks, "second");
        expect(await refusals()).toMatchObject([{ reason: "second" }]);
      } else {
        const change = TRANSFER_UNDO.parse(await unlink(db, spaceId, second.id, hooks));
        const checked = await checkTransferUndo(db, spaceId, change);
        if (!checked.ok) throw new Error(checked.refusal.reason);
        await undoTransfer(db, spaceId, change, hooks, checked.prepared);
        expect(await onlyPair(db, spaceId)).toMatchObject({
          outflowTxnId: outflowId,
          inflowTxnId: inflowId,
        });
        expect(await refusals()).toEqual([]);
      }
      await db.execute(sql`set constraints all immediate`);
    });
  },
);

test.each(["its counterpart", "another row"])(
  "Merge into a linked leg when the refusal names %s",
  async (name) => {
    const samePeer = name === "its counterpart";
    await rollback.withRolledBack(async (db) => {
      const legs = await pairFixture(db);
      const { spaceId, source, target, outflowId, inflowId } = legs;
      const from = await insertInBase(db, source);
      const peer = samePeer ? inflowId : await insertInBase(db, target, { amountMinor: 1000 });
      await linkPair(db, spaceId, { outflowId: from, inflowId: peer });
      const refused = await onlyPair(db, spaceId);
      await reject(db, spaceId, { transferId: refused.id }, hooks);
      await linkPair(db, spaceId, legs);
      const active = await onlyPair(db, spaceId);
      await moveCanonical(db, spaceId, from, outflowId, "merge");
      expect(await onlyPair(db, spaceId)).toEqual(active);
      const rows = await db
        .select()
        .from(rejectedTransfers)
        .where(eq(rejectedTransfers.spaceId, spaceId));
      expect(rows.map(({ aId, bId }) => [aId, bId])).toEqual(
        samePeer ? [] : [[outflowId, peer].sort()],
      );
      expect(await budgetRows(db, spaceId, { transactionIds: [from, outflowId] })).toMatchObject([
        { id: outflowId, transferId: active.id },
      ]);
      await db.execute(sql`set constraints all immediate`);
    });
  },
);

test("Merge a linked leg into a row that refused its counterpart", async () => {
  await rollback.withRolledBack(async (db) => {
    const legs = await pairFixture(db);
    const { spaceId, source, outflowId, inflowId } = legs;
    const to = await insertInBase(db, source);
    await linkPair(db, spaceId, { outflowId: to, inflowId });
    const refused = await onlyPair(db, spaceId);
    await reject(db, spaceId, { transferId: refused.id }, hooks);
    await linkPair(db, spaceId, legs);
    await moveCanonical(db, spaceId, outflowId, to, "merge");
    expect(await onlyPair(db, spaceId)).toMatchObject({ outflowTxnId: to, inflowTxnId: inflowId });
    expect(
      await db.select().from(rejectedTransfers).where(eq(rejectedTransfers.spaceId, spaceId)),
    ).toEqual([]);
    await db.execute(sql`set constraints all immediate`);
  });
});

const staleChanges = [
  "removed fee",
  "invalid fee",
  "claimed fee",
  "locked kind on restore",
  "changed suggestion",
  "locked kind on unlink",
  "held leg on unlink",
] as const;

async function staleTransfer(db: Db, spaceId: string, change: (typeof staleChanges)[number]) {
  const legs = await pairFixture(db, spaceId);
  const { outflowId, inflowId, source } = legs;
  if (change === "changed suggestion") {
    const [aId, bId] = orderedIds(outflowId, inflowId);
    const suggestionId = crypto.randomUUID();
    await db.insert(transferSuggestions).values({
      id: suggestionId,
      spaceId,
      aId,
      bId,
      kind: "transfer",
      status: "open",
      score: "0.8000",
    });
    const event = await reject(db, spaceId, { suggestionId }, hooks);
    await db
      .update(transferSuggestions)
      .set({ status: "accepted" })
      .where(eq(transferSuggestions.id, suggestionId));
    return event;
  }
  const lockKind = () =>
    db
      .update(transactions)
      .set({ lockedFields: ["kind"] })
      .where(eq(transactions.id, inflowId));
  if (change === "locked kind on unlink" || change === "held leg on unlink") {
    const event = await linkPair(db, spaceId, legs);
    if (change === "held leg on unlink")
      await db
        .update(transactions)
        .set({ splitsStale: true })
        .where(eq(transactions.id, outflowId));
    else await lockKind();
    return event;
  }
  const fee = await insertInBase(db, source, {
    amountMinor: -30,
    method: "fee",
    flowType: "fees_interest",
    providerTxnId: crypto.randomUUID(),
  });
  await linkPair(db, spaceId, { ...legs, feeTxnIds: [fee] });
  const pair = await onlyPair(db, spaceId);
  const event = await unlink(db, spaceId, pair.id, hooks);
  switch (change) {
    case "locked kind on restore":
      await lockKind();
      break;
    case "removed fee":
      await db
        .update(transactions)
        .set({ removedAt: "2026-10-31T00:00:00Z" })
        .where(eq(transactions.id, fee));
      break;
    case "invalid fee":
      await db.update(transactions).set({ manual: true }).where(eq(transactions.id, fee));
      break;
    case "claimed fee":
      await linkPair(db, spaceId, { ...(await pairFixture(db, spaceId)), feeTxnIds: [fee] });
      break;
    default: {
      const neverChange: never = change;
      throw new Error(neverChange);
    }
  }
  return event;
}

test.each(staleChanges)(
  "Transfer Undo returns 409 for %s",
  async (change) => {
    const doors = await openFourDoors(api);
    const owner = await doors.mintPerson("transfer-undo", {
      homeCountry: "DE",
      baseCurrency: "EUR",
    });
    try {
      const { spaceId } = owner;
      const id = await stores.owner.transaction(async (db) => {
        const event = await staleTransfer(db, spaceId, change);
        const [activity] = await emit(
          db,
          {
            actorKind: "user",
            actorId: owner.user.id,
            spaceId,
            door: "rest",
            correlationId: crypto.randomUUID(),
          },
          [event],
        );
        if (!activity?.activityId) throw new Error("Missing Transfer Activity");
        return activity.activityId;
      });
      const result = await doors.confirmed("rest", {
        procedure: "activities.undo",
        input: { id },
        bearer: owner.jwt,
        requestId: crypto.randomUUID(),
      });
      expect(result).toMatchObject({
        status: 409,
        refusal: { code: "CONFLICT", reason: "undo_stale" },
      });
    } finally {
      await owner.user.drop();
      await doors.close();
    }
  },
  20000,
);

test("Transfer Undo restores a pair with an available Provider fee", async () => {
  await rollback.withRolledBack(async (db) => {
    const legs = await pairFixture(db);
    const { spaceId, source } = legs;
    const fee = await insertInBase(db, source, {
      amountMinor: -30,
      method: "fee",
      flowType: "fees_interest",
      providerTxnId: crypto.randomUUID(),
    });
    await linkPair(db, spaceId, { ...legs, feeTxnIds: [fee] });
    const pair = await onlyPair(db, spaceId);
    const change = TRANSFER_UNDO.parse(await unlink(db, spaceId, pair.id, hooks));
    const checked = await checkTransferUndo(db, spaceId, change);
    if (!checked.ok) throw new Error(checked.refusal.reason);
    await undoTransfer(db, spaceId, change, hooks, checked.prepared);
    expect((await onlyPair(db, spaceId)).feeTxnIds).toEqual([fee]);
    await db.execute(sql`set constraints all immediate`);
  });
});

test("Cash reports retain the Cash node for a prior card ATM withdrawal", async () => {
  await rollback.withRolledBack(async (db) => {
    const { spaceId } = await mintSpace(db, "EUR");
    const { account } = await createAccount(db, spaceId, {
      name: "Card",
      kind: "credit_card",
      classification: "liability",
      currency: "EUR",
    });
    const card = { spaceId, accountId: account.id, currency: account.currency };
    const id = await insertInBase(db, card, { bookedDate: "2026-10-29", method: "card_atm" });
    await detectTransfers(db, spaceId, { transactionId: id });
    const outflowId = await insertInBase(db, {
      ...card,
      accountId: await mintAccount(db, spaceId, "EUR"),
    });
    const inflowId = await insertInBase(db, card, { amountMinor: 1000 });
    await linkPair(db, spaceId, { outflowId, inflowId });
    const report = await reportRows(db, spaceId, { ...period, basis: "cash" });
    if (report.state !== "ready" && report.state !== "partial") throw new Error("Missing report");
    expect(report.data.transfers).toMatchObject([{ kind: "cc_payment" }]);
    expect(report.data.rows.find((row) => row.id === id)).toMatchObject({
      inPeriod: false,
      sankeyNode: "cash_unallocated",
    });
    expect(report.data.coverage.countedRows).toBe(2);
  });
});

test.each(["source", "destination", "merge"])(
  "Uppercase UUIDs keep the refusal in database order on %s",
  async (input) => {
    await rollback.withRolledBack(async (db) => {
      const { spaceId } = await mintSpace(db, "EUR");
      const account = {
        spaceId,
        accountId: await mintAccount(db, spaceId, "EUR"),
        currency: "EUR",
      };
      const from = await insertInBase(db, account, { id: "c0000000-0000-4000-8000-000000000001" });
      const to = await insertInBase(db, account, { id: "b0000000-0000-4000-8000-000000000002" });
      const peer = await insertInBase(
        db,
        { ...account, accountId: await mintAccount(db, spaceId, "EUR") },
        {
          id: "a0000000-0000-4000-8000-000000000003",
          amountMinor: 1000,
        },
      );
      await db.insert(rejectedTransfers).values({ spaceId, aId: peer, bId: from });
      if (input === "merge")
        await moveCanonical(db, spaceId, from.toUpperCase(), to.toUpperCase(), "merge");
      else
        await moveRejections(
          db,
          spaceId,
          input === "source" ? from.toUpperCase() : from,
          input === "destination" ? to.toUpperCase() : to,
        );
      expect(
        await db.select().from(rejectedTransfers).where(eq(rejectedTransfers.spaceId, spaceId)),
      ).toMatchObject([{ aId: peer, bId: to }]);
    });
  },
);

test.each(["outflow", "inflow", "both", "wrong day"])(
  "Provider fee discovery on %s",
  async (side) => {
    await rollback.withRolledBack(async (db) => {
      const { spaceId } = await mintSpace(db, "EUR");
      const source = { spaceId, accountId: await mintAccount(db, spaceId, "EUR"), currency: "EUR" };
      const target = { ...source, accountId: await mintAccount(db, spaceId, "EUR") };
      const bookedDate = "2026-11-01";
      const outflowId = await insertInBase(db, source, { method: "transfer", amountMinor: -1200 });
      const inflowId = await insertInBase(db, target, { bookedDate, amountMinor: 1000 });
      const addFee = (account: typeof source, day: string) =>
        insertInBase(db, account, {
          amountMinor: -200,
          bookedDate: day,
          method: "fee",
          flowType: "fees_interest",
          providerTxnId: crypto.randomUUID(),
        });
      const fee =
        side === "outflow"
          ? await addFee(source, date)
          : await addFee(target, side === "wrong day" ? date : bookedDate);
      if (side === "both") await addFee(source, date);
      const result = await detectTransfers(db, spaceId, { transactionId: inflowId });
      if (side === "both" || side === "wrong day") {
        expect(result.events.map((event) => event.event)).toEqual(
          side === "both" ? ["transfer.suggested"] : [],
        );
        expect(await transferPairs(db, spaceId)).toEqual([]);
      } else {
        expect(await onlyPair(db, spaceId)).toMatchObject({
          outflowTxnId: outflowId,
          inflowTxnId: inflowId,
          feeTxnIds: [fee],
          evidence: { fee_explained: true },
        });
        expect((await detectTransfers(db, spaceId, { transactionId: outflowId })).events).toEqual(
          [],
        );
      }
      await db.execute(sql`set constraints all immediate`);
    });
  },
);

test("Provider fee discovery uses the incoming reference and the outflow FX date", async () => {
  await rollback.withRolledBack(async (db) => {
    const { spaceId } = await mintSpace(db, "GBP");
    await db.execute(sql`insert into public.fx_rates(date,base,quote,rate,provider)
      values(${date},'EUR','GBP',0.8800000000,'ecb') on conflict (date,base,quote) do update set rate=excluded.rate`);
    const outflowId = await insertRow(db, {
      spaceId,
      accountId: await mintAccount(db, spaceId, "GBP"),
      currency: "GBP",
      amountMinor: -9000,
      originalCurrency: "GBP",
      originalAmountMinor: -9000,
      method: "transfer",
    });
    const target = {
      spaceId,
      accountId: await mintAccount(db, spaceId, "EUR"),
      currency: "EUR",
      bookedDate: "2026-11-01",
      providerBankRef: "incoming",
    };
    await insertRow(db, {
      ...target,
      amountMinor: 10000,
      originalCurrency: "EUR",
      originalAmountMinor: 10000,
    });
    const charge = {
      ...target,
      amountMinor: -100,
      method: "fee",
      flowType: "fees_interest",
    } as const;
    const fee = await insertRow(db, { ...charge, providerTxnId: "fee" });
    await insertRow(db, { ...charge, providerTxnId: "other", providerBankRef: "unrelated" });
    await detectTransfers(db, spaceId, { transactionId: outflowId });
    expect(await onlyPair(db, spaceId)).toMatchObject({
      feeTxnIds: [fee],
      fxSpreadMinor: 112,
      fxRateDate: date,
    });
    await db.execute(sql`set constraints all immediate`);
  });
});
