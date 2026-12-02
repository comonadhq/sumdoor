import { afterAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { declarativeCheck } from "./schema-drift";
import { createScratchTracker, LATE, LATE_HEADER, settle, SLOW } from "./schema-drift.fixture";

const tracker = createScratchTracker();
afterAll(() => tracker.cleanup());

describe("check 1: unmanaged schema objects fail strict coverage", () => {
  test(
    "planted: an object kind pg-delta does not manage fails the run rather than being skipped",
    async () => {
      const copy = tracker.supabaseCopy("sumdoor-drift-unmanaged-");
      writeFileSync(
        join(copy, `migrations/${LATE}_unmanaged.sql`),
        `${LATE_HEADER}create text search configuration public.drift_probe (copy = simple);\n`,
      );
      const outcome = await settle(() => declarativeCheck({ supabaseDir: copy }));
      const kept = /the scratch copy is kept at (\S+):/.exec(outcome.error ?? "")?.[1] ?? "";
      if (kept) tracker.dirs.push(kept);
      expect(outcome.value).toBeUndefined();
      expect(outcome.error).toContain("supabase db schema declarative sync failed (exit 1)");
      expect(outcome.error).toContain("strict coverage rejected unmanaged schema objects");
      expect(outcome.error).toContain("text search configuration");
    },
    SLOW,
  );
});
