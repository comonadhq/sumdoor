import { TASK_PAYLOADS, type TaskPayload } from "@sumdoor/jobs";
import { snapshotKey } from "@sumdoor/ledger/balances";

import type { ExplicitJobContext } from "../../jobs/context";
import { balanceSnapshot } from "../snapshot-trigger";
import { detectTransfers, rebuildSpreads } from "../transfers";

export async function run(
  payload: TaskPayload<"ledger.detect_transfers">,
  ctx: ExplicitJobContext,
) {
  const { spaceId, to, transactionId, importBatchId } =
    TASK_PAYLOADS["ledger.detect_transfers"].parse(payload);
  if (to !== undefined)
    return { spaceId, rebuilt: await ctx.withTransaction((db) => rebuildSpreads(db, spaceId, to)) };
  const source = transactionId ? { transactionId } : importBatchId ? { importBatchId } : null;
  if (!source) return { spaceId, linked: 0, suggested: 0, replaced: 0, choices: 0 };
  const { snapshot, counts } = await ctx.withTransaction(async (db, record) => {
    const { events, inserted, replaced, choices, refresh } = await detectTransfers(
      db,
      spaceId,
      source,
    );
    if (events.length) record(spaceId, events);
    const linked = events.filter((event) => event.event === "transfer.linked").length;
    ctx.signal.throwIfAborted();
    return {
      snapshot: refresh ? await balanceSnapshot(db, spaceId) : null,
      counts: {
        linked,
        suggested: events.filter((event) => event.event === "transfer.suggested").length,
        inserted,
        replaced,
        choices: choices.length,
      },
    };
  });
  if (snapshot)
    await ctx.triggerTask("ledger.snapshot_balances", snapshot, {
      idempotencyKey: snapshotKey(spaceId, `transfer:${transactionId ?? importBatchId}`),
    });
  return { spaceId, ...counts };
}
