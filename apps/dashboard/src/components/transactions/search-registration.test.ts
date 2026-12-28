import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";

test("[control:B09-S6-REGISTRATION] TypeScript rejects swapped search results and shortcuts", async () => {
  const registry = await Bun.file(join(import.meta.dir, "../search/registry.ts")).text();
  const swapped = registry
    .replace("../transactions/global-results", "./src/components/transactions/shortcuts-help")
    .replace("../transactions/shortcuts-help", "./src/components/transactions/global-results");
  const dashboard = join(import.meta.dir, "../../..");
  const probe = join(dashboard, `search-${crypto.randomUUID()}.ts`);
  try {
    await Bun.write(probe, swapped);
    const result = Bun.spawnSync([process.execPath, "check", "--no-pretty", probe], {
      cwd: dashboard,
    });
    const errors = result.stdout.toString() + result.stderr.toString();
    expect(result.exitCode).toBe(1);
    expect(errors.match(/TS2322/g) ?? []).toHaveLength(2);
    expect(errors).toContain("ResultSourceProps");
    expect(errors).toContain("CommandPageProps");
  } finally {
    rmSync(probe, { force: true });
  }
});
