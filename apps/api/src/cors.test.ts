import { describe, expect, test } from "bun:test";

import { Hono } from "hono";

import { CONFIRM_TOKEN_HEADER } from "./api/confirm";
import { apiCors } from "./cors";

const LOCAL = {
  NODE_ENV: "development",
  SUMDOOR_APP_URL: "https://app.sumdoor.localhost",
  SUMDOOR_CORS_ORIGINS: " http://localhost:3511 , http://localhost:3521",
};

function appWith(env: Parameters<typeof apiCors>[0]) {
  return new Hono()
    .onError((_error, c) => {
      c.header(CONFIRM_TOKEN_HEADER, "sumdoor_cfm_test-token");
      return c.json({ code: "CONFIRM_REQUIRED" }, 412);
    })
    .use(apiCors(env))
    .get("/health", (c) => c.text("ok"))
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
  });

  test("an onError 412 response exposes the Confirm token header only to allowed origins", async () => {
    const allowed = await appWith(LOCAL).request("/v1/categories/cat-1", {
      method: "DELETE",
      headers: { Origin: "http://localhost:3511" },
    });

    expect(allowed.status).toBe(412);
    expect(allowed.headers.get(CONFIRM_TOKEN_HEADER)).toBe("sumdoor_cfm_test-token");
    expect(allowed.headers.get("access-control-allow-origin")).toBe("http://localhost:3511");
    expect(allowed.headers.get("access-control-allow-credentials")).toBe("true");
    expect(allowed.headers.get("access-control-expose-headers")).toBe(CONFIRM_TOKEN_HEADER);
    expect(allowed.headers.get("vary")).toBe("Origin");

    const disallowed = await appWith(LOCAL).request("/v1/categories/cat-1", {
      method: "DELETE",
      headers: { Origin: "https://app.sumdoor.com.example.com" },
    });

    expect(disallowed.status).toBe(412);
    expect(disallowed.headers.get("access-control-allow-origin")).toBeNull();
    expect(disallowed.headers.get("access-control-expose-headers")).toBeNull();
    expect(disallowed.headers.get("access-control-allow-credentials")).toBeNull();
  });
});
