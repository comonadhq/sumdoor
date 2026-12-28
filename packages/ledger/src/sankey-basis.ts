import { snapshotAtPurchaseRate } from "./fx";
import { allocate, roundHalfEven } from "./money";
import { assertSafeInteger, bigintToSafeNumber as safe } from "./money/errors";
import type { SankeyQuery, SankeyRow, SankeySplit, SankeyTransfer } from "./sankey-contract";

export interface Pair {
  transfer: SankeyTransfer;
  out: SankeyRow;
  incoming: SankeyRow;
}

export function pairedRows(rows: Map<string, SankeyRow>, transfers: readonly SankeyTransfer[]) {
  const legs = new Set<string>();
  const fees = new Set<string>();
  const pairs: Pair[] = [];
  for (const transfer of transfers) {
    const { outflowId, inflowId, feeTxnIds, fxSpreadMinor } = transfer;
    if (fxSpreadMinor !== null) assertSafeInteger(fxSpreadMinor, "fxSpreadMinor");
    if (legs.has(outflowId) || legs.has(inflowId) || outflowId === inflowId)
      throw new RangeError("duplicate transfer leg");
    legs.add(outflowId);
    legs.add(inflowId);
    const out = rows.get(outflowId);
    const incoming = rows.get(inflowId);
    if (!out || !incoming) continue;
    if (out.amountMinor >= 0 || incoming.amountMinor <= 0 || out.accountId === incoming.accountId)
      throw new RangeError("invalid transfer legs");
    for (const id of feeTxnIds) fees.add(id);
    pairs.push({ transfer, out, incoming });
  }
  return { legs, fees, pairs };
}

export function isRefund(row: SankeyRow) {
  return row.kind === "refund" || row.flowType === "refund";
}

export function isCardRefund(row: SankeyRow) {
  return row.accountKind === "credit_card" && isRefund(row);
}

export function isCardSpend(row: SankeyRow) {
  return (
    row.accountKind === "credit_card" &&
    row.amountMinor < 0 &&
    row.flowType !== "income" &&
    row.flowType !== "transfer"
  );
}

export function hidden({ kind }: SankeyRow) {
  switch (kind) {
    case "transfer":
    case "cash_advance":
    case "balance_transfer":
    case "loan_payment":
    case "cash_withdrawal":
    case "cc_payment":
      return true;
    case "adjustment":
    case "standard":
    case "refund":
    case "loan_interest":
      return false;
    default: {
      const unknown: never = kind;
      return unknown;
    }
  }
}

function statementPurchases(
  ids: readonly string[],
  rows: Map<string, SankeyRow>,
  legs: Set<string>,
  { out, incoming }: Pair,
) {
  const purchases: SankeyRow[] = [];
  if (!ids.length || new Set(ids).size !== ids.length || incoming.accountKind !== "credit_card")
    return null;
  for (const id of [...ids].sort()) {
    const row = rows.get(id);
    if (
      !row ||
      !isCardSpend(row) ||
      hidden(row) ||
      legs.has(id) ||
      row.accountId !== incoming.accountId ||
      row.currency !== incoming.currency ||
      row.effectiveDate > out.effectiveDate
    )
      return null;
    purchases.push(row);
  }
  return purchases;
}

interface SplitAmount {
  part: SankeySplit;
  value: number;
}

export function splitAmounts(row: SankeyRow, value: number): SplitAmount[] | null {
  if (!row.splits?.length || !row.amountMinor) return null;
  const parts = [...row.splits].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (
    parts.some((part) => Math.sign(part.amountMinor) !== Math.sign(row.amountMinor)) ||
    parts.reduce((sum, part) => sum + BigInt(part.amountMinor), 0n) !== BigInt(row.amountMinor)
  )
    return null;
  const amounts = allocate(
    value,
    parts.map((part) => Math.abs(part.amountMinor)),
  );
  return parts.map((part, index) => ({ part, value: amounts[index] ?? 0 }));
}

export function refundValues(purchase: SankeyRow, base: SankeyQuery["baseCurrency"]) {
  let credited = 0n;
  let creditedBase = 0;
  return (row: SankeyRow, unpaid?: { amount: number; base: number }) => {
    const snapshot = row.snapshot.baseCurrency === base.code ? row.snapshot.baseAmountMinor : null;
    if (row.currency !== purchase.currency)
      return snapshot === null ? null : { value: snapshot, fxDelta: 0n };
    if (purchase.snapshot.baseCurrency !== base.code) return null;
    credited += BigInt(row.amountMinor);
    const cumulative = snapshotAtPurchaseRate({
      amountMinor: safe(credited),
      currency: { code: row.currency, exponent: row.exponent },
      base,
      purchase: { ...purchase.snapshot, currency: purchase.currency },
    }).baseAmountMinor;
    if (cumulative === null) return null;
    let value = Math.max(0, cumulative - creditedBase);
    if (unpaid) {
      if (row.amountMinor === unpaid.amount) value = unpaid.base;
      else if (row.amountMinor < unpaid.amount) value = Math.min(value, unpaid.base);
      else value = Math.max(value, unpaid.base);
    }
    creditedBase += value;
    return { value, fxDelta: snapshot === null ? null : BigInt(snapshot) - BigInt(value) };
  };
}

export function refundSplits(remaining: SplitAmount[], amount: number) {
  const weights = remaining.map((split) => split.value);
  const absorbed = Math.min(
    amount,
    weights.reduce((sum, value) => sum + value, 0),
  );
  if (!absorbed) return { parts: [], excess: amount };
  const step = allocate(absorbed, weights);
  const parts = remaining.map((split, index) => {
    const value = step[index] ?? 0;
    split.value -= value;
    return { part: split.part, value };
  });
  return { parts, excess: amount - absorbed };
}

interface SplitBalance {
  part: SankeySplit;
  unpaid: number;
  paid: number;
}

function paySplits(splits: SplitBalance[], amount: number, paidToDate: number | null) {
  if (!amount) return [];
  const cumulative = splits.length === 2 && paidToDate !== null;
  const amounts = cumulative
    ? allocate(
        paidToDate,
        splits.map((split) => split.unpaid + split.paid),
      )
    : allocate(
        amount,
        splits.map((split) => split.unpaid),
      );
  return splits.map((split, i) => {
    const step = (amounts[i] ?? 0) - (cumulative ? split.paid : 0);
    split.unpaid -= step;
    split.paid += step;
    return { part: split.part, value: -step };
  });
}

function creditSplits(splits: SplitBalance[], absorbed: number, refund: number) {
  if (absorbed > 0) {
    const drop = allocate(
      absorbed,
      splits.map((split) => split.unpaid),
    );
    for (const [i, split] of splits.entries()) split.unpaid -= drop[i] ?? 0;
  }
  if (!refund) return [];
  const reversed = allocate(
    refund,
    splits.map((split) => split.paid),
  );
  return splits.map((split, i) => {
    const value = reversed[i] ?? 0;
    split.paid -= value;
    return { part: split.part, value };
  });
}

function cardBalance(row: SankeyRow, baseCurrency: SankeyQuery["baseCurrency"]) {
  const total = -row.amountMinor;
  const base =
    row.snapshot.baseCurrency === baseCurrency.code ? -row.snapshot.baseAmountMinor : null;
  const targets = base === null ? null : splitAmounts(row, base);
  const splits = targets?.map(({ part, value }) => ({ part, unpaid: value, paid: 0 }));
  const refundValue = refundValues(row, baseCurrency);
  let principal = total;
  let paid = 0;
  let paidBase = 0;
  let unpaidBase = base;
  const unpaid = () => principal - paid;

  function pay(amount: number) {
    paid += amount;
    if (base === null || unpaidBase === null) return null;
    const target = safe(roundHalfEven(BigInt(paid) * BigInt(base), BigInt(total)));
    const step = paid === principal ? unpaidBase : Math.min(unpaidBase, target - paidBase);
    unpaidBase -= step;
    paidBase += step;
    const parts = splits ? paySplits(splits, step, principal === total ? paidBase : null) : null;
    return { value: -step, parts };
  }

  function credit(source: SankeyRow) {
    const balance = unpaid();
    principal = Math.max(0, principal - source.amountMinor);
    paid = Math.min(paid, principal);
    if (unpaidBase === null) return null;
    const refund = refundValue(source, { amount: balance, base: unpaidBase });
    if (!refund) return null;
    const absorbed = Math.min(unpaidBase, refund.value);
    const value = Math.min(paidBase, refund.value - absorbed);
    unpaidBase -= absorbed;
    paidBase -= value;
    const parts = splits ? creditSplits(splits, absorbed, value) : null;
    return { value, parts, excess: refund.value - absorbed - value, fxDelta: refund.fxDelta };
  }
  return { unpaid, pay, credit };
}

export function cashShares(
  query: SankeyQuery,
  rows: Map<string, SankeyRow>,
  legs: Set<string>,
  pairs: Pair[],
) {
  const payments = pairs.filter((pair) => pair.transfer.kind === "cc_payment");
  const paymentIds = new Set(payments.map(({ out }) => out.id));
  const statements = new Map<string, readonly string[]>();
  const credits = [...rows.values()].filter(
    (row) => isCardRefund(row) && !hidden(row) && !legs.has(row.id) && row.flowType !== "transfer",
  );
  const listed = new Set<string>();
  for (const statement of query.statements ?? []) {
    if (!paymentIds.has(statement.paymentId)) throw new RangeError("orphan Statement");
    if (statements.has(statement.paymentId)) throw new RangeError("duplicate payment");
    statements.set(statement.paymentId, statement.purchaseIds);
    for (const id of statement.creditIds ?? []) {
      const credit = rows.get(id);
      if (
        !credit?.purchaseId ||
        !statement.purchaseIds.includes(credit.purchaseId) ||
        !isCardRefund(credit) ||
        credit.amountMinor <= 0 ||
        listed.has(id)
      )
        throw new RangeError("invalid statement credit");
      listed.add(id);
    }
  }
  const events = [
    ...credits.map((credit) => ({
      date: credit.effectiveDate,
      key: "0:" + credit.id,
      credit,
    })),
    ...payments.map((pair) => ({ date: pair.out.effectiveDate, key: "1:" + pair.out.id, pair })),
  ].sort((a, b) => {
    const left = a.date + a.key;
    const right = b.date + b.key;
    return left < right ? -1 : left > right ? 1 : 0;
  });
  const gaps = new Set<string>();
  const lastGapByCard = new Map<string, string>();
  const tainted = new Set<string>();
  function isTainted(purchase: SankeyRow) {
    const lastGap = lastGapByCard.get(purchase.accountId);
    return tainted.has(purchase.id) || (lastGap !== undefined && purchase.effectiveDate <= lastGap);
  }
  function paymentGap({ out, incoming }: Pair) {
    lastGapByCard.set(incoming.accountId, out.effectiveDate);
    if (out.effectiveDate >= query.period.from) gaps.add(out.id);
  }
  let refundFxDelta = 0n;
  const missingRates: SankeyRow[] = [];
  const shares: {
    row: SankeyRow;
    paymentId: string;
    settled: { value: number; parts: SplitAmount[] | null; excess?: number };
  }[] = [];
  const balances = new Map<string, ReturnType<typeof cardBalance>>();
  function balanceFor(row: SankeyRow) {
    let balance = balances.get(row.id);
    if (!balance) {
      balance = cardBalance(row, query.baseCurrency);
      balances.set(row.id, balance);
    }
    return balance;
  }
  for (const event of events) {
    if (event.date > query.period.to) break;
    if ("credit" in event) {
      const { credit } = event;
      const purchase = rows.get(credit.purchaseId ?? "");
      if (!purchase || purchase.accountId !== credit.accountId) {
        if (!purchase && listed.has(credit.id)) throw new RangeError("invalid credited purchase");
        if (event.date >= query.period.from) gaps.add(credit.id);
        continue;
      }
      if (
        !isCardSpend(purchase) ||
        hidden(purchase) ||
        legs.has(purchase.id) ||
        purchase.currency !== credit.currency
      )
        throw new RangeError("invalid credited purchase");
      const settled = balanceFor(purchase).credit(credit);
      if (event.date < query.period.from) continue;
      if (isTainted(purchase)) {
        gaps.add(credit.id);
        continue;
      }
      if (!settled || settled.fxDelta === null) {
        missingRates.push(settled ? credit : purchase);
        continue;
      }
      refundFxDelta += settled.fxDelta;
      if (settled.value || settled.excess)
        shares.push({ row: purchase, paymentId: credit.id, settled });
      continue;
    }
    const { pair } = event;
    const { out, incoming } = pair;
    const current = out.effectiveDate >= query.period.from;
    const purchases = statementPurchases(statements.get(out.id) ?? [], rows, legs, pair);
    if (!purchases) {
      paymentGap(pair);
      continue;
    }
    if (purchases.some(isTainted)) {
      for (const purchase of purchases) tainted.add(purchase.id);
      if (current) gaps.add(out.id);
    }
    const weights = purchases.map((row) => balanceFor(row).unpaid());
    const balance = weights.reduce((sum, n) => sum + BigInt(n), 0n);
    const payment = out.currency === incoming.currency ? -out.amountMinor : incoming.amountMinor;
    if (balance < BigInt(payment)) paymentGap(pair);
    if (!balance) continue;
    const parts = allocate(Math.min(safe(balance), payment), weights);
    for (const [i, row] of purchases.entries()) {
      const amount = parts[i];
      if (!amount) continue;
      const settled = balanceFor(row).pay(amount);
      if (!current) continue;
      if (!settled) missingRates.push(row);
      else shares.push({ row, paymentId: out.id, settled });
    }
  }
  return { gaps, shares, missingRates, refundFxDelta };
}
