import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { requestId } from "hono/request-id";
import type { AuthVariables } from "../rest/middleware/auth";
import { rateLimit } from "./rate-limit";
import type { SpacePrincipal } from "./resolve-principal";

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
