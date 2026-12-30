import { isDeepStrictEqual } from "node:util";

import { REFUND_WINDOW_DAYS } from "@sumdoor/categories";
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
import { calendarDay, orderedIds } from "@sumdoor/ledger/candidates";
import { mergeConflicts, mergeFields, type MergeRow, planMerge } from "@sumdoor/matching";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import { databaseRefusalOf } from "../../api/sqlstate";
import { categoriesByIds } from "../enrichment/read-contracts";
import { CREATION_DIGEST, creationDigest } from "../notifications/events";
import { mergedMerchantWinners } from "../notifications/read-contracts";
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
import { reviewVersion } from "./review";
import { triggerSnapshot, type WriteHooks } from "./snapshot-trigger";
import { canonicalMove, isProviderFee, moveCanonical, refreshOutflowRate } from "./transfers";
import { moveLedgerAttachments, withLedgerWrite } from "./write-contracts";

const missing = { ok: false, refusal: { code: "FORBIDDEN" } } as const;
const conflict = { ok: false, refusal: { code: "CONFLICT", reason: "stale_merge" } } as const;
const uuid = z.guid();
const text = z.string().nullable();
const integer = z.int().nullable();
const flow = z.enum(FLOW_TYPES).nullable();
export const canonicalEdits = z.object({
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
      canonicalEdits.extend({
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

export async function lockState(
  db: Db,
  spaceId: string,
  ids: string[],
  {
    previous = [],
    nextAmountMinor,
  }: {
    previous?: z.output<typeof original>["rows"];
    nextAmountMinor?: number;
  } = {},
) {
  await holdSpaceBaseCurrency(db, spaceId);
  const pairs = await linkedTransfers(db, spaceId, ids);
  const rows = await purchaseInputs(db, spaceId, ids);
  const booked = rows.flatMap((row) =>
    row.bookedDate && row.bookedDate !== row.effectiveDate
      ? [{ ...row, effectiveDate: row.bookedDate }]
      : [],
  );
  const purchases =
    nextAmountMinor !== undefined && nextAmountMinor < 0
      ? rows
          .filter((row) => row.amountMinor !== null && row.amountMinor >= 0)
          .map((row) => ({ ...row, amountMinor: nextAmountMinor }))
      : [];
  const sources =
    booked.length || previous.length || purchases.length
      ? [...rows, ...booked, ...previous, ...purchases]
      : [];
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
  return { state, locked };
}

async function lockPair(
  db: Db,
  spaceId: string,
  candidate: Candidate,
  previous: z.output<typeof original>["rows"] = [],
) {
  const pair = await lockState(db, spaceId, [candidate.aId, candidate.bId], { previous });
  if (!pair) return null;
  const current = pair.state.decisions.find((row) => row.id === candidate.id);
  if (
    !current ||
    current.status !== candidate.status ||
    current.aId !== candidate.aId ||
    current.bId !== candidate.bId
  )
    return null;
  return { ...pair, candidate: current };
}

export function mergeRow(state: MergeState, row: MergeState["rows"][number]): MergeRow {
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
  const changes = canonicalEdits.parse(plan.survivingFields);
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
  return dismissal(pair.candidate);
}

function dismissal({ id: candidateId, aId, bId }: Candidate) {
  const result = { candidateId, aId, bId };
  const event: DomainEvent = {
    event: "duplicate.dismissed",
    keyParts: [candidateId],
    payload: result,
    undo: null,
  };
  return { ok: true, result, events: [event] } as const;
}

type Selection = { candidateId: string; version: string };

function pairState(all: MergeState, { aId, bId }: Candidate): MergeState {
  const includes = (id: string) => id === aId || id === bId;
  const linked = (row: { transactionId: string }) => includes(row.transactionId);
  const touches = (row: { aId: string; bId: string }) => includes(row.aId) || includes(row.bId);
  return {
    rows: all.rows.filter(({ id }) => includes(id)),
    pairs: all.pairs.filter((pair) => legIds(pair).some(includes)),
    splits: all.splits.filter(linked),
    tags: all.tags.filter(linked),
    documents: all.documents.filter(linked),
    decisions: all.decisions.filter(touches),
    rejections: all.rejections.filter(touches),
    suggestions: all.suggestions.filter(touches),
  };
}

async function lockSelection<T extends Selection>(db: Db, spaceId: string, selection: T[]) {
  const ids = selection.map(({ candidateId }) => candidateId);
  if (!ids.length || new Set(ids).size !== ids.length) return conflict;
  const selected = and(eq(d.spaceId, spaceId), inArray(d.id, ids), eq(d.status, "open"));
  const targets = await db.select({ a: d.aId, b: d.bId }).from(d).where(selected);
  if (targets.length !== ids.length) return missing;
  const rows = targets.flatMap(({ a, b }) => [a, b]);
  if (new Set(rows).size !== rows.length) return conflict;
  const all = await lockState(db, spaceId, rows);
  if (!all) return conflict;
  const pairs = [];
  const seen = new Set<string>();
  for (const input of selection) {
    const candidate = all.state.decisions.find(({ id }) => id === input.candidateId);
    if (!candidate || candidate.status !== "open") return conflict;
    const state = pairState(all.state, candidate);
    const [a, b] = state.rows;
    if (
      !a ||
      !b ||
      seen.has(a.id) ||
      seen.has(b.id) ||
      state.rows.some(
        (row) =>
          row.status !== "posted" ||
          row.synthetic ||
          row.splitsStale ||
          row.mergedIntoId ||
          row.removedAt ||
          row.supersededById,
      ) ||
      reviewVersion(candidate, a.version, b.version) !== input.version
    )
      return conflict;
    seen.add(a.id);
    seen.add(b.id);
    pairs.push({ input, candidate, state });
  }
  return { ok: true, pairs, transactionIds: seen, locked: all.locked } as const;
}

export const dismissSelection = withRefundRefusal(
  async (db: Db, spaceId: string, selection: Selection[]) => {
    const checked = await lockSelection(db, spaceId, selection);
    if (!checked.ok) return checked;
    await withLedgerWrite(db, spaceId, async (write) => {
      for (const { candidate } of checked.pairs)
        await decide(write, spaceId, candidate, "dismissed");
    });
    return {
      ok: true,
      changes: checked.pairs.map(({ candidate }) => dismissal(candidate)),
    } as const;
  },
);

type MergePlan = { state: MergeState; result: Preview };

async function sharesRefundInputs(db: Db, spaceId: string, plans: MergePlan[]) {
  if (plans.length < 2) return false;
  const purchases = [];
  const selectedCredits = [];
  for (const {
    state,
    result: { canonicalId, survivingFields },
  } of plans) {
    const keep = state.rows.find(({ id }) => id === canonicalId);
    const effectiveDate = survivingFields.authorizedDate ?? survivingFields.bookedDate;
    if (!keep || !effectiveDate || keep.amountMinor === null) return true;
    const projected = {
      ...keep,
      merchantId: survivingFields.merchantId,
      effectiveDate,
      kind: survivingFields.kind,
    };
    if (keep.amountMinor < 0) purchases.push([...state.rows, projected]);
    if (keep.amountMinor > 0) selectedCredits.push(...state.rows, projected);
  }
  const sources = purchases.flat();
  const merchants = sources.flatMap((row) => row.merchantId ?? []);
  if (!merchants.length) return false;
  const credits = [...(await creditsAfter(db, spaceId, sources, "classify")), ...selectedCredits];
  const winners = await mergedMerchantWinners(db, spaceId, merchants, "equivalents");
  const resolve = (id: string) => winners.get(id) ?? id;
  const touched = new Set(selectedCredits.map(({ id }) => id));
  for (const rows of purchases) {
    const ids = new Set(rows.flatMap((row) => (row.merchantId ? [resolve(row.merchantId)] : [])));
    const days = rows.map((row) => calendarDay(row.effectiveDate));
    const from = Math.min(...days);
    const to = Math.max(...days) + REFUND_WINDOW_DAYS;
    for (const credit of credits) {
      if (!credit.merchantId || !ids.has(resolve(credit.merchantId))) continue;
      if (credit.kind !== "standard" && credit.kind !== "refund") continue;
      const day = calendarDay(credit.effectiveDate);
      if (day < from || day > to) continue;
      if (touched.has(credit.id)) return true;
      touched.add(credit.id);
    }
  }
  return false;
}

export const mergeSelection = withRefundRefusal(
  async (
    db: Db,
    spaceId: string,
    selection: (Selection & Input)[],
    confirm: (effect: string, revision: string) => void,
    hooks: WriteHooks,
  ) => {
    const checked = await lockSelection(db, spaceId, selection);
    if (!checked.ok) return checked;
    for (const links of ["pairs", "rejections", "suggestions"] as const) {
      const ids = checked.pairs.flatMap(({ state }) => state[links].map(({ id }) => id));
      if (new Set(ids).size !== ids.length) return conflict;
    }
    const plans: MergePlan[] = [];
    for (const { input, candidate, state } of checked.pairs) {
      const plan = await preview(db, spaceId, state, candidate, input.choice);
      if (!plan.ok) return plan;
      const { loserId } = plan.result;
      if (
        state.decisions.some(
          (row) =>
            row.id !== candidate.id &&
            row.status === "open" &&
            (row.aId === loserId || row.bId === loserId),
        ) ||
        dismissalMoves(state.decisions, plan.result).some(
          ({ peer, existing }) => checked.transactionIds.has(peer) || existing?.status === "open",
        )
      )
        return conflict;
      plans.push({ state, result: plan.result });
    }
    if (await sharesRefundInputs(db, spaceId, plans)) return conflict;
    const effects = [];
    const decisions = [];
    for (const {
      result: { effect, ...decision },
    } of plans) {
      effects.push(effect);
      decisions.push(decision);
    }
    confirm(JSON.stringify({ decisions }), creationDigest({ effects }));
    const changes = await db.transaction(async (write) => {
      const applied = [];
      for (const { state, result } of plans) {
        const events = await applyPlan(write, spaceId, state, result, checked.locked);
        applied.push({ result, events });
      }
      return applied;
    });
    await triggerSnapshot(db, spaceId, hooks);
    return { ok: true, changes } as const;
  },
);

function dismissalMoves(
  decisions: Candidate[],
  { canonicalId, loserId }: Pick<Preview, "canonicalId" | "loserId">,
) {
  const moves = [];
  for (const row of decisions) {
    if (row.status !== "dismissed" || (row.aId !== loserId && row.bId !== loserId)) continue;
    const peer = row.aId === loserId ? row.bId : row.aId;
    if (peer === canonicalId) continue;
    const [aId, bId] = orderedIds(canonicalId, peer);
    const existing = decisions.find((other) => other.aId === aId && other.bId === bId);
    moves.push({ id: row.id, peer, aId, bId, existing });
  }
  return moves;
}

async function followDismissals(
  db: Db,
  spaceId: string,
  decisions: Candidate[],
  plan: Pick<Preview, "canonicalId" | "loserId">,
) {
  for (const { id, aId, bId, existing } of dismissalMoves(decisions, plan)) {
    if (existing) {
      if (existing.status === "open") await decide(db, spaceId, existing, "dismissed");
    } else {
      await db
        .update(d)
        .set({ aId, bId })
        .where(and(eq(d.spaceId, spaceId), eq(d.id, id), eq(d.status, "dismissed")));
    }
  }
}

export async function applyCanonicalEdits(
  db: Db,
  spaceId: string,
  state: MergeState,
  plan: Pick<Preview, "canonicalId" | "loserId" | "loserValues"> & {
    survivingFields: ReturnType<typeof mergeFields>;
  },
  locked: RefundLocks,
  change: "supersession" | "merge",
) {
  const { canonicalId, loserId, survivingFields, loserValues } = plan;
  await db
    .update(t)
    .set(canonicalEdits.parse(survivingFields))
    .where(transaction(spaceId, canonicalId));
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
  if (
    loserValues.splits.some((part) => survivingFields.splits.some((kept) => kept.id === part.id))
  ) {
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
    change,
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
  await withLedgerWrite(db, spaceId, (write) =>
    followDismissals(write, spaceId, state.decisions, plan),
  );
  return moved;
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
  const moved = await applyCanonicalEdits(db, spaceId, state, plan, locked, "merge");
  const candidate = state.decisions.find((row) => row.id === plan.candidateId);
  if (!candidate) throw new Error("Missing decision");
  await withLedgerWrite(db, spaceId, async (write) => {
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
      .set({ ...canonicalEdits.parse(values), transferId, mergedIntoId: null })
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
