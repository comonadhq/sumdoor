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

  test("GET /health/ready reports 200 when db responds and 503 not_available when db fails", async () => {
    const db = openDatabase();
    try {
      const okRouter = createHealthRouter({
        database: db,
        env: { NECH_BUILD_SHA: "abc1234" },
      });
      const okRes = await okRouter.request("/health/ready");
      expect(okRes.status).toBe(200);
      expect(await okRes.json()).toEqual({
        service: "api",
        status: "ok",
        sha: "abc1234",
        checks: { db: "ok", supabase: "not_configured" },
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

  test("GET /health/dependencies probes Resend and Trigger and reports not_configured when unset", async () => {
    const db = openDatabase();
    try {
      const router = createHealthRouter({
        database: db,
        env: { NECH_BUILD_SHA: "abc1234", RESEND_API_KEY: "re_test" },
        fetchImpl: async () => new Response("ok", { status: 200 }),
      });
      const res = await router.request("/health/dependencies");
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        service: "api",
        status: "ok",
        sha: "abc1234",
        dependencies: { resend: "ok", trigger: "not_configured" },
      });
    } finally {
      await db.$client.end();
    }
  });
});
