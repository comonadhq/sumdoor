import { TASK_PAYLOADS, type TaskPayload } from "@sumdoor/jobs";

import type { ExplicitJobContext } from "../../jobs/context";
import { detectDuplicates } from "../duplicates";

export async function run(input: TaskPayload<"ledger.detect_duplicates">, ctx: ExplicitJobContext) {
  const payload = TASK_PAYLOADS["ledger.detect_duplicates"].parse(input);
  const { spaceId, transactionId, importBatchId, syncRunId } = payload;
  if (syncRunId) return payload;
  const source = transactionId ? { transactionId } : importBatchId ? { importBatchId } : null;
  if (!source) throw new Error("Missing duplicate source");
  await ctx.withTransaction(async (db, record) => {
    ctx.signal.throwIfAborted();
    const events = await detectDuplicates(db, spaceId, source);
    if (events.length) record(spaceId, events);
    ctx.signal.throwIfAborted();
  });
  return payload;
}
