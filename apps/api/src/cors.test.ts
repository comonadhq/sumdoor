import { describe, expect, test } from "bun:test";

import { Hono } from "hono";
import { requestId } from "hono/request-id";

import { CONFIRM_TOKEN_HEADER } from "./api/confirm";
import { apiCors } from "./cors";

const LOCAL = {
  NODE_ENV: "development",
  SUMDOOR_APP_URL: "https://app.sumdoor.localhost",
  SUMDOOR_CORS_ORIGINS: " http://localhost:3511 , http://localhost:3521",
};

const ALLOWED_ORIGIN = "http://localhost:3511";
const DISALLOWED_ORIGIN = "https://app.sumdoor.com.example.com";

function varyTokens(res: Response): string[] {
  return (res.headers.get("vary") ?? "")
    .split(",")
    .map((token) => token.trim())
    .filter((token) => token !== "");
}

function appWith(env: Parameters<typeof apiCors>[0]) {
  return new Hono()
    .onError((_error, c) => {
      c.header(CONFIRM_TOKEN_HEADER, "sumdoor_cfm_test-token");
      return c.json({ code: "CONFIRM_REQUIRED" }, 412);
    })
    .use(apiCors(env))
    .use(requestId())
    .get("/health", (c) => c.text("ok"))
    .get(
      "/trpc-vary",
      () =>
        new Response(JSON.stringify({ ok: true }), {
          headers: {
            "content-type": "application/json",
            Vary: "trpc-accept, accept",
          },
        }),
    )
    .get(
      "/vary-has-origin",
      () =>
        new Response("ok", {
          headers: { Vary: "accept, Origin" },
        }),
    )
    .get(
      "/vary-has-origin-lower",
      () =>
        new Response("ok", {
          headers: { Vary: "accept, origin" },
        }),
    )
    .get(
      "/raw",
      () =>
        new Response("raw", {
          status: 201,
          statusText: "Created",
          headers: { "x-custom": "keep" },
        }),
    )
    .get("/redirect", () => Response.redirect("https://app.sumdoor.com/done", 302))
    .get("/frozen", () => {
      const response = new Response("frozen", {
        status: 201,
        statusText: "Created",
        headers: { Vary: "Accept-Encoding", "x-custom": "frozen" },
      });
      Object.defineProperty(response.headers, "append", {
        value: () => {
          throw new TypeError("Headers are immutable");
        },
      });
      Object.defineProperty(response.headers, "set", {
        value: () => {
          throw new TypeError("Headers are immutable");
        },
      });
      return response;
    })
    .delete("/v1/categories/:id", () => {
      throw new Error("confirm required");
    });
}

function getFrom(env: Parameters<typeof apiCors>[0], origin: string) {
  return appWith(env).request("/health", { headers: { Origin: origin } });
}

describe("apiCors", () => {
  test.each([
    ["SUMDOOR_APP_URL", "https://app.sumdoor.localhost"],
    ["the production dashboard", "https://app.sumdoor.com"],
    ["an entry of SUMDOOR_CORS_ORIGINS, trimmed", "http://localhost:3521"],
    ["the local dashboard, outside production", "http://localhost:3501"],
  ])("allows %s with credentials and exposes the Confirm token header", async (_source, origin) => {
    const res = await getFrom(LOCAL, origin);

    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe(origin);
    expect(res.headers.get("access-control-allow-credentials")).toBe("true");
    expect(res.headers.get("access-control-expose-headers")).toBe(CONFIRM_TOKEN_HEADER);
    expect(res.headers.get("vary")).toBe("Origin");
  });

  test.each([
    ["a lookalike of the production dashboard", "https://app.sumdoor.com.example.com"],
    ["the local website", "http://localhost:3500"],
  ])("answers %s with no allowed origin and no exposed headers", async (_case, origin) => {
    const res = await getFrom(LOCAL, origin);

    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    expect(res.headers.get("access-control-expose-headers")).toBeNull();
    expect(res.headers.get("access-control-allow-credentials")).toBeNull();
  });

  test("production drops the local dashboard and keeps the listed origins", async () => {
    const production = { ...LOCAL, NODE_ENV: "production" };

    const local = await getFrom(production, "http://localhost:3501");
    const listed = await getFrom(production, "https://app.sumdoor.com");

    expect(local.headers.get("access-control-allow-origin")).toBeNull();
    expect(local.headers.get("access-control-expose-headers")).toBeNull();
    expect(listed.headers.get("access-control-allow-origin")).toBe("https://app.sumdoor.com");
    expect(listed.headers.get("access-control-expose-headers")).toBe(CONFIRM_TOKEN_HEADER);
  });

  test("a preflight for DELETE allows Authorization, Content-Type and the Confirm token header only", async () => {
    const res = await appWith(LOCAL).request("/v1/categories/cat-1", {
      method: "OPTIONS",
      headers: {
        Origin: "http://localhost:3511",
        "Access-Control-Request-Method": "DELETE",
        "Access-Control-Request-Headers":
          "authorization, content-type, sumdoor-confirm-token, x-forwarded-for",
      },
    });

    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("http://localhost:3511");
    expect(res.headers.get("access-control-allow-credentials")).toBe("true");
    expect(res.headers.get("access-control-allow-headers")).toBe(
      `Authorization,Content-Type,${CONFIRM_TOKEN_HEADER}`,
    );
    expect(res.headers.get("access-control-allow-headers")?.toLowerCase()).not.toContain(
      "x-forwarded-for",
    );
    expect(
      (res.headers.get("access-control-allow-methods") ?? "").split(",").map((m) => m.trim()),
    ).toContain("DELETE");

    const disallowed = await appWith(LOCAL).request("/v1/categories/cat-1", {
      method: "OPTIONS",
      headers: {
        Origin: "https://app.sumdoor.com.example.com",
        "Access-Control-Request-Method": "DELETE",
        "Access-Control-Request-Headers": "authorization, sumdoor-confirm-token",
      },
    });

    expect(disallowed.headers.get("access-control-allow-origin")).toBeNull();
    expect(disallowed.headers.get("access-control-allow-credentials")).toBeNull();
    expect(disallowed.headers.get("access-control-allow-headers")).toBeNull();
    expect(disallowed.headers.get("access-control-expose-headers")).toBeNull();
    expect(disallowed.headers.get("x-request-id")).toBeTruthy();
    expect(varyTokens(disallowed)).toEqual(["Origin"]);
  });

  test("an onError 412 response exposes the Confirm token header only to allowed origins", async () => {
    const allowed = await appWith(LOCAL).request("/v1/categories/cat-1", {
      method: "DELETE",
      headers: { Origin: ALLOWED_ORIGIN, "x-request-id": "req-412-allowed" },
    });

    expect(allowed.status).toBe(412);
    expect(allowed.headers.get(CONFIRM_TOKEN_HEADER)).toBe("sumdoor_cfm_test-token");
    expect(allowed.headers.get("x-request-id")).toBe("req-412-allowed");
    expect(allowed.headers.get("access-control-allow-origin")).toBe(ALLOWED_ORIGIN);
    expect(allowed.headers.get("access-control-allow-credentials")).toBe("true");
    expect(allowed.headers.get("access-control-expose-headers")).toBe(CONFIRM_TOKEN_HEADER);
    expect(allowed.headers.get("vary")).toBe("Origin");

    const disallowed = await appWith(LOCAL).request("/v1/categories/cat-1", {
      method: "DELETE",
      headers: { Origin: DISALLOWED_ORIGIN, "x-request-id": "req-412-disallowed" },
    });

    expect(disallowed.status).toBe(412);
    expect(disallowed.headers.get("x-request-id")).toBe("req-412-disallowed");
    expect(disallowed.headers.get("access-control-allow-origin")).toBeNull();
    expect(disallowed.headers.get("access-control-expose-headers")).toBeNull();
    expect(disallowed.headers.get("access-control-allow-credentials")).toBeNull();
    expect(disallowed.headers.get("vary")).toBe("Origin");
  });

  test.each([
    ["no Origin", undefined, false],
    ["a disallowed Origin", DISALLOWED_ORIGIN, false],
    ["an allowed Origin", ALLOWED_ORIGIN, true],
  ] as const)(
    "keeps existing Vary tokens and appends Origin once for %s",
    async (_label, origin, isAllowed) => {
      const headers: Record<string, string> = { "x-request-id": "req-trpc-vary" };
      if (origin !== undefined) headers.Origin = origin;

      const res = await appWith(LOCAL).request("/trpc-vary", { headers });

      expect(res.status).toBe(200);
      expect(res.headers.get("x-request-id")).toBe("req-trpc-vary");
      expect(varyTokens(res)).toEqual(["trpc-accept", "accept", "Origin"]);
      expect(varyTokens(res).filter((token) => token.toLowerCase() === "origin")).toHaveLength(1);
      if (isAllowed) {
        expect(res.headers.get("access-control-allow-origin")).toBe(ALLOWED_ORIGIN);
        expect(res.headers.get("access-control-allow-credentials")).toBe("true");
        expect(res.headers.get("access-control-expose-headers")).toBe(CONFIRM_TOKEN_HEADER);
      } else {
        expect(res.headers.get("access-control-allow-origin")).toBeNull();
        expect(res.headers.get("access-control-allow-credentials")).toBeNull();
        expect(res.headers.get("access-control-expose-headers")).toBeNull();
      }
    },
  );

  test.each([
    ["no Origin", undefined],
    ["a disallowed Origin", DISALLOWED_ORIGIN],
    ["an allowed Origin", ALLOWED_ORIGIN],
  ] as const)(
    "does not duplicate Origin when Vary already includes it for %s",
    async (_label, origin) => {
      const headers: Record<string, string> = {};
      if (origin !== undefined) headers.Origin = origin;

      const exact = await appWith(LOCAL).request("/vary-has-origin", { headers });
      expect(exact.headers.get("vary")).toBe("accept, Origin");

      const lower = await appWith(LOCAL).request("/vary-has-origin-lower", { headers });
      expect(lower.headers.get("vary")).toBe("accept, origin");
    },
  );

  test.each([
    ["no Origin", undefined, false],
    ["a disallowed Origin", DISALLOWED_ORIGIN, false],
    ["an allowed Origin", ALLOWED_ORIGIN, true],
  ] as const)(
    "preserves x-request-id, headers and Vary on raw, redirect and frozen responses for %s",
    async (_label, origin, isAllowed) => {
      const headers: Record<string, string> = { "x-request-id": "req-raw" };
      if (origin !== undefined) headers.Origin = origin;

      const raw = await appWith(LOCAL).request("/raw", { headers });
      expect(raw.status).toBe(201);
      expect(await raw.text()).toBe("raw");
      expect(raw.headers.get("x-custom")).toBe("keep");
      expect(raw.headers.get("x-request-id")).toBe("req-raw");
      expect(varyTokens(raw)).toEqual(["Origin"]);

      const redirect = await appWith(LOCAL).request("/redirect", { headers });
      expect(redirect.status).toBe(302);
      expect(redirect.headers.get("location")).toBe("https://app.sumdoor.com/done");
      expect(redirect.headers.get("x-request-id")).toBe("req-raw");
      expect(varyTokens(redirect)).toEqual(["Origin"]);

      const frozen = await appWith(LOCAL).request("/frozen", { headers });
      expect(frozen.status).toBe(201);
      expect(await frozen.text()).toBe("frozen");
      expect(frozen.headers.get("x-custom")).toBe("frozen");
      expect(frozen.headers.get("x-request-id")).toBe("req-raw");
      expect(varyTokens(frozen)).toEqual(["Accept-Encoding", "Origin"]);

      for (const res of [raw, redirect, frozen]) {
        if (isAllowed) {
          expect(res.headers.get("access-control-allow-origin")).toBe(ALLOWED_ORIGIN);
          expect(res.headers.get("access-control-allow-credentials")).toBe("true");
          expect(res.headers.get("access-control-expose-headers")).toBe(CONFIRM_TOKEN_HEADER);
        } else {
          expect(res.headers.get("access-control-allow-origin")).toBeNull();
          expect(res.headers.get("access-control-allow-credentials")).toBeNull();
          expect(res.headers.get("access-control-expose-headers")).toBeNull();
        }
      }
    },
  );

  test("clones immutable c.res when header mutation throws after next()", async () => {
    const app = new Hono()
      .use(apiCors(LOCAL))
      .use(requestId())
      .use(async (c, next) => {
        await next();
        c.header = () => {
          throw new TypeError("Headers are immutable");
        };
      })
      .get(
        "/immutable",
        () =>
          new Response("cloned-body", {
            status: 201,
            statusText: "Created",
            headers: { Vary: "trpc-accept, accept", "x-custom": "kept" },
          }),
      );

    const res = await app.request("/immutable", {
      headers: { Origin: DISALLOWED_ORIGIN, "x-request-id": "req-immutable" },
    });

    expect(res.status).toBe(201);
    expect(res.statusText).toBe("Created");
    expect(await res.text()).toBe("cloned-body");
    expect(res.headers.get("x-custom")).toBe("kept");
    expect(res.headers.get("x-request-id")).toBe("req-immutable");
    expect(varyTokens(res)).toEqual(["trpc-accept", "accept", "Origin"]);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });
});
