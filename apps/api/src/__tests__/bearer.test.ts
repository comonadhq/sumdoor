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

import type { Scope } from "@sumdoor/permissions/scopes";
import { Hono } from "hono";
import { requestId } from "hono/request-id";

import { createPrincipalResolver, jwksFrom } from "../api/resolve-principal";
import { createApp } from "../app";
import { bearerAuth } from "../rest/middleware/auth";
import { scopeRequired } from "../rest/middleware/scope";
import { privateProcedure, publicProcedure, router } from "../trpc/init";
import {
  keepPatReadLastUsed,
  loginAs,
  openDatabase,
  OWNER_ID,
  SEED_PAT_READ,
  serveJwks,
  spaceIdOf,
  type TestJwks,
} from "./harness";

const database = openDatabase();

let ownerSpace: string;
let restorePatRead: () => Promise<unknown>;
let ownerJwt: string;
let jwks: TestJwks;
let errorLog: Mock<typeof console.error>;

beforeAll(async () => {
  ownerSpace = await spaceIdOf(database, OWNER_ID);
  restorePatRead = await keepPatReadLastUsed(database);
  jwks = await serveJwks();
  ownerJwt = await jwks.sign(OWNER_ID);
});
afterAll(async () => {
  await jwks.stop();
  await restorePatRead();
  await database.$client.end();
});
beforeEach(() => {
  errorLog = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => errorLog.mockRestore());

const fixture = router({
  open: publicProcedure.query(({ ctx }) => ctx.principal?.kind ?? "anonymous"),
  whoami: privateProcedure.meta({ scope: "profile.read" }).query(({ ctx }) => ({
    kind: ctx.principal.kind,
    userId: ctx.principal.userId,
    spaceId: ctx.principal.spaceId,
  })),
  write: privateProcedure.meta({ scope: "profile.write" }).mutation(() => "written"),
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

  test.each(["Bearer", "bearer"])(
    "the seeded API key after %s reaches a private procedure as its owner, in the owner's Space",
    async (scheme) => {
      const res = await call(app, "/trpc/whoami", { authorization: `${scheme} ${SEED_PAT_READ}` });

      expect(await res.json()).toEqual({
        result: { data: { json: { kind: "api_key", userId: OWNER_ID, spaceId: ownerSpace } } },
      });
    },
  );

  test.each([
    ["an unknown API key", "Bearer sumdoor_pat_neverMintedAnywhere0000000000000000000000"],
    ["another scheme", `Basic ${SEED_PAT_READ}`],
    ["a scheme with no token", "Bearer "],
  ])("%s answers 401 with the error body, even on a public procedure", async (_case, header) => {
    const res = await call(app, "/trpc/open", { authorization: header });

    expect(res.status).toBe(401);
    expect(await res.text()).toBe(UNAUTHORIZED_BODY);
  });

  test.each<[string, () => Record<string, string>]>([
    ["SUPABASE_URL", () => ({ SUPABASE_URL: jwks.supabaseUrl })],
    ["SUPABASE_JWKS_URL", () => ({ SUPABASE_JWKS_URL: jwks.jwksUrl })],
    [
      "SUPABASE_JWKS_URL, over a SUPABASE_URL that serves no keys",
      () => ({ SUPABASE_JWKS_URL: jwks.jwksUrl, SUPABASE_URL: `${jwks.supabaseUrl}/elsewhere` }),
    ],
  ])("a Supabase JWT verifies through the JWKS that %s names", async (_case, envOf) => {
    const jwtApp = createApp({ database, env: envOf(), router: fixture });

    const res = await call(jwtApp, "/trpc/open", { authorization: `Bearer ${ownerJwt}` });

    expect(res.status).toBe(200);
  });

  test("with neither SUPABASE_URL nor SUPABASE_JWKS_URL, a valid Supabase JWT answers 401", async () => {
    const jwtApp = createApp({ database, env: {}, router: fixture });

    const res = await call(jwtApp, "/trpc/open", { authorization: `Bearer ${ownerJwt}` });

    expect(res.status).toBe(401);
  });

  test.each([
    ["SUPABASE_JWKS_URL", { SUPABASE_JWKS_URL: "not a url", SUPABASE_URL: "http://127.0.0.1:1" }],
    ["SUPABASE_URL", { SUPABASE_URL: "not a url" }],
  ])("a %s that is not a URL is logged by name at boot", (variable, env) => {
    expect(jwksFrom(env)).toBeNull();
    expect(errorLog.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
      { level: "error", event: "invalid_env", variable },
    ]);
  });

  const JWKS = { SUPABASE_URL: "http://127.0.0.1:1" };
  const KEYS = {
    SUMDOOR_EMAIL_LINK_SECRET: "the-link-secret",
    INTERNAL_API_KEY: "the-key",
    SUMDOOR_ENCRYPTION_KEY: "the-encryption-key",
  };
  test.each<[string, Record<string, string>, string[]]>([
    [
      "no variable is set",
      {},
      ["SUMDOOR_EMAIL_LINK_SECRET", "INTERNAL_API_KEY", "SUPABASE_URL", "SUMDOOR_ENCRYPTION_KEY"],
    ],
    ["INTERNAL_API_KEY is empty", { ...JWKS, ...KEYS, INTERNAL_API_KEY: "" }, ["INTERNAL_API_KEY"]],
    ["neither JWKS variable is set", KEYS, ["SUPABASE_URL"]],
    [
      "only SUPABASE_JWKS_URL is set",
      { ...KEYS, SUPABASE_JWKS_URL: "http://127.0.0.1:1/keys.json" },
      [],
    ],
    [
      "SUMDOOR_ENCRYPTION_KEY is blank",
      { ...JWKS, ...KEYS, SUMDOOR_ENCRYPTION_KEY: "  " },
      ["SUMDOOR_ENCRYPTION_KEY"],
    ],
    [
      "SUMDOOR_EMAIL_LINK_SECRET is blank",
      { ...JWKS, ...KEYS, SUMDOOR_EMAIL_LINK_SECRET: "  " },
      ["SUMDOOR_EMAIL_LINK_SECRET"],
    ],
    ["every variable is set", { ...JWKS, ...KEYS }, []],
  ])("when %s, createApp logs each missing variable by name at boot", (_case, env, variables) => {
    createApp({ database, env, router: fixture });

    expect(errorLog.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual(
      variables.map((variable) => ({ level: "error", event: "missing_env", variable })),
    );
  });

  test("a lookup that fails on the database answers the fixed 500 body and logs only allowlisted fields", async () => {
    const broken = openDatabase(loginAs("sumdoor_api", "not-the-password"));
    try {
      const brokenApp = createApp({ database: broken, env: { ...JWKS, ...KEYS }, router: fixture });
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

describe("the Scope a procedure declares, on /trpc", () => {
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
    const env = { SUPABASE_URL: jwks.supabaseUrl };
    const jwtApp = createApp({ database, env, router: fixture });
    const res = await call(jwtApp, "/trpc/write", { authorization: `Bearer ${ownerJwt}` });

    expect(await res.json()).toEqual({ result: { data: { json: "written" } } });
  });
});

describe("scopeRequired on a plain Hono route", () => {
  const { resolve } = createPrincipalResolver({ database, jwks: null });
  const route = (scope: Scope) =>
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
  ] as const)("when %s", async (_case, scope, headers, status, body) => {
    const res = await call(route(scope), "/fixture", headers);

    expect([res.status, await res.text()]).toEqual([status, body]);
  });
});
