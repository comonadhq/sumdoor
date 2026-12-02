import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { declarativeCheck } from "./schema-drift";
import { createScratchTracker, LATE, LATE_HEADER, settle, SLOW } from "./schema-drift.fixture";

const tracker = createScratchTracker();
afterAll(() => tracker.cleanup());

describe("check 1: CLI failure retains debug output", () => {
  test(
    "planted: when the CLI fails, the report ends with its error and the debug folder is kept",
    async () => {
      const copy = tracker.supabaseCopy("sumdoor-drift-failure-");
      writeFileSync(join(copy, `migrations/${LATE}_fails.sql`), `${LATE_HEADER}select 1 / 0;\n`);
      const saved = { AI_AGENT: process.env.AI_AGENT, CLAUDECODE: process.env.CLAUDECODE };
      process.env.AI_AGENT = "1";
      process.env.CLAUDECODE = "1";
      let outcome: { value?: string[]; error?: string };
      try {
        outcome = await settle(() => declarativeCheck({ supabaseDir: copy }));
      } finally {
        for (const [key, value] of Object.entries(saved)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
      const message = outcome.error ?? "";
      const kept = /the scratch copy is kept at (\S+):/.exec(message)?.[1] ?? "";
      if (kept) tracker.dirs.push(kept);
      expect(outcome.value).toBeUndefined();
      expect(message).toStartWith("supabase db schema declarative sync failed (exit 1)");
      expect(message).toContain("division by zero (SQLSTATE 22012)");
      expect(message).not.toContain('"_tag":"Error"');
      expect(message.indexOf("division by zero")).toBeGreaterThan(
        message.indexOf("Debug information saved"),
      );
      expect(kept).not.toBe("");
      expect(existsSync(join(kept, "supabase/.temp/pgdelta/debug"))).toBe(true);
    },
    SLOW,
  );
});
