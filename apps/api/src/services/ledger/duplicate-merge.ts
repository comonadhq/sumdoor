import { isDeepStrictEqual } from "node:util";

import { getAccountById } from "@sumdoor/db/queries/accounts";
import type { Db } from "@sumdoor/db/queries/db";
import {
  candidateById,
  linkedTransfers,
  type MergeState,
  mergeState,
} from "@sumdoor/db/queries/duplicates";
import type { DomainEvent } from "@sumdoor/db/queries/events";
import { holdSpaceBaseCurrency } from "@sumdoor/db/queries/space_base_currency";
import {
  duplicateCandidates as d,
  rejectedTransfers,
  transactions as t,
  transactionSplits,
  transactionTags,
  transfers,
  transferSuggestions,
} from "@sumdoor/db/schema";
import {
  FLOW_TYPES,
  TRANSACTION_COUNTRY_SOURCES,
  TRANSACTION_KINDS,
  TRANSACTION_MERCHANT_SOURCES,
} from "@sumdoor/db/vocabularies";
import { orderedIds } from "@sumdoor/ledger/candidates";
import { mergeConflicts, mergeFields, type MergeRow, planMerge } from "@sumdoor/matching";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import { databaseRefusalOf } from "../../api/sqlstate";
import { categoriesByIds } from "../enrichment/read-contracts";
import { CREATION_DIGEST, creationDigest } from "../notifications/events";
import { confirmedMemberships } from "../recurring/read-contracts";
import { UNDO_STALE } from "./accounts";
import { derivedFlow, refundKind } from "./classification";
import { previewSnapshot } from "./fx";
import {
  creditsAfter,
  historyFor,
  lockPurchaseCredits,
  purchaseInputs,
  type RefundLocks,
  requireLocked,
  withRefundRefusal,
} from "./refund-history";
import { classifyTransactions, refreshPurchaseCredits } from "./refunds";
import { triggerSnapshot, type WriteHooks } from "./snapshot-trigger";
import { canonicalMove, isProviderFee, moveCanonical, refreshOutflowRate } from "./transfers";
import { moveLedgerAttachments, withLedgerWrite } from "./write-contracts";

const missing = { ok: false, refusal: { code: "FORBIDDEN" } } as const;
const conflict = { ok: false, refusal: { code: "CONFLICT", reason: "stale_merge" } } as const;
const uuid = z.guid();
const text = z.string().nullable();
const integer = z.int().nullable();
const flow = z.enum(FLOW_TYPES).nullable();
const edits = z.object({
  authorizedDate: text,
  categoryId: uuid.nullable(),
  notes: text,
  flowTypeOverride: flow,
  displayName: text,
  counterpartyName: text,
  reconciledAt: text,
  kind: z.enum(TRANSACTION_KINDS),
  flowType: z.enum(FLOW_TYPES),
  lockedFields: z.array(z.string()),
  merchantId: uuid.nullable(),
  merchantSource: z.enum(TRANSACTION_MERCHANT_SOURCES).nullable(),
  merchantConfidence: integer,
  countryCode: text,
  countrySource: z.enum(TRANSACTION_COUNTRY_SOURCES).nullable(),
  countryConfidence: integer,
  baseCurrency: text,
  baseAmountMinor: integer,
  fxRate: text,
  fxRateDate: text,
  recurringSeriesId: uuid.nullable(),
});
const part = z.object({
  id: uuid,
  amountMinor: z.int(),
  currency: z.string(),
  categoryId: uuid.nullable(),
  flowType: flow,
  note: text,
});
const pair = { id: uuid, aId: uuid, bId: uuid };
const original = z.object({
  rows: z
    .array(
      edits.extend({
        id: uuid,
        transferId: uuid.nullable(),
        amountMinor: z.int(),
        currency: z.string(),
        effectiveDate: z.iso.date(),
      }),
    )
    .length(2),
  tags: z.array(z.object({ transactionId: uuid, tagId: uuid })),
  splits: z.array(part.extend({ transactionId: uuid })),
  pairs: z.array(
    z.object({
      id: uuid,
      outflowTxnId: uuid,
      inflowTxnId: uuid,
      feeTxnIds: z.array(uuid),
      fxRateDate: text,
      fxSpreadMinor: integer,
      fxSpreadCurrency: text,
    }),
  ),
  rejections: z.array(z.object({ ...pair, reason: text, at: z.string() })),
  decisions: z.array(z.object({ ...pair, status: z.enum(["open", "dismissed"]) })),
  suggestions: z.array(uuid),
  attachments: z.array(uuid),
});
const mergedEvidence = z.object({ canonicalId: uuid, loserId: uuid, before: original });
const ids = { candidateId: uuid, canonicalId: uuid, loserId: uuid };
export const MERGE_UNDO = z.object({
  payload: z.object(ids),
  undo: z.strictObject({ op: z.literal("unmerge"), afterDigest: CREATION_DIGEST }),
});
type Change = z.output<typeof MERGE_UNDO>;
type Input = { candidateId: string; choice: string };
type Candidate = MergeState["decisions"][number];
const legIds = (p: MergeState["pairs"][number]) => [p.outflowTxnId, p.inflowTxnId, ...p.feeTxnIds];
const transaction = (spaceId: string, id: string) => and(eq(t.spaceId, spaceId), eq(t.id, id));

async function lockPair(
  db: Db,
  spaceId: string,
  candidate: Candidate,
  previous: z.output<typeof original>["rows"] = [],
) {
  const ids = [candidate.aId, candidate.bId];
  await holdSpaceBaseCurrency(db, spaceId);
  const pairs = await linkedTransfers(db, spaceId, ids);
  const rows = await purchaseInputs(db, spaceId, ids);
  const booked = rows.flatMap((row) =>
    row.bookedDate && row.bookedDate !== row.effectiveDate
      ? [{ ...row, effectiveDate: row.bookedDate }]
      : [],
  );
  const sources = booked.length || previous.length ? [...rows, ...booked, ...previous] : [];
  const credits = await creditsAfter(db, spaceId, sources, "classify");
  const locked = await lockPurchaseCredits(db, spaceId, [
    ...ids,
    ...pairs.flatMap(legIds),
    ...credits.map((row) => row.id),
  ]);
  if (!ids.every((id) => locked.has(id))) return null;
  const state = await withLedgerWrite(db, spaceId, (write) =>
    mergeState(write, spaceId, ids, true),
  );
  requireLocked(
    locked,
    state.pairs.flatMap(legIds).map((id) => ({ id })),
  );
  const current = state.decisions.find((row) => row.id === candidate.id);
  if (
    !current ||
    current.status !== candidate.status ||
    current.aId !== candidate.aId ||
    current.bId !== candidate.bId
  )
    return null;
  return { state, locked, candidate: current };
}

function mergeRow(state: MergeState, row: MergeState["rows"][number]): MergeRow {
  const belongs = (entry: { transactionId: string }) => entry.transactionId === row.id;
  return {
    ...row,
    source: row.importBatchId
      ? "csv"
      : row.providerTxnId || row.providerBankRef
        ? "provider"
        : "manual",
    feeOf: state.pairs.find((pair) => pair.feeTxnIds.includes(row.id))?.id ?? null,
    tags: state.tags.filter(belongs).map((tag) => tag.tagId),
    attachments: state.documents.filter(belongs).map((file) => file.id),
    splits: state.splits.filter(belongs).map((value) => part.parse(value)),
  };
}

async function preview(
  db: Db,
  spaceId: string,
  state: MergeState,
  candidate: Candidate,
  choice: string,
) {
  const [a, b] = state.rows;
  if (!a || !b || candidate.status !== "open") return missing;
  const first = mergeRow(state, a);
  const second = mergeRow(state, b);
  const plan = planMerge(first, second, choice);
  if (plan.kind === "refusal") return conflict;
  const { canonicalId, loserId, loserValues } = plan;
  const keep = a.id === canonicalId ? a : b;
  const changes = edits.parse(plan.survivingFields);
  const account = await getAccountById(db, spaceId, keep.accountId);
  if (!account || keep.amountMinor === null) return missing;
  const effectiveDate = changes.authorizedDate ?? keep.bookedDate;
  if (!effectiveDate) return conflict;
  const projected = { ...keep, ...changes, effectiveDate };
  const history = await historyFor(db, spaceId, [projected]);
  const kind = changes.lockedFields.includes("kind")
    ? changes.kind
    : refundKind({
        accountClassification: account.classification,
        kind: changes.kind,
        amountMinor: keep.amountMinor,
        daysSinceMerchantOutflow: history(projected).days,
      });
  const selected = plan.survivingFields.splits.map((value) => part.parse(value));
  const categories = await categoriesByIds(
    db,
    spaceId,
    [changes, ...selected].flatMap((row) => row.categoryId ?? []),
  );
  const defaults = new Map(categories.map((row) => [row.id, row.flowTypeDefault]));
  const memberships = await confirmedMemberships(db, spaceId, [canonicalId, loserId]);
  const classify = (row: Pick<MergeRow, "categoryId" | "amountMinor">) =>
    derivedFlow(
      { ...projected, kind, amountMinor: row.amountMinor },
      defaults.get(row.categoryId ?? "") ?? null,
      memberships.get(canonicalId) ?? memberships.get(loserId),
    );
  const snapshot =
    kind === "refund" || keep.kind === "refund" || keep.effectiveDate !== effectiveDate
      ? await previewSnapshot(db, spaceId, { ...projected, kind })
      : undefined;
  const survivingFields = {
    ...plan.survivingFields,
    ...snapshot,
    kind,
    flowType: changes.lockedFields.includes("flow_type") ? changes.flowType : classify(projected),
    splits: selected.map((split) => ({ ...split, flowType: classify(split) })),
  };
  if (survivingFields.feeOf && !isProviderFee({ ...projected, flowType: survivingFields.flowType }))
    return conflict;
  const movedLinks = {
    attachments: loserValues.attachments,
    tags: loserValues.tags,
    transferId: loserValues.transferId,
    feeOf: loserValues.feeOf,
    seriesId: loserValues.recurringSeriesId,
    splits: loserValues.splits
      .filter((s) => survivingFields.splits.some((part) => part.id === s.id))
      .map((part) => part.id),
  };
  const result = {
    candidateId: candidate.id,
    canonicalId,
    loserId,
    tier: candidate.tier,
    movedLinks,
    survivingFields,
    loserValues,
    conflicts: mergeConflicts(
      mergeFields(keep === a ? first : second),
      loserValues,
      survivingFields,
    ),
  };
  return {
    ok: true,
    result: { ...result, effect: creationDigest({ state, result, choice }) },
  } as const;
}

export async function previewMerge(db: Db, spaceId: string, { candidateId, choice }: Input) {
  const candidate = await candidateById(db, spaceId, candidateId);
  if (candidate?.status !== "open") return missing;
  const state = await mergeState(db, spaceId, [candidate.aId, candidate.bId]);
  return preview(db, spaceId, state, candidate, choice);
}
type Preview = Extract<Awaited<ReturnType<typeof preview>>, { ok: true }>["result"];

async function decide(
  db: Db,
  spaceId: string,
  candidate: Candidate,
  status: Candidate["status"],
  evidence: unknown = candidate.evidence,
) {
  const [saved] = await db
    .update(d)
    .set({ status, evidence })
    .where(and(eq(d.spaceId, spaceId), eq(d.id, candidate.id), eq(d.status, candidate.status)))
    .returning({ id: d.id });
  if (!saved) throw new Error("Duplicate decision changed");
}

export const dismissDuplicate = withRefundRefusal(dismissCandidate);

async function dismissCandidate(db: Db, spaceId: string, candidateId: string) {
  const candidate = await candidateById(db, spaceId, candidateId);
  if (candidate?.status !== "open") return missing;
  const pair = await lockPair(db, spaceId, candidate);
  if (
    !pair ||
    pair.state.rows.some((row) => row.mergedIntoId || row.removedAt || row.supersededById)
  )
    return conflict;
  await withLedgerWrite(db, spaceId, (write) =>
    decide(write, spaceId, pair.candidate, "dismissed"),
  );
  const result = { candidateId, aId: candidate.aId, bId: candidate.bId };
  const event: DomainEvent = {
    event: "duplicate.dismissed",
    keyParts: [candidateId],
    payload: result,
    undo: null,
  };
  return { ok: true, result, events: [event] } as const;
}

async function followDismissals(
  db: Db,
  spaceId: string,
  decisions: Candidate[],
  { canonicalId, loserId }: Preview,
) {
  for (const row of decisions) {
    if (row.status !== "dismissed" || (row.aId !== loserId && row.bId !== loserId)) continue;
    const [aId, bId] = orderedIds(canonicalId, row.aId === loserId ? row.bId : row.aId);
    const existing = decisions.find((other) => other.aId === aId && other.bId === bId);
    if (existing) {
      if (existing.status === "open") await decide(db, spaceId, existing, "dismissed");
    } else {
      await db
        .update(d)
        .set({ aId, bId })
        .where(and(eq(d.spaceId, spaceId), eq(d.id, row.id), eq(d.status, "dismissed")));
    }
  }
}

async function applyPlan(
  db: Db,
  spaceId: string,
  state: MergeState,
  plan: Preview,
  locked: RefundLocks,
) {
  const { canonicalId, loserId, survivingFields, loserValues, movedLinks } = plan;
  const before = original.parse({
    ...state,
    decisions: state.decisions.filter((row) => row.status !== "merged"),
    suggestions: state.suggestions
      .filter(
        (row) =>
          row.status === "open" &&
          (loserValues.transferId !== null || row.aId === loserId || row.bId === loserId),
      )
      .map((row) => row.id),
    attachments: movedLinks.attachments,
  });
  await db.update(t).set(edits.parse(survivingFields)).where(transaction(spaceId, canonicalId));
  const outflow = state.pairs.find((pair) => pair.outflowTxnId === canonicalId);
  const kept = state.rows.find((row) => row.id === canonicalId);
  if (outflow && kept && kept.effectiveDate !== (survivingFields.authorizedDate ?? kept.bookedDate))
    await refreshOutflowRate(db, spaceId, outflow, locked);
  await db.update(t).set({ recurringSeriesId: null }).where(transaction(spaceId, loserId));
  if (loserValues.tags.length) {
    await db
      .insert(transactionTags)
      .values(loserValues.tags.map((tagId) => ({ spaceId, transactionId: canonicalId, tagId })))
      .onConflictDoNothing();
    await db
      .delete(transactionTags)
      .where(and(eq(transactionTags.spaceId, spaceId), eq(transactionTags.transactionId, loserId)));
  }
  if (movedLinks.splits.length) {
    const source = and(
      eq(transactionSplits.spaceId, spaceId),
      eq(transactionSplits.transactionId, loserId),
    );
    await db.update(transactionSplits).set({ transactionId: canonicalId }).where(source);
  }
  const moved = await moveCanonical(
    db,
    spaceId,
    loserId,
    canonicalId,
    "merge",
    locked,
    moveLedgerAttachments,
  );
  const prior = state.rows.filter(
    (row) =>
      row.id === canonicalId &&
      (row.merchantId !== survivingFields.merchantId ||
        row.authorizedDate !== survivingFields.authorizedDate),
  );
  const credits = await creditsAfter(db, spaceId, prior, "classify");
  if (credits.length)
    await classifyTransactions(
      db,
      spaceId,
      credits.map((row) => row.id),
      { locked },
    );
  const candidate = state.decisions.find((row) => row.id === plan.candidateId);
  if (!candidate) throw new Error("Missing decision");
  await withLedgerWrite(db, spaceId, async (write) => {
    await followDismissals(write, spaceId, state.decisions, plan);
    await decide(write, spaceId, candidate, "merged", {
      ...z.record(z.string(), z.json()).parse(candidate.evidence),
      merge: { canonicalId, loserId, before, loserValues, conflicts: plan.conflicts },
    });
  });
  if (movedLinks.feeOf) {
    await db.execute(sql`set constraints public.transfers_pair_guard immediate`);
    await db.execute(sql`set constraints public.transfers_pair_guard deferred`);
  }
  const after = await mergeState(db, spaceId, [canonicalId, loserId]);
  const survivor = after.rows.find((row) => row.id === canonicalId);
  if (!survivor) throw new Error("Missing survivor");
  if (!isDeepStrictEqual(mergeFields(mergeRow(after, survivor)), survivingFields))
    throw new Error("Merge result differs from preview");
  const event: DomainEvent = {
    event: "duplicate.merged",
    keyParts: [canonicalId, loserId],
    payload: plan,
    undo: { op: "unmerge", afterDigest: creationDigest(after) },
  };
  return [event, moved];
}

export const confirmMerge = withRefundRefusal(mergeCandidate);

async function mergeCandidate(
  db: Db,
  spaceId: string,
  input: Input & { effect: string },
  hooks: WriteHooks,
) {
  const candidate = await candidateById(db, spaceId, input.candidateId);
  if (candidate?.status !== "open") return missing;
  const pair = await lockPair(db, spaceId, candidate);
  if (!pair) return conflict;
  const checked = await preview(db, spaceId, pair.state, pair.candidate, input.choice);
  if (!checked.ok || checked.result.effect !== input.effect) return conflict;
  const events = await db.transaction((write) =>
    applyPlan(write, spaceId, pair.state, checked.result, pair.locked),
  );
  await triggerSnapshot(db, spaceId, hooks);
  return { ...checked, events };
}

export const checkMergeUndo = withRefundRefusal(prepareUnmerge, UNDO_STALE);

async function prepareUnmerge(db: Db, spaceId: string, { payload, undo }: Change) {
  const { candidateId, canonicalId, loserId } = payload;
  const candidate = await candidateById(db, spaceId, candidateId);
  if (candidate?.status !== "merged") return UNDO_STALE;
  const parsed = z.object({ merge: mergedEvidence }).safeParse(candidate.evidence);
  if (!parsed.success) return UNDO_STALE;
  const pair = await lockPair(db, spaceId, candidate, parsed.data.merge.before.rows);
  if (
    !pair ||
    !isDeepStrictEqual(pair.candidate.evidence, candidate.evidence) ||
    creationDigest(pair.state) !== undo.afterDigest ||
    parsed.data.merge.canonicalId !== canonicalId ||
    parsed.data.merge.loserId !== loserId ||
    !pair.state.rows.some((row) => row.id === loserId && row.mergedIntoId === canonicalId)
  )
    return UNDO_STALE;
  const { before } = parsed.data.merge;
  const splits = new Map(pair.state.splits.map((row) => [row.id, row]));
  if (before.splits.some((row) => splits.get(row.id)?.categoryId !== row.categoryId))
    return UNDO_STALE;
  const categoryIds = new Set(
    [...before.rows, ...before.splits].flatMap((row) => row.categoryId ?? []),
  );
  const categories = await categoriesByIds(db, spaceId, [...categoryIds]);
  if (categories.length !== categoryIds.size) return UNDO_STALE;
  return { ok: true, prepared: { ...pair, before, splits } } as const;
}

type Prepared = Extract<Awaited<ReturnType<typeof checkMergeUndo>>, { ok: true }>["prepared"];
export const unmerge = withRefundRefusal(restorePair, UNDO_STALE);

async function restorePair(...args: Parameters<typeof restoreMergeState>) {
  try {
    return await restoreMergeState(...args);
  } catch (error) {
    const refusal = databaseRefusalOf(error);
    if (
      refusal?.sqlstate === "23503" &&
      (refusal.constraint === "transactions_category_id_fkey" ||
        refusal.constraint === "transaction_splits_category_id_fkey")
    )
      return UNDO_STALE;
    throw error;
  }
}

async function restoreMergeState(
  db: Db,
  spaceId: string,
  { payload: { canonicalId, loserId, candidateId } }: Change,
  hooks: WriteHooks,
  { before, state, locked, splits }: Prepared,
) {
  const ids = [canonicalId, loserId];
  await moveLedgerAttachments(db, spaceId, canonicalId, loserId, before.attachments, "undo");
  for (const { id, transferId, ...values } of before.rows)
    await db
      .update(t)
      .set({ ...edits.parse(values), transferId, mergedIntoId: null })
      .where(transaction(spaceId, id));
  for (const { id, ...values } of before.pairs)
    await db
      .update(transfers)
      .set(values)
      .where(and(eq(transfers.spaceId, spaceId), eq(transfers.id, id)));
  for (const row of before.rejections) {
    const existing = state.rejections.find((r) => r.id === row.id);
    if (!existing) await db.insert(rejectedTransfers).values({ ...row, spaceId });
    else if (existing.aId !== row.aId || existing.bId !== row.bId)
      await db
        .update(rejectedTransfers)
        .set({ aId: row.aId, bId: row.bId })
        .where(and(eq(rejectedTransfers.spaceId, spaceId), eq(rejectedTransfers.id, row.id)));
  }
  if (before.suggestions.length)
    await db
      .update(transferSuggestions)
      .set({ status: "open" })
      .where(
        and(
          eq(transferSuggestions.spaceId, spaceId),
          inArray(transferSuggestions.id, before.suggestions),
          eq(transferSuggestions.status, "rejected"),
        ),
      );
  await db
    .delete(transactionTags)
    .where(and(eq(transactionTags.spaceId, spaceId), inArray(transactionTags.transactionId, ids)));
  if (before.tags.length)
    await db.insert(transactionTags).values(before.tags.map((row) => ({ ...row, spaceId })));
  for (const { id, transactionId, flowType } of before.splits) {
    const current = splits.get(id);
    if (current?.transactionId === transactionId && current.flowType === flowType) continue;
    await db
      .update(transactionSplits)
      .set({ transactionId, flowType })
      .where(and(eq(transactionSplits.spaceId, spaceId), eq(transactionSplits.id, id)));
  }
  await withLedgerWrite(db, spaceId, async (write) => {
    for (const { id, ...values } of before.decisions) {
      const current = state.decisions.find((row) => row.id === id);
      if (!current) throw new Error("Missing decision");
      if (
        values.status === current.status &&
        values.aId === current.aId &&
        values.bId === current.bId
      )
        continue;
      await write
        .update(d)
        .set({ ...values, ...(id === candidateId && { evidence: sql`${d.evidence} - 'merge'` }) })
        .where(and(eq(d.spaceId, spaceId), eq(d.id, id), eq(d.status, current.status)));
    }
  });
  await refreshPurchaseCredits(db, spaceId, ids, locked, state.rows);
  await triggerSnapshot(db, spaceId, hooks);
  return { ok: true, events: [canonicalMove(loserId, canonicalId, "undo")] } as const;
}
