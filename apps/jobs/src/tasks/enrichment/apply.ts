import { endUnfinishedRun, run } from "@sumdoor/api/jobs/apply";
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
  payload: TaskPayload<"rules.apply">,
  correlationId: string,
  reason: "execution_failed" | "cancelled",
): Promise<void> {
  return runTriggerExplicitBody(depsOf(correlationId, new AbortController().signal), (job) =>
    endUnfinishedRun(payload, job, reason),
  );
}

export const applyTask = schemaTask({
  id: "rules.apply",
  schema: TASK_PAYLOADS["rules.apply"],
  concurrency: dbConcurrencyLimit,
  retry: { maxAttempts: 1 },
  run: (payload, { signal, ctx }) =>
    runTriggerExplicitBody(depsOf(ctx.run.id, signal), (job) => run(payload, job)),
  onFailure: ({ payload, ctx }) => endAfterFailure(payload, ctx.run.id, "execution_failed"),
  onCancel: ({ payload, ctx }) => endAfterFailure(payload, ctx.run.id, "cancelled"),
});
