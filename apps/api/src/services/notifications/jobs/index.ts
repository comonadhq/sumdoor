import { notificationDeliveries as deliveries } from "@sumdoor/db/schema";
import { assertAllChildrenSucceeded, type TaskPayload } from "@sumdoor/jobs";
import { and, eq, inArray, isNull, lte, sql } from "drizzle-orm";

import type { ExplicitJobContext } from "../../jobs/context";

export const SEND_PROCEDURE = "notifications.send";
export const MAX_ATTEMPTS = 1 + 5;

export function dueEmailLeader() {
  return and(
    eq(deliveries.channel, "email"),
    isNull(deliveries.combinedIntoId),
    inArray(deliveries.status, ["pending", "held", "sending"]),
    lte(deliveries.scheduledFor, sql`now()`),
  );
}

export async function dispatch(
  _payload: TaskPayload<"notifications.dispatch">,
  ctx: ExplicitJobContext,
) {
  const due = await ctx.withTransaction((db) =>
    db
      .select({ deliveryId: deliveries.id })
      .from(deliveries)
      .where(dueEmailLeader())
      .orderBy(deliveries.scheduledFor, deliveries.id),
  );
  if (!due.length) return;
  const summary = await ctx.triggerChildrenAndWait(
    due.map(({ deliveryId }) => ({
      entityId: deliveryId,
      id: "notifications.deliver",
      payload: { deliveryId },
      idempotencyKey: `notifications.deliver:${deliveryId}:${ctx.correlationId}`,
    })),
  );
  assertAllChildrenSucceeded(summary);
}

export async function deliver(
  payload: TaskPayload<"notifications.deliver">,
  ctx: ExplicitJobContext,
) {
  await ctx.callApi(SEND_PROCEDURE, payload);
  return payload;
}
