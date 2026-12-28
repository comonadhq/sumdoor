import { expect, test } from "bun:test";

import {
  batchMappingSchema,
  type Columns,
  CURRENCY_REASONS,
  INVALID_ROW_CODES,
  parseImport,
  presetMappingSchema,
  readCsv,
  type Signage,
  transactionPresetSchema,
} from "./index";

const currencies = new Map([
  ["EUR", 2],
  ["JPY", 0],
  ["BHD", 3],
]);
const options = { currencies, loadDate: "2026-12-31", leftOut: new Set(["BHD"]) };
const columns = { date: "D", description: "Text", amount: "A", currency: "C" };
function parse(text: string, mapping: Columns = columns, signage?: Signage) {
  const file = readCsv(new TextEncoder().encode(text));
  if (file.kind !== "file") throw Error(file.reason);
  return parseImport(file, { ...options, signage, mapping });
}

test("explicit undefined mapping fields leave no keys in the batch", () => {
  const result = parse("D|Text|A|C\n02/03/26|Tea|1,234|eur", {
    ...columns,
    counterparty: undefined,
    balance: undefined,
    original_amount: undefined,
    original_currency: undefined,
  });
  if (result.kind !== "choice") throw Error(result.kind);
  expect(result.mapping).toStrictEqual({
    ...columns,
    header_line: 1,
    delimiter: "pipe",
    encoding: "utf-8",
  });
});

test("an undecided column requests a choice, a settled file gives a preview", () => {
  expect(parse("D|Text|A|C\n02/03/26|Tea|1,234|eur")).toMatchObject({
    kind: "choice",
    choices: ["date_format", "decimal_separator", "signage"],
  });
  expect(parse("D|Text|A|C\n02/03/26|Tea|1,234|eur\n13/03/26|Cab|-1.20|EUR")).toMatchObject({
    kind: "preview",
    choices: ["signage"],
    rows: [
      { line: 2, bookedDate: "2026-03-02", amountMinor: 123400, currency: "EUR" },
      { line: 3, bookedDate: "2026-03-13", amountMinor: -120, currency: "EUR" },
    ],
  });
});

test("a preset matches an exact set in any order and drops the two preamble lines", () => {
  const preset = transactionPresetSchema(currencies).parse({
    slug: "sample",
    target: "transactions",
    dateFormat: "dmy",
    decimalSeparator: "comma",
    signage: "outflow_positive",
    mapping: { ...columns, header: ["D", "Text", "A", "C"] },
  });
  const bytes = new TextEncoder().encode("one,one\nintro\n C ;Text; D ;A\nEUR;Taxi;02/03/26;5,75");
  const file = readCsv(bytes, [preset]);
  if (file.kind !== "file") throw Error(file.reason);
  expect(file.header_line).toBe(3);
  const result = parseImport(file, options);
  expect(result).toMatchObject({
    kind: "preview",
    choices: [],
    mapping: { preset: "sample", header_line: 3, delimiter: "semicolon", encoding: "utf-8" },
    rows: [{ line: 4, description: "Taxi", amountMinor: -575, bookedDate: "2026-03-02" }],
  });
  if (result.kind !== "preview") throw Error(result.kind);
  expect(readCsv(bytes, [preset], result.mapping)).toEqual(file);
  for (const header of ["D,Text,A,c", "D,Text,A", "D,Text,A,C,X"]) {
    const other = readCsv(new TextEncoder().encode(header), [preset]);
    expect(other.kind === "file" && other.preset === undefined).toBe(true);
  }
  expect(readCsv(new TextEncoder().encode("D,Text,A,C,C"), [preset])).toEqual({
    kind: "refused",
    reason: "duplicate_headers",
  });
});

test("caller choices settle ambiguous cells without claiming a preset", () => {
  const file = readCsv(new TextEncoder().encode("D|Text|A|C\n02/03/26|Tea|1,234|eur"));
  if (file.kind !== "file") throw Error(file.reason);
  const result = parseImport(file, {
    ...options,
    signage: "outflow_positive",
    mapping: { ...columns, date_format: "mdy", decimal_separator: "point" },
  });
  expect(result).toMatchObject({
    kind: "preview",
    choices: [],
    rows: [{ bookedDate: "2026-02-03", amountMinor: -123400 }],
  });
});

test("[control:B11-ORIGINAL] the original amount can set the decimal mark for integer amounts", () => {
  const result = parse(
    "D|Text|A|C|Value|Code\n2026-01-01|Tea|-2000|JPY|-12,50|EUR",
    { ...columns, original_amount: "Value", original_currency: "Code" },
    "outflow_negative",
  );
  expect(result).toMatchObject({
    kind: "preview",
    choices: [],
    mapping: { decimal_separator: "comma" },
    rows: [{ amountMinor: -2000, originalAmountMinor: -1250, originalCurrency: "EUR" }],
  });
});

test("[control:B11-BALANCE] the balance can distinguish grouping from a decimal mark", () => {
  const result = parse(
    "D|Text|A|C|B\n2026-01-01|Rent|1,234|EUR|5,000.00",
    { ...columns, balance: "B" },
    "outflow_negative",
  );
  expect(result).toMatchObject({
    kind: "preview",
    choices: [],
    mapping: { decimal_separator: "point" },
    rows: [{ amountMinor: 123400 }],
  });
});

test("balance movements determine sign and order independently per currency, or leave a choice", () => {
  const header = "D,Text,A,C,B\n";
  const rows = [
    "2026-01-01,A,9,EUR,100",
    "2026-01-01,C,3,JPY,5",
    "2026-01-02,B,3,EUR,97",
    "2026-01-03,D,-6,JPY,11",
  ];
  const mapped = { ...columns, balance: "B" };
  for (const order of ["ascending", "descending"]) {
    const result = parse(header + rows.join("\n"), mapped);
    expect(result).toMatchObject({
      kind: "preview",
      choices: [],
      signage: "outflow_positive",
      rowOrder: order,
    });
    if (result.kind !== "preview") throw Error(result.kind);
    expect(result.rows.some((row) => "balance" in row)).toBe(false);
    rows.reverse();
  }
  expect(parse(header + rows.slice(0, 2).join("\n"), mapped)).toMatchObject({
    choices: ["signage"],
  });
  expect(parse(header + rows.join("\n").replace(",97", ",88"), mapped)).toMatchObject({
    choices: ["signage"],
  });
});

test("[control:B11-ROWS] skips precede currency reasons, then dates, then figures in code order", () => {
  const result = parse(
    [
      "D|Text|Out|In|C|Fee|State",
      "||||||",
      "bad|ignored|?|?|?|?|PENDING",
      "bad|a|?|?||?|DONE",
      "bad|b|?|?|ſEK|?|DONE",
      "bad|c|?|?|BEF|?|DONE",
      "bad|d|?|?|BHD|?|DONE",
      "|e|?|?|EUR||DONE",
      "31/02/26|f|?|?|EUR||DONE",
      "31/12/99|g|?|?|EUR||DONE",
      "01/01/27|h|||EUR|?|DONE",
      "01/01/27|i|2.123||EUR|?|DONE",
      "01/01/27|j|2.123|90071992547409.92|EUR||DONE",
      "01/01/27|k|90071992547409.92|1|EUR||DONE",
      "01/01/27|l|-1|1|EUR||DONE",
      "01/01/27|m|-10|0| eur |-0.50|DONE",
      "01/01/27|n||-5|EUR||DONE",
      "01/01/27|o|0|3|EUR||DONE",
      "01/01/27|p|0||EUR||DONE",
      "01/01/27|q|-90071992547409.91||EUR|0.01|DONE",
    ].join("\n"),
    {
      date: "D",
      description: "Text",
      amount_out: "Out",
      amount_in: "In",
      currency: "C",
      fee: "Fee",
      state: "State",
      state_completed: ["DONE"],
    },
    "outflow_negative",
  );
  if (result.kind !== "preview") throw Error(result.kind);
  expect(result.skipped).toEqual([2, 3]);
  expect(result.omitted).toEqual(CURRENCY_REASONS.map((reason, i) => ({ line: i + 4, reason })));
  expect(result.invalid).toEqual([
    ...INVALID_ROW_CODES.map((reason, i) => ({ line: i + 8, reason })),
    { line: 20, reason: "amount_out_of_range" },
  ]);
  expect(result.rows.map((row) => row.amountMinor)).toEqual([-1050, -500, 300, 0]);
  expect(
    parse(
      "D|Text|O|I|C\n2026-01-01|x|3||EUR\n2026-01-01|y||-2|EUR",
      { date: "D", description: "Text", amount_out: "O", amount_in: "I", currency: "C" },
      "outflow_positive",
    ),
  ).toMatchObject({ rows: [{ amountMinor: -300 }, { amountMinor: -200 }] });
});

test("foreign figures follow the net amount, and unreadable or unknown originals leave valid rows alone", async () => {
  const text = await Bun.file(import.meta.dir + "/../goldens/withdrawn.csv").text();
  const result = parse(
    text,
    { ...columns, original_amount: "Value", original_currency: "Code" },
    "outflow_negative",
  );
  if (result.kind !== "preview") throw Error(result.kind);
  expect(result.rows).toEqual(
    await Bun.file(import.meta.dir + "/../goldens/withdrawn.rows.json").json(),
  );
  expect(result.invalid).toEqual([]);
  expect(result.omitted).toEqual([]);
});

test("closed preset and batch schemas check the header, the currency and all paired keys", () => {
  const header = ["D", "Text", "A", "C", "O", "I"];
  const preset = presetMappingSchema(currencies);
  const batch = batchMappingSchema(header, currencies);
  const metadata = { header_line: 1, encoding: "utf-8", delimiter: "comma" };
  for (const invalid of [
    { extra: true },
    { amount_in: "I" },
    { amount: undefined },
    { amount: undefined, amount_out: "O" },
    { currency_code: "EUR" },
    { currency: undefined },
    { currency: undefined, currency_code: "BEF" },
    { date: "d" },
    { description: "" },
    { original_amount: "A" },
    { original_currency: "C" },
    { state: "C" },
    { state_completed: ["ok"] },
    { state: "C", state_completed: [] },
  ]) {
    expect(preset.safeParse({ ...columns, header, ...invalid }).success).toBe(false);
    expect(batch.safeParse({ ...columns, ...metadata, ...invalid }).success).toBe(false);
  }
  expect(preset.safeParse({ ...columns, header: [...header, " D "] }).success).toBe(false);
  expect(batch.safeParse({ ...columns, header, ...metadata }).success).toBe(false);
  expect(batch.safeParse({ ...columns, ...metadata, header_line: 0 }).success).toBe(false);
  expect(batch.safeParse({ ...columns, ...metadata }).success).toBe(true);
  expect(
    transactionPresetSchema(currencies).safeParse({
      target: "trades",
      slug: "trades",
      mapping: { ...columns, header },
      dateFormat: "dmy",
      decimalSeparator: "point",
      signage: "outflow_negative",
    }).success,
  ).toBe(false);
});

test("an unsettled batch omits its pending choices and preset from the JSON object", () => {
  const result = parse("D|Text|A|C\n02/03/26|Tea|1,234|EUR");
  if (result.kind !== "choice") throw Error(result.kind);
  expect(Object.keys(result.mapping).sort()).toEqual(
    ["date", "description", "amount", "currency", "delimiter", "header_line", "encoding"].sort(),
  );
});

test("[control:B11-COUNTERPARTY] blank names become null and other names keep their spacing", () => {
  const result = parse(
    [
      "D,Text,A,C,Name",
      "2026-01-01,Tea,-1,EUR,",
      "2026-01-02,Tea,-2,EUR,   ",
      "2026-01-03,Tea,-3,EUR,  Corner Cafe  ",
    ].join("\n"),
    { ...columns, counterparty: "Name" },
  );
  if (result.kind !== "preview") throw Error(result.kind);
  expect(result.rows.map((row) => row.counterparty)).toEqual([null, null, "  Corner Cafe  "]);
});

test("a valid row keeps an empty description while an unmapped note alone is skipped", () => {
  const result = parse(
    "D,Text,A,C,Note\n,,,,memo\n2026-01-02,,1,EUR,",
    columns,
    "outflow_negative",
  );
  expect(result).toMatchObject({
    kind: "preview",
    skipped: [2],
    rows: [{ description: "", amountMinor: 100 }],
  });
});
