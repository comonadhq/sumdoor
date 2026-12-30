import {
  and,
  arrayOverlaps,
  asc,
  eq,
  exists,
  getTableColumns,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
} from "drizzle-orm";

import {
  attachments,
  duplicateCandidates,
  importBatches,
  rejectedTransfers,
  transactions as tx,
  transactionSplits,
  transactionTags,
  transfers,
  transferSuggestions,
} from "../schema";
import type { Db } from "./db";
import { TRANSACTIONS_INSERT_ROWS_PER_STATEMENT, visibleTransactionsWhere } from "./transactions";

const columns = {
  id: tx.id,
  spaceId: tx.spaceId,
  accountId: tx.accountId,
  currency: tx.currency,
  amountMinor: tx.amountMinor,
  bookedDate: tx.bookedDate,
  effectiveDate: tx.effectiveDate,
  description: tx.rawDescription,
  status: tx.status,
  synthetic: tx.synthetic,
  importBatchId: tx.importBatchId,
  providerBankRef: tx.providerBankRef,
};

function eligible(spaceId: string) {
  return and(
    eq(tx.spaceId, spaceId),
    visibleTransactionsWhere(),
    eq(tx.status, "posted"),
    eq(tx.synthetic, false),
    eq(tx.splitsStale, false),
    isNotNull(tx.bookedDate),
    isNotNull(tx.amountMinor),
  );
}

export type DuplicateSource = { transactionId: string } | { importBatchId: string };

function accountWindow(windowDays: number) {
  return sql`${tx.accountId} = source."accountId"
    and ${tx.bookedDate} between source."bookedDate" - ${windowDays}::int and source."bookedDate" + ${windowDays}::int`;
}

export async function lockDuplicateWindow(
  db: Db,
  spaceId: string,
  source: DuplicateSource,
  windowDays: number,
) {
  const selected =
    "transactionId" in source
      ? eq(tx.id, source.transactionId)
      : and(
          eq(tx.importBatchId, source.importBatchId),
          exists(
            db
              .select({ id: importBatches.id })
              .from(importBatches)
              .where(
                and(
                  eq(importBatches.id, tx.importBatchId),
                  eq(importBatches.spaceId, spaceId),
                  eq(importBatches.accountId, tx.accountId),
                  eq(importBatches.status, "completed"),
                  isNull(importBatches.undoneAt),
                ),
              ),
          ),
        );
  const dates = db
    .select({
      accountId: sql`${tx.accountId}`.as("accountId"),
      bookedDate: sql`${tx.bookedDate}`.as("bookedDate"),
    })
    .from(tx)
    .where(and(eligible(spaceId), selected))
    .as("source");
  const locked = await db
    .select(columns)
    .from(tx)
    .where(and(eligible(spaceId), exists(db.select().from(dates).where(accountWindow(windowDays)))))
    .orderBy(tx.id)
    .for("share");
  const rows = locked.filter((row) =>
    "transactionId" in source
      ? row.id === source.transactionId.toLowerCase()
      : row.importBatchId === source.importBatchId.toLowerCase(),
  );
  return { rows, lockedIds: locked.map((row) => row.id) };
}

export type DuplicateLookup =
  | { mode: "preview"; importBatchId: string }
  | { mode: "detect"; importBatchId: string | undefined; lockedIds: readonly string[] };
interface LookupRow {
  readonly accountId: string;
  readonly currency: string;
  readonly amountMinor: number | null;
  readonly bookedDate: string | null;
}

export async function duplicateWindow(
  db: Db,
  spaceId: string,
  rows: readonly LookupRow[],
  windowDays: number,
  lookup: DuplicateLookup,
) {
  if (!rows.length) return [];
  const keys = rows.map(({ accountId, currency, amountMinor, bookedDate }, position) => ({
    position,
    accountId,
    currency,
    amountMinor,
    bookedDate,
  }));
  return db
    .select({ ...columns, position: sql<number>`source.position` })
    .from(tx)
    .innerJoin(
      sql`jsonb_to_recordset(${JSON.stringify(keys)}::jsonb) as source(
      position int, "accountId" uuid, currency char(3), "amountMinor" bigint, "bookedDate" date)`,
      sql`${accountWindow(windowDays)} and ${tx.currency}=source.currency
        and ${tx.amountMinor}=source."amountMinor"`,
    )
    .where(
      and(
        eligible(spaceId),
        lookup.mode === "detect"
          ? sql`${tx.id} in (select value::uuid from jsonb_array_elements_text(${JSON.stringify(lookup.lockedIds)}::jsonb))`
          : undefined,
        lookup.importBatchId
          ? sql`${tx.importBatchId} is distinct from ${lookup.importBatchId}::uuid`
          : undefined,
      ),
    )
    .orderBy(sql`source.position`, tx.id);
}

type Proposal = Pick<
  typeof duplicateCandidates.$inferInsert,
  "aId" | "bId" | "tier" | "score" | "evidence"
>;
export async function storeProposals(db: Db, spaceId: string, proposals: readonly Proposal[]) {
  const inserted = [];
  const { id, tier, aId, bId } = duplicateCandidates;
  for (let at = 0; at < proposals.length; at += TRANSACTIONS_INSERT_ROWS_PER_STATEMENT) {
    const rows = proposals.slice(at, at + TRANSACTIONS_INSERT_ROWS_PER_STATEMENT);
    inserted.push(
      ...(await db
        .insert(duplicateCandidates)
        .values(rows.map((row) => ({ ...row, spaceId })))
        .onConflictDoNothing({ target: [duplicateCandidates.spaceId, aId, bId] })
        .returning({ id, tier })),
    );
  }
  return inserted;
}

export async function candidateById(db: Db, spaceId: string, id: string) {
  const [candidate] = await db
    .select()
    .from(duplicateCandidates)
    .where(and(eq(duplicateCandidates.spaceId, spaceId), eq(duplicateCandidates.id, id)));
  return candidate;
}

export function linkedTransfers(db: Db, spaceId: string, ids: string[], lock = false) {
  const query = db
    .select()
    .from(transfers)
    .where(
      and(
        eq(transfers.spaceId, spaceId),
        or(
          inArray(transfers.outflowTxnId, ids),
          inArray(transfers.inflowTxnId, ids),
          arrayOverlaps(transfers.feeTxnIds, ids),
        ),
      ),
    )
    .orderBy(asc(transfers.id));
  return lock ? query.for("update") : query;
}

export async function mergeState(db: Db, spaceId: string, ids: string[], lock = false) {
  const version = sql<string>`xmin::text`;
  const rows = await db
    .select({ ...getTableColumns(tx), version })
    .from(tx)
    .where(and(eq(tx.spaceId, spaceId), inArray(tx.id, ids)))
    .orderBy(asc(tx.id));
  const pairs = await linkedTransfers(db, spaceId, ids, lock);
  const parts = db
    .select({ ...getTableColumns(transactionSplits), version })
    .from(transactionSplits)
    .where(
      and(eq(transactionSplits.spaceId, spaceId), inArray(transactionSplits.transactionId, ids)),
    )
    .orderBy(asc(transactionSplits.id));
  const splits = await (lock ? parts.for("update") : parts);
  const links = db
    .select({ ...getTableColumns(transactionTags), version })
    .from(transactionTags)
    .where(and(eq(transactionTags.spaceId, spaceId), inArray(transactionTags.transactionId, ids)))
    .orderBy(asc(transactionTags.transactionId), asc(transactionTags.tagId));
  const tags = await (lock ? links.for("update") : links);
  const files = db
    .select({
      id: attachments.id,
      transactionId: attachments.transactionId,
      inboxItemId: attachments.inboxItemId,
      version,
    })
    .from(attachments)
    .where(and(eq(attachments.spaceId, spaceId), inArray(attachments.transactionId, ids)))
    .orderBy(asc(attachments.id));
  const documents = await (lock ? files.for("update") : files);
  const decisions = await relatedDecisions(db, spaceId, ids, lock);
  const r = rejectedTransfers;
  const refusals = db
    .select()
    .from(r)
    .where(and(eq(r.spaceId, spaceId), or(inArray(r.aId, ids), inArray(r.bId, ids))))
    .orderBy(asc(r.id));
  const rejections = await (lock ? refusals.for("update") : refusals);
  const s = transferSuggestions;
  const proposals = db
    .select()
    .from(s)
    .where(and(eq(s.spaceId, spaceId), or(inArray(s.aId, ids), inArray(s.bId, ids))))
    .orderBy(asc(s.id));
  const suggestions = await (lock ? proposals.for("update") : proposals);
  return { rows, pairs, splits, tags, documents, decisions, rejections, suggestions };
}

export type MergeState = Awaited<ReturnType<typeof mergeState>>;

export function relatedDecisions(db: Db, spaceId: string, ids: string[], lock = false) {
  const d = duplicateCandidates;
  const related = db
    .select()
    .from(d)
    .where(and(eq(d.spaceId, spaceId), or(inArray(d.aId, ids), inArray(d.bId, ids))))
    .orderBy(asc(d.id));
  return lock ? related.for("update") : related;
}
