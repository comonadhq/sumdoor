import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runCli } from "./cli";
import { writeCliConfig } from "./config";
import { EXIT_CODES } from "./errors";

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

async function runAmount(command: readonly string[], ...amounts: string[]) {
  const flags = amounts.flatMap((raw) => ["--amount-minor", raw]);
  const sent: string[] = [];
  const stderr: string[] = [];
  const exitCode = await runCli(["node", "sumdoor", ...command, ...flags], {
    env: { SUMDOOR_CONFIG_PATH: configPath },
    stdout: () => {},
    stderr: (text) => stderr.push(text),
    fetch: async (url) => {
      sent.push(String(url));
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
      expect(await runAmount(command, raw)).toEqual({
        sent: [],
        exitCode: EXIT_CODES.USAGE,
        stderr: expect.stringContaining("--amount-minor"),
      });
    }
  });

  test.each(["0", "-100", "100", "9007199254740991", "-9007199254740991"])(
    "sends %s as the conversion amount",
    async (raw) => {
      expect(await runAmount(CONVERT, raw)).toEqual({
        sent: [`https://api.sumdoor.test/v1/fx/convert?amountMinor=${raw}&currency=EUR&to=GBP`],
        exitCode: EXIT_CODES.OK,
        stderr: "",
      });
    },
  );

  test.each([CONVERT, VALUATION])("%s refuses a repeated amount", async (...command) => {
    expect(await runAmount(command, "100", "200")).toEqual({
      sent: [],
      exitCode: EXIT_CODES.USAGE,
      stderr: expect.stringContaining("--amount-minor"),
    });
  });
});
