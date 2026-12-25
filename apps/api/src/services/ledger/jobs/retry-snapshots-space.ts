import { absentSnapshotIds } from "@sumdoor/db/queries/fx_snapshots";
import type { TaskPayload } from "@sumdoor/jobs";

import type { ExplicitJobContext } from "../../jobs/context";
import { fillAbsentSnapshots } from "../fx";

const ROWS_PER_TRANSACTION = 200;

export type RetrySnapshotsSpaceOutput = { readonly spaceId: string; readonly filled: number };

/** Names each Transaction of a Space whose amount does not convert into the Base currency (I10). */
export class UnconvertibleTransactionsError extends Error {
  override readonly name = "UnconvertibleTransactionsError";

  constructor(readonly transactionIds: readonly string[]) {
    super(`Transactions with an amount that does not convert: ${transactionIds.join(", ")}`);
  }
}

/**
 * Gives an FX snapshot to each Transaction of the Space that lacks one and has a rate for its date (I10).
 * It reads the ids with no lock, then locks and writes each chunk of them in a transaction of its own.
 * A row that does not convert stops no other row, and the run fails at the end with each such id.
 */
export async function run(
  payload: TaskPayload<"ledger.retry_snapshots_space">,
  ctx: ExplicitJobContext,
): Promise<RetrySnapshotsSpaceOutput> {
  const { spaceId } = payload;
  const ids = await ctx.withTransaction((db) => absentSnapshotIds(db, spaceId));
  const failed: string[] = [];
  let filled = 0;
  for (let at = 0; at < ids.length; at += ROWS_PER_TRANSACTION) {
    const chunk = ids.slice(at, at + ROWS_PER_TRANSACTION);
    const { events, unconvertibleIds } = await ctx.withTransaction(async (db, recordEvents) => {
      const result = await fillAbsentSnapshots(db, spaceId, chunk);
      recordEvents(spaceId, result.events);
      return result;
    });
    filled += events.length;
    failed.push(...unconvertibleIds);
  }
  const output = { spaceId, filled };
  if (failed.length > 0) {
    ctx.log.error({ event: "ledger.retry_snapshots_space.failed", ids: { ...output, failed } });
    throw new UnconvertibleTransactionsError(failed);
  }
  ctx.log.info({ event: "ledger.retry_snapshots_space.completed", ids: output });
  return output;
}
