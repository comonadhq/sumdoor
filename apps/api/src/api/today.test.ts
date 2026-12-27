import { describe, expect, expectTypeOf, test } from "bun:test";

import { createToday, type Today, type TodayEnv } from "./today";

const LATE_ON_OCTOBER_31_UTC = new Date("2026-10-31T23:30:00Z");
const EARLY_ON_OCTOBER_31_UTC = new Date("2026-10-31T00:30:00Z");

function clock(env: TodayEnv, at: Date = LATE_ON_OCTOBER_31_UTC) {
  let ignoredPins = 0;
  const today = createToday({
    env,
    now: () => at,
    onIgnoredPin: () => {
      ignoredPins += 1;
    },
  });
  return { today, ignoredPins: () => ignoredPins };
}

describe("[control:T31-ZONE-DAY] today without a pin", () => {
  test.each([
    ["Pacific/Kiritimati", LATE_ON_OCTOBER_31_UTC, "2026-11-01"],
    ["Europe/Berlin", LATE_ON_OCTOBER_31_UTC, "2026-11-01"],
    ["Europe/London", LATE_ON_OCTOBER_31_UTC, "2026-10-31"],
    ["America/Los_Angeles", LATE_ON_OCTOBER_31_UTC, "2026-10-31"],
    ["America/Los_Angeles", EARLY_ON_OCTOBER_31_UTC, "2026-10-30"],
    ["Etc/UTC", EARLY_ON_OCTOBER_31_UTC, "2026-10-31"],
  ])("gives the calendar date in %s at %p as %s", (timeZone, at, day) => {
    expect(clock({}, at).today(timeZone)).toBe(day);
  });

  test("follows daylight saving: London is an hour ahead of UTC in July and level in January", () => {
    expect(clock({}, new Date("2026-07-01T23:30:00Z")).today("Europe/London")).toBe("2026-07-02");
    expect(clock({}, new Date("2026-01-01T23:30:00Z")).today("Europe/London")).toBe("2026-01-01");
  });

  test("takes Etc/UTC for a null zone, and a caller must name a zone or null", () => {
    const { today } = clock({}, EARLY_ON_OCTOBER_31_UTC);
    expect([today(null), today("Etc/UTC")]).toEqual(["2026-10-31", "2026-10-31"]);
    expectTypeOf<Parameters<Today>>().toEqualTypeOf<[timeZone: string | null]>();
  });

  test("reads the clock at each call", () => {
    const instants = [EARLY_ON_OCTOBER_31_UTC, new Date("2026-11-01T00:30:00Z")];
    const today = createToday({
      env: {},
      now: () => instants.shift() ?? LATE_ON_OCTOBER_31_UTC,
      onIgnoredPin: () => {},
    });
    expect([today(null), today(null)]).toEqual(["2026-10-31", "2026-11-01"]);
  });

  test("refuses a zone that is not an IANA name", () => {
    expect(() => clock({}).today("Mars/Olympus")).toThrow(RangeError);
  });
});

describe("[control:T31-PIN-ANSWERS] today with SUMDOOR_TODAY outside production", () => {
  test.each([[undefined], ["development"], ["test"]])(
    "answers the pinned day for every zone when NODE_ENV is %p",
    (NODE_ENV) => {
      const { today, ignoredPins } = clock({ NODE_ENV, SUMDOOR_TODAY: "2024-02-29" });
      expect([today("Pacific/Kiritimati"), today("America/Los_Angeles"), today(null)]).toEqual([
        "2024-02-29",
        "2024-02-29",
        "2024-02-29",
      ]);
      expect(ignoredPins()).toBe(0);
    },
  );

  test.each([[""], ["  "]])("reads the clock when the pin is blank (%p)", (SUMDOOR_TODAY) => {
    expect(clock({ SUMDOOR_TODAY }).today("Etc/UTC")).toBe("2026-10-31");
  });

  test.each([["2026-02-30"], ["2026-13-01"], ["31-10-2026"], ["2026-10-31T00:00:00Z"], ["today"]])(
    "refuses %p, naming the variable and the value",
    (SUMDOOR_TODAY) => {
      expect(() => clock({ SUMDOOR_TODAY }).today("Etc/UTC")).toThrow(
        `SUMDOOR_TODAY must be a calendar date as YYYY-MM-DD, got "${SUMDOOR_TODAY}"`,
      );
    },
  );
});

describe("today in production", () => {
  test.each([["2024-02-29"], ["not a date"]])(
    "ignores SUMDOOR_TODAY=%p, reads the clock and reports the pin once",
    (SUMDOOR_TODAY) => {
      const { today, ignoredPins } = clock({ NODE_ENV: "production", SUMDOOR_TODAY });
      expect([today("Europe/Berlin"), today("Etc/UTC"), today(null)]).toEqual([
        "2026-11-01",
        "2026-10-31",
        "2026-10-31",
      ]);
      expect(ignoredPins()).toBe(1);
    },
  );

  test.each([[undefined], [""], ["  "]])("reports nothing when the pin is %p", (SUMDOOR_TODAY) => {
    const { today, ignoredPins } = clock({ NODE_ENV: "production", SUMDOOR_TODAY });
    expect(today(null)).toBe("2026-10-31");
    expect(ignoredPins()).toBe(0);
  });
});

const PRINT_TODAY_TWICE = `
  const { today } = await import("./today.ts");
  console.log("imported");
  console.log(today("Etc/UTC"));
  console.log(today("Etc/UTC"));
`;

function runInFreshProcess(overrides: TodayEnv) {
  const env: Record<string, string | undefined> = { ...process.env, ...overrides };
  for (const name of ["NODE_ENV", "SUMDOOR_TODAY"] as const) {
    if (overrides[name] === undefined) delete env[name];
  }
  const run = Bun.spawnSync({
    cmd: [process.execPath, "--no-env-file", "-e", PRINT_TODAY_TWICE],
    cwd: import.meta.dir,
    env,
  });
  const lines = run.stdout.toString().trim().split("\n");
  return {
    exitCode: run.exitCode,
    logs: lines.filter((line) => line.startsWith("{")).map((line): unknown => JSON.parse(line)),
    answers: lines.filter((line) => !line.startsWith("{")),
    stderr: run.stderr.toString(),
  };
}

const utcDay = () => new Date().toISOString().slice(0, 10);

describe("the today export, in a fresh process", () => {
  test("answers SUMDOOR_TODAY outside production and logs nothing", () => {
    const run = runInFreshProcess({ SUMDOOR_TODAY: "2024-02-29" });
    expect(run).toMatchObject({
      exitCode: 0,
      answers: ["imported", "2024-02-29", "2024-02-29"],
      logs: [],
    });
  });

  test("[control:T31-TODAY-CLOCK] ignores SUMDOOR_TODAY in production and logs one error over two calls", () => {
    const before = utcDay();
    const run = runInFreshProcess({ NODE_ENV: "production", SUMDOOR_TODAY: "2024-02-29" });
    const possibleDays = [before, utcDay()];

    expect(run.exitCode).toBe(0);
    expect(run.answers[0]).toBe("imported");
    expect(possibleDays).toContain(run.answers[1] ?? "");
    expect(possibleDays).toContain(run.answers[2] ?? "");
    expect(run.logs).toEqual([
      {
        level: 50,
        time: expect.any(String),
        service: "api",
        event: "pinned_day_ignored",
        variable: "SUMDOOR_TODAY",
      },
    ]);
  });

  test("[control:T31-PIN-IMPORT] imports with a malformed pin and refuses it only when the day is asked for", () => {
    const run = runInFreshProcess({ SUMDOOR_TODAY: "2026-02-30" });
    expect(run.exitCode).not.toBe(0);
    expect(run.answers).toEqual(["imported"]);
    expect(run.stderr).toContain(
      'SUMDOOR_TODAY must be a calendar date as YYYY-MM-DD, got "2026-02-30"',
    );
  });
});
