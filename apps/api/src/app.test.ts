import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";

import { sql } from "drizzle-orm";
import superjson from "superjson";
import { z } from "zod";

import {
  asServiceRole,
  keepPatReadLastUsed,
  openDatabase,
  OWNER_ID,
  SEED_PAT_READ,
  serveJwks,
  spaceIdOf,
  type TestJwks,
} from "./__tests__/harness";
import { createApp } from "./app";
import {
  privateProcedure,
  privilegedProcedure,
  publicProcedure,
  router,
  spaceProcedure,
} from "./trpc/init";
import { appRouter } from "./trpc/routers/_app";

const database = openDatabase();
const app = createApp({ database, env: {}, router: appRouter });

let restorePatRead: (() => Promise<unknown>) | undefined;
let jwks: TestJwks | undefined;
let ownerJwt = "";
const profileOnlyKey = `sumdoor_pat_t41ProfileOnlySyntheticKey${crypto.randomUUID().replaceAll("-", "")}`;
const profileOnlyHash = createHash("sha256").update(profileOnlyKey).digest("hex");

beforeAll(async () => {
  restorePatRead = await keepPatReadLastUsed(database);
  jwks = await serveJwks();
  ownerJwt = await jwks.sign(OWNER_ID);
  const ownerSpace = await spaceIdOf(database, OWNER_ID);
  await asServiceRole(
    database,
    sql`insert into private.api_keys (space_id, user_id, name, hash, hint, scopes)
        values (${ownerSpace}, ${OWNER_ID}, 't41-profile-only', ${profileOnlyHash},
                ${profileOnlyKey.slice(-4)}, array['profile.read']::text[])`,
  );
});

afterAll(async () => {
  try {
    await asServiceRole(
      database,
      sql`delete from private.api_keys where hash = ${profileOnlyHash}`,
    );
  } finally {
    try {
      await jwks?.stop();
    } finally {
      try {
        await restorePatRead?.();
      } finally {
        await database.$client.end();
      }
    }
  }
});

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

describe("tRPC query method override (T41)", () => {
  const QUERY_INPUT = z.strictObject({
    filename: z.string().min(1),
    contentBase64: z.string().min(1),
    columns: z.array(z.string().min(1)).min(1),
  });
  const SAMPLE_INPUT = {
    filename: "statement-2026-10.csv",
    contentBase64: Buffer.from("date,description,amount\n2026-10-01,Coffee,-3.50\n").toString(
      "base64",
    ),
    columns: ["date", "description", "amount"],
  };
  let mutationRuns = 0;

  const overrideRouter = router({
    echoQuery: publicProcedure.input(QUERY_INPUT).query(({ input }) => ({
      filename: input.filename,
      contentBase64: input.contentBase64,
      columns: input.columns,
      columnCount: input.columns.length,
    })),
    scopedQuery: privateProcedure
      .meta({ scope: "transactions.read" })
      .input(QUERY_INPUT)
      .query(({ ctx, input }) => ({
        userId: ctx.principal.userId,
        filename: input.filename,
        contentBase64: input.contentBase64,
        columns: input.columns,
      })),
    spaceQuery: spaceProcedure
      .meta({ scope: "transactions.read" })
      .input(z.strictObject({ tag: z.string().min(1) }))
      .query(async ({ ctx, input }) => {
        const rows = await ctx.db.execute(
          sql`select id, current_user as role_name from public.spaces order by id`,
        );
        return { tag: input.tag, rows: rows.map((row) => ({ id: row.id, role: row.role_name })) };
      }),
    privilegedQuery: privilegedProcedure
      .meta({ scope: "profile.read" })
      .input(z.strictObject({ tag: z.string().min(1) }))
      .query(async ({ ctx, input }) => {
        const [row] = await ctx.db.execute(
          sql`select current_setting('transaction_read_only') as read_only`,
        );
        return { tag: input.tag, readOnly: row?.read_only };
      }),
    writeMutation: privateProcedure
      .meta({ scope: "transactions.write" })
      .input(z.strictObject({ label: z.string().min(1) }))
      .mutation(({ input }) => {
        mutationRuns += 1;
        return { written: input.label, runs: mutationRuns };
      }),
  });

  function queryGet(
    target: ReturnType<typeof createApp>,
    path: string,
    input: unknown,
    headers: Record<string, string> = {},
  ) {
    const serialized = encodeURIComponent(JSON.stringify(superjson.serialize(input)));
    return target.request(`/trpc/${path}?input=${serialized}`, { headers });
  }

  function queryPost(
    target: ReturnType<typeof createApp>,
    path: string,
    body: string,
    headers: Record<string, string> = {},
  ) {
    return target.request(`/trpc/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body,
    });
  }

  test("returns identical data for a query reached through GET and POST with unchanged input", async () => {
    const overrideApp = createApp({ database, env: {}, router: overrideRouter });

    const getRes = await queryGet(overrideApp, "echoQuery", SAMPLE_INPUT);
    const postRes = await queryPost(
      overrideApp,
      "echoQuery",
      JSON.stringify(superjson.serialize(SAMPLE_INPUT)),
    );

    const expectedBody = {
      result: {
        data: {
          json: {
            filename: SAMPLE_INPUT.filename,
            contentBase64: SAMPLE_INPUT.contentBase64,
            columns: SAMPLE_INPUT.columns,
            columnCount: 3,
          },
        },
      },
    };
    expect(getRes.status).toBe(200);
    expect(await getRes.json()).toEqual(expectedBody);
    expect(postRes.status).toBe(200);
    expect(await postRes.json()).toEqual(expectedBody);
  });

  test("preserves malformed input error body and x-request-id on POST queries", async () => {
    const overrideApp = createApp({ database, env: {}, router: overrideRouter });

    const invalidSchemaRes = await queryPost(
      overrideApp,
      "echoQuery",
      JSON.stringify(superjson.serialize({ filename: "", contentBase64: 123 })),
      { "x-request-id": "req-t41-bad-schema" },
    );
    expect(invalidSchemaRes.status).toBe(400);
    expect(invalidSchemaRes.headers.get("x-request-id")).toBe("req-t41-bad-schema");
    expect(await invalidSchemaRes.json()).toEqual({
      error: {
        json: {
          message: "Invalid input",
          code: -32600,
          data: {
            error: "Invalid input",
            code: "BAD_REQUEST",
            reason: "filename: Too small: expected string to have >=1 characters",
            requestId: "req-t41-bad-schema",
            httpStatus: 400,
          },
        },
      },
    });

    const malformedJsonRes = await queryPost(overrideApp, "echoQuery", "{not-json", {
      "x-request-id": "req-t41-bad-json",
    });
    expect(malformedJsonRes.status).toBe(400);
    expect(malformedJsonRes.headers.get("x-request-id")).toBe("req-t41-bad-json");
    expect(await malformedJsonRes.json()).toEqual({
      error: {
        json: {
          message: "Invalid input",
          code: -32600,
          data: {
            error: "Invalid input",
            code: "BAD_REQUEST",
            reason: "the input could not be read",
            requestId: "req-t41-bad-json",
            httpStatus: 400,
          },
        },
      },
    });
  });

  test("enforces identity and Scope on POST queries and denies mutations to read-scoped principals", async () => {
    if (jwks === undefined) throw new Error("jwks fixture did not start");
    const overrideApp = createApp({
      database,
      env: { SUPABASE_JWKS_URL: jwks.jwksUrl },
      router: overrideRouter,
    });
    const encoded = JSON.stringify(superjson.serialize(SAMPLE_INPUT));

    const anonRes = await queryPost(overrideApp, "scopedQuery", encoded, {
      "x-request-id": "req-t41-anon",
    });
    expect(anonRes.status).toBe(401);
    expect(await anonRes.json()).toEqual({
      error: {
        json: {
          message: "Authentication required",
          code: -32001,
          data: {
            error: "Authentication required",
            code: "UNAUTHORIZED",
            requestId: "req-t41-anon",
            httpStatus: 401,
          },
        },
      },
    });

    const wrongScopeRes = await queryPost(overrideApp, "scopedQuery", encoded, {
      authorization: `Bearer ${profileOnlyKey}`,
      "x-request-id": "req-t41-scope",
    });
    expect(wrongScopeRes.status).toBe(403);
    expect(await wrongScopeRes.json()).toEqual({
      error: {
        json: {
          message: "Scope required",
          code: -32003,
          data: {
            error: "Scope required",
            code: "SCOPE_REQUIRED",
            requiredScope: "transactions.read",
            requestId: "req-t41-scope",
            httpStatus: 403,
          },
        },
      },
    });

    const allowedGet = await queryGet(overrideApp, "scopedQuery", SAMPLE_INPUT, {
      authorization: `Bearer ${SEED_PAT_READ}`,
    });
    const allowedPost = await queryPost(overrideApp, "scopedQuery", encoded, {
      authorization: `Bearer ${SEED_PAT_READ}`,
    });
    const expectedScoped = {
      result: {
        data: {
          json: {
            userId: OWNER_ID,
            filename: SAMPLE_INPUT.filename,
            contentBase64: SAMPLE_INPUT.contentBase64,
            columns: SAMPLE_INPUT.columns,
          },
        },
      },
    };
    expect(allowedGet.status).toBe(200);
    expect(await allowedGet.json()).toEqual(expectedScoped);
    expect(allowedPost.status).toBe(200);
    expect(await allowedPost.json()).toEqual(expectedScoped);

    const beforeRuns = mutationRuns;
    const readKeyMutationRes = await queryPost(
      overrideApp,
      "writeMutation",
      JSON.stringify(superjson.serialize({ label: "blocked" })),
      {
        authorization: `Bearer ${SEED_PAT_READ}`,
        "x-request-id": "req-t41-no-write",
      },
    );
    expect(readKeyMutationRes.status).toBe(403);
    expect(mutationRuns).toBe(beforeRuns);
    expect(await readKeyMutationRes.json()).toEqual({
      error: {
        json: {
          message: "Scope required",
          code: -32003,
          data: {
            error: "Scope required",
            code: "SCOPE_REQUIRED",
            requiredScope: "transactions.write",
            requestId: "req-t41-no-write",
            httpStatus: 403,
          },
        },
      },
    });

    const jwtMutationRes = await queryPost(
      overrideApp,
      "writeMutation",
      JSON.stringify(superjson.serialize({ label: "ok" })),
      { authorization: `Bearer ${ownerJwt}` },
    );
    expect(jwtMutationRes.status).toBe(200);
    expect(await jwtMutationRes.json()).toEqual({
      result: { data: { json: { written: "ok", runs: beforeRuns + 1 } } },
    });

    const getMutationRes = await queryGet(
      overrideApp,
      "writeMutation",
      { label: "get-blocked" },
      { authorization: `Bearer ${ownerJwt}`, "x-request-id": "req-t41-get-mutation" },
    );
    expect(getMutationRes.status).toBe(404);
    expect(await getMutationRes.json()).toEqual({
      error: {
        json: {
          message: "Not found",
          code: -32004,
          data: {
            error: "Not found",
            code: "NOT_FOUND",
            requestId: "req-t41-get-mutation",
            httpStatus: 404,
          },
        },
      },
    });
    expect(mutationRuns).toBe(beforeRuns + 1);
  });

  test("still refuses batched POST queries with 400 before any procedure runs", async () => {
    const calls = { count: 0 };
    const counted = router({
      count: publicProcedure.query(() => {
        calls.count += 1;
        return calls.count;
      }),
    });
    const batching = createApp({ database, env: {}, router: counted });

    const res = await batching.request("/trpc/count,count?batch=1", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ "0": { json: null }, "1": { json: null } }),
    });

    expect([res.status, calls.count]).toEqual([400, 0]);
  });

  test("preserves query semantics on spaceProcedure and privilegedProcedure over POST", async () => {
    if (jwks === undefined) throw new Error("jwks fixture did not start");
    const ownerSpace = await spaceIdOf(database, OWNER_ID);
    const overrideApp = createApp({
      database,
      env: { SUPABASE_JWKS_URL: jwks.jwksUrl },
      router: overrideRouter,
    });

    const spaceRes = await queryPost(
      overrideApp,
      "spaceQuery",
      JSON.stringify(superjson.serialize({ tag: "rls-post" })),
      { authorization: `Bearer ${SEED_PAT_READ}` },
    );
    expect(spaceRes.status).toBe(200);
    expect(await spaceRes.json()).toEqual({
      result: {
        data: {
          json: { tag: "rls-post", rows: [{ id: ownerSpace, role: "authenticated" }] },
        },
      },
    });

    const privilegedRes = await queryPost(
      overrideApp,
      "privilegedQuery",
      JSON.stringify(superjson.serialize({ tag: "priv-post" })),
      { authorization: `Bearer ${ownerJwt}` },
    );
    expect(privilegedRes.status).toBe(200);
    expect(await privilegedRes.json()).toEqual({
      result: { data: { json: { tag: "priv-post", readOnly: "on" } } },
    });
  });
});
