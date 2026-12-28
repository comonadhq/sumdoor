import { spaces } from "@sumdoor/db";
import type { Db } from "@sumdoor/db/queries/db";
import { eq, sql } from "drizzle-orm";

import type { DomainEvent } from "../emission";

function rotationEvent(spaceId: string, rotatedAt: string) {
  return {
    event: "inbox.address_rotated",
    keyParts: [spaceId, rotatedAt],
    payload: { rotatedAt },
  } as const satisfies DomainEvent;
}

export async function rotateInboxAddress(
  db: Db,
  spaceId: string,
): Promise<{
  readonly inboxSlug: string;
  readonly rotatedAt: Date;
  readonly event: ReturnType<typeof rotationEvent>;
} | null> {
  const target = eq(spaces.id, spaceId);
  const [space] = await db.select({ id: spaces.id }).from(spaces).where(target).for("update");
  if (!space) return null;

  const [updated] = await db
    .update(spaces)
    .set({
      inboxSlug: sql`private.allocate_inbox_slug()`,
      inboxSlugRotatedAt: sql`greatest(now(), ${spaces.inboxSlugRotatedAt} + interval '1 millisecond')`,
    })
    .where(target)
    .returning({ inboxSlug: spaces.inboxSlug, rotatedAt: spaces.inboxSlugRotatedAt });
  if (!updated?.rotatedAt) throw new Error("Inbox rotation did not stamp the locked Space");
  const rotatedAt = new Date(updated.rotatedAt);
  return {
    inboxSlug: updated.inboxSlug,
    rotatedAt,
    event: rotationEvent(space.id, rotatedAt.toISOString()),
  };
}
