import { latestBaseCurrencyRun } from "@sumdoor/db/queries/base_currency_runs";
import {
  countSnapshotRows,
  type SnapshotRowCounts,
} from "@sumdoor/db/queries/base_currency_snapshots";
import type { Db } from "@sumdoor/db/queries/db";
import type { Read } from "@sumdoor/permissions/read";

export type BaseCurrencyRun = {
  readonly id: string;
  readonly to: string;
  readonly status: "running" | "failed";
  readonly startedAt: string;
};

export type BaseCurrencyRows = {
  readonly counted: number;
  readonly leftOut: number;
};

/** The open recompute run of a Space, else its latest run where that run failed, else null (ADR 0012 D2). */
export async function baseCurrencyRun(db: Db, spaceId: string): Promise<BaseCurrencyRun | null> {
  const latest = await latestBaseCurrencyRun(db, spaceId);
  if (latest === null) return null;
  const { id, to, status, startedAt } = latest;
  return status === "completed" ? null : { id, to, status, startedAt };
}

/** The Transactions of a Space that a switch converts again, and those whose snapshot a lock keeps (I5, ADR 0012 D2). */
export async function baseCurrencySwitchCounts(
  db: Db,
  spaceId: string,
): Promise<SnapshotRowCounts> {
  return countSnapshotRows(db, spaceId);
}

function gapDetail({ leftOut }: BaseCurrencyRows, run: BaseCurrencyRun | null): string {
  if (run === null) return `Transactions with no amount in the Base currency: ${leftOut}`;
  switch (run.status) {
    case "running":
      return `The Base currency is being changed to ${run.to}`;
    case "failed":
      return `The last change of the Base currency to ${run.to} failed`;
    default: {
      const exhaustive: never = run.status;
      return exhaustive;
    }
  }
}

/**
 * Wraps an aggregate that counts only the rows of `snapshotCountsIn` for the Base currency of the Space (I10, ADR 0012 D2).
 * It is `partial` when it leaves a row out, and `not_available` when it counts none, never a figure of 0.
 */
export function baseCurrencyRead<T>(
  data: T,
  rows: BaseCurrencyRows,
  run: BaseCurrencyRun | null,
): Read<T> {
  if (rows.leftOut === 0) return { state: "ready", data };
  const gap = { reason: "missing_rate", detail: gapDetail(rows, run) } as const;
  return rows.counted === 0
    ? { state: "not_available", ...gap }
    : { state: "partial", data, ...gap };
}
