import { expect, test } from "bun:test";
import { deployFilterNotes } from "./scaffolds";

test("[control:deploy-advisory] migration-only changes expose a missing migration filter", () => {
  expect(
    deployFilterNotes("jobs: {}", [
      "packages/supabase/supabase/migrations/20261104000000_probe.sql",
    ]),
  ).toEqual(["deploy-filters advisory until B04/S4: migration-only changes do not select migrate"]);
  expect(
    deployFilterNotes("migrate: packages/supabase/supabase/migrations/**", [
      "packages/supabase/supabase/migrations/20261104000000_probe.sql",
    ]),
  ).toEqual([]);
});
