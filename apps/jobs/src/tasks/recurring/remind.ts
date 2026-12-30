import { remind } from "@sumdoor/api/jobs/recurring";
import { TASK_PAYLOADS } from "@sumdoor/jobs";
import { schedules } from "@trigger.dev/sdk";

import { gatedCron } from "../../gated-cron";
import { dbConcurrencyLimit } from "../../queues";
import { runTriggerExplicitBody } from "../../trigger-context";

export const remindTask = schedules.task(
  gatedCron({
    id: "recurring.remind",
    cron: { pattern: "0 * * * *", timezone: "UTC" },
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
        (job) => remind(TASK_PAYLOADS["recurring.remind"].parse(payload), job),
      ),
  }),
);
