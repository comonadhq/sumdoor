import { TASK_PAYLOADS, type TaskPayload } from "@sumdoor/jobs";

import type { ExplicitJobContext } from "../../jobs/context";

export const INGEST_PROCEDURE = "inbox.ingestEmail";

export async function run(payload: TaskPayload<"inbox.ingest">, ctx: ExplicitJobContext) {
  ctx.signal.throwIfAborted();
  await ctx.callApi(INGEST_PROCEDURE, TASK_PAYLOADS["inbox.ingest"].parse(payload));
}
