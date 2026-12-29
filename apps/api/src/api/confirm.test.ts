import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { TRPCError } from "@trpc/server";
import { sql } from "drizzle-orm";
import { z } from "zod";

import { dataOf, openFourDoors, refusalOf } from "../__tests__/four-doors";
import {
  ADMIN_ID,
  contextFor,
  fullNameOf,
  type MintedUser,
  mintUser,
  openDatabase,
  SPACE_ROW_INPUT,
  spaceIdOf,
  spaceOfSpaceRow,
  userPrincipal,
} from "../__tests__/harness";
import {
  createCallerFactory,
  privilegedProcedure,
  router,
  rowScoped,
  spaceProcedure,
  superAdminProcedure,
} from "../trpc/init";
import {
  CONFIRM_TOKEN_TTL_MS,
  mintConfirmToken,
  openConfirmation,
  splitConfirmToken,
  verifyConfirmToken,
} from "./confirm";
import { confirmRequiredOf, errorBody, refusalOfThrown } from "./errors";
import type { DoorMeta } from "./meta";
import type { SpacePrincipal } from "./resolve-principal";

const KEY = "test-encryption-key-0123456789abcdef0123456789abcdef";
const PROCEDURE = "transactions.delete";
const EFFECT = "Deletes 2 Transactions.";

const UNHANDLED_AT = {
  requestId: "confirm",
  path: PROCEDURE,
  type: "mutation",
  principalKind: null,
} as const;

const OWNER_KEY: SpacePrincipal = {
  kind: "oauth",
  clientId: "sumdoor_client_1",
  userId: "00000000-0000-4000-8000-000000000001",
  spaceId: "00000000-0000-4000-8000-000000000011",
  scopes: ["transactions.write"],
  resource: null,
};

const OTHER_KEY: SpacePrincipal = {
  ...OWNER_KEY,
  userId: "00000000-0000-4000-8000-000000000002",
  spaceId: "00000000-0000-4000-8000-000000000022",
};

function thrownBy(run: () => void): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("nothing was thrown");
}

describe("Confirm tokens (ADR 0006 D6, ADR 0011 D5) [control:MCP-confirm]", () => {
  const call = {
    procedure: PROCEDURE,
    principal: OWNER_KEY,
    encryptionKey: KEY,
    input: { ids: ["tx-1", "tx-2"] },
  };

  test("a call without a token answers the effect with a 10-minute token, and the replay goes on", () => {
    const before = Date.now();
    const first = openConfirmation({ ...call, token: null });
    const required = confirmRequiredOf(thrownBy(() => first.confirm(EFFECT)));
    if (required === null) throw new Error("the first call asked for no token");
    expect(required).toMatchObject({ code: "CONFIRM_REQUIRED", reason: EFFECT });
    const lifetime = Date.parse(required.expiresAt) - before;
    expect(lifetime).toBeGreaterThanOrEqual(CONFIRM_TOKEN_TTL_MS);
    expect(lifetime).toBeLessThan(CONFIRM_TOKEN_TTL_MS + 5_000);
    expect(first.requireSettled).toThrow(PROCEDURE);

    const replay = openConfirmation({ ...call, token: required.confirmToken });
    replay.confirm(EFFECT);
    replay.requireSettled();

    const otherInput = { ...call, input: { ids: ["tx-3"] }, token: required.confirmToken };
    expect(
      confirmRequiredOf(thrownBy(() => openConfirmation(otherInput).confirm(EFFECT)))?.code,
    ).toBe("CONFIRM_REQUIRED");
  });

  function replayForRevision(revision: string | undefined) {
    const first = openConfirmation({ ...call, token: null });
    const required = confirmRequiredOf(thrownBy(() => first.confirm(EFFECT, revision)));
    if (required === null) throw new Error("the first call asked for no token");
    return openConfirmation({ ...call, token: required.confirmToken });
  }

  test("a token confirms the same revision", () => {
    const replay = replayForRevision("1");
    replay.confirm(EFFECT, "1");
    replay.requireSettled();
  });

  test.each([
    ["1", "2"],
    [undefined, "1"],
    ["1", undefined],
  ] as const)(
    "a token for revision %p requires fresh confirmation for revision %p",
    (issued, current) => {
      const replay = replayForRevision(issued);
      const error = thrownBy(() => replay.confirm(EFFECT, current));
      expect(confirmRequiredOf(error)).toMatchObject({ code: "CONFIRM_REQUIRED", reason: EFFECT });
      expect(replay.requireSettled).toThrow(PROCEDURE);
    },
  );

  test("an unconditional Door cannot skip confirmation through a conditional check", async () => {
    const confirmation = openConfirmation({
      procedure: PROCEDURE,
      principal: OWNER_KEY,
      encryptionKey: KEY,
      input: {},
      token: null,
    });
    await expect(confirmation.confirmWhen(null)).rejects.toThrow("unconditional");
    expect(confirmation.requireSettled).toThrow(PROCEDURE);
  });

  test("the token leaves the input, whatever the input is", () => {
    expect(splitConfirmToken({ id: "1", confirmToken: "t" })).toEqual({
      token: "t",
      input: { id: "1" },
    });
    expect(splitConfirmToken({ id: "1", confirmToken: 7 })).toEqual({
      token: null,
      input: { id: "1" },
    });
    expect(splitConfirmToken(undefined)).toEqual({ token: null, input: undefined });
  });

  test("rejects tokens that are expired, tampered, replayed for different input, different procedure, or another principal", () => {
    const t0 = 1_700_000_000_000;
    const { confirmToken } = mintConfirmToken({
      encryptionKey: KEY,
      procedure: PROCEDURE,
      principal: OWNER_KEY,
      input: { ids: ["tx-1"], dryRun: false },
      now: t0,
    });

    expect(
      verifyConfirmToken({
        token: confirmToken,
        encryptionKey: KEY,
        procedure: PROCEDURE,
        principal: OWNER_KEY,
        input: { dryRun: false, ids: ["tx-1"] },
        now: t0 + 1_000,
      }),
    ).toBe(true);

    expect(
      verifyConfirmToken({
        token: confirmToken,
        encryptionKey: KEY,
        procedure: PROCEDURE,
        principal: OWNER_KEY,
        input: { ids: ["tx-1"], dryRun: false },
        now: t0 + CONFIRM_TOKEN_TTL_MS,
      }),
    ).toBe(false);

    expect(
      verifyConfirmToken({
        token: confirmToken,
        encryptionKey: KEY,
        procedure: PROCEDURE,
        principal: OWNER_KEY,
        input: { ids: ["tx-1", "tx-2"], dryRun: false },
        now: t0 + 1_000,
      }),
    ).toBe(false);

    expect(
      verifyConfirmToken({
        token: confirmToken,
        encryptionKey: KEY,
        procedure: "rules.delete",
        principal: OWNER_KEY,
        input: { ids: ["tx-1"], dryRun: false },
        now: t0 + 1_000,
      }),
    ).toBe(false);

    expect(
      verifyConfirmToken({
        token: confirmToken,
        encryptionKey: KEY,
        procedure: PROCEDURE,
        principal: OTHER_KEY,
        input: { ids: ["tx-1"], dryRun: false },
        now: t0 + 1_000,
      }),
    ).toBe(false);

    expect(
      verifyConfirmToken({
        token: `${confirmToken}x`,
        encryptionKey: KEY,
        procedure: PROCEDURE,
        principal: OWNER_KEY,
        input: { ids: ["tx-1"], dryRun: false },
        now: t0 + 1_000,
      }),
    ).toBe(false);

    expect(() =>
      mintConfirmToken({
        encryptionKey: "   ",
        procedure: PROCEDURE,
        principal: OWNER_KEY,
        input: { ids: ["tx-1"] },
        now: t0,
      }),
    ).toThrow();
  });
});

describe("a confirm Door on the ladder", () => {
  const database = openDatabase();
  let user: MintedUser;
  let owner: SpacePrincipal;
  let admin: SpacePrincipal;

  beforeAll(async () => {
    user = await mintUser(`confirm-${crypto.randomUUID()}@sumdoor.localhost`);
    owner = userPrincipal(user.id, await spaceIdOf(database, user.id), "aal2");
    admin = userPrincipal(ADMIN_ID, await spaceIdOf(database, ADMIN_ID), "aal2");
  });
  afterAll(async () => {
    await user.drop();
    await database.$client.end();
  });

  const confirmMeta = (tool: string): DoorMeta => ({
    rest: { method: "DELETE", path: "/things/{id}", summary: "Delete a thing" },
    mcp: {
      tool,
      title: "Delete a thing",
      description: "Deletes a thing.",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      confirm: true,
    },
    scope: "profile.write",
    preOnboarding: true,
  });
  const NO_INPUT_META: DoorMeta = {
    ...confirmMeta("things_clear"),
    rest: { method: "DELETE", path: "/things", summary: "Delete each thing" },
  };
  const STRICT_INPUT = z.strictObject({ id: z.guid() });
  const renameTo = (fullName: string, userId: string) =>
    sql`update public.users set full_name = ${fullName} where id = ${userId}`;

  const fixture = router({
    confirmed: spaceProcedure
      .meta(confirmMeta("confirmed"))
      .input(STRICT_INPUT)
      .mutation(async ({ ctx, input }) => {
        await ctx.db.execute(renameTo("after", ctx.principal.userId));
        ctx.confirmation.confirm(EFFECT);
        return input;
      }),
    space: spaceProcedure
      .meta(confirmMeta("space"))
      .input(STRICT_INPUT)
      .mutation(async ({ ctx }) => {
        await ctx.db.execute(renameTo("never", ctx.principal.userId));
      }),
    row: rowScoped(SPACE_ROW_INPUT, spaceOfSpaceRow)
      .meta(confirmMeta("row"))
      .mutation(async ({ ctx }) => {
        await ctx.db.execute(renameTo("never", ctx.principal.userId));
      }),
    privileged: privilegedProcedure
      .meta(confirmMeta("privileged"))
      .input(STRICT_INPUT)
      .mutation(() => null),
    superAdmin: superAdminProcedure("governance")
      .meta(confirmMeta("super_admin"))
      .input(STRICT_INPUT)
      .mutation(() => null),
    undeclared: spaceProcedure.query(({ ctx }) => ctx.confirmation.confirm(EFFECT)),
  });
  const callerOf = (principal: SpacePrincipal) =>
    createCallerFactory(fixture)({ ...contextFor(database, principal), encryptionKey: KEY });
  const codeOf = async (call: Promise<unknown>) => {
    const error = await call.then(
      () => null,
      (thrown: unknown) => thrown,
    );
    return error instanceof TRPCError ? errorBody(error, "r").code : error;
  };
  const withToken = (input: { readonly id: string }, confirmToken: string) => ({
    ...input,
    confirmToken,
  });

  test("[control:B10-S5-CONFIRM-DOOR] the first call rolls its write back, and the replay keeps it through a strict input", async () => {
    const input = { id: crypto.randomUUID() };
    const caller = callerOf(owner);
    const thrown = await caller.confirmed(input).then(
      () => null,
      (error: unknown) => error,
    );
    const required = confirmRequiredOf(thrown);
    if (required === null) throw new Error("the first call asked for no token");
    expect(required.reason).toBe(EFFECT);
    expect(await fullNameOf(database, user.id)).toBeNull();

    expect(await caller.confirmed(withToken(input, required.confirmToken))).toEqual(input);
    expect(await fullNameOf(database, user.id)).toBe("after");
  });

  test("a Door that declares confirm and never asks for the token fails and keeps no write, on each rung", async () => {
    const before = await fullNameOf(database, user.id);
    const id = crypto.randomUUID();
    expect([
      await codeOf(callerOf(owner).space({ id })),
      await codeOf(callerOf(owner).row({ id: owner.spaceId })),
      await codeOf(callerOf(owner).privileged({ id })),
      await codeOf(callerOf(admin).superAdmin({ id })),
      await codeOf(callerOf(owner).undeclared()),
    ]).toEqual(["INTERNAL", "INTERNAL", "INTERNAL", "INTERNAL", "INTERNAL"]);
    expect(await fullNameOf(database, user.id)).toBe(before);
  });

  test.each(["trpc", "rest", "mcp"] as const)(
    "a Door with no input takes its token over %s, and the replay writes",
    async (door) => {
      const doors = await openFourDoors(
        database,
        router({
          things: router({
            clear: spaceProcedure.meta(NO_INPUT_META).mutation(async ({ ctx }) => {
              await ctx.db.execute(renameTo(`cleared over ${door}`, ctx.principal.userId));
              ctx.confirmation.confirm(EFFECT);
              return { cleared: true };
            }),
          }),
        }),
      );
      const person = await doors.mintPerson("confirm-no-input", null);
      try {
        const call = { bearer: person.jwt, procedure: "things.clear" };
        const first = await doors.call(door, call);
        expect(refusalOf(first)).toEqual({ code: "CONFIRM_REQUIRED", reason: EFFECT });
        expect(await fullNameOf(database, person.user.id)).toBeNull();
        expect(dataOf(await doors.confirmed(door, call))).toEqual({ cleared: true });
        expect(await fullNameOf(database, person.user.id)).toBe(`cleared over ${door}`);
      } finally {
        await person.user.drop();
        await doors.close();
      }
    },
  );

  test.each([undefined, "", "   "])(
    "with the encryption key %p the Door answers 503 and keeps no write",
    async (encryptionKey) => {
      const before = await fullNameOf(database, user.id);
      const thrown = await createCallerFactory(fixture)({
        ...contextFor(database, owner),
        encryptionKey,
      })
        .confirmed({ id: crypto.randomUUID() })
        .then(
          () => null,
          (error: unknown) => error,
        );
      if (!(thrown instanceof TRPCError)) throw new Error("the Door did not refuse");
      expect(refusalOfThrown(thrown, UNHANDLED_AT)).toEqual({
        status: 503,
        body: {
          error: "Service unavailable",
          code: "SERVICE_UNAVAILABLE",
          reason: "confirm_unavailable",
          requestId: UNHANDLED_AT.requestId,
        },
      });
      expect(await fullNameOf(database, user.id)).toBe(before);
    },
  );
});
