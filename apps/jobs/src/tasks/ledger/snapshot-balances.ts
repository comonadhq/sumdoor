import { run } from "@sumdoor/api/jobs/snapshot-balances";
import { TASK_PAYLOADS } from "@sumdoor/jobs";
import { schemaTask } from "@trigger.dev/sdk";

import { dbConcurrencyLimit } from "../../queues";
import { runTriggerAmbientBody } from "../../trigger-context";

export const snapshotBalancesTask = schemaTask({
  id: "ledger.snapshot_balances",
  schema: TASK_PAYLOADS["ledger.snapshot_balances"],
  concurrency: dbConcurrencyLimit,
  retry: { maxAttempts: 1 },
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
