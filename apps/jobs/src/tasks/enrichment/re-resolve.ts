import { enrichmentEnabled, resolveDecision } from "@sumdoor/api/jobs/enrichment";
import { TASK_PAYLOADS } from "@sumdoor/jobs";
import { schemaTask } from "@trigger.dev/sdk";

import { dbConcurrencyLimit } from "../../queues";
import { runTriggerExplicitBody } from "../../trigger-context";

export const reResolveTask = schemaTask({
  id: "merchants.re_resolve",
  schema: TASK_PAYLOADS["merchants.re_resolve"],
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
      (job) => resolveDecision(payload, job),
    );
  },
});
