import type { z } from "zod";

import type { AccountClassification } from "./accounts";
import { calendarDay, type CandidateRow } from "./candidates";
import type { FxSnapshot } from "./fx";
import { MAX_EXPONENT, MIN_EXPONENT } from "./money/errors";
import type { TransferKind, TransferVerdict } from "./transfers";

export const bands = [
  "essential_regular",
  "discretionary_irregular",
  "fees_interest",
  "savings_investment",
  "loan_principal",
] as const;
export type Band = (typeof bands)[number];
const bases = ["accrual", "cash"] as const;
const reasons = [
  "missing_rate",
  "history_shallow",
  "statement_gap",
  "split_unavailable",
  "needs_review",
  "no_original_amount",
] as const;
export type Gap = (typeof reasons)[number];

export function validCurrency(code: unknown): boolean {
  return typeof code === "string" && /^[A-Z]{3}$/.test(code) && code !== "XXX";
}

export function validPeriod({ from, to }: { from: string; to: string }): boolean {
  return calendarDay(from) <= calendarDay(to);
}

function graphSchemas(schema: typeof z) {
  const id = schema.string().min(1);
  const node = schema.strictObject({
    id,
    column: schema.enum(["source", "band", "category", "merchant"]),
    amountMinor: schema.int().positive(),
  });
  const link = schema.strictObject({
    source: id,
    target: id,
    amountMinor: schema.int().positive(),
    transactionIds: schema.array(id).min(1),
  });
  return { id, node, link };
}

/** The caller supplies its Zod instance at the report boundary. */
export function sankeySchemas(schema: typeof z) {
  const period = schema
    .strictObject({ from: schema.string(), to: schema.string() })
    .refine(validPeriod);
  const basis = schema.enum(bases);
  const currency = schema.string().refine(validCurrency);
  const query = schema.strictObject({
    period,
    basis,
    baseCurrency: schema.strictObject({
      code: currency,
      exponent: schema.int().min(MIN_EXPONENT).max(MAX_EXPONENT),
    }),
    topMerchantsPerCategory: schema.int().nonnegative().optional(),
  });
  const { id, node, link } = graphSchemas(schema);
  const graph = { period, basis, nodes: schema.array(node), links: schema.array(link) };
  const props = schema
    .strictObject({
      ...graph,
      mask: schema.boolean(),
      partial: schema.boolean(),
    })
    .refine(validGraph);
  const coverage = schema
    .strictObject({
      status: schema.enum(["complete", "partial", "not_available"]),
      reasons: schema.array(schema.enum(reasons)),
      countedRows: schema.int().nonnegative(),
      omittedRows: schema.int().nonnegative(),
      completeFrom: schema.iso.date().nullable(),
      accounts: schema.int().nonnegative(),
      coveredAccounts: schema.int().nonnegative(),
      unavailableSplitIds: schema.array(id),
    })
    .refine(({ coveredAccounts, accounts }) => coveredAccounts <= accounts);
  const summary = schema
    .strictObject({
      incomeMinor: schema.int(),
      spendMinor: schema.int().nonnegative(),
      refundsMinor: schema.int().nonnegative(),
      fromSavingsCreditMinor: schema.int().nonnegative(),
      keptInAccountsMinor: schema.int().nonnegative(),
      sourcesMinor: schema.int().nonnegative(),
      sinksMinor: schema.int().nonnegative(),
      refundFxDeltaMinor: schema.int(),
      bands: schema.record(schema.enum(bands), schema.int().nonnegative()),
    })
    .refine(
      ({ spendMinor, bands }) =>
        BigInt(spendMinor) ===
        BigInt(bands.essential_regular) +
          BigInt(bands.discretionary_irregular) +
          BigInt(bands.fees_interest),
    );
  const report = schema
    .strictObject({
      ...graph,
      baseCurrency: query.shape.baseCurrency,
      coverage,
      currencySwitch: schema
        .strictObject({
          status: schema.enum(["updating", "failed"]),
          to: currency,
        })
        .optional(),
      summary: summary.nullable(),
      impliedFxCostMinor: schema.int().nullable(),
    })
    .refine(validGraph)
    .refine(({ summary, coverage, nodes }) => {
      if (coverage.status === "not_available") return summary === null && !nodes.length;
      if (!summary) return false;
      const sources = nodes
        .filter((node) => node.column === "source")
        .reduce((sum, node) => sum + BigInt(node.amountMinor), 0n);
      return (
        sources === BigInt(summary.sourcesMinor) && summary.sourcesMinor === summary.sinksMinor
      );
    });
  return { query, props, report };
}

type Schemas = ReturnType<typeof sankeySchemas>;
export type SankeyProps = z.infer<Schemas["props"]>;
export type SankeyReport = z.infer<Schemas["report"]>;
type GraphSchemas = ReturnType<typeof graphSchemas>;
export type SankeyNode = z.infer<GraphSchemas["node"]>;
export type SankeyLink = z.infer<GraphSchemas["link"]>;

export interface SankeySplit {
  readonly id: string;
  readonly amountMinor: number;
  readonly categoryId: string | null;
  readonly flowType: Band | "income" | "transfer" | "refund" | "uncategorised";
}

export interface SankeyRow extends CandidateRow, SankeySplit {
  readonly amountMinor: number;
  readonly accountKind: string;
  readonly classification?: AccountClassification;
  readonly exponent: number;
  readonly kind: TransferKind | "standard" | "adjustment" | "loan_interest" | "refund";
  readonly merchantId: string | null;
  readonly merchantResolved?: boolean;
  readonly snapshot: FxSnapshot;
  readonly splits?: readonly SankeySplit[];
  readonly purchaseId?: string | null;
  readonly refundFxDeltaMinor?: number | null;
  readonly lockedFields?: readonly string[];
}

export type SankeyTransfer = Pick<
  Extract<TransferVerdict, { status: "auto" }>,
  "outflowId" | "inflowId" | "feeTxnIds" | "kind" | "fxSpreadMinor" | "fxSpreadCurrency"
> & { readonly status: "auto" | "confirmed" };

export interface SankeyQuery extends z.infer<Schemas["query"]> {
  readonly rows: readonly SankeyRow[];
  readonly transfers?: readonly SankeyTransfer[];
  readonly priorPaymentGaps?: readonly {
    readonly paymentId: string;
    readonly accountId: string;
    readonly effectiveDate: string;
  }[];
  readonly statements?: readonly {
    readonly paymentId: string;
    readonly purchaseIds: readonly string[];
    readonly creditIds?: readonly string[];
  }[];
  readonly baseCurrencyRun?: { readonly status: "running" | "failed"; readonly to: string } | null;
  readonly history?: {
    readonly completeFrom: string | null;
    readonly accounts: number;
    readonly coveredAccounts: number;
  };
}

export function validGraph({ nodes, links }: { nodes: SankeyNode[]; links: SankeyLink[] }) {
  const columns = { source: 0, band: 1, category: 2, merchant: 3 };
  const totals = new Map(
    nodes.map((node) => [
      node.id,
      { ...node, incoming: 0n, outgoing: 0n, targets: new Set<string>() },
    ]),
  );
  if (totals.size !== nodes.length) return false;
  for (const link of links) {
    const from = totals.get(link.source);
    const to = totals.get(link.target);
    if (
      !from ||
      !to ||
      from.targets.has(link.target) ||
      new Set(link.transactionIds).size !== link.transactionIds.length ||
      columns[to.column] !== columns[from.column] + 1 ||
      !Number.isSafeInteger(link.amountMinor) ||
      link.amountMinor <= 0
    )
      return false;
    from.targets.add(link.target);
    from.outgoing += BigInt(link.amountMinor);
    to.incoming += BigInt(link.amountMinor);
  }
  let residual = 0n;
  for (const node of totals.values()) {
    if (!Number.isSafeInteger(node.amountMinor) || node.amountMinor <= 0) return false;
    const amount = BigInt(node.amountMinor);
    if (node.column === "source") residual += amount;
    else if (node.incoming !== amount) return false;
    if (node.outgoing === 0n && node.column !== "source") residual -= amount;
    else if (node.outgoing !== amount) return false;
  }
  return residual === 0n;
}
