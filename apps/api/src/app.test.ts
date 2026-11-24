import { afterAll, describe, expect, test } from "bun:test";
import { openDatabase } from "./__tests__/harness";
import { createApp } from "./app";
import { publicProcedure, router } from "./trpc/init";
import { appRouter } from "./trpc/routers/_app";

const database = openDatabase();
const app = createApp({ database, env: {}, router: appRouter });

afterAll(() => database.$client.end());

describe("GET /health", () => {
  test("answers 200 with the service status", async () => {
    const res = await app.request("/health");

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toStartWith("application/json");
    expect(await res.json()).toEqual({ service: "api", status: "ok", sha: "dev" });
  });

  test("an unknown path is a 404, not a health answer", async () => {
    const res = await app.request("/healthz");

    expect(res.status).toBe(404);
  });
});

describe("CORS on the app", () => {
  test("a preflight from the local dashboard is allowed with credentials", async () => {
    const res = await app.request("/health", {
      method: "OPTIONS",
      headers: { Origin: "http://localhost:3501", "Access-Control-Request-Method": "GET" },
    });

    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("http://localhost:3501");
    expect(res.headers.get("access-control-allow-credentials")).toBe("true");
  });
});

describe("/trpc", () => {
  test("an unknown procedure answers 404 with the error body and the caller's request id", async () => {
    const res = await app.request("/trpc/nothing.here", {
      headers: { "x-request-id": "req-unknown" },
    });

    expect(res.status).toBe(404);
    expect(res.headers.get("x-request-id")).toBe("req-unknown");
    expect(await res.json()).toEqual({
      error: {
        json: {
          message: "Not found",
          code: -32004,
          data: {
            error: "Not found",
            code: "NOT_FOUND",
            requestId: "req-unknown",
            httpStatus: 404,
          },
        },
      },
    });
  });

  test("without a usable x-request-id the API assigns one and echoes it in body and header", async () => {
    const res = await app.request("/trpc/nothing.here", {
      headers: { "x-request-id": "not usable: spaces and a colon" },
    });
    const assigned = res.headers.get("x-request-id") ?? "";

    expect(assigned).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(await res.json()).toEqual({
      error: {
        json: {
          message: "Not found",
          code: -32004,
          data: { error: "Not found", code: "NOT_FOUND", requestId: assigned, httpStatus: 404 },
        },
      },
    });
  });
});

describe("a batch call on /trpc", () => {
  test("is refused with 400 before any procedure runs", async () => {
    const calls = { count: 0 };
    const counted = router({
      count: publicProcedure.query(() => {
        calls.count += 1;
        return calls.count;
      }),
    });
    const batching = createApp({ database, env: {}, router: counted });

    const res = await batching.request("/trpc/count,count?batch=1&input={}");

    expect([res.status, calls.count]).toEqual([400, 0]);
  });

  test("answers the 400 body with the requestId unknown, because tRPC refuses it before any context", async () => {
    const one = router({ count: publicProcedure.query(() => 1) });
    const batching = createApp({ database, env: {}, router: one });

    const res = await batching.request("/trpc/count,count?batch=1&input={}");

    expect(await res.json()).toEqual({
      error: {
        json: {
          message: "Invalid input",
          code: -32600,
          data: {
            error: "Invalid input",
            code: "BAD_REQUEST",
            reason: "the input could not be read",
            requestId: "unknown",
            httpStatus: 400,
          },
        },
      },
    });
  });
});
