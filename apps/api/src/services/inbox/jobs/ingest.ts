import { processingInboxItem } from "@sumdoor/db/queries/inbox";
import { TASK_PAYLOADS, type TaskPayload } from "@sumdoor/jobs";

import type { ExplicitJobContext } from "../../jobs/context";

export const INGEST_PROCEDURE = "inbox.ingestEmail";

export async function run(payload: TaskPayload<"inbox.ingest">, ctx: ExplicitJobContext) {
  ctx.signal.throwIfAborted();
  const input = TASK_PAYLOADS["inbox.ingest"].parse(payload);
  const { spaceId, inboxItemId } = input;
  if (
    spaceId &&
    inboxItemId &&
    !(await ctx.withTransaction((db) => processingInboxItem(db, spaceId, inboxItemId)))
  )
    return;
  ctx.signal.throwIfAborted();
  await ctx.callApi(INGEST_PROCEDURE, input);
}
