import { createDatabase, type Database } from "@sumdoor/db";
import { type DailyBalanceRow, listDailyBalances } from "@sumdoor/db/queries/balances";
import { accountBalancesDaily } from "@sumdoor/db/schema";
import { SEEDED_TODAY } from "@sumdoor/supabase";
import { inArray, sql } from "drizzle-orm";
import { z } from "zod";

import { asService } from "../../api/roles";
import { snapshotSpace } from "./jobs/snapshot-balances";

const SEEDED_ACCOUNT_PREFIX = "00000000-0000-4000-8002-";

const SEEDED_ACCOUNTS = z.array(z.object({ id: z.string(), space_id: z.string() }));

type Stretch = Omit<DailyBalanceRow, "date"> & { readonly first: string; readonly last: string };

class Discarded extends Error {
  constructor(readonly rows: readonly DailyBalanceRow[]) {
    super("the derived rows are read, and the transaction rolls back");
  }
}

async function deriveSeededBalances(database: Database): Promise<readonly DailyBalanceRow[]> {
  try {
    return await asService(database, "read write", async (tx) => {
      const seeded = SEEDED_ACCOUNTS.parse([
        ...(await tx.execute(
          sql`select id, space_id from public.accounts where id::text like ${`${SEEDED_ACCOUNT_PREFIX}%`}`,
        )),
      ]);
      const ids = seeded.map(({ id }) => id);
      await tx.delete(accountBalancesDaily).where(inArray(accountBalancesDaily.accountId, ids));
      const rows: DailyBalanceRow[] = [];
      for (const spaceId of new Set(seeded.map(({ space_id: id }) => id))) {
        await snapshotSpace(tx, spaceId, SEEDED_TODAY);
        rows.push(...(await listDailyBalances(tx, spaceId)));
      }
      throw new Discarded(rows.filter(({ accountId }) => ids.includes(accountId)));
    });
  } catch (error) {
    if (error instanceof Discarded) return error.rows;
    throw error;
  }
}

function stretchesOf(rows: readonly DailyBalanceRow[]): readonly Stretch[] {
  const sorted = [...rows].sort((a, b) =>
    `${a.accountId}${a.date}` < `${b.accountId}${b.date}` ? -1 : 1,
  );
  const stretches: Stretch[] = [];
  for (const { accountId, balanceMinor, source, date } of sorted) {
    const open = stretches.at(-1);
    const continues =
      open?.accountId === accountId && open.balanceMinor === balanceMinor && open.source === source;
    if (continues) stretches.splice(-1, 1, { ...open, last: date });
    else stretches.push({ accountId, balanceMinor, source, first: date, last: date });
  }
  return stretches;
}

/** Renders the Daily balances of the seeded Accounts as the last statement of `seed/lanes/a.sql`. */
export async function renderDailyBalances(database: Database): Promise<string> {
  const values = stretchesOf(await deriveSeededBalances(database)).map(
    ({ accountId, first, last, balanceMinor, source }) =>
      `      (${Number(accountId.slice(SEEDED_ACCOUNT_PREFIX.length))}, date '${first}', date '${last}', ${balanceMinor}, '${source}')`,
  );
  return `  insert into public.account_balances_daily (space_id, account_id, date, balance_minor, currency, source)
  select a.space_id, a.id, d.day::date, r.balance_minor, a.currency, r.source
  from (
    values
${values.join(",\n")}
  ) r (account_no, first_day, last_day, balance_minor, source)
  join public.accounts a on (a.id = ('${SEEDED_ACCOUNT_PREFIX}' || lpad(r.account_no::text, 12, '0'))::uuid)
  cross join lateral generate_series(r.first_day, r.last_day, interval '1 day') d (day)
  on conflict do nothing;
`;
}

if (import.meta.main) {
  const database = createDatabase(process.env.DATABASE_URL);
  try {
    process.stdout.write(await renderDailyBalances(database));
  } finally {
    await database.$client.end();
  }
}
