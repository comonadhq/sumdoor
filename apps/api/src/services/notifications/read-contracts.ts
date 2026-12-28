import type { Db } from "@sumdoor/db/queries/db";
import { activities, activityUndoReceipts } from "@sumdoor/db/schema";
import type {
  LaneAActivityType,
  LaneBActivityType,
  LaneCActivityType,
} from "@sumdoor/db/vocabularies";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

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
) {
  const source = alias(activities, "source");
  const [later] = await db
    .select({ id: activities.id })
    .from(activities)
    .innerJoin(source, and(eq(source.spaceId, activities.spaceId), eq(source.id, activityId)))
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
        sql`(${activities.createdAt}, ${activities.id}) > (${source.createdAt}, ${source.id})`,
        isNull(activityUndoReceipts.activityId),
      ),
    )
    .limit(1);
  return later !== undefined;
}
