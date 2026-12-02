import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { sql } from "drizzle-orm";
import { z } from "zod";

import { createApp } from "../app";
import type { Transaction } from "../trpc/context";
import {
  internalProcedure,
  privilegedProcedure,
  router,
  spaceProcedure,
  superAdminProcedure,
} from "../trpc/init";
import { appRouter } from "../trpc/routers/_app";
import {
  ADMIN_ID,
  fullNameOf,
  keepPatReadLastUsed,
  keepUserRow,
  openDatabase,
  OTHER_ID,
  OWNER_ID,
  SEED_PAT_READ,
  serveJwks,
  spaceIdOf,
  type TestJwks,
  userRowOf,
} from "./harness";

const database = openDatabase();
const REQUEST_ID = "req-persona";
const INTERNAL_KEY = "persona-internal-key";
const NEW_NAME = "persona review";

type Seeded = {
  readonly ownerSpace: string;
  readonly otherSpace: string;
  readonly adminSpace: string;
};

let seeded: Seeded;
let jwks: TestJwks;
let restorePatRead: () => Promise<unknown>;
let app: ReturnType<typeof createApp>;
let ownerSnapshot: string;

const RENAME = z.object({ userId: z.guid(), fullName: z.string().nullable() });

async function personaSpaceCount(db: Transaction): Promise<unknown> {
  const [row] = await db.execute(sql`select count(*)::int as n from public.spaces
    where owner_id in (${OWNER_ID}, ${OTHER_ID}, ${ADMIN_ID})`);
  return row?.n;
}

const doors = router({
  read: spaceProcedure.meta({ scope: "profile.read" }).query(async ({ ctx }) => {
    const spaces = await ctx.db.execute(sql`select id from public.spaces order by id`);
    const users = await ctx.db.execute(sql`select id from public.users order by id`);
    return { spaces: spaces.map((row) => row.id), users: users.map((row) => row.id) };
  }),
  rename: spaceProcedure
    .meta({ scope: "profile.write" })
    .input(RENAME)
    .mutation(async ({ ctx, input }) => {
      const updated = await ctx.db.execute(
        sql`update public.users set full_name = ${input.fullName} where id = ${input.userId}`,
      );
      return updated.count;
    }),
  ownSpace: privilegedProcedure.query(async ({ ctx }) => {
    const rows = await ctx.db.execute(
      sql`select id from public.spaces where owner_id = ${ctx.principal.userId}`,
    );
    return rows.map((row) => row.id);
  }),
  allSpaces: superAdminProcedure("governance").query(({ ctx }) => personaSpaceCount(ctx.db)),
  jobSpaces: internalProcedure.query(({ ctx }) => personaSpaceCount(ctx.db)),
});

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

const PERSONAS = {
  "owner@": async () => bearer(await jwks.sign(OWNER_ID)),
  "owner@ at AAL2": async () => bearer(await jwks.sign(OWNER_ID, "aal2")),
  "other@": async () => bearer(await jwks.sign(OTHER_ID)),
  "pat-read": async () => bearer(SEED_PAT_READ),
  "admin@ at AAL2": async () => bearer(await jwks.sign(ADMIN_ID, "aal2")),
  "admin@ at AAL1": async () => bearer(await jwks.sign(ADMIN_ID)),
  sumdoor_jobs: async () => ({ "x-internal-key": INTERNAL_KEY }),
} satisfies Record<string, () => Promise<Record<string, string>>>;

type Persona = keyof typeof PERSONAS;
type Door = keyof typeof doors._def.procedures;
type Answer = { readonly status: number; readonly body: unknown };

async function call(persona: Persona, door: Door, input?: unknown): Promise<Answer> {
  const headers = { "x-request-id": REQUEST_ID, ...(await PERSONAS[persona]()) };
  const res =
    input === undefined
      ? await app.request(`/trpc/${door}`, { headers })
      : await app.request(`/trpc/${door}`, {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ json: input }),
        });
  return { status: res.status, body: await res.json() };
}

const ok = (json: unknown): Answer => ({ status: 200, body: { result: { data: { json } } } });

const UNAUTHORIZED: Answer = {
  status: 401,
  body: {
    error: {
      json: {
        message: "Authentication required",
        code: -32001,
        data: {
          error: "Authentication required",
          code: "UNAUTHORIZED",
          requestId: REQUEST_ID,
          httpStatus: 401,
        },
      },
    },
  },
};
const CAPABILITY_REQUIRED: Answer = {
  status: 403,
  body: {
    error: {
      json: {
        message: "Capability required",
        code: -32003,
        data: {
          error: "Capability required",
          code: "CAPABILITY_REQUIRED",
          requestId: REQUEST_ID,
          httpStatus: 403,
        },
      },
    },
  },
};
const SCOPE_UNDECLARED: Answer = {
  status: 403,
  body: {
    error: {
      json: {
        message: "Scope required",
        code: -32003,
        data: {
          error: "Scope required",
          code: "SCOPE_REQUIRED",
          requestId: REQUEST_ID,
          httpStatus: 403,
        },
      },
    },
  },
};
const PROFILE_WRITE_REQUIRED: Answer = {
  status: 403,
  body: {
    error: {
      json: {
        message: "Scope required",
        code: -32003,
        data: {
          error: "Scope required",
          code: "SCOPE_REQUIRED",
          requiredScope: "profile.write",
          requestId: REQUEST_ID,
          httpStatus: 403,
        },
      },
    },
  },
};

beforeAll(async () => {
  ownerSnapshot = await userRowOf(database, OWNER_ID);
  seeded = {
    ownerSpace: await spaceIdOf(database, OWNER_ID),
    otherSpace: await spaceIdOf(database, OTHER_ID),
    adminSpace: await spaceIdOf(database, ADMIN_ID),
  };
  restorePatRead = await keepPatReadLastUsed(database);
  jwks = await serveJwks();
  app = createApp({
    database,
    env: { SUPABASE_URL: jwks.supabaseUrl, INTERNAL_API_KEY: INTERNAL_KEY },
    router: doors,
  });
});
afterAll(async () => {
  try {
    await jwks.stop();
    await restorePatRead();
    expect(await userRowOf(database, OWNER_ID)).toBe(ownerSnapshot);
  } finally {
    await database.$client.end();
  }
});

const READS: [string, Persona, Door, (s: Seeded) => Answer][] = [
  [
    "ALLOW owner@ · spaceProcedure reads exactly its own Space and User",
    "owner@",
    "read",
    (s) => ok({ spaces: [s.ownerSpace], users: [OWNER_ID] }),
  ],
  [
    "DENY other@ · spaceProcedure reads its own Space and User and none of the owner's",
    "other@",
    "read",
    (s) => ok({ spaces: [s.otherSpace], users: [OTHER_ID] }),
  ],
  [
    "ALLOW pat-read · spaceProcedure under profile.read reads the owner's Space and User",
    "pat-read",
    "read",
    (s) => ok({ spaces: [s.ownerSpace], users: [OWNER_ID] }),
  ],
  [
    "DENY admin@ · spaceProcedure reads only the Platform Admin's own Space and User",
    "admin@ at AAL2",
    "read",
    (s) => ok({ spaces: [s.adminSpace], users: [ADMIN_ID] }),
  ],
  [
    "DENY sumdoor_jobs · an x-internal-key is no principal on spaceProcedure",
    "sumdoor_jobs",
    "read",
    () => UNAUTHORIZED,
  ],
  [
    "ALLOW owner@ · privilegedProcedure reads its own Space",
    "owner@",
    "ownSpace",
    (s) => ok([s.ownerSpace]),
  ],
  [
    "DENY sumdoor_jobs · an x-internal-key is no principal on privilegedProcedure",
    "sumdoor_jobs",
    "ownSpace",
    () => UNAUTHORIZED,
  ],
  [
    "ALLOW admin@ at AAL2 · superAdminProcedure('governance') counts the three persona Spaces",
    "admin@ at AAL2",
    "allSpaces",
    () => ok(3),
  ],
  [
    "DENY admin@ at AAL1 · superAdminProcedure refuses without AAL2",
    "admin@ at AAL1",
    "allSpaces",
    () => CAPABILITY_REQUIRED,
  ],
  [
    "DENY owner@ at AAL2 · superAdminProcedure refuses a User with no Platform Admin row",
    "owner@ at AAL2",
    "allSpaces",
    () => CAPABILITY_REQUIRED,
  ],
  [
    "DENY pat-read · a superAdminProcedure door that declares no Scope refuses a key",
    "pat-read",
    "allSpaces",
    () => SCOPE_UNDECLARED,
  ],
  [
    "ALLOW sumdoor_jobs · internalProcedure counts the three persona Spaces as sumdoor_service",
    "sumdoor_jobs",
    "jobSpaces",
    () => ok(3),
  ],
  [
    "DENY owner@ · internalProcedure refuses a User's JWT with no x-internal-key",
    "owner@",
    "jobSpaces",
    () => UNAUTHORIZED,
  ],
];

describe("persona reads on /trpc", () => {
  test.each(READS)("%s", async (_pair, persona, door, answerOf) => {
    expect(await call(persona, door)).toEqual(answerOf(seeded));
  });
});

const WRITES: [string, Persona, Answer, boolean][] = [
  ["ALLOW owner@ · spaceProcedure renames its own User", "owner@", ok(1), true],
  [
    "DENY pat-read · a profile.read key is refused SCOPE_REQUIRED and writes nothing",
    "pat-read",
    PROFILE_WRITE_REQUIRED,
    false,
  ],
  [
    "DENY other@ · renaming the owner's User by id updates no row and writes nothing",
    "other@",
    ok(0),
    false,
  ],
];

describe("persona writes on /trpc", () => {
  test.each(WRITES)("%s", async (_pair, persona, answer, writes) => {
    const restoreOwner = await keepUserRow(database, OWNER_ID);
    const before = await fullNameOf(database, OWNER_ID);
    try {
      expect(await call(persona, "rename", { userId: OWNER_ID, fullName: NEW_NAME })).toEqual(
        answer,
      );
      expect(await fullNameOf(database, OWNER_ID)).toBe(writes ? NEW_NAME : before);
    } finally {
      await restoreOwner();
    }
  });
});

const PROFILE_IDS = z.object({ id: z.guid(), space: z.object({ id: z.guid() }) });

describe("persona reads of profile.get on /v1", () => {
  let profileApp: ReturnType<typeof createApp>;
  beforeAll(() => {
    profileApp = createApp({
      database,
      env: { SUPABASE_URL: jwks.supabaseUrl, INTERNAL_API_KEY: INTERNAL_KEY },
      router: appRouter,
    });
  });

  test.each([
    ["ALLOW owner@ · GET /v1/profile answers the owner's User and Space", OWNER_ID, "ownerSpace"],
    [
      "DENY other@ · GET /v1/profile answers other@'s own User and Space, never the owner's",
      OTHER_ID,
      "otherSpace",
    ],
  ] as const)("%s", async (_pair, userId, space) => {
    const res = await profileApp.request("/v1/profile", {
      headers: bearer(await jwks.sign(userId)),
    });
    const body = PROFILE_IDS.parse(await res.json());
    expect([res.status, body.id, body.space.id]).toEqual([200, userId, seeded[space]]);
  });
});
