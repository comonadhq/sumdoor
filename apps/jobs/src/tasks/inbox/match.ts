import { run } from "@sumdoor/api/jobs/match";
import { TASK_PAYLOADS } from "@sumdoor/jobs";
import { schemaTask } from "@trigger.dev/sdk";

import { dbConcurrencyLimit } from "../../queues";
import { runTriggerExplicitBody } from "../../trigger-context";

export const matchTask = schemaTask({
  id: "inbox.match",
  schema: TASK_PAYLOADS["inbox.match"],
  concurrency: dbConcurrencyLimit,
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
