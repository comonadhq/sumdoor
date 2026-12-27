import { getAccountById } from "@sumdoor/db/queries/accounts";
import {
  type AccountOnDay,
  hasDailyBalance,
  listAccountBalances,
  listAccountsOnDay,
} from "@sumdoor/db/queries/balances";
import type { Db } from "@sumdoor/db/queries/db";
import { ACCOUNT_BALANCE_SOURCES } from "@sumdoor/db/vocabularies";
import { yearBefore } from "@sumdoor/ledger/balances";
import type { Read } from "@sumdoor/permissions/read";
import { z } from "zod";

import type { DoorError } from "../../api/errors";
import { today } from "../../api/today";
import { timeZone } from "../access/read-contracts";
import { ACCOUNT_ID, LEDGER_DATE, MONEY, type Refused, refused } from "./accounts";

const ABSENT_REASONS = ["no_balance", "history_shallow"] as const;
type AbsentReason = (typeof ABSENT_REASONS)[number];

const REASON = z.enum(ABSENT_REASONS);
const SOURCE = z.enum(ACCOUNT_BALANCE_SOURCES);

const ACCOUNT_ON_DAY = z.object({
  accountId: z.guid(),
  balance: z.discriminatedUnion("state", [
    z.object({ state: z.literal("ready"), data: MONEY }),
    z.object({ state: z.literal("not_available"), reason: REASON }),
  ]),
  source: SOURCE.optional(),
});

type AccountBalance = z.output<typeof ACCOUNT_ON_DAY>;

const BALANCES = z.object({ date: z.iso.date(), accounts: z.array(ACCOUNT_ON_DAY) });

const HISTORY = z.object({
  accountId: z.guid(),
  from: z.iso.date(),
  to: z.iso.date(),
  days: z.array(z.object({ date: z.iso.date(), balance: MONEY, source: SOURCE })),
});

const PARTIAL = {
  state: z.literal("partial"),
  completeFrom: z.iso.date().optional(),
  reason: REASON,
  detail: z.string().optional(),
};
const NOT_AVAILABLE = z.object({
  state: z.literal("not_available"),
  reason: REASON,
  detail: z.string().optional(),
});

export const BALANCES_READ = z.discriminatedUnion("state", [
  z.object({ state: z.literal("ready"), data: BALANCES }),
  z.object({ ...PARTIAL, data: BALANCES }),
  NOT_AVAILABLE,
  z.object({ state: z.literal("empty") }),
]) satisfies z.ZodType<Read<z.output<typeof BALANCES>>>;

export const HISTORY_READ = z.discriminatedUnion("state", [
  z.object({ state: z.literal("ready"), data: HISTORY }),
  z.object({ ...PARTIAL, data: HISTORY }),
  NOT_AVAILABLE,
]) satisfies z.ZodType<Read<z.output<typeof HISTORY>>>;

export const BALANCES_QUERY = z.strictObject({ date: LEDGER_DATE.optional() });

export const HISTORY_QUERY = z.strictObject({
  id: ACCOUNT_ID,
  from: LEDGER_DATE.optional(),
  to: LEDGER_DATE.optional(),
});

type BalancesRead = z.output<typeof BALANCES_READ>;
type HistoryRead = z.output<typeof HISTORY_READ>;
type Answered<R> = { readonly ok: true; readonly read: R } | Refused;

const badDate = (reason: string): DoorError => ({ code: "BAD_REQUEST", reason });

const dayIn = async (db: Db, spaceId: string) => today(await timeZone(db, spaceId));

function causeOf(reasons: readonly AbsentReason[]) {
  const counted = ABSENT_REASONS.map((reason) => ({
    reason,
    count: reasons.filter((found) => found === reason).length,
  })).filter(({ count }) => count > 0);
  const [first] = counted;
  return first === undefined
    ? null
    : {
        reason: first.reason,
        detail: counted.map(({ reason, count }) => `${reason}: ${count}`).join(", "),
      };
}

function accountOnDay(row: AccountOnDay, date: string): AccountBalance {
  const { accountId, balanceMinor, currency, source, historyCompleteFrom: start } = row;
  if (balanceMinor !== null && source !== null) {
    const data = { amountMinor: balanceMinor, currency };
    return { accountId, balance: { state: "ready", data }, source };
  }
  const isShallow = row.hasDailyBalance && (start === null || date < start);
  const reason = isShallow ? "history_shallow" : "no_balance";
  return { accountId, balance: { state: "not_available", reason } };
}

function latestStartWhereEachHasOne(rows: readonly AccountOnDay[]): string | undefined {
  const starts = rows.flatMap(({ historyCompleteFrom: start }) => (start === null ? [] : [start]));
  return starts.length === rows.length ? starts.sort().at(-1) : undefined;
}

export function balancesOnDay(rows: readonly AccountOnDay[], date: string): BalancesRead {
  if (rows.length === 0) return { state: "empty" };
  const accounts = rows.map((row) => accountOnDay(row, date));
  const cause = causeOf(
    accounts.flatMap(({ balance }) => (balance.state === "ready" ? [] : [balance.reason])),
  );
  if (cause === null) return { state: "ready", data: { date, accounts } };
  if (accounts.every(({ balance }) => balance.state !== "ready")) {
    return { state: "not_available", ...cause };
  }
  const completeFrom = latestStartWhereEachHasOne(rows);
  return {
    state: "partial",
    data: { date, accounts },
    ...(completeFrom === undefined ? {} : { completeFrom }),
    ...cause,
  };
}

export async function readBalances(
  db: Db,
  spaceId: string,
  query: z.output<typeof BALANCES_QUERY>,
): Promise<Answered<BalancesRead>> {
  const asOf = await dayIn(db, spaceId);
  const date = query.date ?? asOf;
  if (date > asOf) return refused(badDate(`date: no date after ${asOf}`));
  return { ok: true, read: balancesOnDay(await listAccountsOnDay(db, spaceId, date), date) };
}

export async function readHistory(
  db: Db,
  spaceId: string,
  query: z.output<typeof HISTORY_QUERY>,
): Promise<Answered<HistoryRead>> {
  const asOf = await dayIn(db, spaceId);
  const to = query.to ?? asOf;
  const from = query.from ?? yearBefore(to);
  if (to > asOf) return refused(badDate(`to: no date after ${asOf}`));
  if (from > to) return refused(badDate(`from: no date after ${to}`));
  const account = await getAccountById(db, spaceId, query.id);
  if (account === null) return refused({ code: "FORBIDDEN" });
  const { id: accountId, currency, historyCompleteFrom: start } = account;

  const absent = (reason: AbsentReason): Answered<HistoryRead> => ({
    ok: true,
    read: { state: "not_available", reason, detail: `${reason}: 1` },
  });
  if (!(await hasDailyBalance(db, spaceId, accountId))) return absent("no_balance");
  if (start !== null && to < start) return absent("history_shallow");

  const rows = await listAccountBalances(db, spaceId, accountId, { from, to });
  const days = rows.map(({ date, balanceMinor, source }) => ({
    date,
    balance: { amountMinor: balanceMinor, currency },
    source,
  }));
  const data = { accountId, from, to, days };
  if (start !== null && from >= start) return { ok: true, read: { state: "ready", data } };
  return {
    ok: true,
    read: {
      state: "partial",
      data,
      ...(start === null ? {} : { completeFrom: start }),
      reason: "history_shallow",
      detail: "history_shallow: 1",
    },
  };
}
