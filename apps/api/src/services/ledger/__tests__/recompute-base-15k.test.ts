import { afterAll, beforeAll, expect, test } from "bun:test";

import { sql } from "drizzle-orm";

import { run as runRecompute } from "../jobs/recompute-base";
import { openRecomputeStores, type RecomputeStores } from "./recompute-commits";
import { switchOf } from "./recompute-fixture";
import { mintAccount } from "./snapshot-fixture";

const ACCOUNTS = 8;
const ROWS_PER_ACCOUNT = 1875;

let stores: RecomputeStores;

beforeAll(() => {
  stores = openRecomputeStores(ACCOUNTS);
});

afterAll(async () => {
  await stores.close();
});

test("[control:B12-S3-15K-ROWS] one parent run converts a Space of 15,000 Transactions whole from GBP to EUR (Goal, Open question 37)", async () => {
  const { owner, jobContext, withCommittedSpace } = stores;
  await withCommittedSpace("GBP", "GBP", async ({ spaceId, accountId }) => {
    const accountIds = [accountId];
    while (accountIds.length < ACCOUNTS) {
      accountIds.push(await mintAccount(owner, spaceId, "GBP"));
    }
    for (const id of accountIds) {
      await owner.execute(sql`insert into public.transactions (space_id, account_id, currency,
          booked_date, amount_minor, status, base_amount_minor, base_currency, fx_rate, fx_rate_date)
        select ${spaceId}, ${id}, 'GBP', day, -n, 'posted', -n, 'GBP', 1, day
        from generate_series(1, ${ROWS_PER_ACCOUNT}::int) n
        cross join lateral (select date '2025-10-31' + n % 366 as day) d`);
    }
    await owner.execute(sql`analyze public.transactions`);
    const startedAt = performance.now();
    const payload = switchOf(spaceId, { from: "GBP", to: "EUR" });
    const output = await runRecompute(payload, jobContext("run_15k"));
    const seconds = ((performance.now() - startedAt) / 1000).toFixed(1);
    console.info(`B12_S3_RECOMPUTE_15K {"rows":15000,"children":${ACCOUNTS},"seconds":${seconds}}`);
    expect(output).toMatchObject({ outcome: "completed", rowsRecomputed: 15_000 });
    const [wrong] = await owner.execute(sql`select count(*)::int as rows
      from public.transactions t
      cross join lateral util.fx_rates_on(t.effective_date, 'GBP', 'EUR') f
      cross join lateral (select round(f.quote_rate / f.base_rate, 10) as rate) r
      where t.space_id = ${spaceId} and (t.base_currency, t.fx_rate, t.fx_rate_date,
        t.base_amount_minor) is distinct from ('EUR', r.rate, t.effective_date,
        case when abs(t.amount_minor * r.rate) % 1 = 0.5
          then 2 * round(t.amount_minor * r.rate / 2) else round(t.amount_minor * r.rate) end)`);
    expect(wrong).toEqual({ rows: 0 });
  });
}, 600_000);
