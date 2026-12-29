import type { ExplicitJobContext } from "@sumdoor/api/jobs/context";
import { runMerge } from "@sumdoor/api/jobs/enrichment";
import { TASK_PAYLOADS } from "@sumdoor/jobs";
import { schemaTask } from "@trigger.dev/sdk";

import { dbConcurrencyLimit } from "../../queues";
import { runTriggerExplicitBody } from "../../trigger-context";

export function runApplyMergeTask(payload: unknown, job: ExplicitJobContext) {
  return runMerge(TASK_PAYLOADS["merchants.apply_merge"].parse(payload), job);
}

export const applyMergeTask = schemaTask({
  id: "merchants.apply_merge",
  schema: TASK_PAYLOADS["merchants.apply_merge"],
  concurrency: dbConcurrencyLimit,
  run: async (payload, { signal, ctx }) => {
    await runTriggerExplicitBody(
      {
        databaseUrl: process.env.DATABASE_URL,
        correlationId: ctx.run.id,
        apiInternalUrl: process.env.API_INTERNAL_URL ?? "",
        internalApiKey: process.env.INTERNAL_API_KEY ?? "",
        signal,
      },
      (job) => runApplyMergeTask(payload, job),
    );
  },
});
