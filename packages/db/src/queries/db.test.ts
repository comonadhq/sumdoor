import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { Database } from "../client";
import * as rootExports from "../index";
import type { Db } from "./db";
import type { DomainEvent } from "./events";

type AssertAssignable<From, To> = From extends To ? true : false;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

const databaseSatisfiesDb: AssertAssignable<Database, Db> = true;
const transactionSatisfiesDb: AssertAssignable<Transaction, Db> = true;

describe("packages/db query handle and root export boundary", () => {
  test("Database pool and Transaction handle both satisfy Db", () => {
    expect([databaseSatisfiesDb, transactionSatisfiesDb]).toEqual([true, true]);
  });

  test("root export of @sumdoor/db holds no query or test helper", () => {
    const keys = Object.keys(rootExports);
    expect(keys).toContain("createDatabase");
    expect(keys).toContain("activities");
    expect(keys).not.toContain("openRoleTestDb");
    expect(keys).not.toContain("setLocalRole");
    expect(keys).not.toContain("inRole");
  });

  test("queries/db.ts and queries/events.ts never import client.ts or read process.env", () => {
    for (const file of ["db.ts", "events.ts"]) {
      const source = readFileSync(join(import.meta.dir, file), "utf8");
      expect(source).not.toContain("../client");
      expect(source).not.toContain("process.env");
    }
    const sample: DomainEvent = {
      event: "fixture.updated",
      keyParts: ["id-1"],
      payload: { id: "id-1" },
      undo: { op: "revert" },
      groupId: null,
    };
    expect(sample.event).toBe("fixture.updated");
  });
});
