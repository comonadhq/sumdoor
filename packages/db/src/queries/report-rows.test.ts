import { afterAll, expect, test } from "bun:test";

import { sql } from "drizzle-orm";

import { createDatabase } from "../index";
import { DATABASE_URL } from "../test/database";
import { reportMinorUnits } from "./report-rows";

const db = createDatabase(DATABASE_URL);
afterAll(() => db.$client.end());

test("I3b_sankey_balances [control:B15-SQL] #254 checks exact Postgres sum text before conversion", async () => {
  const max = Number.MAX_SAFE_INTEGER;
  const [row] = await db.execute(sql`select sum(n)::text as exact,
    sum(n) filter (where n > 2)::text as safe
    from (values (${max}::bigint), (2::bigint)) as amounts(n)`);
  expect(row?.exact).toBe("9007199254740993");
  expect(reportMinorUnits(row?.safe)).toBe(max);
  expect(() => reportMinorUnits(row?.exact)).toThrow(
    expect.objectContaining({ code: "out_of_range" }),
  );
});
