import { run } from "@sumdoor/api/jobs/no-match-sweep";
import { TASK_PAYLOADS } from "@sumdoor/jobs";
import { schedules } from "@trigger.dev/sdk";

import { gatedCron } from "../../gated-cron";
import { dbConcurrencyLimit } from "../../queues";
import { runTriggerExplicitBody } from "../../trigger-context";

export const noMatchSweepTask = schedules.task(
  gatedCron({
    id: "inbox.no_match_sweep",
    cron: { pattern: "0 0 * * *", timezone: "UTC" },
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
        (job) => run(TASK_PAYLOADS["inbox.no_match_sweep"].parse(payload), job),
      ),
  }),
);
