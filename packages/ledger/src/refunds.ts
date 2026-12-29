import { calendarDay, type CandidateRow, isCandidate } from "./candidates";

// Source: ADR 0013 D5.
export const PURCHASE_WINDOW_DAYS = 90;

interface Credit {
  readonly spaceId: string;
  readonly merchantId: string | null;
  readonly currency: string;
  readonly effectiveDate: string;
  readonly amountMinor: number | null;
}

interface Purchase extends CandidateRow {
  readonly merchantId: string | null;
  readonly kind: string;
}

export function refundHistory<T extends Purchase>(credit: Credit, rows: readonly T[]) {
  let days: number | null = null;
  let purchase: T | null = null;
  if (credit.merchantId === null || credit.amountMinor === null || credit.amountMinor <= 0)
    return { days, purchase };
  const date = calendarDay(credit.effectiveDate);
  for (const row of rows) {
    if (
      row.spaceId !== credit.spaceId ||
      row.merchantId !== credit.merchantId ||
      row.kind !== "standard" ||
      !isCandidate(row) ||
      row.amountMinor === null ||
      row.amountMinor >= 0
    )
      continue;
    const age = date - calendarDay(row.effectiveDate);
    if (!(age >= 0)) continue;
    if (days === null || age < days) days = age;
    if (
      age > PURCHASE_WINDOW_DAYS ||
      row.currency !== credit.currency ||
      -row.amountMinor < credit.amountMinor
    )
      continue;
    if (
      !purchase ||
      row.effectiveDate > purchase.effectiveDate ||
      (row.effectiveDate === purchase.effectiveDate && row.id < purchase.id)
    )
      purchase = row;
  }
  return { days, purchase };
}
