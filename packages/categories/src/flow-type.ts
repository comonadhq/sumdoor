import type {
  CategoryFlowTypeDefault,
  FlowType,
  TransactionKind,
  TransactionProviderMode,
} from "@sumdoor/db/vocabularies";

export type Importance = "essential" | "subscription" | "income" | "transfer" | "other";

export type SeriesSignal = {
  readonly userConfirmed: boolean;
  readonly importance: Importance;
  readonly flowTypeOverride: FlowType | null;
};

export type FlowTypeInput = {
  readonly flowTypeOverride: FlowType | null;
  readonly kind: TransactionKind;
  readonly providerCategory: string | null;
  readonly providerMode: TransactionProviderMode | null;
  readonly series: SeriesSignal | null;
  readonly categoryFlowTypeDefault: CategoryFlowTypeDefault | null;
  readonly amountMinor: number;
};

const TAX_CODES: ReadonlySet<string> = new Set([
  "GOVERNMENT_AND_NON_PROFIT_TAX_PAYMENT",
  "fees_and_charges.taxes",
]);

function hasInstitutionFeeSignal({ providerCategory, providerMode }: FlowTypeInput): boolean {
  if (providerCategory !== null) {
    if (TAX_CODES.has(providerCategory)) return false;
    if (providerCategory.startsWith("BANK_FEES_")) return true;
    if (providerCategory === "fees_and_charges.provider_fee") return true;
  }
  return providerMode === "fee";
}

function fromImportance(importance: Importance): FlowType | null {
  switch (importance) {
    case "essential":
    case "subscription":
      return "essential_regular";
    case "income":
      return "income";
    case "transfer":
    case "other":
      return null;
    default: {
      const unknown: never = importance;
      return unknown;
    }
  }
}

function fromSeries(series: SeriesSignal | null): FlowType | null {
  if (series === null || !series.userConfirmed) return null;
  return series.flowTypeOverride ?? fromImportance(series.importance);
}

function fromSign({ amountMinor, categoryFlowTypeDefault }: FlowTypeInput): FlowType {
  if (amountMinor < 0) return categoryFlowTypeDefault ?? "uncategorised";
  return amountMinor > 0 ? "income" : "uncategorised";
}

/**
 * The Flow type of a Transaction by ADR 0013 D4: top-down, the first match wins.
 * An outflow is negative. A caller skips a row whose `locked_fields` names `flow_type`.
 */
export function deriveFlowType(input: FlowTypeInput): FlowType {
  if (input.flowTypeOverride !== null) return input.flowTypeOverride;
  switch (input.kind) {
    case "transfer":
    case "cc_payment":
    case "cash_advance":
    case "balance_transfer":
    case "loan_payment":
    case "cash_withdrawal":
      return "transfer";
    case "loan_interest":
      return "fees_interest";
    case "refund":
      return hasInstitutionFeeSignal(input) ? "fees_interest" : "refund";
    case "standard":
    case "adjustment":
      if (hasInstitutionFeeSignal(input)) return "fees_interest";
      return fromSeries(input.series) ?? fromSign(input);
    default: {
      const unknown: never = input.kind;
      return unknown;
    }
  }
}
