import { runFxDaily } from "@sumdoor/api/jobs/fx-daily";
import { schedules } from "@trigger.dev/sdk";

import { gatedCron } from "../../gated-cron";
import { dbConcurrencyLimit } from "../../queues";
import { runTriggerAmbientBody } from "../../trigger-context";

/** Extracts an ISO date from either a scheduled payload (`timestamp`) or a manual `{ date }` payload. */
export function resolveFxDailyRunDate(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  if ("date" in payload && typeof payload.date === "string") return payload.date;
  if ("timestamp" in payload && payload.timestamp instanceof Date) {
    return payload.timestamp.toISOString().slice(0, 10);
  }
  return undefined;
}

// Source: ADR 0005 D1, D4 (fx.daily at 17:30 CET behind gatedCron under shared db limit).
export const fxDailyTask = schedules.task(
  gatedCron({
    id: "fx.daily",
    cron: { pattern: "30 17 * * *", timezone: "Europe/Berlin" },
    concurrency: dbConcurrencyLimit,
    run: async (payload, { signal, ctx: { run } }) => {
      const date = resolveFxDailyRunDate(payload);
      return runTriggerAmbientBody(
        {
          databaseUrl: process.env.DATABASE_URL,
          correlationId: run.id,
          apiInternalUrl: process.env.API_INTERNAL_URL ?? "",
          internalApiKey: process.env.INTERNAL_API_KEY ?? "",
          signal: signal ?? new AbortController().signal,
        },
        (ctx) => runFxDaily(date === undefined ? {} : { date }, ctx),
      );
    },
  }),
);
