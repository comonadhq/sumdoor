// packages/supabase/src/types/db.generated.ts is `bun run db:types` output, committed (B02/S4 Scope).
// Nothing else regenerates it, so this is what turns red when the SQL moves and the file does not:
// the command is run against the local stack and its output compared with the file byte for byte.
// Like schema:drift's check 2, it reads the stack as the SQL, so the stack must hold this tree's
// migrations (`supabase db reset`). Needs the local stack and Docker.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { localDbUrl, migrationsOutOfStep, REPO_ROOT, recordOf } from "./derive-schema";

const PACKAGE = join(REPO_ROOT, "packages/supabase");
const FILE = "src/types/db.generated.ts";
const COMMAND = ["supabase", "gen", "types", "typescript", "--local", "--schema", "public"];

describe("the generated Supabase types", () => {
  test("`db:types` is the command this test runs, writing the committed file", () => {
    const manifest = recordOf(JSON.parse(readFileSync(join(PACKAGE, "package.json"), "utf8")));
    expect(recordOf(manifest.scripts)["db:types"]).toBe(
      `mkdir -p src/types && ${COMMAND.join(" ")} > ${FILE}`,
    );
  });

  test("the committed file is what the command prints for this tree's SQL", async () => {
    expect(await migrationsOutOfStep(localDbUrl())).toEqual([]);
    const run = Bun.spawnSync(COMMAND, { cwd: PACKAGE, stdout: "pipe", stderr: "pipe" });
    // A CLI that failed, or printed nothing, is an error here and never an empty file to compare.
    expect([run.exitCode, run.exitCode === 0 ? "" : run.stderr.toString()]).toEqual([0, ""]);
    const printed = run.stdout.toString();
    expect(printed).toContain("export type Database = {");
    expect(printed === readFileSync(join(PACKAGE, FILE), "utf8")).toBe(true);
  }, 120_000);

  test("it types `public` only: no table of the `private` plane reaches a browser's types", () => {
    const text = readFileSync(join(PACKAGE, FILE), "utf8");
    expect(text).toMatch(/\n {2}public: \{\n {4}Tables: \{\n {6}countries: \{\n/);
    expect(text).not.toMatch(/^ {2}private: \{$/m);
    for (const name of ["platform_admin", "platform_audit", "api_keys", "oauth_tokens"]) {
      expect(text).not.toContain(name);
    }
  });
});
