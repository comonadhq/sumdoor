import { run } from "@sumdoor/api/jobs/snapshot-balances-daily";
import { TASK_PAYLOADS } from "@sumdoor/jobs";
import { schedules } from "@trigger.dev/sdk";

import { gatedCron } from "../../gated-cron";
import { dbConcurrencyLimit } from "../../queues";
import { runTriggerExplicitBody } from "../../trigger-context";

export const snapshotBalancesDailyTask = schedules.task(
  gatedCron({
    id: "ledger.snapshot_balances_daily",
    cron: { pattern: "15 0 * * *", timezone: "Etc/UTC" },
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
        (job) => run(TASK_PAYLOADS["ledger.snapshot_balances_daily"].parse(payload), job),
      ),
  }),
);
