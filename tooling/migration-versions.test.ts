import { expect, test } from "bun:test";
import { checkMigrations } from "./migration-versions";

test("[control:migration-duplicate] duplicate migration versions fail", () => {
  const prefix = "packages/supabase/supabase/migrations/";
  expect(
    checkMigrations(
      new Map([
        [`${prefix}20261104120000_one.sql`, "-- stack lane: ops\nselect 1;"],
        [`${prefix}20261104120000_two.sql`, "-- stack lane: ops\nselect 2;"],
      ]),
    ).diagnostics,
  ).toEqual(["20261104120000: duplicate migration version"]);
});
test("[control:migration-lane] minute decades, exact headers and timestamp boundaries are enforced", () => {
  const prefix = "packages/supabase/supabase/migrations/";
  expect(
    checkMigrations(new Map([[`${prefix}20261104122000_probe.sql`, "-- stack lane: a\nselect 1;"]]))
      .diagnostics,
  ).toEqual([`${prefix}20261104122000_probe.sql: minute 20 is outside lane a's decade`]);
  expect(
    checkMigrations(new Map([[`${prefix}20261104121001_probe.sql`, "-- lane: a\nselect 1;"]]))
      .diagnostics,
  ).toEqual([
    `${prefix}20261104121001_probe.sql: invalid migration timestamp or nonzero seconds`,
    `${prefix}20261104121001_probe.sql: missing exact stack lane header`,
  ]);
  expect(
    checkMigrations(new Map([[`${prefix}20261104121900_probe.sql`, "-- stack lane: a\nselect 1;"]]))
      .diagnostics,
  ).toEqual([]);
});
