import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { eq, sql } from "drizzle-orm";

import { tags } from "../schema";
import {
  assertRoleCanInsert,
  inRole,
  openRoleTestDb,
  type RoleTestDb,
  type SeededPersonas,
} from "./roles";

let helper: RoleTestDb;
let personas: SeededPersonas;

beforeAll(async () => {
  helper = await openRoleTestDb();
  personas = await helper.seededPersonas();
});

afterAll(async () => {
  await helper?.close();
});

describe("packages/db role test helper", () => {
  test("fails naming host when DATABASE_URL points where no stack listens", async () => {
    let message = "";
    try {
      const dead = await openRoleTestDb(
        "postgresql://sumdoor_api:sumdoor_api@127.0.0.1:1/postgres",
      );
      await dead.close();
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain("127.0.0.1:1");
  });

  test("resolves the seeded personas and rolls back writes cleanly", async () => {
    const tagName = `role-helper-probe-${crypto.randomUUID()}`;
    const insertedId = await helper.withRolledBackRole(
      { role: "authenticated", userId: personas.owner.userId },
      async (tx) => {
        const [inserted] = await tx
          .insert(tags)
          .values({ spaceId: personas.owner.spaceId, name: tagName })
          .returning({ id: tags.id });
        if (inserted === undefined) {
          throw new Error("expected inserted tag");
        }
        return inserted.id;
      },
    );

    const remaining = await helper.withRolledBackRole({ role: "sumdoor_service" }, (tx) =>
      tx.select({ id: tags.id }).from(tags).where(eq(tags.id, insertedId)),
    );
    expect(remaining).toEqual([]);
  });

  test("inRole switches runtime roles inside a savepoint and restores outer role", async () => {
    await helper.withRolledBackTransaction(async (tx) => {
      const tagName = `role-switch-${crypto.randomUUID()}`;
      const ownerTagId = await inRole(
        tx,
        { role: "authenticated", userId: personas.owner.userId },
        async (ownerTx) => {
          const [row] = await ownerTx
            .insert(tags)
            .values({ spaceId: personas.owner.spaceId, name: tagName })
            .returning({ id: tags.id });
          return row?.id ?? "";
        },
      );
      expect(ownerTagId).not.toBe("");

      const seenByOther = await inRole(
        tx,
        { role: "authenticated", userId: personas.other.userId },
        (otherTx) => otherTx.select({ id: tags.id }).from(tags).where(eq(tags.id, ownerTagId)),
      );
      expect(seenByOther).toEqual([]);

      const seenByService = await inRole(tx, { role: "sumdoor_service" }, (svcTx) =>
        svcTx.select({ id: tags.id }).from(tags).where(eq(tags.id, ownerTagId)),
      );
      expect(seenByService).toEqual([{ id: ownerTagId }]);

      const roleRows = await tx.execute(sql`select current_setting('role', true) as role_name`);
      expect(roleRows[0]?.role_name).toBe("none");
    });
  });

  test("assertRoleCanInsert accepts writable tables and refuses unwritable ones naming the table", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      await assertRoleCanInsert(tx, "public.activities");

      let message = "";
      try {
        await assertRoleCanInsert(tx, "public.currencies");
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toContain("public.currencies");
    });

    await helper.withRolledBackTransaction(async (tx) => {
      await assertRoleCanInsert(tx, "private.account_identifiers");

      let message = "";
      try {
        await assertRoleCanInsert(tx, "private.platform_audit");
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toContain("private.platform_audit");
      expect(message).toContain("INSERT");
    });
  });
});
