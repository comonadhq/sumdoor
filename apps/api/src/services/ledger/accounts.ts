import { currencies } from "@sumdoor/db";
import {
  accountHasRows,
  type AccountRow,
  AccountsQueryError,
  createAccount,
  getAccountById,
  getAccountSpaceId,
  listAccounts,
  lockAccount,
  updateAccount,
  type UpdateAccountPatch,
} from "@sumdoor/db/queries/accounts";
import type { Db } from "@sumdoor/db/queries/db";
import { lockWallet } from "@sumdoor/db/queries/wallets";
import { ACCOUNT_CLASSIFICATIONS, ACCOUNT_KINDS, type AccountKind } from "@sumdoor/db/vocabularies";
import { createServerTranslator, SOURCE_LOCALE } from "@sumdoor/i18n";
import {
  type AccountChange,
  type AccountField,
  defaultClassification,
  judgeAccountChange,
} from "@sumdoor/ledger/accounts";
import type { Read } from "@sumdoor/permissions/read";
import { eq } from "drizzle-orm";
import { z } from "zod";

import type { DoorError } from "../../api/errors";
import { homeCountry } from "../access/read-contracts";
import type { DomainEvent } from "../emission";
import { accountKindLabels } from "../platform/read-contracts";
import { triggerSnapshot, type WriteHooks } from "./snapshot-trigger";

export const NO_CURRENCY = "XXX";
const VISIBLE_CHARACTER = /[^\s\p{Cc}\p{Cf}\p{Cs}]/u;
const LONE_SURROGATE = /\p{Cs}/u;

export const isStorableText = (text: string) =>
  VISIBLE_CHARACTER.test(text) && !text.includes("\u0000") && !LONE_SURROGATE.test(text);

export const LEDGER_NAME = z
  .string()
  .refine(isStorableText, { error: "a name is valid text with at least one visible character" });

const GUID = z.guid();

export const ACCOUNT_ID = z
  .string()
  .refine((value) => GUID.safeParse(value).success, { error: "an Account id is a UUID" })
  .meta({ description: "The Account id. An MCP tool also takes the name of the Account." });

const CURRENCY = z
  .string()
  .regex(/^[A-Z]{3}$/, { error: "a currency code is three capitals" })
  .refine((code) => code !== NO_CURRENCY, { error: `${NO_CURRENCY} is no Account currency` });

const FIRST_LEDGER_DATE = "1900-01-01";

export const LEDGER_DATE = z.iso
  .date()
  .refine((date) => date >= FIRST_LEDGER_DATE, { error: `no date before ${FIRST_LEDGER_DATE}` });

const KIND = z.enum(ACCOUNT_KINDS);
const CLASSIFICATION = z.enum(ACCOUNT_CLASSIFICATIONS);

export const MONEY = z.object({ amountMinor: z.int(), currency: z.string() });

type Money = z.output<typeof MONEY>;

const FIGURE = z.discriminatedUnion("state", [
  z.object({ state: z.literal("ready"), data: MONEY }),
  z.object({
    state: z.literal("not_available"),
    reason: z.enum(["no_balance", "provider_unsupported"]),
  }),
]) satisfies z.ZodType<Read<Money>>;

type Figure = z.output<typeof FIGURE>;

export const ACCOUNT = z.object({
  id: z.guid(),
  name: z.string(),
  kind: KIND,
  classification: CLASSIFICATION,
  currency: z.string(),
  walletId: z.guid().nullable(),
  connectionId: z.guid().nullable(),
  enabled: z.boolean(),
  manual: z.boolean(),
  openedAt: z.iso.date().nullable(),
  historyCompleteFrom: z.iso.date().nullable(),
  current: FIGURE,
  available: FIGURE,
  creditLimit: FIGURE,
});

export type Account = z.output<typeof ACCOUNT>;

const FIGURES = { current: true, available: true, creditLimit: true } as const;
const ACCOUNT_FACTS = ACCOUNT.omit(FIGURES);
export const ACCOUNT_CHANGED = ACCOUNT.partial(FIGURES);
export const withoutFigures = (account: Account) => ACCOUNT_FACTS.parse(account);

export const ACCOUNT_READ = z.object({ state: z.literal("ready"), data: ACCOUNT });
export const ACCOUNTS_READ = z.object({ state: z.literal("ready"), data: z.array(ACCOUNT) });

export const ACCOUNT_ROW = z.object({ id: ACCOUNT_ID });

export const ACCOUNT_KINDS_READ = z.object({
  state: z.literal("ready"),
  data: z.array(z.object({ kind: KIND, name: z.string() })),
});

export const ACCOUNT_CREATE = z
  .strictObject({
    name: LEDGER_NAME,
    kind: KIND,
    currency: CURRENCY,
    classification: CLASSIFICATION.optional(),
    walletId: z.guid().nullable().optional(),
    openedAt: LEDGER_DATE.nullable().optional(),
    manual: z.boolean().optional(),
  })
  .refine(({ kind, manual }) => kind !== "cash" || manual !== false, {
    path: ["manual"],
    error: "an Account of kind cash is always kept by hand",
  });

const ACCOUNT_CHANGES = z.strictObject({
  name: LEDGER_NAME.optional(),
  walletId: z.guid().nullable().optional(),
  kind: KIND.optional(),
  classification: CLASSIFICATION.optional(),
  enabled: z.boolean().optional(),
}) satisfies z.ZodType<UpdateAccountPatch>;

const CHANGE_FIELD = ACCOUNT_CHANGES.keyof();

export const ACCOUNT_UPDATE = ACCOUNT_CHANGES.extend({ id: ACCOUNT_ID }).refine(
  (input) => CHANGE_FIELD.options.some((field) => input[field] !== undefined),
  { error: `name at least one of ${CHANGE_FIELD.options.join(", ")}` },
);

const UNDO_VALUES = z
  .strictObject({
    name: z.string(),
    wallet_id: z.guid().nullable(),
    kind: KIND,
    classification: CLASSIFICATION,
    enabled: z.boolean(),
  })
  .partial()
  .transform(({ wallet_id: walletId, ...values }): UpdateAccountPatch => ({ ...values, walletId }));

const ACCOUNT_UPDATE_UNDO = z
  .strictObject({
    op: z.literal("account.update"),
    accountId: z.guid(),
    before: UNDO_VALUES,
    after: UNDO_VALUES,
  })
  .refine(
    ({ before, after }) =>
      CHANGE_FIELD.options.some((field) => before[field] !== undefined) &&
      CHANGE_FIELD.options.every((field) =>
        before[field] === undefined
          ? after[field] === undefined
          : after[field] !== undefined && before[field] !== after[field],
      ),
  );

export const ACCOUNT_UNDO = z
  .object({
    undo: ACCOUNT_UPDATE_UNDO,
    payload: z.object({ accountId: z.guid() }),
  })
  .refine(({ undo, payload }) => undo.accountId === payload.accountId);
type AccountUndo = z.output<typeof ACCOUNT_UNDO>["undo"];

export type Refused = { readonly ok: false; readonly refusal: DoorError };

export type AccountWritten =
  | { readonly ok: true; readonly account: Account; readonly events: readonly DomainEvent[] }
  | Refused;

export const refused = (refusal: DoorError): Refused => ({ ok: false, refusal });

export const withNullUndo = (events: readonly DomainEvent[]) =>
  events.map((event) => ({ ...event, undo: null }));

export const UNDO_STALE = refused({ code: "CONFLICT", reason: "undo_stale" });

function figure(
  amountMinor: number | null,
  currency: string,
  absent: Extract<Figure, { state: "not_available" }>["reason"],
): Figure {
  return amountMinor === null
    ? { state: "not_available", reason: absent }
    : { state: "ready", data: { amountMinor, currency } };
}

export function accountOf(row: AccountRow): Account {
  const { currency } = row;
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    classification: row.classification,
    currency,
    walletId: row.walletId,
    connectionId: row.connectionId,
    enabled: row.enabled,
    manual: row.manual,
    openedAt: row.openedAt,
    historyCompleteFrom: row.historyCompleteFrom,
    current: figure(currency === NO_CURRENCY ? null : row.currentMinor, currency, "no_balance"),
    available: figure(row.availableMinor, currency, "provider_unsupported"),
    creditLimit: figure(row.creditLimitMinor, currency, "provider_unsupported"),
  };
}

export async function spaceOfAccount(
  db: Db,
  { id }: z.output<typeof ACCOUNT_ROW>,
): Promise<string | undefined> {
  return (await getAccountSpaceId(db, id)) ?? undefined;
}

export async function readAccounts(
  db: Db,
  spaceId: string,
): Promise<z.output<typeof ACCOUNTS_READ>> {
  return { state: "ready", data: (await listAccounts(db, spaceId)).map(accountOf) };
}

const t = createServerTranslator({ locale: SOURCE_LOCALE, namespace: "ledger" });

const KIND_WORDS: Readonly<Record<AccountKind, string>> = {
  checking: t("kind.checking"),
  savings: t("kind.savings"),
  credit_card: t("kind.creditCard"),
  loan: t("kind.loan"),
  mortgage: t("kind.mortgage"),
  investment: t("kind.investment"),
  crypto: t("kind.crypto"),
  ewallet: t("kind.ewallet"),
  cash: t("kind.cash"),
  property: t("kind.property"),
  vehicle: t("kind.vehicle"),
  pension: t("kind.pension"),
  other: t("kind.other"),
};

export async function readAccountKinds(
  db: Db,
  spaceId: string,
): Promise<z.output<typeof ACCOUNT_KINDS_READ>> {
  const country = await homeCountry(db, spaceId);
  const stored = country === null ? [] : await accountKindLabels(db, country);
  const names = new Map(stored.map(({ kind, labels }) => [kind, labels[SOURCE_LOCALE]]));
  return {
    state: "ready",
    data: ACCOUNT_KINDS.map((kind) => ({ kind, name: names.get(kind) ?? KIND_WORDS[kind] })),
  };
}

export async function readAccount(db: Db, spaceId: string, id: string): Promise<Account | null> {
  const row = await getAccountById(db, spaceId, id);
  return row === null ? null : accountOf(row);
}

async function writeRefusingUnknownWallet(
  write: () => Promise<AccountWritten>,
): Promise<AccountWritten> {
  try {
    return await write();
  } catch (error) {
    if (error instanceof AccountsQueryError && error.code === "invalid_wallet_id") {
      return refused({
        code: "BAD_REQUEST",
        reason: "walletId: no Wallet of this Space has this id",
      });
    }
    throw error;
  }
}

async function isCurrency(db: Db, code: string): Promise<boolean> {
  const found = await db
    .select({ code: currencies.code })
    .from(currencies)
    .where(eq(currencies.code, code));
  return found.length === 1;
}

export async function createManualAccount(
  db: Db,
  spaceId: string,
  input: z.output<typeof ACCOUNT_CREATE>,
): Promise<AccountWritten> {
  if (!(await isCurrency(db, input.currency))) {
    return refused({ code: "BAD_REQUEST", reason: "currency: unknown currency" });
  }
  const manual = input.manual ?? input.kind === "cash";
  return writeRefusingUnknownWallet(async () => {
    const { account, events } = await createAccount(db, spaceId, {
      ...input,
      classification: input.classification ?? defaultClassification(input.kind),
      manual,
      historyCompleteFrom: manual ? input.openedAt : null,
    });
    return { ok: true, account: accountOf(account), events };
  });
}

function changeOf(stored: AccountRow, patch: UpdateAccountPatch): AccountChange {
  const fields: AccountField[] = CHANGE_FIELD.options.filter(
    (field) => patch[field] !== undefined && patch[field] !== stored[field],
  );
  return { fields, becomesCash: fields.includes("kind") && patch.kind === "cash" };
}

async function accountRefusal(db: Db, stored: AccountRow, patch: UpdateAccountPatch) {
  const { refusal } = judgeAccountChange(
    {
      connectionFed: stored.connectionId !== null,
      manual: stored.manual,
      hasRows: await accountHasRows(db, stored.spaceId, stored.id),
    },
    changeOf(stored, patch),
  );
  return refusal === null ? null : refused({ code: "CONFLICT", reason: refusal });
}

function writeAccountChange(
  db: Db,
  spaceId: string,
  id: string,
  patch: UpdateAccountPatch,
  hooks: WriteHooks,
) {
  return writeRefusingUnknownWallet(async () => {
    const updated = await updateAccount(db, spaceId, id, patch);
    if (updated === null) return refused({ code: "FORBIDDEN" });
    if (patch.enabled === true) await triggerSnapshot(db, spaceId, hooks);
    return { ok: true, account: accountOf(updated.account), events: updated.events };
  });
}

export async function changeAccount(
  db: Db,
  spaceId: string,
  id: string,
  patch: UpdateAccountPatch,
  hooks: WriteHooks,
): Promise<AccountWritten> {
  const stored = await lockAccount(db, spaceId, id);
  if (stored === null) return refused({ code: "FORBIDDEN" });
  return (
    (await accountRefusal(db, stored, patch)) ?? writeAccountChange(db, spaceId, id, patch, hooks)
  );
}

export async function checkAccountUndo(db: Db, spaceId: string, { undo }: { undo: AccountUndo }) {
  const { accountId, before, after } = undo;
  const stored = await lockAccount(db, spaceId, accountId);
  if (!stored || changeOf(stored, after).fields.length > 0) return UNDO_STALE;
  if (before.walletId && !(await lockWallet(db, spaceId, before.walletId))) return UNDO_STALE;
  return (await accountRefusal(db, stored, before)) ?? { ok: true as const, prepared: null };
}

export async function restoreAccount(
  db: Db,
  spaceId: string,
  { undo }: { undo: AccountUndo },
  hooks: WriteHooks,
) {
  const reverted = await writeAccountChange(db, spaceId, undo.accountId, undo.before, hooks);
  return reverted.ok ? { ...reverted, events: withNullUndo(reverted.events) } : UNDO_STALE;
}

export async function revertAccountChange(
  db: Db,
  spaceId: string,
  undo: unknown,
  hooks: WriteHooks,
): Promise<AccountWritten> {
  const change = { undo: ACCOUNT_UPDATE_UNDO.parse(undo) };
  const checked = await checkAccountUndo(db, spaceId, change);
  return checked.ok ? restoreAccount(db, spaceId, change, hooks) : checked;
}
