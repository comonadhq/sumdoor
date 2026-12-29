import { run } from "@sumdoor/api/jobs/rollup";
import { TASK_PAYLOADS } from "@sumdoor/jobs";
import { schemaTask } from "@trigger.dev/sdk";

import { dbConcurrencyLimit } from "../../queues";
import { runTriggerAmbientBody } from "../../trigger-context";

export const rollupTask = schemaTask({
  id: "analytics.rollup",
  schema: TASK_PAYLOADS["analytics.rollup"],
  concurrency: dbConcurrencyLimit,
  run: (payload, { signal, ctx }) =>
    runTriggerAmbientBody(
      {
        databaseUrl: process.env.DATABASE_URL,
        correlationId: ctx.run.id,
        apiInternalUrl: process.env.API_INTERNAL_URL ?? "",
        internalApiKey: process.env.INTERNAL_API_KEY ?? "",
        signal,
      },
      (job) => run(payload, job),
    ),
});
