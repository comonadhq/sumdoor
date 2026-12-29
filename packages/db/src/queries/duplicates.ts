import { and, eq, exists, isNotNull, isNull, sql } from "drizzle-orm";

import { duplicateCandidates, importBatches, transactions as tx } from "../schema";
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

export function duplicateSourceRows(db: Db, spaceId: string, source: DuplicateSource) {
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
  return db
    .select(columns)
    .from(tx)
    .where(and(eligible(spaceId), selected))
    .orderBy(tx.id)
    .for("share");
}

export type DuplicateLookup =
  | { mode: "preview"; importBatchId: string }
  | { mode: "detect"; importBatchId: string | undefined };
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
  { mode, importBatchId }: DuplicateLookup,
) {
  if (!rows.length) return [];
  const keys = rows.map(({ accountId, currency, amountMinor, bookedDate }, position) => ({
    position,
    accountId,
    currency,
    amountMinor,
    bookedDate,
  }));
  const query = db
    .select({ ...columns, position: sql<number>`source.position` })
    .from(tx)
    .innerJoin(
      sql`jsonb_to_recordset(${JSON.stringify(keys)}::jsonb) as source(
      position int, "accountId" uuid, currency char(3), "amountMinor" bigint, "bookedDate" date)`,
      sql`${tx.accountId}=source."accountId" and ${tx.currency}=source.currency
        and ${tx.amountMinor}=source."amountMinor"
        and ${tx.bookedDate} between source."bookedDate" - ${windowDays}::int and source."bookedDate" + ${windowDays}::int`,
    )
    .where(
      and(
        eligible(spaceId),
        importBatchId
          ? sql`${tx.importBatchId} is distinct from ${importBatchId}::uuid`
          : undefined,
      ),
    )
    .orderBy(sql`source.position`, tx.id);
  return mode === "detect" ? query.for("share", { of: tx }) : query;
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
