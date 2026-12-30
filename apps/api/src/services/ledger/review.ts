import type { Db } from "@sumdoor/db/queries/db";
import {
  TRANSACTIONS_LIST_DEFAULT_LIMIT,
  TRANSACTIONS_LIST_MAX_LIMIT,
  visibleTransactionsWhere,
} from "@sumdoor/db/queries/transactions";
import { duplicateCandidates as candidates, transactions as t } from "@sumdoor/db/schema";
import { DUPLICATE_PROPOSAL_TIERS } from "@sumdoor/db/vocabularies";
import type { Read } from "@sumdoor/permissions/read";
import { and, asc, eq, inArray, ne, or, sql } from "drizzle-orm";
import { z } from "zod";

import { reviewReceipts } from "../inbox/read-contracts";
import { CREATION_DIGEST, creationDigest } from "../notifications/events";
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
const tieEvidence = OVERLAP_EVIDENCE.extend({ reason: z.literal("tie"), sameAmount: z.boolean() });
const needsReview = base.extend({ kind: z.literal("needs_review"), transaction: row });
const tieCard = needsReview.extend({
  reason: z.literal("tie"),
  ties: z
    .array(
      z.object({
        candidateId: z.guid(),
        pending: row.extend({ effectiveDate: z.iso.date() }),
        evidence: tieEvidence,
      }),
    )
    .min(1),
});
const card = z.discriminatedUnion("kind", [
  base.extend({
    kind: z.literal("duplicate"),
    version: CREATION_DIGEST,
    tier: z.literal(DUPLICATE_PROPOSAL_TIERS),
    score: z.number(),
    evidence: OVERLAP_EVIDENCE.extend({
      providerFlags: z.array(z.string()).optional(),
    }),
    a: row,
    b: row,
  }),
  base.extend({ kind: z.literal("transfer_pair"), proposal: SUGGESTIONS.shape.items.element }),
  base.extend({
    kind: z.literal("splits_stale"),
    reason: z.literal("amount_changed"),
    transaction: row,
  }),
  z.discriminatedUnion("reason", [
    needsReview.extend({ reason: z.enum(["missing_amount", "check_currency"]) }),
    tieCard,
  ]),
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

export const SUMMARY = z.object({
  state: z.literal("ready"),
  data: REVIEW.shape.summary,
}) satisfies z.ZodType<Read<z.output<typeof REVIEW.shape.summary>>>;

export async function readReviewSummary(
  db: Db,
  spaceId: string,
): Promise<z.output<typeof SUMMARY>> {
  const { summary } = await reviewCards(db, spaceId);
  return { state: "ready", data: summary };
}

function recurringSuggestions(): Card[] {
  return [];
}

export function reviewSummary(cards: readonly Pick<Card, "kind" | "createdAt">[]) {
  const byKind = {
    duplicate: 0,
    transfer_pair: 0,
    splits_stale: 0,
    needs_review: 0,
    receipt_match: 0,
    recurring_suggestion: 0,
  };
  let oldestAt: string | null = null;
  for (const item of cards) {
    byKind[item.kind]++;
    if (oldestAt === null || item.createdAt < oldestAt) oldestAt = item.createdAt;
  }
  return {
    total: cards.length,
    affectsFigures:
      byKind.duplicate + byKind.transfer_pair + byKind.splits_stale + byKind.needs_review,
    byKind,
    oldestAt,
  };
}

type Access = { transfers: boolean; inbox: boolean; connections: boolean };
const instant = (date: string) => new Date(date).toISOString();

export function reviewVersion(
  {
    id,
    aId,
    bId,
    updatedAt,
    tier,
    score,
    evidence,
  }: Pick<
    typeof candidates.$inferSelect,
    "id" | "aId" | "bId" | "updatedAt" | "tier" | "score" | "evidence"
  >,
  a: string,
  b: string,
) {
  return creationDigest({ id, aId, bId, updatedAt, tier, score, evidence, a, b });
}

export async function reviewCards(db: Db, spaceId: string) {
  const proposals = await db
    .select({
      id: candidates.id,
      updatedAt: candidates.updatedAt,
      createdAt: candidates.createdAt,
      aId: candidates.aId,
      bId: candidates.bId,
      tier: candidates.tier,
      score: candidates.score,
      evidence: candidates.evidence,
    })
    .from(candidates)
    .where(and(eq(candidates.spaceId, spaceId), eq(candidates.status, "open")))
    .orderBy(asc(candidates.createdAt), asc(candidates.id));
  const receipts = await reviewReceipts(db, spaceId);
  const ids = [
    ...proposals.flatMap((p) => [p.aId, p.bId]),
    ...receipts.map((r) => r.transactionId),
  ];
  const rows = await db
    .select({
      id: t.id,
      version: sql<string>`xmin::text`,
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
  const tiesByPosted = new Map<string, z.output<typeof tieCard>>();
  for (const p of proposals) {
    const a = byId.get(p.aId),
      b = byId.get(p.bId);
    if (!a || !b || a.splitsStale || b.splitsStale) continue;
    const tie = tieEvidence.safeParse(p.evidence);
    if (tie.success) {
      const [pending, transaction] = a.status === "pending" ? [a, b] : [b, a];
      if (p.tier !== 3 || pending.status !== "pending" || transaction.status !== "posted") continue;
      const candidate = {
        candidateId: p.id,
        pending,
        evidence: { ...tie.data, sameAmount: pending.amountMinor === transaction.amountMinor },
      };
      const existing = tiesByPosted.get(transaction.id);
      if (existing) existing.ties.push(candidate);
      else
        tiesByPosted.set(transaction.id, {
          id: transaction.id,
          kind: "needs_review",
          createdAt: instant(p.createdAt),
          transaction,
          reason: "tie",
          ties: [candidate],
        });
      continue;
    }
    if (a.status !== "posted" || b.status !== "posted") continue;
    const version = reviewVersion(p, a.version, b.version);
    cards.push(
      card.parse({ ...p, version, kind: "duplicate", createdAt: instant(p.createdAt), a, b }),
    );
  }
  cards.push(...tiesByPosted.values());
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
  const transfers = await readSuggestions(db, spaceId);
  for (const proposal of transfers.items)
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
    summary: reviewSummary(cards),
    unallocated: transfers.unallocated,
  };
}

export async function findReview(
  db: Db,
  spaceId: string,
  access: Access,
  { limit = TRANSACTIONS_LIST_DEFAULT_LIMIT, offset = 0 }: z.output<typeof FIND>,
) {
  const { cards: all, summary, unallocated } = await reviewCards(db, spaceId);
  const cards = all.filter(
    (card) =>
      (card.kind !== "transfer_pair" || access.transfers) &&
      (card.kind !== "receipt_match" || access.inbox),
  );
  return {
    summary,
    complete: cards.length === all.length,
    unallocated: access.transfers ? unallocated : null,
    items: cards.slice(offset, offset + limit),
    nextOffset: offset + limit < cards.length ? offset + limit : null,
    reconnect: access.connections ? await latestReconnect(db, spaceId) : null,
    checkedAt: new Date().toISOString(),
  };
}
