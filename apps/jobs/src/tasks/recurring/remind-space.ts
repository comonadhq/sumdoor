import { remindSpace } from "@sumdoor/api/jobs/recurring";
import { TASK_PAYLOADS } from "@sumdoor/jobs";
import { schemaTask } from "@trigger.dev/sdk";

import { dbConcurrencyLimit } from "../../queues";
import { runTriggerExplicitBody } from "../../trigger-context";

export const remindSpaceTask = schemaTask({
  id: "recurring.remind_space",
  schema: TASK_PAYLOADS["recurring.remind_space"],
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
      (job) => remindSpace(payload, job),
    ),
});
