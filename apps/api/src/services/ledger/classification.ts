import {
  deriveFlowType,
  type FlowTypeInput,
  isRefund,
  type RefundInput,
} from "@sumdoor/categories";
import type { TransactionRow } from "@sumdoor/db/queries/transactions";

type Signals = Pick<
  TransactionRow,
  "flowTypeOverride" | "kind" | "providerCategory" | "providerMode" | "amountMinor"
>;

export function derivedFlow(
  row: Signals,
  categoryFlowTypeDefault: FlowTypeInput["categoryFlowTypeDefault"],
) {
  return deriveFlowType({
    flowTypeOverride: row.flowTypeOverride,
    kind: row.kind,
    providerCategory: row.providerCategory,
    providerMode: row.providerMode,
    series: null,
    categoryFlowTypeDefault,
    amountMinor: row.amountMinor ?? 0,
  });
}

export function refundKind(input: RefundInput): RefundInput["kind"] {
  if (input.kind !== "standard" && input.kind !== "refund") return input.kind;
  return isRefund(input) ? "refund" : "standard";
}
