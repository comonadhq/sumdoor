import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { TRPCError } from "@trpc/server";
import { sql } from "drizzle-orm";

import { errorBody } from "../api/errors";
import { createApp } from "../app";
import { createCallerFactory, router, rowScoped } from "../trpc/init";
import {
  contextFor,
  keepPatReadLastUsed,
  openDatabase,
  OTHER_ID,
  OWNER_ID,
  SEED_PAT_READ,
  serveJwks,
  SPACE_ROW_INPUT,
  spaceIdOf,
  spaceOfSpaceRow,
  type TestJwks,
  userPrincipal,
} from "./harness";

const database = openDatabase();
const REQUEST_ID = "req-403";

let ownerSpace: string;
let otherSpace: string;
let jwks: TestJwks;
let restorePatRead: () => Promise<unknown>;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  ownerSpace = await spaceIdOf(database, OWNER_ID);
  otherSpace = await spaceIdOf(database, OTHER_ID);
  restorePatRead = await keepPatReadLastUsed(database);
  jwks = await serveJwks();
  app = createApp({ database, env: { SUPABASE_URL: jwks.supabaseUrl }, router: fixture });
});
afterAll(async () => {
  await jwks.stop();
  await restorePatRead();
  await database.$client.end();
});

const fixture = router({
  space: rowScoped(SPACE_ROW_INPUT, spaceOfSpaceRow)
    .meta({ scope: "profile.read" })
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db.execute(sql`select id from public.spaces where id = ${input.id}`);
      return rows.map((row) => row.id);
    }),
});

const FORBIDDEN_TEXT = JSON.stringify({
  error: {
    json: {
      message: "Forbidden",
      code: -32003,
      data: { error: "Forbidden", code: "FORBIDDEN", requestId: REQUEST_ID, httpStatus: 403 },
    },
  },
});

async function readSpace(bearer: string, id: string) {
  const input = encodeURIComponent(JSON.stringify({ json: { id } }));
  const res = await app.request(`/trpc/space?input=${input}`, {
    headers: { authorization: `Bearer ${bearer}`, "x-request-id": REQUEST_ID },
  });
  return { status: res.status, headers: [...res.headers], body: await res.text() };
}

const bearers: [string, () => Promise<string>][] = [
  ["the owner's Supabase JWT", () => jwks.sign(OWNER_ID)],
  ["the seeded pat-read key", async () => SEED_PAT_READ],
];

describe("rowScoped on /trpc", () => {
  test.each(bearers)(
    "with %s, another Space's row and a missing row answer the same bytes",
    async (_case, bearerOf) => {
      const bearer = await bearerOf();
      const foreign = await readSpace(bearer, otherSpace);
      const missing = await readSpace(bearer, crypto.randomUUID());

      expect([foreign.status, foreign.body]).toEqual([403, FORBIDDEN_TEXT]);
      expect(missing).toEqual(foreign);
    },
  );

  test.each(bearers)("with %s, the owner's own row answers 200", async (_case, bearerOf) => {
    const own = await readSpace(await bearerOf(), ownerSpace);

    expect([own.status, own.body]).toEqual([
      200,
      JSON.stringify({ result: { data: { json: [ownerSpace] } } }),
    ]);
  });
});

describe("rowScoped through createCaller", () => {
  const caller = () =>
    createCallerFactory(fixture)(contextFor(database, userPrincipal(OWNER_ID, ownerSpace)));

  async function thrownBody(call: Promise<unknown>) {
    const error = await call.then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    if (!(error instanceof TRPCError))
      throw new Error(`expected a TRPCError, got ${String(error)}`);
    return JSON.stringify(errorBody(error, REQUEST_ID));
  }

  test("another Space's row and a missing row throw the same error body", async () => {
    const foreign = await thrownBody(caller().space({ id: otherSpace }));
    const missing = await thrownBody(caller().space({ id: crypto.randomUUID() }));

    expect(foreign).toBe(
      JSON.stringify({ error: "Forbidden", code: "FORBIDDEN", requestId: REQUEST_ID }),
    );
    expect(missing).toBe(foreign);
  });

  test("the owner's own row is returned", async () => {
    expect(await caller().space({ id: ownerSpace })).toEqual([ownerSpace]);
  });
});
