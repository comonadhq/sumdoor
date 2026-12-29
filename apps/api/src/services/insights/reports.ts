import { createHash } from "node:crypto";

import type { Db } from "@sumdoor/db/queries/db";
import { minorUnitsFromDriver } from "@sumdoor/db/types";
import type { SankeyReport } from "@sumdoor/ledger/sankey";
import { NOT_ENABLED_REASONS, type Read, READ_REASONS } from "@sumdoor/permissions/read";
import { z } from "zod";

import { today } from "../../api/today";
import { baseCurrency, sankeyBasis, timeZone } from "../access/read-contracts";
import { categoriesByIds, merchantDisplayNames } from "../enrichment/read-contracts";
import { baseCurrencyRead, baseCurrencyRun } from "../fx/read-contracts";
import { type ReportData, reportRows } from "../ledger/read-contracts";
import { previousPeriod, REPORT_QUERY, resolvePeriod } from "./basis";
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

export function reportDimensionIds(nodes: Report["nodes"]) {
  const categoryIds = new Set<string>();
  const merchantIds = new Set<string>();
  for (const { column, id } of nodes) {
    const [, key] = /:id:([^:]+)$/.exec(id) ?? [];
    if (!key) continue;
    if (column === "merchant") merchantIds.add(key);
    else categoryIds.add(key);
  }
  return { categoryIds, merchantIds };
}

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
  const { categoryIds, merchantIds } = reportDimensionIds(report.nodes);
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
  return loadPeriod(db, spaceId, period, options);
}

async function loadPeriod(
  db: Db,
  spaceId: string,
  period: ReturnType<typeof resolvePeriod>,
  options?: ReportOptions,
): Promise<{ read: ReportRead; rows: ReportData["rows"] }> {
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
const reportFields = {
  period: z.enum(["month", "quarter", "year", "custom", "this_month"]).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  basis: basis.optional(),
};
const rangeError = { error: "Choose a calendar period or ordered inclusive dates" };
export const COMPARISON_QUERY = z
  .strictObject(reportFields)
  .refine((query) => REPORT_QUERY.safeParse(query).success, rangeError);
export const FLOW_QUERY = z
  .strictObject({ ...reportFields, drill: drillKey.optional() })
  .refine(({ drill: _drill, ...query }) => REPORT_QUERY.safeParse(query).success, rangeError);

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
function readSchema<T extends z.ZodType>(data: T) {
  return z.discriminatedUnion("state", [
    z.object({ state: z.literal("ready"), data }),
    z.object({
      state: z.literal("partial"),
      data,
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
}
export const FLOW_READ = readSchema(graph);

const dimensions = {
  period,
  basis,
  baseCurrency: currency,
  currencySwitch,
  coverage: publicCoverage,
};
const cash = readSchema(
  z.object({
    ...dimensions,
    summary: z.object({ incomeMinor: z.int(), spendMinor: z.int(), netMinor: z.int() }),
  }),
);
const spending = readSchema(
  z.object({
    ...dimensions,
    summary: z.object({ spendMinor: z.int() }),
    categories: z.array(
      z.object({ id: z.guid().nullable(), name: z.string().nullable(), amountMinor: z.int() }),
    ),
  }),
);
export const CASH_FLOW = z.object({ current: cash, previous: cash });
export const SPENDING_BY_CATEGORY = z.object({ current: spending, previous: spending });

export const FIXED_VS_VARIABLE = readSchema(
  z.object({
    ...dimensions,
    summary: z.object({
      fixedMinor: z.int(),
      variableMinor: z.int(),
      feesAndInterestMinor: z.int(),
    }),
  }),
);
export const SAVINGS_RATE = readSchema(
  z.object({
    ...dimensions,
    summary: z.discriminatedUnion("rateState", [
      z.object({
        rateState: z.literal("ready"),
        numeratorMinor: z.int(),
        denominatorMinor: z.int().positive(),
      }),
      z.object({
        rateState: z.literal("not_available"),
        numeratorMinor: z.int(),
        denominatorMinor: z.int().nonpositive(),
      }),
    ]),
  }),
);
export const FEES_AND_INTEREST = readSchema(
  z.object({
    ...dimensions,
    summary: z.object({ feesAndInterestMinor: z.int(), impliedFxCostMinor }),
  }),
);

function categorySpend(report: Report) {
  const totals = new Map<string | null, bigint>();
  for (const node of report.nodes) {
    if (node.column !== "category") continue;
    const [, band, , key] = node.id.split(":");
    if (
      band !== "essential_regular" &&
      band !== "discretionary_irregular" &&
      band !== "fees_interest"
    )
      continue;
    const id = key ?? null;
    totals.set(id, (totals.get(id) ?? 0n) + BigInt(node.amountMinor));
  }
  const names = new Map(report.categories.map(({ id, name }) => [id, name]));
  return Array.from(totals, ([id, total]) => ({
    id,
    name: id === null ? null : (names.get(id) ?? null),
    amountMinor: minorUnitsFromDriver(String(total)),
  })).sort((a, b) => b.amountMinor - a.amountMinor);
}

type Comparison = "cashFlow" | "spendingByCategory";
type Breakdown = Comparison | "fixedVsVariable" | "savingsRate" | "feesAndInterest";

function breakdown(report: Report, kind: Breakdown) {
  if (!report.summary) throw new Error("Expected figures for a readable report");
  const { incomeMinor, spendMinor, bands } = report.summary;
  const feesAndInterestMinor = bands.fees_interest;
  const net = () => minorUnitsFromDriver(BigInt(incomeMinor) - BigInt(spendMinor));
  switch (kind) {
    case "cashFlow":
      return { summary: { incomeMinor, spendMinor, netMinor: net() } };
    case "spendingByCategory":
      return { summary: { spendMinor }, categories: categorySpend(report) };
    case "fixedVsVariable":
      return {
        summary: {
          fixedMinor: bands.essential_regular,
          variableMinor: bands.discretionary_irregular,
          feesAndInterestMinor,
        },
      };
    case "savingsRate":
      return {
        summary: {
          numeratorMinor: net(),
          denominatorMinor: incomeMinor,
          rateState: incomeMinor > 0 ? "ready" : "not_available",
        },
      };
    case "feesAndInterest":
      return { summary: { feesAndInterestMinor, impliedFxCostMinor: report.impliedFxCostMinor } };
    default: {
      const unhandled: never = kind;
      return unhandled;
    }
  }
}

export function reportFigures(read: ReportRead, kind: Breakdown) {
  if (read.state !== "ready" && read.state !== "partial") return read;
  const { period, basis, baseCurrency, currencySwitch, coverage } = read.data;
  return {
    ...read,
    data: {
      period,
      basis,
      baseCurrency,
      ...(currencySwitch ? { currencySwitch } : {}),
      coverage,
      ...breakdown(read.data, kind),
    },
  };
}

type ComparisonQuery = z.output<typeof COMPARISON_QUERY>;
async function compareReports(db: Db, spaceId: string, input: ComparisonQuery, kind: Comparison) {
  const range = resolvePeriod(
    input,
    today(await timeZone(db, spaceId)),
    await sankeyBasis(db, spaceId),
  );
  const prior = previousPeriod(range, input.to ? "custom" : input.period);
  const current = await loadPeriod(db, spaceId, range);
  const previous = prior
    ? (await loadPeriod(db, spaceId, prior)).read
    : ({ state: "empty" } as const);
  return { current: reportFigures(current.read, kind), previous: reportFigures(previous, kind) };
}

export async function readCashFlow(db: Db, spaceId: string, input: ComparisonQuery) {
  return CASH_FLOW.parse(await compareReports(db, spaceId, input, "cashFlow"));
}

export async function readSpendingByCategory(db: Db, spaceId: string, input: ComparisonQuery) {
  return SPENDING_BY_CATEGORY.parse(await compareReports(db, spaceId, input, "spendingByCategory"));
}

export async function readFixedVsVariable(db: Db, spaceId: string, input: ComparisonQuery) {
  return FIXED_VS_VARIABLE.parse(
    reportFigures(await readSankey(db, spaceId, input), "fixedVsVariable"),
  );
}

export async function readSavingsRate(db: Db, spaceId: string, input: ComparisonQuery) {
  return SAVINGS_RATE.parse(reportFigures(await readSankey(db, spaceId, input), "savingsRate"));
}

export async function readFeesAndInterest(db: Db, spaceId: string, input: ComparisonQuery) {
  return FEES_AND_INTEREST.parse(
    reportFigures(await readSankey(db, spaceId, input), "feesAndInterest"),
  );
}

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
      ...(coverage ? { coverage: publicCoverage.partial().strip().parse(coverage) } : {}),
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
