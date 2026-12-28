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
      await db
        .insert(activities)
        .values({
          id,
          spaceId: owner.spaceId,
          type: "transaction_updated",
          band: "audit",
          priority: 4,
          actorKind: "user",
          actorId: owner.userId,
          dedupKey: id,
          correlationId: id,
        });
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
