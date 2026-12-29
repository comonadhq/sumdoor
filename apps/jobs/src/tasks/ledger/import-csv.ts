import { endUnfinishedRun, IMPORT_DURATION_SECONDS, run } from "@sumdoor/api/jobs/import-csv";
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

function endAfterFailure(
  payload: TaskPayload<"ledger.import_csv">,
  correlationId: string,
): Promise<void> {
  return runTriggerExplicitBody(depsOf(correlationId, new AbortController().signal), (job) =>
    endUnfinishedRun(payload, job),
  );
}

export const importCsvTask = schemaTask({
  id: "ledger.import_csv",
  schema: TASK_PAYLOADS["ledger.import_csv"],
  concurrency: dbConcurrencyLimit,
  maxDuration: IMPORT_DURATION_SECONDS,
  retry: { maxAttempts: 1 },
  run: (payload, { signal, ctx }) =>
    runTriggerExplicitBody(depsOf(ctx.run.id, signal), async (job) => {
      await run(payload, job);
      return { importBatchId: payload.importBatchId };
    }),
  onFailure: ({ payload, ctx }) => endAfterFailure(payload, ctx.run.id),
  onCancel: ({ payload, ctx }) => endAfterFailure(payload, ctx.run.id),
});
