import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";

test("[control:B09-S6-REGISTRATION] TypeScript rejects swapped search results and shortcuts", async () => {
  const registry = await Bun.file(join(import.meta.dir, "../search/registry.ts")).text();
  const dashboard = join(import.meta.dir, "../../..");
  const probe = `search-${crypto.randomUUID()}.ts`;
  const path = join(dashboard, probe);
  const check = async (source: string) => {
    await Bun.write(path, source.replaceAll("../transactions/", "./src/components/transactions/"));
    return Bun.spawnSync([process.execPath, "check", "--no-pretty", "-p", "tsconfig.json", probe], {
      cwd: dashboard,
    });
  };
  try {
    expect((await check(registry)).exitCode).toBe(0);
    const swapped = registry.replace(/global-results|shortcuts-help/g, (name) =>
      name === "global-results" ? "shortcuts-help" : "global-results",
    );
    const result = await check(swapped);
    expect(result.exitCode).toBe(1);
    const errors = result.stdout.toString() + result.stderr.toString();
    const diagnostics = errors.split("\n").filter((line) => line.startsWith(`${probe}(`));
    expect(diagnostics).toEqual([
      expect.stringMatching(/error TS2322: .*kind: "results".*CommandPageProps/),
      expect.stringMatching(/error TS2322: .*kind: "page".*ResultSourceProps/),
    ]);
  } finally {
    rmSync(path, { force: true });
  }
}, 30_000);
