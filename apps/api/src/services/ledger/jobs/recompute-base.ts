import {
  completeBaseCurrencyRun,
  failBaseCurrencyRun,
  failStaleBaseCurrencyRun,
  findBaseCurrencyRun,
  hasOpenBaseCurrencyRun,
  insertOpenBaseCurrencyRun,
  insertRefusedBaseCurrencyRun,
  lockOpenBaseCurrencyRun,
} from "@sumdoor/db/queries/base_currency_runs";
import {
  accountIdsWithTransactions,
  countSnapshotRows,
  lockedSnapshotIds,
  unlockedIdsOutside,
} from "@sumdoor/db/queries/base_currency_snapshots";
import type { Db } from "@sumdoor/db/queries/db";
import {
  lockSpaceForSwitch,
  writeSpaceBaseCurrency,
} from "@sumdoor/db/queries/space_base_currency";
import type { BaseCurrencyRunStatus } from "@sumdoor/db/vocabularies";
import { assertAllChildrenSucceeded, type TaskPayload } from "@sumdoor/jobs";

import { baseCurrency } from "../../access/read-contracts";
import type { ExplicitJobContext } from "../../jobs/context";
import { recomputeSnapshots } from "../fx";
import { RecomputeRunEndedError } from "./recompute-base-account";
import { UnconvertibleTransactionsError } from "./retry-snapshots-space";

const ROWS_PER_STATEMENT = 200;

type RecomputeBasePayload = TaskPayload<"ledger.recompute_base">;

type RunIds = { readonly runId: string; readonly spaceId: string };

export type RecomputeRefusal = "recompute_open" | "base_currency_changed";

export type RecomputeBaseOutput = RunIds &
  (
    | {
        readonly outcome: "completed";
        readonly to: string;
        readonly rowsRecomputed: number;
        readonly rowsLocked: number;
        readonly lockedIds: readonly string[];
      }
    | { readonly outcome: "refused"; readonly reason: RecomputeRefusal }
    | { readonly outcome: "redelivered"; readonly status: BaseCurrencyRunStatus }
  );

type Start =
  | { readonly kind: "started"; readonly accountIds: readonly string[] }
  | { readonly kind: "refused"; readonly reason: RecomputeRefusal }
  | { readonly kind: "redelivered"; readonly status: BaseCurrencyRunStatus };

async function startRun(db: Db, payload: RecomputeBasePayload): Promise<Start> {
  const { runId, spaceId, from, to } = payload;
  if (!(await lockSpaceForSwitch(db, spaceId))) throw new Error(`There is no Space ${spaceId}`);
  const earlier = await findBaseCurrencyRun(db, runId);
  if (earlier !== null) {
    if (earlier.spaceId !== spaceId) throw new Error(`Run ${runId} belongs to another Space`);
    return { kind: "redelivered", status: earlier.status };
  }
  const base = await baseCurrency(db, spaceId);
  if (base === null) throw new Error(`Space ${spaceId} has no Base currency`);
  await failStaleBaseCurrencyRun(db, spaceId);
  const run = { id: runId, spaceId, from: base.code, to };
  if (await hasOpenBaseCurrencyRun(db, spaceId)) {
    await insertRefusedBaseCurrencyRun(db, run);
    return { kind: "refused", reason: "recompute_open" };
  }
  if (base.code !== from) {
    await insertRefusedBaseCurrencyRun(db, run);
    return { kind: "refused", reason: "base_currency_changed" };
  }
  const { rowsToSnapshot } = await countSnapshotRows(db, spaceId);
  await insertOpenBaseCurrencyRun(db, { ...run, rowsTotal: rowsToSnapshot });
  return { kind: "started", accountIds: await accountIdsWithTransactions(db, spaceId) };
}

async function switchBaseCurrency(db: Db, { runId, spaceId, to }: RecomputeBasePayload) {
  await lockSpaceForSwitch(db, spaceId);
  if ((await lockOpenBaseCurrencyRun(db, runId, "update")) === null) {
    throw new RecomputeRunEndedError(runId);
  }
  const remaining = await unlockedIdsOutside(db, spaceId, to);
  const unconvertibleIds: string[] = [];
  for (let at = 0; at < remaining.length; at += ROWS_PER_STATEMENT) {
    const chunk = remaining.slice(at, at + ROWS_PER_STATEMENT);
    unconvertibleIds.push(...(await recomputeSnapshots(db, spaceId, to, chunk)).unconvertibleIds);
  }
  if (unconvertibleIds.length > 0) throw new UnconvertibleTransactionsError(unconvertibleIds);
  const { rowsToSnapshot } = await countSnapshotRows(db, spaceId);
  const lockedIds = await lockedSnapshotIds(db, spaceId);
  await writeSpaceBaseCurrency(db, spaceId, to);
  await completeBaseCurrencyRun(db, runId, rowsToSnapshot);
  return { to, rowsRecomputed: rowsToSnapshot, rowsLocked: lockedIds.length, lockedIds };
}

/** Ends as `failed` a run whose body could not write its own end, and changes no run that ended (ADR 0005 D1). */
export async function endUnfinishedRun(
  { runId, spaceId }: RunIds,
  ctx: Pick<ExplicitJobContext, "withTransaction" | "log">,
): Promise<void> {
  if (await ctx.withTransaction((db) => failBaseCurrencyRun(db, runId))) {
    ctx.log.error({ event: "ledger.recompute_base.failed", ids: { runId, spaceId } });
  }
}

/**
 * Converts the snapshots of a Space into a new Base currency, one child for each Account, and then switches the Space.
 * `spaces.base_currency` changes only in the last transaction, so a failed run leaves it as it was (ADR 0012 D2).
 */
export async function run(
  payload: RecomputeBasePayload,
  ctx: ExplicitJobContext,
): Promise<RecomputeBaseOutput> {
  const { runId, spaceId } = payload;
  const start = await ctx.withTransaction((db) => startRun(db, payload));
  switch (start.kind) {
    case "refused":
      ctx.log.error({
        event: "ledger.recompute_base.refused",
        ids: { runId, spaceId, reason: start.reason },
      });
      return { runId, spaceId, outcome: "refused", reason: start.reason };
    case "redelivered":
      ctx.log.info({
        event: "ledger.recompute_base.redelivered",
        ids: { runId, spaceId, status: start.status },
      });
      return { runId, spaceId, outcome: "redelivered", status: start.status };
    case "started":
      break;
    default: {
      const exhaustive: never = start;
      return exhaustive;
    }
  }
  try {
    const summary = await ctx.triggerChildrenAndWait(
      start.accountIds.map((accountId) => ({
        entityId: accountId,
        id: "ledger.recompute_base_account",
        payload: { runId, accountId },
        idempotencyKey: `ledger.recompute_base_account:${accountId}:${runId}`,
      })),
    );
    assertAllChildrenSucceeded(summary);
    ctx.signal.throwIfAborted();
    const switched = await ctx.withTransaction(async (db, recordEvents) => {
      const result = await switchBaseCurrency(db, payload);
      const { to, rowsRecomputed, rowsLocked } = result;
      recordEvents(spaceId, [
        {
          event: "base_currency.recomputed",
          keyParts: [spaceId, to],
          payload: { to, rowsRecomputed, rowsLocked },
        },
      ]);
      return result;
    });
    ctx.log.info({
      event: "ledger.recompute_base.completed",
      ids: {
        runId,
        spaceId,
        rowsRecomputed: switched.rowsRecomputed,
        rowsLocked: switched.rowsLocked,
      },
    });
    return { runId, spaceId, outcome: "completed", ...switched };
  } catch (error) {
    try {
      await endUnfinishedRun(payload, ctx);
    } catch {
      ctx.log.error({ event: "ledger.recompute_base.end_not_written", ids: { runId, spaceId } });
    }
    throw error;
  }
}
