import { describe, expect, test } from "bun:test";

const LOAD_REQUEST_CONFIG = `
  const { default: requestConfig } = await import("./request.ts");
  const { timeZone } = await requestConfig({ requestLocale: Promise.resolve("en-GB") });
  const hostTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  console.log(JSON.stringify({ hostTimeZone, timeZone }));
`;

describe("dashboard next-intl request config", () => {
  test("gives Server Components Etc/UTC on a host in America/New_York", () => {
    const run = Bun.spawnSync(
      [process.execPath, "--conditions=react-server", "-e", LOAD_REQUEST_CONFIG],
      {
        cwd: import.meta.dir,
        env: { ...process.env, TZ: "America/New_York" },
        stdout: "pipe",
        stderr: "pipe",
      },
    );

    expect(run.stderr.toString()).toBe("");
    expect(JSON.parse(run.stdout.toString())).toEqual({
      hostTimeZone: "America/New_York",
      timeZone: "Etc/UTC",
    });
  });
});
