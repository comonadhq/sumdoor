import { describe, expect, test } from "bun:test";

import { portFrom } from "./port";

describe("portFrom", () => {
  test("an unset or blank PORT falls back to 3502", () => {
    expect(portFrom(undefined)).toBe(3502);
    expect(portFrom("")).toBe(3502);
    expect(portFrom("  ")).toBe(3502);
  });

  test("a valid PORT is used", () => {
    expect(portFrom("3512")).toBe(3512);
    expect(portFrom("1")).toBe(1);
    expect(portFrom("65535")).toBe(65535);
  });

  test.each(["abc", "0", "65536", "-1", "35.5", "3e3", "0x10"])(
    "PORT=%p is refused with an error naming PORT",
    (raw) => {
      expect(() => portFrom(raw)).toThrow("PORT must be an integer from 1 to 65535");
    },
  );
});

const UNOPENED_DATABASE = "postgresql://sumdoor_api@127.0.0.1:1/postgres";

// The entry module reads PORT once, at import, so each case imports it in a fresh process
// (AGENTS.md §9, the boot-assertion row).
function importEntry(port: string | undefined, databaseUrl: string | null = UNOPENED_DATABASE) {
  const env: Record<string, string | undefined> = {
    ...process.env,
    PORT: port,
    DATABASE_URL: databaseUrl ?? undefined,
  };
  if (port === undefined) delete env.PORT;
  if (databaseUrl === null) delete env.DATABASE_URL;
  const run = Bun.spawnSync({
    cmd: [
      process.execPath,
      "-e",
      'const m = await import("./index.ts"); const r = await m.default.fetch(new Request("http://localhost/health")); console.log(m.default.port, r.status);',
    ],
    cwd: import.meta.dir,
    env,
  });
  return { exitCode: run.exitCode, stdout: run.stdout.toString(), stderr: run.stderr.toString() };
}

describe("the entry module", () => {
  test.each([
    ["unset", undefined],
    ["blank", ""],
  ] as const)(
    "exports port 3502 and a fetch that answers /health when PORT is %s",
    (_label, value) => {
      const run = importEntry(value);
      expect(run.exitCode).toBe(0);
      expect(run.stdout.trim().split("\n").at(-1)).toBe("3502 200");
    },
  );

  test("exports PORT as the port when it is set", () => {
    const run = importEntry("3512");
    expect(run.exitCode).toBe(0);
    expect(run.stdout.trim().split("\n").at(-1)).toBe("3512 200");
  });

  test("refuses to boot without DATABASE_URL, naming it", () => {
    const run = importEntry(undefined, null);
    expect(run.exitCode).not.toBe(0);
    expect(run.stderr).toContain("DATABASE_URL is not set");
  });

  test("refuses to boot on a non-numeric PORT, naming PORT", () => {
    const run = importEntry("abc");
    expect(run.exitCode).not.toBe(0);
    expect(run.stderr).toContain('PORT must be an integer from 1 to 65535, got "abc"');
  });
});
