import { listSpacesWithAccounts } from "@sumdoor/db/queries/balances";
import { assertAllChildrenSucceeded, type TaskPayload } from "@sumdoor/jobs";
import { snapshotKey } from "@sumdoor/ledger/balances";

import { today } from "../../../api/today";
import type { ExplicitJobContext } from "../../jobs/context";

export type SnapshotBalancesDailyOutput = { readonly date: string; readonly spaces: number };

/** Starts one run for each Space that holds an Account, and fails at the end when one of them failed (ADR 0005 D4). */
export async function run(
  _payload: TaskPayload<"ledger.snapshot_balances_daily">,
  ctx: ExplicitJobContext,
): Promise<SnapshotBalancesDailyOutput> {
  const date = today("Etc/UTC");
  const spaceIds = await ctx.withTransaction((tx) => listSpacesWithAccounts(tx));
  const summary = await ctx.triggerChildrenAndWait(
    spaceIds.map((spaceId) => ({
      entityId: spaceId,
      id: "ledger.snapshot_balances",
      payload: { spaceId, date },
      idempotencyKey: snapshotKey(spaceId, date),
    })),
  );
  for (const spaceId of summary.failedEntityIds) {
    ctx.log.error({ event: "ledger.snapshot_balances_daily.space_failed", ids: { spaceId, date } });
  }
  assertAllChildrenSucceeded(summary);
  ctx.log.info({
    event: "ledger.snapshot_balances_daily.completed",
    ids: { date, spaces: spaceIds.length },
  });
  return { date, spaces: spaceIds.length };
}
