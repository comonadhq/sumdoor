import type { AccountClassification, TransactionKind } from "@sumdoor/db/vocabularies";

// Source: ADR 0013 D5.
export const REFUND_WINDOW_DAYS = 180;

export type RefundInput = {
  readonly kind: TransactionKind;
  readonly amountMinor: number;
  readonly accountClassification: AccountClassification;
  readonly daysSinceMerchantOutflow: number | null;
};

function hasPriorOutflow(days: number | null): boolean {
  return days !== null && days >= 0 && days <= REFUND_WINDOW_DAYS;
}

/**
 * True when the Transaction becomes `kind = refund` by ADR 0013 D5.
 * `daysSinceMerchantOutflow` counts from the latest earlier outflow at the same Merchant in the Space.
 */
export function isRefund(input: RefundInput): boolean {
  switch (input.kind) {
    case "standard":
    case "refund":
      return (
        input.amountMinor > 0 &&
        (input.accountClassification === "liability" ||
          hasPriorOutflow(input.daysSinceMerchantOutflow))
      );
    case "transfer":
    case "cc_payment":
    case "cash_advance":
    case "balance_transfer":
    case "loan_payment":
    case "loan_interest":
    case "adjustment":
    case "cash_withdrawal":
      return false;
    default: {
      const unknown: never = input.kind;
      return unknown;
    }
  }
}
