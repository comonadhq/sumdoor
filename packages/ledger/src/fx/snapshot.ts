import { convert } from "../money/convert";

const RATE_INTO_ITSELF = "1.0000000000";

export type MoneyCurrency = { readonly code: string; readonly exponent: number };

export type DatedRate = { readonly rate: string; readonly rateDate: string };

export type CompleteFxSnapshot = {
  readonly baseAmountMinor: number;
  readonly baseCurrency: string;
  readonly fxRate: string;
  readonly fxRateDate: string;
};

export type AbsentFxSnapshot = { readonly [Column in keyof CompleteFxSnapshot]: null };

export type FxSnapshot = CompleteFxSnapshot | AbsentFxSnapshot;

export type PurchaseSnapshot = FxSnapshot & { readonly currency: string };

export const ABSENT_FX_SNAPSHOT: AbsentFxSnapshot = {
  baseAmountMinor: null,
  baseCurrency: null,
  fxRate: null,
  fxRateDate: null,
};

/** Gives the date that `transactions.effective_date` holds for the same two dates (ADR 0012 D3). */
export function effectiveDateOf(row: {
  readonly authorizedDate: string | null;
  readonly bookedDate: string | null;
}): string {
  const date = row.authorizedDate ?? row.bookedDate;
  if (date === null) {
    throw new RangeError("a Transaction needs an authorised date or a booked date");
  }
  return date;
}

function snapshotAt(
  amountMinor: number,
  currency: MoneyCurrency,
  base: MoneyCurrency,
  { rate, rateDate }: DatedRate,
): CompleteFxSnapshot {
  return {
    baseAmountMinor: convert(amountMinor, rate, currency.exponent, base.exponent),
    baseCurrency: base.code,
    fxRate: rate,
    fxRateDate: rateDate,
  };
}

/**
 * Converts one Transaction into the Base currency at the rate of its Effective date.
 * It gives four nulls where the rate of that date, the Base currency or the amount is missing (I10).
 */
export function snapshotAtEffectiveDate(row: {
  readonly amountMinor: number | null;
  readonly currency: MoneyCurrency;
  readonly effectiveDate: string;
  readonly base: MoneyCurrency | null;
  readonly rate: DatedRate | null;
}): FxSnapshot {
  const { amountMinor, currency, effectiveDate, base } = row;
  if (amountMinor === null || base === null) return ABSENT_FX_SNAPSHOT;
  const rate =
    currency.code === base.code ? { rate: RATE_INTO_ITSELF, rateDate: effectiveDate } : row.rate;
  if (rate === null || rate.rateDate !== effectiveDate) return ABSENT_FX_SNAPSHOT;
  return snapshotAt(amountMinor, currency, base, rate);
}

/**
 * Converts a matched refund at the rate and the rate date of its purchase (ADR 0003 D4).
 * `base` is the currency that the snapshot of the purchase names.
 */
export function snapshotAtPurchaseRate(refund: {
  readonly amountMinor: number | null;
  readonly currency: MoneyCurrency;
  readonly base: MoneyCurrency | null;
  readonly purchase: PurchaseSnapshot;
}): FxSnapshot {
  const { amountMinor, currency, base, purchase } = refund;
  if (currency.code !== purchase.currency) {
    throw new RangeError(
      `a refund in ${currency.code} cannot take the rate of a purchase in ${purchase.currency}`,
    );
  }
  if (amountMinor === null || base === null || purchase.fxRate === null) return ABSENT_FX_SNAPSHOT;
  return snapshotAt(amountMinor, currency, base, {
    rate: purchase.fxRate,
    rateDate: purchase.fxRateDate,
  });
}
