import { and, asc, eq, exists, gte, inArray, lte, ne, notInArray, sql } from "drizzle-orm";

import { accountBalancesDaily, accounts, transactions, valuations } from "../schema";
import type { AccountBalanceSource, AccountClassification } from "../vocabularies";
import type { Db } from "./db";
import { visibleTransactionsWhere } from "./transactions";

const NO_CURRENCY = "XXX";
const ROWS_PER_STATEMENT = 1_000;

/** The sources that a run keeps: a figure that a Provider reported, and an adjustment to it. */
export const REPORTED_SOURCES = [
  "provider",
  "adjustment",
] as const satisfies readonly AccountBalanceSource[];

export type DailyBalanceRow = {
  readonly accountId: string;
  readonly date: string;
  readonly balanceMinor: number;
  readonly source: AccountBalanceSource;
};

export type RollAccountRow = {
  readonly accountId: string;
  readonly classification: AccountClassification;
  readonly connectionId: string | null;
  readonly currency: string;
  readonly currentMinor: number | null;
  readonly enabled: boolean;
  readonly historyCompleteFrom: string | null;
};

type BalanceRange = {
  readonly from: string;
  readonly to: string;
  readonly accountIds: readonly string[];
};
type AccountDay = { readonly accountId: string; readonly date: string };
type AccountDayAmount = AccountDay & { readonly amountMinor: number };

const DAILY_BALANCE = {
  accountId: accountBalancesDaily.accountId,
  date: accountBalancesDaily.date,
  balanceMinor: accountBalancesDaily.balanceMinor,
  source: accountBalancesDaily.source,
};

const isRolled = notInArray(accountBalancesDaily.source, [...REPORTED_SOURCES]);

function* chunksOf<T>(rows: readonly T[]): Generator<T[]> {
  for (let at = 0; at < rows.length; at += ROWS_PER_STATEMENT) {
    yield rows.slice(at, at + ROWS_PER_STATEMENT);
  }
}

/** Lists the id of each Space that holds an Account. */
export async function listSpacesWithAccounts(db: Db): Promise<readonly string[]> {
  const rows = await db
    .selectDistinct({ spaceId: accounts.spaceId })
    .from(accounts)
    .orderBy(asc(accounts.spaceId));
  return rows.map(({ spaceId }) => spaceId);
}

/** Waits until no other transaction rolls the Space, and holds the roll until this one ends. */
export async function lockSpaceRoll(tx: Db, spaceId: string): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`ledger.snapshot_balances:${spaceId}`}, 0))`,
  );
}

/** Lists and locks each Account of one Space whose currency is known, enabled or not. */
export async function lockAccountsToRoll(
  tx: Db,
  spaceId: string,
): Promise<readonly RollAccountRow[]> {
  return tx
    .select({
      accountId: accounts.id,
      classification: accounts.classification,
      connectionId: accounts.connectionId,
      currency: accounts.currency,
      currentMinor: accounts.currentMinor,
      enabled: accounts.enabled,
      historyCompleteFrom: accounts.historyCompleteFrom,
    })
    .from(accounts)
    .where(and(eq(accounts.spaceId, spaceId), ne(accounts.currency, NO_CURRENCY)))
    .orderBy(asc(accounts.id))
    .for("no key update");
}

/** Lists the day and the value of each Valuation of one Space. */
export async function listSpaceValuations(
  db: Db,
  spaceId: string,
  range?: BalanceRange,
): Promise<readonly AccountDayAmount[]> {
  return db
    .select({
      accountId: valuations.accountId,
      date: valuations.date,
      amountMinor: valuations.valueMinor,
    })
    .from(valuations)
    .where(
      and(
        eq(valuations.spaceId, spaceId),
        range && inArray(valuations.accountId, [...range.accountIds]),
        range && gte(valuations.date, range.from),
        range && lte(valuations.date, range.to),
      ),
    );
}

/**
 * Sums the posted Transactions that the hiding rule keeps, for each Account and Effective date to a day (I7).
 * A sum outside the safe integers stays outside them, so the roll refuses that one Account and not the Space.
 */
export async function listDailyFlows(
  db: Db,
  spaceId: string,
  to: string,
  range?: Pick<BalanceRange, "accountIds" | "from">,
): Promise<readonly AccountDayAmount[]> {
  return db
    .select({
      accountId: transactions.accountId,
      date: sql<string>`${transactions.effectiveDate}`,
      amountMinor: sql<number>`sum(${transactions.amountMinor})`.mapWith(Number),
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.spaceId, spaceId),
        eq(transactions.status, "posted"),
        lte(transactions.effectiveDate, to),
        range && gte(transactions.effectiveDate, range.from),
        range && inArray(transactions.accountId, [...range.accountIds]),
        visibleTransactionsWhere(),
      ),
    )
    .groupBy(transactions.accountId, transactions.effectiveDate);
}

/** Lists every Daily balance of one Space. */
export async function listDailyBalances(
  db: Db,
  spaceId: string,
): Promise<readonly DailyBalanceRow[]> {
  return db
    .select(DAILY_BALANCE)
    .from(accountBalancesDaily)
    .where(eq(accountBalancesDaily.spaceId, spaceId));
}

/** Stores rolled Daily balances of one Space, and leaves each reported row as it stands. */
export async function saveRolledBalances(
  tx: Db,
  spaceId: string,
  rows: readonly (DailyBalanceRow & { readonly currency: string })[],
): Promise<void> {
  for (const chunk of chunksOf(rows)) {
    await tx
      .insert(accountBalancesDaily)
      .values(chunk.map((row) => ({ ...row, spaceId })))
      .onConflictDoUpdate({
        target: [
          accountBalancesDaily.spaceId,
          accountBalancesDaily.accountId,
          accountBalancesDaily.date,
        ],
        set: { balanceMinor: sql`excluded.balance_minor`, source: sql`excluded.source` },
        setWhere: isRolled,
      });
  }
}

/** Deletes the rolled Daily balances of one Account on the days given, and no reported row. */
export async function deleteRolledBalances(
  tx: Db,
  spaceId: string,
  accountId: string,
  dates: readonly string[],
): Promise<void> {
  for (const chunk of chunksOf(dates)) {
    await tx
      .delete(accountBalancesDaily)
      .where(
        and(
          eq(accountBalancesDaily.spaceId, spaceId),
          eq(accountBalancesDaily.accountId, accountId),
          inArray(accountBalancesDaily.date, chunk),
          isRolled,
        ),
      );
  }
}

export type AccountOnDay = {
  readonly accountId: string;
  readonly currency: string;
  readonly historyCompleteFrom: string | null;
  readonly balanceMinor: number | null;
  readonly source: AccountBalanceSource | null;
  readonly hasDailyBalance: boolean;
};

/** Lists each enabled Account of one Space by name, with its Daily balance on a day where it holds one. */
export async function listAccountsOnDay(
  db: Db,
  spaceId: string,
  date: string,
): Promise<readonly AccountOnDay[]> {
  const onDay = db
    .select(DAILY_BALANCE)
    .from(accountBalancesDaily)
    .where(and(eq(accountBalancesDaily.spaceId, spaceId), eq(accountBalancesDaily.date, date)))
    .as("on_day");
  const anyDay = db
    .select({ one: sql`1` })
    .from(accountBalancesDaily)
    .where(
      and(
        eq(accountBalancesDaily.spaceId, accounts.spaceId),
        eq(accountBalancesDaily.accountId, accounts.id),
      ),
    );
  return db
    .select({
      accountId: accounts.id,
      currency: accounts.currency,
      historyCompleteFrom: accounts.historyCompleteFrom,
      balanceMinor: onDay.balanceMinor,
      source: onDay.source,
      hasDailyBalance: sql<boolean>`${exists(anyDay)}`,
    })
    .from(accounts)
    .leftJoin(onDay, eq(onDay.accountId, accounts.id))
    .where(and(eq(accounts.spaceId, spaceId), eq(accounts.enabled, true)))
    .orderBy(sql`lower(${accounts.name}) asc`, asc(accounts.id));
}

/** Reports whether one Account holds a Daily balance on any day. */
export async function hasDailyBalance(
  db: Db,
  spaceId: string,
  accountId: string,
): Promise<boolean> {
  const found = await db
    .select({ one: sql`1` })
    .from(accountBalancesDaily)
    .where(
      and(eq(accountBalancesDaily.spaceId, spaceId), eq(accountBalancesDaily.accountId, accountId)),
    )
    .limit(1);
  return found.length > 0;
}

/** Lists the Daily balances of the selected Accounts from one day to another, both included, in date order. */
export async function listAccountBalances(
  db: Db,
  spaceId: string,
  accountId: string | readonly string[],
  range: { readonly from: string; readonly to: string },
): Promise<readonly DailyBalanceRow[]> {
  return db
    .select(DAILY_BALANCE)
    .from(accountBalancesDaily)
    .where(
      and(
        eq(accountBalancesDaily.spaceId, spaceId),
        inArray(
          accountBalancesDaily.accountId,
          typeof accountId === "string" ? [accountId] : [...accountId],
        ),
        gte(accountBalancesDaily.date, range.from),
        lte(accountBalancesDaily.date, range.to),
      ),
    )
    .orderBy(asc(accountBalancesDaily.date));
}
