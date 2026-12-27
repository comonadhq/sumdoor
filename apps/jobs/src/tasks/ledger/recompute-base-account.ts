import { run } from "@sumdoor/api/jobs/recompute-base-account";
import { TASK_PAYLOADS } from "@sumdoor/jobs";
import { schemaTask } from "@trigger.dev/sdk";

import { dbConcurrencyLimit } from "../../queues";
import { runTriggerExplicitBody } from "../../trigger-context";
import { RECOMPUTE_MAX_DURATION_SECONDS } from "./recompute-base";

export const recomputeBaseAccountTask = schemaTask({
  id: "ledger.recompute_base_account",
  schema: TASK_PAYLOADS["ledger.recompute_base_account"],
  concurrency: dbConcurrencyLimit,
  maxDuration: RECOMPUTE_MAX_DURATION_SECONDS,
  run: (payload, { signal, ctx }) =>
    runTriggerExplicitBody(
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
