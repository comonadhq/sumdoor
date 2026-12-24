import { absentSnapshotIds } from "@sumdoor/db/queries/fx_snapshots";
import type { TaskPayload } from "@sumdoor/jobs";

import type { ExplicitJobContext } from "../../jobs/context";
import { fillAbsentSnapshots } from "../fx";

const ROWS_PER_TRANSACTION = 200;

export type RetrySnapshotsSpaceOutput = { readonly spaceId: string; readonly filled: number };

/**
 * Gives an FX snapshot to each Transaction of the Space that lacks one and has a rate for its date (I10).
 * It reads the ids with no lock, then locks and writes each chunk of them in a transaction of its own.
 */
export async function run(
  payload: TaskPayload<"ledger.retry_snapshots_space">,
  ctx: ExplicitJobContext,
): Promise<RetrySnapshotsSpaceOutput> {
  const { spaceId } = payload;
  const ids = await ctx.withTransaction((db) => absentSnapshotIds(db, spaceId));
  let filled = 0;
  for (let at = 0; at < ids.length; at += ROWS_PER_TRANSACTION) {
    const chunk = ids.slice(at, at + ROWS_PER_TRANSACTION);
    filled += await ctx.withTransaction(async (db, recordEvents) => {
      const events = await fillAbsentSnapshots(db, spaceId, chunk);
      recordEvents(spaceId, events);
      return events.length;
    });
  }
  const output = { spaceId, filled };
  ctx.log.info({ event: "ledger.retry_snapshots_space.completed", ids: output });
  return output;
}
