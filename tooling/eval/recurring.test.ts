import { expect, test } from "bun:test";
import { join } from "node:path";

import merchants from "../../packages/recurring/goldens/merchants.json";
import migration from "../../packages/recurring/goldens/migration.json";
import { evaluate } from "./recurring";

test("[control:I8-GOLDEN] I8_series_lifecycle replays the Merchant year and both synthetic hint shapes", () => {
  const result = evaluate([...merchants, ...migration]);
  expect(result).toEqual({
    ok: true,
    lines: [
      "M01 monthly:mature:12 monthly:mature:12",
      "M02 monthly:tombstoned:3",
      "M03 annual:mature:2",
      "T01 monthly:mature:3+hint monthly:mature:3+hint",
      "T02 none",
      "T03 monthly:early_detection:2",
      "T04 none",
    ],
  });
  const run = Bun.spawnSync([process.execPath, "run", "eval:recurring"], {
    cwd: join(import.meta.dir, "../.."),
  });
  expect(run.exitCode).toBe(0);
  if (result.ok) expect(run.stdout.toString()).toBe(result.lines.join("\n") + "\n");
});

test("[control:I8-PRIVATE] report only a case ID for drift or malformed input", () => {
  const fixture = migration[0];
  if (!fixture) throw new Error("Missing control");
  for (const invalid of [
    { ...fixture, expected: [] },
    { ...fixture, asOf: "2026-11-01" },
    { ...fixture, hints: [{ ...fixture.hints[0], memo: "private" }] },
    { ...fixture, streams: [{ ...fixture.streams[0], dates: ["2026-11-01"] }] },
  ])
    expect(evaluate([invalid])).toEqual({ ok: false, id: "T01" });
  expect(evaluate([{ ...fixture, id: "private" }])).toEqual({ ok: false, id: "invalid" });
  expect(evaluate([fixture, fixture])).toEqual({ ok: false, id: "T01" });
});
