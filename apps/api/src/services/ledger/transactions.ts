import { deriveFlowType } from "@sumdoor/categories";
import { type AccountRow, listAccounts } from "@sumdoor/db/queries/accounts";
import type { Db } from "@sumdoor/db/queries/db";
import { joinTransactionUpdatedEvents } from "@sumdoor/db/queries/events";
import {
  addTransactionTags,
  findOrCreateTagByName,
  findTagsByNames,
  removeTransactionTags,
  TAGS_LIST_MAX_LIMIT,
} from "@sumdoor/db/queries/tags";
import {
  listTransactions,
  lockVisibleTransactionsByIds,
  removeTransactions,
  searchTransactions,
  type TransactionFilters,
  type TransactionRow,
  TRANSACTIONS_LIST_MAX_LIMIT,
  TransactionsQueryError,
  updateTransactions,
} from "@sumdoor/db/queries/transactions";
import {
  CATEGORY_COLOURS,
  FLOW_TYPES,
  type FlowType,
  TRANSACTION_KINDS,
  TRANSACTION_STATUSES,
} from "@sumdoor/db/vocabularies";
import { createServerTranslator, SOURCE_LOCALE } from "@sumdoor/i18n";
import type { Read } from "@sumdoor/permissions/read";
import { z } from "zod";

import type { DomainEvent } from "../emission";
import { categoriesByIds, type ResolvedCategory } from "../enrichment/read-contracts";
import { LEDGER_DATE, LEDGER_NAME, MONEY, type Refused, refused } from "./accounts";
import { triggerSnapshot, type WriteHooks } from "./snapshot-trigger";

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
  )
  .refine(
    ({ addTags, removeTags }) => {
      if (addTags === undefined || removeTags === undefined) return true;
      const added = new Set(addTags.map((name) => name.trim().toLowerCase()));
      return removeTags.every((name) => !added.has(name.trim().toLowerCase()));
    },
    { path: ["removeTags"], error: "removeTags must not name a Tag also in addTags" },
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
): Transaction {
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
    baseAmountMinor: figure(
      { amountMinor: row.baseAmountMinor, currency: row.baseCurrency },
      row.amountMinor === null ? "needs_review" : "missing_rate",
    ),
    originalAmountMinor: figure(
      { amountMinor: row.originalAmountMinor, currency: row.originalCurrency },
      "no_original_amount",
    ),
    fxRate: row.fxRate,
    fxRateDate: row.fxRateDate,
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

export function uniqueTagNames(names: readonly string[]): readonly string[] {
  const byKey = new Map<string, string>();
  for (const name of names) {
    const trimmed = name.trim();
    const key = trimmed.toLowerCase();
    if (!byKey.has(key)) {
      byKey.set(key, trimmed);
    }
  }
  return [...byKey.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([, display]) => display);
}

export async function updateTransactionsBulk(
  db: Db,
  spaceId: string,
  input: TransactionsUpdateBulkInput,
): Promise<TransactionsBulkWritten> {
  let categoryFlowTypeDefault: ResolvedCategory["flowTypeDefault"] = null;
  if (input.categoryId !== undefined && input.categoryId !== null) {
    const resolved = await categoriesByIds(db, spaceId, [input.categoryId]);
    const category = resolved[0];
    if (category === undefined) {
      return refused({
        code: "BAD_REQUEST",
        reason: "categoryId: no Category of this Space has this id",
      });
    }
    categoryFlowTypeDefault = category.flowTypeDefault;
  }

  const uniqueIds = uniqueNormalizedIds(input.ids);
  const locked = await lockVisibleTransactionsByIds(db, spaceId, uniqueIds);
  if (!locked.ok) return refused({ code: "FORBIDDEN" });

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

    const byDerivedFlowType = new Map<FlowType, [string, ...string[]]>();
    for (const { transaction: row } of categoryUpdated.items) {
      if (row.flowTypeOverride !== null || row.lockedFields.includes("flow_type")) continue;
      const derived = deriveFlowType({
        flowTypeOverride: row.flowTypeOverride,
        kind: row.kind,
        providerCategory: row.providerCategory,
        providerMode: row.providerMode,
        series: null,
        categoryFlowTypeDefault,
        amountMinor: row.amountMinor ?? 0,
      });
      if (derived === row.flowType) continue;
      const group = byDerivedFlowType.get(derived);
      if (group === undefined) {
        byDerivedFlowType.set(derived, [row.id]);
      } else {
        group.push(row.id);
      }
    }

    for (const [flowType, groupIds] of byDerivedFlowType) {
      const flowUpdated = await updateTransactions(db, spaceId, {
        ids: groupIds,
        patch: { flowType },
        actor: "system",
      });
      if (!flowUpdated.ok) return refused({ code: "FORBIDDEN" });
      rawEvents.push(...flowUpdated.events);
      for (const item of flowUpdated.items) {
        if (item.updatedFields.length > 0) changedIds.add(item.transaction.id);
      }
    }
  }

  if (input.addTags !== undefined) {
    const namesToAdd = uniqueTagNames(input.addTags);
    const tagIdsToAdd: string[] = [];
    for (const name of namesToAdd) {
      const foundOrCreated = await findOrCreateTagByName(db, spaceId, name);
      rawEvents.push(...foundOrCreated.events);
      tagIdsToAdd.push(foundOrCreated.tag.id);
    }
    const added = await addTransactionTags(db, spaceId, uniqueIds, tagIdsToAdd);
    if (!added.ok) return refused({ code: "FORBIDDEN" });
    rawEvents.push(...added.events);
    for (const id of added.updatedTransactionIds) changedIds.add(id);
  }

  if (input.removeTags !== undefined) {
    const namesToRemove = uniqueTagNames(input.removeTags);
    const existingTags = await findTagsByNames(db, spaceId, namesToRemove);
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
  for (const { id, lockedFields } of locked.rows) {
    if (changedIds.has(id)) continue;
    events.push({
      event: "transaction.updated",
      keyParts: [id],
      payload: { transactionId: id, diff: [], lockedFields },
      undo: null,
    });
  }
  const updatedIds = uniqueIds.filter((id) => changedIds.has(id));
  return { ok: true, result: { updatedIds, count: updatedIds.length }, events };
}

export async function excludeTransactions(
  db: Db,
  spaceId: string,
  input: TransactionsExcludeInput,
  hooks: WriteHooks,
): Promise<TransactionsBulkWritten> {
  const uniqueIds = uniqueNormalizedIds(input.ids);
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
  return { ok: true, result: { updatedIds, count: updatedIds.length }, events: updated.events };
}

export async function deleteTransactions(
  db: Db,
  spaceId: string,
  input: TransactionsDeleteInput,
  confirm: (effect: string) => void,
  hooks: WriteHooks,
): Promise<TransactionsDeleted> {
  const uniqueIds = uniqueNormalizedIds(input.ids);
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
  return { ok: true, result: { removedIds, count }, events: removed.events };
}
