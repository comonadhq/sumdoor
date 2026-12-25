import { endUnfinishedRun, run } from "@sumdoor/api/jobs/recompute-base";
import { TASK_PAYLOADS, type TaskPayload } from "@sumdoor/jobs";
import { schemaTask } from "@trigger.dev/sdk";

import { dbConcurrencyLimit } from "../../queues";
import { runTriggerExplicitBody } from "../../trigger-context";

export const RECOMPUTE_MAX_DURATION_SECONDS = 3600;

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
export function endAfterFailure(
  payload: TaskPayload<"ledger.recompute_base">,
  correlationId: string,
): Promise<void> {
  return runTriggerExplicitBody(depsOf(correlationId, new AbortController().signal), (job) =>
    endUnfinishedRun(payload, job),
  );
}

export const recomputeBaseTask = schemaTask({
  id: "ledger.recompute_base",
  schema: TASK_PAYLOADS["ledger.recompute_base"],
  concurrency: dbConcurrencyLimit,
  maxDuration: RECOMPUTE_MAX_DURATION_SECONDS,
  retry: { maxAttempts: 1 },
  run: (payload, { signal, ctx }) =>
    runTriggerExplicitBody(depsOf(ctx.run.id, signal), (job) => run(payload, job)),
  onFailure: ({ payload, ctx }) => endAfterFailure(payload, ctx.run.id),
  onCancel: ({ payload, ctx }) => endAfterFailure(payload, ctx.run.id),
});
