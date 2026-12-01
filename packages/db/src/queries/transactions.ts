import { asc, desc, eq, gte, lte, type SQL, sql } from "drizzle-orm";
import { attachments, tags, transactionSplits, transactions, transactionTags } from "../schema";
import { minorUnitsToDriver } from "../types";
import {
  FLOW_TYPES,
  type FlowType,
  TRANSACTION_KINDS,
  TRANSACTION_STATUSES,
  type TransactionKind,
  type TransactionStatus,
} from "../vocabularies";
import type { Db } from "./db";

// Source: docs/product/blocks/B07.md Open question 39.
export const TRANSACTIONS_LIST_DEFAULT_LIMIT = 50;
export const TRANSACTIONS_LIST_MAX_LIMIT = 200;
// Source: ADR 0014 D3, D4; docs/product/blocks/B07.md Open question 20.
export const TRANSACTIONS_SEARCH_TRGM_THRESHOLD = 0.6;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const CURRENCY_PATTERN = /^[A-Za-z]{3}$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
// Source: base64url cursor payload ceiling (valid search cursor is <= 104 chars).
const MAX_CURSOR_LENGTH = 512;
const LETTER_OR_DIGIT_PATTERN = /[\p{L}\p{N}]/u;

const STATUS_SET = new Set<string>(TRANSACTION_STATUSES);
const KIND_SET = new Set<string>(TRANSACTION_KINDS);
const FLOW_TYPE_SET = new Set<string>(FLOW_TYPES);

export type TransactionsQueryErrorCode =
  | "invalid_space_id"
  | "invalid_transaction_id"
  | "invalid_limit"
  | "invalid_cursor"
  | "invalid_filter";

export class TransactionsQueryError extends RangeError {
  override readonly name = "TransactionsQueryError";

  constructor(
    readonly code: TransactionsQueryErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export type TransactionRow = typeof transactions.$inferSelect;
export type TransactionSplitRow = typeof transactionSplits.$inferSelect;
export type TagRow = typeof tags.$inferSelect;
export type AttachmentRow = typeof attachments.$inferSelect;

export type TransactionDetail = TransactionRow & {
  readonly splits: readonly TransactionSplitRow[];
  readonly tags: readonly TagRow[];
  readonly attachments: readonly AttachmentRow[];
};

export type TransactionFilters = {
  readonly accountId?: string;
  readonly currency?: string;
  readonly status?: TransactionStatus;
  readonly kind?: TransactionKind;
  readonly flowType?: FlowType;
  readonly tagId?: string;
  readonly importBatchId?: string;
  readonly dateFrom?: string;
  readonly dateTo?: string;
  readonly amountMinMinor?: number;
  readonly amountMaxMinor?: number;
};

export type ListTransactionsOptions = {
  readonly filters?: TransactionFilters;
  readonly cursor?: string;
  readonly limit?: number;
};

export type ListTransactionsResult = {
  readonly items: readonly TransactionRow[];
  readonly nextCursor: string | null;
};

const SEARCH_MATCH_MODES = ["fts", "trgm"] as const;
const SEARCH_MATCH_MODE_SET = new Set<string>(SEARCH_MATCH_MODES);
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

export type SearchMatchMode = (typeof SEARCH_MATCH_MODES)[number];

export type SearchTransactionsOptions = {
  readonly query: string;
  readonly filters?: TransactionFilters;
  readonly cursor?: string;
  readonly limit?: number;
};

export type SearchTransactionsResult =
  | {
      readonly items: readonly TransactionRow[];
      readonly nextCursor: string | null;
      readonly matchMode: SearchMatchMode;
    }
  | {
      readonly items: readonly [];
      readonly nextCursor: null;
      readonly matchMode: null;
    };

type ListCursorPayload = {
  readonly v: 1;
  readonly d: string;
  readonly i: string;
};

type SearchCursorPayload = {
  readonly v: 1;
  readonly d: string;
  readonly i: string;
  readonly m: SearchMatchMode;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertUuid(value: unknown, code: TransactionsQueryErrorCode, label: string): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    throw new TransactionsQueryError(code, `transactions query: ${label} must be a UUID`);
  }
  return value.toLowerCase();
}

function isCalendarDate(value: string): boolean {
  const match = DATE_PATTERN.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const probe = new Date(0);
  probe.setUTCFullYear(year, month - 1, day);
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

function assertCalendarDate(value: unknown, label: string): string {
  if (typeof value !== "string" || !isCalendarDate(value)) {
    throw new TransactionsQueryError(
      "invalid_filter",
      `transactions query: ${label} must be a valid YYYY-MM-DD calendar date`,
    );
  }
  return value;
}

function resolveLimit(limit: number | undefined): number {
  if (limit === undefined) {
    return TRANSACTIONS_LIST_DEFAULT_LIMIT;
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > TRANSACTIONS_LIST_MAX_LIMIT) {
    throw new TransactionsQueryError(
      "invalid_limit",
      `transactions query: limit must be an integer between 1 and ${TRANSACTIONS_LIST_MAX_LIMIT}`,
    );
  }
  return limit;
}

function encodeCursor(payload: ListCursorPayload | SearchCursorPayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function parseRawCursorObject(cursor: unknown): Record<string, unknown> {
  if (
    typeof cursor !== "string" ||
    cursor.length === 0 ||
    cursor.length > MAX_CURSOR_LENGTH ||
    cursor.length % 4 === 1 ||
    !BASE64URL_PATTERN.test(cursor)
  ) {
    throw new TransactionsQueryError("invalid_cursor", "transactions query: malformed cursor");
  }
  const bytes = Buffer.from(cursor, "base64url");
  if (bytes.toString("base64url") !== cursor) {
    throw new TransactionsQueryError("invalid_cursor", "transactions query: malformed cursor");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(UTF8_DECODER.decode(bytes));
  } catch {
    throw new TransactionsQueryError("invalid_cursor", "transactions query: malformed cursor");
  }
  if (!isRecord(parsed)) {
    throw new TransactionsQueryError("invalid_cursor", "transactions query: malformed cursor");
  }
  return parsed;
}

function decodeListCursor(cursor: string): ListCursorPayload {
  const parsed = parseRawCursorObject(cursor);
  const keys = Object.keys(parsed);
  if (
    keys.length !== 3 ||
    !Object.hasOwn(parsed, "v") ||
    !Object.hasOwn(parsed, "d") ||
    !Object.hasOwn(parsed, "i") ||
    parsed.v !== 1 ||
    typeof parsed.d !== "string" ||
    !isCalendarDate(parsed.d) ||
    typeof parsed.i !== "string" ||
    !UUID_PATTERN.test(parsed.i)
  ) {
    throw new TransactionsQueryError("invalid_cursor", "transactions query: invalid list cursor");
  }
  return { v: 1, d: parsed.d, i: parsed.i.toLowerCase() };
}

function isSearchMatchMode(value: unknown): value is SearchMatchMode {
  return typeof value === "string" && SEARCH_MATCH_MODE_SET.has(value);
}

function decodeSearchCursor(cursor: string): SearchCursorPayload {
  const parsed = parseRawCursorObject(cursor);
  const keys = Object.keys(parsed);
  if (
    keys.length !== 4 ||
    !Object.hasOwn(parsed, "v") ||
    !Object.hasOwn(parsed, "d") ||
    !Object.hasOwn(parsed, "i") ||
    !Object.hasOwn(parsed, "m") ||
    parsed.v !== 1 ||
    typeof parsed.d !== "string" ||
    !isCalendarDate(parsed.d) ||
    typeof parsed.i !== "string" ||
    !UUID_PATTERN.test(parsed.i) ||
    !isSearchMatchMode(parsed.m)
  ) {
    throw new TransactionsQueryError("invalid_cursor", "transactions query: invalid search cursor");
  }
  return { v: 1, d: parsed.d, i: parsed.i.toLowerCase(), m: parsed.m };
}

function combineAnd(conditions: readonly [SQL, ...SQL[]]): SQL {
  return sql.join([...conditions], sql` and `);
}

/** Single source of truth for the Ledger hiding rule: excludes merged, superseded, and removed rows while keeping excluded rows (ADR 0014 D4, D7). */
export function visibleTransactionsWhere(): SQL {
  return sql`(${transactions.mergedIntoId} is null and ${transactions.supersededById} is null and ${transactions.removedAt} is null)`;
}

function buildFilterConditions(spaceId: string, filters: TransactionFilters | undefined): SQL[] {
  const conditions: SQL[] = [];
  if (filters === undefined) {
    return conditions;
  }
  if (!isRecord(filters)) {
    throw new TransactionsQueryError(
      "invalid_filter",
      "transactions query: filters must be an object",
    );
  }

  if (filters.accountId !== undefined) {
    const accountId = assertUuid(filters.accountId, "invalid_filter", "accountId");
    conditions.push(eq(transactions.accountId, accountId));
  }
  if (filters.currency !== undefined) {
    if (typeof filters.currency !== "string" || !CURRENCY_PATTERN.test(filters.currency)) {
      throw new TransactionsQueryError(
        "invalid_filter",
        "transactions query: currency must be a 3-letter code",
      );
    }
    conditions.push(eq(transactions.currency, filters.currency.toUpperCase()));
  }
  if (filters.status !== undefined) {
    if (typeof filters.status !== "string" || !STATUS_SET.has(filters.status)) {
      throw new TransactionsQueryError(
        "invalid_filter",
        "transactions query: unknown transaction status filter",
      );
    }
    conditions.push(eq(transactions.status, filters.status));
  }
  if (filters.kind !== undefined) {
    if (typeof filters.kind !== "string" || !KIND_SET.has(filters.kind)) {
      throw new TransactionsQueryError(
        "invalid_filter",
        "transactions query: unknown transaction kind filter",
      );
    }
    conditions.push(eq(transactions.kind, filters.kind));
  }
  if (filters.flowType !== undefined) {
    if (typeof filters.flowType !== "string" || !FLOW_TYPE_SET.has(filters.flowType)) {
      throw new TransactionsQueryError(
        "invalid_filter",
        "transactions query: unknown transaction flowType filter",
      );
    }
    conditions.push(eq(transactions.flowType, filters.flowType));
  }
  if (filters.tagId !== undefined) {
    const tagId = assertUuid(filters.tagId, "invalid_filter", "tagId");
    conditions.push(
      sql`exists (select 1 from ${transactionTags} where ${transactionTags.spaceId} = ${spaceId} and ${transactionTags.transactionId} = ${transactions.id} and ${transactionTags.tagId} = ${tagId})`,
    );
  }
  if (filters.importBatchId !== undefined) {
    const importBatchId = assertUuid(filters.importBatchId, "invalid_filter", "importBatchId");
    conditions.push(eq(transactions.importBatchId, importBatchId));
  }
  let validDateFrom: string | undefined;
  if (filters.dateFrom !== undefined) {
    validDateFrom = assertCalendarDate(filters.dateFrom, "dateFrom");
    conditions.push(gte(transactions.effectiveDate, validDateFrom));
  }
  let validDateTo: string | undefined;
  if (filters.dateTo !== undefined) {
    validDateTo = assertCalendarDate(filters.dateTo, "dateTo");
    conditions.push(lte(transactions.effectiveDate, validDateTo));
  }
  if (validDateFrom !== undefined && validDateTo !== undefined && validDateFrom > validDateTo) {
    throw new TransactionsQueryError(
      "invalid_filter",
      "transactions query: dateFrom must not be after dateTo",
    );
  }
  if (filters.amountMinMinor !== undefined) {
    minorUnitsToDriver(filters.amountMinMinor);
    conditions.push(gte(transactions.amountMinor, filters.amountMinMinor));
  }
  if (filters.amountMaxMinor !== undefined) {
    minorUnitsToDriver(filters.amountMaxMinor);
    conditions.push(lte(transactions.amountMinor, filters.amountMaxMinor));
  }
  if (
    filters.amountMinMinor !== undefined &&
    filters.amountMaxMinor !== undefined &&
    filters.amountMinMinor > filters.amountMaxMinor
  ) {
    throw new TransactionsQueryError(
      "invalid_filter",
      "transactions query: amountMinMinor must not exceed amountMaxMinor",
    );
  }

  return conditions;
}

function keysetCondition(cursor: { readonly d: string; readonly i: string }): SQL {
  return sql`(${transactions.effectiveDate}, ${transactions.id}) < (${cursor.d}::date, ${cursor.i}::uuid)`;
}

function assembleWhereClause(
  validSpaceId: string,
  filterConditions: readonly SQL[],
  cursor: { readonly d: string; readonly i: string } | undefined,
  extraPredicate?: SQL,
): SQL {
  const all: [SQL, ...SQL[]] = [
    eq(transactions.spaceId, validSpaceId),
    visibleTransactionsWhere(),
    ...filterConditions,
  ];
  if (extraPredicate !== undefined) {
    all.push(extraPredicate);
  }
  if (cursor !== undefined) {
    all.push(keysetCondition(cursor));
  }
  return combineAnd(all);
}

function prepareListTransactionsQuery(db: Db, spaceId: string, options: ListTransactionsOptions) {
  if (!isRecord(options)) {
    throw new TransactionsQueryError(
      "invalid_filter",
      "transactions query: options must be an object",
    );
  }
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const limit = resolveLimit(options.limit);
  const cursor = options.cursor === undefined ? undefined : decodeListCursor(options.cursor);
  const filterConditions = buildFilterConditions(validSpaceId, options.filters);
  const whereClause = assembleWhereClause(validSpaceId, filterConditions, cursor);
  const query = db
    .select()
    .from(transactions)
    .where(whereClause)
    .orderBy(desc(transactions.effectiveDate), desc(transactions.id))
    .limit(limit + 1);
  return { limit, query };
}

/** Builds the exact SQL statement that `listTransactions` executes, for EXPLAIN plan checks. */
export function buildListTransactionsQuery(
  db: Db,
  spaceId: string,
  options: ListTransactionsOptions = {},
): SQL {
  return prepareListTransactionsQuery(db, spaceId, options).query.getSQL();
}

/** Lists visible Transactions of one Space ordered by `(effective_date, id)` descending with an opaque keyset cursor (ADR 0004 D2, ADR 0012 D3). */
export async function listTransactions(
  db: Db,
  spaceId: string,
  options: ListTransactionsOptions = {},
): Promise<ListTransactionsResult> {
  const { limit, query } = prepareListTransactionsQuery(db, spaceId, options);
  const rows = await query;
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items[items.length - 1];
  const nextCursor =
    hasMore && last !== undefined
      ? encodeCursor({ v: 1, d: last.effectiveDate, i: last.id })
      : null;
  return { items, nextCursor };
}

/** Reads one visible Transaction of a Space together with its Splits, Tags, and Attachments via core selects. */
export async function getTransactionById(
  db: Db,
  spaceId: string,
  transactionId: string,
): Promise<TransactionDetail | null> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const validTransactionId = assertUuid(transactionId, "invalid_transaction_id", "transactionId");

  const [row] = await db
    .select()
    .from(transactions)
    .where(
      combineAnd([
        eq(transactions.spaceId, validSpaceId),
        eq(transactions.id, validTransactionId),
        visibleTransactionsWhere(),
      ]),
    )
    .limit(1);

  if (row === undefined) {
    return null;
  }

  const splits = await db
    .select()
    .from(transactionSplits)
    .where(
      combineAnd([
        eq(transactionSplits.spaceId, validSpaceId),
        eq(transactionSplits.transactionId, validTransactionId),
      ]),
    )
    .orderBy(asc(transactionSplits.id));

  const tagRows = await db
    .select({
      id: tags.id,
      spaceId: tags.spaceId,
      name: tags.name,
    })
    .from(transactionTags)
    .innerJoin(
      tags,
      combineAnd([eq(tags.id, transactionTags.tagId), eq(tags.spaceId, transactionTags.spaceId)]),
    )
    .where(
      combineAnd([
        eq(transactionTags.spaceId, validSpaceId),
        eq(transactionTags.transactionId, validTransactionId),
      ]),
    )
    .orderBy(asc(tags.name), asc(tags.id));

  const attachmentRows = await db
    .select()
    .from(attachments)
    .where(
      combineAnd([
        eq(attachments.spaceId, validSpaceId),
        eq(attachments.transactionId, validTransactionId),
      ]),
    )
    .orderBy(asc(attachments.id));

  return {
    ...row,
    splits,
    tags: tagRows,
    attachments: attachmentRows,
  };
}

function ftsSearchPredicate(query: string): SQL {
  return sql`util.generate_transactions_fts(${transactions.rawDescription}, ${transactions.displayName}, ${transactions.counterpartyName}) @@ plainto_tsquery('pg_catalog.simple'::regconfig, util.immutable_unaccent(${query}))`;
}

function trigramFallbackPredicate(query: string): SQL {
  return sql`(${transactions.rawDescription} operator(extensions.%>) ${query} and extensions.word_similarity(${query}, ${transactions.rawDescription}) >= ${TRANSACTIONS_SEARCH_TRGM_THRESHOLD}::real)`;
}

function selectSearchRows(handle: Db, whereClause: SQL, limit: number): Promise<TransactionRow[]> {
  return handle
    .select()
    .from(transactions)
    .where(whereClause)
    .orderBy(desc(transactions.effectiveDate), desc(transactions.id))
    .limit(limit + 1);
}

async function selectTrgmRows(
  db: Db,
  whereClause: SQL,
  limit: number,
): Promise<readonly TransactionRow[]> {
  return db.transaction(async (tx) => {
    const prevRows = await tx.execute(
      sql`select current_setting('pg_trgm.word_similarity_threshold', true) as prev`,
    );
    const prev = prevRows[0]?.prev;
    const prevText = typeof prev === "string" && prev !== "" ? prev : null;
    const target = String(TRANSACTIONS_SEARCH_TRGM_THRESHOLD);
    if (prevText !== target) {
      await tx.execute(
        sql`select set_config('pg_trgm.word_similarity_threshold', ${target}, true)`,
      );
    }
    const rows = await selectSearchRows(tx, whereClause, limit);
    if (prevText !== null && prevText !== target) {
      await tx.execute(
        sql`select set_config('pg_trgm.word_similarity_threshold', ${prevText}, true)`,
      );
    }
    return rows;
  });
}

async function runSearchPage(
  db: Db,
  validSpaceId: string,
  filterConditions: readonly SQL[],
  cursor: SearchCursorPayload | undefined,
  limit: number,
  mode: SearchMatchMode,
  trimmedQuery: string,
): Promise<{ readonly items: readonly TransactionRow[]; readonly nextCursor: string | null }> {
  let rows: readonly TransactionRow[];
  switch (mode) {
    case "fts": {
      const whereClause = assembleWhereClause(
        validSpaceId,
        filterConditions,
        cursor,
        ftsSearchPredicate(trimmedQuery),
      );
      rows = await selectSearchRows(db, whereClause, limit);
      break;
    }
    case "trgm": {
      const whereClause = assembleWhereClause(
        validSpaceId,
        filterConditions,
        cursor,
        trigramFallbackPredicate(trimmedQuery),
      );
      rows = await selectTrgmRows(db, whereClause, limit);
      break;
    }
    default: {
      const exhaustive: never = mode;
      throw new Error(`unexpected search mode: ${String(exhaustive)}`);
    }
  }
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items[items.length - 1];
  const nextCursor =
    hasMore && last !== undefined
      ? encodeCursor({ v: 1, d: last.effectiveDate, i: last.id, m: mode })
      : null;
  return { items, nextCursor };
}

/** Searches visible Transactions of one Space via FTS on `util.generate_transactions_fts()` with a pg_trgm word-similarity fallback on `raw_description`. */
export async function searchTransactions(
  db: Db,
  spaceId: string,
  options: SearchTransactionsOptions,
): Promise<SearchTransactionsResult> {
  if (!isRecord(options)) {
    throw new TransactionsQueryError(
      "invalid_filter",
      "transactions query: options must be an object",
    );
  }
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  if (typeof options.query !== "string") {
    throw new TransactionsQueryError(
      "invalid_filter",
      "transactions query: query must be a string",
    );
  }
  const limit = resolveLimit(options.limit);
  const cursor = options.cursor === undefined ? undefined : decodeSearchCursor(options.cursor);
  const filterConditions = buildFilterConditions(validSpaceId, options.filters);

  const sanitizedQuery = options.query.replaceAll("\0", " ").trim();
  if (!LETTER_OR_DIGIT_PATTERN.test(sanitizedQuery)) {
    return cursor === undefined
      ? { items: [], nextCursor: null, matchMode: null }
      : { items: [], nextCursor: null, matchMode: cursor.m };
  }

  if (cursor !== undefined) {
    const page = await runSearchPage(
      db,
      validSpaceId,
      filterConditions,
      cursor,
      limit,
      cursor.m,
      sanitizedQuery,
    );
    return { items: page.items, nextCursor: page.nextCursor, matchMode: cursor.m };
  }

  const ftsPage = await runSearchPage(
    db,
    validSpaceId,
    filterConditions,
    undefined,
    limit,
    "fts",
    sanitizedQuery,
  );
  if (ftsPage.items.length > 0) {
    return { items: ftsPage.items, nextCursor: ftsPage.nextCursor, matchMode: "fts" };
  }

  const trgmPage = await runSearchPage(
    db,
    validSpaceId,
    filterConditions,
    undefined,
    limit,
    "trgm",
    sanitizedQuery,
  );
  if (trgmPage.items.length > 0) {
    return { items: trgmPage.items, nextCursor: trgmPage.nextCursor, matchMode: "trgm" };
  }

  return { items: [], nextCursor: null, matchMode: null };
}
