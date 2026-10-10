// The tests run on the bun the repository pins (root package.json `packageManager`). A CI step can
// replace the runner's bun without a word: `supabase/setup-cli` v3.0.1 sets up its own bun from its
// `.bun-version` over the one `oven-sh/setup-bun` installed, and every later step then runs that
// bun (AGENTS.md §9, DS-108). check.yml sets the pinned bun up again after it; this is what turns
// red, naming both versions, when a step like it lands ahead of `bun run test`.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");

describe("the toolchain the tests run on", () => {
  test("bun is the version package.json pins", () => {
    const manifest = readFileSync(resolve(ROOT, "package.json"), "utf8");
    const pinned = /^ {2}"packageManager": "bun@(\d+\.\d+\.\d+)",$/m.exec(manifest)?.[1];
    expect(pinned).toBeDefined();
    expect(`bun ${Bun.version}`).toBe(`bun ${pinned}`);
  });

  test("check.yml sets the pinned bun up again after supabase/setup-cli, before `bun run test`", () => {
    const steps = readFileSync(resolve(ROOT, ".github/workflows/check.yml"), "utf8")
      .split(/\n {6}- /)
      .slice(1);
    const at = (pattern: RegExp, from = 0) => {
      const i = steps.findIndex((step, n) => n >= from && pattern.test(step));
      return i < 0 ? Number.NaN : i;
    };
    const setupCli = at(/^uses: supabase\/setup-cli@/);
    const setupBunAgain = at(
      /^uses: oven-sh\/setup-bun@[\s\S]*bun-version-file: package\.json/,
      setupCli,
    );
    const dbStart = at(/^name: supabase db start\n/);
    const dbReset = at(/^name: supabase db reset\n/);
    const run = at(/^name: test\n[\s\S]*run: bun run test$/);
    expect([setupCli, setupBunAgain, dbStart, dbReset, run].every(Number.isInteger)).toBe(true);
    expect(setupCli).toBeLessThan(setupBunAgain);
    expect(setupBunAgain).toBeLessThan(dbStart);
    expect(dbStart).toBeLessThan(dbReset);
    // The database-backed tests of packages/db and tooling/stack need the replayed database.
    expect(dbReset).toBeLessThan(run);
  });
});
