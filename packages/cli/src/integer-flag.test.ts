import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Command } from "commander";

import { runCli } from "./cli";
import { writeCliConfig } from "./config";
import { EXIT_CODES } from "./errors";
import { integerOption, parseIntegerFlag } from "./integer-flag";

const dir = mkdtempSync(join(tmpdir(), "sumdoor-cli-integer-"));
const configPath = join(dir, "config.json");
writeCliConfig(configPath, {
  activeProfile: "default",
  profiles: {
    default: {
      apiUrl: "https://api.sumdoor.test",
      authKind: "api_key",
      apiKey: "sumdoor_pat_test",
    },
  },
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const CONVERT = ["fx", "rates-convert", "--currency", "EUR", "--to", "GBP"];
const VALUATION = [
  "accounts",
  "set-valuation",
  "--id",
  "a1",
  "--date",
  "2026-06-01",
  "--currency",
  "EUR",
];

async function runAmount(command: readonly string[], ...flags: string[]) {
  const sent: { url: string; body?: unknown }[] = [];
  const stderr: string[] = [];
  const exitCode = await runCli(["node", "sumdoor", ...command, ...flags], {
    env: { SUMDOOR_CONFIG_PATH: configPath },
    stdout: () => {},
    stderr: (text) => stderr.push(text),
    fetch: async (url, init) => {
      sent.push({
        url: String(url),
        ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) } : {}),
      });
      return Response.json({});
    },
  });
  return { sent, exitCode, stderr: stderr.join("") };
}

describe("an integer flag", () => {
  test.each([
    "0x10",
    "0b11",
    "0o10",
    "1e3",
    "1_000",
    "10.0",
    "9007199254740990.6",
    "1.5",
    "",
    " ",
    " 10 ",
    "+5",
    "NaN",
    "Infinity",
    "9007199254740992",
    "9007199254740993",
    "-9007199254740992",
  ])("refuses %p before sending a request, naming the flag", async (raw) => {
    for (const command of [CONVERT, VALUATION]) {
      expect(await runAmount(command, "--amount-minor", raw)).toEqual({
        sent: [],
        exitCode: EXIT_CODES.USAGE,
        stderr: expect.stringContaining("--amount-minor"),
      });
    }
  });

  test.each(["0", "-0", "-100", "100", "9007199254740991", "-9007199254740991"])(
    "sends %s for conversion and Valuation",
    async (raw) => {
      const amountMinor = raw === "-0" ? 0 : Number(raw);
      expect(await runAmount(CONVERT, "--amount-minor", raw)).toEqual({
        sent: [
          {
            url: `https://api.sumdoor.test/v1/fx/convert?amountMinor=${amountMinor}&currency=EUR&to=GBP`,
          },
        ],
        exitCode: EXIT_CODES.OK,
        stderr: "",
      });
      expect(await runAmount(VALUATION, "--amount-minor", raw)).toEqual({
        sent: [
          {
            url: "https://api.sumdoor.test/v1/accounts/a1/valuations/2026-06-01",
            body: { value: { amountMinor, currency: "EUR" } },
          },
        ],
        exitCode: EXIT_CODES.OK,
        stderr: "",
      });
    },
  );

  test("normalises -0 to 0 before serialisation", () => {
    expect(Object.is(parseIntegerFlag("amount-minor")("-0"), 0)).toBe(true);
  });

  test.each([CONVERT, VALUATION])("%s accepts a negative amount after =", async (...command) => {
    expect(await runAmount(command, "--amount-minor=-100")).toEqual(
      await runAmount(command, "--amount-minor", "-100"),
    );
  });

  test.each(["100", "0"])("refuses a repeated amount after %s", async (first) => {
    for (const command of [CONVERT, VALUATION]) {
      expect(await runAmount(command, "--amount-minor", first, "--amount-minor", "1")).toEqual({
        sent: [],
        exitCode: EXIT_CODES.USAGE,
        stderr: expect.stringContaining("Give --amount-minor only once"),
      });
    }
  });
});

describe("an integer flag with a Commander default", () => {
  function countCommand() {
    const command = new Command();
    return command.addOption(integerOption(command, "--count <n>", "Row count").default(10));
  }

  function count(...args: string[]) {
    return countCommand().parse(args, { from: "user" }).getOptionValue("count");
  }

  test("the default does not count as an occurrence", () => {
    expect(count()).toBe(10);
    expect(count("--count", "20")).toBe(20);
  });

  test.each(["parse", "parseAsync"] as const)("%s counts flags per invocation", async (method) => {
    const command = countCommand();
    const read = async (...args: string[]) => {
      await command[method](args, { from: "user" });
      return command.getOptionValue("count");
    };
    expect(await read("--count", "20")).toBe(20);
    expect(await read("--count", "30")).toBe(30);
    expect(await read()).toBe(10);
    await expect(read("--count", "20", "--count", "30")).rejects.toThrow("Give --count only once");
    expect(await read("--count", "10")).toBe(10);
  });

  test.each([
    ["20", "30"],
    ["0", "1"],
    ["10", "20"],
  ])("refuses %s followed by %s", (first, second) => {
    expect(() => count("--count", first, "--count", second)).toThrow("Give --count only once");
  });
});
