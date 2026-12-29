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
