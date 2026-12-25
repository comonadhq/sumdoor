import { describe, expect, test } from "bun:test";

import { createCliProgram } from "./cli";
import { parseIntegerFlag } from "./integer-flag";

async function amountFrom(raw: string) {
  const reached: unknown[] = [];
  const stderr: string[] = [];
  const program = createCliProgram({ stderr: (text) => stderr.push(text), env: {} });
  program
    .command("convert")
    .requiredOption("--amount-minor <integer>", "Amount in minor units", parseIntegerFlag)
    .action(({ amountMinor }) => {
      reached.push(amountMinor);
    });
  const code = await program.parseAsync(["node", "sumdoor", "convert", "--amount-minor", raw]).then(
    () => null,
    (error: unknown) => (error instanceof Error && "code" in error ? error.code : error),
  );
  return { reached, code, stderr: stderr.join("") };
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
    " 10 ",
    "+5",
    "NaN",
    "Infinity",
    "9007199254740992",
    "9007199254740993",
    "-9007199254740992",
  ])("refuses %p before the command runs, naming the flag", async (raw) => {
    expect(await amountFrom(raw)).toEqual({
      reached: [],
      code: "commander.invalidArgument",
      stderr: `error: option '--amount-minor <integer>' argument '${raw}' is invalid. Give a base-10 integer from -9007199254740991 to 9007199254740991.\n`,
    });
  });

  test.each([
    ["0", 0],
    ["-1", -1],
    ["42", 42],
    ["9007199254740991", 9007199254740991],
    ["-9007199254740991", -9007199254740991],
  ])("reads %p as %p", async (raw, value) => {
    expect(await amountFrom(raw)).toEqual({ reached: [value], code: null, stderr: "" });
  });
});
