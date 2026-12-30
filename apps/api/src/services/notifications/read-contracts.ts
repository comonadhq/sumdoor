import type { Db } from "@sumdoor/db/queries/db";
import { activities, activityUndoReceipts } from "@sumdoor/db/schema";
import type {
  LaneAActivityType,
  LaneBActivityType,
  LaneCActivityType,
} from "@sumdoor/db/vocabularies";
import { and, asc, desc, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";

/** Looks up edits by the first key part, the row UUID, for a creation. */
export async function hasRowActivity(
  db: Db,
  spaceId: string,
  id: string,
  types: readonly (LaneAActivityType | LaneBActivityType | LaneCActivityType)[],
) {
  const [row] = await db
    .select({ id: activities.id })
    .from(activities)
    .where(
      and(
        eq(activities.spaceId, spaceId),
        eq(activities.band, "audit"),
        inArray(activities.type, [...types]),
        sql`split_part(${activities.dedupKey}, ':', 1) = ${id}`,
      ),
    )
    .limit(1);
  return row !== undefined;
}

export async function hasLaterAliasAssignment(
  db: Db,
  spaceId: string,
  activityId: string,
  aliasId: string,
  aliasRevision: string | undefined,
) {
  const revision = sql`${activities.payload} #>> '{alias,revision}'`;
  const [later] = await db
    .select({ id: activities.id })
    .from(activities)
    .leftJoin(
      activityUndoReceipts,
      and(
        eq(activityUndoReceipts.spaceId, activities.spaceId),
        eq(activityUndoReceipts.activityId, activities.id),
      ),
    )
    .where(
      and(
        eq(activities.spaceId, spaceId),
        eq(activities.band, "audit"),
        eq(activities.type, "merchant_assigned"),
        sql`${activities.payload} #>> '{alias,id}' = ${aliasId}`,
        ne(activities.id, activityId),
        aliasRevision === undefined
          ? undefined
          : sql`case when ${revision} ~ '^[0-9]+$'
              then (${revision})::numeric > ${aliasRevision}::numeric
              else false end`,
        isNull(activityUndoReceipts.activityId),
      ),
    )
    .limit(1);
  return later !== undefined;
}

export async function submittedTransaction(db: Db, spaceId: string, submissionId: string) {
  const [row] = await db
    .select({ id: sql<string | null>`${activities.payload}->>'transactionId'` })
    .from(activities)
    .where(
      and(
        eq(activities.spaceId, spaceId),
        eq(activities.type, "merchant_submitted"),
        eq(activities.band, "audit"),
        eq(activities.dedupKey, submissionId),
      ),
    )
    .limit(1);
  return row?.id ?? null;
}

export async function latestUnmatchedAttachment(
  db: Db,
  spaceId: string,
  inboxItemId: string,
  transactionId: string,
) {
  const [last] = await db
    .select({ attachmentId: sql<string | null>`${activities.payload}->>'attachmentId'` })
    .from(activities)
    .where(
      and(
        eq(activities.spaceId, spaceId),
        eq(activities.band, "audit"),
        eq(activities.type, "receipt_unmatched"),
        or(
          sql`${activities.payload}->>'inboxItemId' = ${inboxItemId}`,
          sql`${activities.payload}->>'transactionId' = ${transactionId}`,
        ),
      ),
    )
    .orderBy(desc(activities.createdAt), desc(activities.id))
    .limit(1);
  return last?.attachmentId;
}

export async function mergedMerchantWinners(
  db: Db,
  spaceId: string,
  ids: string[],
  lookup: "losers" | "equivalents" = "losers",
) {
  if (!ids.length) return new Map<string, string>();
  const scope = and(
    eq(activities.spaceId, spaceId),
    eq(activities.band, "audit"),
    eq(activities.type, "merchant_merged"),
    eq(activities.actorKind, "platform"),
  );
  const winnerId = sql<string>`${activities.payload}->>'winnerId'`;
  const losers = inArray(activities.dedupKey, ids);
  const matches =
    lookup === "losers"
      ? losers
      : or(
          inArray(winnerId, ids),
          inArray(winnerId, db.select({ winnerId }).from(activities).where(and(scope, losers))),
        );
  const rows = await db
    .select({ loserId: activities.dedupKey, winnerId })
    .from(activities)
    .where(and(scope, matches));
  return new Map(rows.map(({ loserId, winnerId }) => [loserId, winnerId]));
}

export function mergeBatches(
  db: Db,
  loserId: string,
  winnerId: string,
  limit: number,
  afterId?: string,
) {
  return db
    .select({
      id: activities.id,
      spaceId: activities.spaceId,
      correlationId: activities.correlationId,
      dedupKey: activities.dedupKey,
      payload: activities.payload,
    })
    .from(activities)
    .where(
      and(
        eq(activities.type, "transactions_enriched"),
        eq(activities.band, "audit"),
        eq(activities.actorKind, "system"),
        eq(activities.door, "job"),
        sql`${activities.dedupKey} like ${loserId + ":" + winnerId + ":%"}`,
        afterId ? gt(activities.id, afterId) : undefined,
      ),
    )
    .orderBy(asc(activities.id))
    .limit(limit);
}

export const RECONNECT = z.object({
  matched: z.int().nonnegative(),
  leftover: z.int().nonnegative(),
  accountsRebound: z.int().nonnegative(),
});

export async function latestReconnect(db: Db, spaceId: string) {
  const [notice] = await db
    .select({ payload: activities.payload })
    .from(activities)
    .where(
      and(
        eq(activities.spaceId, spaceId),
        eq(activities.band, "notify"),
        eq(activities.type, "relink_merged"),
      ),
    )
    .orderBy(desc(activities.createdAt), desc(activities.id))
    .limit(1);
  return notice ? RECONNECT.parse(notice.payload) : null;
}

export function notifyRows(db: Db, spaceId: string) {
  return db
    .select({
      activityId: activities.id,
      type: activities.type,
      status: activities.status,
      group: activities.groupId,
      createdAt: activities.createdAt,
      transactionId: sql<unknown>`${activities.payload}->>'transactionId'`,
      jobId: sql<unknown>`${activities.payload}->>'jobId'`,
    })
    .from(activities)
    .where(and(eq(activities.spaceId, spaceId), eq(activities.band, "notify")))
    .orderBy(desc(activities.createdAt), desc(activities.id));
}
