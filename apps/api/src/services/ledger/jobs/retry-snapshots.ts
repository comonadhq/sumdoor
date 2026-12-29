import { spacesWithAbsentSnapshots } from "@sumdoor/db/queries/fx_snapshots";
import { needsSpreadRebuild, spacesWithConversions } from "@sumdoor/db/queries/transfers";
import { assertAllChildrenSucceeded, type TaskPayload } from "@sumdoor/jobs";

import { baseCurrency } from "../../access/read-contracts";
import type { ExplicitJobContext } from "../../jobs/context";

export type RetrySnapshotsOutput = { readonly date: string; readonly spaces: number };

export async function run(
  payload: TaskPayload<"ledger.retry_snapshots">,
  ctx: ExplicitJobContext,
): Promise<RetrySnapshotsOutput> {
  const children = await ctx.withTransaction(async (db) => {
    const spaceIds = await spacesWithAbsentSnapshots(db);
    const snapshots = spaceIds.map((spaceId) => ({
      entityId: spaceId,
      id: "ledger.retry_snapshots_space",
      payload: { spaceId },
      idempotencyKey: `ledger.retry_snapshots_space:${spaceId}:${ctx.correlationId}`,
    }));
    const spreads = [];
    for (const spaceId of await spacesWithConversions(db)) {
      const base = await baseCurrency(db, spaceId);
      if (!base || !(await needsSpreadRebuild(db, spaceId, base.code, payload.date))) continue;
      spreads.push({
        entityId: spaceId,
        id: "ledger.detect_transfers",
        payload: { spaceId, to: base.code },
        idempotencyKey: `ledger.detect_transfers:${spaceId}:${payload.date}:${ctx.correlationId}`,
      });
    }
    return [...snapshots, ...spreads];
  });
  const summary = await ctx.triggerChildrenAndWait(children);
  const output = {
    date: payload.date,
    spaces: new Set(children.map((child) => child.entityId)).size,
  };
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
