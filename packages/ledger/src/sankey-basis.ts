import { allocate, roundHalfEven } from "./money";
import { assertSafeInteger, bigintToSafeNumber as safe } from "./money/errors";
import type { SankeyQuery, SankeyRow, SankeyTransfer } from "./sankey-contract";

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
  const shares: {
    row: SankeyRow;
    paymentId: string;
    settled: { prevBase: number; nextBase: number } | null;
  }[] = [];
  const paid = new Map<string, number>();
  const credited = new Map<string, number>();
  function unpaid(row: SankeyRow) {
    return -row.amountMinor - (paid.get(row.id) ?? 0) - (credited.get(row.id) ?? 0);
  }
  function settle(row: SankeyRow, amount: number, paymentId: string, date: string) {
    const previous = paid.get(row.id) ?? 0;
    const next = safe(BigInt(previous) + BigInt(amount));
    if (next < 0 || next > -row.amountMinor) throw new RangeError("invalid purchase settlement");
    paid.set(row.id, next);
    if (date < query.period.from || date > query.period.to) return;
    const snapshot = row.snapshot;
    let settled = null;
    if (snapshot.baseCurrency === query.baseCurrency.code) {
      const base = BigInt(snapshot.baseAmountMinor);
      const prorate = (n: number) => roundHalfEven(BigInt(n) * base, -BigInt(row.amountMinor));
      settled = { prevBase: safe(prorate(previous)), nextBase: safe(prorate(next)) };
    }
    shares.push({ row, paymentId, settled });
  }
  for (const event of events) {
    if (event.date > query.period.to) break;
    if ("credit" in event) {
      const { credit } = event;
      const purchase = rows.get(credit.purchaseId ?? "");
      if (!purchase) {
        if (listed.has(credit.id)) throw new RangeError("invalid credited purchase");
        if (event.date >= query.period.from) gaps.add(credit.id);
        continue;
      }
      if (
        !isCardSpend(purchase) ||
        hidden(purchase) ||
        legs.has(purchase.id) ||
        purchase.accountId !== credit.accountId ||
        purchase.currency !== credit.currency
      )
        throw new RangeError("invalid credited purchase");
      const returned = Math.max(0, credit.amountMinor - unpaid(purchase));
      if (returned) settle(purchase, -returned, credit.id, event.date);
      credited.set(
        purchase.id,
        safe(BigInt(credited.get(purchase.id) ?? 0) + BigInt(credit.amountMinor)),
      );
      continue;
    }
    const { pair } = event;
    const { out, incoming } = pair;
    const current = out.effectiveDate >= query.period.from;
    const purchases = statementPurchases(statements.get(out.id) ?? [], rows, legs, pair);
    if (!purchases) {
      if (current) gaps.add(out.id);
      continue;
    }
    const weights = purchases.map(unpaid);
    const balance = weights.reduce((sum, n) => sum + BigInt(n), 0n);
    const payment = out.currency === incoming.currency ? -out.amountMinor : incoming.amountMinor;
    if (balance < BigInt(payment) && current) gaps.add(out.id);
    if (!balance) continue;
    const parts = allocate(Math.min(safe(balance), payment), weights);
    for (const [i, row] of purchases.entries()) {
      const amount = parts[i];
      if (amount) settle(row, amount, out.id, out.effectiveDate);
    }
  }
  return { gaps, shares };
}
