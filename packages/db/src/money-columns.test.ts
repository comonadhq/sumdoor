import { describe, expect, test } from "bun:test";

import { getTableColumns } from "drizzle-orm";
import { bigint, getTableConfig, pgSchema, pgTable, uuid } from "drizzle-orm/pg-core";

import {
  accountBalancesDaily,
  accountIdentifiersInPrivate,
  accounts,
  activities,
  attachments,
  importBatches,
  tags,
  transactions,
  transactionSplits,
  transactionTags,
  valuations,
  wallets,
} from "./schema";
import { minorUnits, minorUnitsFromDriver, minorUnitsToDriver, safeInteger } from "./types";

type DerivedTable = Parameters<typeof getTableColumns>[0];

const LEDGER_PUBLIC_TABLES = {
  wallets,
  accounts,
  account_balances_daily: accountBalancesDaily,
  valuations,
  transactions,
  transaction_splits: transactionSplits,
  tags,
  transaction_tags: transactionTags,
  attachments,
  import_batches: importBatches,
  activities,
} as const satisfies Record<string, DerivedTable>;

const LISTED_AMOUNTS: Readonly<Record<keyof typeof LEDGER_PUBLIC_TABLES, readonly string[]>> = {
  wallets: [],
  accounts: ["current_minor", "available_minor", "credit_limit_minor"],
  account_balances_daily: ["balance_minor", "holdings_minor"],
  valuations: ["value_minor"],
  transactions: ["amount_minor", "base_amount_minor", "original_amount_minor"],
  transaction_splits: ["amount_minor"],
  tags: [],
  transaction_tags: [],
  attachments: [],
  import_batches: [],
  activities: [],
};

const LEDGER_PRIVATE_TABLES = {
  account_identifiers: accountIdentifiersInPrivate,
} as const satisfies Record<string, DerivedTable>;

const LISTED_PRIVATE_AMOUNTS: Readonly<
  Record<keyof typeof LEDGER_PRIVATE_TABLES, readonly string[]>
> = {
  account_identifiers: [],
};

function isMinorUnitsColumn(column: unknown): boolean {
  if (typeof column !== "object" || column === null) return false;
  if (!("getSQLType" in column) || typeof column.getSQLType !== "function") return false;
  if (!("dataType" in column) || column.dataType !== "custom") return false;
  if (!("mapFrom" in column) || column.mapFrom !== minorUnitsFromDriver) return false;
  if (!("mapTo" in column) || column.mapTo !== minorUnitsToDriver) return false;
  return column.getSQLType() === "bigint";
}

function checkMoneyColumns(
  tables: Readonly<Record<string, DerivedTable>>,
  listedAmounts: Readonly<Record<string, readonly string[]>>,
  expectedSchema = "public",
): string[] {
  const issues: string[] = [];

  for (const [tableName, expectedColumns] of Object.entries(listedAmounts)) {
    const table = tables[tableName];
    if (table === undefined) {
      issues.push(`${tableName}: derived table missing`);
      continue;
    }

    const config = getTableConfig(table);
    if (config.name !== tableName) {
      issues.push(`${tableName}: derived SQL table name is ${config.name}`);
    }
    const actualSchema = config.schema ?? "public";
    if (actualSchema !== expectedSchema) {
      issues.push(`${tableName}: expected schema ${expectedSchema}, got ${actualSchema}`);
    }

    const columnsBySqlName = new Map(
      Object.values(getTableColumns(table)).map((column) => [column.name, column]),
    );

    for (const sqlColumnName of expectedColumns) {
      if (!sqlColumnName.endsWith("_minor")) {
        issues.push(`${tableName}.${sqlColumnName}: listed amount must end with _minor`);
      }
      const column = columnsBySqlName.get(sqlColumnName);
      if (column === undefined) {
        issues.push(`${tableName}.${sqlColumnName}: expected amount column missing`);
        continue;
      }
      if (!isMinorUnitsColumn(column)) {
        issues.push(
          `${tableName}.${sqlColumnName}: must be built by minorUnits() over bigint, got ${column.dataType}/${column.getSQLType()}`,
        );
      }
    }

    for (const [sqlColumnName, column] of columnsBySqlName) {
      const builtByMinorUnits = isMinorUnitsColumn(column);
      if (builtByMinorUnits && !sqlColumnName.endsWith("_minor")) {
        issues.push(`${tableName}.${sqlColumnName}: minorUnits() column lacks _minor suffix`);
      }
      if (sqlColumnName.endsWith("_minor") && !builtByMinorUnits) {
        issues.push(
          `${tableName}.${sqlColumnName}: *_minor column must be built by minorUnits(), got ${column.dataType}/${column.getSQLType()}`,
        );
      }
    }
  }

  return issues;
}

describe("[control:B07-S4-MONEY-COLUMNS] B07 derived money columns (money-through-minor-units)", () => {
  test("holds all eleven B07 public tables plus private.account_identifiers and maps every listed amount through minorUnits()", () => {
    expect(Object.keys(LEDGER_PUBLIC_TABLES)).toHaveLength(11);
    const privateConfig = getTableConfig(accountIdentifiersInPrivate);
    expect(privateConfig.schema).toBe("private");
    expect(privateConfig.name).toBe("account_identifiers");
    expect(checkMoneyColumns(LEDGER_PUBLIC_TABLES, LISTED_AMOUNTS)).toEqual([]);
    expect(checkMoneyColumns(LEDGER_PRIVATE_TABLES, LISTED_PRIVATE_AMOUNTS, "private")).toEqual([]);
  });

  test("reds when private.account_identifiers has the wrong schema or an unguarded *_minor column", () => {
    const plantedWrongSchema = pgTable("account_identifiers", {
      accountId: uuid("account_id").primaryKey(),
    });
    expect(
      checkMoneyColumns(
        { account_identifiers: plantedWrongSchema },
        LISTED_PRIVATE_AMOUNTS,
        "private",
      ),
    ).toContain("account_identifiers: expected schema private, got public");

    const plantedPrivateBigint = pgSchema("private").table("account_identifiers", {
      accountId: uuid("account_id").primaryKey(),
      leakedMinor: bigint("leaked_minor", { mode: "number" }),
    });
    expect(
      checkMoneyColumns(
        { account_identifiers: plantedPrivateBigint },
        LISTED_PRIVATE_AMOUNTS,
        "private",
      ).some((issue) => issue.includes("account_identifiers.leaked_minor")),
    ).toBe(true);

    const plantedPublicInPrivate = pgSchema("private").table("wallets", {
      id: uuid("id").primaryKey(),
    });
    expect(
      checkMoneyColumns(
        { ...LEDGER_PUBLIC_TABLES, wallets: plantedPublicInPrivate },
        LISTED_AMOUNTS,
      ),
    ).toContain("wallets: expected schema public, got private");
  });

  test("reds on a listed amount planted as a bigint without the _minor suffix or without minorUnits()", () => {
    const plantedNoSuffix = pgTable("transactions", {
      id: uuid("id").primaryKey(),
      amount: bigint("amount", { mode: "number" }).notNull(),
      baseAmountMinor: minorUnits("base_amount_minor"),
      originalAmountMinor: minorUnits("original_amount_minor"),
    });
    const missingSuffixIssues = checkMoneyColumns(
      { ...LEDGER_PUBLIC_TABLES, transactions: plantedNoSuffix },
      LISTED_AMOUNTS,
    );
    expect(missingSuffixIssues).toContain(
      "transactions.amount_minor: expected amount column missing",
    );

    const plantedRawBigint = pgTable("transactions", {
      id: uuid("id").primaryKey(),
      amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
      baseAmountMinor: minorUnits("base_amount_minor"),
      originalAmountMinor: minorUnits("original_amount_minor"),
    });
    const rawBigintIssues = checkMoneyColumns(
      { ...LEDGER_PUBLIC_TABLES, transactions: plantedRawBigint },
      LISTED_AMOUNTS,
    );
    expect(rawBigintIssues.some((issue) => issue.includes("transactions.amount_minor"))).toBe(true);

    const plantedSafeInteger = pgTable("valuations", {
      valueMinor: safeInteger("value_minor").notNull(),
    });
    const safeIntegerIssues = checkMoneyColumns(
      { ...LEDGER_PUBLIC_TABLES, valuations: plantedSafeInteger },
      LISTED_AMOUNTS,
    );
    expect(safeIntegerIssues.some((issue) => issue.includes("valuations.value_minor"))).toBe(true);
  });

  test("reds when a column without the _minor suffix is built by minorUnits()", () => {
    const plantedBadSuffix = pgTable("wallets", {
      id: uuid("id").primaryKey(),
      balance: minorUnits("balance"),
    });
    const issues = checkMoneyColumns(
      { ...LEDGER_PUBLIC_TABLES, wallets: plantedBadSuffix },
      LISTED_AMOUNTS,
    );
    expect(issues).toContain("wallets.balance: minorUnits() column lacks _minor suffix");
  });

  test("does not refuse a *_minor column added by a later file when built by minorUnits()", () => {
    const extendedTransactions = pgTable("transactions", {
      id: uuid("id").primaryKey(),
      amountMinor: minorUnits("amount_minor").notNull(),
      baseAmountMinor: minorUnits("base_amount_minor"),
      originalAmountMinor: minorUnits("original_amount_minor"),
      fxSpreadMinor: minorUnits("fx_spread_minor"),
    });
    expect(
      checkMoneyColumns(
        { ...LEDGER_PUBLIC_TABLES, transactions: extendedTransactions },
        LISTED_AMOUNTS,
      ),
    ).toEqual([]);
  });
});
