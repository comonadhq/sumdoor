import { dispatch } from "@sumdoor/api/jobs/notifications";
import { TASK_PAYLOADS } from "@sumdoor/jobs";
import { schedules } from "@trigger.dev/sdk";

import { gatedCron } from "../../gated-cron";
import { dbConcurrencyLimit } from "../../queues";
import { runTriggerExplicitBody } from "../../trigger-context";

export const notificationDispatchTask = schedules.task(
  gatedCron({
    id: "notifications.dispatch",
    cron: { pattern: "*/5 * * * *", timezone: "UTC" },
    concurrency: dbConcurrencyLimit,
    retry: { maxAttempts: 1 },
    run: async (payload, { signal, ctx }) =>
      runTriggerExplicitBody(
        {
          databaseUrl: process.env.DATABASE_URL,
          correlationId: ctx.run.id,
          apiInternalUrl: process.env.API_INTERNAL_URL ?? "",
          internalApiKey: process.env.INTERNAL_API_KEY ?? "",
          signal,
        },
        (job) => dispatch(TASK_PAYLOADS["notifications.dispatch"].parse(payload), job),
      ),
  }),
);
