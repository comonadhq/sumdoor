import { LIST_VIEW, NO_FILTERS, transactionsQuery } from "../../lib/search-params/transactions";
import type { Transaction } from "../transactions/door-types";

export const PAYMENTS = {
  ...transactionsQuery({
    ...NO_FILTERS,
    view: LIST_VIEW,
    status: ["posted"],
    kind: ["standard"],
    synthetic: false,
  }),
  amountMaxMinor: -1,
};

type Payment = Pick<
  Transaction,
  | "id"
  | "merchantId"
  | "displayName"
  | "rawDescription"
  | "counterpartyName"
  | "logo"
  | "baseAmountMinor"
  | "effectiveDate"
>;
type Spend =
  { state: "ready"; data: { currency: string; amountMinor: number } } | { state: "not_available" };
type Group = { latest: Payment; count: number; spend: Spend };

function addPayment(total: Spend | undefined, figure: Payment["baseAmountMinor"]): Spend {
  if (figure.state !== "ready" || total?.state === "not_available")
    return { state: "not_available" };
  const { currency, amountMinor } = figure.data;
  if (total && total.data.currency !== currency) return { state: "not_available" };
  const sum = (total?.data.amountMinor ?? 0) - amountMinor;
  return Number.isSafeInteger(sum)
    ? { state: "ready", data: { amountMinor: sum, currency } }
    : { state: "not_available" };
}

function nonBlank(value: string | null | undefined) {
  return value?.trim() || null;
}

function bankDescription(payment: Payment) {
  return nonBlank(payment.rawDescription) ?? nonBlank(payment.counterpartyName);
}

export function paymentName(payment: Payment, unnamed: string) {
  return (
    nonBlank(payment.logo?.name) ??
    bankDescription(payment) ??
    nonBlank(payment.displayName) ??
    unnamed
  );
}

export function directoryOf(payments: readonly Payment[]) {
  const matched = new Map<string, Group>();
  const unresolved = new Map<string, Group>();
  for (const payment of payments) {
    const groups = payment.merchantId ? matched : unresolved;
    const key = payment.merchantId ?? bankDescription(payment) ?? payment.id;
    const group = groups.get(key);
    groups.set(key, {
      latest: group?.latest ?? payment,
      count: (group?.count ?? 0) + 1,
      spend: addPayment(group?.spend, payment.baseAmountMinor),
    });
  }
  const top = [...matched.values()].sort((a, b) => {
    if (a.spend.state !== b.spend.state) return a.spend.state === "ready" ? -1 : 1;
    if (a.spend.state === "ready" && b.spend.state === "ready")
      return b.spend.data.amountMinor - a.spend.data.amountMinor || b.count - a.count;
    return b.count - a.count;
  });
  return { top, unresolved: [...unresolved.values()] };
}
