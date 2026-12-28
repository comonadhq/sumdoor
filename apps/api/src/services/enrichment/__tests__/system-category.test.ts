import { afterAll, expect, test } from "bun:test";

import { sql } from "drizzle-orm";

import { openDatabase } from "../../../__tests__/harness";
import { systemCategoryBySlug } from "../read-contracts";

const database = openDatabase();
afterAll(() => database.$client.end());
test("Cash comes from the global system seed and a missing slug fails explicitly", async () => {
  await database.transaction(async (db) => {
    await db.execute(sql`set local role sumdoor_service`);
    const id = await systemCategoryBySlug(db, "cash");
    const [row] = await db.execute(
      sql`select system, space_id, slug from public.categories where id=${id}`,
    );
    expect(row).toEqual({ system: true, space_id: null, slug: "cash" });
    await expect(systemCategoryBySlug(db, "nonexistent")).rejects.toThrow(
      "Missing global system Category",
    );
  });
});
