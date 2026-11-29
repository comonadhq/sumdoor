import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq, sql } from "drizzle-orm";
import { tags } from "../schema";
import { deriveOwnerDatabaseUrl, type OwnerTestDb, openOwnerTestDb } from "./owner";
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
  test("rewrites loopback DATABASE_URL to postgres owner login and refuses non-loopback hosts", () => {
    expect(deriveOwnerDatabaseUrl("postgresql://nech_api:nech_api@127.0.0.1:57022/postgres")).toBe(
      "postgresql://postgres:postgres@127.0.0.1:57022/postgres",
    );
    expect(deriveOwnerDatabaseUrl("postgres://nech_api:secret@localhost:54822/postgres")).toBe(
      "postgres://postgres:postgres@localhost:54822/postgres",
    );
    expect(deriveOwnerDatabaseUrl("postgresql://nech_api:secret@[::1]:54822/postgres")).toBe(
      "postgresql://postgres:postgres@[::1]:54822/postgres",
    );

    for (const remote of [
      "postgresql://nech_api:secret@db.example.com:5432/postgres",
      "postgresql://nech_api:secret@10.0.0.5:5432/postgres",
      "postgresql://nech_api:secret@192.168.1.10:5432/postgres",
    ]) {
      expect(() => deriveOwnerDatabaseUrl(remote)).toThrow(/non-loopback/);
    }

    expect(() => deriveOwnerDatabaseUrl("https://127.0.0.1:5432/postgres")).toThrow(
      /unsupported protocol/,
    );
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
