import { and, desc, eq, type SQL, sql } from "drizzle-orm";

import { baseCurrencyRuns } from "../schema";
import type { BaseCurrencyRunStatus } from "../vocabularies";
import type { Db } from "./db";

/** The age of its last progress past which an open run counts as failed (ADR 0005 D1). */
export const STALE_RUN_MINUTES = 30;

const isOpen = eq(baseCurrencyRuns.status, "running");
const isStale = sql<boolean>`${baseCurrencyRuns.progressedAt} < now() - make_interval(mins => ${STALE_RUN_MINUTES})`;
const isLive = sql<boolean>`(${isOpen} and not ${isStale})`;
const endedNow = sql`greatest(now(), ${baseCurrencyRuns.startedAt})`;

export type BaseCurrencyRunStart = {
  readonly id: string;
  readonly spaceId: string;
  readonly from: string;
  readonly to: string;
};

export type OpenBaseCurrencyRun = { readonly spaceId: string; readonly to: string };

export type LatestBaseCurrencyRun = {
  readonly id: string;
  readonly to: string;
  readonly status: BaseCurrencyRunStatus;
  readonly startedAt: string;
};

/** Reads the Space and the status of a run by its id. */
export async function findBaseCurrencyRun(
  db: Db,
  id: string,
): Promise<{ readonly spaceId: string; readonly status: BaseCurrencyRunStatus } | null> {
  const [row] = await db
    .select({ spaceId: baseCurrencyRuns.spaceId, status: baseCurrencyRuns.status })
    .from(baseCurrencyRuns)
    .where(eq(baseCurrencyRuns.id, id));
  return row ?? null;
}

/** Tells whether a run of the Space is open. */
export async function hasOpenBaseCurrencyRun(db: Db, spaceId: string): Promise<boolean> {
  const rows = await db
    .select({ id: baseCurrencyRuns.id })
    .from(baseCurrencyRuns)
    .where(and(eq(baseCurrencyRuns.spaceId, spaceId), isOpen));
  return rows.length > 0;
}

/** Inserts the row of a run that starts. */
export async function insertOpenBaseCurrencyRun(
  db: Db,
  run: BaseCurrencyRunStart & { readonly rowsTotal: number },
): Promise<void> {
  await db.insert(baseCurrencyRuns).values({
    id: run.id,
    spaceId: run.spaceId,
    fromCurrency: run.from,
    toCurrency: run.to,
    rowsTotal: run.rowsTotal,
  });
}

/** Inserts the row of a run that must not start: `failed`, with the end at its start and both counts 0. */
export async function insertRefusedBaseCurrencyRun(
  db: Db,
  run: BaseCurrencyRunStart,
): Promise<void> {
  await db.insert(baseCurrencyRuns).values({
    id: run.id,
    spaceId: run.spaceId,
    fromCurrency: run.from,
    toCurrency: run.to,
    status: "failed",
    finishedAt: sql`now()`,
  });
}

/** Locks an open run that is not stale until the transaction ends: `key share` beside its children and their progress, `update` alone. */
export async function lockOpenBaseCurrencyRun(
  db: Db,
  id: string,
  strength: "key share" | "update",
): Promise<OpenBaseCurrencyRun | null> {
  const [row] = await db
    .select({ spaceId: baseCurrencyRuns.spaceId, to: baseCurrencyRuns.toCurrency })
    .from(baseCurrencyRuns)
    .where(and(eq(baseCurrencyRuns.id, id), isLive))
    .for(strength);
  return row ?? null;
}

/** Adds the rows of one chunk to an open run that is not stale, up to its total, and notes the time of the progress. */
export async function recordBaseCurrencyRunProgress(
  db: Db,
  id: string,
  rows: number,
): Promise<void> {
  await db
    .update(baseCurrencyRuns)
    .set({
      rowsRecomputed: sql`least(${baseCurrencyRuns.rowsTotal}, ${baseCurrencyRuns.rowsRecomputed} + ${rows})`,
      progressedAt: endedNow,
    })
    .where(and(eq(baseCurrencyRuns.id, id), isLive));
}

async function failOpenRunsWhere(db: Db, scope: SQL | undefined): Promise<number> {
  await db
    .select({ id: baseCurrencyRuns.id })
    .from(baseCurrencyRuns)
    .where(and(isOpen, scope))
    .for("update");
  const rows = await db
    .update(baseCurrencyRuns)
    .set({ status: "failed", finishedAt: endedNow })
    .where(and(isOpen, scope))
    .returning({ id: baseCurrencyRuns.id });
  return rows.length;
}

/** Ends an open run as `failed` and tells whether it was open. */
export async function failBaseCurrencyRun(db: Db, id: string): Promise<boolean> {
  return (await failOpenRunsWhere(db, eq(baseCurrencyRuns.id, id))) > 0;
}

/** Ends as `failed` an open run of the Space whose task stopped with no end (ADR 0005 D1). */
export async function failStaleBaseCurrencyRun(db: Db, spaceId: string): Promise<void> {
  await failOpenRunsWhere(db, and(eq(baseCurrencyRuns.spaceId, spaceId), isStale));
}

/** Ends an open run as `completed` with its final count. */
export async function completeBaseCurrencyRun(
  db: Db,
  id: string,
  rowsRecomputed: number,
): Promise<void> {
  await db
    .update(baseCurrencyRuns)
    .set({ status: "completed", finishedAt: endedNow, progressedAt: endedNow, rowsRecomputed })
    .where(and(eq(baseCurrencyRuns.id, id), isOpen));
}

/** Reads the open run of a Space, else its latest run, where a stale open run reads as `failed`. */
export async function latestBaseCurrencyRun(
  db: Db,
  spaceId: string,
): Promise<LatestBaseCurrencyRun | null> {
  const [row] = await db
    .select({
      id: baseCurrencyRuns.id,
      to: baseCurrencyRuns.toCurrency,
      status: baseCurrencyRuns.status,
      isLive,
      startedAt: baseCurrencyRuns.startedAt,
    })
    .from(baseCurrencyRuns)
    .where(eq(baseCurrencyRuns.spaceId, spaceId))
    .orderBy(desc(isLive), desc(baseCurrencyRuns.startedAt), desc(baseCurrencyRuns.id))
    .limit(1);
  if (row === undefined) return null;
  const { isLive: live, ...run } = row;
  return run.status === "running" && !live ? { ...run, status: "failed" } : run;
}
