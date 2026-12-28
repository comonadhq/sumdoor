import { enrichmentEnabled, runTrigger } from "@sumdoor/api/jobs/enrichment";
import { enrichmentRun } from "@sumdoor/jobs";
import { schemaTask } from "@trigger.dev/sdk";

import { dbConcurrencyLimit } from "../../queues";
import { runTriggerExplicitBody } from "../../trigger-context";

export const enrichTask = schemaTask({
  id: "ledger.enrich",
  schema: enrichmentRun,
  concurrency: dbConcurrencyLimit,
  run: async (payload, { signal, ctx }) => {
    if (!enrichmentEnabled()) return;
    await runTriggerExplicitBody(
      {
        databaseUrl: process.env.DATABASE_URL,
        correlationId: ctx.run.id,
        apiInternalUrl: process.env.API_INTERNAL_URL ?? "",
        internalApiKey: process.env.INTERNAL_API_KEY ?? "",
        signal,
      },
      (job) => runTrigger(payload, job),
    );
  },
});
