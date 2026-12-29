import { and, eq } from "drizzle-orm";

import { activities, activityUndoReceipts } from "../schema";
import type { Db } from "./db";

function auditById(id: string) {
  return and(eq(activities.id, id), eq(activities.band, "audit"));
}

export async function activitySpaceId(db: Db, { id }: { id: string }) {
  const [row] = await db
    .select({ spaceId: activities.spaceId })
    .from(activities)
    .where(auditById(id));
  return row?.spaceId;
}

export async function undoSource(db: Db, spaceId: string, id: string) {
  const [row] = await db
    .select({
      id: activities.id,
      type: activities.type,
      undo: activities.undo,
      payload: activities.payload,
      receipt: activityUndoReceipts.activityId,
    })
    .from(activities)
    .leftJoin(
      activityUndoReceipts,
      and(
        eq(activityUndoReceipts.spaceId, activities.spaceId),
        eq(activityUndoReceipts.activityId, activities.id),
      ),
    )
    .where(and(eq(activities.spaceId, spaceId), auditById(id)));
  return row;
}

export async function reserveUndo(db: Db, spaceId: string, activityId: string) {
  const rows = await db
    .insert(activityUndoReceipts)
    .values({ spaceId, activityId })
    .onConflictDoNothing()
    .returning({ id: activityUndoReceipts.activityId });
  return rows.length === 1;
}
