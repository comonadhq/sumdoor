import { and, asc, eq, getTableColumns, isNotNull, or, type SQL, sql } from "drizzle-orm";

import {
  accountBalancesDaily,
  accounts,
  currencies,
  transactions,
  valuations,
  wallets,
} from "../schema";
import { safeIntegerFromDriver } from "../types";
import {
  ACCOUNT_CLASSIFICATIONS,
  ACCOUNT_KINDS,
  type AccountClassification,
  type AccountKind,
} from "../vocabularies";
import type { Db } from "./db";
import type { DomainEvent, JsonObject, JsonValue } from "./events";
import { normalizeSearchQuery, visibleTransactionsWhere } from "./transactions";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const CURRENCY_PATTERN = /^[A-Za-z]{3}$/;
const NON_BLANK_PATTERN = /\S/;

const ACCOUNT_KIND_SET = new Set<string>(ACCOUNT_KINDS);
const ACCOUNT_CLASSIFICATION_SET = new Set<string>(ACCOUNT_CLASSIFICATIONS);

export type AccountsQueryErrorCode =
  | "invalid_space_id"
  | "invalid_account_id"
  | "invalid_wallet_id"
  | "invalid_input"
  | "invalid_patch";

export class AccountsQueryError extends RangeError {
  override readonly name = "AccountsQueryError";

  constructor(
    readonly code: AccountsQueryErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export type AccountRow = typeof accounts.$inferSelect;

export type CreateAccountInput = {
  readonly id?: string;
  readonly walletId?: string | null;
  readonly name: string;
  readonly kind: AccountKind;
  readonly classification: AccountClassification;
  readonly currency: string;
  readonly manual?: boolean;
  readonly openedAt?: string | null;
  readonly historyCompleteFrom?: string | null;
};

export type UpdateAccountPatch = {
  readonly name?: string;
  readonly walletId?: string | null;
  readonly kind?: AccountKind;
  readonly classification?: AccountClassification;
  readonly enabled?: boolean;
};

export type CreateAccountResult = {
  readonly account: AccountRow;
  readonly events: readonly [DomainEvent];
};

export type UpdateAccountResult = {
  readonly account: AccountRow;
  readonly events: readonly [] | readonly [DomainEvent];
};

const PATCH_KEY_TO_COLUMN = {
  name: "name",
  walletId: "wallet_id",
  kind: "kind",
  classification: "classification",
  enabled: "enabled",
} as const satisfies Record<keyof UpdateAccountPatch, string>;
const UPDATABLE_ACCOUNT_KEYS = new Set<string>(Object.keys(PATCH_KEY_TO_COLUMN));

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

function assertNonBlankName(value: unknown, code: AccountsQueryErrorCode): string {
  if (typeof value !== "string" || !NON_BLANK_PATTERN.test(value)) {
    throw new AccountsQueryError(code, "accounts query: name must be a non-blank string");
  }
  if (value.includes("\u0000") || hasUnpairedSurrogate(value)) {
    throw new AccountsQueryError(
      code,
      "accounts query: name must not contain NUL characters or unpaired UTF-16 surrogates",
    );
  }
  return value;
}

function assertUuid(value: unknown, code: AccountsQueryErrorCode, label: string): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    throw new AccountsQueryError(code, `accounts query: ${label} must be a UUID`);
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

function assertNullableCalendarDate(
  value: unknown,
  code: AccountsQueryErrorCode,
  label: string,
): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || !isCalendarDate(value)) {
    throw new AccountsQueryError(
      code,
      `accounts query: ${label} must be a valid YYYY-MM-DD calendar date or null`,
    );
  }
  return value;
}

function assertAccountKind(value: unknown, code: AccountsQueryErrorCode): AccountKind {
  if (typeof value !== "string" || !ACCOUNT_KIND_SET.has(value)) {
    throw new AccountsQueryError(code, "accounts query: unknown account kind");
  }
  for (const kind of ACCOUNT_KINDS) {
    if (kind === value) return kind;
  }
  throw new AccountsQueryError(code, "accounts query: unknown account kind");
}

function assertAccountClassification(
  value: unknown,
  code: AccountsQueryErrorCode,
): AccountClassification {
  if (typeof value !== "string" || !ACCOUNT_CLASSIFICATION_SET.has(value)) {
    throw new AccountsQueryError(code, "accounts query: unknown account classification");
  }
  for (const classification of ACCOUNT_CLASSIFICATIONS) {
    if (classification === value) return classification;
  }
  throw new AccountsQueryError(code, "accounts query: unknown account classification");
}

function combineAnd(conditions: readonly [SQL, ...SQL[]]): SQL {
  return sql.join([...conditions], sql` and `);
}

async function assertWalletInSpace(tx: Db, spaceId: string, walletId: string): Promise<void> {
  const [wallet] = await tx
    .select({ id: wallets.id })
    .from(wallets)
    .where(combineAnd([eq(wallets.spaceId, spaceId), eq(wallets.id, walletId)]))
    .for("share")
    .limit(1);
  if (wallet === undefined) {
    throw new AccountsQueryError(
      "invalid_wallet_id",
      "accounts query: walletId does not belong to this Space",
    );
  }
}

/** Lists every Account of one Space (enabled and disabled) ordered by name case-insensitively and then by id. */
export async function listAccounts(db: Db, spaceId: string): Promise<readonly AccountRow[]> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  return db
    .select()
    .from(accounts)
    .where(eq(accounts.spaceId, validSpaceId))
    .orderBy(...accountOrder());
}

const accountOrder = () => [sql`lower(${accounts.name}) asc`, asc(accounts.id)];

export async function searchAccounts(db: Db, spaceId: string, query: string, limit: number) {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const needle = sql`btrim(lower(util.immutable_unaccent(${normalizeSearchQuery(query)})))`;
  const contains = (name: typeof accounts.name | typeof wallets.name) =>
    sql`strpos(lower(util.immutable_unaccent(${name})), ${needle}) > 0`;
  return db
    .select(getTableColumns(accounts))
    .from(accounts)
    .leftJoin(
      wallets,
      and(eq(wallets.spaceId, accounts.spaceId), eq(wallets.id, accounts.walletId)),
    )
    .where(
      and(
        eq(accounts.spaceId, validSpaceId),
        sql`length(${needle}) > 0`,
        or(contains(accounts.name), contains(wallets.name)),
      ),
    )
    .orderBy(...accountOrder())
    .limit(limit);
}

/** Reads one Account of a Space by id, preserving stored balance sign and null amounts (I7). */
export async function getAccountById(
  db: Db,
  spaceId: string,
  accountId: string,
): Promise<AccountRow | null> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const validAccountId = assertUuid(accountId, "invalid_account_id", "accountId");
  const [row] = await db
    .select()
    .from(accounts)
    .where(combineAnd([eq(accounts.spaceId, validSpaceId), eq(accounts.id, validAccountId)]))
    .limit(1);
  return row ?? null;
}

/** Reads which Space owns an Account, for the row check of a service role; an unknown id gives null. */
export async function getAccountSpaceId(db: Db, accountId: string): Promise<string | null> {
  const validAccountId = assertUuid(accountId, "invalid_account_id", "accountId");
  const [row] = await db
    .select({ spaceId: accounts.spaceId })
    .from(accounts)
    .where(eq(accounts.id, validAccountId))
    .limit(1);
  return row?.spaceId ?? null;
}

/** Locks one Account. The default also blocks inserts that reference the Account. */
export async function lockAccount(
  tx: Db,
  spaceId: string,
  accountId: string,
  strength: "update" | "no key update" = "update",
): Promise<AccountRow | null> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const validAccountId = assertUuid(accountId, "invalid_account_id", "accountId");
  const [row] = await tx
    .select()
    .from(accounts)
    .where(combineAnd([eq(accounts.spaceId, validSpaceId), eq(accounts.id, validAccountId)]))
    .for(strength)
    .limit(1);
  return row ?? null;
}

export type LinkCandidate = {
  readonly accountId: string;
  readonly connectionId: string | null;
  readonly walletInstitutionId: string | null;
  readonly providerAccountId: string | null;
  readonly persistentAccountId: string | null;
  readonly mask: string | null;
  readonly currency: string;
  readonly kind: AccountKind;
  readonly classification: AccountClassification;
  readonly name: string;
  readonly enabled: boolean;
  readonly manual: boolean;
  readonly syncFromDateDefault: string | null;
};

/** Lists every Account of one Space with its identity columns and the day after its latest visible Transaction that an Import or a Provider gave. */
export async function listLinkCandidates(
  db: Db,
  spaceId: string,
): Promise<readonly LinkCandidate[]> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const fed = db
    .select({
      accountId: transactions.accountId,
      nextDate: sql<string | null>`(max(${transactions.bookedDate}) + 1)::text`.as("next_date"),
    })
    .from(transactions)
    .where(
      combineAnd([
        eq(transactions.spaceId, validSpaceId),
        visibleTransactionsWhere(),
        sql`${or(isNotNull(transactions.importBatchId), isNotNull(transactions.providerTxnId))}`,
      ]),
    )
    .groupBy(transactions.accountId)
    .as("fed");
  return db
    .select({
      accountId: accounts.id,
      connectionId: accounts.connectionId,
      walletInstitutionId: wallets.institutionId,
      providerAccountId: accounts.providerAccountId,
      persistentAccountId: accounts.persistentAccountId,
      mask: accounts.mask,
      currency: accounts.currency,
      kind: accounts.kind,
      classification: accounts.classification,
      name: accounts.name,
      enabled: accounts.enabled,
      manual: accounts.manual,
      syncFromDateDefault: fed.nextDate,
    })
    .from(accounts)
    .leftJoin(
      wallets,
      combineAnd([eq(wallets.spaceId, accounts.spaceId), eq(wallets.id, accounts.walletId)]),
    )
    .leftJoin(fed, eq(fed.accountId, accounts.id))
    .where(eq(accounts.spaceId, validSpaceId))
    .orderBy(sql`lower(${accounts.name}) asc`, asc(accounts.id));
}

export type AccountFigure = {
  readonly accountId: string;
  readonly name: string;
  readonly kind: AccountKind;
  readonly wrapperCode: string | null;
  readonly currency: string;
  readonly exponent: number;
  readonly classification: AccountClassification;
  readonly enabled: boolean;
  readonly currentMinor: number | null;
  readonly historyCompleteFrom: string | null;
};

/** Lists the current balance of every Account of one Space with the exponent of its currency, by id. */
export async function listAccountFigures(
  db: Db,
  spaceId: string,
): Promise<readonly AccountFigure[]> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  return db
    .select({
      accountId: accounts.id,
      name: accounts.name,
      kind: accounts.kind,
      wrapperCode: accounts.wrapperCode,
      currency: accounts.currency,
      exponent: currencies.exponent,
      classification: accounts.classification,
      enabled: accounts.enabled,
      currentMinor: accounts.currentMinor,
      historyCompleteFrom: accounts.historyCompleteFrom,
    })
    .from(accounts)
    .innerJoin(currencies, eq(currencies.code, accounts.currency))
    .where(eq(accounts.spaceId, validSpaceId))
    .orderBy(asc(accounts.id));
}

/** Counts every Account of one Space (enabled and disabled) inside the safe-integer guard. */
export async function countAccounts(db: Db, spaceId: string): Promise<number> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const [row] = await db
    .select({
      total: sql<number>`count(*)`.mapWith(safeIntegerFromDriver),
    })
    .from(accounts)
    .where(eq(accounts.spaceId, validSpaceId));
  return row?.total ?? 0;
}

/** Reports whether an Account in a Space has any Transaction (hidden included), Valuation, or Daily balance row. */
export async function accountHasRows(db: Db, spaceId: string, accountId: string): Promise<boolean> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const validAccountId = assertUuid(accountId, "invalid_account_id", "accountId");
  const rows = await db.execute(sql`select (
    exists (
      select 1 from ${transactions}
      where ${transactions.spaceId} = ${validSpaceId}
        and ${transactions.accountId} = ${validAccountId}
    )
    or exists (
      select 1 from ${valuations}
      where ${valuations.spaceId} = ${validSpaceId}
        and ${valuations.accountId} = ${validAccountId}
    )
    or exists (
      select 1 from ${accountBalancesDaily}
      where ${accountBalancesDaily.spaceId} = ${validSpaceId}
        and ${accountBalancesDaily.accountId} = ${validAccountId}
    )
  ) as has_rows`);
  return rows[0]?.has_rows === true;
}

/** Creates an Account in one Space with null initial balances and returns its `account.created` event (undo null). */
export async function createAccount(
  db: Db,
  spaceId: string,
  input: CreateAccountInput,
): Promise<CreateAccountResult> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  if (!isRecord(input)) {
    throw new AccountsQueryError("invalid_input", "accounts query: input must be an object");
  }
  const validId =
    input.id === undefined ? undefined : assertUuid(input.id, "invalid_account_id", "id");
  const validWalletId =
    input.walletId === undefined || input.walletId === null
      ? null
      : assertUuid(input.walletId, "invalid_wallet_id", "walletId");
  const validName = assertNonBlankName(input.name, "invalid_input");
  const validKind = assertAccountKind(input.kind, "invalid_input");
  const validClassification = assertAccountClassification(input.classification, "invalid_input");
  if (typeof input.currency !== "string" || !CURRENCY_PATTERN.test(input.currency)) {
    throw new AccountsQueryError(
      "invalid_input",
      "accounts query: currency must be a 3-letter ISO code",
    );
  }
  const validCurrency = input.currency.toUpperCase();
  if (input.manual !== undefined && typeof input.manual !== "boolean") {
    throw new AccountsQueryError("invalid_input", "accounts query: manual must be a boolean");
  }
  const validManual = input.manual ?? false;
  const validOpenedAt =
    input.openedAt === undefined
      ? null
      : assertNullableCalendarDate(input.openedAt, "invalid_input", "openedAt");
  const validHistoryCompleteFrom =
    input.historyCompleteFrom === undefined
      ? null
      : assertNullableCalendarDate(
          input.historyCompleteFrom,
          "invalid_input",
          "historyCompleteFrom",
        );

  return db.transaction(async (tx) => {
    if (validWalletId !== null) {
      await assertWalletInSpace(tx, validSpaceId, validWalletId);
    }
    const baseValues = {
      spaceId: validSpaceId,
      walletId: validWalletId,
      name: validName,
      kind: validKind,
      classification: validClassification,
      currency: validCurrency,
      manual: validManual,
      openedAt: validOpenedAt,
      historyCompleteFrom: validHistoryCompleteFrom,
    };
    const values = validId === undefined ? baseValues : { id: validId, ...baseValues };
    const [created] = await tx.insert(accounts).values(values).returning();
    if (created === undefined) {
      throw new Error("accounts query: expected inserted account row");
    }
    const event: DomainEvent = {
      event: "account.created",
      keyParts: [created.id],
      payload: {
        accountId: created.id,
        walletId: created.walletId,
        kind: created.kind,
        classification: created.classification,
        currency: created.currency,
        manual: created.manual,
      },
      undo: null,
    };
    return { account: created, events: [event] };
  });
}

/** Updates name, walletId, kind, classification, or enabled on one Account under a row lock and returns its reversible `account.updated` event when a value changes (I12). */
export async function updateAccount(
  db: Db,
  spaceId: string,
  accountId: string,
  patch: UpdateAccountPatch,
): Promise<UpdateAccountResult | null> {
  const validSpaceId = assertUuid(spaceId, "invalid_space_id", "spaceId");
  const validAccountId = assertUuid(accountId, "invalid_account_id", "accountId");
  if (!isRecord(patch)) {
    throw new AccountsQueryError("invalid_patch", "accounts query: patch must be an object");
  }
  for (const key of Object.keys(patch)) {
    if (!UPDATABLE_ACCOUNT_KEYS.has(key)) {
      throw new AccountsQueryError(
        "invalid_patch",
        `accounts query: field "${key}" cannot be updated`,
      );
    }
  }

  const updates: {
    name?: string;
    walletId?: string | null;
    kind?: AccountKind;
    classification?: AccountClassification;
    enabled?: boolean;
  } = {};
  let requestedFieldCount = 0;

  if (patch.name !== undefined) {
    updates.name = assertNonBlankName(patch.name, "invalid_patch");
    requestedFieldCount += 1;
  }
  if (patch.walletId !== undefined) {
    updates.walletId =
      patch.walletId === null ? null : assertUuid(patch.walletId, "invalid_wallet_id", "walletId");
    requestedFieldCount += 1;
  }
  if (patch.kind !== undefined) {
    updates.kind = assertAccountKind(patch.kind, "invalid_patch");
    requestedFieldCount += 1;
  }
  if (patch.classification !== undefined) {
    updates.classification = assertAccountClassification(patch.classification, "invalid_patch");
    requestedFieldCount += 1;
  }
  if (patch.enabled !== undefined) {
    if (typeof patch.enabled !== "boolean") {
      throw new AccountsQueryError("invalid_patch", "accounts query: enabled must be a boolean");
    }
    updates.enabled = patch.enabled;
    requestedFieldCount += 1;
  }

  if (requestedFieldCount === 0) {
    throw new AccountsQueryError(
      "invalid_patch",
      "accounts query: patch must specify at least one updatable field",
    );
  }

  return db.transaction(async (tx) => {
    if (updates.walletId !== undefined && updates.walletId !== null) {
      await assertWalletInSpace(tx, validSpaceId, updates.walletId);
    }
    const predicate = combineAnd([
      eq(accounts.spaceId, validSpaceId),
      eq(accounts.id, validAccountId),
    ]);
    const [existing] = await tx
      .select()
      .from(accounts)
      .where(predicate)
      .for("no key update")
      .limit(1);
    if (existing === undefined) {
      return null;
    }

    const effectiveUpdates: {
      name?: string;
      walletId?: string | null;
      kind?: AccountKind;
      classification?: AccountClassification;
      enabled?: boolean;
    } = {};
    const changedFields: string[] = [];

    if (updates.name !== undefined && updates.name !== existing.name) {
      effectiveUpdates.name = updates.name;
      changedFields.push(PATCH_KEY_TO_COLUMN.name);
    }
    if (updates.walletId !== undefined && updates.walletId !== existing.walletId) {
      effectiveUpdates.walletId = updates.walletId;
      changedFields.push(PATCH_KEY_TO_COLUMN.walletId);
    }
    if (updates.kind !== undefined && updates.kind !== existing.kind) {
      effectiveUpdates.kind = updates.kind;
      changedFields.push(PATCH_KEY_TO_COLUMN.kind);
    }
    if (
      updates.classification !== undefined &&
      updates.classification !== existing.classification
    ) {
      effectiveUpdates.classification = updates.classification;
      changedFields.push(PATCH_KEY_TO_COLUMN.classification);
    }
    if (updates.enabled !== undefined && updates.enabled !== existing.enabled) {
      effectiveUpdates.enabled = updates.enabled;
      changedFields.push(PATCH_KEY_TO_COLUMN.enabled);
    }

    if (changedFields.length === 0) {
      return { account: existing, events: [] };
    }

    const [updated] = await tx.update(accounts).set(effectiveUpdates).where(predicate).returning();
    if (updated === undefined) {
      throw new Error("accounts query: expected updated account row");
    }

    const before: Record<string, JsonValue> = {};
    const after: Record<string, JsonValue> = {};
    if (effectiveUpdates.name !== undefined) {
      before[PATCH_KEY_TO_COLUMN.name] = existing.name;
      after[PATCH_KEY_TO_COLUMN.name] = updated.name;
    }
    if (effectiveUpdates.walletId !== undefined) {
      before[PATCH_KEY_TO_COLUMN.walletId] = existing.walletId;
      after[PATCH_KEY_TO_COLUMN.walletId] = updated.walletId;
    }
    if (effectiveUpdates.kind !== undefined) {
      before[PATCH_KEY_TO_COLUMN.kind] = existing.kind;
      after[PATCH_KEY_TO_COLUMN.kind] = updated.kind;
    }
    if (effectiveUpdates.classification !== undefined) {
      before[PATCH_KEY_TO_COLUMN.classification] = existing.classification;
      after[PATCH_KEY_TO_COLUMN.classification] = updated.classification;
    }
    if (effectiveUpdates.enabled !== undefined) {
      before[PATCH_KEY_TO_COLUMN.enabled] = existing.enabled;
      after[PATCH_KEY_TO_COLUMN.enabled] = updated.enabled;
    }
    const beforeSnapshot: JsonObject = before;
    const afterSnapshot: JsonObject = after;
    const event: DomainEvent = {
      event: "account.updated",
      keyParts: [updated.id],
      payload: {
        accountId: updated.id,
        fields: changedFields,
      },
      undo: {
        op: "account.update",
        accountId: updated.id,
        before: beforeSnapshot,
        after: afterSnapshot,
      },
    };
    return { account: updated, events: [event] };
  });
}

function ownAccount(spaceId: string, accountId: string): SQL {
  return combineAnd([
    eq(accounts.spaceId, assertUuid(spaceId, "invalid_space_id", "spaceId")),
    eq(accounts.id, assertUuid(accountId, "invalid_account_id", "accountId")),
  ]);
}

/** Writes the current balance of one Account in its own currency; null where no figure is known (I7). */
export async function setAccountCurrentBalance(
  tx: Db,
  spaceId: string,
  accountId: string,
  currentMinor: number | null,
): Promise<void> {
  await tx.update(accounts).set({ currentMinor }).where(ownAccount(spaceId, accountId));
}

/** Starts the complete history of one Account at a date, unless the stored start is that date or earlier. */
export async function moveAccountHistoryEarlier(
  tx: Db,
  spaceId: string,
  accountId: string,
  date: string,
): Promise<void> {
  const validDate = assertNullableCalendarDate(date, "invalid_input", "date");
  await tx
    .update(accounts)
    .set({ historyCompleteFrom: validDate })
    .where(
      combineAnd([
        ownAccount(spaceId, accountId),
        sql`(${accounts.historyCompleteFrom} is null or ${accounts.historyCompleteFrom} > ${validDate})`,
      ]),
    );
}
