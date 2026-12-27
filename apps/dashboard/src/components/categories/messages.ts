import type { FlowType } from "@sumdoor/categories";
import type { MessageKey } from "@sumdoor/i18n";

export const FLOW_TYPES = [
  "income",
  "essential_regular",
  "discretionary_irregular",
  "fees_interest",
  "savings_investment",
  "loan_principal",
  "refund",
  "transfer",
  "uncategorised",
] as const satisfies readonly FlowType[];

export const FLOW_TYPE_MESSAGE_KEYS = {
  income: "categories.flowType.income",
  essential_regular: "categories.flowType.essentialRegular",
  discretionary_irregular: "categories.flowType.discretionaryIrregular",
  fees_interest: "categories.flowType.feesInterest",
  savings_investment: "categories.flowType.savingsInvestment",
  loan_principal: "categories.flowType.loanPrincipal",
  refund: "categories.flowType.refund",
  transfer: "categories.flowType.transfer",
  uncategorised: "categories.flowType.uncategorised",
} as const satisfies Record<FlowType, MessageKey>;

export const CATEGORY_ACTIVITY_MESSAGE_KEYS = {
  category_created: "categories.activity.created",
  category_updated: "categories.activity.updated",
  category_deleted: "categories.activity.deleted",
} as const satisfies Record<string, MessageKey>;
