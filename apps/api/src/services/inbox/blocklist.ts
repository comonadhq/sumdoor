import type { Db } from "@sumdoor/db/queries/db";
import { inboxBlocklist as blocks } from "@sumdoor/db/schema";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import type { DomainEvent } from "../emission";

export const SENDER_BLOCK = z.strictObject({
  senderPattern: z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .refine(
      (pattern) =>
        z.email().safeParse(pattern.startsWith("@") ? "sender" + pattern : pattern).success,
    ),
  blocked: z.boolean(),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine((value) => !value.includes("\u0000"))
    .optional(),
});

export async function setSenderBlock(
  db: Db,
  spaceId: string,
  input: z.output<typeof SENDER_BLOCK>,
) {
  const { blocked, senderPattern } = input;
  const reason = input.reason ?? null;
  const [changed] = blocked
    ? await db
        .insert(blocks)
        .values({ spaceId, senderPattern, reason })
        .onConflictDoUpdate({
          target: [blocks.spaceId, blocks.senderPattern],
          set: { reason },
          setWhere: sql`${blocks.reason} is distinct from ${reason}`,
        })
        .returning({ id: blocks.id })
    : await db
        .delete(blocks)
        .where(and(eq(blocks.spaceId, spaceId), eq(blocks.senderPattern, senderPattern)))
        .returning({ id: blocks.id });
  const events: DomainEvent[] = changed
    ? [
        {
          event: "inbox.sender_block_changed",
          keyParts: [changed.id, crypto.randomUUID()],
          payload: { blockId: changed.id, blocked },
        },
      ]
    : [];
  return { events, result: { blocked, senderPattern } };
}
