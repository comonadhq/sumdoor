import {
  type AccountRow,
  lockAccount,
  moveAccountHistoryEarlier,
  setAccountCurrentBalance,
} from "@sumdoor/db/queries/accounts";
import type { Db } from "@sumdoor/db/queries/db";
import {
  deleteValuation,
  getLatestValuation,
  getValuation,
  hasFlowAfter,
  hasValuationOnAnotherDay,
  listValuations,
  lockValuation,
  saveValuation,
  type ValuationRow,
} from "@sumdoor/db/queries/valuations";
import { VALUATION_KINDS } from "@sumdoor/db/vocabularies";
import { z } from "zod";

import type { DoorError } from "../../api/errors";
import { today } from "../../api/today";
import { timeZone } from "../access/read-contracts";
import type { DomainEvent } from "../emission";
import {
  ACCOUNT_ID,
  isStorableText,
  LEDGER_DATE,
  MONEY,
  NO_CURRENCY,
  type Refused,
  refused,
  UNDO_STALE,
} from "./accounts";
import { triggerSnapshot, type WriteHooks } from "./snapshot-trigger";

const NOTE_MAX_LENGTH = 500;

const KIND = z.enum(VALUATION_KINDS);

const NOTE = z
  .string()
  .max(NOTE_MAX_LENGTH, { error: `a note has at most ${NOTE_MAX_LENGTH} characters` })
  .refine(isStorableText, { error: "a note is valid text with at least one visible character" });

export const VALUATION = z.object({
  date: z.iso.date(),
  value: MONEY,
  kind: KIND,
  note: z.string().nullable(),
});

type Valuation = z.output<typeof VALUATION>;

export const VALUATIONS_READ = z.object({
  state: z.literal("ready"),
  data: z.object({ asOf: z.iso.date(), valuations: z.array(VALUATION) }),
});

export const VALUATION_SET = z.strictObject({
  id: ACCOUNT_ID,
  date: LEDGER_DATE,
  value: MONEY.strict(),
  kind: KIND,
  note: NOTE.nullable().optional(),
});

type ValuationSet = z.output<typeof VALUATION_SET>;

const STORED = z.strictObject({
  valueMinor: z.int(),
  kind: KIND,
  note: z.string().nullable(),
});

type Stored = z.output<typeof STORED>;

const UNDO_FIELDS = {
  accountId: z.guid(),
  date: z.iso.date(),
  after: STORED,
  currentMinor: z.int().nullable(),
  otherDays: z.boolean(),
};

const REVERT_VALUATION = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("valuation.remove"), before: z.null(), ...UNDO_FIELDS }),
  z.strictObject({ op: z.literal("valuation.restore"), before: STORED, ...UNDO_FIELDS }),
]);

export const VALUATION_UNDO = z
  .object({
    undo: REVERT_VALUATION,
    payload: z.object({ accountId: z.guid(), date: z.iso.date(), value: MONEY, kind: KIND }),
  })
  .refine(
    ({ undo, payload }) =>
      undo.accountId === payload.accountId &&
      undo.date === payload.date &&
      undo.after.valueMinor === payload.value.amountMinor &&
      undo.after.kind === payload.kind,
  );

type ValuationUndo = z.output<typeof REVERT_VALUATION>;

type Applied = { readonly ok: true; readonly events: readonly DomainEvent[] };

export type ValuationWritten = (Applied & { readonly valuation: Valuation }) | Refused;
export type ValuationReverted = Applied | Refused;

const valuationOf = ({ date, valueMinor, currency, kind, note }: ValuationRow): Valuation => ({
  date,
  value: { amountMinor: valueMinor, currency },
  kind,
  note,
});

const storedOf = ({ valueMinor, kind, note }: ValuationRow): Stored => ({ valueMinor, kind, note });

const isSame = (a: Stored, b: Stored) =>
  a.valueMinor === b.valueMinor && a.kind === b.kind && a.note === b.note;

type ValuedAccount = Pick<
  AccountRow,
  "connectionId" | "currency" | "manual" | "historyCompleteFrom"
>;

export function judgeValuation(
  account: ValuedAccount,
  { date, value }: ValuationSet,
  asOf: string,
): DoorError | null {
  if (account.connectionId !== null) {
    return { code: "CONFLICT", reason: "account_has_connection" };
  }
  if (account.currency === NO_CURRENCY) {
    return { code: "BAD_REQUEST", reason: "id: the currency of this Account is not known" };
  }
  if (value.currency !== account.currency) {
    return {
      code: "BAD_REQUEST",
      reason: `value.currency: this Account is kept in ${account.currency}`,
    };
  }
  if (date > asOf) {
    return { code: "BAD_REQUEST", reason: `date: no date after ${asOf}` };
  }
  const start = account.historyCompleteFrom;
  if (!account.manual && start !== null && date < start) {
    return { code: "BAD_REQUEST", reason: `date: no date before ${start}` };
  }
  return null;
}

function anchored<T extends NonNullable<DomainEvent["undo"]> | null>(
  row: ValuationRow,
  undo: T,
): readonly [DomainEvent & { undo: T }] {
  const { accountId, date, valueMinor, currency, kind } = row;
  return [
    {
      event: "valuation.anchored",
      keyParts: [accountId, date],
      payload: { accountId, date, value: { amountMinor: valueMinor, currency }, kind },
      undo,
    },
  ];
}

const dayIn = async (db: Db, spaceId: string) => today(await timeZone(db, spaceId));

export async function readValuations(
  db: Db,
  spaceId: string,
  accountId: string,
): Promise<z.output<typeof VALUATIONS_READ>> {
  const asOf = await dayIn(db, spaceId);
  const rows = await listValuations(db, spaceId, accountId);
  return { state: "ready", data: { asOf, valuations: rows.map(valuationOf) } };
}

export async function setValuation(
  db: Db,
  spaceId: string,
  input: ValuationSet,
  hooks: WriteHooks,
): Promise<ValuationWritten> {
  const { date, value, kind, note = null } = input;
  const account = await lockAccount(db, spaceId, input.id);
  if (account === null) return refused({ code: "FORBIDDEN" });
  const refusal = judgeValuation(account, input, await dayIn(db, spaceId));
  if (refusal !== null) return refused(refusal);

  const { id: accountId, currency } = account;
  const replaced = await getValuation(db, spaceId, accountId, date);
  const otherDays = await hasValuationOnAnotherDay(db, spaceId, accountId, date);
  const row = { spaceId, accountId, date, valueMinor: value.amountMinor, currency, kind, note };
  await saveValuation(db, row);

  const latest = await getLatestValuation(db, spaceId, accountId);
  if (latest?.date === date && !(await hasFlowAfter(db, spaceId, accountId, date))) {
    await setAccountCurrentBalance(db, spaceId, accountId, row.valueMinor);
  }
  if (account.manual) await moveAccountHistoryEarlier(db, spaceId, accountId, date);

  const undo = {
    op: replaced === null ? "valuation.remove" : "valuation.restore",
    accountId,
    date,
    before: replaced === null ? null : storedOf(replaced),
    after: storedOf(row),
    currentMinor: account.currentMinor,
    otherDays,
  };
  await triggerSnapshot(db, spaceId, hooks);
  return { ok: true, valuation: valuationOf(row), events: anchored(row, undo) };
}

async function settleCurrentBalance(
  db: Db,
  { spaceId, id, historyCompleteFrom: start }: AccountRow,
  earlierMinor: number | null,
): Promise<void> {
  const latest = await getLatestValuation(db, spaceId, id);
  if (latest === null) {
    await setAccountCurrentBalance(db, spaceId, id, earlierMinor);
    return;
  }
  const isAnchor = start === null || latest.date >= start;
  if (isAnchor && !(await hasFlowAfter(db, spaceId, id, latest.date))) {
    await setAccountCurrentBalance(db, spaceId, id, latest.valueMinor);
  }
}

async function prepareValuation(db: Db, spaceId: string, undo: ValuationUndo, missing: Refused) {
  const { accountId, date, before, after, otherDays } = undo;
  const account = await lockAccount(db, spaceId, accountId);
  if (!account) return missing;
  const standing = await lockValuation(db, spaceId, accountId, date);
  if (!standing || !isSame(storedOf(standing), after)) return UNDO_STALE;
  if (!before && otherDays && !(await hasValuationOnAnotherDay(db, spaceId, accountId, date)))
    return UNDO_STALE;
  return { ok: true as const, prepared: { account, standing } };
}

export async function checkValuationUndo(
  db: Db,
  spaceId: string,
  { undo, payload }: z.output<typeof VALUATION_UNDO>,
) {
  const checked = await prepareValuation(db, spaceId, undo, UNDO_STALE);
  return checked.ok && checked.prepared.standing.currency === payload.value.currency
    ? checked
    : UNDO_STALE;
}

export async function restoreValuation(
  db: Db,
  spaceId: string,
  { undo }: { undo: ValuationUndo },
  hooks: WriteHooks,
  { account, standing }: { account: AccountRow; standing: ValuationRow },
) {
  const { accountId, date, before, currentMinor } = undo;
  const restored = before === null ? null : { ...standing, ...before };
  if (restored === null) await deleteValuation(db, spaceId, accountId, date);
  else await saveValuation(db, restored);
  if (account.connectionId === null) await settleCurrentBalance(db, account, currentMinor);
  await triggerSnapshot(db, spaceId, hooks);
  return { ok: true as const, events: restored === null ? [] : anchored(restored, null) };
}

export async function revertValuation(
  db: Db,
  spaceId: string,
  undo: unknown,
  hooks: WriteHooks,
): Promise<ValuationReverted> {
  const change = { undo: REVERT_VALUATION.parse(undo) };
  const checked = await prepareValuation(db, spaceId, change.undo, refused({ code: "FORBIDDEN" }));
  return checked.ok ? restoreValuation(db, spaceId, change, hooks, checked.prepared) : checked;
}
