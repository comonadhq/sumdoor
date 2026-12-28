import { type AccountFigure, listAccountFigures } from "@sumdoor/db/queries/accounts";
import type { Db } from "@sumdoor/db/queries/db";
import { ENRICHMENT_FIELDS, visibleTransactionsWhere } from "@sumdoor/db/queries/transactions";
import { transactions, transactionSplits } from "@sumdoor/db/schema";
import type { DatedRate } from "@sumdoor/ledger/fx";
import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";

import { lookupRate } from "../fx/rate-read";
import { NO_CURRENCY } from "./accounts";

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
      rates.set(base, await lookupRate(db, { base, quote: baseCurrency, date }));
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
      ? eq(transactions.categoryId, source.categoryId)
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
export function resolutionRows(
  db: Db,
  spaceId: string,
  filter: { merchantId?: string; transactionId?: string; displayName?: string },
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
        filter.displayName ? eq(transactions.displayName, filter.displayName) : undefined,
        afterId ? gt(transactions.id, afterId) : undefined,
      ),
    )
    .orderBy(asc(transactions.id))
    .limit(RESOLUTION_BATCH_SIZE);
}
