import { type AccountRow, listAccounts } from "@sumdoor/db/queries/accounts";
import type { Db } from "@sumdoor/db/queries/db";
import {
  listTransactions,
  searchTransactions,
  type TransactionFilters,
  type TransactionRow,
  TRANSACTIONS_LIST_MAX_LIMIT,
  TransactionsQueryError,
} from "@sumdoor/db/queries/transactions";
import {
  CATEGORY_COLOURS,
  FLOW_TYPES,
  TRANSACTION_KINDS,
  TRANSACTION_STATUSES,
} from "@sumdoor/db/vocabularies";
import type { Read } from "@sumdoor/permissions/read";
import { z } from "zod";

import { categoriesByIds, type ResolvedCategory } from "../enrichment/read-contracts";
import { LEDGER_DATE, MONEY, type Refused, refused } from "./accounts";

const ABSENT_AMOUNT = z.enum(["needs_review", "missing_rate", "no_original_amount"]);

const FIGURE = z.discriminatedUnion("state", [
  z.object({ state: z.literal("ready"), data: MONEY }),
  z.object({ state: z.literal("not_available"), reason: ABSENT_AMOUNT }),
]) satisfies z.ZodType<Read<z.output<typeof MONEY>>>;

type Figure = z.output<typeof FIGURE>;

const TRANSACTION = z.object({
  id: z.guid(),
  accountId: z.guid(),
  accountName: z.string(),
  effectiveDate: z.iso.date(),
  bookedDate: z.iso.date().nullable(),
  authorizedDate: z.iso.date().nullable(),
  status: z.enum(TRANSACTION_STATUSES),
  kind: z.enum(TRANSACTION_KINDS),
  flowType: z.enum(FLOW_TYPES),
  category: z
    .object({
      id: z.guid(),
      name: z.string(),
      icon: z.string().nullable(),
      colour: z.enum(CATEGORY_COLOURS),
    })
    .nullable(),
  displayName: z.string().nullable(),
  rawDescription: z.string().nullable(),
  counterpartyName: z.string().nullable(),
  currency: z.string(),
  amountMinor: FIGURE,
  baseAmountMinor: FIGURE,
  originalAmountMinor: FIGURE,
  fxRate: z.string().nullable(),
  fxRateDate: z.iso.date().nullable(),
  manual: z.boolean(),
  synthetic: z.boolean(),
});

type Transaction = z.output<typeof TRANSACTION>;

const PAGE = z.object({ items: z.array(TRANSACTION), nextCursor: z.string().nullable() });

export const TRANSACTIONS_READ = z.discriminatedUnion("state", [
  z.object({ state: z.literal("ready"), data: PAGE }),
  z.object({
    state: z.literal("partial"),
    data: PAGE,
    completeFrom: z.iso.date().optional(),
    reason: z.literal("history_shallow"),
  }),
  z.object({ state: z.literal("empty") }),
]) satisfies z.ZodType<Read<z.output<typeof PAGE>>>;

type TransactionsRead = z.output<typeof TRANSACTIONS_READ>;

const anyOf = <T extends z.ZodType>(value: T) =>
  z.array(value).min(1).max(TRANSACTIONS_LIST_MAX_LIMIT).optional();

const FILTER_SHAPE = {
  accountId: anyOf(z.guid()),
  currency: anyOf(z.string().regex(/^[A-Z]{3}$/, { error: "a currency code is three capitals" })),
  status: anyOf(z.enum(TRANSACTION_STATUSES)),
  kind: anyOf(z.enum(TRANSACTION_KINDS)),
  flowType: anyOf(z.enum(FLOW_TYPES)),
  tagId: anyOf(z.guid()),
  importBatchId: z.guid().optional(),
  synthetic: z.boolean().optional(),
  dateFrom: LEDGER_DATE.optional(),
  dateTo: LEDGER_DATE.optional(),
  amountMinMinor: z.int().optional(),
  amountMaxMinor: z.int().optional(),
  cursor: z.string().optional(),
  limit: z.int().min(1).max(TRANSACTIONS_LIST_MAX_LIMIT).optional(),
};

const validDates = ({ dateFrom, dateTo }: { dateFrom?: string; dateTo?: string }) =>
  !dateFrom || !dateTo || dateFrom <= dateTo;

const validAmounts = ({
  amountMinMinor: min,
  amountMaxMinor: max,
}: {
  amountMinMinor?: number;
  amountMaxMinor?: number;
}) => min === undefined || max === undefined || min <= max;

const DATE_REFINEMENT = { path: ["dateTo"], error: "dateTo is not before dateFrom" };
const AMOUNT_REFINEMENT = {
  path: ["amountMaxMinor"],
  error: "amountMaxMinor is not below amountMinMinor",
};

export const TRANSACTIONS_QUERY = z
  .strictObject(FILTER_SHAPE)
  .refine(validDates, DATE_REFINEMENT)
  .refine(validAmounts, AMOUNT_REFINEMENT);

export const TRANSACTIONS_SEARCH_QUERY = z
  .strictObject({
    query: z
      .string()
      .min(1)
      .max(200)
      .refine((text) => text.trim().length > 0, { error: "query is not blank" }),
    ...FILTER_SHAPE,
  })
  .refine(validDates, DATE_REFINEMENT)
  .refine(validAmounts, AMOUNT_REFINEMENT);

type TransactionsQuery = z.output<typeof TRANSACTIONS_QUERY>;
type TransactionsSearchQuery = z.output<typeof TRANSACTIONS_SEARCH_QUERY>;

type Stored = { readonly amountMinor: number | null; readonly currency: string | null };

const figure = (
  { amountMinor, currency }: Stored,
  reason: z.output<typeof ABSENT_AMOUNT>,
): Figure =>
  amountMinor === null || currency === null
    ? { state: "not_available", reason }
    : { state: "ready", data: { amountMinor, currency } };

function transactionOf(
  row: TransactionRow,
  accountName: string,
  category: ResolvedCategory | undefined,
): Transaction {
  const amountUnknown = row.amountMinor === null;
  return {
    id: row.id,
    accountId: row.accountId,
    accountName,
    effectiveDate: row.effectiveDate,
    bookedDate: row.bookedDate,
    authorizedDate: row.authorizedDate,
    status: row.status,
    kind: row.kind,
    flowType: row.flowType,
    category:
      category === undefined
        ? null
        : {
            id: category.id,
            name: category.name,
            icon: category.icon,
            colour: category.colour,
          },
    displayName: row.displayName,
    rawDescription: row.rawDescription,
    counterpartyName: row.counterpartyName,
    currency: row.currency,
    amountMinor: figure(row, "needs_review"),
    baseAmountMinor: amountUnknown
      ? { state: "not_available", reason: "needs_review" }
      : figure({ amountMinor: row.baseAmountMinor, currency: row.baseCurrency }, "missing_rate"),
    originalAmountMinor: figure(
      { amountMinor: row.originalAmountMinor, currency: row.originalCurrency },
      "no_original_amount",
    ),
    fxRate: amountUnknown ? null : row.fxRate,
    fxRateDate: amountUnknown ? null : row.fxRateDate,
    manual: row.manual,
    synthetic: row.synthetic,
  };
}

type Coverage = { readonly isShallow: boolean; readonly completeFrom?: string };

export function coverageOf(
  starts: readonly (string | null)[],
  { dateFrom, dateTo }: Pick<TransactionsQuery, "dateFrom" | "dateTo">,
): Coverage {
  if (dateFrom === undefined && dateTo === undefined) return { isShallow: false };
  const known = starts.filter((start) => start !== null);
  if (known.length < starts.length) return { isShallow: true };
  const completeFrom = known.sort().at(-1);
  if (completeFrom === undefined) return { isShallow: false };
  return dateFrom === undefined || dateFrom < completeFrom
    ? { isShallow: true, completeFrom }
    : { isShallow: false };
}

const listedAccounts = (accounts: readonly AccountRow[], ids: readonly string[] | undefined) => {
  if (ids === undefined) return accounts;
  const named = new Set(ids.map((id) => id.toLowerCase()));
  return accounts.filter(({ id }) => named.has(id));
};

type PageRows = {
  readonly items: readonly TransactionRow[];
  readonly nextCursor: string | null;
};

async function pageOf(
  db: Db,
  spaceId: string,
  { cursor, limit, ...filters }: TransactionsQuery,
): Promise<PageRows | null> {
  try {
    return await listTransactions(db, spaceId, {
      filters: filters satisfies TransactionFilters,
      cursor,
      limit,
    });
  } catch (error) {
    if (error instanceof TransactionsQueryError && error.code === "invalid_cursor") return null;
    throw error;
  }
}

async function searchPageOf(
  db: Db,
  spaceId: string,
  { query, cursor, limit, ...filters }: TransactionsSearchQuery,
): Promise<PageRows | null> {
  try {
    return await searchTransactions(db, spaceId, {
      query,
      filters: filters satisfies TransactionFilters,
      cursor,
      limit,
    });
  } catch (error) {
    if (error instanceof TransactionsQueryError && error.code === "invalid_cursor") return null;
    throw error;
  }
}

async function assembleTransactionsRead(
  db: Db,
  spaceId: string,
  page: PageRows,
  query: Pick<TransactionsQuery, "accountId" | "dateFrom" | "dateTo">,
): Promise<{ readonly ok: true; readonly read: TransactionsRead }> {
  const accounts = await listAccounts(db, spaceId);
  const { isShallow, completeFrom } = coverageOf(
    listedAccounts(accounts, query.accountId).map((account) => account.historyCompleteFrom),
    query,
  );
  if (page.items.length === 0 && !isShallow) return { ok: true, read: { state: "empty" } };

  const names = new Map(accounts.map(({ id, name }) => [id, name]));
  const categoryIds = page.items.flatMap(({ categoryId }) =>
    categoryId === null ? [] : [categoryId],
  );
  const resolved = await categoriesByIds(db, spaceId, categoryIds);
  const categories = new Map(resolved.map((category) => [category.id, category]));
  const data = {
    items: page.items.map((row) => {
      const accountName = names.get(row.accountId);
      if (accountName === undefined) throw new Error(`transaction ${row.id}: no Account`);
      return transactionOf(row, accountName, categories.get(row.categoryId ?? ""));
    }),
    nextCursor: page.nextCursor,
  };
  if (!isShallow) return { ok: true, read: { state: "ready", data } };
  return {
    ok: true,
    read: {
      state: "partial",
      data,
      ...(completeFrom === undefined ? {} : { completeFrom }),
      reason: "history_shallow",
    },
  };
}

export async function readTransactions(
  db: Db,
  spaceId: string,
  query: TransactionsQuery,
): Promise<{ readonly ok: true; readonly read: TransactionsRead } | Refused> {
  const page = await pageOf(db, spaceId, query);
  if (page === null) {
    return refused({ code: "BAD_REQUEST", reason: "cursor: not a cursor of this list" });
  }
  return assembleTransactionsRead(db, spaceId, page, query);
}

export async function readTransactionsSearch(
  db: Db,
  spaceId: string,
  input: TransactionsSearchQuery,
): Promise<{ readonly ok: true; readonly read: TransactionsRead } | Refused> {
  const page = await searchPageOf(db, spaceId, input);
  if (page === null) {
    return refused({ code: "BAD_REQUEST", reason: "cursor: not a cursor of this search" });
  }
  return assembleTransactionsRead(db, spaceId, page, input);
}
