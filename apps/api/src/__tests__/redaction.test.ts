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

import { initTRPC, TRPCError } from "@trpc/server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { sql } from "drizzle-orm";
import superjson from "superjson";
import { z } from "zod";

import { errorBody } from "../api/errors";
import type { SpacePrincipal } from "../api/resolve-principal";
import { createApp } from "../app";
import { createCallerFactory, internalProcedure, router, spaceProcedure } from "../trpc/init";
import { contextFor, openDatabase, OWNER_ID, spaceIdOf, userPrincipal } from "./harness";

const database = openDatabase();
const KEY = "redaction-key";
const SECRET = "s3cr3t-bound-value";
let errorLog: Mock<typeof console.error>;
let owner: SpacePrincipal;

beforeAll(async () => {
  owner = userPrincipal(OWNER_ID, await spaceIdOf(database, OWNER_ID));
});
afterAll(() => database.$client.end());
beforeEach(() => {
  errorLog = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => errorLog.mockRestore());

const fixture = router({
  divide: internalProcedure.query(({ ctx }) => ctx.db.execute(sql`select 1/0 as never`)),
  bind: internalProcedure
    .input(z.object({ secret: z.string() }))
    .query(({ ctx, input }) => ctx.db.execute(sql`select ${input.secret}::int as never`)),
  poke: internalProcedure.mutation(() => "poked"),
  store: internalProcedure.input(z.object({ n: z.number() })).mutation(() => "stored"),
  word: internalProcedure.input(z.string()).query(() => "read"),
  pick: internalProcedure.input(z.object({ ids: z.array(z.guid()) })).query(() => "picked"),
  divideInSpace: spaceProcedure.query(({ ctx }) => ctx.db.execute(sql`select 1/0 as never`)),
});

const app = createApp({ database, env: { INTERNAL_API_KEY: KEY }, router: fixture });
const internal = { internalKeyPresented: KEY, internalApiKey: KEY };

function wireCall(path: string, requestId: string) {
  return app.request(path, { headers: { "x-internal-key": KEY, "x-request-id": requestId } });
}

function internalBody(requestId: string) {
  return JSON.stringify({
    error: {
      json: {
        message: "Internal error",
        code: -32603,
        data: { error: "Internal error", code: "INTERNAL", requestId, httpStatus: 500 },
      },
    },
  });
}

function loggedLines() {
  return errorLog.mock.calls.map(([line]) => JSON.parse(String(line)));
}

describe("a forced driver error on /trpc", () => {
  test("division by zero answers the fixed 500 body and logs only allowlisted fields", async () => {
    const res = await wireCall("/trpc/divide", "req-divide");

    expect(res.status).toBe(500);
    expect(await res.text()).toBe(internalBody("req-divide"));
    expect(loggedLines()).toEqual([
      {
        level: "error",
        event: "unhandled_error",
        requestId: "req-divide",
        path: "divide",
        type: "query",
        principalKind: "internal",
        sqlstate: "22012",
      },
    ]);
  });

  test("division by zero on a POST query answers the same fixed 500 body with type query", async () => {
    const res = await app.request("/trpc/divide", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-internal-key": KEY,
        "x-request-id": "req-divide-post",
      },
      body: "{}",
    });

    expect(res.status).toBe(500);
    expect(await res.text()).toBe(internalBody("req-divide-post"));
    expect(loggedLines()).toEqual([
      {
        level: "error",
        event: "unhandled_error",
        requestId: "req-divide-post",
        path: "divide",
        type: "query",
        principalKind: "internal",
        sqlstate: "22012",
      },
    ]);
  });

  test("a bad bound value answers the same body, without the value", async () => {
    const input = encodeURIComponent(JSON.stringify({ json: { secret: SECRET } }));
    const res = await wireCall(`/trpc/bind?input=${input}`, "req-bind");

    expect(await res.text()).toBe(internalBody("req-bind"));
    expect(loggedLines().map((line) => line.sqlstate)).toEqual(["22P02"]);
    expect(JSON.stringify(loggedLines())).not.toContain(SECRET);
  });

  test("an input its schema refuses is a 400 naming the first issue, not an unhandled error", async () => {
    const input = encodeURIComponent(JSON.stringify({ json: { secret: 7 } }));
    const res = await wireCall(`/trpc/bind?input=${input}`, "req-input");

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: {
        json: {
          message: "Invalid input",
          code: -32600,
          data: {
            error: "Invalid input",
            code: "BAD_REQUEST",
            reason: "secret: Invalid input: expected string, received number",
            requestId: "req-input",
            httpStatus: 400,
          },
        },
      },
    });
    expect(loggedLines()).toEqual([]);
  });

  test.each([
    ["a root input has no path", "word", 7, "Invalid input: expected string, received number"],
    ["a nested path joins its segments with dots", "pick", { ids: ["7"] }, "ids.0: Invalid GUID"],
  ])("the 400 reason of a refused input: %s", async (_case, door, json, reason) => {
    const input = encodeURIComponent(JSON.stringify({ json }));
    const res = await wireCall(`/trpc/${door}?input=${input}`, "req-path");

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: {
        json: {
          message: "Invalid input",
          code: -32600,
          data: {
            error: "Invalid input",
            code: "BAD_REQUEST",
            reason,
            requestId: "req-path",
            httpStatus: 400,
          },
        },
      },
    });
    expect(loggedLines()).toEqual([]);
  });
});

describe("a client fault that tRPC raises itself", () => {
  const unreadable = (requestId: string) => ({
    error: {
      json: {
        message: "Invalid input",
        code: -32600,
        data: {
          error: "Invalid input",
          code: "BAD_REQUEST",
          reason: "the input could not be read",
          requestId,
          httpStatus: 400,
        },
      },
    },
  });
  const notFound = (requestId: string) => ({
    error: {
      json: {
        message: "Not found",
        code: -32004,
        data: { error: "Not found", code: "NOT_FOUND", requestId, httpStatus: 404 },
      },
    },
  });

  test.each([
    ["a GET of a mutation", "GET", "/trpc/poke"],
    ["a POST of an unknown procedure", "POST", "/trpc/missing"],
  ])("%s answers 404 NOT_FOUND and logs no unhandled error", async (_case, method, path) => {
    const res = await app.request(path, {
      method,
      headers: {
        "x-internal-key": KEY,
        "x-request-id": "req-method",
        ...(method === "POST" ? { "content-type": "application/json" } : {}),
      },
      ...(method === "POST" ? { body: "{}" } : {}),
    });

    expect([res.status, await res.json()]).toEqual([404, notFound("req-method")]);
    expect(loggedLines()).toEqual([]);
  });

  test.each<[string, string, RequestInit]>([
    ["connection params that are not JSON", "/trpc/divide?connectionParams=%7Bnot", {}],
    [
      "a body of an unknown content type",
      "/trpc/store",
      { method: "POST", headers: { "content-type": "text/xml" }, body: "<n>1</n>" },
    ],
  ])("%s answer 400 BAD_REQUEST and log no unhandled error", async (_case, path, init) => {
    const headers = { "x-internal-key": KEY, "x-request-id": "req-unread", ...init.headers };
    const res = await app.request(path, { ...init, headers });

    expect([res.status, await res.json()]).toEqual([400, unreadable("unknown")]);
    expect(loggedLines()).toEqual([]);
  });

  test("a body too large answers the same 400 body", () => {
    expect(errorBody(new TRPCError({ code: "PAYLOAD_TOO_LARGE" }), "req-large")).toEqual({
      error: "Invalid input",
      code: "BAD_REQUEST",
      reason: "the input could not be read",
      requestId: "req-large",
    });
  });
});

describe("a forced driver error through createCaller", () => {
  const caller = createCallerFactory(fixture)(contextFor(database, null, internal));

  test.each([
    ["division by zero", () => caller.divide(), "1/0"],
    ["a bad bound value", () => caller.bind({ secret: SECRET }), SECRET],
  ])("%s throws the fixed message with nothing of the query on it", async (_case, call, leak) => {
    const error = await call().then(
      () => undefined,
      (thrown: unknown) => thrown,
    );

    expect(error).toBeInstanceOf(TRPCError);
    if (!(error instanceof TRPCError)) return;
    expect(error.message).toBe("Internal error");
    expect(errorBody(error, "req-caller")).toEqual({
      error: "Internal error",
      code: "INTERNAL",
      requestId: "req-caller",
    });
    expect(Bun.inspect(error)).not.toContain(leak);
    expect(Bun.inspect(error)).not.toContain("select");
  });

  test("under a User, the log line names the principal's kind", async () => {
    const caller = createCallerFactory(fixture)(contextFor(database, owner));

    await caller.divideInSpace().catch(() => undefined);

    expect(loggedLines()).toEqual([
      {
        level: "error",
        event: "unhandled_error",
        requestId: "test-request",
        path: "divideInSpace",
        type: "query",
        principalKind: "user",
        sqlstate: "22012",
      },
    ]);
  });
});

describe("the planted control: tRPC with no redaction", () => {
  test("the same driver error leaks the query text into the body", async () => {
    const bare = initTRPC.create({ transformer: superjson });
    const leaky = bare.router({
      divide: bare.procedure.query(() => database.execute(sql`select 1/0 as never`)),
    });
    const res = await fetchRequestHandler({
      endpoint: "/trpc",
      req: new Request("http://localhost/trpc/divide"),
      router: leaky,
    });

    expect(await res.text()).toContain("select 1/0");
  });
});
