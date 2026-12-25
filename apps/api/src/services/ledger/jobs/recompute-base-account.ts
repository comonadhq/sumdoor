import {
  lockOpenBaseCurrencyRun,
  recordBaseCurrencyRunProgress,
} from "@sumdoor/db/queries/base_currency_runs";
import { transactionIdsAfter } from "@sumdoor/db/queries/base_currency_snapshots";
import type { TaskPayload } from "@sumdoor/jobs";

import type { ExplicitJobContext } from "../../jobs/context";
import { recomputeSnapshots } from "../fx";
import { UnconvertibleTransactionsError } from "./retry-snapshots-space";

const ROWS_PER_TRANSACTION = 200;

export type RecomputeBaseAccountOutput = {
  readonly runId: string;
  readonly accountId: string;
  readonly recomputed: number;
};

/** Stops a child, or the end of a run, whose run row is no longer `running` (ADR 0005 D1). */
export class RecomputeRunEndedError extends Error {
  override readonly name = "RecomputeRunEndedError";

  constructor(readonly runId: string) {
    super(`The recompute run ${runId} is not open`);
  }
}

/**
 * Takes the snapshot of each unlocked Transaction of one Account again, in the new Base currency of the run.
 * Each chunk holds the run open and its rows locked until it commits, then a second transaction adds the rows that changed to the progress, so a second attempt counts no row twice (ADR 0012 D2).
 */
export async function run(
  payload: TaskPayload<"ledger.recompute_base_account">,
  ctx: ExplicitJobContext,
): Promise<RecomputeBaseAccountOutput> {
  const { runId, accountId } = payload;
  const failed: string[] = [];
  let recomputed = 0;
  let after: string | null = null;
  for (;;) {
    ctx.signal.throwIfAborted();
    const chunk = await ctx.withTransaction(async (db) => {
      const open = await lockOpenBaseCurrencyRun(db, runId, "key share");
      if (open === null) throw new RecomputeRunEndedError(runId);
      const page = { spaceId: open.spaceId, accountId, after, limit: ROWS_PER_TRANSACTION };
      const ids = await transactionIdsAfter(db, page);
      const result = await recomputeSnapshots(db, open.spaceId, open.to, ids);
      return { ...result, last: ids.at(-1) ?? null };
    });
    if (chunk.last === null) break;
    await ctx.withTransaction((db) => recordBaseCurrencyRunProgress(db, runId, chunk.changed));
    recomputed += chunk.recomputed;
    failed.push(...chunk.unconvertibleIds);
    after = chunk.last;
  }
  const output = { runId, accountId, recomputed };
  if (failed.length > 0) {
    ctx.log.error({ event: "ledger.recompute_base_account.failed", ids: { ...output, failed } });
    throw new UnconvertibleTransactionsError(failed);
  }
  ctx.log.info({ event: "ledger.recompute_base_account.completed", ids: output });
  return output;
}
