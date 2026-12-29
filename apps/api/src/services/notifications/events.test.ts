import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";

import * as dbRoot from "@sumdoor/db";
import type { Db } from "@sumdoor/db/queries/db";
import type { DomainEvent } from "@sumdoor/db/queries/events";
import { activities, tags } from "@sumdoor/db/schema";
import {
  inRole,
  openRoleTestDb,
  type RoleTestDb,
  type SeededPersonas,
} from "@sumdoor/db/test/roles";
import { NOTIFICATION_DEFINITIONS, requireDefinition } from "@sumdoor/notifications/registry";
import { eq } from "drizzle-orm";

import {
  ActivityValidationError,
  assertEmittable,
  DuplicateActivityEventError,
  emit,
  emitNotice,
  type EmitNoticeInput,
  joinDedupKey,
  registerActivityEvents,
  SpaceAccessError,
  UnregisteredActivityEventError,
} from "./events";
import { hasLaterAliasAssignment } from "./read-contracts";
import { defaultActivityRegistry } from "./registry";

const FIXTURE_ACTIVITY_TYPES = [
  "s3_fixture_audit",
  "s3_fixture_audit_corr",
  "s3_fixture_notice",
  "s3_fixture_dual",
] as const;

const REGISTERED_FIXTURE_EVENTS = [
  "s3_fixture.audited",
  "s3_fixture.audited_corr",
  "s3_fixture.notified",
  "s3_fixture.dual",
] as const;

const definitions = new Map(NOTIFICATION_DEFINITIONS);
const fixture = requireDefinition("base_currency_changed");
definitions.set("s3_fixture_notice", {
  ...fixture,
  type: "s3_fixture_notice",
  event: "s3_fixture.notified",
});
definitions.set("s3_fixture_dual", {
  ...fixture,
  type: "s3_fixture_dual",
  event: "s3_fixture.dual",
});
const lookup = spyOn(NOTIFICATION_DEFINITIONS, "get").mockImplementation((type) =>
  definitions.get(type),
);

let helper: RoleTestDb;
let personas: SeededPersonas;

beforeAll(async () => {
  helper = await openRoleTestDb();
  personas = await helper.seededPersonas();
  registerActivityEvents(FIXTURE_ACTIVITY_TYPES, [
    {
      event: "s3_fixture.audited",
      handler: { requiredScope: "transactions.write", prepare: () => null },
      activities: [{ type: "s3_fixture_audit", band: "audit", priority: 4 }],
    },
    {
      event: "s3_fixture.audited_corr",
      includeCorrelationIdInKey: true,
      activities: [{ type: "s3_fixture_audit_corr", band: "audit", priority: 5 }],
    },
    {
      event: "s3_fixture.notified",
      activities: [{ type: "s3_fixture_notice", band: "notify", priority: 2 }],
    },
    {
      event: "s3_fixture.dual",
      handler: { requiredScope: "transactions.write", prepare: () => null },
      activities: [
        { type: "s3_fixture_dual", band: "notify", priority: 2 },
        { type: "s3_fixture_dual", band: "audit", priority: 4 },
      ],
    },
  ]);
});

afterEach(() => {
  defaultActivityRegistry.unregister("s3_fixture.temp");
});

afterAll(async () => {
  lookup.mockRestore();
  for (const eventName of REGISTERED_FIXTURE_EVENTS) {
    defaultActivityRegistry.unregister(eventName);
  }
  await helper?.close();
});

describe("notifications events surface and @sumdoor/db export boundaries", () => {
  test("@sumdoor/db/queries/db and @sumdoor/db/test/roles resolve from apps/api while root holds no query", () => {
    const dbCheck: Db = helper.db;
    expect(typeof dbCheck.select).toBe("function");
    expect(Object.keys(dbRoot)).not.toContain("openRoleTestDb");
    expect(Object.keys(dbRoot)).not.toContain("inRole");
  });

  test("joinDedupKey joins parts injectively even when parts contain colons and refuses blanks", () => {
    expect(joinDedupKey(["a:b", "c"])).not.toBe(joinDedupKey(["a", "b:c"]));
    expect(joinDedupKey(["space-1", "2026-11-29T12:00:00Z"])).toBe(
      "space-1:2026-11-29T12%3A00%3A00Z",
    );
    expect(() => joinDedupKey(["ok", "  "])).toThrow(ActivityValidationError);
  });
});

test("Merchant assignments with identical timestamps use the alias revision across Activity IDs", async () => {
  const { userId, spaceId } = personas.owner;
  const aliasId = crypto.randomUUID();
  const first = "00000000-0000-4000-8000-000000000001";
  const second = "00000000-0000-4000-8000-000000000002";
  await helper.withRolledBackRole({ role: "authenticated", userId }, async (db) => {
    const assignment = {
      spaceId,
      type: "merchant_assigned",
      band: "audit",
      priority: 4,
      actorKind: "user",
      actorId: userId,
      dedupKey: aliasId,
    } as const;
    await db.insert(activities).values([
      {
        ...assignment,
        id: first,
        correlationId: first,
        payload: { alias: { id: aliasId, revision: "10000000000000000" } },
      },
      {
        ...assignment,
        id: second,
        correlationId: second,
        payload: { alias: { id: aliasId, revision: "9999999999999999" } },
      },
    ]);
    expect(await hasLaterAliasAssignment(db, spaceId, first, aliasId, "10000000000000000")).toBe(
      false,
    );
    expect(await hasLaterAliasAssignment(db, spaceId, second, aliasId, "9999999999999999")).toBe(
      true,
    );
    expect(await hasLaterAliasAssignment(db, spaceId, first, crypto.randomUUID(), undefined)).toBe(
      false,
    );
    expect(await hasLaterAliasAssignment(db, spaceId, first, aliasId, undefined)).toBe(true);
    expect(await hasLaterAliasAssignment(db, personas.other.spaceId, second, aliasId, "1")).toBe(
      false,
    );
  });
});

describe("[control:B07-S3-ACTIVITIES-EMIT] emitNotice() and emit() on the database", () => {
  test("only the audit row receives the inverse when a notice is deferred", async () => {
    const { spaceId, userId } = personas.owner;
    const correlationId = crypto.randomUUID();
    const undo = { op: "unmatch", id: crypto.randomUUID() };
    const notices: EmitNoticeInput[] = [];
    await helper.withRolledBackRole({ role: "authenticated", userId }, async (db) => {
      await emit(
        db,
        { spaceId, actorKind: "user", actorId: userId, door: "trpc", correlationId },
        [{ event: "s3_fixture.dual", keyParts: [correlationId], payload: {}, undo }],
        (notice) => notices.push(notice),
      );
      expect(notices).toMatchObject([{ type: "s3_fixture_dual", undo: null }]);
      for (const notice of notices) await emitNotice(db, notice);
      const rows = await db
        .select({ band: activities.band, undo: activities.undo })
        .from(activities)
        .where(eq(activities.correlationId, correlationId))
        .orderBy(activities.band);
      expect(rows).toEqual([
        { band: "audit", undo },
        { band: "notify", undo: null },
      ]);
    });
  });

  test("preflight refuses an inverse that borrows another event's handler for the same type", () => {
    registerActivityEvents(FIXTURE_ACTIVITY_TYPES, [
      {
        event: "s3_fixture.temp",
        activities: [{ type: "s3_fixture_audit", band: "audit", priority: 4 }],
      },
    ]);
    expect(() =>
      assertEmittable(
        {
          spaceId: personas.owner.spaceId,
          actorKind: "system",
          door: null,
          correlationId: "preflight",
        },
        [{ event: "s3_fixture.temp", keyParts: ["id"], payload: {}, undo: { op: "reverse" } }],
      ),
    ).toThrow("Missing undo handler for s3_fixture_audit");
  });

  test("emitNotice() resolves Space owner and deduplicates repeat calls with one key", async () => {
    const uniqueKey = `notice-dedup-${crypto.randomUUID()}`;

    await helper.withRolledBackRole(
      { role: "authenticated", userId: personas.owner.userId },
      async (tx) => {
        const first = await emitNotice(tx, {
          spaceId: personas.owner.spaceId,
          actorKind: "user",
          actorId: personas.owner.userId,
          door: "trpc",
          correlationId: "req-notice-1",
          type: "s3_fixture_notice",
          priority: 2,
          dedupKey: uniqueKey,
          payload: { entityId: "e-1" },
          groupId: "grp-1",
        });
        expect(first.written).toBe(true);
        expect(first.activityId).not.toBeNull();

        const second = await emitNotice(tx, {
          spaceId: personas.owner.spaceId,
          actorKind: "user",
          actorId: personas.owner.userId,
          door: "trpc",
          correlationId: "req-notice-2",
          type: "s3_fixture_notice",
          priority: 2,
          dedupKey: uniqueKey,
          payload: { entityId: "e-1" },
          groupId: "grp-1",
        });
        expect(second).toEqual({
          written: false,
          activityId: null,
          band: "notify",
          type: "s3_fixture_notice",
          dedupKey: uniqueKey,
        });

        const stored = await tx.select().from(activities).where(eq(activities.dedupKey, uniqueKey));
        expect(stored.length).toBe(1);
        expect(stored[0]?.userId).toBe(personas.owner.userId);
        expect(stored[0]?.status).toBe("unread");
        expect(stored[0]?.groupId).toBe("grp-1");
        expect(stored[0]?.band).toBe("notify");
      },
    );

    const leaked = await helper.withRolledBackRole({ role: "sumdoor_service" }, (tx) =>
      tx.select({ id: activities.id }).from(activities).where(eq(activities.dedupKey, uniqueKey)),
    );
    expect(leaked).toEqual([]);
  });

  test("emit() writes post-commit audit and notify rows, handles redelivery, and rolls back cleanly", async () => {
    const tagName = `emit-flow-${crypto.randomUUID()}`;
    const keyBase = `k-${crypto.randomUUID()}`;

    await helper.withRolledBackTransaction(async (outer) => {
      const createdTagId = await inRole(
        outer,
        { role: "authenticated", userId: personas.owner.userId },
        async (producingTx) => {
          const [row] = await producingTx
            .insert(tags)
            .values({ spaceId: personas.owner.spaceId, name: tagName })
            .returning({ id: tags.id });
          return row?.id ?? "";
        },
      );
      expect(createdTagId).not.toBe("");

      const events: readonly DomainEvent[] = [
        {
          event: "s3_fixture.audited",
          keyParts: [keyBase],
          payload: { tagId: createdTagId },
          undo: { op: "delete_tag", tagId: createdTagId },
        },
        {
          event: "s3_fixture.audited_corr",
          keyParts: [keyBase],
          payload: { tagId: createdTagId },
        },
        {
          event: "s3_fixture.dual",
          keyParts: [keyBase],
          payload: { tagId: createdTagId },
          groupId: "dual-group",
        },
      ];

      const envelope = {
        spaceId: personas.owner.spaceId,
        actorKind: "user" as const,
        actorId: personas.owner.userId,
        door: "trpc" as const,
        correlationId: "corr-emit-1",
      };

      const first = await inRole(
        outer,
        { role: "authenticated", userId: personas.owner.userId },
        (actTx) => emit(actTx, envelope, events),
      );
      expect(first.map((entry) => [entry.band, entry.type, entry.written])).toEqual([
        ["audit", "s3_fixture_audit", true],
        ["audit", "s3_fixture_audit_corr", true],
        ["notify", "s3_fixture_dual", true],
        ["audit", "s3_fixture_dual", true],
      ]);
      expect(first[1]?.dedupKey).toBe(`${keyBase}:corr-emit-1`);

      const redelivery = await inRole(
        outer,
        { role: "authenticated", userId: personas.owner.userId },
        (actTx) => emit(actTx, envelope, events),
      );
      expect(redelivery.map((entry) => entry.written)).toEqual([false, false, false, false]);

      const newCommand = await inRole(
        outer,
        { role: "authenticated", userId: personas.owner.userId },
        (actTx) =>
          emit(actTx, { ...envelope, correlationId: "corr-emit-2" }, [
            {
              event: "s3_fixture.audited",
              keyParts: [keyBase],
              payload: { tagId: createdTagId },
            },
            {
              event: "s3_fixture.notified",
              keyParts: [keyBase],
              payload: { tagId: createdTagId },
            },
          ]),
      );
      expect(newCommand.map((entry) => [entry.band, entry.written])).toEqual([
        ["audit", true],
        ["notify", true],
      ]);
    });

    const leaked = await helper.withRolledBackRole({ role: "sumdoor_service" }, (tx) =>
      tx.select({ id: activities.id }).from(activities).where(eq(activities.dedupKey, keyBase)),
    );
    expect(leaked).toEqual([]);
  });

  test("emit() rejects an invalid event, inverse or duplicate key before any write", async () => {
    const keyBase = `refuse-${crypto.randomUUID()}`;

    await helper.withRolledBackRole(
      { role: "authenticated", userId: personas.owner.userId },
      async (tx) => {
        const envelope = {
          spaceId: personas.owner.spaceId,
          actorKind: "user" as const,
          actorId: personas.owner.userId,
          door: "trpc" as const,
          correlationId: "corr-refuse-1",
        };

        await expect(
          emit(tx, envelope, [
            { event: "s3_fixture.audited", keyParts: [keyBase], payload: {} },
            { event: "s3_fixture.does_not_exist", keyParts: [keyBase], payload: {} },
          ]),
        ).rejects.toThrow(UnregisteredActivityEventError);

        await expect(
          emit(tx, envelope, [
            { event: "s3_fixture.audited", keyParts: [keyBase], payload: {} },
            {
              event: "s3_fixture.notified",
              keyParts: [keyBase],
              payload: {},
              undo: { op: "reverse" },
            },
          ]),
        ).rejects.toThrow(ActivityValidationError);

        await expect(
          emit(tx, envelope, [
            { event: "s3_fixture.audited", keyParts: [keyBase], payload: { n: 1 } },
            { event: "s3_fixture.audited", keyParts: [keyBase], payload: { n: 2 } },
          ]),
        ).rejects.toThrow(DuplicateActivityEventError);

        const rows = await tx
          .select({ id: activities.id })
          .from(activities)
          .where(eq(activities.dedupKey, keyBase));
        expect(rows).toEqual([]);
      },
    );
  });

  test("emit() and emitNotice() are refused for a Space under another User's claims", async () => {
    const keyBase = `cross-space-${crypto.randomUUID()}`;

    await helper.withRolledBackRole(
      { role: "authenticated", userId: personas.other.userId },
      async (tx) => {
        await expect(
          emitNotice(tx, {
            spaceId: personas.owner.spaceId,
            actorKind: "user",
            actorId: personas.other.userId,
            door: "trpc",
            correlationId: "corr-x-1",
            type: "s3_fixture_notice",
            priority: 2,
            dedupKey: keyBase,
            payload: {},
          }),
        ).rejects.toThrow(SpaceAccessError);

        await expect(
          emit(
            tx,
            {
              spaceId: personas.owner.spaceId,
              actorKind: "user",
              actorId: personas.other.userId,
              door: "trpc",
              correlationId: "corr-x-2",
            },
            [{ event: "s3_fixture.audited", keyParts: [keyBase], payload: {} }],
          ),
        ).rejects.toThrow();
      },
    );

    const leaked = await helper.withRolledBackRole({ role: "sumdoor_service" }, (tx) =>
      tx.select({ id: activities.id }).from(activities).where(eq(activities.dedupKey, keyBase)),
    );
    expect(leaked).toEqual([]);
  });

  test("emit() admits platform and system actors under sumdoor_service", async () => {
    const systemKey = `svc-system-${crypto.randomUUID()}`;
    const platformKey = `svc-platform-${crypto.randomUUID()}`;

    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const systemResults = await emit(
        tx,
        {
          spaceId: personas.owner.spaceId,
          actorKind: "system",
          door: "job",
          correlationId: "job-run-1",
        },
        [{ event: "s3_fixture.notified", keyParts: [systemKey], payload: { ok: true } }],
      );
      expect(systemResults[0]?.written).toBe(true);

      const systemRows = await tx
        .select()
        .from(activities)
        .where(eq(activities.dedupKey, systemKey));
      expect(systemRows.length).toBe(1);
      expect(systemRows[0]?.actorKind).toBe("system");
      expect(systemRows[0]?.actorId).toBeNull();
      expect(systemRows[0]?.door).toBe("job");
      expect(systemRows[0]?.userId).toBe(personas.owner.userId);

      const platformResults = await emit(
        tx,
        {
          spaceId: personas.owner.spaceId,
          actorKind: "platform",
          door: null,
          correlationId: "admin-run-1",
        },
        [{ event: "s3_fixture.audited", keyParts: [platformKey], payload: { op: "admin" } }],
      );
      expect(platformResults[0]?.written).toBe(true);

      const platformRows = await tx
        .select()
        .from(activities)
        .where(eq(activities.dedupKey, platformKey));
      expect(platformRows.length).toBe(1);
      expect(platformRows[0]?.actorKind).toBe("platform");
      expect(platformRows[0]?.actorId).toBeNull();
      expect(platformRows[0]?.door).toBeNull();
      expect(platformRows[0]?.userId).toBeNull();
    });
  });
});
