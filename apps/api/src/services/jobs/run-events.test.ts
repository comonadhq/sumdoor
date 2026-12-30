import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import type { Database } from "@sumdoor/db";
import { jobUuid, type TaskDescriptor } from "@sumdoor/jobs";
import { sql } from "drizzle-orm";
import { z } from "zod";

import {
  asServiceRole,
  type MintedUser,
  mintUser,
  openDatabase,
  spaceIdOf,
} from "../../__tests__/harness";
import { asService } from "../../api/roles";
import type { Transaction } from "../../trpc/context";
import { ActivityConsumerFailureError, type DomainEvent } from "../emission";
import { registerActivityConsumer } from "../notifications/events";
import { createRecordedTransaction } from "./context";
import { createJobDispatcher } from "./dispatch";
import type { InlineBodyEntry } from "./inline-bodies";

const PAYLOAD = z.object({ spaceId: jobUuid() });

const ambientTask = {
  payload: PAYLOAD,
  routed: true,
  transactionMode: "ambient",
  usesDb: true,
} as const;

let database: Database;
let user: MintedUser;
let spaceId: string;

const unregisterRuntime = registerActivityConsumer({
  event: "profile.updated",
  id: "test.committed_activity",
  kind: "inline",
  run: async ({ envelope }, runtime) => {
    const [row] = await runtime.transact((db) =>
      db.execute(sql`
      select current_user as role, correlation_id from public.activities
      where space_id = ${envelope.spaceId} and correlation_id = ${envelope.correlationId}`),
    );
    runtime.log.info({
      event: "test.committed_activity",
      ids: { role: String(row?.role), correlationId: String(row?.correlation_id) },
    });
  },
});

beforeAll(async () => {
  database = openDatabase();
  user = await mintUser(`run-events-${crypto.randomUUID()}@sumdoor.localhost`);
  spaceId = await spaceIdOf(database, user.id);
});
afterAll(async () => {
  unregisterRuntime();
  await user.drop();
  await database.$client.end();
});

const changed = (name: string): DomainEvent => ({
  event: "profile.home_country_changed",
  keyParts: [name],
  payload: { to: name },
});

const baseCurrencyChanged = (to: string): DomainEvent => ({
  event: "profile.base_currency_changed",
  keyParts: [spaceId, to],
  payload: { from: "GBP", to },
});

const nameSpace = (name: string) =>
  sql`update public.spaces set name = ${name} where id = ${spaceId}`;

async function rowsOf(name: string, space = spaceId) {
  const rows = await asServiceRole(
    database,
    sql`select type, band, actor_kind, actor_id, door, correlation_id from public.activities
      where space_id = ${space} and payload ->> 'to' = ${name} order by created_at`,
  );
  return [...rows];
}

async function spaceName(): Promise<unknown> {
  const [row] = await asServiceRole(
    database,
    sql`select name from public.spaces where id = ${spaceId}`,
  );
  return row?.name;
}

function dispatcherFor(body: InlineBodyEntry) {
  const descriptor: TaskDescriptor = {
    id: "test.run_events",
    payload: PAYLOAD,
    routed: true,
    transactionMode: body.transactionMode,
    usesDb: true,
  };
  return createJobDispatcher({
    database,
    env: { NODE_ENV: "test" },
    descriptors: { "test.run_events": descriptor },
    bodies: { "test.run_events": body },
  });
}

const systemRow = (correlationId: string) => ({
  type: "home_country_changed",
  band: "audit",
  actor_kind: "system",
  actor_id: null,
  door: "job",
  correlation_id: correlationId,
});

describe("a job commits audit Activities with its changes and writes notices afterwards (T27)", () => {
  test("an inline consumer uses the job's logger and role to read committed rows", async () => {
    const correlationId = crypto.randomUUID();
    const logs: unknown[] = [];
    const run = createRecordedTransaction<Transaction>({
      correlationId,
      transact: (work) => asService(database, "read write", work),
      log: { info: (line) => logs.push(line), error: (line) => logs.push(line) },
    });
    await run(async (_db, recordEvents) => {
      recordEvents(spaceId, [{ event: "profile.updated", keyParts: [spaceId], payload: {} }]);
    });
    expect(logs).toEqual([
      {
        event: "test.committed_activity",
        ids: { role: "sumdoor_service", correlationId },
      },
    ]);
  });

  test("a consumer sees committed changes and both bands once per event, never a rollback", async () => {
    const correlationId = crypto.randomUUID();
    const observed: unknown[] = [];
    const keys: string[] = [];
    const errors: unknown[] = [];
    const run = createRecordedTransaction<Transaction>({
      correlationId,
      transact: (work) => asService(database, "read write", work),
      log: { info: () => {}, error: (entry) => errors.push(entry) },
    });
    const unregister = registerActivityConsumer({
      event: "profile.base_currency_changed",
      id: "test.rebuild",
      kind: "inline",
      run: async ({ idempotencyKey }) => {
        keys.push(idempotencyKey);
        observed.push([await spaceName(), (await rowsOf("CAD")).map((row) => row.band).sort()]);
        if (keys.length === 1) throw new Error("private failure");
      },
    });
    const attempt = (rollback: boolean) =>
      run(async (db, recordEvents) => {
        await db.execute(nameSpace("consumer"));
        recordEvents(spaceId, [baseCurrencyChanged("CAD")]);
        if (rollback) throw new Error("rollback");
        return "committed";
      });
    try {
      await expect(attempt(true)).rejects.toThrow("rollback");
      expect(keys).toEqual([]);
      await expect(attempt(false)).rejects.toThrow(ActivityConsumerFailureError);
      expect(observed).toEqual([["consumer", ["audit", "notify"]]]);
      expect(errors).toEqual([
        {
          event: "activity_consumer_failed",
          ids: {
            eventName: "profile.base_currency_changed",
            consumerId: "test.rebuild",
            spaceId,
            correlationId,
            idempotencyKey: keys[0],
          },
        },
      ]);
      expect(await spaceName()).toBe("consumer");
      expect(await attempt(false)).toBe("committed");
      expect(keys).toHaveLength(2);
      expect(keys[1]).toBe(keys[0]);
      expect(errors).toHaveLength(1);
      expect(await rowsOf("CAD")).toHaveLength(2);
    } finally {
      unregister();
    }
  });

  test("an ambient run writes its row as the system through the job door, under the run's id", async () => {
    const receipt = await dispatcherFor({
      transactionMode: "ambient",
      run: async (_payload, ctx) => {
        await ctx.db.execute(nameSpace("ambient"));
        ctx.recordEvents(spaceId, [changed("ambient")]);
        const inside = await ctx.db.execute(
          sql`select 1 from public.activities where payload ->> 'to' = 'ambient' and space_id = ${spaceId}`,
        );
        expect(inside).toHaveLength(0);
      },
    }).dispatchNow("test.run_events", { spaceId });

    expect(await rowsOf("ambient")).toEqual([systemRow(receipt.runId)]);
    expect(await spaceName()).toBe("ambient");
  });

  test.each([
    ["throws after it records an event", changed("ambient-failed"), "body failed"],
    [
      "records an event no context registered",
      { ...changed("ambient-failed"), event: "wiring.unknown" },
      'event "wiring.unknown" is not registered',
    ],
  ])("an ambient run that %s rolls back and writes no row", async (_case, event, message) => {
    const before = await spaceName();
    const dispatcher = dispatcherFor({
      transactionMode: "ambient",
      run: async (_payload, ctx) => {
        await ctx.db.execute(nameSpace("ambient-failed"));
        ctx.recordEvents(spaceId, [event]);
        await ctx.db.execute(sql`select pg_sleep(0.1)`);
        throw new Error("body failed");
      },
    });
    await expect(dispatcher.dispatchNow("test.run_events", { spaceId })).rejects.toThrow(message);
    expect(await rowsOf("ambient-failed")).toEqual([]);
    expect(await spaceName()).toBe(before);
  });

  test("two calls that record one key for one Space fail the run as one call does, and roll it back", async () => {
    const before = await spaceName();
    const once = [changed("repeated")];
    const recordings: readonly (readonly DomainEvent[])[][] = [[[...once, ...once]], [once, once]];
    for (const calls of recordings) {
      const dispatcher = dispatcherFor({
        transactionMode: "ambient",
        run: async (_payload, ctx) => {
          await ctx.db.execute(nameSpace("repeated"));
          for (const events of calls) ctx.recordEvents(spaceId, events);
        },
      });
      await expect(dispatcher.dispatchNow("test.run_events", { spaceId })).rejects.toThrow(
        'duplicate audit activity "home_country_changed"',
      );
    }
    expect(await rowsOf("repeated")).toEqual([]);
    expect(await spaceName()).toBe(before);
  });

  test("a failed consumer leaves the parent key free for retry and keeps completed step keys", async () => {
    const options = { idempotencyKey: `test.load:${spaceId}:retry` };
    const calls: string[] = [];
    const dispatcher = createJobDispatcher({
      database,
      env: { NODE_ENV: "test" },
      descriptors: {
        "test.load": { ...ambientTask, id: "test.load" },
        "ledger.enrich": { ...ambientTask, id: "ledger.enrich" },
        "ledger.detect_transfers": { ...ambientTask, id: "ledger.detect_transfers" },
        "ledger.detect_duplicates": { ...ambientTask, id: "ledger.detect_duplicates" },
        "recurring.detect": { ...ambientTask, id: "recurring.detect" },
        "inbox.match": { ...ambientTask, id: "inbox.match" },
        "analytics.rollup": { ...ambientTask, id: "analytics.rollup" },
      },
      bodies: {
        "test.load": {
          transactionMode: "ambient",
          run: async (_payload, ctx) => {
            await ctx.db.execute(nameSpace("retry"));
            ctx.recordEvents(spaceId, [baseCurrencyChanged("CHF")]);
            ctx.recordEvents(spaceId, [
              {
                event: "transaction.posted",
                keyParts: ["retry"],
                payload: { transactionId: crypto.randomUUID() },
              },
            ]);
          },
        },
        "ledger.enrich": {
          transactionMode: "ambient",
          run: async () => {
            calls.push("enrich");
          },
        },
        "analytics.rollup": {
          transactionMode: "ambient",
          run: async () => {
            calls.push("rollup");
          },
        },
        "ledger.detect_duplicates": {
          transactionMode: "ambient",
          run: async () => {
            calls.push("duplicates");
          },
        },
        "recurring.detect": {
          transactionMode: "ambient",
          run: async () => {
            calls.push("recurring");
          },
        },
        "inbox.match": {
          transactionMode: "ambient",
          run: async () => {
            calls.push("match");
          },
        },
        "ledger.detect_transfers": {
          transactionMode: "ambient",
          run: async () => {
            calls.push("detect");
            if (calls.length === 2) throw new Error("private failure");
          },
        },
      },
    });
    const attempt = () => dispatcher.dispatchNow("test.load", { spaceId }, options);
    await expect(attempt()).rejects.toMatchObject({
      name: "ActivityConsumerFailureError",
      failures: [
        {
          consumerId: "ledger.detect_transfers",
          event: "transaction.posted",
          spaceId,
          correlationId: `inline:${options.idempotencyKey}`,
          idempotencyKey: expect.stringMatching(/^ledger\.detect_transfers:.*:[a-f0-9]{64}$/),
        },
      ],
    });
    expect(await spaceName()).toBe("retry");
    const rows = await rowsOf("CHF");
    expect(rows.map(({ band }) => band).sort()).toEqual(["audit", "notify"]);
    expect(calls).toEqual(["enrich", "detect"]);
    expect((await attempt()).deduplicated).toBe(false);
    expect((await attempt()).deduplicated).toBe(true);
    expect(calls).toEqual([
      "enrich",
      "detect",
      "detect",
      "duplicates",
      "recurring",
      "match",
      "rollup",
    ]);
    expect(await rowsOf("CHF")).toEqual(rows);
  });

  test("the same posted key runs a child once per Space across job retries", async () => {
    const second = await mintUser(`run-events-second-${crypto.randomUUID()}@sumdoor.localhost`);
    try {
      const secondSpace = await spaceIdOf(database, second.id);
      const calls: string[] = [];
      const dispatcher = createJobDispatcher({
        database,
        env: { NODE_ENV: "test" },
        descriptors: {
          "test.load": { ...ambientTask, id: "test.load" },
          "ledger.enrich": { ...ambientTask, id: "ledger.enrich" },
          "ledger.detect_transfers": { ...ambientTask, id: "ledger.detect_transfers" },
          "ledger.detect_duplicates": { ...ambientTask, id: "ledger.detect_duplicates" },
          "recurring.detect": { ...ambientTask, id: "recurring.detect" },
          "inbox.match": { ...ambientTask, id: "inbox.match" },
          "analytics.rollup": { ...ambientTask, id: "analytics.rollup" },
        },
        bodies: {
          "test.load": {
            transactionMode: "ambient",
            run: async (_payload, ctx) => {
              for (const space of [spaceId, secondSpace]) {
                ctx.recordEvents(space, [
                  {
                    event: "transaction.posted",
                    keyParts: ["same-batch"],
                    payload: { importBatchId: "same-batch" },
                  },
                ]);
              }
            },
          },
          "analytics.rollup": {
            transactionMode: "ambient",
            run: async (payload) => {
              calls.push("rollup:" + PAYLOAD.parse(payload).spaceId);
            },
          },
          "ledger.detect_duplicates": {
            transactionMode: "ambient",
            run: async (payload) => {
              calls.push("duplicates:" + PAYLOAD.parse(payload).spaceId);
            },
          },
          "recurring.detect": {
            transactionMode: "ambient",
            run: async (payload) => {
              calls.push("recurring:" + PAYLOAD.parse(payload).spaceId);
            },
          },
          "inbox.match": {
            transactionMode: "ambient",
            run: async (payload) => {
              calls.push("match:" + PAYLOAD.parse(payload).spaceId);
            },
          },
          "ledger.detect_transfers": {
            transactionMode: "ambient",
            run: async (payload) => {
              calls.push("detect:" + PAYLOAD.parse(payload).spaceId);
            },
          },
          "ledger.enrich": {
            transactionMode: "ambient",
            run: async (payload) => {
              calls.push(PAYLOAD.parse(payload).spaceId);
            },
          },
        },
      });
      await dispatcher.dispatchNow("test.load", { spaceId });
      await dispatcher.dispatchNow("test.load", { spaceId });
      expect(calls).toEqual([
        spaceId,
        "detect:" + spaceId,
        "duplicates:" + spaceId,
        "recurring:" + spaceId,
        "match:" + spaceId,
        "rollup:" + spaceId,
        secondSpace,
        "detect:" + secondSpace,
        "duplicates:" + secondSpace,
        "recurring:" + secondSpace,
        "match:" + secondSpace,
        "rollup:" + secondSpace,
      ]);
    } finally {
      await second.drop();
    }
  });

  test("one key recorded for two Spaces writes one row in each", async () => {
    const second = await mintUser(`run-events-second-${crypto.randomUUID()}@sumdoor.localhost`);
    try {
      const secondSpace = await spaceIdOf(database, second.id);
      const receipt = await dispatcherFor({
        transactionMode: "ambient",
        run: async (_payload, ctx) => {
          ctx.recordEvents(spaceId, [changed("shared")]);
          ctx.recordEvents(secondSpace, [changed("shared")]);
        },
      }).dispatchNow("test.run_events", { spaceId });
      expect(await rowsOf("shared")).toEqual([systemRow(receipt.runId)]);
      expect(await rowsOf("shared", secondSpace)).toEqual([systemRow(receipt.runId)]);
    } finally {
      await second.drop();
    }
  });

  test("[control:T27-JOB-COMMIT] an explicit run emits each committed transaction, drops the rolled-back one, and a retry under its key writes no second row", async () => {
    let attempts = 0;
    const dispatcher = dispatcherFor({
      transactionMode: "explicit",
      run: async (_payload, ctx) => {
        attempts += 1;
        await ctx.withTransaction(async (db, recordEvents) => {
          await db.execute(nameSpace("phase-1"));
          recordEvents(spaceId, [changed("phase-1")]);
        });
        await ctx.withTransaction(async (db, recordEvents) => {
          await db.execute(nameSpace("phase-2"));
          recordEvents(spaceId, [changed("phase-2")]);
          if (attempts === 1) throw new Error("phase 2 failed");
        });
      },
    });
    const options = { idempotencyKey: `test.run_events:${spaceId}:1` };
    const correlationId = `inline:${options.idempotencyKey}`;

    await expect(dispatcher.dispatchNow("test.run_events", { spaceId }, options)).rejects.toThrow(
      "phase 2 failed",
    );
    expect(await rowsOf("phase-1")).toEqual([systemRow(correlationId)]);
    expect(await rowsOf("phase-2")).toEqual([]);

    await dispatcher.dispatchNow("test.run_events", { spaceId }, options);
    expect(attempts).toBe(2);
    expect(await rowsOf("phase-1")).toEqual([systemRow(correlationId)]);
    expect(await rowsOf("phase-2")).toEqual([systemRow(correlationId)]);
  });

  test("a run whose audit row Postgres refuses rolls back its change and every Space's audit rows", async () => {
    const before = await spaceName();
    const dispatcher = dispatcherFor({
      transactionMode: "ambient",
      run: async (_payload, ctx) => {
        await ctx.db.execute(nameSpace("refused"));
        ctx.recordEvents(spaceId, [changed("refused")]);
        ctx.recordEvents(crypto.randomUUID(), [changed("refused")]);
      },
    });
    await expect(dispatcher.dispatchNow("test.run_events", { spaceId })).rejects.toThrow();
    expect(await rowsOf("refused")).toEqual([]);
    expect(await spaceName()).toBe(before);
  });

  test("one event can commit its audit row with the change and its notice afterwards", async () => {
    const receipt = await dispatcherFor({
      transactionMode: "ambient",
      run: async (_payload, ctx) => {
        await ctx.db.execute(nameSpace("both"));
        ctx.recordEvents(spaceId, [baseCurrencyChanged("EUR")]);
      },
    }).dispatchNow("test.run_events", { spaceId });

    const rows = await asServiceRole(
      database,
      sql`select band, xmin = (select xmin from public.spaces where id = ${spaceId}) as same_tx
        from public.activities where space_id = ${spaceId} and correlation_id = ${receipt.runId}
        order by band`,
    );
    expect([...rows]).toEqual([
      { band: "audit", same_tx: true },
      { band: "notify", same_tx: false },
    ]);
  });

  test("a failed notice leaves the change and audit row intact, and retry adds only the notice", async () => {
    const correlationId = crypto.randomUUID();
    let transaction = 0;
    const run = createRecordedTransaction<Transaction>({
      correlationId,
      transact: (work) => {
        transaction += 1;
        return asService(database, transaction === 2 ? "read only" : "read write", work);
      },
    });
    const attempt = () =>
      run(async (db, recordEvents) => {
        await db.execute(nameSpace("notice-retry"));
        recordEvents(spaceId, [baseCurrencyChanged("USD")]);
      });
    const activities = sql`select id, band, correlation_id from public.activities
      where space_id = ${spaceId} and type = 'base_currency_changed' and payload ->> 'to' = 'USD'
      order by band`;

    const consumed: string[] = [];
    const unregister = registerActivityConsumer({
      event: "profile.base_currency_changed",
      id: "test.notice",
      kind: "inline",
      run: async ({ envelope }) => {
        consumed.push(envelope.correlationId);
      },
    });
    try {
      await expect(attempt()).rejects.toMatchObject({ cause: { code: "25006" } });
      expect(consumed).toEqual([]);
      expect(await spaceName()).toBe("notice-retry");
      const beforeRetry = await asServiceRole(database, activities);
      expect([...beforeRetry]).toEqual([
        { id: expect.any(String), band: "audit", correlation_id: correlationId },
      ]);

      await attempt();
      expect(consumed).toEqual([correlationId]);
      expect([...(await asServiceRole(database, activities))]).toEqual([
        ...beforeRetry,
        { id: expect.any(String), band: "notify", correlation_id: correlationId },
      ]);
    } finally {
      unregister();
    }
  });
});
