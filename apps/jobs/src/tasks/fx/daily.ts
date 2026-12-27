import type { ExplicitJobContext } from "@sumdoor/api/jobs/context";
import { type FetchLike, type FxDailyOutput, runFxDaily } from "@sumdoor/api/jobs/fx-daily";
import { TASK_PAYLOADS } from "@sumdoor/jobs";
import { schedules } from "@trigger.dev/sdk";

import { gatedCron } from "../../gated-cron";
import { dbConcurrencyLimit } from "../../queues";
import { runTriggerExplicitBody } from "../../trigger-context";

export function runFxDailyTask(
  payload: unknown,
  ctx: ExplicitJobContext,
  deps?: { readonly fetch?: FetchLike },
): Promise<FxDailyOutput> {
  return runFxDaily(TASK_PAYLOADS["fx.daily"].parse(payload), ctx, deps);
}

// Source: ADR 0005 D1, D4 (fx.daily at 17:30 CET behind gatedCron under shared db limit).
export const fxDailyTask = schedules.task(
  gatedCron({
    id: "fx.daily",
    cron: { pattern: "30 17 * * *", timezone: "Europe/Berlin" },
    concurrency: [{ total: 1 }, dbConcurrencyLimit],
    run: async (payload, { signal, ctx: { run } }) =>
      runTriggerExplicitBody(
        {
          databaseUrl: process.env.DATABASE_URL,
          correlationId: run.id,
          apiInternalUrl: process.env.API_INTERNAL_URL ?? "",
          internalApiKey: process.env.INTERNAL_API_KEY ?? "",
          signal: signal ?? new AbortController().signal,
        },
        (ctx) => runFxDailyTask(payload, ctx),
      ),
  }),
);
