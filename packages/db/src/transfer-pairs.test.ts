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

async function waitsForHolder(holder: postgres.TransactionSql, pid: number) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const [row] = await holder<{ blocked: boolean }[]>`
      select pg_backend_pid() = any(pg_blocking_pids(${pid}::int)) as blocked`;
    if (row?.blocked) return true;
    await Bun.sleep(5);
  }
  return false;
}

const races = [
  ["REPEATABLE READ", "claim a leg", "23505"],
  ["REPEATABLE READ", "claim the fee", "40001"],
  ["REPEATABLE READ", "set removed_at", "40001"],
  ["REPEATABLE READ", "DELETE the fee", "40001"],
  ["READ COMMITTED", "claim the fee", "23514"],
  ["READ COMMITTED", "set removed_at", "23514"],
  ["READ COMMITTED", "DELETE the fee", "23514"],
] as const;

for (const [isolation, action, code] of races) {
  test(`[control:B14-RACE] I2: ${isolation} cannot ${action} while another pair claims it`, async () => {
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
         base_amount_minor, base_currency, fx_rate, fx_rate_date, notes)
        select fixture.id, t.space_id, t.account_id, t.booked_date, t.amount_minor, t.currency, t.status,
               t.method, t.flow_type, t.base_amount_minor, t.base_currency, t.fx_rate, t.fx_rate_date, 'retain'
        from unnest(${ids}::uuid[]) with ordinality fixture(id, n)
        join public.transactions t on t.id = ('00000000-0000-4000-8141-' || lpad(n::text, 12, '0'))::uuid`;

      const [waiter] = await second<{ pid: number }[]>`select pg_backend_pid() as pid`;
      if (!waiter) throw new Error("Missing connection for the competing write");
      const { blocked, result } = await first.begin(async (holder) => {
        await link(holder, winner, debit, credit, fee);
        await holder`set constraints all immediate`;
        const attempt = second.begin(async (tx) => {
          if (isolation === "REPEATABLE READ")
            await tx`set transaction isolation level repeatable read`;
          else await tx`set transaction isolation level read committed`;
          switch (action) {
            case "claim a leg":
              return link(tx, loser, debit, otherCredit, fee);
            case "claim the fee":
              return link(tx, loser, otherDebit, otherCredit, fee);
            case "set removed_at":
              await tx`update public.transactions set removed_at = now() where id = ${fee}`;
              return;
            case "DELETE the fee":
              await tx`delete from public.transactions where id = ${fee}`;
              return;
            default:
              return action satisfies never;
          }
        });
        const result = Promise.allSettled([attempt]);
        return { blocked: await waitsForHolder(holder, waiter.pid), result };
      });
      expect(await result).toMatchObject([{ status: "rejected", reason: { code } }]);
      expect(blocked).toBe(true);
      expect(
        await first`select notes, removed_at from public.transactions where id = ${fee}`,
      ).toMatchObject([{ notes: "retain", removed_at: null }]);
      expect(
        await first`select id from public.transfers where fee_txn_ids @> array[${fee}::uuid]`,
      ).toMatchObject([{ id: winner }]);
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
