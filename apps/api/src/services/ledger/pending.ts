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
import { pairKey } from "@sumdoor/ledger/candidates";
import { fingerprint } from "@sumdoor/ledger/fingerprint";
import { assignPendingLinks, pendingTie, planSupersession } from "@sumdoor/matching";
import type { NoticeSource } from "@sumdoor/notifications/policy";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";

import type { DomainEvent } from "../emission";
import { categoriesByIds } from "../enrichment/read-contracts";
import type { ExplicitJobContext } from "../jobs/context";
import { applyCanonicalEdits, canonicalEdits, lockState, mergeRow } from "./duplicate-merge";
import { duplicateNotices, duplicateRules } from "./duplicates";
import { previewSnapshot } from "./fx";
import { classifyTransactions, derivedFlow, refreshPurchaseCredits } from "./refunds";
import { balanceSnapshot } from "./snapshot-trigger";
import { isProviderFee } from "./transfers";
import { withLedgerWrite } from "./write-contracts";

type Input = {
  spaceId: string;
  accountId: string;
  provider: "saltedge" | "plaid";
  source: NoticeSource;
} & ({ kind: "link" } | { kind: "modify"; providerTxnId: string; amountMinor: number });

type Batch = NonNullable<Awaited<ReturnType<typeof lockState>>>;

type Result = {
  moved: string[];
  missingRateIds: string[];
  review: (
    | { transactionId: string; reason: "tie" | "splits_stale" }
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
        eq(t.splitsStale, false),
        input.kind === "modify"
          ? and(
              eq(t.providerTxnId, input.providerTxnId),
              input.provider === "plaid"
                ? inArray(t.status, ["pending", "posted"])
                : eq(t.status, "posted"),
            )
          : or(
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
  const reason = "splits_stale";
  result.review.push({ transactionId, reason });
  const notice: DomainEvent = {
    event: "transaction.needs_review",
    keyParts: [transactionId, reason],
    payload: { transactionId, reason },
    noticeSource: input.source,
  };
  const credits = await refreshPurchaseCredits(db, input.spaceId, [transactionId], locked);
  return [...update.events, ...credits, notice];
}

async function modifyAmount(
  db: Db,
  input: Extract<Input, { kind: "modify" }>,
  { state, locked }: Batch,
  result: Result,
) {
  const [row] = state.rows;
  if (
    !row ||
    row.amountMinor === input.amountMinor ||
    row.splitsStale ||
    row.removedAt ||
    row.supersededById ||
    row.mergedIntoId ||
    row.synthetic ||
    row.manual ||
    row.importBatchId ||
    row.accountId !== input.accountId ||
    row.providerTxnId !== input.providerTxnId ||
    (row.status !== "posted" && !(row.status === "pending" && input.provider === "plaid"))
  )
    return [];
  const { columnsToWrite } = planTransactionUpdateColumns(
    row.lockedFields,
    ["amount_minor"],
    "system",
  );
  if (!columnsToWrite.length) return [];
  if (state.splits.length || state.pairs.length)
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

export async function applyPending(ctx: ExplicitJobContext, input: Input) {
  const { spaceId, accountId } = input;
  const result: Result = { moved: [], missingRateIds: [], review: [] };
  const snapshot = await ctx.withTransaction(async (db, record) => {
    await holdSpaceBaseCurrency(db, spaceId);
    if (!(await lockAccount(db, spaceId, accountId))) throw new Error("Account unavailable");
    const ids = await candidateIds(db, input);
    if (!ids.length) return null;
    const batch = await lockState(
      db,
      spaceId,
      ids,
      input.kind === "modify" ? { nextAmountMinor: input.amountMinor } : {},
    );
    if (!batch) throw new Error("Transaction unavailable");
    const events =
      input.kind === "modify"
        ? await modifyAmount(db, input, batch, result)
        : await linkRows(db, input, batch, result);
    if (!events.length) return null;
    record(
      spaceId,
      events.map((event) => ({ ...event, undo: null })),
    );
    return events.some((event) => event.event !== "duplicate.found")
      ? balanceSnapshot(db, spaceId)
      : null;
  });
  if (snapshot)
    await ctx.triggerTask("ledger.snapshot_balances", snapshot, {
      idempotencyKey: snapshotKey(spaceId, ctx.correlationId),
    });
  return result;
}
