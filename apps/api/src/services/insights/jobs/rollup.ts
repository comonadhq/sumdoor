import { createHash } from "node:crypto";

import {
  listRollups,
  lockRollups,
  type MonthlyRow,
  replaceMonth,
} from "@sumdoor/db/queries/rollups";
import { ROLLUP_BASES } from "@sumdoor/db/vocabularies";
import type { TaskPayload } from "@sumdoor/jobs";

import { baseCurrency } from "../../access/read-contracts";
import { baseCurrencyRun } from "../../fx/read-contracts";
import type { AmbientJobContext } from "../../jobs/context";
import {
  affectedReportMonths,
  holdSpaceBaseCurrency,
  reportRows,
} from "../../ledger/read-contracts";
import { groupedBy, monthEnd, monthGroups } from "../monthly";

function projection(rows: MonthlyRow[]) {
  return rows
    .map((r) =>
      JSON.stringify([
        r.basis,
        r.currency,
        r.categoryId,
        r.flowType,
        r.merchantId,
        r.incomeMinor,
        r.expenseMinor,
        r.count,
        r.sourceRevision,
      ]),
    )
    .sort();
}

export async function run(input: TaskPayload<"analytics.rollup">, ctx: AmbientJobContext) {
  const { spaceId, transactionId, importBatchId, syncRunId } = input;
  const { db } = ctx;
  await lockRollups(db, spaceId);
  const base = await baseCurrency(db, spaceId);
  if (!base || (await baseCurrencyRun(db, spaceId))) return { spaceId };
  const stored = groupedBy(await listRollups(db, spaceId, input), (row) => row.month);
  const affected = new Set([...stored.keys(), ...(await affectedReportMonths(db, spaceId, input))]);
  const months: string[] = [];
  const revision = createHash("sha256");
  for (const month of [...affected].sort()) {
    const next: MonthlyRow[] = [];
    for (const basis of ROLLUP_BASES) {
      const source = await reportRows(db, spaceId, { from: month, to: monthEnd(month), basis });
      if (source.state !== "ready") continue;
      if (source.data.baseCurrency.code !== base.code || source.data.baseCurrencyRun)
        throw new Error("Base currency changed during rebuild");
      next.push(...monthGroups(source.data, spaceId, importBatchId ?? null));
    }
    const before = projection(stored.get(month) ?? []);
    const after = projection(next);
    if (JSON.stringify(before) === JSON.stringify(after)) continue;
    await replaceMonth(db, spaceId, month, next);
    revision.update(JSON.stringify([month, after]));
    months.push(month);
  }
  if (months.length) {
    await holdSpaceBaseCurrency(db, spaceId);
    if (
      (await baseCurrency(db, spaceId))?.code !== base.code ||
      (await baseCurrencyRun(db, spaceId))
    )
      throw new Error("Base currency changed during rebuild");
    ctx.recordEvents(spaceId, [
      {
        event: "rollup.rebuilt",
        keyParts: [
          spaceId,
          importBatchId ?? transactionId ?? syncRunId ?? base.code,
          revision.digest("hex"),
        ],
        payload: {
          months,
          ...(importBatchId && { importBatchId }),
          ...(transactionId && { transactionId }),
          ...(syncRunId && { syncRunId }),
        },
        undo: null,
      },
    ]);
  }
  return { spaceId };
}
