import { snapshotAtPurchaseRate } from "./fx";
import { allocate, roundHalfEven } from "./money";
import { assertSafeInteger, bigintToSafeNumber as safe } from "./money/errors";
import type { SankeyQuery, SankeyRow, SankeySplit, SankeyTransfer } from "./sankey-contract";

function add(left: number, right: number) {
  return safe(BigInt(left) + BigInt(right));
}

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

export function refundableAmounts(purchase: SankeyRow, baseCurrency: string) {
  const value =
    purchase.snapshot.baseCurrency === baseCurrency ? -purchase.snapshot.baseAmountMinor : null;
  const parts = value === null ? null : splitAmounts(purchase, value);
  return {
    value,
    remaining: parts ?? (value === null ? null : [{ part: purchase, value }]),
    splitUnavailable: !!purchase.splits?.length && !parts,
  };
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
    let value = Math.max(0, add(cumulative, -creditedBase));
    if (unpaid) {
      if (row.amountMinor === unpaid.amount) value = unpaid.base;
      else if (row.amountMinor < unpaid.amount) value = Math.min(value, unpaid.base);
      else value = Math.max(value, unpaid.base);
    }
    creditedBase = add(creditedBase, value);
    const fxDelta =
      snapshot === null || row.refundFxDeltaMinor === null
        ? null
        : BigInt(snapshot) + BigInt(row.refundFxDeltaMinor ?? 0) - BigInt(value);
    return { value, fxDelta };
  };
}

function cappedShares(amount: number, weights: number[]) {
  const absorbed = Math.min(amount, weights.reduce(add, 0));
  return { step: absorbed ? allocate(absorbed, weights) : [], excess: add(amount, -absorbed) };
}

export function refundSplits(remaining: SplitAmount[], amount: number) {
  const { step, excess } = cappedShares(
    amount,
    remaining.map((split) => split.value),
  );
  const parts = remaining.map((split, index) => {
    const value = step[index] ?? 0;
    split.value = add(split.value, -value);
    return { part: split.part, value };
  });
  return { parts, excess };
}

interface CashRefund {
  value: number;
  excess: number;
  parts: SplitAmount[] | null;
  fxDelta: bigint | null;
}

interface SplitBalance {
  part: SankeySplit;
  unpaid: number;
  paid: number;
  refundedUnpaid: number;
  pendingRefunds: { remaining: number; part: SplitAmount; refund: CashRefund }[];
}

function settleRefundedDebt(split: SplitBalance, amount: number, settlement: "payment" | "credit") {
  split.refundedUnpaid = add(split.refundedUnpaid, -amount);
  while (amount > 0) {
    const pending = split.pendingRefunds.at(-1);
    if (!pending) throw new RangeError("missing cash refund");
    const step = Math.min(amount, pending.remaining);
    if (settlement === "credit") {
      pending.part.value = add(pending.part.value, -step);
      pending.refund.value = add(pending.refund.value, -step);
      pending.refund.excess = add(pending.refund.excess, step);
    }
    pending.remaining = add(pending.remaining, -step);
    amount = add(amount, -step);
    if (!pending.remaining) split.pendingRefunds.pop();
  }
}

function paySplits(splits: SplitBalance[], amount: number, paidToDate: number | null) {
  if (!amount) return [];
  const cumulative = splits.length === 2 && paidToDate !== null;
  const amounts = cumulative
    ? allocate(
        paidToDate,
        splits.map((split) => add(split.unpaid, split.paid)),
      )
    : allocate(
        amount,
        splits.map((split) => add(split.unpaid, split.refundedUnpaid)),
      );
  return splits.map((split, i) => {
    const step = add(amounts[i] ?? 0, cumulative ? -split.paid : 0);
    const refunded = Math.min(step, split.refundedUnpaid);
    settleRefundedDebt(split, refunded, "payment");
    const applied = add(step, -refunded);
    split.unpaid = add(split.unpaid, -applied);
    split.paid = add(split.paid, applied);
    return { part: split.part, value: -step };
  });
}

function creditSplits(
  splits: SplitBalance[],
  absorbed: number,
  cash: number,
  fxDelta: bigint | null,
) {
  function take(field: "unpaid" | "paid", amount: number) {
    const shares = cappedShares(
      amount,
      splits.map((split) => split[field]),
    );
    for (const [i, split] of splits.entries())
      split[field] = add(split[field], -(shares.step[i] ?? 0));
    return shares;
  }
  if (absorbed) {
    const { excess } = take("unpaid", absorbed);
    if (excess) {
      const cancelled = allocate(
        excess,
        splits.map((split) => split.refundedUnpaid),
      );
      for (const [i, split] of splits.entries())
        settleRefundedDebt(split, cancelled[i] ?? 0, "credit");
    }
  }
  const paid = take("paid", cash);
  const unpaid = take("unpaid", paid.excess);
  const refund: CashRefund = {
    value: add(cash, -unpaid.excess),
    excess: unpaid.excess,
    parts: null,
    fxDelta,
  };
  refund.parts = splits.map((split, i) => {
    const returned = unpaid.step[i] ?? 0;
    const part = { part: split.part, value: add(paid.step[i] ?? 0, returned) };
    split.refundedUnpaid = add(split.refundedUnpaid, returned);
    if (returned) split.pendingRefunds.push({ remaining: returned, part, refund });
    return part;
  });
  return refund;
}

function cardBalance(row: SankeyRow, baseCurrency: SankeyQuery["baseCurrency"]) {
  const total = -row.amountMinor;
  const { value: base, remaining, splitUnavailable } = refundableAmounts(row, baseCurrency.code);
  const splits: SplitBalance[] = (remaining ?? []).map(({ part, value }) => ({
    part,
    unpaid: value,
    paid: 0,
    refundedUnpaid: 0,
    pendingRefunds: [],
  }));
  const refundValue = refundValues(row, baseCurrency);
  let credited = false;
  let due = total;
  let paid = 0;
  let paidBase = 0;
  let unpaidBase = base;
  const unpaid = () => due;

  function pay(amount: number) {
    due = add(due, -amount);
    paid = add(paid, amount);
    if (base === null || unpaidBase === null) return null;
    const target = safe(roundHalfEven(BigInt(paid) * BigInt(base), BigInt(total)));
    const step = due === 0 ? unpaidBase : Math.min(unpaidBase, add(target, -paidBase));
    unpaidBase = add(unpaidBase, -step);
    paidBase = add(paidBase, step);
    const parts = paySplits(splits, step, credited ? null : paidBase);
    return { value: -step, parts: splitUnavailable ? null : parts };
  }

  function credit(source: SankeyRow, sameCard: boolean) {
    const balance = due;
    if (sameCard) due = Math.max(0, add(due, -source.amountMinor));
    if (unpaidBase === null) return null;
    const refund = refundValue(
      source,
      sameCard ? { amount: balance, base: unpaidBase } : undefined,
    );
    if (!refund) return null;
    credited = true;
    const absorbed = sameCard ? Math.min(unpaidBase, refund.value) : 0;
    unpaidBase = add(unpaidBase, -absorbed);
    const cash = add(refund.value, -absorbed);
    const settled = creditSplits(splits, absorbed, cash, refund.fxDelta);
    if (splitUnavailable) settled.parts = null;
    return settled;
  }
  return { unpaid, pay, credit, splitUnavailable };
}

export function cashShares(
  query: SankeyQuery,
  rows: Map<string, SankeyRow>,
  legs: Set<string>,
  pairs: Pair[],
  credits: { credit: SankeyRow; purchase: SankeyRow }[],
) {
  const payments = pairs.filter((pair) => pair.transfer.kind === "cc_payment");
  const paymentIds = new Set(payments.map(({ out }) => out.id));
  const statements = new Map<string, readonly string[]>();
  const listed = new Set<string>();
  for (const statement of query.statements ?? []) {
    if (!paymentIds.has(statement.paymentId)) throw new RangeError("orphan Statement");
    if (statements.has(statement.paymentId)) throw new RangeError("duplicate payment");
    statements.set(statement.paymentId, statement.purchaseIds);
    for (const id of statement.creditIds ?? []) {
      const credit = rows.get(id);
      if (
        !credit?.purchaseId ||
        !rows.has(credit.purchaseId) ||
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
    ...credits.map(({ credit, purchase }) => ({
      date: credit.effectiveDate,
      key: "0:" + credit.id,
      credit,
      purchase,
    })),
    ...payments.map((pair) => ({ date: pair.out.effectiveDate, key: "1:" + pair.out.id, pair })),
    ...(query.priorPaymentGaps ?? []).map((gap) => ({
      date: gap.effectiveDate,
      key: "1:" + gap.paymentId,
      gap,
    })),
  ].sort((a, b) => {
    const left = a.date + a.key;
    const right = b.date + b.key;
    return left < right ? -1 : left > right ? 1 : 0;
  });
  const gaps = new Set<string>();
  const unavailableSplits = new Set<string>();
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
    countedId: string;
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
    if ("gap" in event) {
      lastGapByCard.set(event.gap.accountId, event.date);
      continue;
    }
    if ("credit" in event) {
      const { credit, purchase } = event;
      const onCard = isCardRefund(credit);
      const sameCard = onCard && purchase.accountId === credit.accountId;
      if (sameCard && purchase.currency !== credit.currency)
        throw new RangeError("invalid credited purchase");
      const balance = balanceFor(purchase);
      const settled = balance.credit(credit, sameCard);
      if (event.date < query.period.from) continue;
      if (balance.splitUnavailable) unavailableSplits.add(purchase.id);
      if (onCard && (!sameCard || isTainted(purchase))) {
        gaps.add(credit.id);
        continue;
      }
      if (!settled || settled.fxDelta === null) {
        missingRates.push(settled ? credit : purchase);
        continue;
      }
      refundFxDelta += settled.fxDelta;
      if (!onCard || settled.value || settled.excess)
        shares.push({
          row: purchase,
          paymentId: credit.id,
          countedId: onCard ? purchase.id : credit.id,
          settled,
        });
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
      else shares.push({ row, paymentId: out.id, countedId: row.id, settled });
    }
  }
  return { gaps, shares, missingRates, refundFxDelta, unavailableSplits };
}
