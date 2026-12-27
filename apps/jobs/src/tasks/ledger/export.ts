import { endUnfinishedRun, EXPORT_DURATION_SECONDS, run } from "@sumdoor/api/jobs/export";
import { TASK_PAYLOADS, type TaskPayload } from "@sumdoor/jobs";
import { schemaTask } from "@trigger.dev/sdk";

import { dbConcurrencyLimit } from "../../queues";
import { runTriggerExplicitBody } from "../../trigger-context";

function depsOf(correlationId: string, signal: AbortSignal) {
  return {
    databaseUrl: process.env.DATABASE_URL,
    correlationId,
    apiInternalUrl: process.env.API_INTERNAL_URL ?? "",
    internalApiKey: process.env.INTERNAL_API_KEY ?? "",
    signal,
  };
}

/** Writes the end of a run whose body failed or was cancelled before it could (ADR 0005 D1). */
function endAfterFailure(
  payload: TaskPayload<"ledger.export">,
  correlationId: string,
): Promise<void> {
  return runTriggerExplicitBody(depsOf(correlationId, new AbortController().signal), (job) =>
    endUnfinishedRun(payload, job),
  );
}

export const exportTask = schemaTask({
  id: "ledger.export",
  schema: TASK_PAYLOADS["ledger.export"],
  concurrency: dbConcurrencyLimit,
  maxDuration: EXPORT_DURATION_SECONDS,
  retry: { maxAttempts: 1 },
  run: (payload, { signal, ctx }) =>
    runTriggerExplicitBody(depsOf(ctx.run.id, signal), (job) => run(payload, job)),
  onFailure: ({ payload, ctx }) => endAfterFailure(payload, ctx.run.id),
  onCancel: ({ payload, ctx }) => endAfterFailure(payload, ctx.run.id),
});
