import { afterAll, expect, test } from "bun:test";

import { deriveFlowType } from "@sumdoor/categories";
import { transactions, transactionSplits } from "@sumdoor/db/schema";
import { and, eq, like, sql } from "drizzle-orm";

import { openDatabase, OTHER_ID, OWNER_ID, spaceIdOf } from "../../../__tests__/harness";
import { asService } from "../../../api/roles";
import { categoriesByIds } from "../../enrichment/read-contracts";

const SEEDED_TRANSACTION = "00000000-0000-4000-8003-%";
const SEEDED_SPLIT = "00000000-0000-4000-8004-%";

const database = openDatabase();
afterAll(() => database.$client.end());

test.each([
  ["the owner", OWNER_ID, 291, 2],
  ["the other User", OTHER_ID, 3, 0],
])(
  "[control:B09-S1-SEED-FLOW] each seeded Transaction and Split of %s holds a Category and the Flow type that deriveFlowType gives",
  async (_who, userId, rowCount, splitCount) => {
    const spaceId = await spaceIdOf(database, userId);
    const { rows, splits, categories } = await asService(database, "read only", async (db) => {
      const seededRows = await db
        .select()
        .from(transactions)
        .where(
          and(
            eq(transactions.spaceId, spaceId),
            like(sql`${transactions.id}::text`, SEEDED_TRANSACTION),
          ),
        );
      const seededSplits = await db
        .select()
        .from(transactionSplits)
        .where(
          and(
            eq(transactionSplits.spaceId, spaceId),
            like(sql`${transactionSplits.id}::text`, SEEDED_SPLIT),
          ),
        );
      const ids = [...seededRows, ...seededSplits].flatMap(({ categoryId }) => categoryId ?? []);
      return {
        rows: seededRows,
        splits: seededSplits,
        categories: await categoriesByIds(db, spaceId, ids),
      };
    });
    const defaults = new Map(categories.map(({ id, flowTypeDefault }) => [id, flowTypeDefault]));
    const parents = new Map(rows.map((row) => [row.id, row]));

    const derived = (
      row: (typeof rows)[number] | undefined,
      amountMinor: number | null,
      categoryId: string | null,
    ) => {
      const categoryFlowTypeDefault = defaults.get(categoryId ?? "");
      if (row === undefined || amountMinor === null || categoryFlowTypeDefault === undefined) {
        return "no Category";
      }
      return deriveFlowType({ ...row, series: null, categoryFlowTypeDefault, amountMinor });
    };

    expect([rows.length, splits.length]).toEqual([rowCount, splitCount]);
    expect(rows.map(({ id, flowType }) => [id, flowType])).toEqual(
      rows.map((row) => [row.id, derived(row, row.amountMinor, row.categoryId)]),
    );
    expect(splits.map(({ id, flowType }) => [id, flowType])).toEqual(
      splits.map((split) => [
        split.id,
        derived(parents.get(split.transactionId), split.amountMinor, split.categoryId),
      ]),
    );
  },
);
