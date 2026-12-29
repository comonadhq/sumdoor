import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";

import { listDailyBalances } from "@sumdoor/db/queries/balances";
import { SEEDED_TODAY } from "@sumdoor/supabase";
import { sql } from "drizzle-orm";

import {
  asServiceRole,
  openDatabase,
  OTHER_ID,
  OWNER_ID,
  spaceIdOf,
} from "../../../__tests__/harness";
import { asService } from "../../../api/roles";
import { createJobDispatcher } from "../../jobs/dispatch";
import { snapshotSpace } from "../jobs/snapshot-balances";
import { renderDailyBalances } from "../seed-daily-balances";

const SEED = join(import.meta.dir, "../../../../../../packages/supabase/supabase/seed/lanes/a.sql");

const OWNER_ACCOUNTS = 7 + 4 + 1;
const OTHER_ACCOUNTS = 3 + 2;
const database = openDatabase();
afterAll(() => database.$client.end());

const versionsOf = async (spaceId: string) => [
  ...(await asServiceRole(
    database,
    sql`select account_id, date::text, balance_minor, source, xmin::text
      from public.account_balances_daily where space_id = ${spaceId} order by account_id, date`,
  )),
];

async function stateOf(spaceId: string) {
  const activities = await asServiceRole(
    database,
    sql`select count(*)::int as total from public.activities
      where space_id = ${spaceId} and type = 'balances_snapshotted'`,
  );
  const current = await asServiceRole(
    database,
    sql`select id, current_minor, xmin::text from public.accounts
      where space_id = ${spaceId} order by id`,
  );
  return {
    balances: await versionsOf(spaceId),
    accounts: [...current],
    activities: [...activities],
  };
}

describe("the seeded Daily balances", () => {
  test("[control:B08-S3-SEED] are what the roll of the task gives, as the seed fragment holds them", async () => {
    expect(await Bun.file(SEED).text()).toContain(await renderDailyBalances(database));
  });

  test.each([
    ["the owner", OWNER_ID, OWNER_ACCOUNTS],
    ["the other User", OTHER_ID, OTHER_ACCOUNTS],
  ])(
    "[control:B08-S3-SEED-STABLE] a run on the seeded day changes no row of %s and leaves no Activity",
    async (_who, userId, accounts) => {
      const spaceId = await spaceIdOf(database, userId);
      const before = await stateOf(spaceId);
      expect(before.balances).toHaveLength(accounts * 365);
      const dispatcher = createJobDispatcher({ database, env: { NODE_ENV: "test" } });
      await dispatcher.dispatchNow("ledger.snapshot_balances", { spaceId, date: SEEDED_TODAY });
      expect(await stateOf(spaceId)).toEqual(before);
    },
  );

  test("[control:B08-S3-SEED-LATER] a run with a later date writes only the days after the seeded one", async () => {
    const spaceId = await spaceIdOf(database, OWNER_ID);
    const stored = await stateOf(spaceId);
    const rolled = { rows: 0, seeded: 0 };
    const discard = new Error("discard");
    await expect(
      asService(database, "read write", async (tx) => {
        const seeded = await listDailyBalances(tx, spaceId);
        const result = await snapshotSpace(tx, spaceId, "2026-11-03");
        expect(result).toMatchObject({ written: OWNER_ACCOUNTS * 3, deleted: 0 });
        const after = await listDailyBalances(tx, spaceId);
        const later = after.filter(({ date }) => date > SEEDED_TODAY);
        const upToSeeded = after.filter(({ date }) => date <= SEEDED_TODAY);
        const keyOf = (row: (typeof after)[number]) => JSON.stringify(row);
        expect(upToSeeded.map(keyOf).sort()).toEqual(seeded.map(keyOf).sort());
        rolled.rows = later.length;
        rolled.seeded = upToSeeded.length;
        throw discard;
      }),
    ).rejects.toBe(discard);
    expect(rolled).toEqual({ rows: OWNER_ACCOUNTS * 3, seeded: OWNER_ACCOUNTS * 365 });
    expect(await stateOf(spaceId)).toEqual(stored);
  });
});
