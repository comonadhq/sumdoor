// The packages/db tests need a database, and without one they must fail, naming the stack — never run
// zero tests and read green (DS-108; AGENTS.md §9, a skipped gate is not a green one). Each
// database-backed test file is run here in a child process against a port nothing listens on.
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";

const PACKAGE = resolve(import.meta.dir, "../..");
// A reserved port no service binds; the connection is refused at once.
const NOWHERE = "postgresql://sumdoor_api:sumdoor_api@127.0.0.1:1/postgres";
const DATABASE_BACKED = [
  "__tests__/invariants/I12_account_identity_and_currency.test.ts",
  "__tests__/invariants/I14_no_resurrection.test.ts",
  "__tests__/invariants/I1_splits_sum_to_parent.test.ts",
  "__tests__/invariants/I4_provider_identity.test.ts",
  "__tests__/invariants/I5_locked_fields_survive.test.ts",
  "__tests__/invariants/I7_balance_roll_forward.test.ts",
  "src/client.test.ts",
  "src/queries/accounts.test.ts",
  "src/queries/activity-undo.test.ts",
  "src/queries/attachments.test.ts",
  "src/queries/balances.test.ts",
  "src/queries/base_currency_runs.test.ts",
  "src/queries/base_currency_snapshots.test.ts",
  "src/queries/exports.test.ts",
  "src/queries/fx_rates.test.ts",
  "src/queries/fx_snapshots.test.ts",
  "src/queries/import-batches.test.ts",
  "src/queries/imports.test.ts",
  "src/queries/inbox.test.ts",
  "src/queries/splits.test.ts",
  "src/queries/tags.test.ts",
  "src/queries/transactions-merchants.test.ts",
  "src/queries/transactions-rules.test.ts",
  "src/queries/transactions.insert.test.ts",
  "src/queries/transactions.test.ts",
  "src/queries/transactions.timing.test.ts",
  "src/queries/valuations.test.ts",
  "src/queries/wallets.test.ts",
  "src/retry.test.ts",
  "src/test/owner.test.ts",
  "src/test/roles.test.ts",
  "src/transfer-pairs.test.ts",
  "src/vocabularies.test.ts",
  "src/types/round-trip.test.ts",
];

function run(file: string, url: string | undefined) {
  const env: Record<string, string | undefined> = { ...process.env, DATABASE_URL: url };
  if (url === undefined) delete env.DATABASE_URL;
  const child = Bun.spawnSync([process.execPath, "test", file], {
    cwd: PACKAGE,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  return { exit: child.exitCode, output: `${child.stdout}${child.stderr}` };
}

describe("a database that is not there", () => {
  for (const file of DATABASE_BACKED) {
    test(`${file} fails, naming the stack, and passes nothing`, () => {
      const { exit, output } = run(file, NOWHERE);
      expect(exit).toBe(1);
      expect(output).toContain(
        "`select 1` failed at 127.0.0.1:1 (connect ECONNREFUSED 127.0.0.1:1): if no local stack runs, start a lane with `bun run stack:new <lane>`, or the default stack in the main checkout with `bun run dev-bootstrap`",
      );
      expect(output).toMatch(/^\s*0 pass$/m);
      expect(output).toMatch(/^\s*[1-9]\d* fail$/m);
    });
  }

  test("positive control: the same child process passes against the stack", () => {
    const { exit, output } = run("src/vocabularies.test.ts", process.env.DATABASE_URL);
    expect(output).toMatch(/^\s*0 fail$/m);
    expect(exit).toBe(0);
  });

  test("every test file that connects is in the list above", async () => {
    const glob = new Bun.Glob("{src,__tests__}/**/*.test.ts");
    const connecting: string[] = [];
    for await (const file of glob.scan({ cwd: PACKAGE })) {
      if (file === "src/test/database.test.ts") continue;
      const source = await Bun.file(resolve(PACKAGE, file)).text();
      if (/\b(?:connect|openRoleTestDb|openOwnerTestDb)\(/.test(source)) connecting.push(file);
    }
    expect(connecting.sort()).toEqual([...DATABASE_BACKED].sort());
  });
});
