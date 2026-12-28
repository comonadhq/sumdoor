import { expect, test } from "bun:test";

import { importPresets } from "../schema";
import { openOwnerTestDb } from "../test/owner";
import { openRoleTestDb } from "../test/roles";
import { listTransactionPresets } from "./imports";

test("the query excludes trades and hands the service the unparsed JSON value", async () => {
  const helper = await openOwnerTestDb();
  try {
    await helper.withRolledBackTransaction(async (tx) => {
      const values = {
        mapping: "1968",
        signage: "outflow_positive",
        dateFormat: "mdy",
        decimalSeparator: "point",
      } as const;
      await tx.insert(importPresets).values([
        { ...values, slug: "probe-trades", target: "trades" },
        { ...values, slug: "probe-json" },
      ]);
      const result = await listTransactionPresets(tx);
      expect(result.filter((row) => row.slug.startsWith("probe-"))).toEqual([
        { ...values, slug: "probe-json", target: "transactions" },
      ]);
    });
  } finally {
    await helper.close();
  }
});

test("the owner and another User see the same eight global presets", async () => {
  const helper = await openRoleTestDb();
  try {
    const { owner, other } = await helper.seededPersonas();
    for (const { userId } of [owner, other]) {
      const rows = await helper.withRolledBackRole(
        { role: "authenticated", userId },
        listTransactionPresets,
      );
      expect(rows.map((row) => row.slug)).toEqual([
        "amex-uk",
        "barclays",
        "chase",
        "monzo",
        "n26",
        "revolut",
        "starling",
        "wise",
      ]);
    }
  } finally {
    await helper.close();
  }
});
