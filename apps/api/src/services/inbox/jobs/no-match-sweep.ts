import { inboxItems } from "@sumdoor/db/schema";
import type { TaskPayload } from "@sumdoor/jobs";
import { and, eq, lte, sql } from "drizzle-orm";

import type { ExplicitJobContext } from "../../jobs/context";

// Source: B19/S7 and DS-377. Bound the locks and audit writes in each transaction.
const batchSize = 100;

export async function run(
  _payload: TaskPayload<"inbox.no_match_sweep">,
  ctx: Pick<ExplicitJobContext, "withTransaction" | "signal">,
  now = new Date(),
) {
  const { spaceId, id, status, receivedAt } = inboxItems;
  const due = and(
    eq(status, "pending"),
    lte(receivedAt, sql`${now.toISOString()}::timestamptz - 90 * interval '24 hours'`),
  );
  for (;;) {
    ctx.signal.throwIfAborted();
    const more = await ctx.withTransaction(async (db, record) => {
      const rows = await db
        .select({ spaceId, id })
        .from(inboxItems)
        .where(due)
        .orderBy(receivedAt, id)
        .limit(batchSize)
        .for("update", { skipLocked: true });
      for (const row of rows) {
        ctx.signal.throwIfAborted();
        const [changed] = await db
          .update(inboxItems)
          .set({ status: "no_match" })
          .where(and(eq(spaceId, row.spaceId), eq(id, row.id), due))
          .returning({ id });
        if (changed)
          record(row.spaceId, [
            {
              event: "inbox.no_match",
              keyParts: [row.id],
              payload: { inboxItemId: row.id },
              undo: null,
            },
          ]);
      }
      return rows.length === batchSize;
    });
    if (!more) return;
  }
}
