import { describe, expect, test } from "bun:test";
import { openDatabase } from "../__tests__/harness";
import { createHealthRouter } from "./health";

describe("API health routes (B04/S1) [control:H-routes]", () => {
  test("GET /health answers 200 with service, status, and build SHA", async () => {
    const db = openDatabase();
    try {
      const router = createHealthRouter({
        database: db,
        env: { NECH_BUILD_SHA: "abc1234" },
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
        env: { NECH_BUILD_SHA: "abc1234", SUPABASE_URL: "https://auth.nech.ai" },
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
        env: { NECH_BUILD_SHA: "abc1234", SUPABASE_URL: "https://auth.nech.ai" },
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

    const brokenDb = openDatabase("postgresql://nech_api:wrong@127.0.0.1:1/postgres");
    try {
      const failRouter = createHealthRouter({
        database: brokenDb,
        env: { NECH_BUILD_SHA: "abc1234" },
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
        env: { NECH_BUILD_SHA: "abc1234", RESEND_API_KEY: "re_test" },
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
          NECH_BUILD_SHA: "abc1234",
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
});
