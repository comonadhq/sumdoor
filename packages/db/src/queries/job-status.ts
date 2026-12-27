import { and, eq, sql } from "drizzle-orm";

import { baseCurrencyRuns, exports as jobs, importBatches } from "../schema";
import { STALE_RUN_MINUTES } from "./base_currency_runs";
import type { Db } from "./db";

const tables = { export: jobs, import: importBatches, recompute: baseCurrencyRuns };

export async function jobSpace(db: Db, input: { kind: keyof typeof tables; id: string }) {
  const table = tables[input.kind];
  const [row] = await db
    .select({ spaceId: table.spaceId })
    .from(table)
    .where(eq(table.id, input.id));
  return row?.spaceId;
}

export async function recomputeStatus(db: Db, spaceId: string, id: string) {
  const [row] = await db
    .select({
      status: baseCurrencyRuns.status,
      from: baseCurrencyRuns.fromCurrency,
      to: baseCurrencyRuns.toCurrency,
      rowsTotal: baseCurrencyRuns.rowsTotal,
      rowsRecomputed: baseCurrencyRuns.rowsRecomputed,
      stale: sql<boolean>`${baseCurrencyRuns.progressedAt} < now() - make_interval(mins => ${STALE_RUN_MINUTES})`,
    })
    .from(baseCurrencyRuns)
    .where(and(eq(baseCurrencyRuns.spaceId, spaceId), eq(baseCurrencyRuns.id, id)));
  if (!row) return;
  const { stale, ...run } = row;
  return stale && run.status === "running" ? { ...run, status: "failed" as const } : run;
}
