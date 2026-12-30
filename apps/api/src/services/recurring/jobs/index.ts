import { assertAllChildrenSucceeded, type ChildOutcome, type TaskPayload } from "@sumdoor/jobs";

import { type Today, today } from "../../../api/today";
import { timeZone } from "../../access/read-contracts";
import type { ExplicitJobContext } from "../../jobs/context";
import { detectSeries } from "../detection";
import { reminderSpaces } from "../read-contracts";
import { reminderEvents } from "../reminders";

export async function detectRecurring(
  payload: TaskPayload<"recurring.detect">,
  ctx: ExplicitJobContext,
) {
  const { spaceId, transactionId, importBatchId } = payload;
  const source = transactionId ? { transactionId } : importBatchId ? { importBatchId } : "history";
  await ctx.withTransaction(async (db, record) => {
    ctx.signal.throwIfAborted();
    const asOf = today(await timeZone(db, spaceId));
    const events = await detectSeries(db, spaceId, asOf, source);
    if (events.length) record(spaceId, events);
    ctx.signal.throwIfAborted();
  });
  return payload;
}

export async function remindSpace(
  { spaceId }: TaskPayload<"recurring.remind_space">,
  ctx: ExplicitJobContext,
  day: Today = today,
) {
  await ctx.withTransaction(async (db, record) => {
    ctx.signal.throwIfAborted();
    const asOf = day(await timeZone(db, spaceId));
    const changes = await detectSeries(db, spaceId, asOf, "daily");
    const due = await reminderEvents(db, spaceId, asOf);
    if (changes.length || due.length) record(spaceId, [...changes, ...due]);
    ctx.signal.throwIfAborted();
  });
  return { spaceId };
}

export async function remind(_input: TaskPayload<"recurring.remind">, ctx: ExplicitJobContext) {
  const failedEntityIds: string[] = [];
  const outcomes: ChildOutcome[] = [];
  let after: string | undefined;
  for (;;) {
    ctx.signal.throwIfAborted();
    const page = await ctx.withTransaction((db) => reminderSpaces(db, after));
    if (!page.length) break;
    after = page.at(-1);
    const summary = await ctx.triggerChildrenAndWait(
      page.map((spaceId) => ({
        id: "recurring.remind_space",
        entityId: spaceId,
        payload: { spaceId },
        idempotencyKey: `recurring.remind_space:${spaceId}:${ctx.correlationId}`,
      })),
    );
    failedEntityIds.push(...summary.failedEntityIds);
    outcomes.push(...summary.outcomes.filter((outcome) => !outcome.ok));
  }
  assertAllChildrenSucceeded({ failedEntityIds, outcomes });
}
