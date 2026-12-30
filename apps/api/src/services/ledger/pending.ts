import { lockAccount } from "@sumdoor/db/queries/accounts";
import type { Db } from "@sumdoor/db/queries/db";
import { mergeState, storeProposals } from "@sumdoor/db/queries/duplicates";
import { joinTransactionUpdatedEvents } from "@sumdoor/db/queries/events";
import { holdSpaceBaseCurrency } from "@sumdoor/db/queries/space_base_currency";
import {
  planTransactionUpdateColumns,
  updateTransactions,
  visibleTransactionsWhere,
} from "@sumdoor/db/queries/transactions";
import { transactions as t } from "@sumdoor/db/schema";
import { snapshotKey } from "@sumdoor/ledger/balances";
import { calendarDay, pairKey } from "@sumdoor/ledger/candidates";
import { fingerprint } from "@sumdoor/ledger/fingerprint";
import { assignPendingLinks, pendingTie, planSupersession } from "@sumdoor/matching";
import type { NoticeSource } from "@sumdoor/notifications/policy";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";

import type { DomainEvent } from "../emission";
import { categoriesByIds } from "../enrichment/read-contracts";
import type { ExplicitJobContext } from "../jobs/context";
import { applyCanonicalEdits, canonicalEdits, lockState, mergeRow } from "./duplicate-merge";
import { duplicateNotices, duplicateRules } from "./duplicates";
import { previewSnapshot } from "./fx";
import { classifyTransactions, derivedFlow, refreshPurchaseCredits } from "./refunds";
import { balanceSnapshot } from "./snapshot-trigger";
import { isProviderFee, setTransferFees, unlink } from "./transfers";
import { canonicalRow, providerChainIds } from "./upsert";
import { withLedgerWrite } from "./write-contracts";

type Input = {
  spaceId: string;
  accountId: string;
  provider: "saltedge" | "plaid";
  source: NoticeSource;
} & (
  | { kind: "link" }
  | { kind: "reset"; provider: "saltedge"; asOf: string; currentPendingIds: readonly string[] }
  | { kind: "modify"; providerTxnId: string; amountMinor: number }
  | { kind: "remove"; providerTxnId: string; removedAt: string }
);

type Batch = NonNullable<Awaited<ReturnType<typeof lockState>>>;

type Result = {
  moved: string[];
  missingRateIds: string[];
  review: (
    | { transactionId: string; reason: "tie" | "splits_stale" | "pending_expired" }
    | {
        transactionId: string;
        pendingId: string;
        reason: "opposite_sign" | "incompatible_links" | "invalid_pair";
      }
  )[];
};

async function candidateIds(db: Db, input: Input) {
  const { spaceId, accountId } = input;
  const rows = await db
    .select({ id: t.id })
    .from(t)
    .where(
      and(
        eq(t.spaceId, spaceId),
        eq(t.accountId, accountId),
        visibleTransactionsWhere(),
        eq(t.synthetic, false),
        eq(t.manual, false),
        isNull(t.importBatchId),
        input.kind === "reset" ? undefined : eq(t.splitsStale, false),
        or(
          eq(t.status, "pending"),
          and(
            eq(t.status, "posted"),
            sql`exists (
          select from public.transactions p
          where p.space_id = ${t.spaceId} and p.account_id = ${t.accountId}
          and p.status = 'pending' and p.superseded_by_id is null
          and p.merged_into_id is null and p.removed_at is null
          and (p.provider_txn_id = ${t.pendingProviderId}
            or abs(p.effective_date - ${t.effectiveDate}) <= ${duplicateRules.windowDays})
      )`,
          ),
        ),
      ),
    );
  return rows.map(({ id }) => id);
}

function reviewNotice(
  input: Input,
  result: Result,
  transactionId: string,
  reason: "splits_stale" | "pending_expired",
): DomainEvent {
  result.review.push({ transactionId, reason });
  return {
    event: "transaction.needs_review",
    keyParts: [transactionId, reason],
    payload: { transactionId, reason },
    noticeSource: input.source,
  };
}

const PENDING_WINDOW_DAYS = 7;

async function currentPendingSet(db: Db, input: Extract<Input, { kind: "reset" }>) {
  const ids = new Set(
    z
      .array(z.guid())
      .parse(input.currentPendingIds)
      .map((id) => id.toLowerCase()),
  );
  if (!ids.size) return ids;
  const rows = await db
    .select({ id: t.id })
    .from(t)
    .where(
      and(
        eq(t.spaceId, input.spaceId),
        eq(t.accountId, input.accountId),
        inArray(t.id, [...ids]),
        visibleTransactionsWhere(),
        eq(t.status, "pending"),
        eq(t.synthetic, false),
        eq(t.manual, false),
        isNull(t.importBatchId),
      ),
    );
  if (rows.length !== ids.size) throw new Error("Pending set unavailable");
  return ids;
}

async function detachRemovedTransactions(
  db: Db,
  spaceId: string,
  pairs: Batch["state"]["pairs"],
  ids: ReadonlySet<string>,
) {
  const events: DomainEvent[] = [];
  for (const pair of pairs) {
    if (ids.has(pair.outflowTxnId) || ids.has(pair.inflowTxnId)) {
      const event = await unlink(db, spaceId, pair.id, {
        requestId: pair.id,
        triggerAfterCommit: (task) => {
          if (task !== "ledger.snapshot_balances") throw new Error("Unexpected Transfer task");
        },
      });
      events.push(event);
    } else {
      const fees = pair.feeTxnIds.filter((id) => !ids.has(id));
      if (fees.length !== pair.feeTxnIds.length) await setTransferFees(db, spaceId, pair.id, fees);
    }
  }
  return events;
}

async function resetPending(
  db: Db,
  input: Extract<Input, { kind: "reset" }>,
  batch: Batch,
  result: Result,
) {
  const { spaceId } = input;
  const { asOf } = input;
  const current = await currentPendingSet(db, input);
  const carried = await linkRows(db, input, batch, result);
  const { rows, tags, documents, splits, pairs } = result.moved.length
    ? await mergeState(
        db,
        spaceId,
        batch.state.rows.map((row) => row.id),
      )
    : batch.state;
  const expired = rows.filter(
    (row) =>
      row.status === "pending" &&
      !row.removedAt &&
      !row.mergedIntoId &&
      !row.supersededById &&
      !current.has(row.id) &&
      calendarDay(asOf) - calendarDay(row.effectiveDate) > PENDING_WINDOW_DAYS,
  );
  const [first, ...rest] = expired.map((row) => row.id);
  if (!first) return carried;
  const ids: [string, ...string[]] = [first, ...rest];
  const removed = new Set(ids);
  const detached = await detachRemovedTransactions(db, spaceId, pairs, removed);
  const update = await updateTransactions(db, spaceId, {
    ids,
    actor: "system",
    patch: { status: "excluded", removedAt: asOf + "T00:00:00.000Z" },
  });
  if (!update.ok || update.items.some((item) => item.skippedLockedFields.length))
    throw new Error("Pending expiry unavailable");
  const linked = new Set([...tags, ...documents, ...splits].map((part) => part.transactionId));
  const fees = new Set(pairs.flatMap((pair) => pair.feeTxnIds));
  const notices = expired
    .filter(
      (row) =>
        row.lockedFields.length ||
        row.notes !== null ||
        row.transferId ||
        fees.has(row.id) ||
        row.recurringSeriesId ||
        row.flowTypeOverride ||
        row.merchantSource === "user" ||
        linked.has(row.id),
    )
    .map((row) => reviewNotice(input, result, row.id, "pending_expired"));
  const credits = await refreshPurchaseCredits(db, spaceId, ids, batch.locked, expired);
  return [...carried, ...detached, ...update.events, ...notices, ...credits];
}

async function markStale(
  db: Db,
  input: Input,
  transactionId: string,
  result: Result,
  locked: Batch["locked"],
) {
  const update = await updateTransactions(db, input.spaceId, {
    ids: [transactionId],
    actor: "system",
    patch: { splitsStale: true },
  });
  if (!update.ok || !update.events.length) throw new Error("Cannot flag a changed Transaction");
  const notice = reviewNotice(input, result, transactionId, "splits_stale");
  const credits = await refreshPurchaseCredits(db, input.spaceId, [transactionId], locked);
  return [...update.events, ...credits, notice];
}

async function applyChange(
  db: Db,
  input: Extract<Input, { providerTxnId: string }>,
  { state, locked }: Batch,
  result: Result,
) {
  const row = canonicalRow(state.rows, input);
  if (!row) return [];
  if (input.kind === "remove") {
    if (
      !planTransactionUpdateColumns(row.lockedFields, ["removed_at"], "system").columnsToWrite
        .length
    )
      return [];
    const detached = await detachRemovedTransactions(
      db,
      input.spaceId,
      state.pairs,
      new Set([row.id]),
    );
    const update = await updateTransactions(db, input.spaceId, {
      ids: [row.id],
      actor: "system",
      patch: { removedAt: input.removedAt },
    });
    if (!update.ok || !update.events.length) throw new Error("Transaction unavailable");
    const credits = await refreshPurchaseCredits(db, input.spaceId, [row.id], locked, [row]);
    return [...detached, ...update.events, ...credits];
  }
  if (
    row.amountMinor === input.amountMinor ||
    row.splitsStale ||
    (row.status !== "posted" && !(row.status === "pending" && input.provider === "plaid"))
  )
    return [];
  const { columnsToWrite } = planTransactionUpdateColumns(
    row.lockedFields,
    ["amount_minor"],
    "system",
  );
  if (!columnsToWrite.length) return [];
  if (
    state.splits.some((split) => split.transactionId === row.id) ||
    state.pairs.some(
      (pair) =>
        pair.inflowTxnId === row.id ||
        pair.outflowTxnId === row.id ||
        pair.feeTxnIds.includes(row.id),
    )
  )
    return markStale(db, input, row.id, result, locked);
  const candidate = { ...row, amountMinor: input.amountMinor };
  const fx = await previewSnapshot(db, input.spaceId, candidate);
  if (fx?.baseAmountMinor === null) {
    result.missingRateIds.push(row.id);
    return [];
  }
  const update = await updateTransactions(db, input.spaceId, {
    ids: [row.id],
    actor: "system",
    patch: fx ? { amountMinor: input.amountMinor, ...fx } : { amountMinor: input.amountMinor },
    fingerprint: fingerprint({ ...candidate, description: row.rawDescription }),
  });
  if (!update.ok) throw new Error("Transaction unavailable");
  const classified = await classifyTransactions(db, input.spaceId, [row.id], { locked });
  const credits = await refreshPurchaseCredits(db, input.spaceId, [row.id], locked, [row]);
  return joinTransactionUpdatedEvents([...update.events, ...classified, ...credits]);
}

async function compatibleFee(db: Db, spaceId: string, projected: typeof t.$inferSelect) {
  if (!isProviderFee(projected)) return false;
  if (projected.lockedFields.includes("flow_type")) return true;
  const [category] = projected.categoryId
    ? await categoriesByIds(db, spaceId, [projected.categoryId])
    : [];
  return derivedFlow(projected, category?.flowTypeDefault ?? null) === "fees_interest";
}

async function linkRows(db: Db, input: Input, batch: Batch, result: Result) {
  const { spaceId, accountId, provider } = input;
  const ids = batch.state.rows.map((row) => row.id);
  const predecessors = await db
    .select({ to: t.supersededById })
    .from(t)
    .where(and(eq(t.spaceId, spaceId), inArray(t.supersededById, ids)));
  const claimed = new Set(predecessors.map(({ to }) => to));
  const candidates = batch.state.rows
    .filter(
      (row) =>
        row.accountId === accountId &&
        !row.manual &&
        !row.importBatchId &&
        !row.splitsStale &&
        !claimed.has(row.id) &&
        (row.providerTxnId ||
          (provider === "saltedge" && (row.status === "pending" || row.providerBankRef))),
    )
    .map((row) => ({
      ...row,
      provider,
      bankRefSupported: provider === "saltedge" && row.providerBankRef !== null,
      description: row.rawDescription,
    }));
  const dismissed = new Set(
    batch.state.decisions
      .filter((decision) => decision.status === "dismissed")
      .map(({ aId, bId }) => pairKey(aId, bId)),
  );
  const { links, review } = assignPendingLinks(candidates, duplicateRules, dismissed);
  const events: DomainEvent[] = [];
  const ties = review.filter((row) => row.reason === "tie");
  if (ties.length) {
    const byId = new Map(candidates.map((row) => [row.id, row]));
    const proposals = ties.map(({ pendingId, postedId }) => {
      const pending = byId.get(pendingId);
      const posted = byId.get(postedId);
      if (!pending || !posted) throw new Error("Transaction unavailable");
      return pendingTie(pending, posted);
    });
    const inserted = await withLedgerWrite(db, spaceId, (write) =>
      storeProposals(write, spaceId, proposals),
    );
    const [first] = inserted;
    if (first) events.push(...duplicateNotices(inserted, first.id, input.source));
    for (const transactionId of new Set(proposals.flatMap(({ aId, bId }) => [aId, bId])))
      result.review.push({ transactionId, reason: "tie" });
  }
  for (const row of review) {
    if (row.reason === "opposite_sign")
      result.review.push({
        transactionId: row.postedId,
        pendingId: row.pendingId,
        reason: row.reason,
      });
  }
  const changed = review.filter((row) => row.reason === "amount_changed");
  for (const { pendingId, postedId } of [...links, ...changed]) {
    const state = await mergeState(db, spaceId, [pendingId, postedId]);
    const pending = state.rows.find((row) => row.id === pendingId);
    const posted = state.rows.find((row) => row.id === postedId);
    if (!pending || !posted) throw new Error("Transaction unavailable");
    const plan = planSupersession(mergeRow(state, pending), mergeRow(state, posted));
    if (plan.kind === "refusal") {
      result.review.push({ pendingId, transactionId: postedId, reason: plan.reason });
      continue;
    }
    const changes = canonicalEdits.parse(plan.survivingFields);
    const projected = { ...posted, ...changes, effectiveDate: plan.effectiveDate };
    if (plan.survivingFields.feeOf && !(await compatibleFee(db, spaceId, projected))) {
      result.review.push({ pendingId, transactionId: postedId, reason: "incompatible_links" });
      continue;
    }
    const fx = await previewSnapshot(db, spaceId, projected);
    if (fx?.baseAmountMinor === null) {
      result.missingRateIds.push(postedId);
      continue;
    }
    const refreshed = { ...plan, survivingFields: { ...plan.survivingFields, ...fx } };
    events.push(
      await applyCanonicalEdits(db, spaceId, state, refreshed, batch.locked, "supersession"),
    );
    if (plan.splitsStale)
      events.push(...(await markStale(db, input, postedId, result, batch.locked)));
    result.moved.push(postedId);
  }
  return events;
}

function applyBatch(db: Db, input: Input, batch: Batch, result: Result) {
  switch (input.kind) {
    case "link":
      return linkRows(db, input, batch, result);
    case "reset":
      return resetPending(db, input, batch, result);
    case "modify":
    case "remove":
      return applyChange(db, input, batch, result);
    default: {
      const unhandled: never = input;
      return unhandled;
    }
  }
}

async function lockProviderChain(
  db: Db,
  input: Extract<Input, { providerTxnId: string }>,
  initial: string[],
) {
  const ids = new Set(initial);
  const options = input.kind === "modify" ? { nextAmountMinor: input.amountMinor } : {};
  const expanded = new Error("Canonical chain expanded");
  for (;;) {
    try {
      return await db.transaction(async (write) => {
        const batch = await lockState(write, input.spaceId, [...ids].sort(), options);
        if (!batch) throw new Error("Transaction unavailable");
        const incomplete = batch.state.rows.some((row) => {
          const next = row.mergedIntoId ?? row.supersededById;
          return next !== null && !ids.has(next);
        });
        if (!incomplete) return batch;
        const previousSize = ids.size;
        for (const id of await providerChainIds(write, input)) ids.add(id);
        if (ids.size === previousSize) throw new Error("Canonical target unavailable");
        throw expanded;
      });
    } catch (error) {
      if (error !== expanded) throw error;
    }
  }
}

export async function replayPending(db: Db, input: Input) {
  if (input.kind === "reset") z.iso.date().parse(input.asOf);
  if (input.kind === "remove") z.iso.datetime({ offset: true }).parse(input.removedAt);
  const { spaceId, accountId } = input;
  const result: Result = { moved: [], missingRateIds: [], review: [] };
  await holdSpaceBaseCurrency(db, spaceId);
  const strength = "providerTxnId" in input ? "no key update" : "update";
  if (!(await lockAccount(db, spaceId, accountId, strength)))
    throw new Error("Account unavailable");
  const ids =
    "providerTxnId" in input ? await providerChainIds(db, input) : await candidateIds(db, input);
  if (!ids.length) {
    if (input.kind === "reset") await currentPendingSet(db, input);
    return { result, events: [] };
  }
  const batch =
    "providerTxnId" in input
      ? await lockProviderChain(db, input, ids)
      : await lockState(db, spaceId, ids);
  if (!batch) throw new Error("Transaction unavailable");
  const events = await applyBatch(db, input, batch, result);
  return { result, events: events.map((event) => ({ ...event, undo: null })) };
}

export async function applyPending(ctx: ExplicitJobContext, input: Input) {
  const { spaceId } = input;
  const { snapshot, result } = await ctx.withTransaction(async (db, record) => {
    const { result, events } = await replayPending(db, input);
    if (events.length) record(spaceId, events);
    const snapshot = events.some((event) => event.event !== "duplicate.found")
      ? await balanceSnapshot(db, spaceId)
      : null;
    return { result, snapshot };
  });
  if (snapshot)
    await ctx.triggerTask("ledger.snapshot_balances", snapshot, {
      idempotencyKey: snapshotKey(spaceId, ctx.correlationId),
    });
  return result;
}
