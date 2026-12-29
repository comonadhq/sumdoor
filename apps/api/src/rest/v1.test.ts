import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";

import { z } from "zod";

import { fixtureRouter } from "../__tests__/fixtures/router";
import {
  keepPatReadLastUsed,
  openDatabase,
  OWNER_ID,
  SEED_PAT_READ,
  serveJwks,
  type TestJwks,
} from "../__tests__/harness";
import { createApp } from "../app";
import { privateProcedure, publicProcedure, router } from "../trpc/init";

const SERVED = z.object({ openapi: z.string(), paths: z.record(z.string(), z.unknown()) });
const SERVERS = z.object({ servers: z.array(z.object({ url: z.string() })) });

const database = openDatabase();
const app = createApp({ database, env: {}, router: fixtureRouter });
const PAT_READ = { authorization: `Bearer ${SEED_PAT_READ}`, "x-request-id": "req-v1" };

let restorePatRead: () => Promise<unknown>;
let errorLog: ReturnType<typeof spyOn<Console, "error">>;

beforeAll(async () => {
  restorePatRead = await keepPatReadLastUsed(database);
});
afterAll(async () => {
  await restorePatRead();
  await database.$client.end();
});
beforeEach(() => {
  errorLog = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => errorLog.mockRestore());

async function answer(path: string, init: RequestInit = {}) {
  const res = await app.request(path, { ...init, headers: { ...PAT_READ, ...init.headers } });
  return [res.status, await res.json()];
}

function serveFigures(input: z.ZodObject) {
  const figures = privateProcedure
    .meta({ rest: { method: "GET", path: "/figures", summary: "Figures" }, scope: "profile.read" })
    .input(input)
    .query(({ input }) => input);
  const served = createApp({ database, env: {}, router: router({ figures }) });

  return async (query: string) => {
    const res = await served.request(`/v1/figures?${query}`, { headers: PAT_READ });
    return [res.status, await res.json()];
  };
}

describe("/v1 query parameters with wrappers", () => {
  const integer = z.coerce.number().int();
  const amounts = {
    catch: integer.catch(0),
    prefault: integer.prefault(0),
    readonly: integer.readonly(),
    nonoptional: integer.optional().nonoptional(),
    exactOptional: z.exactOptional(integer),
    lazy: z.lazy(() => integer),
    union: z.union([integer, z.null()]),
    transformThenCatch: integer.transform(String).catch("0"),
    catchThenTransform: integer.catch(0).transform(String),
  };

  for (const [name, amountMinor] of Object.entries(amounts)) {
    const read = serveFigures(z.object({ amountMinor }));
    test.each(["0x10", "9007199254740990.6"])(`${name} refuses %s before coercion`, async (raw) => {
      expect(await read(`amountMinor=${raw}`)).toMatchObject([400, { code: "BAD_REQUEST" }]);
    });
  }

  test("a fallback after an array transform keeps every tag", async () => {
    const tag = z
      .array(z.string())
      .transform((tags) => tags)
      .catch([]);
    const read = serveFigures(z.object({ tag }));
    expect(await read("tag=a")).toEqual([200, { tag: ["a"] }]);
    expect(await read("tag=a&tag=b")).toEqual([200, { tag: ["a", "b"] }]);
  });
});

describe("/v1 numeric pipes with integer output", () => {
  const amounts = {
    number: z.number().pipe(z.int()),
    coerced: z.coerce.number().pipe(z.int()),
    preprocessed: z.preprocess(Number, z.number().pipe(z.int())),
    wrapped: z.number().readonly().pipe(z.int().catch(0)).optional(),
  };

  for (const [name, amountMinor] of Object.entries(amounts)) {
    const read = serveFigures(z.object({ amountMinor }));
    test.each(["9007199254740990.6", "10.0", "0x10"])(`${name} refuses %s`, async (raw) => {
      expect(await read(`amountMinor=${raw}`)).toMatchObject([400, { code: "BAD_REQUEST" }]);
    });
    test.each(["42", "-100"])(`${name} accepts %s`, async (raw) => {
      expect(await read(`amountMinor=${raw}`)).toEqual([200, { amountMinor: Number(raw) }]);
    });
  }
});

describe("/v1 query parameters with transforms", () => {
  const read = serveFigures(
    z.object({
      amountMinor: z.coerce
        .number()
        .int()
        .refine(Number.isSafeInteger)
        .transform(String)
        .nullable()
        .default("0"),
      ratio: z.preprocess(Number, z.number()).optional(),
      tag: z
        .array(z.string())
        .transform((tags) => tags.join(","))
        .optional(),
      name: z.string().optional(),
      archived: z.boolean().optional(),
      status: z.enum(["pending", "posted"]).optional(),
    }),
  );

  test.each([
    "0x10",
    "0b11",
    "0o10",
    "1e3",
    "1_000",
    "10.0",
    "NaN",
    "Infinity",
    "9007199254740990.6",
    "9007199254740992",
    "9007199254740993",
    "-9007199254740992",
    "",
    " ",
    " 10 ",
    "+5",
  ])("refuses %p before integer coercion", async (raw) => {
    expect(await read(String(new URLSearchParams({ amountMinor: raw })))).toMatchObject([
      400,
      { code: "BAD_REQUEST" },
    ]);
  });

  test.each(["0", "-100", "100", "-9007199254740991", "9007199254740991"])(
    "reads %s and preserves repeated array values in order",
    async (amountMinor) => {
      expect(await read(`amountMinor=${amountMinor}&ratio=-1.5&tag=a&tag=b`)).toEqual([
        200,
        { amountMinor, ratio: -1.5, tag: "a,b" },
      ]);
    },
  );

  test("one tag reaches the array transform", async () => {
    expect(await read("tag=a")).toEqual([200, { amountMinor: "0", tag: "a" }]);
  });

  test("the procedure receives positive zero before JSON serialisation", async () => {
    const isPositiveZero = (value: number) => Object.is(value, 0);
    const readZeros = serveFigures(
      z.object({
        amountMinor: z.int().transform(isPositiveZero),
        ratio: z.number().transform(isPositiveZero),
      }),
    );
    expect(await readZeros("amountMinor=-0&ratio=-0")).toEqual([
      200,
      { amountMinor: true, ratio: true },
    ]);
  });

  test.each(["NaN", "Infinity", "", "+1.5", "1e3"])("refuses ratio %p", async (ratio) => {
    expect(await read(String(new URLSearchParams({ ratio })))).toMatchObject([
      400,
      { code: "BAD_REQUEST" },
    ]);
  });

  test.each([
    "amountMinor=100&amountMinor=200",
    "ratio=1.5&ratio=2",
    "name=a&name=b",
    "archived=true&archived=false",
    "status=pending&status=posted",
    "ratio=0x10",
  ])("refuses %s", async (query) => {
    expect(await read(query)).toMatchObject([400, { code: "BAD_REQUEST" }]);
  });
});

describe("/v1 from the registry", () => {
  test("?status=a&status=b reaches the fixture procedure as an array [control:Q-roundtrip]", async () => {
    expect(await answer("/v1/things?status=pending&status=posted&limit=5")).toEqual([
      200,
      { status: ["pending", "posted"], limit: 5 },
    ]);
  });

  test("a malformed JSON query value answers 400 with the error body", async () => {
    expect(await answer("/v1/things?filter=%7Ba%3A1")).toEqual([
      400,
      {
        error: "Invalid input",
        code: "BAD_REQUEST",
        reason: "filter: the value is not valid JSON",
        requestId: "req-v1",
      },
    ]);
  });

  test("a key without the door's scope answers 403 naming it", async () => {
    const init = { method: "PATCH", body: JSON.stringify({ name: "renamed" }) };
    expect(await answer("/v1/things/one", init)).toEqual([
      403,
      {
        error: "Scope required",
        code: "SCOPE_REQUIRED",
        requiredScope: "profile.write",
        requestId: "req-v1",
      },
    ]);
  });

  test("a call with no bearer answers 401 before its query is read", async () => {
    const res = await app.request("/v1/things?filter=%7Ba%3A1", {
      headers: { "x-request-id": "req-v1" },
    });

    expect([res.status, await res.json()]).toEqual([
      401,
      { error: "Authentication required", code: "UNAUTHORIZED", requestId: "req-v1" },
    ]);
  });

  test("a key without the door's scope answers 403 before its body is read", async () => {
    expect(await answer("/v1/things/one", { method: "PATCH", body: "{bad" })).toEqual([
      403,
      {
        error: "Scope required",
        code: "SCOPE_REQUIRED",
        requiredScope: "profile.write",
        requestId: "req-v1",
      },
    ]);
  });

  test("a public procedure that declares a scope still needs a bearer on /v1", async () => {
    const open = router({
      open: publicProcedure
        .meta({ rest: { method: "GET", path: "/open", summary: "Open" }, scope: "profile.read" })
        .query(() => "reached"),
    });
    const res = await createApp({ database, env: {}, router: open }).request("/v1/open", {
      headers: { "x-request-id": "req-v1" },
    });

    expect([res.status, await res.json()]).toEqual([
      401,
      { error: "Authentication required", code: "UNAUTHORIZED", requestId: "req-v1" },
    ]);
  });

  test("a procedure that refuses its input answers 400 with the error body", async () => {
    expect(await answer("/v1/things?archived=abc")).toEqual([
      400,
      {
        error: "Invalid input",
        code: "BAD_REQUEST",
        reason: "archived: Invalid input: expected boolean, received string",
        requestId: "req-v1",
      },
    ]);
  });

  test.each([
    "0x10",
    "0b11",
    "0o10",
    "1e3",
    "9007199254740990.6",
    "1.5",
    "",
    " 10 ",
    "NaN",
    "Infinity",
    "9007199254740993",
  ])("the integer parameter limit=%p answers 400, naming it", async (raw) => {
    expect(await answer(`/v1/things?${new URLSearchParams({ limit: raw })}`)).toEqual([
      400,
      {
        error: "Invalid input",
        code: "BAD_REQUEST",
        reason:
          "limit: the value is not a base-10 integer from -9007199254740991 to 9007199254740991",
        requestId: "req-v1",
      },
    ]);
  });

  test.each([0, -1, 42, 9007199254740991, -9007199254740991])(
    "the integer parameter limit=%p reaches the procedure",
    async (limit) => {
      expect(await answer(`/v1/things?limit=${limit}`)).toEqual([200, { limit }]);
    },
  );

  test.each([
    ["scalar", "limit", "limit=10&limit=20"],
    ["undeclared", "zzz", "zzz=1&zzz=2"],
  ])("a repeated %s parameter answers 400, naming it", async (_case, name, query) => {
    expect(await answer(`/v1/things?${query}`)).toEqual([
      400,
      {
        error: "Invalid input",
        code: "BAD_REQUEST",
        reason: `${name}: the parameter is given more than once`,
        requestId: "req-v1",
      },
    ]);
  });

  test("a procedure that throws answers the fixed 500 body", async () => {
    const failing = router({
      boom: privateProcedure
        .meta({ rest: { method: "GET", path: "/boom", summary: "Boom" }, scope: "profile.read" })
        .query(() => {
          throw new Error("a driver error that names a table");
        }),
    });
    const served = createApp({ database, env: {}, router: failing });
    const res = await served.request("/v1/boom", { headers: PAT_READ });

    expect([res.status, await res.json()]).toEqual([
      500,
      { error: "Internal error", code: "INTERNAL", requestId: "req-v1" },
    ]);
  });

  test("the 61st call of one key in one minute answers 429 with Retry-After", async () => {
    setSystemTime(new Date("2026-11-14T12:00:15Z"));
    try {
      const limited = createApp({ database, env: {}, router: fixtureRouter });
      const admitted: number[] = [];
      for (let sent = 0; sent < 60; sent += 1) {
        admitted.push((await limited.request("/v1/things", { headers: PAT_READ })).status);
      }
      const res = await limited.request("/v1/things", { headers: PAT_READ });

      expect([admitted, res.status, res.headers.get("retry-after"), await res.json()]).toEqual([
        Array(60).fill(200),
        429,
        "45",
        { error: "Too many requests", code: "RATE_LIMITED", requestId: "req-v1" },
      ]);
    } finally {
      setSystemTime();
    }
  });

  test("an unknown route answers 404 with the error body", async () => {
    expect(await answer("/v1/nothing")).toEqual([
      404,
      { error: "Not found", code: "NOT_FOUND", requestId: "req-v1" },
    ]);
  });
});

describe("/v1 with a JSON body", () => {
  let jwks: TestJwks;
  let owner: Record<string, string>;
  let signedIn: ReturnType<typeof createApp>;

  beforeAll(async () => {
    jwks = await serveJwks();
    owner = { authorization: `Bearer ${await jwks.sign(OWNER_ID)}`, "x-request-id": "req-body" };
    signedIn = createApp({
      database,
      env: { SUPABASE_JWKS_URL: jwks.jwksUrl },
      router: fixtureRouter,
    });
  });
  afterAll(() => jwks.stop());

  async function patch(body: string) {
    const res = await signedIn.request("/v1/things/one", { method: "PATCH", headers: owner, body });
    return [res.status, await res.json()];
  }

  test("the body reaches the procedure beside the path parameter", async () => {
    expect(await patch(JSON.stringify({ name: "renamed" }))).toEqual([
      200,
      { id: "one", name: "renamed" },
    ]);
  });

  test("a body that is not valid JSON answers 400 with the error body", async () => {
    expect(await patch("{bad")).toEqual([
      400,
      {
        error: "Invalid input",
        code: "BAD_REQUEST",
        reason: "the body is not valid JSON",
        requestId: "req-body",
      },
    ]);
  });
});

describe("/openapi.json and the reference", () => {
  test("/openapi.json serves the document of the registry", async () => {
    const res = await app.request("/openapi.json");
    const document = SERVED.parse(await res.json());

    expect([res.status, document.openapi, Object.keys(document.paths)]).toEqual([
      200,
      "3.1.0",
      ["/v1/things", "/v1/things/{id}", "/v1/things/export"],
    ]);
  });

  test.each([
    [
      "names SUMDOOR_API_URL as its server, trimmed",
      " https://api.example.test ",
      "https://api.example.test",
    ],
    ["names the local API when SUMDOOR_API_URL is blank", " ", "http://localhost:3502"],
  ])("/openapi.json %s", async (_case, url, server) => {
    const served = createApp({ database, env: { SUMDOOR_API_URL: url }, router: fixtureRouter });
    const { servers } = SERVERS.parse(await (await served.request("/openapi.json")).json());

    expect(servers).toEqual([{ url: server }]);
  });

  test("/ renders the reference of /openapi.json", async () => {
    const res = await app.request("/");
    const page = await res.text();

    expect([
      res.status,
      page.includes('createApiReference("#app", { url: "/openapi.json" })'),
    ]).toEqual([200, true]);
  });
});

function requestDownload(signedUrl: string) {
  const download = privateProcedure
    .meta({
      rest: { method: "GET", path: "/download", summary: "Download", binary: true },
      scope: "profile.read",
    })
    .input(z.object({}))
    .query(() => ({ signedUrl }));
  const served = createApp({ database, env: {}, router: router({ download }) });
  return served.request("/v1/download", { headers: PAT_READ });
}

test("[control:DOCUMENT-STREAM] refuse an unexpected download origin without fetching it or disclosing it", async () => {
  const res = await requestDownload("https://unexpected.invalid/storage/v1/object/sign/vault/file");
  expect(res.status).toBe(503);
  const text = await res.text();
  expect(JSON.parse(text)).toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  expect(text).not.toContain("unexpected.invalid");
});

test.each([
  ["text/html; charset=utf-8", "application/octet-stream"],
  ["image/svg+xml", "application/octet-stream"],
  [null, "application/octet-stream"],
  ["Application/PDF ; name=receipt.pdf", "application/pdf"],
  ["image/png", "image/png"],
  ["IMAGE/JPEG", "image/jpeg"],
  ["image/webp", "image/webp"],
  ["text/plain; charset=unexpected", "text/plain"],
])("download sends only a safe media type for %p", async (upstream, expected) => {
  const headers = new Headers();
  if (upstream) headers.set("Content-Type", upstream);
  const bytes = new Uint8Array([0, 255]);
  const storage = spyOn(globalThis, "fetch").mockResolvedValue(new Response(bytes, { headers }));
  try {
    const res = await requestDownload(
      `${process.env.SUPABASE_URL}/storage/v1/object/sign/vault/file`,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe(expected);
    expect(res.headers.get("Content-Disposition")).toBe("attachment");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await res.bytes()).toEqual(bytes);
  } finally {
    storage.mockRestore();
  }
});
