import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";

test("[control:test-routing] the published unit leg selects host cases without isolated or ledger cases", () => {
  const manifest = z
    .object({ scripts: z.object({ test: z.string() }) })
    .parse(JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")));
  const command = /"unit=([^"]+)"/.exec(manifest.scripts.test)?.[1];
  if (command === undefined) throw new Error("the composed test script has no unit leg");
  const root = mkdtempSync(join(tmpdir(), "nech-unit-routing-"));
  const trace = join(root, "selected");
  try {
    for (const item of [
      { file: "ledger.test.ts", marker: "ledger" },
      { file: "stack/new.test.ts", marker: "new" },
      { file: "stack/down.test.ts", marker: "down" },
      { file: "keep.test.ts", marker: "keep" },
    ]) {
      const path = join(root, item.file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(
        path,
        [
          'import { test } from "bun:test";',
          'import { appendFileSync } from "node:fs";',
          'test("selection marker", () => {',
          "const path = process.env.ROUTE_TRACE;",
          'if (path === undefined) throw new Error("missing trace path");',
          `appendFileSync(path, ${JSON.stringify(item.marker + "\n")});`,
          "});",
        ].join("\n"),
      );
    }
    const run = Bun.spawnSync(["bash", "-c", command], {
      cwd: root,
      env: {
        ...process.env,
        PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ""}`,
        ROUTE_TRACE: trace,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(run.exitCode).toBe(0);
    expect(readFileSync(trace, "utf8").trim().split("\n").sort()).toEqual(["keep"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
