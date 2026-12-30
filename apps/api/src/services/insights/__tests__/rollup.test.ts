import { afterAll, expect, test } from "bun:test";

import { listRollups, rollupMinorUnits } from "@sumdoor/db/queries/rollups";
import { inRole } from "@sumdoor/db/test/roles";
import { type ChildSpec, TASK_PAYLOADS, type TaskPayload } from "@sumdoor/jobs";
import { sql } from "drizzle-orm";

import { openDatabase, OTHER_ID, userPrincipal } from "../../../__tests__/harness";
import { dispatchConsumers } from "../../emission";
import { runInlineAmbientBody } from "../../jobs/context";
import { INLINE_BODIES } from "../../jobs/inline-bodies";
import { mergeReceipt } from "../../ledger/__tests__/confirmed-merge";
import { openRecomputeStores } from "../../ledger/__tests__/recompute-commits";
import { insertInBase, type MintedAccount } from "../../ledger/__tests__/recompute-fixture";
import { insertRow } from "../../ledger/__tests__/snapshot-fixture";
import { reportRows } from "../../ledger/read-contracts";
import { defaultActivityRegistry } from "../../notifications/registry";
import { undoActivity } from "../../notifications/undo";
import { run } from "../jobs/rollup";
import { monthGroups } from "../monthly";
import { readSankey } from "../read-contracts";

const stores = openRecomputeStores(3);
const api = openDatabase();
const october = { from: "2026-10-01", to: "2026-10-31", basis: "accrual" } as const;
const september = { ...october, from: "2026-09-01", to: "2026-09-30" };
type Input = TaskPayload<"analytics.rollup">;

afterAll(async () => {
  await stores.close();
  await api.$client.end();
});

function fixture(work: (space: MintedAccount) => Promise<void>) {
  return stores.withCommittedSpace("EUR", "EUR", async (space) => {
    await stores.owner.execute(sql`update public.accounts set history_complete_from = '2026-01-01'
      where space_id = ${space.spaceId}`);
    await work(space);
  });
}

function routed(input: Input) {
  const ctx = stores.jobContext(crypto.randomUUID());
  return ctx.withTransaction((db, recordEvents) => run(input, { ...ctx, db, recordEvents }));
}

function inline(input: Input, refuseAudit = false) {
  const ctx = stores.jobContext(crypto.randomUUID());
  return runInlineAmbientBody({ ...ctx, database: api }, async (job) => {
    const output = await INLINE_BODIES["analytics.rollup"].run(input, job);
    if (refuseAudit) await job.db.execute(sql`reset role`);
    return output;
  });
}

function audits(spaceId: string) {
  return stores.owner
    .execute(sql`select band, priority, undo, payload, dedup_key from public.activities
    where space_id = ${spaceId} and type = 'rollup_rebuilt' order by created_at`);
}

function compare({ userId, spaceId }: MintedAccount, hit: boolean, query: unknown = october) {
  return api.transaction((tx) =>
    inRole(tx, { role: "authenticated", userId }, async (db) => {
      let hits = 0;
      const direct = await readSankey(db, spaceId, query);
      const cached = await readSankey(db, spaceId, query, {
        useRollup: true,
        onRollupHit: () => hits++,
      });
      expect(JSON.stringify(cached)).toBe(JSON.stringify(direct));
      expect(hits).toBe(Number(hit));
      return direct;
    }),
  );
}

test("I15_rollups_idempotent [control:B15-REUSE] both bases and a custom range preserve every link, name and residual", () =>
  fixture(async (space) => {
    const { spaceId, userId } = space;
    const merchantId = "b1800000-0000-4000-8000-000000000001";
    await insertInBase(stores.owner, space, {
      bookedDate: september.from,
      amountMinor: 100,
      flowType: "income",
    });
    const id = await insertInBase(stores.owner, space, {
      amountMinor: -30,
      merchantId,
      merchantSource: "exact",
      merchantConfidence: 100,
    });
    await insertInBase(stores.owner, space, { amountMinor: -12 });
    await stores.owner
      .execute(sql`insert into public.space_merchant_overrides(space_id, merchant_id, display_name)
      values (${spaceId}, ${merchantId}, 'Fixture shop')`);
    await compare(space, false);
    const input = { spaceId, syncRunId: crypto.randomUUID() };
    expect(await routed(input)).toEqual({ spaceId });
    expect(await inline(input)).toEqual({ spaceId });
    expect(await audits(spaceId)).toMatchObject([
      {
        band: "audit",
        priority: 4,
        undo: null,
        payload: { syncRunId: input.syncRunId, months: [september.from, october.from] },
      },
    ]);
    for (const basis of ["cash", "accrual"] as const) {
      const full = await compare(space, true, { ...october, basis });
      if (full.state !== "ready") throw new Error(full.state);
      expect(full.data.merchants).toEqual([{ id: merchantId, name: "Fixture shop" }]);
      const ledger = await reportRows(stores.jobs, spaceId, { ...october, basis });
      if (ledger.state !== "ready") throw new Error(ledger.state);
      const stored = await listRollups(stores.jobs, spaceId, {
        basis,
        fromMonth: october.from,
        toMonth: october.from,
      });
      expect(stored).toEqual(expect.arrayContaining(monthGroups(ledger.data, spaceId, null)));
      const [row] = stored;
      expect(row?.sourceRevision).toBe(ledger.data.sourceRevision);
      expect(row?.sourceRevision).not.toBe(full.data.sourceRevision);
      const custom = { period: "custom", from: september.from, to: october.to, basis };
      expect(await compare(space, true, custom)).toMatchObject({
        data: {
          summary: {
            keptInAccountsMinor: 58,
            fromSavingsCreditMinor: 0,
          },
        },
      });
    }
    await compare(space, false, { ...october, from: "2026-10-02" });
    await api.transaction((tx) =>
      inRole(tx, { role: "authenticated", userId: OTHER_ID }, async (db) => {
        expect(userId).not.toEqual(OTHER_ID);
        expect(await listRollups(db, spaceId)).toEqual([]);
        expect(await readSankey(db, spaceId, october, { useRollup: true })).toMatchObject({
          state: "not_available",
        });
      }),
    );
    await stores.owner.execute(
      sql`update public.transactions set booked_date = '2026-09-18' where id = ${id}`,
    );
    await compare(space, false);
    await compare(space, false, september);
    await routed(input);
    await inline(input);
    await compare(space, true);
    await compare(space, true, september);
    expect(await audits(spaceId)).toHaveLength(2);
  }));

test("I15_rollups_idempotent [control:B15-BATCH] a moved Import survives replay, Undo, restore and a second Undo", () =>
  fixture(async (space) => {
    const { spaceId, accountId } = space;
    const importBatchId = crypto.randomUUID();
    await stores.owner.execute(sql`insert into public.import_batches
      (id, space_id, account_id, source, file_sha256, signage, status)
      values (${importBatchId}, ${spaceId}, ${accountId}, 'csv', repeat('a',64), 'outflow_negative','completed')`);
    const id = await insertInBase(stores.owner, space, { importBatchId, amountMinor: -42 });
    const input = { spaceId, importBatchId };
    await inline(input);
    await routed(input);
    await compare(space, true);
    await stores.owner.execute(
      sql`update public.transactions set booked_date = '2026-09-10' where id = ${id}`,
    );
    expect(await compare(space, false)).toMatchObject({
      state: "empty",
      period: { from: october.from, to: october.to },
    });
    await compare(space, false, september);
    await routed(input);
    expect(await listRollups(stores.jobs, spaceId)).toMatchObject([
      { month: september.from, importBatchId },
      { month: september.from, importBatchId },
    ]);
    for (const removed of [true, false, true]) {
      await stores.owner.execute(sql`update public.transactions set removed_at =
        case when ${removed} then '2026-10-30'::timestamptz end where id = ${id}`);
      await compare(space, false, september);
      await inline(input);
      await routed(input);
      await compare(space, !removed, september);
      expect(await listRollups(stores.jobs, spaceId)).toHaveLength(removed ? 0 : 2);
    }
    const events = await audits(spaceId);
    expect(new Set(events.map((r) => r.dedup_key)).size).toBe(5);
    expect(events).toHaveLength(5);
  }));

test("[control:B15-ATOMIC] a refused audit rolls back the groups and concurrent retries commit once", () =>
  fixture(async (space) => {
    const { spaceId } = space;
    const transactionId = await insertInBase(stores.owner, space);
    const input = { spaceId, transactionId };
    await expect(inline(input, true)).rejects.toThrow(/activities/);
    expect(await listRollups(stores.jobs, spaceId)).toHaveLength(0);
    expect(await audits(spaceId)).toHaveLength(0);
    await compare(space, false);
    await Promise.all([routed(input), inline(input), routed(input)]);
    expect(await audits(spaceId)).toHaveLength(1);
    expect(await listRollups(stores.jobs, spaceId)).toHaveLength(2);
    await compare(space, true);
  }));

test("[control:B15-SWITCH-RACE] a switch before replacement commits rolls back the stale rebuild", () =>
  fixture(async (space) => {
    const { spaceId } = space;
    await insertInBase(stores.owner, space);
    await routed({ spaceId });
    const previous = await listRollups(stores.jobs, spaceId);
    await insertInBase(stores.owner, space, { amountMinor: -25 });
    let pending: Promise<unknown> | undefined;
    await stores.owner.transaction(async (db) => {
      const [holder] = await db.execute(sql`select pg_backend_pid() as pid
        from public.rollups_monthly where space_id = ${spaceId} for update`);
      if (!holder) throw new Error("Missing rollup");
      pending = routed({ spaceId });
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        const [waiter] = await stores.owner.execute(sql`select pid from pg_stat_activity
          where ${holder.pid}::int = any(pg_blocking_pids(pid))`);
        if (waiter) {
          await db.execute(sql`update public.spaces set base_currency='GBP' where id=${spaceId}`);
          return;
        }
        await Bun.sleep(5);
      }
      throw new Error("Rebuild did not reach the locked month");
    });
    await expect(pending).rejects.toThrow("Base currency changed during rebuild");
    expect(await listRollups(stores.jobs, spaceId)).toEqual(previous);
    expect(await audits(spaceId)).toHaveLength(1);
    await compare(space, false);
  }));

test("[control:B15-BOUNDS] an explicit range refreshes only the selected months", () =>
  fixture(async (space) => {
    const { spaceId } = space;
    await insertInBase(stores.owner, space, { bookedDate: september.from });
    await insertInBase(stores.owner, space);
    await routed({ spaceId, fromMonth: october.from, toMonth: october.from });
    await compare(space, true);
    await compare(space, false, september);
    await inline({ spaceId, fromMonth: september.from, toMonth: september.from });
    await compare(space, true, september);
    await compare(space, true, { ...october, from: september.from });
    expect((await audits(spaceId)).map((row) => row.payload)).toMatchObject([
      { months: [october.from] },
      { months: [september.from] },
    ]);
  }));

test("[control:B15-FRESH] stale, absent and previous currency groups miss, as do active and failed switches", () =>
  fixture(async (space) => {
    const { spaceId } = space;
    await insertInBase(stores.owner, space);
    await routed({ spaceId });
    await stores.owner.execute(
      sql`update public.rollups_monthly set source_revision='stale', expense_minor=9 where space_id=${spaceId}`,
    );
    await compare(space, false);
    await routed({ spaceId });
    await compare(space, true);
    await stores.owner.execute(
      sql`update public.rollups_monthly set currency='USD', expense_minor=7 where space_id=${spaceId}`,
    );
    await compare(space, false);
    for (const currency of ["GBP", "EUR", "GBP"]) {
      await stores.owner.transaction(async (db) => {
        await db.execute(
          sql`update public.transactions set base_currency=${currency} where space_id=${spaceId}`,
        );
        await db.execute(
          sql`update public.spaces set base_currency=${currency} where id=${spaceId}`,
        );
      });
      await compare(space, false);
      await routed({ spaceId });
      await compare(space, true);
      expect((await listRollups(stores.jobs, spaceId)).map((r) => r.currency)).toEqual([
        currency,
        currency,
      ]);
    }
    await stores.owner
      .execute(sql`insert into public.base_currency_runs(space_id,from_currency,to_currency)
      values (${spaceId},'GBP','EUR')`);
    expect(await compare(space, false)).toMatchObject({
      data: { currencySwitch: { status: "updating" } },
    });
    await stores.owner.execute(
      sql`update public.base_currency_runs set status='failed',finished_at=now() where space_id=${spaceId}`,
    );
    expect(await compare(space, false)).toMatchObject({
      data: { currencySwitch: { status: "failed" } },
    });
    await routed({ spaceId });
    expect(await audits(spaceId)).toHaveLength(5);
  }));

test("[control:B15-COVERAGE] missing rates, shallow history and cash without a payment derive from source", () =>
  stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId, accountId, currency } = space;
    const id = await insertInBase(stores.owner, space);
    await routed({ spaceId });
    await stores.owner.execute(
      sql`update public.accounts set history_complete_from='2026-10-15' where space_id=${spaceId}`,
    );
    expect(await compare(space, false)).toMatchObject({
      state: "partial",
      reason: "history_shallow",
    });
    await stores.owner
      .execute(sql`update public.accounts set kind='credit_card',classification='liability',
      history_complete_from='2026-01-01' where space_id=${spaceId}`);
    expect(await compare(space, false, { ...october, basis: "cash" })).toMatchObject({
      state: "empty",
      period: { from: october.from, to: october.to },
      basis: "cash",
      baseCurrency: { code: "EUR" },
    });
    await insertRow(stores.owner, { spaceId, accountId, currency });
    expect(await compare(space, false)).toMatchObject({ state: "partial", reason: "missing_rate" });
    await stores.owner.execute(
      sql`update public.transactions set status='excluded' where id=${id}`,
    );
    expect(await compare(space, false)).toMatchObject({
      state: "not_available",
      reason: "missing_rate",
    });
  }));

test("[control:B15-RANGE-ROLLUP] monthly totals keep exact integers and reject overflow", async () => {
  expect(rollupMinorUnits(9007199254740991n)).toBe(Number.MAX_SAFE_INTEGER);
  expect(() => rollupMinorUnits(-9007199254740993n)).toThrow();
  await fixture(async (space) => {
    await insertInBase(stores.owner, space, { amountMinor: -Number.MAX_SAFE_INTEGER });
    await insertInBase(stores.owner, space, { amountMinor: -2 });
    await expect(routed({ spaceId: space.spaceId })).rejects.toMatchObject({
      code: "out_of_range",
    });
    expect(await audits(space.spaceId)).toHaveLength(0);
  });
});

test("[control:B15-REGISTRY] the real consumers dispatch only source IDs and keep the Activity replay key", () =>
  fixture(checkRegistryReplay));

async function checkRegistryReplay({ spaceId }: MintedAccount) {
  const importBatchId = crypto.randomUUID();
  const calls: ChildSpec[] = [];
  const dispatch = (event: string, correlationId: string) =>
    dispatchConsumers(
      { spaceId, correlationId, door: "job", actorKind: "system" },
      [
        {
          event,
          keyParts: [importBatchId],
          payload: {
            importBatchId,
            postedIds: [crypto.randomUUID()],
            softDeletedIds: [],
            restoredIds: [],
          },
        },
      ],
      {
        transact: (work) => stores.owner.transaction(work),
        log: { info: () => {}, error: () => {} },
        triggerChildrenAndWait: async (children) => {
          calls.push(...children);
          return {
            outcomes: children.map(({ entityId }) => ({
              entityId,
              ok: true,
              runId: "child",
              output: null,
            })),
            failedEntityIds: [],
          };
        },
      },
    );
  for (const event of [
    "transaction.updated",
    "transaction.canonical_moved",
    "transfer.linked",
    "rule.applied",
    "transaction.enriched",
    "base_currency.recomputed",
  ])
    expect(defaultActivityRegistry.consumersFor(event).map((c) => c.id)).toContain(
      "analytics.rollup",
    );
  expect(await dispatch("transaction.posted", "posted")).toEqual([]);
  expect(calls.map((c) => c.id)).toEqual([
    "ledger.enrich",
    "ledger.detect_transfers",
    "ledger.detect_duplicates",
    "recurring.detect",
    "inbox.match",
    "analytics.rollup",
  ]);
  for (const [event, id] of [
    ["import.undone", "one"],
    ["import.undone", "one"],
    ["import.restored", "two"],
    ["import.undone", "three"],
  ] as const)
    expect(await dispatch(event, id)).toEqual([]);
  const runs = calls.filter((c) => c.id === "analytics.rollup");
  expect(runs).toHaveLength(5);
  for (const child of runs)
    expect(TASK_PAYLOADS["analytics.rollup"].parse(child.payload)).toEqual({
      spaceId,
      importBatchId,
    });
  expect(runs[1]?.idempotencyKey).toEqual(runs[2]?.idempotencyKey);
  expect(new Set(runs.map((c) => c.idempotencyKey)).size).toBe(4);
}

test("canonical moves rebuild both report months on merge and Undo", () =>
  fixture(async (space) => {
    const { spaceId, userId } = space;
    const loser = await insertInBase(stores.owner, space, { bookedDate: september.to });
    const survivor = await insertInBase(stores.owner, space, { bookedDate: october.from });
    const months = async () =>
      (await listRollups(stores.jobs, spaceId, { basis: "accrual" }))
        .map((row) => row.month)
        .sort();
    await routed({ spaceId });
    expect(await months()).toEqual([september.from, october.from]);
    const confirmed = await mergeReceipt(
      api,
      stores.owner,
      { spaceId, user: { id: userId } },
      loser,
      survivor,
    );
    expect(await confirmed.deliver()).toEqual([]);
    expect(await months()).toEqual([october.from]);
    await compare(space, true);
    const correlationId = crypto.randomUUID();
    const { events } = await api.transaction((tx) =>
      inRole(tx, { role: "authenticated", userId }, (db) =>
        undoActivity(db, userPrincipal(userId, spaceId), confirmed.id, () => {}, {
          requestId: correlationId,
          triggerAfterCommit: () => {},
        }),
      ),
    );
    expect(
      await dispatchConsumers(
        { spaceId, actorId: userId, actorKind: "user", door: "trpc", correlationId },
        events,
        {
          transact: (work) => stores.owner.transaction(work),
          triggerChildrenAndWait: stores.jobContext(correlationId).triggerChildrenAndWait,
          log: { info: () => {}, error: () => {} },
        },
      ),
    ).toEqual([]);
    expect(await months()).toEqual([september.from, october.from]);
    await compare(space, true, september);
    await compare(space, true);
  }));
