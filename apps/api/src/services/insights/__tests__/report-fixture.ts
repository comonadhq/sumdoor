import type { SankeyQuery, SankeyRow, SankeyTransfer } from "@sumdoor/ledger/sankey";

import frozen from "../../../../../../packages/ledger/goldens/sankey/goldens.json";
import { SANKEY } from "../basis";

export const baseCurrency = SANKEY.query.shape.baseCurrency.parse(frozen.results[0]?.baseCurrency);
export const january = { from: "2026-01-01", to: "2026-01-31" };
export const february = { from: "2026-02-01", to: "2026-02-28" };
export const card = { accountId: "card", accountKind: "credit_card" };

export function row(id: string, amountMinor: number, changes: Partial<SankeyRow> = {}): SankeyRow {
  const effectiveDate = changes.effectiveDate ?? january.to;
  return {
    id,
    spaceId: "test",
    accountId: "current",
    accountKind: "checking",
    currency: baseCurrency.code,
    exponent: baseCurrency.exponent,
    amountMinor,
    effectiveDate,
    status: "posted",
    synthetic: false,
    kind: "standard",
    flowType: amountMinor > 0 ? "income" : "discretionary_irregular",
    categoryId: "food",
    merchantId: "shop",
    snapshot: {
      baseCurrency: baseCurrency.code,
      baseAmountMinor: amountMinor,
      fxRate: "1",
      fxRateDate: effectiveDate,
    },
    ...changes,
  };
}

export function pair(
  outflowId: string,
  inflowId: string,
  changes: Partial<SankeyTransfer> = {},
): SankeyTransfer {
  return {
    outflowId,
    inflowId,
    kind: "transfer",
    status: "auto",
    feeTxnIds: [],
    fxSpreadMinor: null,
    fxSpreadCurrency: null,
    ...changes,
  };
}

export function facts(rows: SankeyRow[], options: Partial<SankeyQuery> = {}): SankeyQuery {
  return {
    rows,
    period: january,
    basis: "accrual",
    baseCurrency,
    ...options,
  };
}
