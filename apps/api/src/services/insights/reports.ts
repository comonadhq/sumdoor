import { createHash } from "node:crypto";

import type { Db } from "@sumdoor/db/queries/db";
import type { SankeyReport } from "@sumdoor/ledger/sankey";
import type { Read } from "@sumdoor/permissions/read";
import { z } from "zod";

import { today } from "../../api/today";
import { baseCurrency, sankeyBasis, timeZone } from "../access/read-contracts";
import { categoriesByIds, merchantDisplayNames } from "../enrichment/read-contracts";
import { baseCurrencyRead, baseCurrencyRun } from "../fx/read-contracts";
import { type ReportData, reportRows } from "../ledger/read-contracts";
import { resolvePeriod } from "./basis";
import { cachedContributions } from "./monthly";
import { buildSankey, SANKEY } from "./sankey";

const dimension = z.strictObject({ id: z.guid(), name: z.string() });
export const SANKEY_REPORT = SANKEY.report.safeExtend({
  sourceRevision: z.string().regex(/^[a-f0-9]{64}$/),
  categories: z.array(dimension),
  merchants: z.array(dimension),
});
export type Report = z.output<typeof SANKEY_REPORT>;

type Coverage = Pick<
  SankeyReport["coverage"],
  "accounts" | "coveredAccounts" | "completeFrom" | "countedRows" | "omittedRows"
>;

export type ReportRead = Read<Report> & {
  period?: SankeyReport["period"];
  basis?: SankeyReport["basis"];
  currencySwitch?: SankeyReport["currencySwitch"];
  baseCurrency?: SankeyReport["baseCurrency"];
  coverage?: Coverage;
};

type ReportOptions = { useRollup?: boolean; onRollupHit?: () => void };

async function project(
  db: Db,
  spaceId: string,
  source: ReportData,
  options?: ReportOptions,
): Promise<Report> {
  const names = await merchantDisplayNames(
    db,
    spaceId,
    source.rows.flatMap((row) => row.merchantId ?? []),
  );
  const cached = options?.useRollup
    ? await cachedContributions(db, spaceId, source, names)
    : undefined;
  if (cached) options?.onRollupHit?.();
  const rows = cached
    ? source.rows
    : source.rows.map((row) =>
        row.merchantId && !names.has(row.merchantId) ? { ...row, merchantResolved: false } : row,
      );
  const report = buildSankey(
    { ...source, rows },
    {
      held: source.coverage.heldIds.length,
      estimateGaps: source.transfers.flatMap(({ inPeriod, estimate }) =>
        inPeriod &&
        estimate.state === "not_available" &&
        (estimate.reason === "no_original_amount" || estimate.reason === "missing_rate")
          ? [estimate.reason]
          : [],
      ),
    },
    cached,
  );
  const categoryIds = new Set<string>();
  const merchantIds = new Set<string>();
  for (const { column, id } of report.nodes) {
    const [, key] = /:id:([^:]+)$/.exec(id) ?? [];
    if (!key) continue;
    if (column === "merchant") merchantIds.add(key);
    else categoryIds.add(key);
  }
  const categories = (await categoriesByIds(db, spaceId, [...categoryIds])).map(({ id, name }) => ({
    id,
    name,
  }));
  const merchants = [...merchantIds].flatMap((id) => {
    const name = names.get(id);
    return name === undefined ? [] : [{ id, name }];
  });
  const sourceRevision = createHash("sha256")
    .update(
      JSON.stringify([
        source.sourceRevision,
        categories,
        [...names].sort(([a], [b]) => a.localeCompare(b)),
      ]),
    )
    .digest("hex");
  return SANKEY_REPORT.parse({ ...report, sourceRevision, categories, merchants });
}

export async function readSankey(
  db: Db,
  spaceId: string,
  input: unknown = {},
  options?: ReportOptions,
): Promise<ReportRead> {
  const period = resolvePeriod(
    input,
    today(await timeZone(db, spaceId)),
    await sankeyBasis(db, spaceId),
  );
  const read = await reportRows(db, spaceId, period);
  if (read.state !== "ready" && read.state !== "partial") {
    const base = await baseCurrency(db, spaceId);
    if (!base) return read;
    const run = await baseCurrencyRun(db, spaceId);
    return {
      ...read,
      period: { from: period.from, to: period.to },
      basis: period.basis,
      baseCurrency: base,
      ...(run
        ? {
            currencySwitch: {
              status: run.status === "running" ? "updating" : "failed",
              to: run.to,
            },
          }
        : {}),
    };
  }
  const source = read.data;
  const data = await project(db, spaceId, source, read.state === "ready" ? options : undefined);
  const { coverage, currencySwitch } = data;
  const missingRate = coverage.reasons.includes("missing_rate");
  const rates = baseCurrencyRead(
    data,
    {
      counted: coverage.countedRows,
      leftOut: missingRate ? coverage.omittedRows : 0,
    },
    source.baseCurrencyRun,
  );
  if (coverage.status === "complete") {
    if (
      data.basis === "cash" &&
      !coverage.countedRows &&
      !coverage.omittedRows &&
      !source.transfers.some((pair) => pair.inPeriod)
    )
      return {
        state: "empty",
        period: data.period,
        basis: data.basis,
        baseCurrency: data.baseCurrency,
        ...(currencySwitch ? { currencySwitch } : {}),
      };
    return rates;
  }
  const incomplete = coverage.reasons.some(
    (gap) => gap === "statement_gap" || gap === "split_unavailable" || gap === "needs_review",
  );
  const reason = missingRate
    ? "missing_rate"
    : incomplete
      ? "needs_review"
      : coverage.reasons.includes("no_original_amount")
        ? "no_original_amount"
        : "history_shallow";
  const detail = coverage.reasons.join(", ") || reason;
  if (coverage.status === "not_available" || rates.state === "not_available")
    return {
      state: "not_available",
      reason,
      detail,
      coverage,
      period: data.period,
      basis: data.basis,
      baseCurrency: data.baseCurrency,
      ...(currencySwitch ? { currencySwitch } : {}),
    };
  return {
    state: "partial",
    data,
    reason,
    detail,
    ...(coverage.completeFrom ? { completeFrom: coverage.completeFrom } : {}),
  };
}
