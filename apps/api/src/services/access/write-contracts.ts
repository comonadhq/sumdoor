import type { Db } from "@sumdoor/db/queries/db";
import { sql } from "drizzle-orm";
import { z } from "zod";

import type { DomainEvent } from "../emission";

const rotation = z.object({
  inbox_slug: z.string(),
  rotated_at: z.iso.datetime({ precision: 6 }),
});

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
  const [row] = await db.execute(sql`
    select inbox_slug, to_char(rotated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as rotated_at
    from private.rotate_inbox_slug(${spaceId})
  `);
  if (!row) return null;
  const { inbox_slug, rotated_at } = rotation.parse(row);
  return {
    inboxSlug: inbox_slug,
    rotatedAt: new Date(rotated_at),
    event: rotationEvent(spaceId, rotated_at),
  };
}
