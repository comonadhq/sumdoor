import { afterAll, expect, spyOn, test } from "bun:test";

import { createDatabase } from "@sumdoor/db";
import { moveAccountHistoryEarlier } from "@sumdoor/db/queries/accounts";
import { createImportBatch } from "@sumdoor/db/queries/import-batches";
import * as writes from "@sumdoor/db/queries/transactions";
import { saveValuation } from "@sumdoor/db/queries/valuations";
import { parseImport, readCsv, replayCsv } from "@sumdoor/import";
import { snapshotKey } from "@sumdoor/ledger/balances";
import { sql } from "drizzle-orm";

import { loginAs, openDatabase, withPinnedDay } from "../../../__tests__/harness";
import {
  createInlineExplicitContext,
  type ExplicitJobContext,
  ExplicitTransactionCallApiError,
  type InternalApiCaller,
} from "../../jobs/context";
import { jobDispatcherOf } from "../../jobs/dispatcher-of";
import {
  FILE_BYTES,
  fileHash,
  importStatus,
  RANGE_BYTES,
  RANGE_INPUT,
  READ_FILE,
} from "../import-contract";
import { endUnfinishedRun, run } from "../jobs/import-csv";
import { importJobContext } from "./import-context";
import { openRecomputeStores } from "./recompute-commits";
import type { MintedAccount } from "./recompute-fixture";
import { mintAccount } from "./snapshot-fixture";

const stores = openRecomputeStores(4);
const api = openDatabase();
const db = stores.owner.$client;
afterAll(async () => {
  await stores.close();
  await api.$client.end();
});

const mapping = {
  date: "Day",
  description: "Memo",
  counterparty: "Name",
  amount: "Amount",
  currency: "Unit",
  original_amount: "Foreign",
  original_currency: "Code",
  date_format: "ymd",
  decimal_separator: "point",
  header_line: 1,
  delimiter: "comma",
  encoding: "utf-8",
} as const;
const header = "Day,Memo,Name,Amount,Unit,Foreign,Code,Ignore\r\n";
const csv = Buffer.from(header + '2026-01-02,"Tea €\r\nshop",Café,1.27,EUR,2.03,USD,\r\n');
const payloadOf = (importBatchId: string) => ({ importBatchId });
async function pending({ spaceId, accountId }: MintedAccount, bytes = csv) {
  const id = crypto.randomUUID();
  await createImportBatch(stores.owner, spaceId, {
    accountId,
    id,
    filePath: `${spaceId}/imports/${id}.csv`,
    fileSha256: fileHash(bytes),
    source: "csv",
    mapping,
    signage: "outflow_positive",
  });
  return payloadOf(id);
}
function ranges(file: Buffer, cut = RANGE_BYTES): InternalApiCaller {
  return async (procedure, input) => {
    expect(procedure).toBe(READ_FILE);
    const { offset, length } = RANGE_INPUT.parse(input);
    const end = Math.min(file.length, offset + length, offset === 0 ? cut : file.length);
    return {
      file: file.subarray(offset, end).toString("base64"),
      nextOffset: end < file.length ? end : null,
    };
  };
}

function context(
  callApi: InternalApiCaller,
  inline = false,
  signal = new AbortController().signal,
  jobDb = stores.jobs,
) {
  return importJobContext(api, jobDb, callApi, inline, signal);
}

async function state(id: string) {
  const [row] =
    await db`select status,row_count,started_at is not null as stamped,(select count(*)::int from transactions where import_batch_id=b.id) as rows from import_batches b where id=${id}`;
  return row;
}

test("[control:B11-RANGES] record boundary and split euro yield the exact preview and foreign amounts", async () => {
  const decoded = readCsv(csv);
  if (decoded.kind !== "file") throw Error("Missing CSV");
  expect([...replayCsv(csv, mapping, 1)]).toEqual([decoded]);
  const parsed = parseImport(decoded, {
    mapping,
    currencies: new Map([
      ["USD", 2],
      ["EUR", 2],
    ]),
    loadDate: "2026-01-02",
    signage: "outflow_positive",
  });
  if (parsed.kind !== "preview") throw Error("Missing preview");
  expect(parsed.rows).toEqual([
    {
      line: 2,
      bookedDate: "2026-01-02",
      description: "Tea €\r\nshop",
      counterparty: "Café",
      currency: "EUR",
      amountMinor: -127,
      originalAmountMinor: -203,
      originalCurrency: "USD",
    },
  ]);
  for (const cut of [header.length, csv.indexOf("€") + 1]) {
    await stores.withCommittedSpace("EUR", "EUR", async (account) => {
      const payload = await pending(account);
      const ctx = context(ranges(csv, cut));
      await expect(ctx.withTransaction(() => ctx.callApi(READ_FILE, {}))).rejects.toBeInstanceOf(
        ExplicitTransactionCallApiError,
      );
      expect(await run(payload, ctx)).toEqual({ imported: 1, skipped: 0, invalid: 0 });
      const [row] =
        await db`select raw_description,amount_minor::int,original_amount_minor::int,original_currency,counterparty_name from transactions where import_batch_id=${payload.importBatchId}`;
      expect(row).toMatchObject({
        raw_description: parsed.rows[0]?.description,
        amount_minor: -127,
        original_amount_minor: -203,
        original_currency: "USD",
        counterparty_name: "Café",
      });
    });
  }
});

test("[control:B11-FX] an unknown foreign code drops only the foreign figure, with no substitute for a missing rate", async () => {
  const bytes = Buffer.from(
    header + "1990-01-02,Memo,,3.12,EUR,5.99,DEM,\n,,,,,,,\ninvalid,NEVER-STORE,,x,EUR,,,\n",
  );
  await stores.withCommittedSpace("USD", "EUR", async (account) => {
    const payload = await pending(account, bytes);
    expect(await run(payload, context(ranges(bytes)))).toEqual({
      imported: 1,
      skipped: 1,
      invalid: 1,
    });
    const [row] =
      await db`select status,base_amount_minor,base_currency,fx_rate,fx_rate_date,original_amount_minor,original_currency from transactions where import_batch_id=${payload.importBatchId}`;
    expect(row).toEqual({
      status: "posted",
      base_amount_minor: null,
      base_currency: null,
      fx_rate: null,
      fx_rate_date: null,
      original_amount_minor: null,
      original_currency: null,
    });
    const [batch] =
      await db`select invalid_rows from import_batches where id=${payload.importBatchId}`;
    expect(batch?.invalid_rows).toEqual([{ line: 4, reason: "date_unreadable" }]);
  });
});

test("[control:B11-ONCE] overlapping attempts and delayed callbacks respect terminal states", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (account) => {
    const first = await pending(account);
    const other = await pending(account);
    const waiting = await pending(account);
    const job = () => context(ranges(csv));
    const result = await Promise.allSettled([
      run(first, job()),
      run(first, job()),
      run(other, job()),
    ]);
    const both = await Promise.all([state(first.importBatchId), state(other.importBatchId)]);
    expect(both.map((r) => r?.status).sort()).toEqual(["completed", "failed"]);
    expect(both.map((r) => r?.rows).sort()).toEqual([0, 1]);
    expect(result.filter((r) => r.status === "fulfilled" && r.value.imported === 1)).toHaveLength(
      1,
    );
    const [winner, loser] = both[0]?.status === "completed" ? [first, other] : [other, first];
    await endUnfinishedRun(winner, job());
    expect(await run(winner, job())).toEqual({ imported: 0, skipped: 0, invalid: 0 });
    await expect(run(loser, job())).rejects.toThrow("CSV import failed");
    expect(await state(winner.importBatchId)).toEqual({
      status: "completed",
      stamped: true,
      row_count: 1,
      rows: 1,
    });
    expect(await state(waiting.importBatchId)).toEqual({
      status: "pending",
      stamped: false,
      row_count: 0,
      rows: 0,
    });
    expect(
      await db`select id from activities where space_id=${account.spaceId} and type in ('import_completed','transactions_posted')`,
    ).toHaveLength(2);
  });
});

test.each(["ledger.enrich", "ledger.snapshot_balances", "both"])(
  "[control:B11-REFRESH] recover balances after a post-commit failure of %s",
  async (failure) => {
    const date = "2026-01-03";
    await withPinnedDay(date, () =>
      stores.withCommittedSpace("EUR", "EUR", async (account) => {
        const { spaceId, accountId, currency } = account;
        await moveAccountHistoryEarlier(stores.owner, spaceId, accountId, "2026-01-01");
        await saveValuation(stores.owner, {
          spaceId,
          accountId,
          currency,
          date: "2026-01-01",
          kind: "opening_anchor",
          valueMinor: 1000,
          note: null,
        });
        const payload = await pending(account);
        const { importBatchId } = payload;
        const deps = {
          ...context(ranges(csv)),
          database: api,
          triggerTask: jobDispatcherOf(api).dispatchNow,
        };
        const children = spyOn(deps, "triggerChildrenAndWait");
        const snapshots = spyOn(deps, "triggerTask");
        if (failure !== "ledger.snapshot_balances")
          children.mockRejectedValueOnce(new Error("Enrichment unavailable"));
        if (failure !== "ledger.enrich")
          snapshots.mockRejectedValueOnce(new Error("Snapshot unavailable"));

        await expect(run(payload, createInlineExplicitContext(deps))).rejects.toThrow(
          "CSV import failed",
        );
        expect(children.mock.calls[0]?.[0][0]?.id).toBe("ledger.enrich");
        expect(await state(importBatchId)).toMatchObject({
          status: "completed",
          row_count: 1,
          rows: 1,
        });
        const version = () => db`select xmin::text from import_batches where id=${importBatchId}`;
        const committed = await version();
        const balances = () => db`select current_minor::int, balance_minor::int from accounts a
          join account_balances_daily d on d.account_id=a.id
          where a.id=${accountId} and d.date=${date}`;
        const refreshed = [{ current_minor: 873, balance_minor: 873 }];
        const beforeReplay = await balances();
        const firstCalls = snapshots.mock.calls.length;
        expect(await run(payload, createInlineExplicitContext(deps))).toEqual({
          imported: 0,
          skipped: 0,
          invalid: 0,
        });
        expect(await version()).toEqual(committed);
        expect(await state(importBatchId)).toMatchObject({
          status: "completed",
          row_count: 1,
          rows: 1,
        });
        expect([
          ...(await db`select type from activities where space_id=${spaceId}
          and type in ('import_completed','transactions_posted') order by type::text`),
        ]).toEqual([{ type: "import_completed" }, { type: "transactions_posted" }]);
        expect([firstCalls, snapshots.mock.calls.length]).toEqual([1, 2]);
        expect([...beforeReplay]).toEqual(failure === "ledger.enrich" ? refreshed : []);
        const dispatch: Parameters<typeof deps.triggerTask> = [
          "ledger.snapshot_balances",
          { spaceId, date },
          { idempotencyKey: snapshotKey(spaceId, importBatchId) },
        ];
        expect(snapshots.mock.calls).toEqual([dispatch, dispatch]);
        expect([...(await balances())]).toEqual(refreshed);
      }),
    );
  },
);

test("[control:B11-REFRESH-RACE] an attempt that loses the load race refreshes the completed batch", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (account) => {
    const payload = await pending(account);
    const winner = context(ranges(csv));
    const first = spyOn(winner, "triggerTask");
    const other = context(async (procedure, input) => {
      await run(payload, winner);
      return ranges(csv)(procedure, input);
    });
    const retry = spyOn(other, "triggerTask");
    expect(await run(payload, other)).toEqual({ imported: 0, skipped: 0, invalid: 0 });
    expect(first).toHaveBeenCalledTimes(1);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(retry.mock.calls).toEqual(first.mock.calls);
  });
});

test("[control:B11-REFRESH-EMPTY] a completed import with no posted rows needs no refresh", async () => {
  const bytes = Buffer.from(header + "invalid,Memo,,x,EUR,,,\n");
  await stores.withCommittedSpace("EUR", "EUR", async (account) => {
    const payload = await pending(account, bytes);
    const ctx = context(ranges(bytes));
    const snapshots = spyOn(ctx, "triggerTask");
    expect(await run(payload, ctx)).toEqual({ imported: 0, skipped: 0, invalid: 1 });
    expect(await run(payload, ctx)).toEqual({ imported: 0, skipped: 0, invalid: 0 });
    expect(snapshots).not.toHaveBeenCalled();
  });
});

const chunked = Buffer.from(
  header +
    "2026-01-01,Cake,,1.10,EUR,,,\n".repeat(writes.TRANSACTIONS_INSERT_ROWS_PER_STATEMENT + 1),
);
async function pausedLoad(
  ctx: ExplicitJobContext,
  account: MintedAccount,
  whilePaused: (id: string) => Promise<void>,
) {
  const payload = await pending(account, chunked);
  const inserted = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const original = writes.insertTransactions;
  const spy = spyOn(writes, "insertTransactions").mockImplementation(async (...args) => {
    const ids = await original(...args);
    inserted.resolve();
    await resume.promise;
    return ids;
  });
  try {
    const task = run(payload, ctx);
    try {
      await Promise.race([inserted.promise, task]);
      expect(await state(payload.importBatchId)).toEqual({
        status: "running",
        stamped: true,
        row_count: 0,
        rows: 0,
      });
      await whilePaused(payload.importBatchId);
    } finally {
      resume.resolve();
    }
    return await task;
  } finally {
    spy.mockRestore();
  }
}

test.each([true, false])(
  "[control:B11-ATOMIC] inline=%s rolls back a cancelled chunk and records failure separately",
  async (inline) => {
    await stores.withCommittedSpace("EUR", "EUR", async (account) => {
      const stop = new AbortController();
      const ctx = context(ranges(chunked), inline, stop.signal);
      let id = "";
      await expect(
        pausedLoad(ctx, account, async (batch) => {
          id = batch;
          stop.abort();
        }),
      ).rejects.toThrow("CSV import failed");
      expect(await state(id)).toEqual({ status: "failed", stamped: true, row_count: 0, rows: 0 });
    });
  },
  20000,
);

test.each([true, false])(
  "[control:B11-CRASH] inline=%s redelivers a rolled back load that missed the end hook",
  async (inline) => {
    await stores.withCommittedSpace("EUR", "EUR", async (account) => {
      const stop = new AbortController();
      const ctx = context(ranges(chunked), inline, stop.signal);
      let attempts = 0;
      const interrupted: ExplicitJobContext = {
        ...ctx,
        withTransaction: (work) => {
          if (++attempts > 2) throw new Error("Worker stopped");
          return ctx.withTransaction(work);
        },
      };
      let id = "";
      await expect(
        pausedLoad(interrupted, account, async (batch) => {
          id = batch;
          stop.abort();
        }),
      ).rejects.toThrow("CSV import failed");
      expect(attempts).toBe(3);
      expect(await state(id)).toEqual({ status: "running", stamped: true, row_count: 0, rows: 0 });
      expect(await run(payloadOf(id), context(ranges(chunked), inline))).toEqual({
        imported: writes.TRANSACTIONS_INSERT_ROWS_PER_STATEMENT + 1,
        skipped: 0,
        invalid: 0,
      });
    });
  },
  20000,
);

test("[control:B11-LOCK] a Trigger load completes while all eight API connections wait to record failure", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (account) => {
    let callbacks: Promise<void>[] = [];
    let id = "";
    const result = await pausedLoad(context(ranges(chunked)), account, async (batch) => {
      id = batch;
      const entered = Promise.withResolvers<void>();
      let held = 0;
      callbacks = Array.from({ length: 8 }, () => {
        const ctx = context(ranges(chunked), true);
        return endUnfinishedRun(payloadOf(batch), {
          ...ctx,
          withTransaction: (work) =>
            ctx.withTransaction(async (tx, record) => {
              await tx.execute(sql`select 1`);
              if (++held === 8) entered.resolve();
              return work(tx, record);
            }),
        });
      });
      await entered.promise;
    });
    await Promise.all(callbacks);
    expect(result.imported).toBe(writes.TRANSACTIONS_INSERT_ROWS_PER_STATEMENT + 1);
    expect(await state(id)).toMatchObject({ status: "completed", rows: result.imported });
  });
}, 20000);

test.each([
  [8, true],
  [10, false],
] as const)(
  "[control:B11-CAPACITY] %i concurrent jobs, inline=%s, buffer all ranges before loading",
  async (count, inline) => {
    const parts = Math.ceil(FILE_BYTES / RANGE_BYTES);
    const start = header + "2026-01-01,Test,,1.00,EUR,,,";
    const bytes = Buffer.from(start.padEnd(FILE_BYTES, "x"));
    await stores.withCommittedSpace("EUR", "EUR", async (account) => {
      const read = ranges(bytes);
      const loaded = Promise.withResolvers<void>();
      let calls = 0;
      const jobs = await Promise.all(
        Array.from({ length: count }, async () => {
          const accountId = await mintAccount(stores.owner, account.spaceId, "EUR");
          const payload = await pending({ ...account, accountId }, bytes);
          const callApi: InternalApiCaller = async (procedure, input) => {
            await api.execute(sql`select 1`);
            const reply = await read(procedure, input);
            if (++calls === count * parts) loaded.resolve();
            if (RANGE_INPUT.parse(input).offset === (parts - 1) * RANGE_BYTES) await loaded.promise;
            return reply;
          };
          return { payload, callApi };
        }),
      );
      const results = await Promise.all(
        jobs.map(async ({ payload, callApi }) => {
          if (inline) return run(payload, context(callApi, true));
          const worker = createDatabase(loginAs("sumdoor_jobs", "sumdoor_jobs"), { max: 1 });
          try {
            return await run(payload, context(callApi, false, undefined, worker));
          } finally {
            await worker.$client.end();
          }
        }),
      );
      expect(results.map((row) => row.imported)).toEqual(Array(count).fill(1));
      expect(calls).toBe(count * parts);
    });
  },
  30000,
);

test("[control:B11-STALE] project a stale run only in production and reject excess bytes before any insert", async () => {
  const row = { status: "running", startedAt: "2026-01-01T00:00:00Z" } as const;
  const start = Date.parse(row.startedAt);
  expect(importStatus(row, true, start + 300_000)).toBe("running");
  expect(importStatus(row, true, start + 329_999)).toBe("running");
  expect(importStatus(row, true, start + 330_000)).toBe("failed");
  expect(importStatus(row, false, start + 330_000)).toBe("running");
  await stores.withCommittedSpace("EUR", "EUR", async (account) => {
    const payload = await pending(account);
    await expect(run(payload, context(ranges(Buffer.alloc(FILE_BYTES + 1))))).rejects.toThrow(
      "CSV import failed",
    );
    expect(await state(payload.importBatchId)).toMatchObject({ status: "failed", rows: 0 });
  });
});

test("I6_flow_type_precedence a CSV credit on a card starts as a refund", async () => {
  const bytes = Buffer.from(header + "2026-10-30,Credit,,-2.50,EUR,,,\n");
  await stores.withCommittedSpace("EUR", "EUR", async (account) => {
    await db`update accounts set kind='credit_card',classification='liability' where id=${account.accountId}`;
    const payload = await pending(account, bytes);
    expect(await run(payload, context(ranges(bytes)))).toEqual({
      imported: 1,
      skipped: 0,
      invalid: 0,
    });
    const [row] =
      await db`select amount_minor::int,kind,flow_type from transactions where import_batch_id=${payload.importBatchId}`;
    expect(row).toEqual({ amount_minor: 250, kind: "refund", flow_type: "refund" });
  });
});
