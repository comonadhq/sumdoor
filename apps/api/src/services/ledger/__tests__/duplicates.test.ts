import { afterAll, expect, test } from "bun:test";

import { createImportBatch } from "@sumdoor/db/queries/import-batches";
import { duplicateCandidates } from "@sumdoor/db/schema";
import { TASK_PAYLOADS } from "@sumdoor/jobs";
import { orderedIds } from "@sumdoor/ledger/candidates";
import { eq, sql } from "drizzle-orm";

import { openDatabase } from "../../../__tests__/harness";
import { createJobDispatcher } from "../../jobs/dispatch";
import { detectDuplicates, scoreOverlaps } from "../duplicates";
import { run } from "../jobs/detect-duplicates";
import { openRecomputeStores } from "./recompute-commits";
import { insertInBase } from "./recompute-fixture";
import { mintAccount } from "./snapshot-fixture";

const api = openDatabase();
const stores = openRecomputeStores(4);
const db = stores.owner.$client;
const task = "ledger.detect_duplicates";
const candidates = (spaceId: string) =>
  stores.jobs.select().from(duplicateCandidates).where(eq(duplicateCandidates.spaceId, spaceId));
afterAll(async () => {
  await stores.close();
  await api.$client.end();
});

test("[control:B21-LOCK] detection waits in ID order and scores the committed edit", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const [aId, bId] = orderedIds(crypto.randomUUID(), crypto.randomUUID());
    for (const id of [aId, bId]) {
      await insertInBase(stores.owner, space, { id, rawDescription: "AB" });
    }
    const held = Promise.withResolvers<void>();
    const detector = Promise.withResolvers<number>();
    const outcomes = await Promise.allSettled([
      db.begin(async (writer) => {
        await writer`select id from transactions where id = ${aId} for update`;
        held.resolve();
        const pid = await detector.promise;
        const deadline = Date.now() + 3000;
        for (;;) {
          const [waiter] =
            await writer`select pg_backend_pid() = any(pg_blocking_pids(${pid}::int)) as blocked`;
          if (waiter?.blocked) break;
          if (Date.now() > deadline) throw new Error("Detection did not wait for the first row");
          await Bun.sleep(5);
        }
        await writer`select id from transactions where id in (${aId}, ${bId}) order by id asc for update`;
        await writer`update transactions set raw_description = 'AB X' where id = ${bId}`;
      }),
      stores.jobs.transaction(async (tx) => {
        const [backend] = await tx.execute(sql`select pg_backend_pid() as pid`);
        detector.resolve(Number(backend?.pid));
        await held.promise;
        return detectDuplicates(tx, spaceId, { transactionId: bId });
      }),
    ]);
    for (const outcome of outcomes) {
      if (outcome.status === "rejected") throw outcome.reason;
    }
    expect(await candidates(spaceId)).toMatchObject([{ aId, bId, tier: 5, score: 0.6 }]);
  });
});

test("[control:B21-REPLAY] concurrent opposite arrivals share one decision, date and notice", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const first = await insertInBase(stores.owner, space, {
      rawDescription: "AB",
      bookedDate: "2026-10-23",
      authorizedDate: "2026-10-20",
    });
    const second = await insertInBase(stores.owner, space, {
      rawDescription: "AB X",
      bookedDate: "2026-10-26",
    });
    const [aId, bId] = orderedIds(first, second);
    const trigger = createJobDispatcher({
      database: api,
      env: { NODE_ENV: "production", TRIGGER_SECRET_KEY: "test" },
      triggerSender: async (id, input) => {
        const payload = TASK_PAYLOADS[task].parse(input);
        expect({ id, payload }).toEqual({ id: task, payload: { spaceId, transactionId: first } });
        expect(await run(payload, stores.jobContext("routed"))).toEqual(payload);
        return { mode: "trigger", runId: "routed", taskId: id };
      },
    });
    const inline = createJobDispatcher({ database: api, env: { NODE_ENV: "test" } });
    const one = { spaceId, transactionId: first },
      two = { spaceId, transactionId: second };
    const replay = () =>
      Promise.all([
        trigger.dispatchNow(task, one),
        inline.dispatchNow(task, one),
        inline.dispatchNow(task, two),
      ]);
    expect((await replay()).map((r) => r.mode)).toEqual(["trigger", "inline", "inline"]);
    const initial = await candidates(spaceId);
    expect(initial).toMatchObject([
      {
        aId,
        bId,
        status: "open",
        tier: 5,
        score: 0.6,
        evidence: { sameAmount: true, daysApart: 3, descriptorSimilarity: 0.6 },
      },
    ]);
    await replay();
    expect(await candidates(spaceId)).toEqual(initial);
    for (const status of ["dismissed", "merged"] as const) {
      await db`update duplicate_candidates set status=${status} where space_id=${spaceId}`;
      const decided = await candidates(spaceId);
      await replay();
      expect(await candidates(spaceId)).toEqual(decided);
    }
    const notices =
      await db`select payload from activities where space_id=${spaceId} and type='duplicate_found'`;
    expect([...notices]).toEqual([
      { payload: { tier: 5, count: 1, candidateIds: [initial[0]?.id] } },
    ]);
  });
});

test("[control:B21-SCOPE] a job cannot read another Space or propose hidden, held or unrelated rows", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const row = { rawDescription: "AB", bookedDate: "2026-10-27" };
    const id = await insertInBase(stores.owner, space, row);
    const live = await insertInBase(stores.owner, space, row);
    for (const fields of [
      { synthetic: true },
      { splitsStale: true },
      { removedAt: "2026-10-28T00:00:00Z" },
      { mergedIntoId: live },
      { supersededById: live },
      { status: "excluded" },
      { status: "needs_review" },
      { status: "pending" },
      { bookedDate: "2026-10-31", authorizedDate: row.bookedDate },
      { bookedDate: "2026-10-23", authorizedDate: row.bookedDate },
      { amountMinor: 1000 },
      { amountMinor: -1001 },
      { rawDescription: " " },
    ] as const)
      await insertInBase(stores.owner, space, { ...row, ...fields });
    for (const currency of ["EUR", "USD"]) {
      const accountId = await mintAccount(stores.owner, spaceId, currency);
      await insertInBase(stores.owner, { spaceId, accountId, currency }, row);
    }
    await stores.withCommittedSpace("EUR", "EUR", async (other) => {
      const wrong = { spaceId: other.spaceId, transactionId: id };
      expect(await run(wrong, stores.jobContext("foreign"))).toEqual(wrong);
      expect(await candidates(other.spaceId)).toEqual([]);
      expect(await candidates(spaceId)).toEqual([]);
      expect(
        await db`select id from activities where space_id in (${spaceId},${other.spaceId}) and type='duplicate_found'`,
      ).toHaveLength(0);
    });
    await run({ spaceId, transactionId: id }, stores.jobContext("owner"));
    const [aId, bId] = orderedIds(id, live);
    expect(await candidates(spaceId)).toMatchObject([{ aId, bId, tier: 4, score: 1 }]);
  });
});

test("[control:B21-BATCH] pending, failed, cancelled and foreign loads leave no candidate", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId, accountId } = space;
    const batch = await createImportBatch(stores.owner, spaceId, {
      accountId,
      source: "csv",
      fileSha256: "a".repeat(64),
      signage: "outflow_negative",
    });
    if (!batch) throw new Error("Missing batch");
    const input = { spaceId, importBatchId: batch.id };
    await insertInBase(stores.owner, space, { rawDescription: "AB" });
    await insertInBase(stores.owner, space, { rawDescription: "AB", importBatchId: batch.id });
    for (const status of ["pending", "running", "failed"]) {
      await db`update import_batches set status=${status} where id=${batch.id}`;
      await run(input, stores.jobContext(status));
      expect(await candidates(spaceId)).toEqual([]);
    }
    await db`update import_batches set status='completed' where id=${batch.id}`;
    const stop = new AbortController();
    stop.abort();
    await expect(
      run(input, { ...stores.jobContext("cancelled"), signal: stop.signal }),
    ).rejects.toThrow();
    await run({ ...input, spaceId: crypto.randomUUID() }, stores.jobContext("foreign"));
    expect(await candidates(spaceId)).toEqual([]);
    await Promise.all([run(input, stores.jobContext("one")), run(input, stores.jobContext("two"))]);
    const initial = await candidates(spaceId);
    expect(initial).toMatchObject([{ status: "open", tier: 4 }]);
    await db`update duplicate_candidates set status='dismissed' where space_id=${spaceId}`;
    await run(input, stores.jobContext("retry"));
    expect(await candidates(spaceId)).toMatchObject([
      { id: initial[0]?.id, status: "dismissed", createdAt: initial[0]?.createdAt },
    ]);
    expect(
      await db`select id from activities where space_id=${spaceId} and type='duplicate_found'`,
    ).toHaveLength(0);
  });
});

test("scoreOverlaps preserves the statement position when the first match fails", () => {
  const row = {
    spaceId: crypto.randomUUID(),
    accountId: crypto.randomUUID(),
    id: crypto.randomUUID(),
    bookedDate: "2026-10-24",
    effectiveDate: "2026-10-24",
    currency: "EUR",
    amountMinor: -100,
    description: "AB",
    status: "posted",
    synthetic: false,
    provider: "csv",
  } as const;
  const neighbour = {
    ...row,
    id: crypto.randomUUID(),
    importBatchId: null,
    providerBankRef: null,
  };
  const inputs = [
    { ...row, description: "ZZ" },
    { ...row, id: crypto.randomUUID() },
  ];
  const matches = [
    { ...neighbour, position: 0 },
    { ...neighbour, position: 1 },
  ];
  const scored = scoreOverlaps(inputs, matches);
  expect(scored).toMatchObject([
    { position: 1, transactionId: neighbour.id, result: { tier: 4, score: 1 } },
  ]);
  expect(scoreOverlaps(inputs, matches)).toEqual(scored);
});
