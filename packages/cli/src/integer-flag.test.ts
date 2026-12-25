import { describe, expect, spyOn, test } from "bun:test";

import { Command } from "commander";

import { createCliProgram, runCli } from "./cli";
import { parseIntegerFlag } from "./integer-flag";

function addConvert(program: Command, reached: unknown[]): void {
  program
    .command("convert")
    .requiredOption("--amount-minor <integer>", "Amount in minor units", parseIntegerFlag)
    .action(({ amountMinor }) => {
      reached.push(amountMinor);
    });
}

async function amountFrom(raw: string) {
  const reached: unknown[] = [];
  const stderr: string[] = [];
  const program = createCliProgram({ stderr: (text) => stderr.push(text), env: {} });
  addConvert(program, reached);
  const code = await program.parseAsync(["node", "sumdoor", "convert", "--amount-minor", raw]).then(
    () => null,
    (error: unknown) => (error instanceof Error && "code" in error ? error.code : error),
  );
  return { reached, code, stderr: stderr.join("") };
}

async function runConvert(raw: string) {
  const reached: unknown[] = [];
  const parseAsync = Command.prototype.parseAsync;
  const withConvert = spyOn(Command.prototype, "parseAsync").mockImplementation(function (
    this: Command,
    ...args: Parameters<typeof parseAsync>
  ) {
    addConvert(this, reached);
    return parseAsync.apply(this, args);
  });
  try {
    const exitCode: number = await runCli(["node", "sumdoor", "convert", "--amount-minor", raw], {
      stderr: () => {},
      env: {},
    });
    return { reached, exitCode };
  } finally {
    withConvert.mockRestore();
  }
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

  test.each([
    ["a refused value exits with code 2 before the command runs", "0x10", [], 2],
    ["an accepted value reaches the command and exits with code 0", "42", [42], 0],
  ])("through runCli, %s", async (_case, raw, reached, exitCode) => {
    expect(await runConvert(raw)).toEqual({ reached, exitCode });
  });
});
