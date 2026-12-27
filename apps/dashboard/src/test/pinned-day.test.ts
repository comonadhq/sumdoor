import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { pinnedDay } from "../../e2e/lane";

describe("[control:T31-PLAYWRIGHT-DAY] the pinned day of a Playwright run", () => {
  test.each([
    ["the shell alone", "2026-10-31", "", "2026-10-31"],
    ["the root .env alone", undefined, "PORT=3532\nSUMDOOR_TODAY=2026-10-31\n", "2026-10-31"],
    ["the shell before the root .env", "2024-02-29", "SUMDOOR_TODAY=2026-10-31\n", "2024-02-29"],
  ])("comes from %s", (_source, shell, envFile, day) => {
    expect(pinnedDay(shell, envFile)).toBe(day);
  });

  test.each([
    ["missing from both", undefined, "PORT=3532\n"],
    ["blank in the shell, as the API then reads the clock", "", "SUMDOOR_TODAY=2026-10-31\n"],
    ["blank in the root .env", undefined, "SUMDOOR_TODAY=\n"],
    ["no calendar date in the shell", "2026-02-30", "SUMDOOR_TODAY=2026-10-31\n"],
    ["no calendar date in the root .env", undefined, "SUMDOOR_TODAY=2026-02-30\n"],
  ])("is refused when it is %s", (_reason, shell, envFile) => {
    expect(() => pinnedDay(shell, envFile)).toThrow(
      "SUMDOOR_TODAY is no calendar date in the shell or in the root .env",
    );
  });
});

test("[control:T31-PLAYWRIGHT-REFUSAL] the Playwright config does not load with a blank pin in the shell", () => {
  const load = Bun.spawnSync({
    cmd: [process.execPath, "--no-env-file", "-e", 'await import("./playwright.config.ts")'],
    cwd: join(import.meta.dir, "../.."),
    env: { ...process.env, SUMDOOR_TODAY: "" },
  });
  expect(load.exitCode).toBe(1);
  expect(load.stderr.toString()).toContain(
    "SUMDOOR_TODAY is no calendar date in the shell or in the root .env",
  );
});
