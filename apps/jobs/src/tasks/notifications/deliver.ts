import { deliver, MAX_ATTEMPTS } from "@sumdoor/api/jobs/notifications";
import { TASK_PAYLOADS } from "@sumdoor/jobs";
import { schemaTask } from "@trigger.dev/sdk";

import { dbConcurrencyLimit } from "../../queues";
import { runTriggerExplicitBody } from "../../trigger-context";

export const notificationDeliverTask = schemaTask({
  id: "notifications.deliver",
  schema: TASK_PAYLOADS["notifications.deliver"],
  retry: { maxAttempts: MAX_ATTEMPTS },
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
      (job) => deliver(payload, job),
    ),
});
