import { createHash } from "node:crypto";

import type { Db } from "@sumdoor/db/queries/db";
import type { SankeyReport } from "@sumdoor/ledger/sankey";
import { NOT_ENABLED_REASONS, type Read, READ_REASONS } from "@sumdoor/permissions/read";
import { z } from "zod";

import { today } from "../../api/today";
import { baseCurrency, sankeyBasis, timeZone } from "../access/read-contracts";
import { categoriesByIds, merchantDisplayNames } from "../enrichment/read-contracts";
import { baseCurrencyRead, baseCurrencyRun } from "../fx/read-contracts";
import { type ReportData, reportRows } from "../ledger/read-contracts";
import { REPORT_QUERY, resolvePeriod } from "./basis";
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
  return (await loadReport(db, spaceId, input, options)).read;
}

async function loadReport(
  db: Db,
  spaceId: string,
  input: unknown,
  options?: ReportOptions,
): Promise<{ read: ReportRead; rows: ReportData["rows"] }> {
  const period = resolvePeriod(
    input,
    today(await timeZone(db, spaceId)),
    await sankeyBasis(db, spaceId),
  );
  const read = await reportRows(db, spaceId, period);
  if (read.state !== "ready" && read.state !== "partial") {
    const base = await baseCurrency(db, spaceId);
    if (!base) return { read, rows: [] };
    const run = await baseCurrencyRun(db, spaceId);
    return {
      rows: [],
      read: {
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
      },
    };
  }
  const source = read.data;
  const data = await project(db, spaceId, source, read.state === "ready" ? options : undefined);
  return { read: withCoverage(data, source), rows: source.rows };
}

function withCoverage(data: Report, source: ReportData): ReportRead {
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

const {
  period,
  basis,
  baseCurrency: currency,
  currencySwitch,
  coverage,
  nodes,
  summary,
  links,
  impliedFxCostMinor,
  categories,
  merchants,
} = SANKEY_REPORT.shape;
const drillKey = z.string().min(1).max(128);
export const FLOW_QUERY = z
  .strictObject({
    period: z.enum(["month", "quarter", "year", "custom"]).optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    basis: basis.optional(),
    drill: drillKey.optional(),
  })
  .refine(({ drill: _drill, ...query }) => REPORT_QUERY.safeParse(query).success, {
    error: "Choose a calendar period or ordered inclusive dates",
  });

const { unavailableSplitIds: _splitIds, ...countsShape } = coverage.shape;
const publicCoverage = z.object(countsShape);
const link = links.element.omit({ transactionIds: true }).extend({ drill: drillKey });
const transaction = z.object({
  id: z.guid(),
  effectiveDate: z.iso.date(),
  amountMinor: z.int(),
  currency: z.string(),
  exponent: z.int(),
});
const graph = z.strictObject({
  period,
  basis,
  baseCurrency: currency,
  currencySwitch,
  nodes,
  summary,
  impliedFxCostMinor,
  categories,
  merchants,
  coverage: publicCoverage,
  links: z.array(link),
  drill: z.object({ key: drillKey, rows: z.array(transaction) }).optional(),
});
const context = {
  period: period.optional(),
  basis: basis.optional(),
  baseCurrency: currency.optional(),
  currencySwitch,
  coverage: publicCoverage.partial().optional(),
};
const reason = z.enum(READ_REASONS);
const detail = z.string().optional();
export const FLOW_READ = z.discriminatedUnion("state", [
  z.object({ state: z.literal("ready"), data: graph }),
  z.object({
    state: z.literal("partial"),
    data: graph,
    reason,
    detail,
    completeFrom: z.iso.date().optional(),
  }),
  z.object({ state: z.literal("empty"), ...context }),
  z.object({ state: z.literal("not_available"), reason, detail, ...context }),
  z.object({
    state: z.literal("not_enabled"),
    reason: z.enum(NOT_ENABLED_REASONS),
    detail,
    ...context,
  }),
]);

export function drillRows(rows: readonly SankeyReportRow[], ids: readonly string[]) {
  const selected = new Set(ids);
  return rows
    .filter((row) => selected.has(row.id) && row.kind !== "cc_payment")
    .map(({ id, effectiveDate, amountMinor, currency, exponent }) => ({
      id,
      effectiveDate,
      amountMinor,
      currency,
      exponent,
    }))
    .sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate) || b.id.localeCompare(a.id));
}

type SankeyReportRow = Pick<
  ReportData["rows"][number],
  "id" | "kind" | "amountMinor" | "currency" | "effectiveDate" | "exponent"
>;

export async function readFlow(
  db: Db,
  spaceId: string,
  { drill, ...query }: z.output<typeof FLOW_QUERY>,
): Promise<z.output<typeof FLOW_READ> | null> {
  const { read, rows } = await loadReport(db, spaceId, query);
  if (read.state !== "ready" && read.state !== "partial") {
    if (drill) return null;
    const { coverage, ...rest } = read;
    return FLOW_READ.parse({
      ...rest,
      coverage: coverage && publicCoverage.partial().strip().parse(coverage),
    });
  }
  const { sourceRevision: _revision, links, coverage, ...report } = read.data;
  const { unavailableSplitIds: _ids, ...counts } = coverage;
  const edges = links.map(({ source, target, amountMinor }) => ({
    source,
    target,
    amountMinor,
    drill: createHash("sha256")
      .update(JSON.stringify([spaceId, report.period, report.basis, source, target]))
      .digest("hex"),
  }));
  const selected = drill ? links[edges.findIndex((edge) => edge.drill === drill)] : undefined;
  if (drill && !selected) return null;
  return {
    ...read,
    data: {
      ...report,
      links: edges,
      coverage: counts,
      ...(drill && selected
        ? { drill: { key: drill, rows: drillRows(rows, selected.transactionIds) } }
        : {}),
    },
  };
}
