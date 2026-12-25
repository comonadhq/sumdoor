import { setAccountCurrentBalance } from "@sumdoor/db/queries/accounts";
import {
  type DailyBalanceRow,
  deleteRolledBalances,
  listDailyBalances,
  listDailyFlows,
  listSpaceValuations,
  lockAccountsToRoll,
  lockSpaceRoll,
  REPORTED_SOURCES,
  type RollAccountRow,
  saveRolledBalances,
} from "@sumdoor/db/queries/balances";
import type { Db } from "@sumdoor/db/queries/db";
import type { AccountBalanceSource } from "@sumdoor/db/vocabularies";
import type { TaskPayload } from "@sumdoor/jobs";
import {
  type AccountToRoll,
  rollAccount,
  type RolledAccount,
  type RolledDay,
  rollEnd,
} from "@sumdoor/ledger/balances";
import { MoneyError, type MoneyErrorCode } from "@sumdoor/ledger/money";

import type { AmbientJobContext } from "../../jobs/context";

type AccountFailure = { readonly accountId: string; readonly code: MoneyErrorCode };

export type SnapshotResult = {
  readonly accountIds: readonly string[];
  readonly failures: readonly AccountFailure[];
  readonly written: number;
  readonly deleted: number;
};

export type SnapshotBalancesOutput = {
  readonly spaceId: string;
  readonly date: string;
  readonly accounts: number;
  readonly failed: number;
  readonly written: number;
  readonly deleted: number;
};

const REPORTED: ReadonlySet<AccountBalanceSource> = new Set(REPORTED_SOURCES);

function byAccount<Row extends { readonly accountId: string }>(
  rows: readonly Row[],
): (accountId: string) => readonly Row[] {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const group = groups.get(row.accountId);
    if (group === undefined) groups.set(row.accountId, [row]);
    else group.push(row);
  }
  return (accountId) => groups.get(accountId) ?? [];
}

type DayChanges = {
  readonly written: readonly RolledDay[];
  readonly deleted: readonly string[];
};

function changesOf(stored: readonly DailyBalanceRow[], days: readonly RolledDay[]): DayChanges {
  const rolled = new Map(
    stored.filter(({ source }) => !REPORTED.has(source)).map((row) => [row.date, row]),
  );
  const derived = new Set(days.map(({ date }) => date));
  return {
    written: days.filter(({ date, balanceMinor, source }) => {
      const row = rolled.get(date);
      return row?.balanceMinor !== balanceMinor || row.source !== source;
    }),
    deleted: [...rolled.keys()].filter((date) => !derived.has(date)),
  };
}

async function writeDays(
  tx: Db,
  spaceId: string,
  { accountId, currency }: RollAccountRow,
  { written, deleted }: DayChanges,
): Promise<void> {
  await deleteRolledBalances(tx, spaceId, accountId, deleted);
  await saveRolledBalances(
    tx,
    spaceId,
    written.map((day) => ({ ...day, accountId, currency })),
  );
}

type RollAttempt =
  | { readonly ok: true; readonly rolled: RolledAccount }
  | { readonly ok: false; readonly code: MoneyErrorCode };

function tryRoll(account: AccountToRoll, end: string): RollAttempt {
  try {
    return { ok: true, rolled: rollAccount(account, end) };
  } catch (error) {
    if (error instanceof MoneyError) return { ok: false, code: error.code };
    throw error;
  }
}

/**
 * Rolls every Account of one Space, and writes only the Daily balances and current balances that change (I7).
 * An Account whose amounts leave the safe integers keeps its rows, and `failures` names it.
 */
export async function snapshotSpace(
  tx: Db,
  spaceId: string,
  runDate: string,
): Promise<SnapshotResult> {
  await lockSpaceRoll(tx, spaceId);
  const accounts = await lockAccountsToRoll(tx, spaceId);
  const valuations = await listSpaceValuations(tx, spaceId);
  const stored = await listDailyBalances(tx, spaceId);
  const end = rollEnd(
    runDate,
    [...valuations, ...stored].map(({ date }) => date),
  );
  const flowsOf = byAccount(await listDailyFlows(tx, spaceId, end));
  const valuationsOf = byAccount(valuations);
  const storedOf = byAccount(stored);

  const accountIds: string[] = [];
  const failures: AccountFailure[] = [];
  let written = 0;
  let deleted = 0;
  for (const account of accounts) {
    const { accountId } = account;
    const held = storedOf(accountId);
    const attempt = tryRoll(
      {
        ...account,
        connectionFed: account.connectionId !== null,
        valuations: valuationsOf(accountId),
        reported: held
          .filter(({ source }) => REPORTED.has(source))
          .map(({ date, balanceMinor }) => ({ date, amountMinor: balanceMinor })),
        flows: flowsOf(accountId),
      },
      end,
    );
    if (!attempt.ok) {
      failures.push({ accountId, code: attempt.code });
      continue;
    }
    const { currentMinor, days } = attempt.rolled;
    if (currentMinor !== account.currentMinor) {
      await setAccountCurrentBalance(tx, spaceId, accountId, currentMinor);
    }
    if (!account.enabled) continue;
    const changes = changesOf(held, days);
    if (changes.written.length + changes.deleted.length === 0) continue;
    await writeDays(tx, spaceId, account, changes);
    accountIds.push(accountId);
    written += changes.written.length;
    deleted += changes.deleted.length;
  }
  return { accountIds, failures, written, deleted };
}

/** The failure of one run. It names the Space and a code, and never the row or the amount behind it. */
export class SnapshotBalancesError extends Error {
  override readonly name = "SnapshotBalancesError";

  constructor(
    readonly spaceId: string,
    readonly code: string,
  ) {
    super(`ledger.snapshot_balances failed for Space ${spaceId} [${code}]`);
  }
}

function failureCode(error: unknown): string {
  for (let at = error; at instanceof Error; at = at.cause) {
    if ("code" in at && typeof at.code === "string") return at.code;
  }
  return error instanceof Error ? error.name : "unknown";
}

/** Rolls the Daily balances of one Space to a date, and records one event when it wrote any (ADR 0005 D1). */
export async function run(
  { spaceId, date }: TaskPayload<"ledger.snapshot_balances">,
  ctx: AmbientJobContext,
): Promise<SnapshotBalancesOutput> {
  try {
    const { accountIds, failures, written, deleted } = await snapshotSpace(ctx.db, spaceId, date);
    for (const { accountId, code } of failures) {
      ctx.log.error({
        event: "ledger.snapshot_balances.account_failed",
        ids: { spaceId, date, accountId, code },
      });
    }
    if (accountIds.length > 0) {
      ctx.recordEvents(spaceId, [
        {
          event: "balance.snapshotted",
          keyParts: [spaceId, date],
          payload: { accountIds, date, adjustments: [] },
          undo: null,
        },
      ]);
    }
    const output = {
      spaceId,
      date,
      accounts: accountIds.length,
      failed: failures.length,
      written,
      deleted,
    };
    ctx.log.info({ event: "ledger.snapshot_balances.completed", ids: output });
    return output;
  } catch (error) {
    const code = failureCode(error);
    ctx.log.error({ event: "ledger.snapshot_balances.failed", ids: { spaceId, date, code } });
    throw new SnapshotBalancesError(spaceId, code);
  }
}
