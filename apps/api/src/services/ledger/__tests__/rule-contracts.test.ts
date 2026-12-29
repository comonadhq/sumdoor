import { expect, test } from "bun:test";

import { replaceTransactionSplits } from "@sumdoor/db/queries/splits";
import { categories } from "@sumdoor/db/schema";
import { openRoleTestDb } from "@sumdoor/db/test/roles";
import { eq } from "drizzle-orm";

import { ruleCandidates } from "../read-contracts";
import { applyRuleChanges, checkRuleChanges, restoreRuleChanges } from "../rule-changes";

test("[control:B14-INVERSE] Ledger restores only changed values and rejects a later edit", async () => {
  const store = await openRoleTestDb();
  try {
    const { owner, other } = await store.seededPersonas();
    const id = "00000000-0000-4000-8146-000000000213";
    await store.withRolledBackRole({ role: "sumdoor_service" }, async (db) => {
      const input = { effectiveFrom: "2025-11-01", ids: [id] };
      const read = () => ruleCandidates(db, owner.spaceId, input);
      expect(await ruleCandidates(db, other.spaceId, input)).toEqual([]);
      const before = await read();
      const apply = (displayName: string) =>
        applyRuleChanges(db, owner.spaceId, {
          runId: crypto.randomUUID(),
          changes: [{ id, actions: { displayName } }],
        });
      const first = await apply("Transit");
      expect(first.undo).toEqual({
        rows: [{ id, before: { displayName: null }, after: { displayName: "Transit" } }],
      });
      expect(await read()).toEqual(before.map((row) => ({ ...row, displayName: "Transit" })));
      const second = await apply("Changed");
      expect((await checkRuleChanges(db, owner.spaceId, first.undo)).ok).toBe(false);
      for (const change of [second, first]) {
        const check = await checkRuleChanges(db, owner.spaceId, change.undo);
        if (!check.ok) throw new Error("Undo refused");
        await restoreRuleChanges(db, owner.spaceId, check.prepared);
      }
      expect(await read()).toEqual(before);
    });
  } finally {
    await store.close();
  }
});

test("Ledger skips held or locked rows, derives Split flows and restores the original values", async () => {
  const store = await openRoleTestDb();
  try {
    const {
      owner: { spaceId },
    } = await store.seededPersonas();
    await store.withRolledBackRole({ role: "sumdoor_service" }, async (db) => {
      const id = "00000000-0000-4000-8146-000000000001";
      const locked = "00000000-0000-4000-8146-000000000213";
      const held = "00000000-0000-4000-8146-000000000214";
      const [category] = await db.select().from(categories).where(eq(categories.slug, "transport"));
      if (!category) throw new Error("Missing Transport");
      const categoryId = category.id;
      await replaceTransactionSplits(db, spaceId, id, [
        { amountMinor: -100, flowType: "income", categoryId },
        { amountMinor: -100, flowType: "uncategorised" },
      ]);
      const read = async () =>
        (
          await ruleCandidates(db, spaceId, { effectiveFrom: "2025-11-01", ids: [id] })
        )[0]?.splits.map((p) => [p.id, p.flowType]);
      const original = await read();
      const result = await applyRuleChanges(db, spaceId, {
        runId: crypto.randomUUID(),
        changes: [held, locked, id].map((id) => ({ id, actions: { categoryId } })),
      });
      expect(result.skipped).toEqual([
        { id: locked, reason: "locked" },
        { id: held, reason: "held" },
      ]);
      expect(result.appliedIds).toEqual([id]);
      expect(await read()).not.toEqual(original);
      const check = await checkRuleChanges(db, spaceId, result.undo);
      if (!check.ok) throw new Error("Undo refused");
      await restoreRuleChanges(db, spaceId, check.prepared);
      expect(await read()).toEqual(original);
    });
  } finally {
    await store.close();
  }
});
