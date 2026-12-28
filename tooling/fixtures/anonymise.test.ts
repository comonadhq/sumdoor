import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { anonymiseCsv, type AnonymiseOptions } from "./anonymise";

const key = "only-for-the-synthetic-statement";
const options = { key, slug: "sample" };
const token = /p_(\d+)_[0-9a-f]{12}/g;
const shape = (text: string) => text.replaceAll(token, "<$1>");
const privateValues = [
  "Alex Example",
  "alex@example.invalid",
  "GB82WEST12345698765432",
  "4111111111111111",
  "27 Example Road",
  "tx_secret",
  "private-note",
  "+447700900123",
  "https://example.invalid/receipt",
  "🌱",
  "personal-split",
  "Unlisted Shop",
  "Secret",
  "private-account",
  key,
];

function expectPrivate(text: string) {
  for (const value of privateValues) expect(text).not.toContain(value);
}

function copy(csv: string, overrides: Partial<AnonymiseOptions> = {}) {
  const result = anonymiseCsv(Buffer.from(csv), { ...options, ...overrides });
  const text = Buffer.from(result.bytes).toString();
  expectPrivate(text);
  expectPrivate(JSON.stringify(result.summary));
  return { text, summary: result.summary };
}

const monzoHeader =
  "Transaction ID,Date,Time,Type,Name,Emoji,Category,Amount,Currency,Local amount,Local currency,Notes and #tags,Address,Receipt,Description,Category split,Money Out,Money In";
const monzo = [
  "Alex Example,private-account 4111111111111111",
  "",
  monzoHeader,
  'tx_secret,01/12/2026,08:30:11,Card payment,Unlisted Shop,🌱,Shopping,"-12.50",GBP,-14.20,EUR,private-note,"27 Example Road, City",https://example.invalid/receipt,"Secret ""Shop""\r\nalex@example.invalid",personal-split,-12.50,',
  'tx_secret2,02/12/2026,09:31:00,Active card check,Unlisted Shop,,General,0.00,GBP,0.00,GBP,"",,,4111111111111111,,0.00,',
  "tx_secret3,03/12/2026,11:30:00,Faster payment,Alex Example,,Income,100.00,GBP,100.00,GBP,+447700900123,,,GB82WEST12345698765432,,,100.00",
  "",
].join("\r\n");
const monzoExpected = [
  "redacted",
  "",
  monzoHeader,
  '<1>,01/12/2026,08:30:11,Card payment,<5>,<6>,Shopping,"-12.50",GBP,-14.20,EUR,<12>,"<13>",<14>,"<15>\r\n<15>",<16>,-12.50,',
  '<1>,02/12/2026,09:31:00,Active card check,<5>,,General,0.00,GBP,0.00,GBP,"",,,<15>,,0.00,',
  "<1>,03/12/2026,11:30:00,Faster payment,<5>,,Income,100.00,GBP,100.00,GBP,<12>,,,<15>,,,100.00",
  "",
].join("\r\n");

describe("B11 T10 fixture copies", () => {
  test("[control:T10-PRIVACY] equal values group by column and key, regardless of quoting", () => {
    const input = 'Name,Note\nAlex Example,Alex Example\n"Alex Example",Secret\n';
    const { text } = copy(input);
    const tokens = text.match(token) ?? [];
    expect(tokens).toHaveLength(4);
    expect(tokens[0]).toBe(tokens[2]);
    expect(new Set(tokens).size).toBe(3);
    expect(shape(text)).toBe('Name,Note\n<1>,<2>\n"<1>",<2>\n');
    expect(copy(input, { key: Buffer.from(key) }).text).toBe(text);
    expect(copy(input, { key: "another-key" }).text.match(token)?.[0]).not.toBe(tokens[0]);
  });

  test("[control:T10-MONZO] keeps all ten columns and the active card check in an 18-column export", () => {
    const { text, summary } = copy(monzo, { profile: "monzo", slug: "monzo" });
    expect(shape(text)).toBe(monzoExpected);
    expect(summary).toEqual({
      slug: "monzo",
      rows: 3,
      columns: 18,
      headerLine: 3,
      delimiter: "comma",
      encoding: "utf-8",
      lineEnding: "crlf",
      hasBom: false,
      keptColumnsCount: 10,
      pseudonymisedColumnsCount: 8,
      keptCells: 27,
      pseudonymisedCells: 15,
      emptyCells: 12,
      multilinePseudonymisedCells: 1,
      currenciesCount: 2,
      unknownCurrencyRowsCount: 0,
    });
  });

  test.each([
    {
      profile: "starling",
      safe: "Date,Amount (GBP),Balance (GBP),Spending Category",
      values: "2026-01-01,-1,2,Food",
      hidden: "Counter Party,Reference",
    },
    {
      profile: "barclays",
      safe: "Date,Amount,Subcategory",
      values: "01/12/2026,-3,Card",
      hidden: "Account,Memo",
    },
    {
      profile: "amex-uk",
      safe: "Date,Amount,Foreign Spend Amount,Commission",
      values: "01/12/2026,4.00,5.00,0.00",
      hidden: "Card Member,Account #",
    },
    {
      profile: "revolut",
      safe: "Type,Started Date,Completed Date,Amount,Fee,Currency,State,Balance",
      values: "CARD,2026-01-01,2026-01-02,-1,0,EUR,COMPLETED,4",
      hidden: "Description,Product",
    },
    {
      profile: "wise",
      safe: "Date,Amount,Currency,Running Balance,Total fees,Transaction Type",
      values: "01-12-2026,3,USD,7,0,CREDIT",
      hidden: "TransferWise ID,Payee Account Number",
    },
  ] as const)(
    "$profile keeps fixed fields and hides identifiers and free text",
    ({ profile, safe, values, hidden }) => {
      const header = safe + "," + hidden;
      const { text, summary } = copy(
        `private-account\n${header}\n${values},Alex Example,4111111111111111`,
        { profile },
      );
      expect(text).toStartWith(`redacted\n${header}\n${values},p_`);
      expect(text.match(token)).toHaveLength(2);
      expect(summary.pseudonymisedCells).toBe(2);
    },
  );

  test("an explicit keep list replaces defaults and the currency report counts each affected row once", () => {
    const { text, summary } = copy(
      "Date,Amount,Currency,Local currency\n1,2, eur ,EUR\n2,3,BGN,HRK\n3,4,BGN,\n4,5,USD,?\n",
      { profile: "monzo", keep: ["Amount"] },
    );
    expect(shape(text)).toBe(
      "Date,Amount,Currency,Local currency\n<1>,2,<3>,<4>\n<1>,3,<3>,<4>\n<1>,4,<3>,\n<1>,5,<3>,<4>\n",
    );
    expect(summary).toMatchObject({
      currenciesCount: 4,
      unknownCurrencyRowsCount: 2,
      keptColumnsCount: 1,
    });
  });

  test("[control:T10-FORMAT] preserves escaped quotes, blank rows, empty fields and each embedded line break", () => {
    const header = '"A ""quoted"" header","Fixed, value",Note,Other';
    const { text, summary } = copy(
      `\n${header}\n"Secret","a ""b"", c","\r\nAlex Example\nSecret\r",\n\n,"",  ,"  "`,
      { keep: ["Fixed, value"] },
    );
    expect(shape(text)).toBe(
      `\n${header}\n"<1>","a ""b"", c","<3>\r\n<3>\n<3>\r<3>",\n\n,"",  ,"  "`,
    );
    expect(summary).toMatchObject({
      rows: 2,
      headerLine: 2,
      lineEnding: "lf",
      keptCells: 1,
      emptyCells: 5,
      multilinePseudonymisedCells: 1,
    });
  });

  test.each([
    { delimiter: "semicolon", mark: ";" },
    { delimiter: "tab", mark: "\t" },
    { delimiter: "pipe", mark: "|" },
    { delimiter: "comma", mark: "," },
  ] as const)("detects $delimiter outside quoted cells", ({ delimiter, mark }) => {
    const header = `"A,,,;;;|||\t\t"${mark}Figure`;
    const csv = `${header}\r\n"Secret${mark}Alex Example"${mark}"1,234.00"\r\n`;
    const { text, summary } = copy(csv, { keep: ["Figure"] });
    expect(shape(text)).toBe(`${header}\r\n"<1>"${mark}"1,234.00"\r\n`);
    expect(summary.delimiter).toBe(delimiter);
    expect(copy(csv, { keep: ["Figure"], delimiter }).text).toBe(text);
  });

  test.each(["utf-8", "utf-16le", "utf-16be"] as const)(
    "preserves %s BOM, Unicode and CRLF bytes",
    (encoding) => {
      function encode(text: string) {
        const bytes = Buffer.from("\ufeff" + text, encoding === "utf-8" ? "utf8" : "utf16le");
        return encoding === "utf-16be" ? bytes.swap16() : bytes;
      }
      const input = encode('名;Montant\r\n"Alex Example";"−1 234,56"\r\n');
      const result = anonymiseCsv(input, { ...options, keep: ["Montant"] });
      const text = new TextDecoder(encoding).decode(result.bytes);
      expectPrivate(text);
      expect(shape(text)).toBe('名;Montant\r\n"<1>";"−1 234,56"\r\n');
      expect(Buffer.from(result.bytes)).toEqual(encode(text));
      expect(result.summary).toMatchObject({
        encoding,
        hasBom: true,
        delimiter: "semicolon",
        lineEnding: "crlf",
      });
    },
  );

  test("invalid UTF-8 falls back to Windows-1252 and preserves the euro and smart quote bytes", () => {
    const input = Buffer.from("Name|Coût\nAlex Example|\x80 1\x92234\n", "latin1");
    const result = anonymiseCsv(input, { ...options, keep: ["Coût"] });
    expect(shape(Buffer.from(result.bytes).toString("latin1"))).toBe(
      "Name|Coût\n<1>|\x80 1\x92234\n",
    );
    expect(result.summary).toMatchObject({ encoding: "windows-1252", hasBom: false });
  });

  test("preserves the Windows-1252 bytes for the pound sign and en dash", () => {
    const input = Buffer.from("Amount,Note\n\xa31\x96\xa32,Secret\n", "latin1");
    const result = anonymiseCsv(input, { ...options, keep: ["Amount"] });
    expect(result.summary.encoding).toBe("windows-1252");
    expect(shape(Buffer.from(result.bytes).toString("latin1"))).toBe(
      "Amount,Note\n\xa31\x96\xa32,<2>\n",
    );
  });

  test("masks values under a blank final header and preserves empty cells", () => {
    const { text, summary } = copy("Date,Amount,\n1,2,Secret\n3,4,\n", { profile: "monzo" });
    expect(shape(text)).toBe("Date,Amount,\n1,2,<3>\n3,4,\n");
    expect(summary).toMatchObject({ columns: 3, pseudonymisedCells: 1, emptyCells: 1 });
  });

  test("preserves CR-only records and embedded carriage returns", () => {
    const { text, summary } = copy('Date,Note\r1,"Secret\rSecret"\r2,Secret\r', { keep: ["Date"] });
    expect(shape(text)).toBe('Date,Note\r1,"<2>\r<2>"\r2,<2>\r');
    expect(summary).toMatchObject({ rows: 2, lineEnding: "cr" });
  });

  test("a second possible header requires an explicit choice and redacts the first", () => {
    const input = "Date,Amount,Alex Example\nDate,Amount,Note\n01/12/2026,2,Secret";
    expect(() => anonymiseCsv(Buffer.from(input), { ...options, profile: "monzo" })).toThrow(
      "Ambiguous header",
    );
    const { text } = copy(input, { profile: "monzo", headerLine: 2 });
    expect(shape(text)).toBe("redacted\nDate,Amount,Note\n01/12/2026,2,<3>");
  });

  test("refuses ambiguous or malformed files before returning any copy", () => {
    for (const input of [
      "",
      "\n",
      "A,A \nSecret,2",
      "A,B\n1",
      "A,B\n1,2,3",
      'A,B\n"Secret,2',
      'A,B\na"b,c',
      'A,B\n"a"b,c',
      "A,B;C\n1,2;3",
    ]) {
      expect(() => anonymiseCsv(Buffer.from(input), options)).toThrow();
    }
    const input = Buffer.from("Date,Note\n1,Secret");
    expect(() => anonymiseCsv(input, { ...options, profile: "monzo" })).toThrow("Header not found");
    expect(() => anonymiseCsv(input, { ...options, keep: ["date"] })).toThrow("Unknown column");
    expect(() => anonymiseCsv(input, { ...options, currencyCol: "missing" })).toThrow(
      "Unknown column",
    );
    expect(() => anonymiseCsv(input, { ...options, headerLine: 0 })).toThrow();
    expect(() => anonymiseCsv(Uint8Array.of(0xff, 0xfe, 0x41), options)).toThrow();
  });
});

describe("counts-only CLI", () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  function files(contents: string) {
    const dir = mkdtempSync(join(tmpdir(), "private-account-"));
    folders.push(dir);
    const input = join(dir, "private-source.csv");
    const output = join(dir, "copies", "sample.csv");
    writeFileSync(input, contents);
    return { input, output, dir };
  }

  function run(input: string, output: string, args: string[], env: Record<string, string> = {}) {
    const result = Bun.spawnSync({
      cmd: [
        process.execPath,
        "--no-env-file",
        join(import.meta.dir, "anonymise.ts"),
        "--input",
        input,
        "--output",
        output,
        "--slug",
        "sample",
        ...args,
      ],
      env,
    });
    const stdout = result.stdout.toString();
    const stderr = result.stderr.toString();
    for (const stream of [stdout, stderr]) {
      expectPrivate(stream);
      expect(stream).not.toContain(input);
      expect(stream).not.toContain(output);
    }
    return { stdout, stderr, exitCode: result.exitCode };
  }

  test("[control:T10-CLI] writes only a copy and prints exactly the summary", () => {
    const { input, output } = files(monzo);
    const result = run(input, output, ["--profile", "monzo"], { SUMDOOR_ANONYMISE_KEY: key });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const expected = copy(monzo, { profile: "monzo" });
    expect(JSON.parse(result.stdout)).toEqual(expected.summary);
    expect(readFileSync(output, "utf8")).toBe(expected.text);
    expect(readFileSync(input, "utf8")).toBe(monzo);
  });

  test("accepts explicit header, delimiter, key variable, keep and currency columns", () => {
    const source =
      'Alex Example|4111111111111111\r\n\r\nAmount|Note|CC|Local\r\n"1,50"|Secret|EUR|SLL';
    const { input, output } = files(source);
    const result = run(
      input,
      output,
      [
        "--key-env",
        "FIXTURE_KEY",
        "--keep",
        "Amount,CC",
        "--header-line",
        "3",
        "--delimiter",
        "pipe",
        "--currency-col",
        "CC",
        "--foreign-currency-col",
        "Local",
      ],
      { FIXTURE_KEY: key },
    );
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      headerLine: 3,
      keptColumnsCount: 2,
      currenciesCount: 2,
      unknownCurrencyRowsCount: 1,
    });
    expect(readFileSync(output, "utf8")).toBe(
      copy(source, { keep: ["Amount", "CC"], headerLine: 3 }).text,
    );
  });

  test("combines repeated --keep lists without adding profile defaults", () => {
    const { input, output } = files("Date,Amount,Currency,Time\n1,2,EUR,10:00\n");
    const result = run(input, output, [
      "--profile",
      "monzo",
      "--keep",
      "Date,Amount",
      "--keep",
      "Currency",
    ]);
    expect(result.exitCode).toBe(0);
    expect(shape(readFileSync(output, "utf8"))).toBe("Date,Amount,Currency,Time\n1,2,EUR,<4>\n");
  });

  test("combines --keep with repeated --keep-col names that contain literal commas", () => {
    const header = 'Date,"Amount, gross","Amount, net",Amount,Note';
    const { input, output } = files(header + "\n1,2,3,4,Secret\n");
    const result = run(input, output, [
      "--keep",
      "Date",
      "--keep-col",
      "Amount, gross",
      "--keep-col",
      "Amount, net",
    ]);
    expect(result.exitCode).toBe(0);
    expect(shape(readFileSync(output, "utf8"))).toBe(header + "\n1,2,3,<4>,<5>\n");
  });

  test.each(["0x10", "1e2", "01"])("rejects --header-line %s even when the line exists", (line) => {
    const { input, output } = files("\n".repeat(Number(line) - 1) + "Note\nSecret\n");
    const result = run(input, output, ["--header-line", line]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(existsSync(output)).toBe(false);
  });

  test("a missing key produces a fresh copy each run", () => {
    const { input, output, dir } = files("Note\nSecret\nSecret\n");
    const second = join(dir, "second.csv");
    for (const path of [output, second]) {
      expect(run(input, path, []).exitCode).toBe(0);
      const text = readFileSync(path, "utf8");
      expectPrivate(text);
      expect(shape(text)).toBe("Note\n<1>\n<1>\n");
      expect(new Set(text.match(token)).size).toBe(1);
    }
    expect(readFileSync(output, "utf8")).not.toBe(readFileSync(second, "utf8"));
  });

  test("[control:T10-FILES] refuses the source, hard links and symbolic links without changing any byte", () => {
    const { input, dir } = files(monzo);
    const link = join(dir, "link.csv");
    const hard = join(dir, "hard.csv");
    symlinkSync(input, link);
    linkSync(input, hard);
    for (const path of [input, link, hard]) {
      const result = run(input, path, ["--profile", "monzo"]);
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toBe("");
      expect(readFileSync(input, "utf8")).toBe(monzo);
    }
  });

  test("refuses a dangling output symlink without creating its target", () => {
    const { input, dir } = files(monzo);
    const target = join(dir, "missing.csv");
    const link = join(dir, "dangling.csv");
    symlinkSync(target, link);
    const result = run(input, link, ["--profile", "monzo"]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(readlinkSync(link)).toBe(target);
    expect(existsSync(target)).toBe(false);
  });

  test("refuses an existing directory as the output", () => {
    const { input, dir } = files(monzo);
    const result = run(input, dir, ["--profile", "monzo"]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(readFileSync(input, "utf8")).toBe(monzo);
  });

  test("bad input and invalid flags leave no copy or sensitive diagnostics", () => {
    const { input, output } = files('Note,Amount\n"Secret,2');
    for (const args of [
      [],
      ["--profile", "private-account"],
      ["--keep", "Secret"],
      ["--header-line", "0"],
      ["--bad", "alex@example.invalid"],
    ]) {
      const result = run(input, output, args);
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toStartWith("Cannot anonymise CSV.");
      expect(existsSync(output)).toBe(false);
    }
  });
});
