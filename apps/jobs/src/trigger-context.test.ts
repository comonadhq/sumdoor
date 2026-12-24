import { describe, expect, test } from "bun:test";

import {
  ExplicitTransactionCallApiError,
  ExplicitTransactionChildWaitError,
  type RecordEvents,
} from "@sumdoor/api/jobs/context";
import { createDatabase } from "@sumdoor/db";
import { sql } from "drizzle-orm";

import { runFxDailyTask } from "./tasks/fx/daily";
import {
  createTriggerExplicitContext,
  type FetchLike,
  runTriggerAmbientBody,
  runTriggerExplicitBody,
  type TriggerTransaction,
} from "./trigger-context";

const CI_STACK_URL = "postgresql://sumdoor_api:sumdoor_api@127.0.0.1:54822/postgres";

function testDatabaseUrl(): string {
  const configured = process.env.DATABASE_URL;
  if (configured !== undefined && configured.trim() !== "") return configured;
  if (process.env.CI === "true") return CI_STACK_URL;
  throw new Error(
    "DATABASE_URL is unset: outside CI run against a lane stack (`bun run stack:new <lane>`)",
  );
}

describe("apps/jobs Trigger explicit-transaction adapter (ADR 0005 D1, T30)", () => {
  test("provides no ambient db, calls internal API over HTTP with x-internal-key, and rejects planted callApi inside withTransaction before fetch starts", async () => {
    const requests: Array<{ url: string; key: string | null; body: unknown }> = [];
    const mockFetch: FetchLike = async (input, init) => {
      const headers = new Headers(init?.headers);
      requests.push({
        url: String(input),
        key: headers.get("x-internal-key"),
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return new Response(JSON.stringify({ result: { data: { json: { ok: true } } } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    type StubTx = { readonly kind: "stub" };
    const stubTx: StubTx = { kind: "stub" };
    let txStarts = 0;
    let txReleased = 0;
    const ctx = createTriggerExplicitContext<StubTx>({
      correlationId: "run_stub",
      runTransaction: async (work) => {
        txStarts += 1;
        try {
          return await work(stubTx, () => {});
        } finally {
          txReleased += 1;
        }
      },
      apiInternalUrl: "https://api.sumdoor.com",
      internalApiKey: "secret-internal-key",
      fetch: mockFetch,
      signal: new AbortController().signal,
    });

    expect("db" in ctx).toBe(false);
    expect(txStarts).toBe(0);

    const out = await ctx.callApi("imports.readFile", { id: "batch-1" });
    expect(out).toEqual({ ok: true });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe("https://api.sumdoor.com/trpc/imports.readFile");
    expect(requests[0]?.key).toBe("secret-internal-key");

    await expect(
      ctx.withTransaction(async () => {
        await ctx.callApi("imports.readFile", { id: "batch-1" });
      }),
    ).rejects.toThrow(ExplicitTransactionCallApiError);
    expect(requests).toHaveLength(1);
    expect(txStarts).toBe(1);
    expect(txReleased).toBe(1);

    await expect(
      ctx.withTransaction(async () => {
        await ctx.triggerChildrenAndWait([]);
      }),
    ).rejects.toThrow(ExplicitTransactionChildWaitError);
    expect(txStarts).toBe(2);
    expect(txReleased).toBe(2);

    await expect(
      ctx.withTransaction(async () => {
        await ctx.withTransaction(async () => {});
      }),
    ).rejects.toThrow(/nested/i);
    expect(txStarts).toBe(3);
    expect(txReleased).toBe(3);

    await expect(
      ctx.withTransaction(async () => {
        await ctx.triggerTask("fx.daily", {});
      }),
    ).rejects.toThrow(/triggerTask/i);
    expect(txStarts).toBe(4);
    expect(txReleased).toBe(4);
  });

  test("runTriggerExplicitBody manages a per-run sumdoor_jobs max:1 pool and releases connections between callbacks", async () => {
    const url = new URL(testDatabaseUrl());
    url.username = "sumdoor_jobs";
    url.password = "sumdoor_jobs";

    const roles: string[] = [];
    const output = await runTriggerExplicitBody(
      {
        databaseUrl: url.toString(),
        correlationId: "run_t30_explicit",
        apiInternalUrl: "https://api.sumdoor.com",
        internalApiKey: "secret-internal-key",
        signal: new AbortController().signal,
      },
      async (ctx) => {
        await ctx.withTransaction(async (tx) => {
          const [row] = await tx.execute(sql`select current_user as role`);
          roles.push(String(row?.role ?? ""));
        });
        await ctx.withTransaction(async (tx) => {
          const [row] = await tx.execute(sql`select current_user as role`);
          roles.push(String(row?.role ?? ""));
        });
        return { phases: roles.length };
      },
    );
    expect(roles).toEqual(["sumdoor_jobs", "sumdoor_jobs"]);
    expect(output).toEqual({ phases: 2 });
  });

  test.each([
    ["the pinned day, not the date of its cron timestamp", {}, "2026-10-31"],
    ["the date that a manual run names", { date: "2026-10-08" }, "2026-10-08"],
  ])("[control:T31-CRON-DAY] an fx.daily run takes %s", async (_label, manual, day) => {
    const url = new URL(testDatabaseUrl());
    url.username = "sumdoor_jobs";
    url.password = "sumdoor_jobs";
    const before = process.env.SUMDOOR_TODAY;
    process.env.SUMDOOR_TODAY = "2026-10-31";
    try {
      const requestedDates: Array<string | null> = [];
      const run = runTriggerExplicitBody(
        {
          databaseUrl: url.toString(),
          correlationId: "run_t31_cron_day",
          apiInternalUrl: "https://api.sumdoor.com",
          internalApiKey: "secret-internal-key",
          signal: new AbortController().signal,
        },
        (ctx) =>
          runFxDailyTask({ timestamp: new Date("2026-11-24T16:30:00Z"), ...manual }, ctx, {
            fetch: async (input) => {
              requestedDates.push(new URL(String(input)).searchParams.get("date"));
              return new Response("gone", { status: 503 });
            },
          }),
      );
      await expect(run).rejects.toThrow("fx.daily failed for the ECB history, the daily load");
      expect(requestedDates).toEqual([null, day]);
    } finally {
      if (before === undefined) delete process.env.SUMDOOR_TODAY;
      else process.env.SUMDOOR_TODAY = before;
    }
  });

  test.each([
    ["ambient", "run_t27_ambient"],
    ["explicit", "run_t27_explicit"],
  ] as const)(
    "a Trigger %s run emits its events as sumdoor_jobs after commit, once across two attempts of one run, and none on rollback (T27)",
    async (mode, correlationId) => {
      const url = new URL(testDatabaseUrl());
      const maintenance = createDatabase(
        Object.assign(new URL(url), { username: "postgres", password: "postgres" }).toString(),
        { max: 1 },
      );
      url.username = "sumdoor_jobs";
      url.password = "sumdoor_jobs";
      const userId = crypto.randomUUID();
      const attempt = (spaceId: string, name: string, fail: boolean) => {
        const deps = {
          databaseUrl: url.toString(),
          correlationId,
          apiInternalUrl: "https://api.sumdoor.com",
          internalApiKey: "secret-internal-key",
          signal: new AbortController().signal,
        };
        const work = async (db: TriggerTransaction, recordEvents: RecordEvents) => {
          await db.execute(sql`update public.spaces set name = ${name} where id = ${spaceId}`);
          recordEvents(spaceId, [
            { event: "profile.home_country_changed", keyParts: [name], payload: { to: name } },
          ]);
          if (fail) throw new Error("attempt failed");
        };
        return mode === "ambient"
          ? runTriggerAmbientBody(deps, (ctx) => work(ctx.db, ctx.recordEvents))
          : runTriggerExplicitBody(deps, (ctx) => ctx.withTransaction(work));
      };
      try {
        await maintenance.execute(sql`insert into auth.users (id, email)
          values (${userId}, ${`${userId}@sumdoor.localhost`})`);
        const [space] = await maintenance.execute(
          sql`select id from public.spaces where owner_id = ${userId}`,
        );
        const spaceId = String(space?.id);
        await expect(attempt(spaceId, "failed", true)).rejects.toThrow("attempt failed");
        await attempt(spaceId, "kept", false);
        await attempt(spaceId, "kept", false);
        const rows = await maintenance.execute(sql`select type, actor_kind, actor_id, door,
            correlation_id, payload from public.activities
          where space_id = ${spaceId} and type <> 'space_created'`);
        expect([...rows]).toEqual([
          {
            type: "home_country_changed",
            actor_kind: "system",
            actor_id: null,
            door: "job",
            correlation_id: correlationId,
            payload: { to: "kept" },
          },
        ]);
      } finally {
        await maintenance.execute(sql`delete from auth.users where id = ${userId}`);
        await maintenance.$client.end({ timeout: 1 });
      }
    },
  );

  test("Trigger follow-on triggerTask and triggerChildrenAndWait reject unknown task ids and invalid payloads before SDK dispatch", async () => {
    let sdkCalls = 0;
    const ctx = createTriggerExplicitContext<{ readonly kind: "stub" }>({
      correlationId: "run_stub",
      runTransaction: async (work) => work({ kind: "stub" }, () => {}),
      apiInternalUrl: "https://api.sumdoor.com",
      internalApiKey: "secret-internal-key",
      signal: new AbortController().signal,
      triggerSender: async (id) => {
        sdkCalls += 1;
        return { mode: "trigger", runId: "r_1", taskId: id };
      },
      batchWaiter: async (id, items) => {
        sdkCalls += 1;
        return {
          id: "b_1",
          runs: items.map(() => ({ ok: true as const, id: "r_1", taskIdentifier: id, output: {} })),
        };
      },
    });

    await expect(ctx.triggerTask("unknown.task", {})).rejects.toThrow(/Unknown task id/i);
    await expect(ctx.triggerTask("fx.daily", { date: "not-a-date" })).rejects.toThrow();
    await expect(
      ctx.triggerChildrenAndWait([{ entityId: "e1", id: "unknown.task", payload: {} }]),
    ).rejects.toThrow(/Unknown task id/i);
    await expect(
      ctx.triggerChildrenAndWait([{ entityId: "e1", id: "fx.daily", payload: { date: "bad" } }]),
    ).rejects.toThrow();
    expect(sdkCalls).toBe(0);

    const receipt = await ctx.triggerTask("fx.daily", { date: "2026-10-08" });
    expect(receipt).toEqual({ mode: "trigger", runId: "r_1", taskId: "fx.daily" });
    expect(sdkCalls).toBe(1);
  });
});
