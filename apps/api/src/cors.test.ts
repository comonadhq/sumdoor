import { describe, expect, test } from "bun:test";

import { Hono } from "hono";

import { apiCors } from "./cors";

const LOCAL = {
  NODE_ENV: "development",
  SUMDOOR_APP_URL: "https://app.sumdoor.localhost",
  SUMDOOR_CORS_ORIGINS: " http://localhost:3511 , http://localhost:3521",
};

function appWith(env: Parameters<typeof apiCors>[0]) {
  return new Hono().use(apiCors(env)).get("/health", (c) => c.text("ok"));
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
  ])("allows %s with credentials", async (_source, origin) => {
    const res = await getFrom(LOCAL, origin);

    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe(origin);
    expect(res.headers.get("access-control-allow-credentials")).toBe("true");
    expect(res.headers.get("vary")).toBe("Origin");
  });

  test.each([
    ["a lookalike of the production dashboard", "https://app.sumdoor.com.example.com"],
    ["the local website", "http://localhost:3500"],
  ])("answers %s with no allowed origin", async (_case, origin) => {
    const res = await getFrom(LOCAL, origin);

    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  test("production drops the local dashboard and keeps the listed origins", async () => {
    const production = { ...LOCAL, NODE_ENV: "production" };

    const local = await getFrom(production, "http://localhost:3501");
    const listed = await getFrom(production, "https://app.sumdoor.com");

    expect(local.headers.get("access-control-allow-origin")).toBeNull();
    expect(listed.headers.get("access-control-allow-origin")).toBe("https://app.sumdoor.com");
  });

  test("a preflight allows only the Authorization and Content-Type request headers", async () => {
    const res = await appWith(LOCAL).request("/health", {
      method: "OPTIONS",
      headers: {
        Origin: "http://localhost:3511",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization, content-type, x-forwarded-for",
      },
    });

    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("http://localhost:3511");
    expect(res.headers.get("access-control-allow-credentials")).toBe("true");
    expect(res.headers.get("access-control-allow-headers")).toBe("Authorization,Content-Type");
  });
});
