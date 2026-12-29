import { TASK_PAYLOADS, type TaskPayload } from "@sumdoor/jobs";

import type { ExplicitJobContext } from "../../jobs/context";
import { match } from "../match";

function searchFor({
  inboxItemId,
  transactionId,
  importBatchId,
  syncRunId,
}: TaskPayload<"inbox.match">) {
  if (inboxItemId) return { inboxItemId };
  if (transactionId) return { source: { transactionId } };
  if (importBatchId) return { source: { importBatchId } };
  if (syncRunId) return { source: { syncRunId } };
  throw new Error("Missing match source");
}

export async function run(payload: TaskPayload<"inbox.match">, ctx: ExplicitJobContext) {
  const input = TASK_PAYLOADS["inbox.match"].parse(payload);
  const { spaceId } = input;
  ctx.signal.throwIfAborted();
  await ctx.withTransaction(async (db, record) => {
    const events = await match(db, spaceId, searchFor(input));
    ctx.signal.throwIfAborted();
    if (events?.length) record(spaceId, events);
  });
  return { spaceId };
}
