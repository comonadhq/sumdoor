import { expect, test } from "bun:test";
import { join } from "node:path";

import lifecycle from "../../packages/recurring/goldens/lifecycle.json";
import merchants from "../../packages/recurring/goldens/merchants.json";
import migration from "../../packages/recurring/goldens/migration.json";
import { evaluate } from "./recurring";

test("[control:I8-GOLDEN] I8_series_lifecycle replays the Merchant year and both synthetic hint shapes", () => {
  const result = evaluate([...merchants, ...migration, ...lifecycle]);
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
      "L01 monthly:mature:3",
      "L02 monthly:early_detection:2 monthly:early_detection:2",
      "L03 monthly:mature:3",
      "L04 monthly:early_detection:2",
      "L05 monthly:mature:3",
      "L06 monthly:mature:3",
      "L07 monthly:mature:3",
      "L08 monthly:mature:3",
      "L09 monthly:mature:3",
      "L10 monthly:tombstoned:3",
      "L11 monthly:mature:4",
      "L12 monthly:early_detection:2",
      "L13 monthly:mature:4",
      "L14 monthly:mature:4",
      "L15 monthly:mature:6",
      "L16 annual:mature:2",
      "L17 quarterly:mature:3",
      "L18 monthly:mature:3",
      "L19 irregular:early_detection:2",
      "L20 irregular:early_detection:2",
      "L21 irregular:mature:3",
      "L22 monthly:mature:5",
      "L23 monthly:mature:3",
      "L24 monthly:mature:4",
      "L25 monthly:tombstoned:4",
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

test("[control:I8-DRIFT] only the case ID leaves the runner on a bad hint, event, tolerance or date", () => {
  const fixture = lifecycle[0];
  if (!fixture) throw new Error("Missing control");
  for (const changed of [
    { events: [] },
    { expectedTolerancePct: 2 },
    { nextExpected: "2026-03-01" },
    { events: [{ kind: "other", at: "2026-02-01" }] },
  ]) {
    expect(evaluate([{ ...fixture, expected: [{ ...fixture.expected[0], ...changed }] }])).toEqual({
      ok: false,
      id: "L01",
    });
  }
  expect(
    evaluate([
      {
        ...fixture,
        streams: fixture.streams.map((s) => ({ ...s, cadenceHint: { months: ["00"] } })),
      },
    ]),
  ).toEqual({ ok: false, id: "L01" });
});
