import { afterAll, beforeAll, expect, test } from "bun:test";

import type postgres from "postgres";

import { connect } from "./test/database";
import { deriveOwnerDatabaseUrl } from "./test/owner";

let first: postgres.Sql;
let second: postgres.Sql;

beforeAll(async () => {
  const url = deriveOwnerDatabaseUrl();
  first = await connect(url);
  second = await connect(url);
});

afterAll(async () => {
  await Promise.all([first?.end(), second?.end()]);
});

async function link(
  tx: postgres.TransactionSql,
  pair: string,
  debit: string,
  credit: string,
  fee: string,
) {
  await tx`insert into public.transfers
    (id, space_id, outflow_txn_id, inflow_txn_id, fee_txn_ids, kind, status, score)
    select ${pair}, space_id, id, ${credit}, array[${fee}::uuid], 'transfer', 'confirmed', 1
    from public.transactions where id = ${debit}`;
  await tx`update public.transactions set transfer_id = ${pair}, kind = 'transfer'
    where id in (${debit}, ${credit})`;
}

for (const claim of ["leg", "fee"]) {
  test(`[control:B14-RACE] I2: a concurrent snapshot cannot reuse a ${claim}`, async () => {
    const winner = crypto.randomUUID();
    const loser = crypto.randomUUID();
    const debit = crypto.randomUUID();
    const credit = crypto.randomUUID();
    const fee = crypto.randomUUID();
    const otherDebit = crypto.randomUUID();
    const otherCredit = crypto.randomUUID();
    const ids = [debit, credit, fee, otherDebit, otherCredit];
    try {
      await first`insert into public.transactions
        (id, space_id, account_id, booked_date, amount_minor, currency, status, method, flow_type,
         base_amount_minor, base_currency, fx_rate, fx_rate_date)
        select fixture.id, t.space_id, t.account_id, t.booked_date, t.amount_minor, t.currency, t.status,
               t.method, t.flow_type, t.base_amount_minor, t.base_currency, t.fx_rate, t.fx_rate_date
        from unnest(${ids}::uuid[]) with ordinality fixture(id, n)
        join public.transactions t on t.id = ('00000000-0000-4000-8141-' || lpad(n::text, 12, '0'))::uuid`;

      const attempt = second.begin(async (stale) => {
        await stale`set transaction isolation level repeatable read`;
        await stale`select id from public.transactions where id = ${fee}`;
        await first.begin((tx) => link(tx, winner, debit, credit, fee));
        await link(stale, loser, claim === "leg" ? debit : otherDebit, otherCredit, fee);
      });
      await expect(attempt).rejects.toMatchObject({ code: claim === "leg" ? "23505" : "40001" });
      const rows = await first`select id from public.transactions
        where id in ${first(ids)} and transfer_id = ${winner}`;
      expect(rows.map((row) => row.id).sort()).toEqual([debit, credit].sort());
      expect(await first`select id from public.transfers where id = ${loser}`).toHaveLength(0);
    } finally {
      await first.begin(async (tx) => {
        await tx`delete from public.transfers where id in (${winner}, ${loser})`;
        await tx`delete from public.transactions where id in ${tx(ids)}`;
      });
    }
  });
}
