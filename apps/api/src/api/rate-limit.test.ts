import { describe, expect, test } from "bun:test";

import { Hono } from "hono";
import { requestId } from "hono/request-id";

import { openDatabase } from "../__tests__/harness";
import type { AuthVariables } from "../rest/middleware/auth";
import { restRouter } from "../rest/router";
import { appRouter } from "../trpc/routers/_app";
import {
  ADDRESS_CALLS_PER_WINDOW,
  addressRateLimit,
  RATE_WINDOW_MS,
  rateLimit,
} from "./rate-limit";
import { buildRegistry } from "./registry";
import type { PrincipalResolver, SpacePrincipal } from "./resolve-principal";

const OWNER: SpacePrincipal = { kind: "user", userId: "owner", spaceId: "space", aal: "aal1" };
const KEY: SpacePrincipal = {
  kind: "api_key",
  userId: "owner",
  spaceId: "space",
  keyId: "key",
  scopes: [],
  disabledTools: [],
};

function principalOf(as: string | undefined): SpacePrincipal | null {
  if (as === "key") return KEY;
  if (as === "none") return null;
  return OWNER;
}

function limitedApp(clock: { now: number }) {
  return new Hono<{ Variables: AuthVariables }>()
    .use(requestId())
    .use(async (c, next) => {
      c.set("principal", principalOf(c.req.header("x-as")));
      await next();
    })
    .use(rateLimit({ limit: 60, windowMs: 60_000, now: () => clock.now }))
    .get("/v1/thing", (c) => c.text("reached"));
}

async function burst(app: ReturnType<typeof limitedApp>, count: number, as = "owner") {
  const statuses: number[] = [];
  for (let sent = 0; sent < count; sent += 1) {
    const res = await app.request("/v1/thing", { headers: { "x-as": as } });
    statuses.push(res.status);
  }
  return statuses;
}

describe("rateLimit, 60 a minute per principal", () => {
  test("admits the 60th call and refuses the 61st with 429, Retry-After and the error body [control:L-limit]", async () => {
    const clock = { now: 120_000 + 15_000 };
    const app = limitedApp(clock);
    const admitted = await burst(app, 60);
    const res = await app.request("/v1/thing", { headers: { "x-request-id": "req-limit" } });

    expect([admitted, res.status, res.headers.get("retry-after"), await res.json()]).toEqual([
      Array(60).fill(200),
      429,
      "45",
      { error: "Too many requests", code: "RATE_LIMITED", requestId: "req-limit" },
    ]);
  });

  test("a new window admits the caller again", async () => {
    const clock = { now: 120_000 };
    const app = limitedApp(clock);
    const before = await burst(app, 61);
    clock.now = 180_000;

    expect([before.at(-1), ...(await burst(app, 1))]).toEqual([429, 200]);
  });

  test("a call with no principal passes to its Door and is not counted", async () => {
    const app = limitedApp({ now: 0 });

    expect([...(await burst(app, 61, "none")), ...(await burst(app, 1))]).toEqual(
      Array(62).fill(200),
    );
  });

  test("another principal's calls do not count against the caller", async () => {
    const app = limitedApp({ now: 0 });
    const keyCalls = await burst(app, 61, "key");

    expect([keyCalls.at(-1), ...(await burst(app, 1))]).toEqual([429, 200]);
  });
});

describe("addressRateLimit, 300 a minute per Fly-Client-IP before bearer resolves (ADR 0028 D3)", () => {
  test("admits 300 calls from one address, refuses the 301st with 429 before bearer resolution, and admits another address [control:L-address-limit]", async () => {
    const clock = { now: 120_000 + 20_000 };
    let resolveCalls = 0;
    const resolve: PrincipalResolver = async () => {
      resolveCalls += 1;
      return null;
    };
    const db = openDatabase();
    try {
      const app = new Hono<{ Variables: AuthVariables }>().use(requestId()).route(
        "/",
        restRouter({
          database: db,
          router: appRouter,
          doors: buildRegistry(appRouter),
          resolve,
          serverUrl: "http://localhost:3502",
          now: () => clock.now,
        }),
      );

      for (let i = 0; i < ADDRESS_CALLS_PER_WINDOW; i += 1) {
        const res = await app.request("/v1/profile", {
          headers: {
            "Fly-Client-IP": "203.0.113.10",
            Authorization: "Bearer sumdoor_pat_invalid",
          },
        });
        expect(res.status).toBe(401);
      }
      expect(resolveCalls).toBe(ADDRESS_CALLS_PER_WINDOW);

      const refused = await app.request("/v1/profile", {
        headers: {
          "Fly-Client-IP": "203.0.113.10",
          Authorization: "Bearer sumdoor_pat_invalid",
          "x-request-id": "req-addr-limit",
        },
      });
      expect(refused.status).toBe(429);
      expect(refused.headers.get("retry-after")).toBe("40");
      expect(await refused.json()).toEqual({
        error: "Too many requests",
        code: "RATE_LIMITED",
        requestId: "req-addr-limit",
      });
      expect(resolveCalls).toBe(ADDRESS_CALLS_PER_WINDOW);

      const otherAddress = await app.request("/v1/profile", {
        headers: {
          "Fly-Client-IP": "203.0.113.11",
          Authorization: "Bearer sumdoor_pat_invalid",
        },
      });
      expect(otherAddress.status).toBe(401);
      expect(resolveCalls).toBe(ADDRESS_CALLS_PER_WINDOW + 1);
    } finally {
      await db.$client.end();
    }
  });

  test("a call with no Fly-Client-IP (even with X-Forwarded-For) is not counted, and a new window resets the address", async () => {
    const clock = { now: 60_000 };
    const app = new Hono<{ Variables: AuthVariables }>()
      .use(requestId())
      .use(
        addressRateLimit({
          limit: 2,
          windowMs: RATE_WINDOW_MS,
          now: () => clock.now,
        }),
      )
      .get("/v1/ping", (c) => c.text("ok"));

    for (let i = 0; i < 5; i += 1) {
      const noFly = await app.request("/v1/ping", {
        headers: { "X-Forwarded-For": "198.51.100.7" },
      });
      expect(noFly.status).toBe(200);
    }

    expect(
      (await app.request("/v1/ping", { headers: { "Fly-Client-IP": "198.51.100.7" } })).status,
    ).toBe(200);
    expect(
      (await app.request("/v1/ping", { headers: { "Fly-Client-IP": "198.51.100.7" } })).status,
    ).toBe(200);
    expect(
      (await app.request("/v1/ping", { headers: { "Fly-Client-IP": "198.51.100.7" } })).status,
    ).toBe(429);

    clock.now = 120_000;
    expect(
      (await app.request("/v1/ping", { headers: { "Fly-Client-IP": "198.51.100.7" } })).status,
    ).toBe(200);
  });
});
