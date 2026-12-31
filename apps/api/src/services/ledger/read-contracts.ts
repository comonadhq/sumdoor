import { createHash } from "node:crypto";

import {
  type AccountFigure,
  getAccountById,
  getAccountSpaceId,
  listAccountFigures,
} from "@sumdoor/db/queries/accounts";
import {
  hasDailyBalance,
  listAccountBalances,
  listDailyFlows,
  listSpaceValuations,
} from "@sumdoor/db/queries/balances";
import type { Db } from "@sumdoor/db/queries/db";
import {
  cardPaymentsForRefunds,
  reportFacts,
  reportMinorUnits,
} from "@sumdoor/db/queries/report-rows";
import {
  ENRICHMENT_FIELDS,
  MERCHANT_COLUMNS,
  visibleTransactionsWhere,
} from "@sumdoor/db/queries/transactions";
import { type Leg, transferRows } from "@sumdoor/db/queries/transfers";
import {
  accounts,
  attachments,
  duplicateCandidates,
  exports as exportJobs,
  importBatches,
  transactions,
  transactionSplits,
} from "@sumdoor/db/schema";
import { TRANSFER_KINDS } from "@sumdoor/db/vocabularies";
import { type DatedRate } from "@sumdoor/ledger/fx";
import {
  type SankeyQuery,
  type SankeyRow,
  type SankeyTransfer,
  skipsSankeyRow,
} from "@sumdoor/ledger/sankey";
import type { Read, Reason } from "@sumdoor/permissions/read";
import { and, asc, between, desc, eq, gt, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";

import { baseCurrency as activeCurrency } from "../access/read-contracts";
import { type BaseCurrencyRun, baseCurrencyRun, rateOn } from "../fx/read-contracts";
import { NO_CURRENCY } from "./accounts";
import { refundDateAmounts, storedSnapshot } from "./fx";
import { creditsAfter, purchasesFor } from "./refund-history";

export {
  countAccounts as accountCount,
  type LinkCandidate,
  listLinkCandidates as linkCandidates,
} from "@sumdoor/db/queries/accounts";

const RATE_INTO_ITSELF = "1.0000000000";

export type NetWorthPart = AccountFigure & { readonly rate: DatedRate | null };

async function ratesInto(
  db: Db,
  baseCurrency: string,
  codes: ReadonlySet<string>,
  date: string,
): Promise<ReadonlyMap<string, DatedRate | null>> {
  if (baseCurrency === NO_CURRENCY) return new Map();
  const rates = new Map<string, DatedRate | null>([
    [baseCurrency, { rate: RATE_INTO_ITSELF, rateDate: date }],
    [NO_CURRENCY, null],
  ]);
  for (const base of codes) {
    if (!rates.has(base)) {
      const read = await rateOn(db, { base, quote: baseCurrency, date });
      rates.set(base, read.state === "ready" ? read.data : null);
    }
  }
  return rates;
}

/**
 * Lists every Account of the Space, disabled ones included, with its current balance.
 * The rate takes its currency into the Base currency on or before `date`. A missing rate gives null (I10).
 */
export async function netWorthParts(
  db: Db,
  spaceId: string,
  { baseCurrency, date }: { readonly baseCurrency: string; readonly date: string },
): Promise<readonly NetWorthPart[]> {
  const figures = await listAccountFigures(db, spaceId);
  const codes = new Set(figures.map(({ currency }) => currency));
  const rates = await ratesInto(db, baseCurrency, codes, date);
  return figures.map((figure) => ({ ...figure, rate: rates.get(figure.currency) ?? null }));
}

export async function netWorthHistory(
  db: Db,
  spaceId: string,
  parts: readonly NetWorthPart[],
  from: string,
  to: string,
) {
  const enabled = parts.filter((part) => part.enabled);
  const accountIds = enabled.map((part) => part.accountId);
  const range = { accountIds, from, to };
  const days = await listAccountBalances(db, spaceId, accountIds, range);
  const flows = await listDailyFlows(db, spaceId, to, range);
  const anchors = await listSpaceValuations(db, spaceId, range);
  function byAccount<T extends { readonly accountId: string }>(rows: readonly T[]) {
    const groups = new Map<string, T[]>();
    for (const row of rows) {
      const group = groups.get(row.accountId);
      if (group) group.push(row);
      else groups.set(row.accountId, [row]);
    }
    return groups;
  }
  const balances = byAccount(days);
  const posted = byAccount(flows);
  const valuations = byAccount(anchors);
  return enabled.map((part) => ({
    part,
    days: balances.get(part.accountId) ?? [],
    flows: posted.get(part.accountId) ?? [],
    valuations: valuations.get(part.accountId) ?? [],
  }));
}

export type NetWorthHistory = Awaited<ReturnType<typeof netWorthHistory>>;

/** Hidden Transactions and their Splits still hold their Category keys. */
export async function referencesCategory(db: Db, spaceId: string, categoryId: string) {
  const [row] = await db.execute(sql`select
    exists (select from ${transactions} where ${transactions.spaceId} = ${spaceId} and ${transactions.categoryId} = ${categoryId})
    or exists (select from ${transactionSplits} where ${transactionSplits.spaceId} = ${spaceId} and ${transactionSplits.categoryId} = ${categoryId})
    as used`);
  return row?.used !== false;
}

export {
  MERCHANT_COLUMNS,
  type EnrichmentRow,
  type MerchantProposal,
  type SearchMatchMode,
} from "@sumdoor/db/queries/transactions";
export type MerchantWriter =
  typeof import("@sumdoor/db/queries/transactions").applyMerchantProposals;

export const ENRICHMENT_BATCH_SIZE = 50;
export type EnrichmentSource =
  { transactionId: string } | { importBatchId: string } | { categoryId: string };

export async function enrichmentRows(
  db: Db,
  spaceId: string,
  source: EnrichmentSource,
  afterId?: string,
) {
  const target =
    "categoryId" in source
      ? or(
          eq(transactions.categoryId, source.categoryId),
          inArray(
            transactions.id,
            db
              .select({ id: transactionSplits.transactionId })
              .from(transactionSplits)
              .where(
                and(
                  eq(transactionSplits.spaceId, spaceId),
                  eq(transactionSplits.categoryId, source.categoryId),
                ),
              ),
          ),
        )
      : "importBatchId" in source
        ? eq(transactions.importBatchId, source.importBatchId)
        : eq(transactions.id, source.transactionId);
  return db
    .select(ENRICHMENT_FIELDS)
    .from(transactions)
    .where(
      and(
        eq(transactions.spaceId, spaceId),
        visibleTransactionsWhere(),
        target,
        "categoryId" in source ? undefined : isNull(transactions.merchantSource),
        afterId ? gt(transactions.id, afterId) : undefined,
      ),
    )
    .orderBy(asc(transactions.id))
    .limit(ENRICHMENT_BATCH_SIZE);
}

export async function completedTransactionExports(db: Db, spaceId: string, ids: string[]) {
  const rows = await db
    .select({ id: exportJobs.id })
    .from(exportJobs)
    .where(
      and(
        eq(exportJobs.spaceId, spaceId),
        eq(exportJobs.kind, "transactions"),
        eq(exportJobs.status, "completed"),
        inArray(exportJobs.id, ids),
      ),
    );
  return new Set(rows.map((row) => row.id));
}

export async function descriptorsByIds(db: Db, spaceId: string, ids: readonly string[]) {
  return db
    .select({
      id: transactions.id,
      rawDescription: transactions.rawDescription,
      counterpartyName: transactions.counterpartyName,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.spaceId, spaceId),
        inArray(transactions.id, [...ids]),
        visibleTransactionsWhere(),
      ),
    );
}

export async function sourceSpace(
  db: Db,
  source: { transactionId: string } | { importBatchId: string },
) {
  const [row] = await db
    .select({ spaceId: transactions.spaceId })
    .from(transactions)
    .where(
      and(
        visibleTransactionsWhere(),
        "transactionId" in source
          ? eq(transactions.id, source.transactionId)
          : eq(transactions.importBatchId, source.importBatchId),
      ),
    )
    .limit(1);
  return row?.spaceId;
}

export type AssignRows = typeof import("./merchant-patches").assignRows;
export type SuggestName = typeof import("./merchant-patches").suggestName;

export async function correctionCandidates(
  db: Db,
  spaceId: string,
  fromImport: boolean,
  afterId?: string,
) {
  return db
    .select(ENRICHMENT_FIELDS)
    .from(transactions)
    .where(
      and(
        eq(transactions.spaceId, spaceId),
        visibleTransactionsWhere(),
        fromImport
          ? sql`${transactions.importBatchId} is not null`
          : isNull(transactions.importBatchId),
        afterId ? gt(transactions.id, afterId) : undefined,
      ),
    )
    .orderBy(asc(transactions.id))
    .limit(ENRICHMENT_BATCH_SIZE);
}

export function correctionSource(db: Db, spaceId: string, id: string) {
  return db
    .select(ENRICHMENT_FIELDS)
    .from(transactions)
    .where(
      and(eq(transactions.spaceId, spaceId), eq(transactions.id, id), visibleTransactionsWhere()),
    );
}

export async function mergeTransactions(db: Db, loserId: string) {
  const assigned = and(eq(transactions.merchantId, loserId), isNull(transactions.supersededById));
  const original = JSON.stringify([{ merchantId: loserId }]);
  const saved = db
    .select({ spaceId: duplicateCandidates.spaceId })
    .from(duplicateCandidates)
    .where(
      and(
        eq(duplicateCandidates.status, "merged"),
        sql`${duplicateCandidates.evidence}->'merge'->'before'->'rows' @> ${original}::jsonb`,
      ),
    );
  const affected = db
    .select({ spaceId: transactions.spaceId })
    .from(transactions)
    .where(assigned)
    .union(saved)
    .as("affected");
  const visible = visibleTransactionsWhere();
  const locked = sql`${transactions.lockedFields} && array[${sql.join(
    MERCHANT_COLUMNS.map((name) => sql`${name}`),
    sql`,`,
  )}]::text[]`;
  return db
    .select({
      spaceId: affected.spaceId,
      count: sql<number>`count(${transactions.id}) filter (where ${visible})::int`,
      lockedIds: sql<
        string[]
      >`coalesce(array_agg(${transactions.id} order by ${transactions.id}) filter (where ${visible} and ${locked}), '{}')`,
    })
    .from(affected)
    .leftJoin(transactions, and(eq(transactions.spaceId, affected.spaceId), assigned))
    .groupBy(affected.spaceId);
}

export async function merchantSpaces(db: Db, merchantId?: string) {
  const rows = await db
    .selectDistinct({ spaceId: transactions.spaceId })
    .from(transactions)
    .where(
      and(
        visibleTransactionsWhere(),
        merchantId ? eq(transactions.merchantId, merchantId) : undefined,
      ),
    )
    .orderBy(asc(transactions.spaceId));
  return rows.map(({ spaceId }) => spaceId);
}

// Source: B18/S6
export const RESOLUTION_BATCH_SIZE = 500;
export const IMPORT_RESTORED = z.object({
  importBatchId: z.guid(),
  restoredIds: z.array(z.guid()),
});
export type RestoredImport = z.output<typeof IMPORT_RESTORED>;
export type RestoredTransactions = RestoredImport | { transactionId: string };

export function resolutionRows(
  db: Db,
  spaceId: string,
  filter: {
    merchantId?: string;
    transactionId?: string;
    transactionIds?: string[];
    displayName?: string;
    restored?: RestoredImport;
  },
  afterId?: string,
) {
  return db
    .select(ENRICHMENT_FIELDS)
    .from(transactions)
    .where(
      and(
        eq(transactions.spaceId, spaceId),
        visibleTransactionsWhere(),
        filter.merchantId ? eq(transactions.merchantId, filter.merchantId) : undefined,
        filter.transactionId ? eq(transactions.id, filter.transactionId) : undefined,
        filter.transactionIds ? inArray(transactions.id, filter.transactionIds) : undefined,
        filter.displayName ? eq(transactions.displayName, filter.displayName) : undefined,
        filter.restored
          ? and(
              eq(transactions.importBatchId, filter.restored.importBatchId),
              inArray(transactions.id, filter.restored.restoredIds),
            )
          : undefined,
        afterId ? gt(transactions.id, afterId) : undefined,
      ),
    )
    .orderBy(asc(transactions.id))
    .limit(RESOLUTION_BATCH_SIZE);
}

const dates = { from: z.iso.date(), to: z.iso.date() };
const budgetSelector = z.union([
  z.strictObject({ transactionIds: z.array(z.guid()) }),
  z
    .strictObject({ accountIds: z.array(z.guid()), ...dates })
    .refine((range) => range.from <= range.to),
]);

async function splitsFor(db: Db, spaceId: string, ids: string[]) {
  const splits = await db
    .select({
      transactionId: transactionSplits.transactionId,
      id: transactionSplits.id,
      amountMinor: transactionSplits.amountMinor,
      categoryId: transactionSplits.categoryId,
      flowType: transactionSplits.flowType,
    })
    .from(transactionSplits)
    .where(
      and(eq(transactionSplits.spaceId, spaceId), inArray(transactionSplits.transactionId, ids)),
    )
    .orderBy(transactionSplits.id);
  const grouped = new Map<string, typeof splits>();
  for (const split of splits) {
    const list = grouped.get(split.transactionId) ?? [];
    list.push(split);
    grouped.set(split.transactionId, list);
  }
  return (id: string) => grouped.get(id) ?? [];
}

export type BudgetRow = Pick<
  Leg,
  "id" | "accountId" | "effectiveDate" | "status" | "kind" | "flowType" | "categoryId"
> & {
  amount: Amount;
  splits: { id: string; amountMinor: number; categoryId: string | null }[];
  transferId?: string;
  counterpartAccountId?: string;
  refundOfId?: string;
};

export async function budgetRows(
  db: Db,
  spaceId: string,
  selector: z.input<typeof budgetSelector>,
): Promise<BudgetRow[]> {
  const input = budgetSelector.parse(selector);
  const filter =
    "transactionIds" in input
      ? inArray(transactions.id, input.transactionIds)
      : and(
          inArray(transactions.accountId, input.accountIds),
          between(transactions.effectiveDate, input.from, input.to),
        );
  const rows = await db
    .select({
      id: transactions.id,
      accountId: transactions.accountId,
      amountMinor: transactions.amountMinor,
      currency: transactions.currency,
      effectiveDate: transactions.effectiveDate,
      status: transactions.status,
      kind: transactions.kind,
      flowType: transactions.flowType,
      categoryId: transactions.categoryId,
      merchantId: transactions.merchantId,
      transferId: transactions.transferId,
      counterpartAccountId: sql<string | null>`(select c.account_id from public.transactions c
      where c.space_id=transactions.space_id and c.transfer_id=transactions.transfer_id and c.id<>transactions.id
        and c.merged_into_id is null and c.superseded_by_id is null and c.removed_at is null)`,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.spaceId, spaceId),
        visibleTransactionsWhere(),
        filter,
        inArray(transactions.status, ["posted", "pending"]),
        eq(transactions.splitsStale, false),
      ),
    )
    .orderBy(transactions.effectiveDate, transactions.id);
  const parts = await splitsFor(
    db,
    spaceId,
    rows.map((row) => row.id),
  );
  const matches = await purchasesFor(db, spaceId, rows);
  return rows.flatMap(
    ({
      amountMinor,
      currency,
      counterpartAccountId,
      transferId,
      merchantId: _merchantId,
      ...row
    }) =>
      amountMinor === null
        ? []
        : [
            {
              ...row,
              ...(matches.has(row.id) ? { refundOfId: matches.get(row.id)?.id } : {}),
              amount: { amountMinor, currency },
              splits: parts(row.id).map(({ id, amountMinor, categoryId }) => ({
                id,
                amountMinor,
                categoryId,
              })),
              ...(transferId && counterpartAccountId ? { transferId, counterpartAccountId } : {}),
            },
          ],
  );
}

type Amount = { amountMinor: number; currency: string };
type Daily = Read<{ amount: Amount }>;
export function balanceOn(db: Db, spaceId: string, accountId: string, date: string): Promise<Daily>;
export function balanceOn(db: Db, accountId: string, date: string): Promise<Daily>;
export async function balanceOn(
  db: Db,
  spaceOrAccount: string,
  accountOrDate: string,
  asOf?: string,
): Promise<Daily> {
  const accountId = asOf === undefined ? spaceOrAccount : accountOrDate;
  const date = z.iso.date().parse(asOf ?? accountOrDate);
  let spaceId = spaceOrAccount;
  if (asOf === undefined) {
    const [role] = await db.execute(sql`select current_user = 'authenticated' as scoped`);
    if (!role?.scoped) throw new Error("Explicit Space required for balanceOn");
    const visible = await getAccountSpaceId(db, accountId);
    if (!visible) return { state: "empty" };
    spaceId = visible;
  }
  const account = await getAccountById(db, spaceId, accountId);
  if (!account) return { state: "empty" };
  if (account.historyCompleteFrom && date < account.historyCompleteFrom)
    return { state: "not_available", reason: "history_shallow" };
  if (!(await hasDailyBalance(db, spaceId, accountId)))
    return { state: "not_available", reason: "no_balance" };
  const [day] = await listAccountBalances(db, spaceId, accountId, { from: date, to: date });
  return day
    ? {
        state: "ready",
        data: { amount: { amountMinor: day.balanceMinor, currency: account.currency } },
      }
    : { state: "not_available", reason: "no_balance" };
}

const reportingPeriod = z
  .strictObject({ ...dates, basis: z.enum(["accrual", "cash"]) })
  .refine((range) => range.from <= range.to);
type Period = z.infer<typeof reportingPeriod>;
type ReportRow = SankeyRow & {
  classification: Leg["classification"];
  bookedDate: Leg["bookedDate"];
  transferId: string | null;
  inPeriod: boolean;
  spendOrIncome: boolean;
  refundOfId?: string;
  refundFxDeltaMinor?: number | null;
  sankeyNode?: "cash_unallocated";
};
type ReportPair = SankeyTransfer & {
  id: string;
  inPeriod: boolean;
  fxRateDate: string | null;
  estimate: Daily;
};
export type ReportData = Omit<SankeyQuery, "rows" | "transfers" | "baseCurrencyRun"> & {
  baseCurrencyRun: BaseCurrencyRun | null;
  rows: ReportRow[];
  transfers: ReportPair[];
  sourceRevision: string;
  coverage: {
    countedRows: number;
    omittedRows: number;
    heldIds: string[];
    accounts: number;
    coveredAccounts: number;
    completeFrom: string | null;
  };
};

export function estimateOf(
  pair: Pick<SankeyTransfer, "fxSpreadCurrency" | "fxSpreadMinor">,
  out: Leg,
  incoming: Leg,
  code: string | undefined,
):
  | { state: "empty" }
  | { state: "not_available"; reason: "missing_rate" | "no_original_amount" }
  | { state: "ready"; data: { amount: Amount } } {
  if (out.currency === incoming.currency) return { state: "empty" };
  if (pair.fxSpreadCurrency !== null && pair.fxSpreadCurrency !== code)
    return { state: "not_available", reason: "missing_rate" };
  if (
    !out.originalAmountMinor ||
    !incoming.originalAmountMinor ||
    !out.originalCurrency ||
    !incoming.originalCurrency
  )
    return { state: "not_available", reason: "no_original_amount" };
  if (!code || pair.fxSpreadMinor === null || pair.fxSpreadCurrency !== code)
    return { state: "not_available", reason: "missing_rate" };
  return { state: "ready", data: { amount: { amountMinor: pair.fxSpreadMinor, currency: code } } };
}

export async function affectedReportMonths(
  db: Db,
  spaceId: string,
  source: {
    fromMonth?: string;
    toMonth?: string;
    importBatchId?: string;
    transactionId?: string;
    transactionIds?: readonly string[];
    syncRunId?: string;
  },
) {
  const { fromMonth, toMonth, importBatchId } = source;
  if (importBatchId) {
    const [batch] = await db
      .select({ id: importBatches.id })
      .from(importBatches)
      .where(and(eq(importBatches.spaceId, spaceId), eq(importBatches.id, importBatchId)));
    if (!batch) throw new Error("Unknown Import batch");
  }
  // A current ID cannot locate a previous month or a later card payment. Include hidden rows after Undo.
  const month = sql<string>`to_char(${transactions.effectiveDate}, 'YYYY-MM-01')`;
  const rows = await db
    .selectDistinct({ month })
    .from(transactions)
    .where(
      and(
        eq(transactions.spaceId, spaceId),
        fromMonth && toMonth ? between(month, fromMonth, toMonth) : undefined,
        source.transactionIds ? inArray(transactions.id, source.transactionIds) : undefined,
      ),
    );
  return rows.map((row) => row.month);
}

export { holdSpaceBaseCurrency } from "@sumdoor/db/queries/space_base_currency";

export async function reportRows(
  db: Db,
  spaceId: string,
  input: Period,
): Promise<Read<ReportData> & { coverage?: Omit<ReportData["coverage"], "heldIds"> }> {
  const { from, to, basis } = reportingPeriod.parse(input);
  const baseCurrency = await activeCurrency(db, spaceId);
  if (!baseCurrency) return { state: "not_available", reason: "onboarding_incomplete" };
  const guard = { baseCurrency: baseCurrency.code };
  const facts = await reportFacts(db, spaceId, input, baseCurrency.code);
  if (!facts) return { state: "empty" };
  const { all, selectedIds, pairs, starts } = facts;
  const matches = await purchasesFor(db, spaceId, [...all.values()]);
  const purchasedFrom = new Map<string, string>();
  if (basis === "cash") {
    for (const [id, purchase] of matches) {
      const { accountId, accountKind, effectiveDate } = purchase;
      if (
        !selectedIds.has(id) ||
        accountKind !== "credit_card" ||
        all.get(id)?.accountId !== accountId
      )
        continue;
      const earliest = purchasedFrom.get(accountId);
      if (!earliest || effectiveDate < earliest) purchasedFrom.set(accountId, effectiveDate);
    }
  }
  const purchases = new Map([...matches.values()].map((row) => [row.id, row]));
  const prior = (await creditsAfter(db, spaceId, [...purchases.values()], "match")).filter(
    (row) => row.effectiveDate < from && !all.has(row.id),
  );
  for (const [id, purchase] of await purchasesFor(db, spaceId, prior)) {
    if (purchases.has(purchase.id)) matches.set(id, purchase);
  }
  const related = [...purchases.keys(), ...matches.keys()];
  if (purchasedFrom.size) {
    const loaded = new Set(pairs.map((pair) => pair.id));
    for (const payment of await cardPaymentsForRefunds(db, spaceId, purchasedFrom, to)) {
      if (loaded.has(payment.id)) continue;
      pairs.push(payment);
      related.push(payment.outflowTxnId, payment.inflowTxnId);
    }
  }
  const lineage = related.filter((id) => !all.has(id));
  if (lineage.length) {
    for (const row of await transferRows(db, spaceId, inArray(transactions.id, lineage), guard))
      all.set(row.id, row);
  }
  const credits = [...all.values()].filter((row) => matches.has(row.id));
  const atDate = await refundDateAmounts(
    db,
    baseCurrency,
    credits.map((row) => ({ ...row, authorizedDate: row.effectiveDate })),
  );
  const values = new Map(credits.map((row, index) => [row.id, atDate[index] ?? null]));
  const splits = await splitsFor(db, spaceId, [...all.keys()]);
  const cashCategory = [...all.values()].some((row) => row.method === "card_atm")
    ? await (await import("../enrichment/read-contracts")).systemCategoryBySlug(db, "cash")
    : undefined;
  const rows: ReportRow[] = [];
  const held = new Set<string>();
  let missing = 0;
  const hidden: ReadonlySet<string> = new Set(TRANSFER_KINDS);
  for (const row of all.values()) {
    const {
      id,
      accountId,
      accountKind,
      bookedDate,
      classification,
      amountMinor,
      currency,
      exponent,
      effectiveDate,
      synthetic,
      status,
      kind,
      flowType,
      categoryId,
      merchantId,
      transferId,
      lockedFields,
    } = row;
    const inPeriod = selectedIds.has(id);
    if (status === "excluded") continue;
    if (status === "needs_review" || row.splitsStale || amountMinor === null) {
      if (inPeriod && !transferId) held.add(id);
      continue;
    }
    const snapshot = storedSnapshot(row);
    const purchase = matches.get(id);
    const atRefund = values.get(id) ?? null;
    const refundFxDeltaMinor =
      atRefund === null || snapshot.baseAmountMinor === null || !row.countsInBase
        ? null
        : reportMinorUnits(BigInt(atRefund) - BigInt(snapshot.baseAmountMinor));
    const reportRow: ReportRow = {
      id,
      spaceId,
      accountId,
      accountKind,
      bookedDate,
      classification,
      amountMinor,
      currency,
      exponent,
      effectiveDate,
      synthetic,
      status,
      kind,
      flowType,
      categoryId,
      merchantId,
      transferId,
      lockedFields,
      snapshot,
      inPeriod,
      purchaseId: purchase?.id ?? null,
      ...(purchase ? { refundOfId: purchase.id, refundFxDeltaMinor } : {}),
      ...(kind === "standard" && row.method === "card_atm" && categoryId === cashCategory
        ? { sankeyNode: "cash_unallocated" as const }
        : {}),
      spendOrIncome:
        inPeriod &&
        !hidden.has(kind) &&
        kind !== "refund" &&
        flowType !== "transfer" &&
        flowType !== "savings_investment" &&
        flowType !== "loan_principal" &&
        flowType !== "refund" &&
        row.countsInBase === true,
      splits: splits(id).map((part) => ({
        id: part.id,
        amountMinor: part.amountMinor,
        categoryId: part.categoryId,
        flowType: part.flowType ?? flowType,
      })),
    };
    if (
      inPeriod &&
      !skipsSankeyRow(reportRow, basis) &&
      (!row.countsInBase || (purchase && refundFxDeltaMinor === null))
    )
      missing++;
    rows.push(reportRow);
  }
  const projected: ReportPair[] = [];
  const priorPaymentGaps = [];
  let unavailable: Reason | undefined;
  for (const {
    id,
    outflowTxnId: outflowId,
    inflowTxnId: inflowId,
    feeTxnIds,
    kind,
    status,
    fxSpreadMinor,
    fxSpreadCurrency,
    fxRateDate,
  } of pairs) {
    const out = all.get(outflowId),
      incoming = all.get(inflowId);
    const inPeriod = selectedIds.has(outflowId);
    if (
      !out ||
      !incoming ||
      out.splitsStale ||
      incoming.splitsStale ||
      out.status === "needs_review" ||
      incoming.status === "needs_review" ||
      out.status === "excluded" ||
      incoming.status === "excluded"
    ) {
      if (inPeriod || (!out && selectedIds.has(inflowId))) {
        held.add(inPeriod ? outflowId : inflowId);
        unavailable = "needs_review";
      } else if (
        kind === "cc_payment" &&
        out &&
        incoming &&
        out.effectiveDate < from &&
        purchasedFrom.has(incoming.accountId) &&
        (out.splitsStale || incoming.splitsStale)
      ) {
        priorPaymentGaps.push({
          paymentId: outflowId,
          accountId: incoming.accountId,
          effectiveDate: out.effectiveDate,
        });
      }
      continue;
    }
    const pair = {
      id,
      inPeriod,
      outflowId,
      inflowId,
      feeTxnIds,
      kind,
      status,
      fxSpreadMinor,
      fxSpreadCurrency,
      fxRateDate,
    };
    const estimate = estimateOf(pair, out, incoming, baseCurrency.code);
    if (pair.inPeriod && estimate.state === "not_available") unavailable = estimate.reason;
    projected.push({ ...pair, estimate });
  }
  const known = starts.flatMap(({ start }) => (start ? [start] : [])).sort();
  const history = {
    accounts: starts.length,
    coveredAccounts: known.filter((day) => day <= from).length,
    completeFrom: known.length === starts.length ? (known.at(-1) ?? null) : null,
  };
  const heldIds = [...held].sort();
  const omittedRows = missing + heldIds.length;
  const coverage = {
    ...history,
    countedRows: selectedIds.size - omittedRows,
    omittedRows,
    heldIds,
  };
  const source = {
    period: { from, to },
    basis,
    baseCurrency,
    history,
    rows,
    transfers: projected,
    ...(priorPaymentGaps.length ? { priorPaymentGaps } : {}),
    coverage,
    baseCurrencyRun: await baseCurrencyRun(db, spaceId),
  };
  const data = {
    ...source,
    sourceRevision: createHash("sha256").update(JSON.stringify({ source, starts })).digest("hex"),
  };
  const reason = heldIds.length
    ? "needs_review"
    : missing
      ? "missing_rate"
      : (unavailable ?? (history.coveredAccounts < history.accounts ? "history_shallow" : null));
  if (!reason) return { state: "ready", data };
  if (!coverage.countedRows && !projected.length)
    return {
      state: "not_available",
      reason,
      coverage: { ...history, countedRows: 0, omittedRows },
    };
  return {
    state: "partial",
    reason,
    data,
    ...(history.completeFrom ? { completeFrom: history.completeFrom } : {}),
  };
}

import {
  ruleTransactionRows,
  TRANSACTIONS_LIST_DEFAULT_LIMIT,
} from "@sumdoor/db/queries/transactions";
import { tags } from "@sumdoor/db/schema";

export async function similarTransactions(
  db: Db,
  spaceId: string,
  {
    transactionId,
    limit = TRANSACTIONS_LIST_DEFAULT_LIMIT,
  }: { transactionId: string; limit?: number },
) {
  const visible = and(eq(transactions.spaceId, spaceId), visibleTransactionsWhere());
  const [source] = await db
    .select({ rawDescription: transactions.rawDescription })
    .from(transactions)
    .where(and(visible, eq(transactions.id, transactionId)));
  if (!source) return null;
  if (!source.rawDescription?.trim()) return [];
  const description = source.rawDescription;
  return db
    .select({ id: transactions.id })
    .from(transactions)
    .where(
      and(
        visible,
        sql`${transactions.id} <> ${transactionId}`,
        sql`${transactions.id} in (select * from private.search_transaction_ids(${spaceId}::uuid, 'trgm', ${description}))`,
      ),
    )
    .orderBy(
      desc(sql`extensions.word_similarity(${description}, ${transactions.rawDescription})`),
      asc(transactions.id),
    )
    .limit(limit);
}

export async function ruleCandidates(
  db: Db,
  spaceId: string,
  { effectiveFrom, ids }: { effectiveFrom: string; ids?: readonly string[] | undefined },
) {
  return ruleTransactionRows(db, spaceId, ids ? { ids } : { effectiveFrom });
}

export async function ruleReferencesExist(
  db: Db,
  spaceId: string,
  accountIds: string[],
  tagIds: string[],
) {
  const knownAccounts = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.spaceId, spaceId), inArray(accounts.id, accountIds)));
  const knownTags = await db
    .select({ id: tags.id })
    .from(tags)
    .where(and(eq(tags.spaceId, spaceId), inArray(tags.id, tagIds)));
  return knownAccounts.length === accountIds.length && knownTags.length === tagIds.length;
}
export type RuleWriter = typeof import("./rule-changes").applyRuleChanges;

export { projectRuleChanges, ruleProjectionInputs } from "./rule-projection";
export { RULE_DERIVED } from "./rule-result";

export {
  inboxDocumentBase,
  inboxLink,
  inboxMatchCandidates,
  inboxSourceWindow,
  type InboxSourceRestriction,
  inboxTransactionsForRecheck,
  lockInboxTransactions,
  removedImportRows,
} from "./inbox-candidates";

export type CreateTransactionFromInbox =
  typeof import("./write-contracts").createTransactionFromInbox;

export type InboxWriters = Pick<
  typeof import("./write-contracts"),
  "linkInboxAttachment" | "unlinkInboxAttachment"
>;

const recurringMember = z.object({
  original: z.guid(),
  id: z.guid(),
  effectiveDate: z.iso.date(),
  amountMinor: z
    .string()
    .regex(/^-?\d+$/)
    .transform(BigInt)
    .nullable(),
  currency: z.string(),
});
type CanonicalMember = Omit<z.output<typeof recurringMember>, "original">;
export type RecurringMember = Pick<CanonicalMember, "id" | "effectiveDate">;

export async function recurringEvidenceIds(db: Db, spaceId: string, transactionId: string) {
  const rows = await db.execute(sql`
    with recursive evidence(id) as (
      select id from public.transactions where space_id = ${spaceId} and id = ${transactionId}
      union
      select t.id from public.transactions t join evidence e
        on t.merged_into_id = e.id or t.superseded_by_id = e.id
      where t.space_id = ${spaceId}
    )
    select id from evidence
  `);
  return rows.map(({ id }) => recurringMember.shape.original.parse(id));
}

export async function canonicalRecurringMembers(db: Db, spaceId: string, ids: readonly string[]) {
  const members = new Map<string, CanonicalMember>();
  if (!ids.length) return members;
  const result = await db.execute(sql`
    with recursive history(original, id, successor, effective_date, amount_minor, currency, eligible) as (
      select id, id, coalesce(merged_into_id,superseded_by_id), effective_date,
             amount_minor, currency,
             removed_at is null and status='posted' and not synthetic
      from public.transactions where space_id=${spaceId} and id = any(${sql.param(ids)}::uuid[])
      union
      select h.original, t.id, coalesce(t.merged_into_id,t.superseded_by_id), t.effective_date,
             t.amount_minor, t.currency,
             t.removed_at is null and t.status='posted' and not t.synthetic
      from history h join public.transactions t on t.space_id=${spaceId} and t.id=h.successor
    )
    select original, id, effective_date::text as "effectiveDate", amount_minor::text as "amountMinor", currency
    from history where successor is null and eligible
  `);
  for (const row of result) {
    const { original, ...member } = recurringMember.parse(row);
    members.set(original, member);
  }
  return members;
}

export async function recurringHistory(db: Db, spaceId: string, asOf: string, after?: string) {
  const page = await db
    .select({
      id: transactions.id,
      spaceId: transactions.spaceId,
      accountId: transactions.accountId,
      categoryId: transactions.categoryId,
      merchantId: transactions.merchantId,
      nameKey: sql<
        string | null
      >`coalesce(nullif(${transactions.displayName}, ''), ${transactions.counterpartyName}, ${transactions.rawDescription})`,
      currency: transactions.currency,
      amountMinor: transactions.amountMinor,
      status: transactions.status,
      synthetic: transactions.synthetic,
      bookedDate: transactions.bookedDate,
      authorizedDate: transactions.authorizedDate,
      transferId: transactions.transferId,
      importBatchId: transactions.importBatchId,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.spaceId, spaceId),
        visibleTransactionsWhere(),
        eq(transactions.status, "posted"),
        eq(transactions.synthetic, false),
        sql`${transactions.effectiveDate} <= ${asOf}`,
        after ? gt(transactions.id, after) : undefined,
      ),
    )
    .orderBy(transactions.id)
    .limit(500);
  const transferIds = [
    ...new Set(page.flatMap(({ transferId }) => (transferId ? [transferId] : []))),
  ];
  const credits = transferIds.length
    ? await db
        .select({
          id: transactions.id,
          transferId: transactions.transferId,
          accountId: transactions.accountId,
        })
        .from(transactions)
        .where(
          and(
            eq(transactions.spaceId, spaceId),
            isNotNull(transactions.transferId),
            inArray(transactions.transferId, transferIds),
            gt(transactions.amountMinor, 0),
            eq(transactions.status, "posted"),
            visibleTransactionsWhere(),
          ),
        )
    : [];
  const byTransfer = new Map(credits.map((credit) => [credit.transferId, credit]));
  return page.map((row) => {
    const credit = byTransfer.get(row.transferId);
    return { ...row, destination: credit && credit.id !== row.id ? credit.accountId : null };
  });
}

export async function projectionAccounts(
  db: Db,
  spaceId: string,
  asOf: string,
  payers: ReadonlySet<string>,
) {
  const enabled = await db
    .select({
      accountId: accounts.id,
      kind: accounts.kind,
      currency: accounts.currency,
      historyCompleteFrom: accounts.historyCompleteFrom,
    })
    .from(accounts)
    .where(
      and(
        eq(accounts.spaceId, spaceId),
        eq(accounts.enabled, true),
        or(eq(accounts.kind, "checking"), inArray(accounts.id, [...payers])),
      ),
    )
    .orderBy(accounts.id);
  const balances = [];
  for (const { kind, ...account } of enabled) {
    if (kind !== "checking") {
      balances.push({ ...account, cashCoverage: false, balanceMinor: null } as const);
      continue;
    }
    const balance = payers.has(account.accountId)
      ? await balanceOn(db, spaceId, account.accountId, asOf)
      : null;
    balances.push({
      ...account,
      cashCoverage: true as const,
      balanceMinor: balance?.state === "ready" ? BigInt(balance.data.amount.amountMinor) : null,
    });
  }
  return balances;
}

export async function projectionRates(
  db: Db,
  spaceId: string,
  asOf: string,
  currencies: ReadonlySet<string>,
) {
  const base = await activeCurrency(db, spaceId);
  const rates = await ratesInto(db, base?.code ?? NO_CURRENCY, currencies, asOf);
  return [...currencies].sort().map((currency) => ({
    currency,
    baseCurrency: base?.code ?? null,
    rate: rates.get(currency) ?? null,
  }));
}

export function attachedInboxIds(db: Db, spaceId: string, transactionIds: readonly string[]) {
  return db
    .select({ id: attachments.inboxItemId })
    .from(attachments)
    .where(
      and(
        eq(attachments.spaceId, spaceId),
        sql`${attachments.transactionId} = any(${sql.param(transactionIds)}::uuid[])`,
      ),
    );
}

function postedPaymentWhere(spaceId: string) {
  return and(
    eq(transactions.spaceId, spaceId),
    visibleTransactionsWhere(),
    eq(transactions.status, "posted"),
    eq(transactions.synthetic, false),
  );
}

export function postedPaymentIdsThrough(db: Db, spaceId: string, asOf: string) {
  return db
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(postedPaymentWhere(spaceId), sql`${transactions.effectiveDate} <= ${asOf}`));
}

export async function projectionPayments(db: Db, spaceId: string, ids: readonly string[]) {
  if (!ids.length) return [];
  return db
    .select({
      id: transactions.id,
      accountId: transactions.accountId,
      effectiveDate: transactions.effectiveDate,
    })
    .from(transactions)
    .where(
      and(postedPaymentWhere(spaceId), sql`${transactions.id} = any(${sql.param(ids)}::uuid[])`),
    );
}

export async function postedPayment(db: Db, spaceId: string, transactionId: string) {
  const [row] = await db
    .select({
      id: transactions.id,
      amountMinor: transactions.amountMinor,
      currency: transactions.currency,
      effectiveDate: transactions.effectiveDate,
    })
    .from(transactions)
    .where(and(postedPaymentWhere(spaceId), eq(transactions.id, transactionId)));
  return row && row.amountMinor !== null && row.effectiveDate
    ? { ...row, amountMinor: BigInt(row.amountMinor), effectiveDate: row.effectiveDate }
    : null;
}
