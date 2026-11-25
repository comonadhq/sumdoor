import { runFxDaily } from "@nech/api/jobs/fx-daily";
import { schedules } from "@trigger.dev/sdk";
import { gatedCron } from "../../gated-cron";
import { dbConcurrencyLimit } from "../../queues";
import { runTriggerAmbientBody } from "../../trigger-context";

// Source: ADR 0005 D1, D4 (fx.daily at 17:30 CET behind gatedCron under shared db limit).
export const fxDailyTask = schedules.task(
  gatedCron({
    id: "fx.daily",
    cron: { pattern: "30 17 * * *", timezone: "Europe/Berlin" },
    concurrency: dbConcurrencyLimit,
    run: async (payload, { signal }) => {
      const date = payload.timestamp.toISOString().slice(0, 10);
      return runTriggerAmbientBody(
        {
          databaseUrl: process.env.DATABASE_URL,
          apiInternalUrl: process.env.API_INTERNAL_URL ?? "",
          internalApiKey: process.env.INTERNAL_API_KEY ?? "",
          signal: signal ?? new AbortController().signal,
        },
        (ctx) => runFxDaily({ date }, ctx),
      );
    },
  }),
);
