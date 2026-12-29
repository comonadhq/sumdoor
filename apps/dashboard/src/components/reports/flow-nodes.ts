import type { SankeyProps } from "@sumdoor/ui/sankey";
import { useTranslations } from "next-intl";

import type { Graph } from "../../lib/search-params/flow";

type Colour = ReturnType<SankeyProps["describe"]>["band"];
export const bands: Record<string, Colour> = {
  income: "band-income",
  essential_regular: "band-essential",
  discretionary_irregular: "band-discretionary",
  fees_interest: "band-fees",
  savings_investment: "band-savings",
  loan_principal: "band-debt",
  kept_in_accounts: "band-kept",
  from_savings_credit: "band-debt",
  refunds: "band-refunds",
  income_reversal: "band-refunds",
};

export function useNodeName(graph: Graph | undefined) {
  const t = useTranslations();
  const words: Record<string, string> = {
    income: t("reports.flow.income"),
    essential_regular: t("reports.sankey.essential"),
    discretionary_irregular: t("reports.sankey.flexible"),
    fees_interest: t("reports.flow.fees"),
    savings_investment: t("reports.flow.savings"),
    loan_principal: t("reports.flow.debt"),
    kept_in_accounts: t("reports.sankey.kept"),
    from_savings_credit: t("reports.flow.withdrawal"),
    refunds: t("reports.flow.refunds"),
    income_reversal: t("reports.flow.reversal"),
    uncategorised: t("reports.flow.uncategorised"),
    unresolved: t("reports.flow.unresolved"),
    other: t("reports.flow.other"),
    savings: t("reports.flow.savingsAccount"),
    debt: t("reports.flow.debt"),
    investment: t("reports.flow.investments"),
  };
  return (id: string) => {
    const parts = id.split(":");
    const key = parts.at(-1) ?? "";
    const dimension = parts[0] === "merchant" ? graph?.merchants : graph?.categories;
    const name = dimension?.find((row) => row.id === key)?.name;
    if (parts[1] === "income" && !name) return t("reports.flow.income");
    return name ?? words[key] ?? t("reports.flow.uncategorised");
  };
}
