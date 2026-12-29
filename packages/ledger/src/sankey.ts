import { calendarDay, isVisibleRow } from "./candidates";
import { assertExponent, assertSafeInteger, bigintToSafeNumber as safe } from "./money/errors";
import {
  cashShares,
  hidden,
  isCardRefund,
  isCardSpend,
  isRefund,
  pairedRows,
  refundableAmounts,
  refundSplits,
  refundValues,
  splitAmounts,
} from "./sankey-basis";
import {
  type Gap,
  type SankeyProps,
  type SankeyQuery,
  type SankeyReport,
  type SankeyRow,
  type SankeySplit,
  validCurrency,
  validGraph,
  validPeriod,
} from "./sankey-contract";
import { type Allocation, balancePeriod } from "./sankey-graph";

export {
  sankeySchemas,
  type SankeyProps,
  type SankeyQuery,
  type SankeyReport,
  type SankeyRow,
  type SankeySplit,
  type SankeyTransfer,
  type SankeyLink,
  type SankeyNode,
} from "./sankey-contract";

function validateQuery({
  period,
  basis,
  baseCurrency,
  topMerchantsPerCategory: cap,
  history,
  baseCurrencyRun,
}: SankeyQuery) {
  if (
    !validPeriod(period) ||
    (basis !== "accrual" && basis !== "cash") ||
    !validCurrency(baseCurrency.code) ||
    (cap !== undefined && (!Number.isSafeInteger(cap) || cap < 0))
  )
    throw new RangeError("invalid report query");
  assertExponent(baseCurrency.exponent);
  if (history !== undefined) {
    const { completeFrom, accounts, coveredAccounts } = history;
    if (
      (completeFrom !== null && !Number.isFinite(calendarDay(completeFrom))) ||
      !Number.isSafeInteger(accounts) ||
      !Number.isSafeInteger(coveredAccounts) ||
      coveredAccounts < 0 ||
      coveredAccounts > accounts
    )
      throw new RangeError("invalid history coverage");
  }
  if (
    baseCurrencyRun != null &&
    ((baseCurrencyRun.status !== "running" && baseCurrencyRun.status !== "failed") ||
      !validCurrency(baseCurrencyRun.to))
  )
    throw new RangeError("invalid currency switch");
}

function validateSnapshot({
  baseCurrency,
  baseAmountMinor,
  fxRate,
  fxRateDate,
}: SankeyRow["snapshot"]) {
  if ([baseCurrency, baseAmountMinor, fxRate, fxRateDate].every((value) => value === null)) return;
  if (
    !validCurrency(baseCurrency) ||
    typeof fxRate !== "string" ||
    !fxRate ||
    fxRateDate === null ||
    !Number.isFinite(calendarDay(fxRateDate))
  )
    throw new RangeError("invalid FX snapshot");
  assertSafeInteger(baseAmountMinor, "baseAmountMinor");
}

function canonicalRows(query: SankeyQuery) {
  validateQuery(query);
  const { baseCurrency } = query;
  const exponents = new Map([[baseCurrency.code, baseCurrency.exponent]]);
  const rows = new Map<string, SankeyRow>();
  const space = query.rows[0]?.spaceId;
  for (const row of query.rows) {
    if (row.spaceId !== space) throw new RangeError("mixed Spaces");
    const exponent = assertExponent(row.exponent);
    if (!validCurrency(row.currency) || (exponents.get(row.currency) ?? exponent) !== exponent)
      throw new RangeError("invalid row currency");
    exponents.set(row.currency, exponent);
    validateSnapshot(row.snapshot);
    if (row.splits) {
      const ids = new Set<string>();
      for (const split of row.splits) {
        assertSafeInteger(split.amountMinor, "split.amountMinor");
        if (!split.id || ids.has(split.id)) throw new RangeError("invalid Split ID");
        ids.add(split.id);
      }
    }
    if (!isVisibleRow(row)) continue;
    if (
      typeof row.id !== "string" ||
      !row.id ||
      rows.has(row.id) ||
      !Number.isFinite(calendarDay(row.effectiveDate))
    )
      throw new RangeError("invalid report row");
    assertSafeInteger(row.amountMinor, "amountMinor");
    rows.set(row.id, row);
  }
  for (const row of rows.values()) {
    if (!isRefund(row)) continue;
    if (row.amountMinor < 0 || row.purchaseId === row.id) throw new RangeError("invalid refund");
    const purchase = row.purchaseId && rows.get(row.purchaseId);
    if (purchase && purchase.amountMinor >= 0) throw new RangeError("invalid refund purchase");
  }
  return rows;
}

function dimension(id: string | null) {
  return id === null ? "uncategorised" : "id:" + encodeURIComponent(id);
}

function classOf(row: SankeyRow) {
  switch (row.accountKind) {
    case "savings":
      return "savings";
    case "investment":
    case "pension":
    case "crypto":
      return "investment";
    case "loan":
    case "mortgage":
      return "debt";
    default:
      return null;
  }
}

function allocationClass(row: SankeyRow, amount: number, ids: string[]): Allocation | null {
  const key = classOf(row);
  if (!key) return null;
  return {
    amount: BigInt(amount),
    ids,
    category: "class:" + key,
    merchant: null,
    allocationClass: true,
    band: key === "debt" ? "loan_principal" : "savings_investment",
  };
}

function allocation(
  row: SankeyRow,
  part: SankeySplit,
  value: number,
  ids: string[],
  refund: boolean,
): Allocation | null {
  let flow = part.flowType;
  if (!value || flow === "transfer") return null;
  if (refund && flow === "refund" && !row.purchaseId) {
    const amount = BigInt(value);
    return part.categoryId === null
      ? { band: "refunds", amount, ids }
      : { band: "category_refund", category: dimension(part.categoryId), amount, ids };
  }
  if (flow === "refund" || flow === "uncategorised" || (refund && flow === "income"))
    flow = "discretionary_irregular";
  return {
    amount: flow === "income" ? BigInt(value) : -BigInt(value),
    band: flow,
    category: dimension(part.categoryId),
    merchant: row.merchantId === null ? null : dimension(row.merchantId),
    unresolved: row.merchantResolved === false,
    ids,
  };
}

export function skipsSankeyRow(row: SankeyRow, basis: SankeyQuery["basis"]) {
  return hidden(row) || row.flowType === "transfer" || (basis === "cash" && isCardSpend(row));
}

export function sankeyContributions(query: SankeyQuery) {
  const { baseCurrency, period, basis, history } = query;
  const rows = canonicalRows(query);
  const allocations: Allocation[] = [];
  const counted = new Set<string>();
  const omitted = new Set<string>();
  const unavailable = new Set<string>();
  const reasons = new Set<Gap>();
  const accounts =
    history?.accounts ?? new Set([...rows.values()].map((row) => row.accountId)).size;
  const coveredAccounts = history?.coveredAccounts ?? accounts;
  const completeFrom = history?.completeFrom ?? null;
  if (coveredAccounts < accounts || (completeFrom && completeFrom > period.from))
    reasons.add("history_shallow");
  const inPeriod = (date: string) => date >= period.from && date <= period.to;
  const { legs, fees, pairs } = pairedRows(rows, query.transfers ?? []);
  const trackedLoans = new Set<string>();
  let spread: bigint | null = 0n;
  let refundFxDelta = 0n;
  function missing(row: SankeyRow) {
    reasons.add("missing_rate");
    omitted.add(row.id);
    if (row.splits?.length) unavailable.add(row.id);
  }
  function add(
    row: SankeyRow,
    value: number,
    ids: string[],
    refund = false,
    parts = splitAmounts(row, value),
    excess = 0,
  ) {
    if (excess) allocations.push({ band: "refunds", amount: BigInt(excess), ids });
    if (!parts && row.splits?.length) unavailable.add(row.id);
    for (const share of parts ?? [{ part: row, value }]) {
      const item = allocation(row, share.part, share.value, ids, refund);
      if (item) allocations.push(item);
    }
  }
  for (const { out, incoming, transfer } of pairs) {
    if (!inPeriod(out.effectiveDate)) continue;
    if (out.currency !== incoming.currency) {
      if (transfer.fxSpreadCurrency !== baseCurrency.code || transfer.fxSpreadMinor === null)
        spread = null;
      else if (spread !== null) spread += BigInt(transfer.fxSpreadMinor);
    }
    if (transfer.kind === "cc_payment" || classOf(out) === classOf(incoming)) continue;
    for (const leg of [out, incoming]) {
      if (!classOf(leg)) continue;
      if (leg.snapshot.baseCurrency !== baseCurrency.code) {
        missing(leg);
        continue;
      }
      counted.add(leg.id);
      const entry = allocationClass(leg, leg.snapshot.baseAmountMinor, [out.id, incoming.id]);
      if (entry) allocations.push(entry);
      if (classOf(leg) === "debt") trackedLoans.add(leg.accountId);
    }
  }
  const refunds = new Map<SankeyRow, SankeyRow[]>();
  const cardCredits: { credit: SankeyRow; purchase: SankeyRow }[] = [];
  function statementGap(id: string) {
    reasons.add("statement_gap");
    omitted.add(id);
  }
  for (const row of rows.values()) {
    if (row.effectiveDate > period.to || legs.has(row.id) || skipsSankeyRow(row, basis)) continue;
    const refund = isRefund(row);
    const cardCredit = basis === "cash" && isCardRefund(row);
    if (refund && (row.purchaseId || cardCredit)) {
      const purchase = row.purchaseId && rows.get(row.purchaseId);
      if (!purchase || hidden(purchase) || legs.has(purchase.id)) {
        if (inPeriod(row.effectiveDate)) {
          if (cardCredit) statementGap(row.id);
          else missing(row);
        }
        continue;
      }
      if (basis === "cash" && isCardSpend(purchase)) {
        cardCredits.push({ credit: row, purchase });
        continue;
      }
      const group = refunds.get(purchase);
      if (group) group.push(row);
      else refunds.set(purchase, [row]);
      continue;
    }
    if (!inPeriod(row.effectiveDate)) continue;
    if (row.snapshot.baseCurrency !== baseCurrency.code) {
      missing(row);
      continue;
    }
    const value = row.snapshot.baseAmountMinor;
    const interest =
      row.kind === "loan_interest" ||
      (row.flowType === "fees_interest" && classOf(row) === "debt" && !fees.has(row.id));
    if (interest && trackedLoans.has(row.accountId)) {
      const adjustment = allocationClass(row, value, [row.id]);
      if (adjustment) allocations.push(adjustment);
    }
    add(row, value, [row.id], refund);
    counted.add(row.id);
  }
  for (const [purchase, credits] of refunds) {
    if (!credits.some((row) => inPeriod(row.effectiveDate))) continue;
    const { remaining, splitUnavailable } = refundableAmounts(purchase, baseCurrency.code);
    if (splitUnavailable) unavailable.add(purchase.id);
    const refundValue = refundValues(purchase, baseCurrency);
    credits.sort((a, b) => {
      const left = a.effectiveDate + a.id;
      const right = b.effectiveDate + b.id;
      return left < right ? -1 : left > right ? 1 : 0;
    });
    for (const row of credits) {
      const current = inPeriod(row.effectiveDate);
      const converted = refundValue(row);
      const reversal = remaining && converted ? refundSplits(remaining, converted.value) : null;
      if (basis === "cash" && isCardRefund(row)) {
        if (current) statementGap(row.id);
        continue;
      }
      if (converted === null) {
        if (current) missing(row);
        continue;
      }
      if (!current) continue;
      if (converted.fxDelta === null) {
        missing(row);
        continue;
      }
      const ids = [purchase.id, row.id];
      refundFxDelta += converted.fxDelta;
      add(purchase, converted.value, ids, true, reversal?.parts, reversal?.excess);
      counted.add(row.id);
    }
  }
  if (basis === "cash") {
    const cash = cashShares(query, rows, legs, pairs, cardCredits);
    for (const id of cash.unavailableSplits) unavailable.add(id);
    refundFxDelta += cash.refundFxDelta;
    for (const row of cash.missingRates) missing(row);
    for (const id of cash.gaps) statementGap(id);
    for (const { row, paymentId, countedId, settled } of cash.shares) {
      counted.add(countedId);
      const { value, parts, excess } = settled;
      add(row, value, [row.id, paymentId], value > 0, parts, excess);
    }
  }
  if (unavailable.size) reasons.add("split_unavailable");
  const status =
    omitted.size && !counted.size ? "not_available" : reasons.size ? "partial" : "complete";
  const coverage = {
    status,
    reasons: [...reasons].sort(),
    countedRows: counted.size,
    omittedRows: omitted.size,
    completeFrom,
    accounts,
    coveredAccounts,
    unavailableSplitIds: [...unavailable].sort(),
  } satisfies SankeyReport["coverage"];
  return { allocations, coverage, spread, refundFxDelta };
}

export function projectSankeyReport(
  query: SankeyQuery,
  contributions = sankeyContributions(query),
): SankeyReport {
  const { period, basis, baseCurrency, baseCurrencyRun } = query;
  const { allocations, coverage, spread, refundFxDelta } = contributions;
  const { status } = coverage;
  const graph = balancePeriod(allocations, refundFxDelta, query.topMerchantsPerCategory);
  if (!validGraph(graph) || graph.summary.sourcesMinor !== graph.summary.sinksMinor)
    throw new RangeError("unbalanced allocation");
  return {
    ...graph,
    period: { from: period.from, to: period.to },
    basis,
    baseCurrency: { code: baseCurrency.code, exponent: baseCurrency.exponent },
    coverage,
    ...(baseCurrencyRun
      ? {
          currencySwitch: {
            status: baseCurrencyRun.status === "running" ? "updating" : "failed",
            to: baseCurrencyRun.to,
          },
        }
      : {}),
    summary: status === "not_available" ? null : graph.summary,
    impliedFxCostMinor: spread === null || status === "not_available" ? null : safe(spread),
  };
}

export function toSankeyProps(
  { nodes, links, period, basis, coverage }: SankeyReport,
  { mask }: { mask: boolean },
): SankeyProps {
  return { nodes, links, period, basis, mask, partial: coverage.status !== "complete" };
}
