import type { Db } from "@sumdoor/db/queries/db";
import { listRollups, type MonthlyRow, rollupMinorUnits } from "@sumdoor/db/queries/rollups";
import { MinorUnitsError } from "@sumdoor/db/types";
import { ROLLUP_BASES } from "@sumdoor/db/vocabularies";
import {
  sankeyContributions,
  type SankeyQuery,
  type SankeyRow,
  skipsSankeyRow,
} from "@sumdoor/ledger/sankey";

import { type ReportData, reportRows } from "../ledger/read-contracts";
import { statementEvidence } from "./basis";

type Parts = ReturnType<typeof sankeyContributions>;
type Dimensions = Pick<MonthlyRow, "categoryId" | "flowType" | "merchantId">;

export function groupedBy<T>(rows: T[], keyOf: (row: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const id = keyOf(row);
    const group = groups.get(id);
    if (group) group.push(row);
    else groups.set(id, [row]);
  }
  return groups;
}

export function monthEnd(month: string) {
  const day = new Date(month);
  day.setUTCMonth(day.getUTCMonth() + 1, 0);
  return day.toISOString().slice(0, 10);
}

function key({ flowType, categoryId, merchantId }: Dimensions) {
  return JSON.stringify([flowType, categoryId, merchantId]);
}

function idOf(dimension: string | null) {
  return dimension?.startsWith("id:") ? dimension.slice(3) : null;
}

export function monthGroups(source: ReportData, spaceId: string, importBatchId: string | null) {
  const { allocations, coverage } = sankeyContributions({
    ...source,
    statements: statementEvidence(source),
  });
  if (coverage.status !== "complete" || source.coverage.omittedRows) return [];
  const groups = new Map<string, Dimensions & { amount: bigint; count: number }>();
  for (const part of allocations) {
    const refund = part.band === "refunds" || part.band === "category_refund";
    const dimensions: Dimensions = {
      flowType: refund ? "refund" : part.band,
      categoryId: "category" in part ? idOf(part.category) : null,
      merchantId: "merchant" in part ? idOf(part.merchant) : null,
    };
    const id = key(dimensions);
    const group = groups.get(id) ?? { ...dimensions, amount: 0n, count: 0 };
    group.amount += refund ? -part.amount : part.amount;
    group.count++;
    groups.set(id, group);
  }
  return [...groups.values()].map(({ amount, ...group }) => ({
    spaceId,
    month: source.period.from,
    basis: source.basis,
    currency: source.baseCurrency.code,
    ...group,
    sourceRevision: source.sourceRevision,
    importBatchId,
    incomeMinor: group.flowType === "income" ? rollupMinorUnits(amount) : 0,
    expenseMinor: group.flowType === "income" ? 0 : rollupMinorUnits(amount),
  }));
}

export async function needsRollup(db: Db, spaceId: string, month: string) {
  const stored = await listRollups(db, spaceId, { fromMonth: month, toMonth: month });
  for (const basis of ROLLUP_BASES) {
    const source = await reportRows(db, spaceId, { from: month, to: monthEnd(month), basis });
    const groups = stored.filter((row) => row.basis === basis);
    if (source.state !== "ready") {
      if (groups.length) return true;
      continue;
    }
    if (source.data.baseCurrencyRun) continue;
    if (groups.some((row) => row.sourceRevision !== source.data.sourceRevision)) return true;
    if (!groups.length && monthGroups(source.data, spaceId, null).length) return true;
  }
  return false;
}

function simpleRow(row: SankeyRow, basis: SankeyQuery["basis"]) {
  return (
    row.kind === "standard" &&
    !row.splits?.length &&
    row.flowType !== "refund" &&
    !skipsSankeyRow(row, basis) &&
    row.snapshot.baseAmountMinor !== 0
  );
}

function dimension(id: string | null) {
  return id === null ? "uncategorised" : "id:" + id;
}

// The source supplies drill IDs. Transfers, refund lineage and Split allocations need the full projection.
export async function cachedContributions(
  db: Db,
  spaceId: string,
  source: ReportData,
  names: ReadonlyMap<string, string>,
): Promise<Parts | undefined> {
  const {
    period: { from, to },
    basis,
    rows,
    coverage,
    baseCurrency,
  } = source;
  const last = to.slice(0, 7) + "-01";
  if (
    !from.endsWith("-01") ||
    monthEnd(last) !== to ||
    source.baseCurrencyRun ||
    source.transfers.length ||
    coverage.omittedRows ||
    coverage.coveredAccounts !== coverage.accounts ||
    !rows.length ||
    rows.some((row) => !row.inPeriod || !simpleRow(row, basis))
  )
    return;

  const stored = await listRollups(db, spaceId, {
    fromMonth: from,
    toMonth: last,
    basis,
    currency: baseCurrency.code,
  }).catch((error: unknown) => {
    if (error instanceof MinorUnitsError) return [];
    throw error;
  });
  if (!stored.length) return;
  const months = groupedBy(rows, (row) => row.effectiveDate.slice(0, 7) + "-01");
  const cached = groupedBy(stored, (row) => row.month);
  if (months.size !== cached.size) return;
  const allocations: Parts["allocations"] = [];
  for (const [month, members] of months) {
    const groups = cached.get(month);
    if (!groups) return;
    let revision = source.sourceRevision;
    if (from !== last) {
      const current = await reportRows(db, spaceId, { from: month, to: monthEnd(month), basis });
      if (
        current.state !== "ready" ||
        current.data.baseCurrencyRun ||
        current.data.baseCurrency.code !== baseCurrency.code ||
        JSON.stringify(current.data.rows) !== JSON.stringify(members)
      )
        return;
      revision = current.data.sourceRevision;
    }
    const drill = groupedBy(members, (row) =>
      key({
        ...row,
        flowType: row.flowType === "uncategorised" ? "discretionary_irregular" : row.flowType,
      }),
    );
    if (groups.length !== drill.size) return;
    for (const group of groups) {
      const { flowType, merchantId, categoryId, sourceRevision, count } = group;
      const matches = drill.get(key(group));
      if (
        sourceRevision !== revision ||
        !matches ||
        matches.length !== count ||
        flowType === "transfer" ||
        flowType === "refund" ||
        flowType === "uncategorised"
      )
        return;
      allocations.push({
        band: flowType,
        category: dimension(categoryId),
        merchant: merchantId ? dimension(merchantId) : null,
        unresolved: !!merchantId && !names.has(merchantId),
        amount: BigInt(flowType === "income" ? group.incomeMinor : group.expenseMinor),
        ids: matches.map((row) => row.id),
      });
    }
  }
  return {
    allocations,
    refundFxDelta: 0n,
    spread: 0n,
    coverage: {
      status: "complete",
      reasons: [],
      countedRows: rows.length,
      omittedRows: 0,
      completeFrom: coverage.completeFrom,
      accounts: coverage.accounts,
      coveredAccounts: coverage.coveredAccounts,
      unavailableSplitIds: [],
    },
  };
}
