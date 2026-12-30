import { isDeepStrictEqual } from "node:util";

import {
  type AccountRow,
  getAccountById,
  listAccounts,
  lockAccount,
} from "@sumdoor/db/queries/accounts";
import type { Db } from "@sumdoor/db/queries/db";
import { joinTransactionUpdatedEvents } from "@sumdoor/db/queries/events";
import { holdSpaceBaseCurrency } from "@sumdoor/db/queries/space_base_currency";
import {
  listSplitsByTransaction,
  replaceTransactionSplits,
  SplitsQueryError,
} from "@sumdoor/db/queries/splits";
import {
  addTransactionTags,
  findOrCreateTagByName,
  findTagsByNames,
  listTagsForTransaction,
  removeTransactionTags,
  setTransactionTags,
  TAGS_LIST_MAX_LIMIT,
  uniqueTagNamesToAdd,
} from "@sumdoor/db/queries/tags";
import {
  getTransactionById,
  getTransactionSpaceId,
  insertTransactions,
  isRemovableTransaction,
  listTransactions,
  lockTransactionForRestore,
  lockVisibleTransactionsByIds,
  removeTransactions,
  restoreTransaction,
  searchTransactions,
  splitCounts,
  type TransactionDetail,
  type TransactionFilters,
  type TransactionRow,
  TRANSACTIONS_LIST_MAX_LIMIT,
  TransactionsQueryError,
  updateTransactions,
} from "@sumdoor/db/queries/transactions";
import {
  ATTACHMENT_KINDS,
  CATEGORY_COLOURS,
  FLOW_TYPES,
  TRANSACTION_KINDS,
  TRANSACTION_STATUSES,
} from "@sumdoor/db/vocabularies";
import { createServerTranslator, SOURCE_LOCALE } from "@sumdoor/i18n";
import { fingerprint } from "@sumdoor/ledger/fingerprint";
import { MoneyError } from "@sumdoor/ledger/money";
import type { Read } from "@sumdoor/permissions/read";
import { z } from "zod";

import { databaseRefusalOf } from "../../api/sqlstate";
import type { DomainEvent } from "../emission";
import {
  categoriesByIds,
  LOGO,
  matchingPrivateNames,
  type MerchantView,
  merchantViews,
  type ResolvedCategory,
} from "../enrichment/read-contracts";
import { CREATION_DIGEST, creationDigest } from "../notifications/events";
import { hasRowActivity } from "../notifications/read-contracts";
import { confirmedMembership } from "../recurring/read-contracts";
import {
  LEDGER_DATE,
  LEDGER_NAME,
  MONEY,
  type Refused,
  refused,
  UNDO_STALE,
  withNullUndo,
} from "./accounts";
import { snapshotBase, storedSnapshot } from "./fx";
import {
  lockPurchaseCredits,
  purchasesFor,
  type RefundLocks,
  withRefundRefusal,
} from "./refund-history";
import {
  classifyTransactions,
  derivedFlow,
  initialClassification,
  refreshPurchaseCredits,
} from "./refunds";
import { triggerSnapshot, type WriteHooks } from "./snapshot-trigger";
import { prepareAttachmentRemoval } from "./transaction-attachments";
import { TRANSFER_DETAIL, transferDetail } from "./transfer-reads";

const ABSENT_AMOUNT = z.enum(["needs_review", "missing_rate", "no_original_amount"]);

const FIGURE = z.discriminatedUnion("state", [
  z.object({ state: z.literal("ready"), data: MONEY }),
  z.object({ state: z.literal("not_available"), reason: ABSENT_AMOUNT }),
]) satisfies z.ZodType<Read<z.output<typeof MONEY>>>;

type Figure = z.output<typeof FIGURE>;

export const TRANSACTION = z.object({
  id: z.guid(),
  accountId: z.guid(),
  accountName: z.string(),
  splitCount: z.int().nonnegative(),
  effectiveDate: z.iso.date(),
  bookedDate: z.iso.date().nullable(),
  authorizedDate: z.iso.date().nullable(),
  status: z.enum(TRANSACTION_STATUSES),
  kind: z.enum(TRANSACTION_KINDS),
  flowType: z.enum(FLOW_TYPES),
  lockedFields: z.array(z.string()),
  category: z
    .object({
      id: z.guid(),
      name: z.string(),
      icon: z.string().nullable(),
      colour: z.enum(CATEGORY_COLOURS),
    })
    .nullable(),
  merchantId: z.guid().nullable(),
  logo: LOGO.nullable(),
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
  transferId: z.guid().nullable(),
});

type Transaction = z.output<typeof TRANSACTION>;

export const TRANSACTION_DETAIL = TRANSACTION.extend({
  transfer: TRANSFER_DETAIL.nullable(),
  flowTypeOverride: z.enum(FLOW_TYPES).nullable(),
  notes: z.string().nullable(),
  splitsStale: z.boolean(),
  splits: z.array(
    MONEY.extend({
      id: z.guid(),
      categoryId: z.guid().nullable(),
      flowType: z.enum(FLOW_TYPES).nullable(),
      note: z.string().nullable(),
    }),
  ),
  tags: z.array(z.object({ id: z.guid(), name: z.string() })),
  attachments: z.array(
    z.object({
      id: z.guid(),
      name: z.string(),
      path: z.string(),
      kind: z.enum(ATTACHMENT_KINDS),
      inboxItemId: z.guid().nullable(),
    }),
  ),
});

export const TRANSACTIONS_GET = z.strictObject({ id: z.guid() });
const NOTE = z.string().refine((text) => !text.includes("\u0000") && !/\p{Cs}/u.test(text), {
  error: "notes must be valid text",
});
const EDITS = z.strictObject({
  categoryId: z.guid().nullable().optional(),
  flowTypeOverride: z.enum(FLOW_TYPES).nullable().optional(),
  tags: z.array(LEDGER_NAME).max(TAGS_LIST_MAX_LIMIT).optional(),
  notes: NOTE.nullable().optional(),
});
export const TRANSACTIONS_UPDATE = TRANSACTIONS_GET.extend(EDITS.shape).refine(
  (input) => EDITS.keyof().options.some((field) => input[field] !== undefined),
  { error: "name at least one of categoryId, flowTypeOverride, tags, notes" },
);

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
  categoryId: anyOf(z.guid()),
  tagId: anyOf(z.guid()),
  importBatchId: z.guid().optional(),
  synthetic: z.boolean().optional(),
  transfer: z.boolean().optional(),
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

const BULK_IDS = z.array(z.guid()).min(1).max(TRANSACTIONS_LIST_MAX_LIMIT);

const TAG_NAMES = z.array(LEDGER_NAME).min(1).max(TAGS_LIST_MAX_LIMIT);

export const TRANSACTIONS_UPDATE_BULK = z
  .strictObject({
    ids: BULK_IDS,
    categoryId: z.guid().nullable().optional(),
    addTags: TAG_NAMES.optional(),
    removeTags: TAG_NAMES.optional(),
  })
  .refine(
    ({ categoryId, addTags, removeTags }) =>
      categoryId !== undefined || addTags !== undefined || removeTags !== undefined,
    { error: "name at least one of categoryId, addTags, removeTags" },
  );

export const TRANSACTIONS_EXCLUDE = z.strictObject({
  ids: BULK_IDS,
  excluded: z.boolean(),
});

export const TRANSACTIONS_DELETE = z.strictObject({
  ids: BULK_IDS,
});

export const TRANSACTIONS_BULK_RESULT = z.object({
  updatedIds: z.array(z.guid()),
  count: z.int().nonnegative(),
});

export const TRANSACTIONS_DELETE_RESULT = z.object({
  removedIds: z.array(z.guid()),
  count: z.int().nonnegative(),
});

type TransactionsQuery = z.output<typeof TRANSACTIONS_QUERY>;
type TransactionsSearchQuery = z.output<typeof TRANSACTIONS_SEARCH_QUERY>;
type TransactionsUpdateBulkInput = z.output<typeof TRANSACTIONS_UPDATE_BULK>;
type TransactionsExcludeInput = z.output<typeof TRANSACTIONS_EXCLUDE>;
type TransactionsDeleteInput = z.output<typeof TRANSACTIONS_DELETE>;
type TransactionsBulkResult = z.output<typeof TRANSACTIONS_BULK_RESULT>;
type TransactionsDeleteResult = z.output<typeof TRANSACTIONS_DELETE_RESULT>;

export type TransactionsBulkWritten =
  | {
      readonly ok: true;
      readonly result: TransactionsBulkResult;
      readonly events: readonly DomainEvent[];
    }
  | Refused;

export type TransactionsDeleted =
  | {
      readonly ok: true;
      readonly result: TransactionsDeleteResult;
      readonly events: readonly DomainEvent[];
    }
  | Refused;

const t = createServerTranslator({ locale: SOURCE_LOCALE, namespace: "ledger" });

const NOT_REMOVABLE_ERROR =
  "Only transactions added by hand or from an import can be removed; use transactions_exclude to leave others out.";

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
  splitCount: number,
  merchant: MerchantView | undefined,
): Transaction {
  const amountUnknown = row.amountMinor === null;
  return {
    id: row.id,
    accountId: row.accountId,
    accountName,
    splitCount,
    effectiveDate: row.effectiveDate,
    bookedDate: row.bookedDate,
    authorizedDate: row.authorizedDate,
    status: row.status,
    kind: row.kind,
    flowType: row.flowType,
    lockedFields: row.lockedFields,
    category:
      category === undefined
        ? null
        : {
            id: category.id,
            name: category.name,
            icon: category.icon,
            colour: category.colour,
          },
    merchantId: merchant?.id ?? null,
    logo: merchant?.logo ?? null,
    displayName: row.lockedFields.includes("display_name")
      ? row.displayName
      : (merchant?.privateName ?? row.displayName ?? merchant?.canonicalName ?? null),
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
    transferId: row.transferId,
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
      matchingPrivateNames,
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

  const counts = await splitCounts(
    db,
    spaceId,
    page.items.map(({ id }) => id),
  );
  const names = new Map(accounts.map(({ id, name }) => [id, name]));
  const categoryIds = page.items.flatMap(({ categoryId }) =>
    categoryId === null ? [] : [categoryId],
  );
  const resolved = await categoriesByIds(db, spaceId, categoryIds);
  const categories = new Map(resolved.map((category) => [category.id, category]));
  const views = await merchantViews(
    db,
    spaceId,
    page.items.flatMap((row) => row.merchantId ?? []),
  );
  const data = {
    items: page.items.map((row) => {
      const accountName = names.get(row.accountId);
      if (accountName === undefined) throw new Error(`transaction ${row.id}: no Account`);
      return transactionOf(
        row,
        accountName,
        categories.get(row.categoryId ?? ""),
        counts.get(row.id) ?? 0,
        views.get(row.merchantId ?? ""),
      );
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

function uniqueNormalizedIds(ids: readonly string[]): readonly [string, ...string[]] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    const normalized = id.toLowerCase();
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  const [first, ...rest] = out;
  if (first === undefined) throw new Error("transactions bulk: expected at least one id");
  return [first, ...rest];
}

export function spaceOfTransaction(db: Db, { id }: z.output<typeof TRANSACTIONS_GET>) {
  return getTransactionSpaceId(db, id);
}

export async function getTransaction(
  db: Db,
  spaceId: string,
  id: string,
): Promise<z.output<typeof TRANSACTION_DETAIL> | null> {
  const row = await getTransactionById(db, spaceId, id);
  return row === null ? null : detailOf(db, spaceId, row);
}

async function detailOf(db: Db, spaceId: string, row: TransactionDetail) {
  const account = await getAccountById(db, spaceId, row.accountId);
  if (account === null) throw new Error(`transaction ${row.id}: no Account`);
  const [category] =
    row.categoryId === null ? [] : await categoriesByIds(db, spaceId, [row.categoryId]);
  return {
    ...transactionOf(
      row,
      account.name,
      category,
      row.splits.length,
      row.merchantId
        ? (await merchantViews(db, spaceId, [row.merchantId])).get(row.merchantId)
        : undefined,
    ),
    transfer: row.transferId ? await transferDetail(db, spaceId, row.transferId, row.id) : null,
    flowTypeOverride: row.flowTypeOverride,
    notes: row.notes,
    splitsStale: row.splitsStale,
    splits: row.splits.map(({ id, amountMinor, currency, categoryId, flowType, note }) => ({
      id,
      amountMinor,
      currency,
      categoryId,
      flowType,
      note,
    })),
    tags: row.tags.map(({ id, name }) => ({ id, name })),
    attachments: row.attachments.map(({ id, path, kind, inboxItemId }) => ({
      inboxItemId,
      id,
      path,
      name: path.slice(path.lastIndexOf("/") + 1),
      kind,
    })),
  };
}

async function ensureTags(
  db: Db,
  spaceId: string,
  names: readonly string[],
  events: DomainEvent[],
) {
  const ids: string[] = [];
  for (const name of names) {
    const result = await findOrCreateTagByName(db, spaceId, name);
    events.push(...result.events);
    ids.push(result.tag.id);
  }
  return ids;
}

function unchangedEvent({ id, lockedFields }: TransactionRow): DomainEvent {
  return {
    event: "transaction.updated",
    keyParts: [id],
    payload: { transactionId: id, diff: [], lockedFields },
    undo: null,
  };
}

export const updateTransaction = withRefundRefusal(editTransaction);

async function editTransaction(
  db: Db,
  spaceId: string,
  { id, tags, ...patch }: z.output<typeof TRANSACTIONS_UPDATE>,
): Promise<
  | { ok: true; result: z.output<typeof TRANSACTION_DETAIL>; events: readonly DomainEvent[] }
  | Refused
> {
  await holdSpaceBaseCurrency(db, spaceId);
  const recalculate = patch.categoryId !== undefined || patch.flowTypeOverride !== undefined;
  const refundLocks = recalculate ? await lockPurchaseCredits(db, spaceId, [id]) : undefined;
  const locked = await lockVisibleTransactionsByIds(db, spaceId, [id]);
  if (!locked.ok) return refused({ code: "FORBIDDEN" });
  const [before] = locked.rows;
  const [category] = patch.categoryId ? await categoriesByIds(db, spaceId, [patch.categoryId]) : [];
  if (patch.categoryId != null && category === undefined) {
    return refused({
      code: "BAD_REQUEST",
      reason: "categoryId: no Category of this Space has this id",
    });
  }

  const events: DomainEvent[] = [];
  const ids = [before.id] as const;
  if (Object.values(patch).some((value) => value !== undefined)) {
    const edited = await updateTransactions(db, spaceId, { ids, patch, actor: "user" });
    if (!edited.ok) return refused({ code: "FORBIDDEN" });
    events.push(...edited.events);
    if (refundLocks) {
      const userOverrideId = patch.flowTypeOverride !== undefined ? before.id : undefined;
      events.push(
        ...(await classifyTransactions(db, spaceId, ids, { locked: refundLocks, userOverrideId })),
      );
    }
  }
  if (tags !== undefined) {
    const names = await uniqueTagNamesToAdd(db, tags);
    if (names === null) throw new Error("unexpected Tag removal in replacement");
    const tagIds = await ensureTags(db, spaceId, names, events);
    const replaced = await setTransactionTags(db, spaceId, before.id, tagIds);
    if (replaced === null) return refused({ code: "FORBIDDEN" });
    events.push(...replaced.events);
  }
  const result = await getTransaction(db, spaceId, before.id);
  if (result === null) return refused({ code: "FORBIDDEN" });
  return {
    ok: true,
    result,
    events: events.length === 0 ? [unchangedEvent(before)] : joinTransactionUpdatedEvents(events),
  };
}

export const updateTransactionsBulk = withRefundRefusal(editTransactionsBulk);

async function editTransactionsBulk(
  db: Db,
  spaceId: string,
  input: TransactionsUpdateBulkInput,
): Promise<TransactionsBulkWritten> {
  if (input.categoryId !== undefined && input.categoryId !== null) {
    const resolved = await categoriesByIds(db, spaceId, [input.categoryId]);
    const category = resolved[0];
    if (category === undefined) {
      return refused({
        code: "BAD_REQUEST",
        reason: "categoryId: no Category of this Space has this id",
      });
    }
  }

  await holdSpaceBaseCurrency(db, spaceId);
  const uniqueIds = uniqueNormalizedIds(input.ids);
  const refundLocks =
    input.categoryId !== undefined ? await lockPurchaseCredits(db, spaceId, uniqueIds) : undefined;
  const locked = await lockVisibleTransactionsByIds(db, spaceId, uniqueIds);
  if (!locked.ok) return refused({ code: "FORBIDDEN" });

  const namesToAdd =
    input.addTags === undefined
      ? []
      : await uniqueTagNamesToAdd(db, input.addTags, input.removeTags);
  if (namesToAdd === null) {
    return refused({
      code: "BAD_REQUEST",
      reason: "removeTags: removeTags must not name a Tag also in addTags",
    });
  }

  const rawEvents: DomainEvent[] = [];
  const changedIds = new Set<string>();

  if (input.categoryId !== undefined) {
    const categoryUpdated = await updateTransactions(db, spaceId, {
      ids: uniqueIds,
      patch: { categoryId: input.categoryId },
      actor: "user",
    });
    if (!categoryUpdated.ok) return refused({ code: "FORBIDDEN" });
    rawEvents.push(...categoryUpdated.events);
    for (const item of categoryUpdated.items) {
      if (item.updatedFields.length > 0 || item.addedLockedFields.length > 0) {
        changedIds.add(item.transaction.id);
      }
    }

    const derived = await classifyTransactions(db, spaceId, uniqueIds, { locked: refundLocks });
    rawEvents.push(...derived);
    for (const change of derived) changedIds.add(change.keyParts[0]);
  }

  if (namesToAdd.length > 0) {
    const tagIdsToAdd = await ensureTags(db, spaceId, namesToAdd, rawEvents);
    const added = await addTransactionTags(db, spaceId, uniqueIds, tagIdsToAdd);
    if (!added.ok) return refused({ code: "FORBIDDEN" });
    rawEvents.push(...added.events);
    for (const id of added.updatedTransactionIds) changedIds.add(id);
  }

  if (input.removeTags !== undefined) {
    const existingTags = await findTagsByNames(db, spaceId, input.removeTags);
    if (existingTags.length > 0) {
      const removed = await removeTransactionTags(
        db,
        spaceId,
        uniqueIds,
        existingTags.map((tag) => tag.id),
      );
      if (!removed.ok) return refused({ code: "FORBIDDEN" });
      rawEvents.push(...removed.events);
      for (const id of removed.updatedTransactionIds) changedIds.add(id);
    }
  }

  const events = [...joinTransactionUpdatedEvents(rawEvents)];
  // B09 requires one audit row per selection. Only real diffs participate in the reversible join.
  for (const row of locked.rows) {
    if (!changedIds.has(row.id)) events.push(unchangedEvent(row));
  }
  const updatedIds = uniqueIds.filter((id) => changedIds.has(id));
  return { ok: true, result: { updatedIds, count: updatedIds.length }, events };
}

export const excludeTransactions = withRefundRefusal(setTransactionExclusion);

async function setTransactionExclusion(
  db: Db,
  spaceId: string,
  input: TransactionsExcludeInput,
  hooks: WriteHooks,
): Promise<TransactionsBulkWritten> {
  await holdSpaceBaseCurrency(db, spaceId);
  const uniqueIds = uniqueNormalizedIds(input.ids);
  const refundLocks = await lockPurchaseCredits(db, spaceId, uniqueIds);
  const locked = await lockVisibleTransactionsByIds(db, spaceId, uniqueIds);
  if (!locked.ok) return refused({ code: "FORBIDDEN" });

  if (input.excluded) {
    if (locked.rows.some((row) => row.status !== "posted")) {
      return refused({ code: "CONFLICT", reason: "not_posted" });
    }
  } else if (locked.rows.some((row) => row.status !== "excluded")) {
    return refused({ code: "CONFLICT", reason: "not_excluded" });
  }

  const updated = await updateTransactions(db, spaceId, {
    ids: uniqueIds,
    patch: { status: input.excluded ? "excluded" : "posted" },
    actor: "user",
  });
  if (!updated.ok) return refused({ code: "FORBIDDEN" });

  await triggerSnapshot(db, spaceId, hooks);
  const updatedIds = updated.items.map((item) => item.transaction.id);
  const derived = await refreshPurchaseCredits(db, spaceId, updatedIds, refundLocks);
  return {
    ok: true,
    result: { updatedIds, count: updatedIds.length },
    events: joinTransactionUpdatedEvents([...updated.events, ...derived]),
  };
}

export const deleteTransactions = withRefundRefusal(deleteTransactionRows);

async function deleteTransactionRows(
  db: Db,
  spaceId: string,
  input: TransactionsDeleteInput,
  confirm: (effect: string) => void,
  hooks: WriteHooks,
): Promise<TransactionsDeleted> {
  await holdSpaceBaseCurrency(db, spaceId);
  const uniqueIds = uniqueNormalizedIds(input.ids);
  const refundLocks = await lockPurchaseCredits(db, spaceId, uniqueIds);
  const removed = await removeTransactions(db, spaceId, { ids: uniqueIds });
  if (!removed.ok) {
    switch (removed.reason) {
      case "missing":
        return refused({ code: "FORBIDDEN" });
      case "not_removable":
        return refused({
          code: "CONFLICT",
          reason: "not_removable",
          error: NOT_REMOVABLE_ERROR,
        });
      default: {
        const unknown: never = removed;
        return unknown;
      }
    }
  }

  const accountIds = [...new Set(removed.items.map((item) => item.transaction.accountId))];
  const count = removed.items.length;
  let effect: string;
  if (accountIds.length === 1) {
    const [singleAccountId] = accountIds;
    const accounts = await listAccounts(db, spaceId);
    const accountName = accounts.find(({ id }) => id === singleAccountId)?.name;
    if (accountName === undefined) {
      throw new Error(`transactions delete: no Account ${String(singleAccountId)}`);
    }
    effect = t("transactions.bulk.deleteEffectSingleAccount", { count, account: accountName });
  } else {
    effect = t("transactions.bulk.deleteEffectMultipleAccounts", {
      count,
      accountCount: accountIds.length,
    });
  }

  confirm(effect);
  await triggerSnapshot(db, spaceId, hooks);
  const removedIds = removed.items.map((item) => item.transaction.id);
  const derived = await refreshPurchaseCredits(db, spaceId, removedIds, refundLocks);
  return { ok: true, result: { removedIds, count }, events: [...removed.events, ...derived] };
}

export const TRANSACTIONS_SPLIT = TRANSACTIONS_GET.extend({
  splits: z
    .array(
      z.strictObject({
        amountMinor: z.int().refine((value) => value !== 0, { error: "a Split cannot be zero" }),
        categoryId: z.guid().nullable(),
        note: EDITS.shape.notes,
      }),
    )
    // Source: DS-231.
    .max(TRANSACTIONS_LIST_MAX_LIMIT)
    .refine((rows) => rows.length !== 1, { error: "provide at least two Splits or an empty list" }),
});

type Split = z.output<typeof TRANSACTIONS_SPLIT>["splits"][number] & { readonly id?: string };

function splitCategoryIds(splits: readonly Pick<Split, "categoryId">[]) {
  return new Set(
    splits.flatMap(({ categoryId }) => (categoryId === null ? [] : [categoryId.toLowerCase()])),
  );
}

async function writeSplits(db: Db, spaceId: string, row: TransactionRow, splits: readonly Split[]) {
  const ids = splitCategoryIds(splits);
  const categories = await categoriesByIds(db, spaceId, [...ids]);
  if (categories.length !== ids.size)
    return refused({
      code: "BAD_REQUEST",
      reason: "categoryId: no Category of this Space has this id",
    });
  const defaults = new Map(categories.map((category) => [category.id, category.flowTypeDefault]));
  const membership = await confirmedMembership(db, spaceId, row.id);
  const saved = await replaceTransactionSplits(
    db,
    spaceId,
    row.id,
    splits.map((split) => ({
      ...split,
      flowType: derivedFlow(
        { ...row, amountMinor: split.amountMinor },
        defaults.get(split.categoryId?.toLowerCase() ?? "") ?? null,
        membership,
      ),
    })),
  );
  if (!saved) return refused({ code: "FORBIDDEN" });
  return { ok: true as const, events: saved.events };
}

export const splitTransaction = withRefundRefusal(replaceSplits);

async function replaceSplits(
  db: Db,
  spaceId: string,
  { id, splits }: z.output<typeof TRANSACTIONS_SPLIT>,
) {
  await holdSpaceBaseCurrency(db, spaceId);
  const refundLocks = await lockPurchaseCredits(db, spaceId, [id]);
  const locked = await lockVisibleTransactionsByIds(db, spaceId, [id]);
  if (!locked.ok) return refused({ code: "FORBIDDEN" });
  const [row] = locked.rows;
  if (row.amountMinor === null)
    return refused({ code: "CONFLICT", reason: "amount_not_available" });
  if (
    splits.length &&
    splits.reduce((sum, split) => sum + BigInt(split.amountMinor), 0n) !== BigInt(row.amountMinor)
  ) {
    return refused({
      code: "BAD_REQUEST",
      reason: "splits: amounts must sum to the Transaction amount",
    });
  }
  const saved = await writeSplits(db, spaceId, row, splits);
  if (!saved.ok) return saved;
  const events: DomainEvent[] = [...saved.events];
  if (row.splitsStale) {
    const fresh = await updateTransactions(db, spaceId, {
      ids: [id],
      actor: "system",
      patch: { splitsStale: false },
    });
    if (!fresh.ok) return refused({ code: "FORBIDDEN" });
    events.push(...fresh.events);
  }
  events.push(...(await classifyTransactions(db, spaceId, [id], { locked: refundLocks })));
  const result = await getTransaction(db, spaceId, row.id);
  if (!result) return refused({ code: "FORBIDDEN" });
  return {
    ok: true as const,
    result,
    events: events.length ? joinTransactionUpdatedEvents(events) : [unchangedEvent(row)],
  };
}

export const TRANSACTIONS_CREATE = z.strictObject({
  accountId: z.guid(),
  amountMinor: z.int(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  bookedDate: LEDGER_DATE,
  description: LEDGER_NAME,
  categoryId: z.guid().optional(),
  notes: NOTE.optional(),
});

function initialLocks(categoryId: string | null | undefined, notes: string | null | undefined) {
  const fields: string[] = [];
  if (categoryId != null) fields.push("category_id");
  if (notes != null) fields.push("notes");
  return fields;
}

export async function createTransaction(
  db: Db,
  spaceId: string,
  input: z.output<typeof TRANSACTIONS_CREATE>,
  hooks: WriteHooks,
) {
  const { accountId, amountMinor, currency, bookedDate, categoryId, notes, description } = input;
  await holdSpaceBaseCurrency(db, spaceId);
  const account = await lockAccount(db, spaceId, accountId);
  if (!account)
    return refused({
      code: "BAD_REQUEST",
      reason: "accountId: no Account of this Space has this id",
    });
  if (!account.manual) return refused({ code: "CONFLICT", reason: "account_not_manual" });
  if (account.currency !== currency)
    return refused({ code: "BAD_REQUEST", reason: "currency: must match the Account" });
  const [category] = categoryId ? await categoriesByIds(db, spaceId, [categoryId]) : [];
  if (categoryId && !category)
    return refused({
      code: "BAD_REQUEST",
      reason: "categoryId: no Category of this Space has this id",
    });
  const lockedFields = initialLocks(categoryId, notes);
  const { kind, flowType } = initialClassification(
    amountMinor,
    account.classification,
    category?.flowTypeDefault ?? null,
  );
  const money = { amountMinor, currency, bookedDate, authorizedDate: null };
  let snapshot;
  try {
    snapshot = await snapshotBase(db, spaceId, money);
  } catch (error) {
    if (error instanceof MoneyError)
      return refused({ code: "BAD_REQUEST", reason: "amountMinor: conversion is out of range" });
    throw error;
  }
  const [id] = await insertTransactions(db, spaceId, [
    {
      ...money,
      ...snapshot,
      accountId,
      categoryId,
      notes,
      rawDescription: description,
      status: "posted",
      manual: true,
      synthetic: false,
      providerTxnId: null,
      displayName: null,
      fingerprint: fingerprint(input),
      kind,
      flowType,
      lockedFields,
    },
  ]);
  if (!id) throw new Error("missing inserted Transaction");
  const row = await getTransactionById(db, spaceId, id);
  if (!row) throw new Error("cannot read inserted Transaction");
  const result = await detailOf(db, spaceId, row);
  await triggerSnapshot(db, spaceId, hooks);
  const event: DomainEvent = {
    event: "transaction.posted",
    keyParts: [id],
    payload: {
      transactionId: id,
      accountIds: [account.id],
      postedIds: [id],
      supersededIds: [],
      needsReviewIds: [],
    },
    undo: { op: "transactions_delete", ids: [id], afterDigest: creationDigest(row) },
  };
  return { ok: true as const, result, events: [event] };
}

export const POSTED_UNDO = z
  .object({
    undo: z.strictObject({
      op: z.literal("transactions_delete"),
      ids: z.tuple([z.guid()]),
      afterDigest: CREATION_DIGEST.optional(),
    }),
    payload: z.object({
      transactionId: z.guid(),
      accountIds: z.tuple([z.guid()]),
      postedIds: z.tuple([z.guid()]),
      supersededIds: z.tuple([]),
      needsReviewIds: z.tuple([]),
    }),
  })
  .refine(
    ({ undo, payload }) =>
      undo.ids[0] === payload.transactionId && undo.ids[0] === payload.postedIds[0],
  );

type PostedUndo = z.output<typeof POSTED_UNDO>;

async function beforeEnrichment(db: Db, spaceId: string, row: TransactionDetail) {
  const assigned = row.lockedFields.includes("category_id");
  let original = row;
  if (row.kind === "refund" && row.amountMinor !== null && row.amountMinor > 0) {
    const account = await getAccountById(db, spaceId, row.accountId);
    if (!account) return null;
    const purchase = (await purchasesFor(db, spaceId, [row])).get(row.id);
    if (purchase) {
      const current = await snapshotBase(db, spaceId, {
        ...row,
        purchase: { currency: purchase.currency, ...storedSnapshot(purchase) },
      });
      if (!isDeepStrictEqual(storedSnapshot(row), current)) return null;
    }
    original = {
      ...row,
      ...initialClassification(row.amountMinor, account.classification, null),
      ...(purchase ? await snapshotBase(db, spaceId, row) : {}),
    };
  }
  return {
    ...original,
    merchantId: null,
    merchantSource: null,
    merchantConfidence: null,
    displayName: null,
    countryCode: null,
    countrySource: null,
    countryConfidence: null,
    categoryId: assigned ? row.categoryId : null,
    flowType: assigned ? original.flowType : derivedFlow(original, null),
  };
}

export const checkPostedUndo = withRefundRefusal(preparePostedUndo);

async function preparePostedUndo(db: Db, spaceId: string, { undo, payload }: PostedUndo) {
  await holdSpaceBaseCurrency(db, spaceId);
  const [id] = undo.ids;
  const refundLocks = await lockPurchaseCredits(db, spaceId, [id]);
  const locked = await lockVisibleTransactionsByIds(db, spaceId, [id]);
  if (!locked.ok) return UNDO_STALE;
  const row = await getTransactionById(db, spaceId, id);
  if (
    !row ||
    row.accountId !== payload.accountIds[0] ||
    !row.manual ||
    row.importBatchId !== null ||
    row.status !== "posted" ||
    !isRemovableTransaction(row) ||
    row.splits.length ||
    row.tags.length ||
    row.attachments.length
  )
    return UNDO_STALE;
  if (undo.afterDigest !== undefined) {
    if (creationDigest(row) !== undo.afterDigest) {
      if (
        row.merchantSource === null ||
        row.merchantSource === "user" ||
        !(await hasRowActivity(db, spaceId, id, ["transactions_enriched"]))
      )
        return UNDO_STALE;
      const original = await beforeEnrichment(db, spaceId, row);
      if (!original || creationDigest(original) !== undo.afterDigest) return UNDO_STALE;
    }
  } else {
    if (
      row.kind !== "standard" ||
      row.splitsStale ||
      row.flowTypeOverride !== null ||
      row.reconciledAt !== null ||
      !isDeepStrictEqual(row.lockedFields, initialLocks(row.categoryId, row.notes)) ||
      row.fingerprint !== fingerprint({ ...row, description: row.rawDescription }) ||
      (await hasRowActivity(db, spaceId, id, ["transaction_updated"]))
    )
      return UNDO_STALE;
  }
  return { ok: true as const, prepared: refundLocks };
}

export const undoPosted = withRefundRefusal(removePostedTransaction);

async function removePostedTransaction(
  db: Db,
  spaceId: string,
  { undo }: PostedUndo,
  hooks: WriteHooks,
  refundLocks: RefundLocks,
) {
  const removed = await removeTransactions(db, spaceId, { ids: undo.ids });
  if (!removed.ok) return UNDO_STALE;
  const derived = await refreshPurchaseCredits(db, spaceId, undo.ids, refundLocks);
  await triggerSnapshot(db, spaceId, hooks);
  return { ok: true as const, events: [...withNullUndo(removed.events), ...derived] };
}

const LOCKS = z.array(z.string());
const REVERT_COLUMNS = z
  .strictObject({
    category_id: z.guid().nullable(),
    flow_type: z.enum(FLOW_TYPES),
    flow_type_override: z.enum(FLOW_TYPES).nullable(),
    notes: NOTE.nullable(),
    removed_at: z.string().nullable(),
    status: z.enum(["posted", "excluded"]),
    locked_fields: LOCKS,
    splits_stale: z.boolean(),
  })
  .partial();
const TAG_IDS = z.array(z.guid());
const SPLIT_SNAPSHOTS = TRANSACTION_DETAIL.shape.splits;
const REVERT_CHANGE = z
  .strictObject({
    op: z.literal("transaction.revert"),
    transactionId: z.guid(),
    columns: z
      .strictObject({ before: REVERT_COLUMNS, after: REVERT_COLUMNS })
      .refine(
        ({ before, after }) =>
          Object.keys(before).length > 0 &&
          isDeepStrictEqual(Object.keys(before).sort(), Object.keys(after).sort()),
      )
      .optional(),
    splits: z.strictObject({ before: SPLIT_SNAPSHOTS, after: SPLIT_SNAPSHOTS }).optional(),
    tags: z
      .discriminatedUnion("op", [
        z.strictObject({ op: z.literal("set"), before: TAG_IDS, after: TAG_IDS }),
        z.strictObject({ op: z.literal("attach"), tagIds: TAG_IDS.min(1) }),
        z.strictObject({ op: z.literal("detach"), tagIds: TAG_IDS.min(1) }),
      ])
      .optional(),
    attachments: z
      .strictObject({
        door: z.literal("transactions_detach"),
        remove: z.tuple([
          z.strictObject({ id: z.guid(), path: z.string(), kind: z.enum(ATTACHMENT_KINDS) }),
        ]),
      })
      .optional(),
  })
  .refine(({ columns, tags, splits, attachments }) =>
    attachments ? !columns && !tags && !splits : Boolean(columns || tags || splits),
  );

export const TRANSACTION_UNDO = z
  .object({
    undo: REVERT_CHANGE,
    payload: z.object({
      transactionId: z.guid(),
      lockedFields: LOCKS,
      diff: z.array(z.object({ field: z.string(), old: z.json(), new: z.json() })),
    }),
  })
  .refine(({ undo, payload }) => undo.transactionId === payload.transactionId);

type TransactionUndo = z.output<typeof TRANSACTION_UNDO>;

function restoreValues(columns: z.output<typeof REVERT_COLUMNS> = {}, lockedFields: string[]) {
  return {
    categoryId: columns.category_id,
    flowType: columns.flow_type,
    flowTypeOverride: columns.flow_type_override,
    notes: columns.notes,
    removedAt: columns.removed_at,
    status: columns.status,
    splitsStale: columns.splits_stale,
    lockedFields: columns.locked_fields ?? lockedFields,
  };
}

export function transactionUndoEffect({ undo }: TransactionUndo) {
  return undo.attachments
    ? t("transactions.undoFileEffect", { id: undo.transactionId })
    : t("transactions.undoEffect", { id: undo.transactionId });
}

export const checkTransactionUndo = withRefundRefusal(prepareTransactionUndo);

async function prepareTransactionUndo(db: Db, spaceId: string, { undo, payload }: TransactionUndo) {
  await holdSpaceBaseCurrency(db, spaceId);
  const { transactionId: id, columns, splits, tags, attachments } = undo;
  const refundLocks =
    columns?.before.status !== undefined || columns?.before.removed_at !== undefined
      ? await lockPurchaseCredits(db, spaceId, [id])
      : undefined;
  const row = await lockTransactionForRestore(
    db,
    spaceId,
    id,
    restoreValues(columns?.after, payload.lockedFields),
  );
  if (!row) return UNDO_STALE;
  if (attachments) {
    const [expected] = attachments.remove;
    const removal = await prepareAttachmentRemoval(db, spaceId, id, expected.id);
    if (!removal.ok) return removal.refusal.code === "FORBIDDEN" ? UNDO_STALE : removal;
    if (removal.file.path !== expected.path || removal.file.kind !== expected.kind)
      return UNDO_STALE;
    return { ok: true as const, prepared: { removeFile: removal.remove, refundLocks } };
  }
  const ids = splitCategoryIds(splits?.before ?? []);
  if (columns?.before.category_id) ids.add(columns.before.category_id.toLowerCase());
  const categories = await categoriesByIds(db, spaceId, [...ids]);
  if (categories.length !== ids.size) return UNDO_STALE;
  if (splits) {
    const rows = await listSplitsByTransaction(db, spaceId, id);
    const current = SPLIT_SNAPSHOTS.parse(rows);
    if (!isDeepStrictEqual(current, splits.after)) return UNDO_STALE;
  }
  if (tags) {
    const expected =
      tags.op === "set"
        ? tags.after
        : TAG_IDS.safeParse(payload.diff.find(({ field }) => field === "tags")?.new).data;
    const current = await listTagsForTransaction(db, spaceId, id);
    if (!expected || !isDeepStrictEqual(new Set(current.map((tag) => tag.id)), new Set(expected)))
      return UNDO_STALE;
  }
  return { ok: true as const, prepared: { removeFile: null, refundLocks } };
}

export const revertTransaction = withRefundRefusal(restoreTransactionChanges);

async function restoreTransactionChanges(
  db: Db,
  spaceId: string,
  { undo, payload }: TransactionUndo,
  hooks: WriteHooks,
  {
    removeFile,
    refundLocks,
  }: { removeFile: (() => Promise<unknown>) | null; refundLocks?: RefundLocks },
) {
  const { transactionId: id, columns, splits, tags } = undo;
  const before = restoreValues(columns?.before, payload.lockedFields);
  if (removeFile) await removeFile();
  try {
    if (columns) {
      const row = await restoreTransaction(
        db,
        spaceId,
        id,
        restoreValues(columns.after, payload.lockedFields),
        before,
      );
      if (!row) return UNDO_STALE;
    }
    if (splits && !(await replaceTransactionSplits(db, spaceId, id, splits.before)))
      return UNDO_STALE;
  } catch (error) {
    if (error instanceof SplitsQueryError && error.code === "invalid_category_id")
      return UNDO_STALE;
    const refusal = databaseRefusalOf(error);
    if (
      refusal?.sqlstate === "23503" &&
      (refusal.constraint === "transactions_category_id_fkey" ||
        refusal.constraint === "transaction_splits_category_id_fkey")
    )
      return UNDO_STALE;
    throw error;
  }
  if (tags) {
    switch (tags.op) {
      case "set":
        if (!(await setTransactionTags(db, spaceId, id, tags.before))) return UNDO_STALE;
        break;
      case "attach":
        if (!(await addTransactionTags(db, spaceId, [id], tags.tagIds)).ok) return UNDO_STALE;
        break;
      case "detach":
        if (!(await removeTransactionTags(db, spaceId, [id], tags.tagIds)).ok) return UNDO_STALE;
        break;
      default: {
        const exhaustive: never = tags;
        return exhaustive;
      }
    }
  }
  const derived = [];
  if (refundLocks) {
    derived.push(...(await refreshPurchaseCredits(db, spaceId, [id], refundLocks)));
    await triggerSnapshot(db, spaceId, hooks);
  }
  const diff = payload.diff.map(({ field, old, new: value }) => ({ field, old: value, new: old }));
  return {
    ok: true as const,
    events: [
      {
        event: "transaction.updated",
        keyParts: [id] as const,
        payload: { transactionId: id, diff, lockedFields: before.lockedFields },
        undo: null,
      },
      ...derived,
    ],
  };
}
