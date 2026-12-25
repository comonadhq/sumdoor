import { listSpacesWithAccounts } from "@sumdoor/db/queries/balances";
import { assertAllChildrenSucceeded, type ChildOutcome, type TaskPayload } from "@sumdoor/jobs";
import { snapshotKey } from "@sumdoor/ledger/balances";

import { today } from "../../../api/today";
import type { ExplicitJobContext } from "../../jobs/context";

// Trigger.dev takes at most 1,000 runs in one batch: https://trigger.dev/docs/limits
const RUNS_PER_BATCH = 500;

export type SnapshotBalancesDailyOutput = { readonly date: string; readonly spaces: number };

/** Starts one run for each Space that holds an Account, and fails at the end when one of them failed (ADR 0005 D4). */
export async function run(
  _payload: TaskPayload<"ledger.snapshot_balances_daily">,
  ctx: ExplicitJobContext,
): Promise<SnapshotBalancesDailyOutput> {
  const date = today("Etc/UTC");
  const spaceIds = await ctx.withTransaction((tx) => listSpacesWithAccounts(tx));
  const outcomes: ChildOutcome[] = [];
  const failedEntityIds: string[] = [];
  for (let at = 0; at < spaceIds.length; at += RUNS_PER_BATCH) {
    const batch = await ctx.triggerChildrenAndWait(
      spaceIds.slice(at, at + RUNS_PER_BATCH).map((spaceId) => ({
        entityId: spaceId,
        id: "ledger.snapshot_balances",
        payload: { spaceId, date },
        idempotencyKey: snapshotKey(spaceId, date),
      })),
    );
    outcomes.push(...batch.outcomes);
    failedEntityIds.push(...batch.failedEntityIds);
  }
  for (const spaceId of failedEntityIds) {
    ctx.log.error({ event: "ledger.snapshot_balances_daily.space_failed", ids: { spaceId, date } });
  }
  assertAllChildrenSucceeded({ outcomes, failedEntityIds });
  ctx.log.info({
    event: "ledger.snapshot_balances_daily.completed",
    ids: { date, spaces: spaceIds.length },
  });
  return { date, spaces: spaceIds.length };
}
