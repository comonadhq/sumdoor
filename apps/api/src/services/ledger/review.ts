import type { Db } from "@sumdoor/db/queries/db";
import {
  TRANSACTIONS_LIST_DEFAULT_LIMIT,
  TRANSACTIONS_LIST_MAX_LIMIT,
  visibleTransactionsWhere,
} from "@sumdoor/db/queries/transactions";
import { duplicateCandidates as candidates, transactions as t } from "@sumdoor/db/schema";
import { DUPLICATE_PROPOSAL_TIERS } from "@sumdoor/db/vocabularies";
import { and, eq, inArray, ne, or } from "drizzle-orm";
import { z } from "zod";

import { reviewReceipts } from "../inbox/read-contracts";
import { latestReconnect, RECONNECT } from "../notifications/read-contracts";
import { OVERLAP_EVIDENCE } from "./import-contract";
import { readSuggestions, SUGGESTIONS } from "./transfer-reads";

export const FIND = z
  .strictObject({
    limit: z.int().min(1).max(TRANSACTIONS_LIST_MAX_LIMIT).optional(),
    offset: z.int().nonnegative().optional(),
  })
  .default({});
const row = z.object({
  id: z.guid(),
  accountId: z.guid(),
  description: z.string().nullable(),
  bookedDate: z.iso.date().nullable(),
  currency: z.string(),
  amountMinor: z.int().nullable(),
  importBatchId: z.guid().nullable(),
});
const base = z.object({ id: z.guid(), createdAt: z.iso.datetime() });
const card = z.discriminatedUnion("kind", [
  base.extend({
    kind: z.literal("duplicate"),
    tier: z.literal(DUPLICATE_PROPOSAL_TIERS),
    score: z.number(),
    evidence: OVERLAP_EVIDENCE.extend({ providerFlags: z.array(z.string()).optional() }),
    a: row,
    b: row,
  }),
  base.extend({ kind: z.literal("transfer_pair"), proposal: SUGGESTIONS.shape.items.element }),
  base.extend({
    kind: z.literal("splits_stale"),
    reason: z.literal("amount_changed"),
    transaction: row,
  }),
  base.extend({
    kind: z.literal("needs_review"),
    reason: z.enum(["missing_amount", "check_currency"]),
    transaction: row,
  }),
  base.extend({
    kind: z.literal("receipt_match"),
    transaction: row,
    confidence: z.int(),
    document: z.object({
      id: z.guid(),
      merchant: z.string().nullable(),
      date: z.iso.date().nullable(),
      amountMinor: z.int().nullable(),
      currency: z.string().nullable(),
    }),
  }),
  base.extend({ kind: z.literal("recurring_suggestion"), description: z.string() }),
]);
type Card = z.output<typeof card>;
const counts = z.object({
  duplicate: z.int(),
  transfer_pair: z.int(),
  splits_stale: z.int(),
  needs_review: z.int(),
  receipt_match: z.int(),
  recurring_suggestion: z.int(),
});
export const REVIEW = z.object({
  items: z.array(card),
  nextOffset: z.int().nullable(),
  complete: z.boolean(),
  checkedAt: z.iso.datetime(),
  summary: z.object({
    total: z.int(),
    affectsFigures: z.int(),
    byKind: counts,
    oldestAt: z.iso.datetime().nullable(),
  }),
  reconnect: RECONNECT.nullable(),
  unallocated: SUGGESTIONS.shape.unallocated,
});

function recurringSuggestions(): Card[] {
  return [];
}

function summarize(cards: readonly Card[]) {
  const byKind = {
    duplicate: 0,
    transfer_pair: 0,
    splits_stale: 0,
    needs_review: 0,
    receipt_match: 0,
    recurring_suggestion: 0,
  };
  for (const item of cards) byKind[item.kind]++;
  return {
    total: cards.length,
    affectsFigures:
      byKind.duplicate + byKind.transfer_pair + byKind.splits_stale + byKind.needs_review,
    byKind,
    oldestAt: cards[0]?.createdAt ?? null,
  };
}

type Access = { transfers: boolean; inbox: boolean; connections: boolean };
const instant = (date: string) => new Date(date).toISOString();

export async function reviewCards(db: Db, spaceId: string, access: Access) {
  const proposals = await db
    .select({
      id: candidates.id,
      createdAt: candidates.createdAt,
      aId: candidates.aId,
      bId: candidates.bId,
      tier: candidates.tier,
      score: candidates.score,
      evidence: candidates.evidence,
    })
    .from(candidates)
    .where(and(eq(candidates.spaceId, spaceId), eq(candidates.status, "open")));
  const receipts = access.inbox ? await reviewReceipts(db, spaceId) : [];
  const ids = [
    ...proposals.flatMap((p) => [p.aId, p.bId]),
    ...receipts.map((r) => r.transactionId),
  ];
  const rows = await db
    .select({
      id: t.id,
      accountId: t.accountId,
      description: t.rawDescription,
      bookedDate: t.bookedDate,
      effectiveDate: t.effectiveDate,
      amountMinor: t.amountMinor,
      currency: t.currency,
      importBatchId: t.importBatchId,
      status: t.status,
      splitsStale: t.splitsStale,
    })
    .from(t)
    .where(
      and(
        eq(t.spaceId, spaceId),
        visibleTransactionsWhere(),
        eq(t.synthetic, false),
        ne(t.status, "excluded"),
        or(eq(t.splitsStale, true), eq(t.status, "needs_review"), inArray(t.id, ids)),
      ),
    );
  const byId = new Map(rows.map((r) => [r.id, r]));
  const cards = recurringSuggestions();
  for (const transaction of rows) {
    const { id, effectiveDate, status, splitsStale, amountMinor } = transaction;
    const createdAt = instant(effectiveDate);
    if (splitsStale)
      cards.push({ kind: "splits_stale", id, createdAt, reason: "amount_changed", transaction });
    if (status === "needs_review")
      cards.push({
        kind: "needs_review",
        id,
        createdAt,
        reason: amountMinor === null ? "missing_amount" : "check_currency",
        transaction,
      });
  }
  for (const p of proposals) {
    const a = byId.get(p.aId),
      b = byId.get(p.bId);
    if (
      !a ||
      !b ||
      a.status !== "posted" ||
      b.status !== "posted" ||
      a.splitsStale ||
      b.splitsStale
    )
      continue;
    cards.push(card.parse({ ...p, kind: "duplicate", createdAt: instant(p.createdAt), a, b }));
  }
  for (const { id, transactionId, confidence, document } of receipts) {
    const transaction = byId.get(transactionId);
    if (transaction)
      cards.push({
        kind: "receipt_match",
        id,
        createdAt: instant(document.receivedAt),
        transaction,
        confidence,
        document,
      });
  }
  const transfers = access.transfers ? await readSuggestions(db, spaceId) : null;
  for (const proposal of transfers?.items ?? [])
    cards.push({
      kind: "transfer_pair",
      id: proposal.id,
      createdAt: instant(proposal.createdAt),
      proposal,
    });
  cards.sort(
    (a, b) =>
      a.createdAt.localeCompare(b.createdAt) ||
      a.id.localeCompare(b.id) ||
      a.kind.localeCompare(b.kind),
  );
  return {
    cards,
    summary: summarize(cards),
    complete: access.transfers && access.inbox,
    unallocated: transfers?.unallocated ?? null,
  };
}

export async function findReview(
  db: Db,
  spaceId: string,
  access: Access,
  { limit = TRANSACTIONS_LIST_DEFAULT_LIMIT, offset = 0 }: z.output<typeof FIND>,
) {
  const { cards, ...review } = await reviewCards(db, spaceId, access);
  return {
    ...review,
    items: cards.slice(offset, offset + limit),
    nextOffset: offset + limit < cards.length ? offset + limit : null,
    reconnect: access.connections ? await latestReconnect(db, spaceId) : null,
    checkedAt: new Date().toISOString(),
  };
}
