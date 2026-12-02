import { describe, expect, test } from "bun:test";

import { openDatabase } from "../__tests__/harness";
import { createHealthRouter, pingDatabase } from "./health";

describe("API health routes (B04/S1) [control:H-routes]", () => {
  test("GET /health answers 200 with service, status, and build SHA", async () => {
    const db = openDatabase();
    try {
      const router = createHealthRouter({
        database: db,
        env: { SUMDOOR_BUILD_SHA: "abc1234" },
      });
      const res = await router.request("/health");
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        service: "api",
        status: "ok",
        sha: "abc1234",
      });
    } finally {
      await db.$client.end();
    }
  });

  test("GET /health/ready reports 200 when db and Supabase are healthy and 503 when either fails", async () => {
    const db = openDatabase();
    try {
      const okRouter = createHealthRouter({
        database: db,
        env: { SUMDOOR_BUILD_SHA: "abc1234", SUPABASE_URL: "https://auth.sumdoor.com" },
        fetchImpl: async () => new Response('{"keys":[]}', { status: 200 }),
      });
      const okRes = await okRouter.request("/health/ready");
      expect(okRes.status).toBe(200);
      expect(await okRes.json()).toEqual({
        service: "api",
        status: "ok",
        sha: "abc1234",
        checks: { db: "ok", supabase: "ok" },
      });

      const supabaseDownRouter = createHealthRouter({
        database: db,
        env: { SUMDOOR_BUILD_SHA: "abc1234", SUPABASE_URL: "https://auth.sumdoor.com" },
        fetchImpl: async () => new Response("down", { status: 503 }),
      });
      const supabaseDownRes = await supabaseDownRouter.request("/health/ready");
      expect(supabaseDownRes.status).toBe(503);
      expect(await supabaseDownRes.json()).toEqual({
        service: "api",
        status: "not_available",
        sha: "abc1234",
        checks: { db: "ok", supabase: "not_available" },
      });
    } finally {
      await db.$client.end();
    }

    const brokenDb = openDatabase("postgresql://sumdoor_api:wrong@127.0.0.1:1/postgres");
    try {
      const failRouter = createHealthRouter({
        database: brokenDb,
        env: { SUMDOOR_BUILD_SHA: "abc1234" },
      });
      const failRes = await failRouter.request("/health/ready");
      expect(failRes.status).toBe(503);
      expect(await failRes.json()).toEqual({
        service: "api",
        status: "not_available",
        sha: "abc1234",
        checks: { db: "not_available", supabase: "not_configured" },
      });
    } finally {
      await brokenDb.$client.end();
    }
  });

  test("GET /health/dependencies reports ok when healthy and degraded when a dependency fails", async () => {
    const db = openDatabase();
    try {
      const okRouter = createHealthRouter({
        database: db,
        env: { SUMDOOR_BUILD_SHA: "abc1234", RESEND_API_KEY: "re_test" },
        fetchImpl: async () => new Response("ok", { status: 200 }),
      });
      const okRes = await okRouter.request("/health/dependencies");
      expect(okRes.status).toBe(200);
      expect(await okRes.json()).toEqual({
        service: "api",
        status: "ok",
        sha: "abc1234",
        dependencies: { resend: "ok", trigger: "not_configured" },
      });

      const degradedRouter = createHealthRouter({
        database: db,
        env: {
          SUMDOOR_BUILD_SHA: "abc1234",
          RESEND_API_KEY: "re_test",
          TRIGGER_SECRET_KEY: "tr_test",
        },
        fetchImpl: async (url) =>
          url.includes("trigger.dev")
            ? new Response("unauthorized", { status: 401 })
            : new Response("ok", { status: 200 }),
      });
      const degradedRes = await degradedRouter.request("/health/dependencies");
      expect(degradedRes.status).toBe(200);
      expect(await degradedRes.json()).toEqual({
        service: "api",
        status: "degraded",
        sha: "abc1234",
        dependencies: { resend: "ok", trigger: "not_available" },
      });
    } finally {
      await db.$client.end();
    }
  });

  test("pingDatabase handles pre-aborted signals, rejecting cancel(), and Fly suspend CONNECTION_CLOSED reconnect", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      let createdOnPreAbort = 0;
      const preAborted = new AbortController();
      preAborted.abort();
      await expect(
        pingDatabase(
          {
            $client: () => {
              createdOnPreAbort += 1;
              return Object.assign(Promise.resolve([]), { cancel: () => undefined });
            },
          },
          preAborted.signal,
        ),
      ).rejects.toThrow("probe_timeout");
      expect(createdOnPreAbort).toBe(0);

      let cancelCalled = 0;
      const activeAbort = new AbortController();
      const pending = pingDatabase(
        {
          $client: () => {
            let rejectQuery: ((err: Error) => void) | undefined;
            const promise = new Promise<never>((_resolve, reject) => {
              rejectQuery = reject;
            });
            return Object.assign(promise, {
              cancel: () => {
                cancelCalled += 1;
                rejectQuery?.(new Error("canceled"));
                return Promise.reject(new Error("cancel_socket_unreachable"));
              },
            });
          },
        },
        activeAbort.signal,
      );
      activeAbort.abort();
      await expect(pending).rejects.toThrow("canceled");
      await Bun.sleep(10);
      expect(cancelCalled).toBe(1);
      expect(unhandled).toEqual([]);

      let attempts = 0;
      await pingDatabase(
        {
          $client: () => {
            attempts += 1;
            if (attempts === 1) {
              const dropped = Object.assign(new Error("connection dropped"), {
                code: "CONNECTION_CLOSED",
              });
              return Object.assign(Promise.reject(dropped), { cancel: () => undefined });
            }
            return Object.assign(Promise.resolve([{ "?column?": 1 }]), {
              cancel: () => undefined,
            });
          },
        },
        new AbortController().signal,
      );
      expect(attempts).toBe(2);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("in production, missing SUPABASE_URL/JWKS fails /health/ready 503 and missing TRIGGER_SECRET_KEY marks /health/dependencies degraded", async () => {
    const db = openDatabase();
    try {
      const prodRouter = createHealthRouter({
        database: db,
        env: { NODE_ENV: "production", SUMDOOR_BUILD_SHA: "abc1234", RESEND_API_KEY: "re_test" },
        fetchImpl: async () => new Response("ok", { status: 200 }),
      });

      const readyRes = await prodRouter.request("/health/ready");
      expect(readyRes.status).toBe(503);
      expect(await readyRes.json()).toEqual({
        service: "api",
        status: "not_available",
        sha: "abc1234",
        checks: { db: "ok", supabase: "not_available" },
      });

      const depsRes = await prodRouter.request("/health/dependencies");
      expect(depsRes.status).toBe(200);
      expect(await depsRes.json()).toEqual({
        service: "api",
        status: "degraded",
        sha: "abc1234",
        dependencies: { resend: "ok", trigger: "not_available" },
      });
    } finally {
      await db.$client.end();
    }
  });
});
