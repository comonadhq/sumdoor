import { spacesWithAbsentSnapshots } from "@sumdoor/db/queries/fx_snapshots";
import { assertAllChildrenSucceeded, type TaskPayload } from "@sumdoor/jobs";

import type { ExplicitJobContext } from "../../jobs/context";

export type RetrySnapshotsOutput = { readonly date: string; readonly spaces: number };

/**
 * Starts one child for each Space that holds a Transaction with no FX snapshot, and waits for all.
 * A child that fails stops no other child, and the run fails at the end with each failed id (I10, ADR 0005 D4).
 */
export async function run(
  payload: TaskPayload<"ledger.retry_snapshots">,
  ctx: ExplicitJobContext,
): Promise<RetrySnapshotsOutput> {
  const spaceIds = await ctx.withTransaction(spacesWithAbsentSnapshots);
  const summary = await ctx.triggerChildrenAndWait(
    spaceIds.map((spaceId) => ({
      entityId: spaceId,
      id: "ledger.retry_snapshots_space",
      payload: { spaceId },
      idempotencyKey: `ledger.retry_snapshots_space:${spaceId}:${ctx.correlationId}`,
    })),
  );
  const output = { date: payload.date, spaces: spaceIds.length };
  if (summary.failedEntityIds.length > 0) {
    ctx.log.error({
      event: "ledger.retry_snapshots.failed",
      ids: { ...output, failed: summary.failedEntityIds },
    });
  }
  assertAllChildrenSucceeded(summary);
  ctx.log.info({ event: "ledger.retry_snapshots.completed", ids: output });
  return output;
}
