import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { eq, sql } from "drizzle-orm";

import { tags } from "../schema";
import { deriveOwnerDatabaseUrl, openOwnerTestDb, type OwnerTestDb } from "./owner";
import { inRole, type SeededPersonas } from "./roles";

let helper: OwnerTestDb;
let personas: SeededPersonas;

beforeAll(async () => {
  helper = await openOwnerTestDb();
  personas = await helper.seededPersonas();
});

afterAll(async () => {
  await helper?.close();
});

describe("packages/db owner test helper", () => {
  test("[control:B07-S5-OWNER-HELPER] rewrites loopback DATABASE_URL to postgres owner login and refuses non-loopback hosts", () => {
    expect(
      deriveOwnerDatabaseUrl("postgresql://sumdoor_api:sumdoor_api@127.0.0.1:57022/postgres"),
    ).toBe("postgresql://postgres:postgres@127.0.0.1:57022/postgres");
    expect(deriveOwnerDatabaseUrl("postgres://sumdoor_api:secret@localhost:54822/postgres")).toBe(
      "postgres://postgres:postgres@localhost:54822/postgres",
    );
    expect(deriveOwnerDatabaseUrl("postgresql://sumdoor_api:secret@[::1]:54822/postgres")).toBe(
      "postgresql://postgres:postgres@[::1]:54822/postgres",
    );

    for (const remote of [
      "postgresql://sumdoor_api:secret@db.example.com:5432/postgres",
      "postgresql://sumdoor_api:secret@10.0.0.5:5432/postgres",
      "postgresql://sumdoor_api:secret@192.168.1.10:5432/postgres",
      "postgresql://sumdoor_api:secret@0.0.0.0:5432/postgres",
      "postgresql://sumdoor_api:secret@localhost.evil.com:5432/postgres",
    ]) {
      expect(() => deriveOwnerDatabaseUrl(remote)).toThrow(/non-loopback/);
    }

    for (const bypass of [
      "postgresql://sumdoor_api:secret@127.0.0.1:1#,db.prod.example.com:5432",
      "postgresql://sumdoor_api:secret@127.0.0.1:1#%2Cdb.prod.example.com:5432",
      "postgresql://sumdoor_api:secret@127.0.0.1:1#%2Ftmp",
      "postgresql://sumdoor_api:secret@127.0.0.1:54822/postgres?host=db.example.com",
    ]) {
      expect(() => deriveOwnerDatabaseUrl(bypass)).toThrow(/query parameters or fragments/);
    }

    expect(() => deriveOwnerDatabaseUrl("https://127.0.0.1:5432/postgres")).toThrow(
      /unsupported protocol/,
    );
  });

  test("openOwnerTestDb refuses literal IPv6 [::1] cleanly instead of failing with ENOTFOUND [", async () => {
    await expect(
      openOwnerTestDb("postgresql://sumdoor_api:secret@[::1]:1/postgres"),
    ).rejects.toThrow(/literal IPv6/);
  });

  test("countStatements records the exact number of SQL statements executed", async () => {
    await helper.withRolledBackTransaction(async (tx) => {
      const one = await helper.countStatements(() => tx.execute(sql`select 1 as n`));
      expect(one.statements).toBe(1);

      const two = await helper.countStatements(async () => {
        await tx.execute(sql`select 1 as a`);
        await tx.execute(sql`select 2 as b`);
      });
      expect(two.statements).toBe(2);

      await expect(
        helper.countStatements(() => helper.countStatements(() => tx.execute(sql`select 1 as c`))),
      ).rejects.toThrow(/concurrent or nested/);
    });
  });

  test("capturePlans records the plan of each statement, also one nested in a function, and stops after the call", async () => {
    await helper.withRolledBackTransaction(async (tx) => {
      const captured = await helper.capturePlans(tx, () =>
        tx.execute(sql`select private.owns_space(${personas.owner.spaceId}::uuid)`),
      );
      expect(captured.plans.some((plan) => plan.includes('"Relation Name": "spaces"'))).toBe(true);
      const seen = captured.plans.length;
      await tx.execute(sql`select private.owns_space(${personas.owner.spaceId}::uuid)`);
      expect(captured.plans).toHaveLength(seen);
      await expect(
        helper.capturePlans(tx, () => helper.capturePlans(tx, () => Promise.resolve())),
      ).rejects.toThrow(/nested/);
    });
  });

  test("withRolledBackTransaction surfaces aborted transactions from unawaited or caught failing SQL", async () => {
    await expect(
      helper.withRolledBackTransaction(async (tx) => {
        await tx.execute(sql`select 1 / 0`).catch(() => undefined);
        return "should-not-return";
      }),
    ).rejects.toThrow(/Failed query: select 1/);
  });

  test("runs ANALYZE inside a rolled-back transaction, switches to authenticated, and leaves no rows", async () => {
    const tagName = `owner-helper-probe-${crypto.randomUUID()}`;
    const insertedId = await helper.withRolledBackTransaction(async (tx) => {
      await tx.execute(sql`analyze public.transactions`);

      const id = await inRole(
        tx,
        { role: "authenticated", userId: personas.owner.userId },
        async (authTx) => {
          const [row] = await authTx
            .insert(tags)
            .values({ spaceId: personas.owner.spaceId, name: tagName })
            .returning({ id: tags.id });
          if (row === undefined) {
            throw new Error("expected inserted tag");
          }
          return row.id;
        },
      );

      const otherSeen = await inRole(
        tx,
        { role: "authenticated", userId: personas.other.userId },
        (otherTx) => otherTx.select({ id: tags.id }).from(tags).where(eq(tags.id, id)),
      );
      expect(otherSeen).toEqual([]);

      const currentUser = await tx.execute(sql`select current_user as role_name`);
      expect(currentUser[0]?.role_name).toBe("postgres");
      return id;
    });

    const afterRollback = await helper.withRolledBackTransaction((tx) =>
      tx.select({ id: tags.id }).from(tags).where(eq(tags.id, insertedId)),
    );
    expect(afterRollback).toEqual([]);
  });
});
