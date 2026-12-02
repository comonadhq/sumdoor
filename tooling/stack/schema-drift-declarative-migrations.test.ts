import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { comparedSchemas, declarativeCheck } from "./schema-drift";
import {
  createScratchTracker,
  DECLARATIVE_TEST_TIMEOUT_MS,
  LATE,
  LATE_HEADER,
  MIGRATION_ONLY_SCHEMA,
  ONE_SIDE,
  ONE_SIDE_SQL,
  plant,
  PLANTS,
  settle,
  SLOW,
} from "./schema-drift.fixture";

const tracker = createScratchTracker();
afterAll(() => tracker.cleanup());

describe("check 1: schemas/ vs replayed migrations (planted in a migration only)", () => {
  let migrationsSide: { value?: string[]; error?: string };
  let migrationsSideSchemas: string[] = [];

  beforeAll(async () => {
    const inMigrations = tracker.supabaseCopy("sumdoor-drift-migrations-side-");
    for (const p of PLANTS) plant(inMigrations, `migrations/${p.migration}`, p.rewrite);
    plant(
      inMigrations,
      `migrations/${LATE}_one_side.sql`,
      () =>
        `${LATE_HEADER}${ONE_SIDE_SQL}create schema reporting;\ncreate table reporting.t (id integer primary key);\n`,
    );
    migrationsSideSchemas = comparedSchemas(inMigrations);
    migrationsSide = await settle(() =>
      declarativeCheck({ supabaseDir: inMigrations, timeoutMs: DECLARATIVE_TEST_TIMEOUT_MS }),
    );
  }, SLOW);

  for (const p of [...PLANTS, ...ONE_SIDE, MIGRATION_ONLY_SCHEMA]) {
    test(`${p.kind} is red`, () => {
      expect(migrationsSide.error).toBeUndefined();
      expect((migrationsSide.value ?? []).filter((s) => p.statement.test(s))).not.toEqual([]);
    });
  }

  test("the schema only a migration creates is compared, and comes back as two drops", () => {
    expect(migrationsSideSchemas).toContain("reporting");
    expect(migrationsSide.value).toContain('DROP TABLE "reporting"."t"');
    expect(migrationsSide.value).toContain('DROP SCHEMA "reporting"');
  });
});
