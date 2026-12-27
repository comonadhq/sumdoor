import { asc, eq, inArray, isNull, or, type SQL, sql } from "drizzle-orm";

import { categories, transactions, transactionSplits } from "../schema";
import { minorUnitsFromDriver, minorUnitsToDriver } from "../types";
import { FLOW_TYPES, type FlowType } from "../vocabularies";
import type { Db } from "./db";
import {
  buildTransactionUpdatedEvent,
  type DomainEvent,
  type TransactionSplitSnapshot,
} from "./events";
import { visibleTransactionsWhere } from "./transactions";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CURRENCY_PATTERN = /^[A-Za-z]{3}$/;
const FLOW_TYPE_SET = new Set<string>(FLOW_TYPES);

export type SplitsQueryErrorCode =
  | "invalid_space_id"
  | "invalid_transaction_id"
  | "invalid_split_id"
  | "invalid_category_id"
  | "invalid_input"
  | "currency_mismatch"
  | "amount_not_available"
  | "splits_sum_mismatch";

export class SplitsQueryError extends RangeError {
  override readonly name = "SplitsQueryError";

  constructor(
    readonly code: SplitsQueryErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export type TransactionSplitRow = typeof transactionSplits.$inferSelect;

export type ReplaceTransactionSplitInput = {
  readonly id?: string;
  readonly amountMinor: number;
  readonly currency?: string;
  readonly categoryId?: string | null;
  readonly flowType?: FlowType | null;
  readonly note?: string | null;
};

export type ReplaceTransactionSplitsResult = {
  readonly splits: readonly TransactionSplitRow[];
  readonly events: readonly [] | readonly [DomainEvent];
};

type ValidatedSplitItem = {
  readonly id?: string;
  readonly amountMinor: number;
  readonly currency?: string;
  readonly categoryId: string | null;
  readonly flowType: FlowType | null;
  readonly note: string | null;
};

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertUuid(value: unknown, code: SplitsQueryErrorCode, label: string): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    throw new SplitsQueryError(code, `splits query: ${label} must be a UUID`);
  }
  return value.toLowerCase();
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

function assertFlowType(value: unknown): FlowType {
  if (typeof value !== "string" || !FLOW_TYPE_SET.has(value)) {
    throw new SplitsQueryError("invalid_input", "splits query: unknown flowType");
  }
  for (const flowType of FLOW_TYPES) {
    if (flowType === value) return flowType;
  }
  throw new SplitsQueryError("invalid_input", "splits query: unknown flowType");
}

function combineAnd(conditions: readonly [SQL, ...SQL[]]): SQL {
  return sql.join([...conditions], sql` and `);
}

/** Validates that a Split set's exact minor-unit sum stays within the safe-integer money guard and equals the parent Transaction amount (I1). */
export function validateTransactionSplitsSum(
  parentAmountMinor: number,
  splitAmountsMinor: readonly number[],
): number {
  minorUnitsToDriver(parentAmountMinor);
  if (splitAmountsMinor.length === 0) {
    return 0;
  }
  let total = 0n;
  for (const amount of splitAmountsMinor) {
    minorUnitsToDriver(amount);
    total += BigInt(amount);
  }
  const safeTotal = minorUnitsFromDriver(total.toString());
  if (safeTotal !== parentAmountMinor) {
    throw new SplitsQueryError(
      "splits_sum_mismatch",
      "splits query: splits must sum exactly to the parent Transaction amountMinor (I1)",
    );
  }
  return safeTotal;
}

function validateSplitInputs(
  splits: readonly ReplaceTransactionSplitInput[],
): readonly ValidatedSplitItem[] {
  if (!Array.isArray(splits)) {
    throw new SplitsQueryError("invalid_input", "splits query: splits must be an array");
  }
  const seenIds = new Set<string>();
  const validated: ValidatedSplitItem[] = [];
  let runningTotal = 0n;

  for (const item of splits) {
    if (!isRecord(item)) {
      throw new SplitsQueryError("invalid_input", "splits query: each split must be an object");
    }
    const validId =
      item.id === undefined ? undefined : assertUuid(item.id, "invalid_split_id", "split.id");
    if (validId !== undefined) {
      if (seenIds.has(validId)) {
        throw new SplitsQueryError("invalid_split_id", "splits query: duplicate split id");
      }
      seenIds.add(validId);
    }
    const validAmountMinor = minorUnitsFromDriver(minorUnitsToDriver(item.amountMinor));
    runningTotal += BigInt(validAmountMinor);

    let validCurrency: string | undefined;
    if (item.currency !== undefined) {
      if (typeof item.currency !== "string" || !CURRENCY_PATTERN.test(item.currency)) {
        throw new SplitsQueryError(
          "invalid_input",
          "splits query: currency must be a 3-letter ISO code",
        );
      }
      validCurrency = item.currency.toUpperCase();
      if (validCurrency === "XXX") {
        throw new SplitsQueryError("invalid_input", "splits query: currency cannot be XXX");
      }
    }

    const validCategoryId =
      item.categoryId === undefined || item.categoryId === null
        ? null
        : assertUuid(item.categoryId, "invalid_category_id", "categoryId");
    const validFlowType =
      item.flowType === undefined || item.flowType === null ? null : assertFlowType(item.flowType);
    if (item.note !== undefined && item.note !== null) {
      if (typeof item.note !== "string") {
        throw new SplitsQueryError("invalid_input", "splits query: note must be a string or null");
      }
      if (item.note.includes("\u0000") || hasUnpairedSurrogate(item.note)) {
        throw new SplitsQueryError(
          "invalid_input",
          "splits query: note must not contain NUL characters or unpaired UTF-16 surrogates",
        );
      }
    }

    validated.push({
      ...(validId === undefined ? {} : { id: validId }),
      amountMinor: validAmountMinor,
      ...(validCurrency === undefined ? {} : { currency: validCurrency }),
      categoryId: validCategoryId,
      flowType: validFlowType,
      note: item.note ?? null,
    });
  }

  if (validated.length > 0) {
    minorUnitsFromDriver(runningTotal.toString());
  }

  return validated;
}

/** Lists all Splits of one visible Transaction within a Space ordered by id ascending. */
export async function listSplitsByTransaction(
  db: Db,
  spaceId: string,
  transactionId: string,
): Promise<readonly TransactionSplitRow[]> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const validTransactionId = assertUuid(transactionId, "invalid_transaction_id", "transactionId");
  return db
    .select({
      id: transactionSplits.id,
      spaceId: transactionSplits.spaceId,
      transactionId: transactionSplits.transactionId,
      amountMinor: transactionSplits.amountMinor,
      currency: transactionSplits.currency,
      categoryId: transactionSplits.categoryId,
      flowType: transactionSplits.flowType,
      note: transactionSplits.note,
    })
    .from(transactionSplits)
    .innerJoin(
      transactions,
      combineAnd([
        eq(transactions.spaceId, transactionSplits.spaceId),
        eq(transactions.id, transactionSplits.transactionId),
      ]),
    )
    .where(
      combineAnd([
        eq(transactionSplits.spaceId, validSpaceId),
        eq(transactionSplits.transactionId, validTransactionId),
        visibleTransactionsWhere(),
      ]),
    )
    .orderBy(asc(transactionSplits.id));
}

function toSplitSnapshot(row: TransactionSplitRow): TransactionSplitSnapshot {
  return {
    id: row.id,
    amountMinor: row.amountMinor,
    currency: row.currency,
    categoryId: row.categoryId,
    flowType: row.flowType,
    note: row.note,
  };
}

function compareSplitId(a: { readonly id: string }, b: { readonly id: string }): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function isUnchangedSplitSet(
  existing: readonly TransactionSplitRow[],
  validated: readonly ValidatedSplitItem[],
  parentCurrency: string,
): boolean {
  if (existing.length !== validated.length) {
    return false;
  }
  const withIds: Array<ValidatedSplitItem & { readonly id: string }> = [];
  for (const item of validated) {
    if (item.id === undefined) {
      return false;
    }
    withIds.push({ ...item, id: item.id });
  }
  withIds.sort(compareSplitId);
  for (let i = 0; i < existing.length; i += 1) {
    const prev = existing[i];
    const next = withIds[i];
    if (prev === undefined || next === undefined) {
      return false;
    }
    if (
      prev.id !== next.id ||
      prev.amountMinor !== next.amountMinor ||
      prev.currency !== parentCurrency ||
      prev.categoryId !== next.categoryId ||
      prev.flowType !== next.flowType ||
      prev.note !== next.note
    ) {
      return false;
    }
  }
  return true;
}

/** Atomically replaces a visible Transaction's Split set, returning its reversible `transaction.updated` event when splits change or `events: []` on a no-op (null when hidden or absent). */
export async function replaceTransactionSplits(
  db: Db,
  spaceId: string,
  transactionId: string,
  splits: readonly ReplaceTransactionSplitInput[],
): Promise<ReplaceTransactionSplitsResult | null> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const validTransactionId = assertUuid(transactionId, "invalid_transaction_id", "transactionId");
  const validated = validateSplitInputs(splits);

  return db.transaction(async (tx) => {
    const [parent] = await tx
      .select({
        id: transactions.id,
        amountMinor: transactions.amountMinor,
        currency: transactions.currency,
        lockedFields: transactions.lockedFields,
      })
      .from(transactions)
      .where(
        combineAnd([
          eq(transactions.spaceId, validSpaceId),
          eq(transactions.id, validTransactionId),
          visibleTransactionsWhere(),
        ]),
      )
      .for("update")
      .limit(1);

    if (parent === undefined) {
      return null;
    }

    if (validated.length > 0) {
      for (const item of validated) {
        if (item.currency !== undefined && item.currency !== parent.currency) {
          throw new SplitsQueryError(
            "currency_mismatch",
            "splits query: split currency must match its parent Transaction currency (I12)",
          );
        }
      }
      if (parent.amountMinor === null) {
        throw new SplitsQueryError(
          "amount_not_available",
          "splits query: a Transaction whose amountMinor is not known holds no Split",
        );
      }
      validateTransactionSplitsSum(
        parent.amountMinor,
        validated.map((item) => item.amountMinor),
      );

      const categoryIds = Array.from(
        new Set(validated.flatMap((item) => (item.categoryId === null ? [] : [item.categoryId]))),
      );
      if (categoryIds.length > 0) {
        const accessibleCategories = await tx
          .select({ id: categories.id })
          .from(categories)
          .where(
            combineAnd([
              inArray(categories.id, categoryIds),
              sql`(${or(isNull(categories.spaceId), eq(categories.spaceId, validSpaceId))})`,
            ]),
          );
        if (accessibleCategories.length !== categoryIds.length) {
          throw new SplitsQueryError(
            "invalid_category_id",
            "splits query: categoryId must reference a global Category or one of this Space",
          );
        }
      }
    }

    const splitsPredicate = combineAnd([
      eq(transactionSplits.spaceId, validSpaceId),
      eq(transactionSplits.transactionId, validTransactionId),
    ]);
    const existingSplits = await tx
      .select()
      .from(transactionSplits)
      .where(splitsPredicate)
      .orderBy(asc(transactionSplits.id));

    if (validated.length === 0 && existingSplits.length === 0) {
      return { splits: [], events: [] };
    }
    if (validated.length > 0 && isUnchangedSplitSet(existingSplits, validated, parent.currency)) {
      return { splits: existingSplits, events: [] };
    }

    const deletedSplits = await tx.delete(transactionSplits).where(splitsPredicate).returning();
    const beforeSnapshots = [...deletedSplits].sort(compareSplitId).map(toSplitSnapshot);

    if (validated.length === 0) {
      if (beforeSnapshots.length === 0) {
        return { splits: [], events: [] };
      }
      const event = buildTransactionUpdatedEvent({
        transactionId: validTransactionId,
        diff: [{ field: "splits", old: beforeSnapshots, new: [] }],
        lockedFields: parent.lockedFields,
        undo: {
          transactionId: validTransactionId,
          splits: { before: beforeSnapshots, after: [] },
        },
      });
      return { splits: [], events: [event] };
    }

    const inserted = await tx
      .insert(transactionSplits)
      .values(
        validated.map((item) => ({
          ...(item.id === undefined ? {} : { id: item.id }),
          spaceId: validSpaceId,
          transactionId: validTransactionId,
          amountMinor: item.amountMinor,
          currency: parent.currency,
          categoryId: item.categoryId,
          flowType: item.flowType,
          note: item.note,
        })),
      )
      .returning();

    const sorted = [...inserted].sort(compareSplitId);
    const afterSnapshots = sorted.map(toSplitSnapshot);
    const event = buildTransactionUpdatedEvent({
      transactionId: validTransactionId,
      diff: [{ field: "splits", old: beforeSnapshots, new: afterSnapshots }],
      lockedFields: parent.lockedFields,
      undo: {
        transactionId: validTransactionId,
        splits: { before: beforeSnapshots, after: afterSnapshots },
      },
    });
    return { splits: sorted, events: [event] };
  });
}
