import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  type Mock,
  spyOn,
  test,
} from "bun:test";
import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { requestId } from "hono/request-id";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { createPrincipalResolver } from "../api/resolve-principal";
import { requireScope } from "../api/scope";
import { createApp } from "../app";
import { bearerAuth } from "../rest/middleware/auth";
import { scopeRequired } from "../rest/middleware/scope";
import { privateProcedure, publicProcedure, router } from "../trpc/init";
import {
  asServiceRole,
  loginAs,
  OWNER_ID,
  openDatabase,
  SEED_PAT_READ,
  spaceIdOf,
} from "./harness";

const database = openDatabase();
const KID = "bearer-test-key";

let ownerSpace: string;
let seededLastUsedAt: unknown;
let ownerJwt: string;
let jwksServer: ReturnType<typeof Bun.serve>;
let errorLog: Mock<typeof console.error>;

beforeAll(async () => {
  ownerSpace = await spaceIdOf(database, OWNER_ID);
  const [seeded] = await asServiceRole(
    database,
    sql`select last_used_at from private.api_keys where name = 'pat-read'`,
  );
  seededLastUsedAt = seeded?.last_used_at;

  const pair = await generateKeyPair("ES256", { extractable: true });
  const keys = [{ ...(await exportJWK(pair.publicKey)), kid: KID, alg: "ES256" }];
  const paths = new Set(["/auth/v1/.well-known/jwks.json", "/keys.json"]);
  jwksServer = Bun.serve({
    port: 0,
    fetch: (req) =>
      paths.has(new URL(req.url).pathname)
        ? Response.json({ keys })
        : new Response("not here", { status: 404 }),
  });
  ownerJwt = await new SignJWT({ aal: "aal1", role: "authenticated" })
    .setProtectedHeader({ alg: "ES256", kid: KID })
    .setSubject(OWNER_ID)
    .setAudience("authenticated")
    .setExpirationTime("1h")
    .sign(pair.privateKey);
});
afterAll(async () => {
  await jwksServer.stop(true);
  await asServiceRole(
    database,
    sql`update private.api_keys set last_used_at = ${seededLastUsedAt ?? null}
      where name = 'pat-read'`,
  );
  await database.$client.end();
});
beforeEach(() => {
  errorLog = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => errorLog.mockRestore());

const fixture = router({
  open: publicProcedure.query(({ ctx }) => ctx.principal?.kind ?? "anonymous"),
  whoami: privateProcedure.query(({ ctx }) => ({
    kind: ctx.principal.kind,
    userId: ctx.principal.userId,
    spaceId: ctx.principal.spaceId,
  })),
  write: privateProcedure.mutation(({ ctx }) => {
    requireScope(ctx.principal, "profile.write");
    return "written";
  }),
});

function call(app: { request: Hono["request"] }, path: string, headers: Record<string, string>) {
  const init = { headers: { "x-request-id": "req-bearer", ...headers } };
  if (path !== "/trpc/write") return app.request(path, init);
  return app.request(path, {
    method: "POST",
    headers: { ...init.headers, "content-type": "application/json" },
    body: "{}",
  });
}

const UNAUTHORIZED_BODY =
  '{"error":"Authentication required","code":"UNAUTHORIZED","requestId":"req-bearer"}';

describe("the bearer middleware on /trpc", () => {
  const app = createApp({ database, env: {}, router: fixture });

  test("with no Authorization header a public procedure answers without a principal", async () => {
    const res = await call(app, "/trpc/open", {});

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: { data: { json: "anonymous" } } });
  });

  test("the seeded API key reaches a private procedure as its owner, in the owner's Space", async () => {
    const res = await call(app, "/trpc/whoami", { authorization: `Bearer ${SEED_PAT_READ}` });

    expect(await res.json()).toEqual({
      result: { data: { json: { kind: "api_key", userId: OWNER_ID, spaceId: ownerSpace } } },
    });
  });

  test.each([
    ["an unknown API key", "Bearer nech_pat_neverMintedAnywhere0000000000000000000000"],
    ["another scheme", `Basic ${SEED_PAT_READ}`],
    ["a scheme with no token", "Bearer "],
  ])("%s answers 401 with the error body, even on a public procedure", async (_case, header) => {
    const res = await call(app, "/trpc/open", { authorization: header });

    expect(res.status).toBe(401);
    expect(await res.text()).toBe(UNAUTHORIZED_BODY);
  });

  test.each<[string, (base: string) => Record<string, string>, number]>([
    ["SUPABASE_URL", (base) => ({ SUPABASE_URL: base }), 200],
    ["SUPABASE_JWKS_URL", (base) => ({ SUPABASE_JWKS_URL: `${base}/keys.json` }), 200],
    ["neither variable", () => ({}), 401],
  ])("a Supabase JWT verifies through the JWKS that %s names", async (_case, envOf, status) => {
    const env = envOf(`http://127.0.0.1:${jwksServer.port}`);
    const jwtApp = createApp({ database, env, router: fixture });

    const res = await call(jwtApp, "/trpc/open", { authorization: `Bearer ${ownerJwt}` });

    expect(res.status).toBe(status);
  });

  test("a lookup that fails on the database answers the fixed 500 body and logs only allowlisted fields", async () => {
    const broken = openDatabase(loginAs("nech_api", "not-the-password"));
    try {
      const brokenApp = createApp({ database: broken, env: {}, router: fixture });
      const res = await call(brokenApp, "/trpc/open", { authorization: `Bearer ${SEED_PAT_READ}` });

      expect(res.status).toBe(500);
      expect(await res.text()).toBe(
        '{"error":"Internal error","code":"INTERNAL","requestId":"req-bearer"}',
      );
      expect(errorLog.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
        {
          level: "error",
          event: "unhandled_error",
          requestId: "req-bearer",
          path: "/trpc/open",
          type: "GET",
          principalKind: null,
          sqlstate: "28P01",
        },
      ]);
    } finally {
      await broken.$client.end();
    }
  });
});

describe("requireScope inside a procedure", () => {
  const app = createApp({ database, env: {}, router: fixture });

  test("a key without the scope answers 403 SCOPE_REQUIRED naming the scope", async () => {
    const res = await call(app, "/trpc/write", { authorization: `Bearer ${SEED_PAT_READ}` });

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: {
        json: {
          message: "Scope required",
          code: -32003,
          data: {
            error: "Scope required",
            code: "SCOPE_REQUIRED",
            requiredScope: "profile.write",
            requestId: "req-bearer",
            httpStatus: 403,
          },
        },
      },
    });
  });

  test("a Supabase session holds every scope", async () => {
    const env = { SUPABASE_URL: `http://127.0.0.1:${jwksServer.port}` };
    const jwtApp = createApp({ database, env, router: fixture });
    const res = await call(jwtApp, "/trpc/write", { authorization: `Bearer ${ownerJwt}` });

    expect(await res.json()).toEqual({ result: { data: { json: "written" } } });
  });
});

describe("scopeRequired on a plain Hono route", () => {
  const resolve = createPrincipalResolver({ database, jwks: null });
  const route = (scope: string) =>
    new Hono()
      .use(requestId())
      .use(bearerAuth(resolve))
      .get("/fixture", scopeRequired(scope), (c) => c.text("reached"));

  test.each([
    [
      "the key holds the scope",
      "profile.read",
      { authorization: `Bearer ${SEED_PAT_READ}` },
      200,
      "reached",
    ],
    [
      "the key lacks the scope",
      "profile.write",
      { authorization: `Bearer ${SEED_PAT_READ}` },
      403,
      '{"error":"Scope required","code":"SCOPE_REQUIRED","requiredScope":"profile.write","requestId":"req-bearer"}',
    ],
    ["no bearer is sent", "profile.read", {}, 401, UNAUTHORIZED_BODY],
  ])("when %s", async (_case, scope, headers, status, body) => {
    const res = await call(route(scope), "/fixture", headers);

    expect([res.status, await res.text()]).toEqual([status, body]);
  });
});
