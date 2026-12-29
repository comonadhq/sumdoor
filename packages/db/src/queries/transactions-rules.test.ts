import { expect, test } from "bun:test";

import { eq } from "drizzle-orm";

import { categories } from "../schema";
import { openRoleTestDb } from "../test/roles";
import { ruleTransactionRows, updateTransactions } from "./transactions";

test("I5_locked_fields_survive a Rule patch and FX and fingerprint stay intact", async () => {
  const store = await openRoleTestDb();
  try {
    const { owner, other } = await store.seededPersonas();
    await store.withRolledBackRole({ role: "authenticated", userId: owner.userId }, async (db) => {
      const id = "00000000-0000-4000-8146-000000000213";
      const [before] = await ruleTransactionRows(db, owner.spaceId, "2025-11-01", [id]);
      if (!before) throw new Error("Missing locked fare");
      expect(await ruleTransactionRows(db, other.spaceId, "2025-11-01", [id])).toEqual([]);
      const [category] = await db
        .select({ id: categories.id })
        .from(categories)
        .where(eq(categories.slug, "transport"));
      if (!category) throw new Error("Missing Transport");
      const result = await updateTransactions(db, owner.spaceId, {
        actor: "system",
        ids: [id],
        patch: { categoryId: category.id, displayName: "Paid fare" },
      });
      expect(result.ok).toBe(true);
      expect(await ruleTransactionRows(db, owner.spaceId, "2025-11-01", [id])).toEqual([
        { ...before, displayName: "Paid fare" },
      ]);
    });
  } finally {
    await store.close();
  }
});
