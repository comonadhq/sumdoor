import type { Db } from "@sumdoor/db/queries/db";
import { activities } from "@sumdoor/db/schema";
import type {
  LaneAActivityType,
  LaneBActivityType,
  LaneCActivityType,
} from "@sumdoor/db/vocabularies";
import { and, eq, inArray, sql } from "drizzle-orm";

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
