import {
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  or,
  type SQL,
  sql,
} from "drizzle-orm";

import {
  attachments,
  categories,
  tags,
  transactions,
  transactionSplits,
  transactionTags,
} from "../schema";
import { fxRateToDriver, minorUnitsFromDriver, minorUnitsToDriver } from "../types";
import {
  FLOW_TYPES,
  type FlowType,
  TRANSACTION_COUNTRY_SOURCES,
  TRANSACTION_KINDS,
  TRANSACTION_MERCHANT_SOURCES,
  TRANSACTION_STATUSES,
  type TransactionKind,
  type TransactionStatus,
} from "../vocabularies";
import type { Db } from "./db";
import {
  buildTransactionUpdatedEvent,
  type DomainEvent,
  type JsonValue,
  type TransactionDiffEntry,
} from "./events";

// Source: docs/product/blocks/B07.md Open question 39.
export const TRANSACTIONS_LIST_DEFAULT_LIMIT = 50;
export const TRANSACTIONS_LIST_MAX_LIMIT = 200;
// Source: postgres 3.4.9 refuses 65,534 bind parameters, and a row binds at most 47.
export const TRANSACTIONS_INSERT_ROWS_PER_STATEMENT = 1_000;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_TIMESTAMP_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2})(?::?(\d{2}))?)$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const CURRENCY_PATTERN = /^[A-Za-z]{3}$/;
const POSITIVE_DIGIT_PATTERN = /[1-9]/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
// Source: base64url cursor payload ceiling (valid search cursor is <= 104 chars).
const MAX_CURSOR_LENGTH = 512;
const LETTER_OR_DIGIT_PATTERN = /[\p{L}\p{N}]/u;
const FINGERPRINT_WHITESPACE_OR_CONTROL = /[\s\p{Cc}]+/gu;

const STATUS_SET = new Set<string>(TRANSACTION_STATUSES);
const KIND_SET = new Set<string>(TRANSACTION_KINDS);
const FLOW_TYPE_SET = new Set<string>(FLOW_TYPES);

/** Typed list of `transactions` columns that `updateTransactions` can modify and `locked_fields` may lock (ADR 0014 D7; I5). */
export const LOCKABLE_TRANSACTION_COLUMNS = [
  "booked_date",
  "authorized_date",
  "amount_minor",
  "base_amount_minor",
  "base_currency",
  "fx_rate",
  "fx_rate_date",
  "status",
  "kind",
  "flow_type",
  "flow_type_override",
  "category_id",
  "raw_description",
  "display_name",
  "counterparty_name",
  "reconciled_at",
  "removed_at",
  "splits_stale",
  "notes",
  "merchant_id",
  "merchant_source",
  "merchant_confidence",
  "country_code",
  "country_source",
  "country_confidence",
] as const;

export type LockableTransactionColumn = (typeof LOCKABLE_TRANSACTION_COLUMNS)[number];

/** The four FX snapshot columns protected as one atomic group whenever any FX snapshot column (including `base_amount_minor`) is locked (ADR 0003 D4, ADR 0012 D2; I5). */
export const TRANSACTION_FX_SNAPSHOT_COLUMNS = [
  "base_amount_minor",
  "base_currency",
  "fx_rate",
  "fx_rate_date",
] as const satisfies readonly LockableTransactionColumn[];

const LOCKABLE_COLUMN_SET = new Set<string>(LOCKABLE_TRANSACTION_COLUMNS);
export const MERCHANT_COLUMNS = ["merchant_id", "merchant_source", "merchant_confidence"] as const;
const COUNTRY_COLUMNS = ["country_code", "country_source", "country_confidence"] as const;
const LOCK_GROUPS: readonly (readonly LockableTransactionColumn[])[] = [
  TRANSACTION_FX_SNAPSHOT_COLUMNS,
  MERCHANT_COLUMNS,
  COUNTRY_COLUMNS,
];

type KeysOfUnion<T> = T extends T ? keyof T : never;

const PATCH_KEY_TO_COLUMN = {
  bookedDate: "booked_date",
  authorizedDate: "authorized_date",
  amountMinor: "amount_minor",
  baseAmountMinor: "base_amount_minor",
  baseCurrency: "base_currency",
  fxRate: "fx_rate",
  fxRateDate: "fx_rate_date",
  status: "status",
  kind: "kind",
  flowType: "flow_type",
  flowTypeOverride: "flow_type_override",
  categoryId: "category_id",
  rawDescription: "raw_description",
  displayName: "display_name",
  counterpartyName: "counterparty_name",
  reconciledAt: "reconciled_at",
  removedAt: "removed_at",
  splitsStale: "splits_stale",
  notes: "notes",
  merchantId: "merchant_id",
  merchantSource: "merchant_source",
  merchantConfidence: "merchant_confidence",
  countryCode: "country_code",
  countrySource: "country_source",
  countryConfidence: "country_confidence",
} as const satisfies Record<KeysOfUnion<UpdateTransactionPatch>, LockableTransactionColumn>;

const UPDATABLE_PATCH_KEY_SET = new Set<string>(Object.keys(PATCH_KEY_TO_COLUMN));

export type TransactionsQueryErrorCode =
  | "invalid_space_id"
  | "invalid_transaction_id"
  | "invalid_category_id"
  | "invalid_limit"
  | "invalid_cursor"
  | "invalid_filter"
  | "invalid_ids"
  | "invalid_actor"
  | "invalid_input"
  | "invalid_patch"
  | "missing_fingerprint";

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

/** One value, or a list of which a row matches any. An empty list is refused. */
export type OneOrMore<T> = T | readonly T[];

export type TransactionFilters = {
  readonly accountId?: OneOrMore<string>;
  readonly currency?: OneOrMore<string>;
  readonly status?: OneOrMore<TransactionStatus>;
  readonly kind?: OneOrMore<TransactionKind>;
  readonly flowType?: OneOrMore<FlowType>;
  readonly categoryId?: OneOrMore<string>;
  readonly tagId?: OneOrMore<string>;
  readonly importBatchId?: string;
  readonly synthetic?: boolean;
  readonly transfer?: boolean;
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
  readonly matchingPrivateNames?: (
    db: Db,
    spaceId: string,
    mode: SearchMatchMode,
    query: string,
  ) => Promise<readonly string[]>;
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

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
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

function parseRawCursorObject(cursor: unknown): Readonly<Record<string, unknown>> {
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

function valuesOf<T extends string>(filter: OneOrMore<T>, label: string): T[] {
  const values = typeof filter === "string" ? [filter] : filter;
  if (!Array.isArray(values) || values.length === 0) {
    throw new TransactionsQueryError(
      "invalid_filter",
      `transactions query: ${label} must be a value or a list of at least one value`,
    );
  }
  return [...values];
}

function wordsOf<T extends string>(
  filter: OneOrMore<T>,
  known: ReadonlySet<string>,
  label: string,
): T[] {
  const words = valuesOf(filter, label);
  if (words.some((word) => !known.has(word))) {
    throw new TransactionsQueryError(
      "invalid_filter",
      `transactions query: unknown transaction ${label} filter`,
    );
  }
  return words;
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
    const accountIds = valuesOf(filters.accountId, "accountId").map((value) =>
      assertUuid(value, "invalid_filter", "accountId"),
    );
    conditions.push(inArray(transactions.accountId, accountIds));
  }
  if (filters.currency !== undefined) {
    const codes = valuesOf(filters.currency, "currency").map((value) => {
      if (typeof value !== "string" || !CURRENCY_PATTERN.test(value)) {
        throw new TransactionsQueryError(
          "invalid_filter",
          "transactions query: currency must be a 3-letter code",
        );
      }
      return value.toUpperCase();
    });
    conditions.push(inArray(transactions.currency, codes));
  }
  if (filters.status !== undefined) {
    const statuses = wordsOf(filters.status, STATUS_SET, "status");
    conditions.push(inArray(transactions.status, statuses));
  }
  if (filters.kind !== undefined) {
    conditions.push(inArray(transactions.kind, wordsOf(filters.kind, KIND_SET, "kind")));
  }
  if (filters.flowType !== undefined) {
    const flowTypes = wordsOf(filters.flowType, FLOW_TYPE_SET, "flowType");
    conditions.push(inArray(transactions.flowType, flowTypes));
  }
  if (filters.categoryId !== undefined) {
    const ids = valuesOf(filters.categoryId, "categoryId").map((id) =>
      assertUuid(id, "invalid_filter", "categoryId"),
    );
    conditions.push(sql`(${inArray(transactions.categoryId, ids)} or exists (
      select 1 from ${transactionSplits}
      where ${transactionSplits.spaceId} = ${spaceId}
        and ${transactionSplits.transactionId} = ${transactions.id}
        and ${inArray(transactionSplits.categoryId, ids)}
    ))`);
  }
  if (filters.tagId !== undefined) {
    const tagIds = valuesOf(filters.tagId, "tagId").map((value) =>
      assertUuid(value, "invalid_filter", "tagId"),
    );
    conditions.push(
      sql`exists (select 1 from ${transactionTags} where ${transactionTags.spaceId} = ${spaceId} and ${transactionTags.transactionId} = ${transactions.id} and ${inArray(transactionTags.tagId, tagIds)})`,
    );
  }
  if (filters.importBatchId !== undefined) {
    const importBatchId = assertUuid(filters.importBatchId, "invalid_filter", "importBatchId");
    conditions.push(eq(transactions.importBatchId, importBatchId));
  }
  if (filters.synthetic !== undefined) {
    if (typeof filters.synthetic !== "boolean") {
      throw new TransactionsQueryError(
        "invalid_filter",
        "transactions query: synthetic must be a boolean",
      );
    }
    conditions.push(eq(transactions.synthetic, filters.synthetic));
  }
  if (filters.transfer !== undefined) {
    if (typeof filters.transfer !== "boolean")
      throw new TransactionsQueryError(
        "invalid_filter",
        "transactions query: transfer must be a boolean",
      );
    conditions.push(
      filters.transfer ? isNotNull(transactions.transferId) : isNull(transactions.transferId),
    );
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

export async function getTransactionSpaceId(db: Db, id: string): Promise<string | undefined> {
  const [row] = await db
    .select({ spaceId: transactions.spaceId })
    .from(transactions)
    .where(
      combineAnd([
        eq(transactions.id, assertUuid(id, "invalid_transaction_id", "id")),
        visibleTransactionsWhere(),
      ]),
    )
    .limit(1);
  return row?.spaceId;
}

export async function splitCounts(db: Db, spaceId: string, ids: readonly string[]) {
  if (ids.length === 0) return new Map<string, number>();
  const rows = await db
    .select({ id: transactionSplits.transactionId, total: count() })
    .from(transactionSplits)
    .where(
      combineAnd([
        eq(transactionSplits.spaceId, spaceId),
        inArray(transactionSplits.transactionId, [...ids]),
      ]),
    )
    .groupBy(transactionSplits.transactionId);
  return new Map(rows.map(({ id, total }) => [id, total]));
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

function searchPredicate(
  spaceId: string,
  mode: SearchMatchMode,
  query: string,
  merchantIds: readonly string[],
): SQL {
  const stored = sql`${transactions.id} = any (array(select matched.id from private.search_transaction_ids(${spaceId}::uuid, ${mode}, ${query}) as matched(id)))`;
  if (!merchantIds.length) return stored;
  return sql`(${stored} or (${inArray(transactions.merchantId, merchantIds)}
    and not ('display_name' = any(${transactions.lockedFields}))))`;
}

async function runSearchPage(
  db: Db,
  validSpaceId: string,
  filterConditions: readonly SQL[],
  cursor: SearchCursorPayload | undefined,
  limit: number,
  mode: SearchMatchMode,
  trimmedQuery: string,
  matchingPrivateNames: SearchTransactionsOptions["matchingPrivateNames"],
): Promise<{ readonly items: readonly TransactionRow[]; readonly nextCursor: string | null }> {
  const merchantIds = (await matchingPrivateNames?.(db, validSpaceId, mode, trimmedQuery)) ?? [];
  const whereClause = assembleWhereClause(
    validSpaceId,
    filterConditions,
    cursor,
    searchPredicate(validSpaceId, mode, trimmedQuery, merchantIds),
  );
  const rows = await db
    .select()
    .from(transactions)
    .where(whereClause)
    .orderBy(desc(transactions.effectiveDate), desc(transactions.id))
    .limit(limit + 1);
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items[items.length - 1];
  const nextCursor =
    hasMore && last !== undefined
      ? encodeCursor({ v: 1, d: last.effectiveDate, i: last.id, m: mode })
      : null;
  return { items, nextCursor };
}

export function normalizeSearchQuery(query: string) {
  return query.replaceAll("\0", " ").trim();
}

/** Searches visible Transactions of one Space: `private.search_transaction_ids()` matches by full text, then by trigram on `raw_description`, and the caller's own role reads the rows (ADR 0009 D4). */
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

  const sanitizedQuery = normalizeSearchQuery(options.query);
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
      options.matchingPrivateNames,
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
    options.matchingPrivateNames,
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
    options.matchingPrivateNames,
  );
  if (trgmPage.items.length > 0) {
    return { items: trgmPage.items, nextCursor: trgmPage.nextCursor, matchMode: "trgm" };
  }

  return { items: [], nextCursor: null, matchMode: null };
}

type StatedOnInsert =
  | "spaceId"
  | "accountId"
  | "currency"
  | "bookedDate"
  | "authorizedDate"
  | "status"
  | "amountMinor"
  | "fingerprint"
  | keyof TransactionFxSnapshotValues;

type NewTransactionDates =
  | { readonly bookedDate: string; readonly authorizedDate?: string | null }
  | { readonly bookedDate?: string | null; readonly authorizedDate: string };

type NewTransactionAmount =
  | ({
      readonly status: TransactionStatus;
      readonly amountMinor: number;
      readonly fingerprint: string | null;
    } & TransactionFxSnapshotValues)
  | ({
      readonly status: "needs_review";
      readonly amountMinor: null;
      readonly fingerprint: null;
    } & Extract<TransactionFxSnapshotValues, { readonly baseAmountMinor: null }>);

/** One row of `insertTransactions`: its amount, fingerprint and FX snapshot are stated, and a column left out takes its SQL default. */
export type NewTransaction = Readonly<
  Omit<typeof transactions.$inferInsert, StatedOnInsert | "effectiveDate">
> & {
  readonly accountId: string;
  readonly currency: string;
} & NewTransactionDates &
  NewTransactionAmount;

/** Inserts Transactions into one Space, all of them or none, and returns their ids in the order given. It writes no Activity, so the caller emits its own event. */
export async function insertTransactions(
  db: Db,
  spaceId: string,
  rows: readonly NewTransaction[],
): Promise<readonly string[]> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const values = rows.map((row) => ({
    ...row,
    id: row.id ?? crypto.randomUUID(),
    spaceId: validSpaceId,
  }));
  await db.transaction(async (tx) => {
    for (let at = 0; at < values.length; at += TRANSACTIONS_INSERT_ROWS_PER_STATEMENT) {
      await tx
        .insert(transactions)
        .values(values.slice(at, at + TRANSACTIONS_INSERT_ROWS_PER_STATEMENT));
    }
  });
  return values.map(({ id }) => id);
}

export const TRANSACTION_UPDATE_ACTORS = ["user", "system"] as const;

export type TransactionUpdateActor = (typeof TRANSACTION_UPDATE_ACTORS)[number];

export type TransactionFxSnapshotPatch =
  | {
      readonly baseAmountMinor?: undefined;
      readonly baseCurrency?: undefined;
      readonly fxRate?: undefined;
      readonly fxRateDate?: undefined;
    }
  | {
      readonly baseAmountMinor: number;
      readonly baseCurrency: string;
      readonly fxRate: string;
      readonly fxRateDate: string;
    }
  | {
      readonly baseAmountMinor: null;
      readonly baseCurrency: null;
      readonly fxRate: null;
      readonly fxRateDate: null;
    };

type EvidencePatch = Partial<
  Pick<
    TransactionRow,
    | "merchantId"
    | "merchantSource"
    | "merchantConfidence"
    | "countryCode"
    | "countrySource"
    | "countryConfidence"
  >
>;

type UpdateTransactionCommonPatch = Readonly<EvidencePatch> & {
  readonly bookedDate?: string | null;
  readonly authorizedDate?: string | null;
  readonly status?: TransactionStatus;
  readonly kind?: TransactionKind;
  readonly flowType?: FlowType;
  readonly flowTypeOverride?: FlowType | null;
  readonly categoryId?: string | null;
  readonly displayName?: string | null;
  readonly counterpartyName?: string | null;
  readonly reconciledAt?: string | null;
  readonly removedAt?: string | null;
  readonly splitsStale?: boolean;
  readonly notes?: string | null;
};

export type UpdateTransactionNonFingerprintPatch = UpdateTransactionCommonPatch &
  TransactionFxSnapshotPatch & {
    readonly amountMinor?: undefined;
    readonly rawDescription?: undefined;
  };

export type UpdateTransactionFingerprintPatch = UpdateTransactionCommonPatch &
  TransactionFxSnapshotPatch &
  (
    | {
        readonly amountMinor: number;
        readonly rawDescription?: string | null;
      }
    | {
        readonly amountMinor?: number;
        readonly rawDescription: string | null;
      }
  );

export type TransactionFxSnapshotValues = Exclude<
  TransactionFxSnapshotPatch,
  { readonly baseAmountMinor?: undefined }
>;

export type UpdateTransactionPatch =
  UpdateTransactionNonFingerprintPatch | UpdateTransactionFingerprintPatch;

export type UpdateTransactionsInput =
  | {
      readonly ids: readonly [string, ...string[]];
      readonly patch: UpdateTransactionNonFingerprintPatch;
      readonly actor: TransactionUpdateActor;
      readonly fingerprint?: undefined;
    }
  | {
      readonly ids: readonly [string, ...string[]];
      readonly patch: UpdateTransactionFingerprintPatch;
      readonly actor: TransactionUpdateActor;
      readonly fingerprint: string | null;
    };

export type TransactionUpdatePlan = {
  readonly columnsToWrite: readonly LockableTransactionColumn[];
  readonly skippedLockedFields: readonly LockableTransactionColumn[];
  readonly addedLockedFields: readonly LockableTransactionColumn[];
  readonly nextLockedFields: readonly string[];
};

export type UpdatedTransactionItem = {
  readonly transaction: TransactionRow;
  readonly updatedFields: readonly LockableTransactionColumn[];
  readonly skippedLockedFields: readonly LockableTransactionColumn[];
  readonly addedLockedFields: readonly LockableTransactionColumn[];
};

export type UpdateTransactionsResult =
  | {
      readonly ok: true;
      readonly items: readonly [UpdatedTransactionItem, ...UpdatedTransactionItem[]];
      readonly missingIds: readonly [];
      readonly events: readonly DomainEvent[];
    }
  | {
      readonly ok: false;
      readonly items: readonly [];
      readonly missingIds: readonly [string, ...string[]];
      readonly events: readonly [];
    };

type ValidatedTransactionPatch = EvidencePatch & {
  bookedDate?: string | null;
  authorizedDate?: string | null;
  amountMinor?: number;
  baseAmountMinor?: number | null;
  baseCurrency?: string | null;
  fxRate?: string | null;
  fxRateDate?: string | null;
  status?: TransactionStatus;
  kind?: TransactionKind;
  flowType?: FlowType;
  flowTypeOverride?: FlowType | null;
  categoryId?: string | null;
  rawDescription?: string | null;
  displayName?: string | null;
  counterpartyName?: string | null;
  reconciledAt?: string | null;
  removedAt?: string | null;
  splitsStale?: boolean;
  notes?: string | null;
};

function assertNullableCalendarDateForPatch(value: unknown, label: string): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || !isCalendarDate(value)) {
    throw new TransactionsQueryError(
      "invalid_patch",
      `transactions query: ${label} must be a valid YYYY-MM-DD calendar date or null`,
    );
  }
  return value;
}

function assertNullableTimestampForPatch(value: unknown, label: string): string | null {
  if (value === null) return null;
  if (typeof value !== "string") {
    throw new TransactionsQueryError(
      "invalid_patch",
      `transactions query: ${label} must be a valid timestamp with timezone or null`,
    );
  }
  const match = ISO_TIMESTAMP_PATTERN.exec(value);
  if (match === null) {
    throw new TransactionsQueryError(
      "invalid_patch",
      `transactions query: ${label} must be a valid timestamp with timezone or null`,
    );
  }
  const datePart = `${match[1]}-${match[2]}-${match[3]}`;
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const frac = match[7];
  const tzRaw = match[8];
  const tzSign = match[9];
  const tzHourRaw = match[10];
  const tzMinRaw = match[11] ?? "00";
  const tzHour = tzHourRaw === undefined ? 0 : Number(tzHourRaw);
  const tzMin = Number(tzMinRaw);
  const normalizedTz = tzRaw === "Z" ? "Z" : `${tzSign}${tzHourRaw}:${tzMinRaw}`;
  const normalizedIso = `${datePart}T${match[4]}:${match[5]}:${match[6]}${frac === undefined ? "" : `.${frac.slice(0, 3)}`}${normalizedTz}`;
  if (
    !isCalendarDate(datePart) ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    tzHour > 15 ||
    tzMin > 59 ||
    Number.isNaN(Date.parse(normalizedIso))
  ) {
    throw new TransactionsQueryError(
      "invalid_patch",
      `transactions query: ${label} must be a valid timestamp with timezone or null`,
    );
  }
  return value;
}

function hasUnpairedSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
        continue;
      }
      return true;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function assertNullableStringForPatch(value: unknown, label: string): string | null {
  if (value === null) return null;
  if (typeof value !== "string") {
    throw new TransactionsQueryError(
      "invalid_patch",
      `transactions query: ${label} must be a string or null`,
    );
  }
  if (value.includes("\u0000") || hasUnpairedSurrogate(value)) {
    throw new TransactionsQueryError(
      "invalid_patch",
      `transactions query: ${label} must not contain NUL characters or unpaired UTF-16 surrogates`,
    );
  }
  return value;
}

function assertTransactionStatus(value: unknown): TransactionStatus {
  if (typeof value !== "string" || !STATUS_SET.has(value)) {
    throw new TransactionsQueryError("invalid_patch", "transactions query: unknown status");
  }
  for (const status of TRANSACTION_STATUSES) {
    if (status === value) return status;
  }
  throw new TransactionsQueryError("invalid_patch", "transactions query: unknown status");
}

function assertTransactionKind(value: unknown): TransactionKind {
  if (typeof value !== "string" || !KIND_SET.has(value)) {
    throw new TransactionsQueryError("invalid_patch", "transactions query: unknown kind");
  }
  for (const kind of TRANSACTION_KINDS) {
    if (kind === value) return kind;
  }
  throw new TransactionsQueryError("invalid_patch", "transactions query: unknown kind");
}

function assertFlowTypeValue(value: unknown, label: string): FlowType {
  if (typeof value !== "string" || !FLOW_TYPE_SET.has(value)) {
    throw new TransactionsQueryError("invalid_patch", `transactions query: unknown ${label}`);
  }
  for (const flowType of FLOW_TYPES) {
    if (flowType === value) return flowType;
  }
  throw new TransactionsQueryError("invalid_patch", `transactions query: unknown ${label}`);
}

function assertActor(value: unknown): TransactionUpdateActor {
  if (value === "user" || value === "system") {
    return value;
  }
  throw new TransactionsQueryError(
    "invalid_actor",
    "transactions query: actor must be 'user' or 'system'",
  );
}

function normalizeUniqueTransactionIds(ids: unknown): readonly string[] {
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new TransactionsQueryError(
      "invalid_ids",
      "transactions query: ids must be a non-empty array of UUIDs",
    );
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const id of ids) {
    const valid = assertUuid(id, "invalid_transaction_id", "ids[]");
    if (!seen.has(valid)) {
      seen.add(valid);
      normalized.push(valid);
    }
  }
  return normalized;
}

function confidence(value: unknown): number | null {
  if (
    value === null ||
    (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100)
  )
    return value;
  throw new TransactionsQueryError("invalid_patch", "expected a confidence from 0 to 100 or null");
}

function evidenceSource<T extends string>(value: unknown, sources: readonly T[]): T | null {
  if (value === null) return null;
  for (const source of sources) if (source === value) return source;
  throw new TransactionsQueryError("invalid_patch", "unknown evidence source");
}

function validateUpdatePatch(patch: unknown): {
  readonly validated: ValidatedTransactionPatch;
  readonly patchColumns: readonly LockableTransactionColumn[];
} {
  if (!isRecord(patch)) {
    throw new TransactionsQueryError(
      "invalid_patch",
      "transactions query: patch must be an object",
    );
  }
  for (const key of Object.keys(patch)) {
    if (!UPDATABLE_PATCH_KEY_SET.has(key)) {
      throw new TransactionsQueryError(
        "invalid_patch",
        `transactions query: field "${key}" cannot be updated`,
      );
    }
  }

  const validated: ValidatedTransactionPatch = {};
  const patchColumns: LockableTransactionColumn[] = [];

  if (patch.bookedDate !== undefined) {
    validated.bookedDate = assertNullableCalendarDateForPatch(patch.bookedDate, "bookedDate");
    patchColumns.push("booked_date");
  }
  if (patch.authorizedDate !== undefined) {
    validated.authorizedDate = assertNullableCalendarDateForPatch(
      patch.authorizedDate,
      "authorizedDate",
    );
    patchColumns.push("authorized_date");
  }
  if (validated.bookedDate === null && validated.authorizedDate === null) {
    throw new TransactionsQueryError(
      "invalid_patch",
      "transactions query: bookedDate and authorizedDate cannot both be null",
    );
  }

  if (patch.amountMinor !== undefined) {
    validated.amountMinor = minorUnitsFromDriver(minorUnitsToDriver(patch.amountMinor));
    patchColumns.push("amount_minor");
  }

  const fxPresentCount = [
    patch.baseAmountMinor !== undefined,
    patch.baseCurrency !== undefined,
    patch.fxRate !== undefined,
    patch.fxRateDate !== undefined,
  ].filter(Boolean).length;

  if (fxPresentCount > 0 && fxPresentCount < 4) {
    throw new TransactionsQueryError(
      "invalid_patch",
      "transactions query: all four FX snapshot fields (baseAmountMinor, baseCurrency, fxRate, fxRateDate) must be provided together",
    );
  }
  if (fxPresentCount === 4) {
    const allNull =
      patch.baseAmountMinor === null &&
      patch.baseCurrency === null &&
      patch.fxRate === null &&
      patch.fxRateDate === null;
    const anyNull =
      patch.baseAmountMinor === null ||
      patch.baseCurrency === null ||
      patch.fxRate === null ||
      patch.fxRateDate === null;
    if (anyNull && !allNull) {
      throw new TransactionsQueryError(
        "invalid_patch",
        "transactions query: FX snapshot fields must be all null or all set",
      );
    }
    if (allNull) {
      validated.baseAmountMinor = null;
      validated.baseCurrency = null;
      validated.fxRate = null;
      validated.fxRateDate = null;
    } else {
      validated.baseAmountMinor = minorUnitsFromDriver(minorUnitsToDriver(patch.baseAmountMinor));
      if (typeof patch.baseCurrency !== "string" || !CURRENCY_PATTERN.test(patch.baseCurrency)) {
        throw new TransactionsQueryError(
          "invalid_patch",
          "transactions query: baseCurrency must be a 3-letter ISO code",
        );
      }
      const upperBaseCurrency = patch.baseCurrency.toUpperCase();
      if (upperBaseCurrency === "XXX") {
        throw new TransactionsQueryError(
          "invalid_patch",
          "transactions query: baseCurrency cannot be XXX",
        );
      }
      validated.baseCurrency = upperBaseCurrency;
      const validRate = fxRateToDriver(patch.fxRate);
      if (!POSITIVE_DIGIT_PATTERN.test(validRate)) {
        throw new TransactionsQueryError(
          "invalid_patch",
          "transactions query: fxRate must be greater than zero",
        );
      }
      validated.fxRate = validRate;
      validated.fxRateDate = assertNullableCalendarDateForPatch(patch.fxRateDate, "fxRateDate");
    }
    patchColumns.push("base_amount_minor", "base_currency", "fx_rate", "fx_rate_date");
  }

  if (patch.status !== undefined) {
    validated.status = assertTransactionStatus(patch.status);
    patchColumns.push("status");
  }
  if (patch.kind !== undefined) {
    validated.kind = assertTransactionKind(patch.kind);
    patchColumns.push("kind");
  }
  if (patch.flowType !== undefined) {
    validated.flowType = assertFlowTypeValue(patch.flowType, "flowType");
    patchColumns.push("flow_type");
  }
  if (patch.flowTypeOverride !== undefined) {
    validated.flowTypeOverride =
      patch.flowTypeOverride === null
        ? null
        : assertFlowTypeValue(patch.flowTypeOverride, "flowTypeOverride");
    patchColumns.push("flow_type_override");
  }
  if (patch.categoryId !== undefined) {
    validated.categoryId =
      patch.categoryId === null
        ? null
        : assertUuid(patch.categoryId, "invalid_category_id", "categoryId");
    patchColumns.push("category_id");
  }
  if (patch.rawDescription !== undefined) {
    validated.rawDescription = assertNullableStringForPatch(patch.rawDescription, "rawDescription");
    patchColumns.push("raw_description");
  }
  if (patch.displayName !== undefined) {
    validated.displayName = assertNullableStringForPatch(patch.displayName, "displayName");
    patchColumns.push("display_name");
  }
  if (patch.counterpartyName !== undefined) {
    validated.counterpartyName = assertNullableStringForPatch(
      patch.counterpartyName,
      "counterpartyName",
    );
    patchColumns.push("counterparty_name");
  }
  if (patch.reconciledAt !== undefined) {
    validated.reconciledAt = assertNullableTimestampForPatch(patch.reconciledAt, "reconciledAt");
    patchColumns.push("reconciled_at");
  }
  if (patch.removedAt !== undefined) {
    validated.removedAt = assertNullableTimestampForPatch(patch.removedAt, "removedAt");
    patchColumns.push("removed_at");
  }
  if (patch.splitsStale !== undefined) {
    if (typeof patch.splitsStale !== "boolean") {
      throw new TransactionsQueryError(
        "invalid_patch",
        "transactions query: splitsStale must be a boolean",
      );
    }
    validated.splitsStale = patch.splitsStale;
    patchColumns.push("splits_stale");
  }
  if (patch.notes !== undefined) {
    validated.notes = assertNullableStringForPatch(patch.notes, "notes");
    patchColumns.push("notes");
  }

  if (
    patch.merchantId !== undefined ||
    patch.merchantSource !== undefined ||
    patch.merchantConfidence !== undefined
  ) {
    validated.merchantId =
      patch.merchantId === null
        ? null
        : assertUuid(patch.merchantId, "invalid_patch", "merchantId");
    validated.merchantSource = evidenceSource(patch.merchantSource, TRANSACTION_MERCHANT_SOURCES);
    validated.merchantConfidence = confidence(patch.merchantConfidence);
    if (
      validated.merchantSource === null &&
      (validated.merchantId !== null || validated.merchantConfidence !== null)
    ) {
      throw new TransactionsQueryError("invalid_patch", "missing Merchant source");
    }
    patchColumns.push(...MERCHANT_COLUMNS);
  }
  if (
    patch.countryCode !== undefined ||
    patch.countrySource !== undefined ||
    patch.countryConfidence !== undefined
  ) {
    const code = patch.countryCode;
    if (code !== null && (typeof code !== "string" || !/^[A-Z]{2}$/.test(code))) {
      throw new TransactionsQueryError("invalid_patch", "invalid country code");
    }
    validated.countryCode = code;
    validated.countrySource = evidenceSource(patch.countrySource, TRANSACTION_COUNTRY_SOURCES);
    validated.countryConfidence = confidence(patch.countryConfidence);
    if (
      (code === null) !== (validated.countrySource === null) ||
      (code === null && validated.countryConfidence !== null)
    ) {
      throw new TransactionsQueryError("invalid_patch", "incomplete country evidence");
    }
    patchColumns.push(...COUNTRY_COLUMNS);
  }
  if (patchColumns.length === 0) {
    throw new TransactionsQueryError(
      "invalid_patch",
      "transactions query: patch must specify at least one updatable field",
    );
  }

  return { validated, patchColumns };
}

function validateFingerprintForPatch(
  input: Readonly<Record<string, unknown>>,
  patchColumns: readonly LockableTransactionColumn[],
): string | null | undefined {
  const requiresFingerprint =
    patchColumns.includes("amount_minor") || patchColumns.includes("raw_description");
  const supplied = input.fingerprint;

  if (requiresFingerprint) {
    if (supplied === undefined) {
      throw new TransactionsQueryError(
        "missing_fingerprint",
        "transactions query: changing amountMinor or rawDescription requires an explicit fingerprint",
      );
    }
    if (supplied === null) {
      return null;
    }
    if (typeof supplied !== "string" || !SHA256_PATTERN.test(supplied)) {
      throw new TransactionsQueryError(
        "invalid_patch",
        "transactions query: fingerprint must be 64 lowercase hexadecimal characters or null",
      );
    }
    return supplied;
  }

  if (supplied !== undefined) {
    throw new TransactionsQueryError(
      "invalid_patch",
      "transactions query: fingerprint may only be provided when changing amountMinor or rawDescription",
    );
  }
  return undefined;
}

function normaliseDescriptionForFingerprint(description: string | null): string {
  if (description === null) return "";
  return description
    .normalize("NFKC")
    .toLowerCase()
    .replace(FINGERPRINT_WHITESPACE_OR_CONTROL, " ")
    .trim();
}

function assertLockableColumn(value: unknown): LockableTransactionColumn {
  if (typeof value !== "string" || !LOCKABLE_COLUMN_SET.has(value)) {
    throw new TransactionsQueryError(
      "invalid_patch",
      `transactions query: "${String(value)}" is not a lockable transaction column`,
    );
  }
  for (const column of LOCKABLE_TRANSACTION_COLUMNS) {
    if (column === value) return column;
  }
  throw new TransactionsQueryError(
    "invalid_patch",
    `transactions query: "${String(value)}" is not a lockable transaction column`,
  );
}

/** Resolves which patched columns write, which are skipped, and which join `locked_fields` for an actor (I5). */
export function planTransactionUpdateColumns(
  lockedFields: readonly string[],
  patchColumns: readonly LockableTransactionColumn[],
  actor: TransactionUpdateActor,
): TransactionUpdatePlan {
  const validActor = assertActor(actor);
  if (!Array.isArray(lockedFields) || !Array.isArray(patchColumns)) {
    throw new TransactionsQueryError(
      "invalid_patch",
      "transactions query: lockedFields and patchColumns must be arrays",
    );
  }

  const normalizedLocked: string[] = [];
  const lockedSet = new Set<string>();
  for (const field of lockedFields) {
    if (typeof field !== "string") {
      throw new TransactionsQueryError(
        "invalid_patch",
        "transactions query: lockedFields must contain only strings",
      );
    }
    if (!lockedSet.has(field)) {
      lockedSet.add(field);
      normalizedLocked.push(field);
    }
  }

  const dedupedPatch: LockableTransactionColumn[] = [];
  const seenPatch = new Set<string>();
  for (const col of patchColumns) {
    const validColumn = assertLockableColumn(col);
    if (!seenPatch.has(validColumn)) {
      seenPatch.add(validColumn);
      dedupedPatch.push(validColumn);
    }
  }

  switch (validActor) {
    case "user": {
      const addedLockedFields: LockableTransactionColumn[] = [];
      for (const col of dedupedPatch) {
        if (!lockedSet.has(col)) {
          addedLockedFields.push(col);
        }
      }
      return {
        columnsToWrite: dedupedPatch,
        skippedLockedFields: [],
        addedLockedFields,
        nextLockedFields: [...normalizedLocked, ...addedLockedFields],
      };
    }
    case "system": {
      for (const group of LOCK_GROUPS) {
        if (group.some((col) => lockedSet.has(col))) {
          for (const col of group) lockedSet.add(col);
        }
      }
      const columnsToWrite: LockableTransactionColumn[] = [];
      const skippedLockedFields: LockableTransactionColumn[] = [];

      for (const col of dedupedPatch) {
        if (lockedSet.has(col)) {
          skippedLockedFields.push(col);
        } else {
          columnsToWrite.push(col);
        }
      }
      return {
        columnsToWrite,
        skippedLockedFields,
        addedLockedFields: [],
        nextLockedFields: normalizedLocked,
      };
    }
    default: {
      const exhaustive: never = validActor;
      throw new Error(`unexpected transaction update actor: ${String(exhaustive)}`);
    }
  }
}

const MICROSECOND_TIMESTAMP_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}(?::?\d{2})?)$/i;

function parseTimestampToUtcMicros(value: string): bigint | null {
  const match = MICROSECOND_TIMESTAMP_PATTERN.exec(value.trim());
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const fracRaw = match[7] ?? "";
  let fracMicros = 0n;
  if (fracRaw.length > 0 && fracRaw.length <= 6) {
    fracMicros = BigInt(fracRaw.padEnd(6, "0"));
  } else if (fracRaw.length > 6) {
    const scaled = Number(`0.${fracRaw}`) * 1_000_000;
    const floor = Math.floor(scaled);
    const rem = scaled - floor;
    fracMicros = BigInt(rem > 0.5 || (rem === 0.5 && floor % 2 !== 0) ? floor + 1 : floor);
  }
  const tz = match[8] ?? "Z";
  let offsetMinutes = 0;
  if (tz.toUpperCase() !== "Z") {
    const sign = tz.startsWith("-") ? -1 : 1;
    const digits = tz.slice(1).replace(":", "");
    const tzHours = Number(digits.slice(0, 2));
    const tzMins = digits.length >= 4 ? Number(digits.slice(2, 4)) : 0;
    offsetMinutes = sign * (tzHours * 60 + tzMins);
  }
  const probe = new Date(0);
  probe.setUTCFullYear(year, month - 1, day);
  probe.setUTCHours(hour, minute, second, 0);
  const baseMs = probe.getTime();
  if (!Number.isFinite(baseMs)) return null;
  return BigInt(baseMs - offsetMinutes * 60_000) * 1_000n + fracMicros;
}

function sameOptionalTimestamp(a: string | null, b: string | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  const aMicros = parseTimestampToUtcMicros(a);
  const bMicros = parseTimestampToUtcMicros(b);
  return aMicros !== null && bMicros !== null && aMicros === bMicros;
}

function normalizeDecimalForCompare(value: string): string {
  const trimmed = value.trim();
  const [rawInt = "", rawFrac = ""] = trimmed.split(".");
  const intPart = rawInt.replace(/^0+(?=\d)/, "");
  const fracPart = rawFrac.replace(/0+$/, "");
  return fracPart === "" ? intPart : `${intPart}.${fracPart}`;
}

function sameOptionalDecimal(a: string | null, b: string | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return normalizeDecimalForCompare(a) === normalizeDecimalForCompare(b);
}

function requireValidatedField<T>(value: T | undefined, column: LockableTransactionColumn): T {
  if (value === undefined) {
    throw new Error(`transactions query: missing validated patch value for column "${column}"`);
  }
  return value;
}

function isColumnValueEqual(
  row: TransactionRow,
  column: LockableTransactionColumn,
  validated: ValidatedTransactionPatch,
): boolean {
  switch (column) {
    case "booked_date":
      return row.bookedDate === requireValidatedField(validated.bookedDate, column);
    case "authorized_date":
      return row.authorizedDate === requireValidatedField(validated.authorizedDate, column);
    case "amount_minor":
      return row.amountMinor === requireValidatedField(validated.amountMinor, column);
    case "base_amount_minor":
      return row.baseAmountMinor === requireValidatedField(validated.baseAmountMinor, column);
    case "base_currency":
      return row.baseCurrency === requireValidatedField(validated.baseCurrency, column);
    case "fx_rate":
      return sameOptionalDecimal(row.fxRate, requireValidatedField(validated.fxRate, column));
    case "fx_rate_date":
      return row.fxRateDate === requireValidatedField(validated.fxRateDate, column);
    case "status":
      return row.status === requireValidatedField(validated.status, column);
    case "kind":
      return row.kind === requireValidatedField(validated.kind, column);
    case "flow_type":
      return row.flowType === requireValidatedField(validated.flowType, column);
    case "flow_type_override":
      return row.flowTypeOverride === requireValidatedField(validated.flowTypeOverride, column);
    case "merchant_id":
      return row.merchantId === requireValidatedField(validated.merchantId, column);
    case "merchant_source":
      return row.merchantSource === requireValidatedField(validated.merchantSource, column);
    case "merchant_confidence":
      return row.merchantConfidence === requireValidatedField(validated.merchantConfidence, column);
    case "country_code":
      return row.countryCode === requireValidatedField(validated.countryCode, column);
    case "country_source":
      return row.countrySource === requireValidatedField(validated.countrySource, column);
    case "country_confidence":
      return row.countryConfidence === requireValidatedField(validated.countryConfidence, column);
    case "category_id":
      return row.categoryId === requireValidatedField(validated.categoryId, column);
    case "raw_description":
      return row.rawDescription === requireValidatedField(validated.rawDescription, column);
    case "display_name":
      return row.displayName === requireValidatedField(validated.displayName, column);
    case "counterparty_name":
      return row.counterpartyName === requireValidatedField(validated.counterpartyName, column);
    case "reconciled_at":
      return sameOptionalTimestamp(
        row.reconciledAt,
        requireValidatedField(validated.reconciledAt, column),
      );
    case "removed_at":
      return sameOptionalTimestamp(
        row.removedAt,
        requireValidatedField(validated.removedAt, column),
      );
    case "splits_stale":
      return row.splitsStale === requireValidatedField(validated.splitsStale, column);
    case "notes":
      return row.notes === requireValidatedField(validated.notes, column);
    default: {
      const exhaustive: never = column;
      throw new Error(`unexpected lockable transaction column: ${String(exhaustive)}`);
    }
  }
}

function buildRowUpdateValues(
  row: TransactionRow,
  validated: ValidatedTransactionPatch,
  plan: TransactionUpdatePlan,
  fingerprint: string | null | undefined,
): {
  readonly values: Partial<typeof transactions.$inferInsert>;
  readonly changedColumns: readonly LockableTransactionColumn[];
  readonly wroteFingerprint: boolean;
} {
  const values: Partial<typeof transactions.$inferInsert> = {};
  const changedColumns: LockableTransactionColumn[] = [];
  let touchesFingerprintInput = false;

  for (const column of plan.columnsToWrite) {
    if (column === "amount_minor" || column === "raw_description") {
      touchesFingerprintInput = true;
    }
    if (isColumnValueEqual(row, column, validated)) {
      continue;
    }
    changedColumns.push(column);
    switch (column) {
      case "booked_date":
        values.bookedDate = requireValidatedField(validated.bookedDate, column);
        break;
      case "authorized_date":
        values.authorizedDate = requireValidatedField(validated.authorizedDate, column);
        break;
      case "amount_minor":
        values.amountMinor = requireValidatedField(validated.amountMinor, column);
        break;
      case "base_amount_minor":
        values.baseAmountMinor = requireValidatedField(validated.baseAmountMinor, column);
        break;
      case "base_currency":
        values.baseCurrency = requireValidatedField(validated.baseCurrency, column);
        break;
      case "fx_rate":
        values.fxRate = requireValidatedField(validated.fxRate, column);
        break;
      case "fx_rate_date":
        values.fxRateDate = requireValidatedField(validated.fxRateDate, column);
        break;
      case "status":
        values.status = requireValidatedField(validated.status, column);
        break;
      case "kind":
        values.kind = requireValidatedField(validated.kind, column);
        break;
      case "flow_type":
        values.flowType = requireValidatedField(validated.flowType, column);
        break;
      case "flow_type_override":
        values.flowTypeOverride = requireValidatedField(validated.flowTypeOverride, column);
        break;
      case "merchant_id":
        values.merchantId = requireValidatedField(validated.merchantId, column);
        break;
      case "merchant_source":
        values.merchantSource = requireValidatedField(validated.merchantSource, column);
        break;
      case "merchant_confidence":
        values.merchantConfidence = requireValidatedField(validated.merchantConfidence, column);
        break;
      case "country_code":
        values.countryCode = requireValidatedField(validated.countryCode, column);
        break;
      case "country_source":
        values.countrySource = requireValidatedField(validated.countrySource, column);
        break;
      case "country_confidence":
        values.countryConfidence = requireValidatedField(validated.countryConfidence, column);
        break;
      case "category_id":
        values.categoryId = requireValidatedField(validated.categoryId, column);
        break;
      case "raw_description":
        values.rawDescription = requireValidatedField(validated.rawDescription, column);
        break;
      case "display_name":
        values.displayName = requireValidatedField(validated.displayName, column);
        break;
      case "counterparty_name":
        values.counterpartyName = requireValidatedField(validated.counterpartyName, column);
        break;
      case "reconciled_at":
        values.reconciledAt = requireValidatedField(validated.reconciledAt, column);
        break;
      case "removed_at":
        values.removedAt = requireValidatedField(validated.removedAt, column);
        break;
      case "splits_stale":
        values.splitsStale = requireValidatedField(validated.splitsStale, column);
        break;
      case "notes":
        values.notes = requireValidatedField(validated.notes, column);
        break;
      default: {
        const exhaustive: never = column;
        throw new Error(`unexpected lockable transaction column: ${String(exhaustive)}`);
      }
    }
  }

  let wroteFingerprint = false;
  if (touchesFingerprintInput && fingerprint !== undefined && fingerprint !== row.fingerprint) {
    values.fingerprint = fingerprint;
    wroteFingerprint = true;
  }
  if (plan.addedLockedFields.length > 0) {
    values.lockedFields = [...plan.nextLockedFields];
  }

  return { values, changedColumns, wroteFingerprint };
}

function readLockableColumnValue(
  row: TransactionRow,
  column: LockableTransactionColumn,
): JsonValue {
  switch (column) {
    case "booked_date":
      return row.bookedDate;
    case "authorized_date":
      return row.authorizedDate;
    case "amount_minor":
      return row.amountMinor;
    case "base_amount_minor":
      return row.baseAmountMinor;
    case "base_currency":
      return row.baseCurrency;
    case "fx_rate":
      return row.fxRate;
    case "fx_rate_date":
      return row.fxRateDate;
    case "status":
      return row.status;
    case "kind":
      return row.kind;
    case "flow_type":
      return row.flowType;
    case "flow_type_override":
      return row.flowTypeOverride;
    case "merchant_id":
      return row.merchantId;
    case "merchant_source":
      return row.merchantSource;
    case "merchant_confidence":
      return row.merchantConfidence;
    case "country_code":
      return row.countryCode;
    case "country_source":
      return row.countrySource;
    case "country_confidence":
      return row.countryConfidence;
    case "category_id":
      return row.categoryId;
    case "raw_description":
      return row.rawDescription;
    case "display_name":
      return row.displayName;
    case "counterparty_name":
      return row.counterpartyName;
    case "reconciled_at":
      return row.reconciledAt;
    case "removed_at":
      return row.removedAt;
    case "splits_stale":
      return row.splitsStale;
    case "notes":
      return row.notes;
    default: {
      const exhaustive: never = column;
      throw new Error(`unexpected lockable transaction column: ${String(exhaustive)}`);
    }
  }
}

function buildRowUpdateEvent(
  before: TransactionRow,
  after: TransactionRow,
  changedColumns: readonly LockableTransactionColumn[],
  plan: TransactionUpdatePlan,
  wroteFingerprint: boolean,
): DomainEvent {
  const diff: TransactionDiffEntry[] = [];
  const undoBefore: Record<string, JsonValue> = {};
  const undoAfter: Record<string, JsonValue> = {};

  for (const column of changedColumns) {
    const oldValue = readLockableColumnValue(before, column);
    const newValue = readLockableColumnValue(after, column);
    diff.push({ field: column, old: oldValue, new: newValue });
    undoBefore[column] = oldValue;
    undoAfter[column] = newValue;
  }

  if (wroteFingerprint) {
    diff.push({ field: "fingerprint", old: before.fingerprint, new: after.fingerprint });
    undoBefore.fingerprint = before.fingerprint;
    undoAfter.fingerprint = after.fingerprint;
  }

  if (plan.addedLockedFields.length > 0) {
    diff.push({
      field: "locked_fields",
      old: [...before.lockedFields],
      new: [...after.lockedFields],
    });
    undoBefore.locked_fields = [...before.lockedFields];
    undoAfter.locked_fields = [...after.lockedFields];
  }

  const [firstDiff, ...restDiff] = diff;
  if (firstDiff === undefined) {
    throw new Error(`transactions query: expected at least one changed column for ${after.id}`);
  }

  const changedEvidence = [...MERCHANT_COLUMNS, ...COUNTRY_COLUMNS].some((field) =>
    changedColumns.includes(field),
  );
  return buildTransactionUpdatedEvent({
    transactionId: after.id,
    diff: [firstDiff, ...restDiff],
    lockedFields: after.lockedFields,
    undo: changedEvidence
      ? null
      : {
          transactionId: after.id,
          columns: { before: undoBefore, after: undoAfter },
        },
  });
}

async function updateTransactionsWhere(
  db: Db,
  spaceId: string,
  input: UpdateTransactionsInput,
  rowScope: readonly SQL[],
): Promise<UpdateTransactionsResult> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  if (!isRecord(input)) {
    throw new TransactionsQueryError(
      "invalid_input",
      "transactions query: update input must be an object",
    );
  }
  const uniqueIds = normalizeUniqueTransactionIds(input.ids);
  const validActor = assertActor(input.actor);
  const { validated, patchColumns } = validateUpdatePatch(input.patch);
  const validFingerprint = validateFingerprintForPatch(input, patchColumns);

  return db.transaction(async (tx) => {
    const lockedRows = await tx
      .select()
      .from(transactions)
      .where(
        combineAnd([
          eq(transactions.spaceId, validSpaceId),
          inArray(transactions.id, [...uniqueIds]),
          ...rowScope,
        ]),
      )
      .orderBy(asc(transactions.id))
      .for("update");

    const rowById = new Map(lockedRows.map((row) => [row.id, row]));
    const [firstMissing, ...restMissing] = uniqueIds.filter((id) => !rowById.has(id));
    if (firstMissing !== undefined) {
      return { ok: false, items: [], missingIds: [firstMissing, ...restMissing], events: [] };
    }

    if (validated.categoryId !== undefined && validated.categoryId !== null) {
      const [category] = await tx
        .select({ id: categories.id })
        .from(categories)
        .where(
          combineAnd([
            eq(categories.id, validated.categoryId),
            sql`(${or(isNull(categories.spaceId), eq(categories.spaceId, validSpaceId))})`,
          ]),
        )
        .limit(1);
      if (category === undefined) {
        throw new TransactionsQueryError(
          "invalid_category_id",
          "transactions query: categoryId must reference a global Category or one of this Space",
        );
      }
    }

    const rowPlans: Array<{
      readonly row: TransactionRow;
      readonly plan: TransactionUpdatePlan;
    }> = [];
    const patchesAmount = patchColumns.includes("amount_minor");
    const patchesDescription = patchColumns.includes("raw_description");
    let firstFingerprintTuple: string | null = null;

    for (const id of uniqueIds) {
      const row = rowById.get(id);
      if (row === undefined) {
        throw new Error("transactions query: expected locked transaction row");
      }
      const plan = planTransactionUpdateColumns(row.lockedFields, patchColumns, validActor);
      const writesBooked = plan.columnsToWrite.includes("booked_date");
      const writesAuthorized = plan.columnsToWrite.includes("authorized_date");
      const nextBooked = writesBooked ? (validated.bookedDate ?? null) : row.bookedDate;
      const nextAuthorized = writesAuthorized
        ? (validated.authorizedDate ?? null)
        : row.authorizedDate;
      if (nextBooked === null && nextAuthorized === null) {
        throw new TransactionsQueryError(
          "invalid_patch",
          "transactions query: at least one of bookedDate or authorizedDate must remain set",
        );
      }

      const writesAmount = plan.columnsToWrite.includes("amount_minor");
      const writesDescription = plan.columnsToWrite.includes("raw_description");
      if (writesAmount || writesDescription) {
        if (patchesAmount && patchesDescription && (!writesAmount || !writesDescription)) {
          throw new TransactionsQueryError(
            "invalid_patch",
            "transactions query: cannot apply a scalar fingerprint when locked_fields skips only one of amountMinor or rawDescription",
          );
        }
        const nextAmountMinor =
          writesAmount && validated.amountMinor !== undefined
            ? validated.amountMinor
            : row.amountMinor;
        const nextRawDescription = writesDescription
          ? (validated.rawDescription ?? null)
          : row.rawDescription;
        const normalisedDescription = normaliseDescriptionForFingerprint(nextRawDescription);
        const hasFingerprint = normalisedDescription !== "" && nextAmountMinor !== null;
        if (!hasFingerprint && validFingerprint !== null) {
          throw new TransactionsQueryError(
            "invalid_patch",
            "transactions query: fingerprint must be null when normalised rawDescription is empty or amountMinor is null",
          );
        }
        if (hasFingerprint && validFingerprint === null) {
          throw new TransactionsQueryError(
            "invalid_patch",
            "transactions query: fingerprint must be a 64-character hex SHA-256 when normalised rawDescription is non-empty and amountMinor is known",
          );
        }
        const tupleKey = `${row.accountId}\u001f${nextAmountMinor}\u001f${row.currency}\u001f${normalisedDescription === "" ? "0" : `1:${normalisedDescription}`}`;
        if (firstFingerprintTuple === null) {
          firstFingerprintTuple = tupleKey;
        } else if (tupleKey !== firstFingerprintTuple) {
          throw new TransactionsQueryError(
            "invalid_patch",
            "transactions query: scalar fingerprint cannot apply to multiple rows with differing account, amount, currency, or description",
          );
        }
      }

      rowPlans.push({ row, plan });
    }

    const items: UpdatedTransactionItem[] = [];
    const events: DomainEvent[] = [];
    for (const { row, plan } of rowPlans) {
      if (plan.columnsToWrite.length === 0) {
        items.push({
          transaction: row,
          updatedFields: [],
          skippedLockedFields: plan.skippedLockedFields,
          addedLockedFields: [],
        });
        continue;
      }

      const { values, changedColumns, wroteFingerprint } = buildRowUpdateValues(
        row,
        validated,
        plan,
        validFingerprint,
      );
      if (changedColumns.length === 0 && !wroteFingerprint && plan.addedLockedFields.length === 0) {
        items.push({
          transaction: row,
          updatedFields: [],
          skippedLockedFields: plan.skippedLockedFields,
          addedLockedFields: [],
        });
        continue;
      }

      const [updated] = await tx
        .update(transactions)
        .set(values)
        .where(combineAnd([eq(transactions.spaceId, validSpaceId), eq(transactions.id, row.id)]))
        .returning();
      if (updated === undefined) {
        throw new Error("transactions query: expected updated transaction row");
      }
      items.push({
        transaction: updated,
        updatedFields: changedColumns,
        skippedLockedFields: plan.skippedLockedFields,
        addedLockedFields: plan.addedLockedFields,
      });
      events.push(buildRowUpdateEvent(row, updated, changedColumns, plan, wroteFingerprint));
    }

    const [firstItem, ...restItems] = items;
    if (firstItem === undefined) {
      throw new Error("transactions query: expected at least one updated transaction item");
    }
    return { ok: true, items: [firstItem, ...restItems], missingIds: [], events };
  });
}

/** Updates named columns on visible Transactions of a Space, appending User-edited columns to `locked_fields`, honouring existing locks and fingerprint coupling, and returning reversible `transaction.updated` events only for rows that change (ADR 0014 D3, D7; I5). */
export async function updateTransactions(
  db: Db,
  spaceId: string,
  input: UpdateTransactionsInput,
): Promise<UpdateTransactionsResult> {
  return updateTransactionsWhere(db, spaceId, input, [visibleTransactionsWhere()]);
}

/** Writes, as `system`, the four FX snapshot columns of one Transaction, hidden or not, under the locks and with the events of `updateTransactions` (ADR 0003 D4; I5, I10). */
export async function updateTransactionSnapshot(
  db: Db,
  spaceId: string,
  id: string,
  snapshot: TransactionFxSnapshotValues,
): Promise<UpdateTransactionsResult> {
  const patch: TransactionFxSnapshotValues =
    snapshot.baseAmountMinor === null
      ? { baseAmountMinor: null, baseCurrency: null, fxRate: null, fxRateDate: null }
      : {
          baseAmountMinor: snapshot.baseAmountMinor,
          baseCurrency: snapshot.baseCurrency,
          fxRate: snapshot.fxRate,
          fxRateDate: snapshot.fxRateDate,
        };
  return updateTransactionsWhere(db, spaceId, { ids: [id], actor: "system", patch }, []);
}

export type LockedVisibleTransactionsResult =
  | {
      readonly ok: true;
      readonly rows: readonly [TransactionRow, ...TransactionRow[]];
      readonly missingIds: readonly [];
    }
  | {
      readonly ok: false;
      readonly rows: readonly [];
      readonly missingIds: readonly [string, ...string[]];
    };

/** Locks visible Transactions of a Space in ascending id order (`FOR UPDATE`) and returns them in the deduplicated input order. */
export async function lockVisibleTransactionsByIds(
  db: Db,
  spaceId: string,
  ids: readonly [string, ...string[]],
): Promise<LockedVisibleTransactionsResult> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const uniqueIds = normalizeUniqueTransactionIds(ids);

  const lockedRows = await db
    .select()
    .from(transactions)
    .where(
      combineAnd([
        eq(transactions.spaceId, validSpaceId),
        inArray(transactions.id, [...uniqueIds]),
        visibleTransactionsWhere(),
      ]),
    )
    .orderBy(asc(transactions.id))
    .for("update");

  const rowById = new Map(lockedRows.map((row) => [row.id, row]));
  const [firstMissing, ...restMissing] = uniqueIds.filter((id) => !rowById.has(id));
  if (firstMissing !== undefined) {
    return { ok: false, rows: [], missingIds: [firstMissing, ...restMissing] };
  }

  const ordered: TransactionRow[] = [];
  for (const id of uniqueIds) {
    const row = rowById.get(id);
    if (row === undefined) {
      throw new Error("transactions query: expected locked transaction row");
    }
    ordered.push(row);
  }
  const [firstRow, ...restRows] = ordered;
  if (firstRow === undefined) {
    throw new Error("transactions query: expected at least one locked transaction row");
  }
  return { ok: true, rows: [firstRow, ...restRows], missingIds: [] };
}

/** Reports whether a Transaction may be soft-removed under G20's interim default: manual or imported, with no Provider id and not synthetic. */
export function isRemovableTransaction(
  row: Pick<
    TransactionRow,
    "manual" | "importBatchId" | "providerTxnId" | "synthetic" | "transferId"
  >,
): boolean {
  return (
    row.transferId === null &&
    (row.manual || row.importBatchId !== null) &&
    row.providerTxnId === null &&
    !row.synthetic
  );
}

export type RemoveTransactionsInput = {
  readonly ids: readonly [string, ...string[]];
  readonly removedAt?: string;
};

export type RemoveTransactionsResult =
  | {
      readonly ok: true;
      readonly items: readonly [UpdatedTransactionItem, ...UpdatedTransactionItem[]];
      readonly missingIds: readonly [];
      readonly notRemovableIds: readonly [];
      readonly events: readonly DomainEvent[];
    }
  | {
      readonly ok: false;
      readonly reason: "missing";
      readonly items: readonly [];
      readonly missingIds: readonly [string, ...string[]];
      readonly notRemovableIds: readonly [];
      readonly events: readonly [];
    }
  | {
      readonly ok: false;
      readonly reason: "not_removable";
      readonly items: readonly [];
      readonly missingIds: readonly [];
      readonly notRemovableIds: readonly [string, ...string[]];
      readonly events: readonly [];
    };

/** Marks removable Transactions with `removed_at` through `updateTransactions` as a User edit, all or nothing (ADR 0014 D7; G20 interim default). */
export async function removeTransactions(
  db: Db,
  spaceId: string,
  input: RemoveTransactionsInput,
): Promise<RemoveTransactionsResult> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  if (!isRecord(input)) {
    throw new TransactionsQueryError(
      "invalid_input",
      "transactions query: remove input must be an object",
    );
  }
  const uniqueIds = normalizeUniqueTransactionIds(input.ids);
  const [firstId, ...restIds] = uniqueIds;
  if (firstId === undefined) {
    throw new TransactionsQueryError(
      "invalid_ids",
      "transactions query: ids must be a non-empty array of UUIDs",
    );
  }
  const removedAt =
    input.removedAt === undefined
      ? new Date().toISOString()
      : assertNullableTimestampForPatch(input.removedAt, "removedAt");
  if (removedAt === null) {
    throw new TransactionsQueryError(
      "invalid_patch",
      "transactions query: removedAt must be a valid timestamp with timezone",
    );
  }

  return db.transaction(async (tx) => {
    const locked = await lockVisibleTransactionsByIds(tx, validSpaceId, [firstId, ...restIds]);
    if (!locked.ok) {
      return {
        ok: false,
        reason: "missing",
        items: [],
        missingIds: locked.missingIds,
        notRemovableIds: [],
        events: [],
      };
    }

    const notRemovable = locked.rows
      .filter((row) => !isRemovableTransaction(row))
      .map((row) => row.id);
    const [firstNotRemovable, ...restNotRemovable] = notRemovable;
    if (firstNotRemovable !== undefined) {
      return {
        ok: false,
        reason: "not_removable",
        items: [],
        missingIds: [],
        notRemovableIds: [firstNotRemovable, ...restNotRemovable],
        events: [],
      };
    }

    const updated = await updateTransactions(tx, validSpaceId, {
      ids: [firstId, ...restIds],
      patch: { removedAt },
      actor: "user",
    });
    if (!updated.ok) {
      return {
        ok: false,
        reason: "missing",
        items: [],
        missingIds: updated.missingIds,
        notRemovableIds: [],
        events: [],
      };
    }

    return {
      ok: true,
      items: updated.items,
      missingIds: [],
      notRemovableIds: [],
      events: updated.events,
    };
  });
}

type RestoreValues = Partial<
  Pick<
    TransactionRow,
    | "categoryId"
    | "flowType"
    | "flowTypeOverride"
    | "merchantId"
    | "merchantSource"
    | "merchantConfidence"
    | "countryCode"
    | "countrySource"
    | "countryConfidence"
    | "displayName"
    | "notes"
    | "status"
    | "removedAt"
    | "splitsStale"
  >
> &
  Pick<TransactionRow, "lockedFields">;

function restorePredicate(spaceId: string, id: string, expected: RestoreValues) {
  const checks: [SQL, ...SQL[]] = [
    eq(transactions.spaceId, spaceId),
    eq(transactions.id, id),
    isNull(transactions.mergedIntoId),
    isNull(transactions.supersededById),
    eq(transactions.lockedFields, expected.lockedFields),
  ];
  if (expected.removedAt === undefined) checks.push(isNull(transactions.removedAt));
  for (const key of [
    "merchantId",
    "merchantSource",
    "merchantConfidence",
    "countryCode",
    "countrySource",
    "countryConfidence",
    "displayName",
    "notes",
    "categoryId",
    "flowType",
    "flowTypeOverride",
    "status",
    "removedAt",
    "splitsStale",
  ] as const) {
    const value = expected[key];
    if (value !== undefined) checks.push(sql`${transactions[key]} is not distinct from ${value}`);
  }
  return combineAnd(checks);
}

export async function lockTransactionForRestore(
  db: Db,
  spaceId: string,
  id: string,
  expected: RestoreValues,
) {
  const [row] = await db
    .select()
    .from(transactions)
    .where(restorePredicate(spaceId, id, expected))
    .for("update");
  return row;
}

export async function restoreTransaction(
  db: Db,
  spaceId: string,
  id: string,
  expected: RestoreValues,
  before: RestoreValues,
) {
  const [row] = await db
    .update(transactions)
    .set(before)
    .where(restorePredicate(spaceId, id, expected))
    .returning();
  return row;
}

export const ENRICHMENT_FIELDS = {
  displayName: transactions.displayName,
  id: transactions.id,
  importBatchId: transactions.importBatchId,
  rawDescription: transactions.rawDescription,
  counterpartyName: transactions.counterpartyName,
  amountMinor: transactions.amountMinor,
  providerMerchantId: transactions.providerMerchantId,
  providerCategory: transactions.providerCategory,
  providerMode: transactions.providerMode,
  mcc: transactions.mcc,
  kind: transactions.kind,
  merchantId: transactions.merchantId,
  merchantSource: transactions.merchantSource,
  merchantConfidence: transactions.merchantConfidence,
  categoryId: transactions.categoryId,
  flowType: transactions.flowType,
  flowTypeOverride: transactions.flowTypeOverride,
  countryCode: transactions.countryCode,
  countrySource: transactions.countrySource,
  countryConfidence: transactions.countryConfidence,
  lockedFields: transactions.lockedFields,
};

export type EnrichmentRow = Pick<TransactionRow, keyof typeof ENRICHMENT_FIELDS>;

export interface MerchantProposal {
  readonly expected: EnrichmentRow;
  readonly patch: Readonly<
    EvidencePatch & Pick<UpdateTransactionCommonPatch, "displayName" | "categoryId">
  >;
  readonly flowFor: (categoryId: string | null) => FlowType;
}

function sameInputs(row: TransactionRow, expected: EnrichmentRow) {
  for (const key of Object.keys(ENRICHMENT_FIELDS)) {
    if (key === "lockedFields") continue;
    if (Reflect.get(row, key) !== Reflect.get(expected, key)) return false;
  }
  return MERCHANT_COLUMNS.every(
    (col) => row.lockedFields.includes(col) === expected.lockedFields.includes(col),
  );
}

export async function applyMerchantProposals(
  db: Db,
  spaceId: string,
  proposals: readonly MerchantProposal[],
) {
  const byId = new Map(proposals.map((proposal) => [proposal.expected.id, proposal]));
  const [first, ...rest] = byId.keys();
  if (!first || byId.size !== proposals.length)
    throw new TransactionsQueryError("invalid_ids", "expected distinct Transaction IDs");
  return db.transaction(async (tx) => {
    const locked = await lockVisibleTransactionsByIds(tx, spaceId, [first, ...rest]);
    const changed: EnrichmentRow[] = [];
    const skippedLockedFields = new Map<string, readonly LockableTransactionColumn[]>();
    const events: DomainEvent[] = [];
    const staleIds: string[] = [];
    const batch = { staleIds, changed, skippedLockedFields, events };
    if (!locked.ok) return { ok: false as const, missingIds: locked.missingIds, ...batch };
    const ready: { row: TransactionRow; proposal: MerchantProposal }[] = [];
    for (const row of locked.rows) {
      const proposal = byId.get(row.id);
      if (!proposal) throw new TransactionsQueryError("invalid_ids", "missing proposal");
      if (
        proposal.expected.merchantSource === null &&
        proposal.patch.merchantSource !== undefined &&
        row.merchantSource !== null
      )
        continue;
      if (!sameInputs(row, proposal.expected)) staleIds.push(row.id);
      else ready.push({ row, proposal });
    }
    const outcome = { ok: true as const, missingIds: locked.missingIds, ...batch };
    if (staleIds.length) return outcome;
    for (const { row, proposal } of ready) {
      const { patch, flowFor } = proposal;
      const category =
        row.lockedFields.includes("category_id") || patch.categoryId === undefined
          ? row.categoryId
          : patch.categoryId;
      const result = await updateTransactions(tx, spaceId, {
        ids: [row.id],
        actor: "system",
        patch: {
          ...patch,
          flowType: row.flowTypeOverride === null ? flowFor(category) : row.flowType,
        },
      });
      if (!result.ok) throw new Error("locked Transaction disappeared");
      const item = result.items[0];
      if (item.skippedLockedFields.length)
        skippedLockedFields.set(row.id, item.skippedLockedFields);
      if (item.updatedFields.length) {
        changed.push(item.transaction);
        for (const event of result.events) events.push({ ...event, undo: null });
      }
    }
    return outcome;
  });
}

export async function ruleTransactionRows(
  db: Db,
  spaceId: string,
  selection: { effectiveFrom: string } | { ids: readonly string[] },
) {
  const candidates = await db
    .select()
    .from(transactions)
    .where(
      combineAnd([
        eq(transactions.spaceId, spaceId),
        visibleTransactionsWhere(),
        "ids" in selection
          ? inArray(transactions.id, selection.ids)
          : gte(transactions.effectiveDate, selection.effectiveFrom),
      ]),
    )
    .orderBy(asc(transactions.id));
  const selected = candidates.map((row) => row.id);
  if (!selected.length) return [];
  const linked = await db
    .select()
    .from(transactionTags)
    .where(
      combineAnd([
        eq(transactionTags.spaceId, spaceId),
        inArray(transactionTags.transactionId, selected),
      ]),
    )
    .orderBy(asc(transactionTags.tagId));
  const parts = await db
    .select()
    .from(transactionSplits)
    .where(
      combineAnd([
        eq(transactionSplits.spaceId, spaceId),
        inArray(transactionSplits.transactionId, selected),
      ]),
    )
    .orderBy(asc(transactionSplits.id));
  const tagsById = new Map<string, typeof linked>();
  for (const link of linked)
    tagsById.set(link.transactionId, [...(tagsById.get(link.transactionId) ?? []), link]);
  const partsById = new Map<string, typeof parts>();
  for (const part of parts)
    partsById.set(part.transactionId, [...(partsById.get(part.transactionId) ?? []), part]);
  return candidates.map((row) => ({
    ...row,
    tagIds: tagsById.get(row.id)?.map((link) => link.tagId) ?? [],
    splits: partsById.get(row.id) ?? [],
  }));
}
