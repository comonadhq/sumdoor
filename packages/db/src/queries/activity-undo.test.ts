import { expect, test } from "bun:test";

import { activities } from "../schema";
import { openRoleTestDb } from "../test/roles";
import { activitySpaceId, reserveUndo, undoSource } from "./activity-undo";

test("[control:B09-S6-RECEIPT] reservation is unique in the source Space", async () => {
  const helper = await openRoleTestDb();
  try {
    const { owner, other } = await helper.seededPersonas();
    await helper.withRolledBackRole({ role: "authenticated", userId: owner.userId }, async (db) => {
      const id = crypto.randomUUID();
      const noticeId = crypto.randomUUID();
      const change = {
        spaceId: owner.spaceId,
        type: "transaction_updated",
        actorKind: "user" as const,
        actorId: owner.userId,
        dedupKey: id,
        correlationId: id,
        undo: { op: "transaction.revert" },
      };
      await db.insert(activities).values([
        { ...change, id, band: "audit", priority: 4 },
        {
          ...change,
          id: noticeId,
          band: "notify",
          priority: 2,
          userId: owner.userId,
          status: "unread",
        },
      ]);
      expect(await undoSource(db, owner.spaceId, noticeId)).toBeUndefined();
      expect(await activitySpaceId(db, { id: noticeId })).toBeUndefined();
      expect(await activitySpaceId(db, { id })).toBe(owner.spaceId);
      expect(await undoSource(db, other.spaceId, id)).toBeUndefined();
      expect((await undoSource(db, owner.spaceId, id))?.receipt).toBeNull();
      expect(await reserveUndo(db, owner.spaceId, id)).toBe(true);
      expect(await reserveUndo(db, owner.spaceId, id)).toBe(false);
      expect((await undoSource(db, owner.spaceId, id))?.receipt).toBe(id);
    });
  } finally {
    await helper.close();
  }
});
