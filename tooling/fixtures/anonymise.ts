import { createHmac, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";

import { z } from "zod";

import { currencyCodesOf } from "../seed-fx-rates";

const currencies = currencyCodesOf(
  readFileSync(
    new URL(
      "../../packages/supabase/supabase/migrations/20261009100300_currencies_data.sql",
      import.meta.url,
    ),
    "utf8",
  ),
);
const delimiter = z.enum(["comma", "semicolon", "tab", "pipe"]);
type Delimiter = z.infer<typeof delimiter>;
const separators: Record<Delimiter, string> = { comma: ",", semicolon: ";", tab: "\t", pipe: "|" };
const profile = z.enum(["monzo", "starling", "barclays", "amex-uk", "revolut", "wise"]);
type Profile = z.infer<typeof profile>;

// Source: B11 Open question 9 and DS-318. Only fixed values and figures belong here.
const presets: Record<Profile, readonly string[]> = {
  monzo: [
    "Date",
    "Time",
    "Type",
    "Category",
    "Amount",
    "Currency",
    "Local amount",
    "Local currency",
    "Money Out",
    "Money In",
  ],
  starling: [
    "Date",
    "Time",
    "Type",
    "Category",
    "Spending Category",
    "Amount",
    "Balance",
    "Currency",
  ],
  barclays: [
    "Date",
    "Amount",
    "Money out",
    "Money in",
    "Paid out",
    "Paid in",
    "Balance",
    "Currency",
    "Subcategory",
    "Type",
  ],
  "amex-uk": [
    "Date",
    "Amount",
    "Foreign Spend Amount",
    "Currency",
    "Foreign Currency",
    "Commission",
    "Category",
  ],
  revolut: [
    "Type",
    "Started Date",
    "Completed Date",
    "Amount",
    "Fee",
    "Currency",
    "State",
    "Balance",
  ],
  wise: [
    "Date",
    "Amount",
    "Currency",
    "Running Balance",
    "Exchange From",
    "Exchange To",
    "Exchange Rate",
    "Total fees",
    "Transaction Type",
    "Transaction Details Type",
  ],
};

const optionsSchema = z.strictObject({
  slug: z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/),
  key: z.union([z.string().min(1), z.instanceof(Uint8Array).refine((bytes) => bytes.length > 0)]),
  profile: profile.optional(),
  keep: z.array(z.string().min(1)).readonly().optional(),
  delimiter: delimiter.optional(),
  headerLine: z.int().positive().optional(),
  currencyCol: z.string().min(1).optional(),
  foreignCurrencyCol: z.string().min(1).optional(),
});
export type AnonymiseOptions = z.infer<typeof optionsSchema>;

type Encoding = "utf-8" | "utf-16le" | "utf-16be" | "windows-1252";
interface Decoded {
  text: string;
  encoding: Encoding;
  bom: Uint8Array;
}
export interface AnonymiseResult {
  bytes: Uint8Array;
  summary: {
    slug: string;
    rows: number;
    columns: number;
    headerLine: number;
    delimiter: Delimiter;
    encoding: Encoding;
    lineEnding: "crlf" | "lf" | "cr" | "none";
    hasBom: boolean;
    keptColumnsCount: number;
    pseudonymisedColumnsCount: number;
    keptCells: number;
    pseudonymisedCells: number;
    emptyCells: number;
    multilinePseudonymisedCells: number;
    currenciesCount: number;
    unknownCurrencyRowsCount: number;
  };
}

function decode(bytes: Uint8Array): Decoded {
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : "utf-8";
  const bomLength =
    encoding !== "utf-8" ? 2 : bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  const bom = bytes.subarray(0, bomLength);
  try {
    const text = new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(
      bytes.subarray(bomLength),
    );
    return { text, encoding, bom };
  } catch {
    if (bomLength) throw new Error("Invalid file encoding");
    return { text: new TextDecoder("windows-1252").decode(bytes), encoding: "windows-1252", bom };
  }
}

function encode(text: string, { encoding, bom }: Decoded): Uint8Array {
  switch (encoding) {
    case "utf-8":
      return Buffer.concat([bom, Buffer.from(text)]);
    case "utf-16le":
    case "utf-16be": {
      const bytes = Buffer.from(text, "utf16le");
      return Buffer.concat([bom, encoding === "utf-16be" ? bytes.swap16() : bytes]);
    }
    case "windows-1252": {
      const alphabet = new TextDecoder(encoding).decode(
        Uint8Array.from({ length: 256 }, (_, i) => i),
      );
      return Uint8Array.from(text, (char) => alphabet.indexOf(char));
    }
    default: {
      const unknown: never = encoding;
      return unknown;
    }
  }
}

interface Cell {
  raw: string;
  value: string;
}
interface RecordLine {
  cells: Cell[];
  end: number;
  ending: string;
}

function recordAt(text: string, start: number, separator: string): RecordLine | undefined {
  const cells: Cell[] = [];
  let pos = start;
  while (true) {
    const from = pos;
    const quoted = text[pos] === '"';
    if (quoted) {
      do {
        pos = text.indexOf('"', pos + 1);
        if (pos < 0) return undefined;
        pos++;
      } while (text[pos] === '"');
    } else {
      while (
        pos < text.length &&
        text[pos] !== separator &&
        text[pos] !== "\r" &&
        text[pos] !== "\n"
      ) {
        if (text[pos] === '"') return undefined;
        pos++;
      }
    }
    const raw = text.slice(from, pos);
    cells.push({ raw, value: quoted ? raw.slice(1, -1).replaceAll('""', '"') : raw });
    if (text[pos] === separator) {
      pos++;
      continue;
    }
    if (pos < text.length && text[pos] !== "\r" && text[pos] !== "\n") return undefined;
    const ending = text.startsWith("\r\n", pos) ? "\r\n" : text.charAt(pos);
    return { cells, end: pos + ending.length, ending };
  }
}

function presetColumn(bank: Profile, name: string): boolean {
  return (
    presets[bank].includes(name) ||
    (bank === "starling" && /^(Amount|Balance) \([A-Z]{3}\)$/.test(name))
  );
}

function matchesProfile(bank: Profile, names: readonly string[]): boolean {
  const fixed = names.map((name) => name.trim()).filter((name) => presetColumn(bank, name));
  return (
    fixed.some((name) => name.endsWith("Date")) &&
    fixed.some((name) => /^(Amount|Money |Paid )/.test(name))
  );
}

function headerAt(text: string, start: number, options: AnonymiseOptions) {
  const choices = options.delimiter ? [options.delimiter] : delimiter.options;
  const candidates = choices
    .flatMap((name) => {
      const row = recordAt(text, start, separators[name]);
      if (!row) return [];
      const names = row.cells.map(({ value }) => value);
      if (options.profile && !options.headerLine && names.some((value) => /[\r\n]/.test(value)))
        return [];
      if (options.profile && !matchesProfile(options.profile, names)) return [];
      return [{ row, names, delimiter: name }];
    })
    .sort((a, b) => b.names.length - a.names.length);
  const best = candidates[0];
  if (!best) return undefined;
  if (best.names.length > 1 && best.names.length === candidates[1]?.names.length) {
    throw new Error("Ambiguous delimiter");
  }
  if (new Set(best.names.map((value) => value.trim())).size !== best.names.length) {
    throw new Error("Duplicate headers");
  }
  return best;
}

function findHeader(text: string, options: AnonymiseOptions) {
  const preamble: string[] = [];
  let headerLine = 0;
  for (const line of text.matchAll(/([^\r\n]*)(\r\n|\r|\n|$)/g)) {
    if (!line[0]) break;
    headerLine++;
    const body = line[1] ?? "";
    const selected = body.trim() && (!options.headerLine || options.headerLine === headerLine);
    if (selected) {
      const header = headerAt(text, line.index, options);
      if (header) {
        return {
          ...header,
          headerLine,
          prefix: preamble.join("") + text.slice(line.index, header.row.end),
        };
      }
      if (!options.profile || options.headerLine) break;
    }
    preamble.push(body.trim() ? "redacted" : body, line[2] ?? "");
  }
  throw new Error("Header not found");
}

function columnRules(names: readonly string[], options: AnonymiseOptions) {
  const { profile: bank, keep, currencyCol, foreignCurrencyCol } = options;
  const kept = new Set(keep ?? names.filter((name) => bank && presetColumn(bank, name.trim())));
  const currencyNames = new Set(
    [currencyCol, foreignCurrencyCol].filter((name) => name !== undefined),
  );
  for (const column of [...kept, ...currencyNames]) {
    if (!names.includes(column)) throw new Error("Unknown column");
  }
  if (bank) {
    for (const name of names) {
      const trimmed = name.trim();
      if (!presetColumn(bank, trimmed)) continue;
      if (!currencyCol && trimmed === "Currency") currencyNames.add(name);
      if (
        !foreignCurrencyCol &&
        ["Local currency", "Foreign Currency", "Exchange From", "Exchange To"].includes(trimmed)
      ) {
        currencyNames.add(name);
      }
    }
  }
  return { kept, currencyNames };
}

function pseudonym(cell: Cell, column: number, key: AnonymiseOptions["key"], separator: string) {
  const digest = createHmac("sha256", key)
    .update(String(column))
    .update("\0")
    .update(cell.value)
    .digest("hex");
  const token = `p_${column}_${digest.slice(0, 12)}`;
  const breaks = cell.value.match(/\r\n|\r|\n/g) ?? [];
  const value = token + breaks.map((ending) => ending + token).join("");
  return cell.raw.startsWith('"') || value.includes(separator) || /["\r\n]/.test(value)
    ? `"${value.replaceAll('"', '""')}"`
    : value;
}

export function anonymiseCsv(inputBytes: Uint8Array, options: AnonymiseOptions): AnonymiseResult {
  const parsed = optionsSchema.parse(options);
  const decoded = decode(inputBytes);
  const { text, encoding, bom } = decoded;
  const { row, names, delimiter, headerLine, prefix } = findHeader(text, parsed);
  const separator = separators[delimiter];
  const { kept, currencyNames } = columnRules(names, parsed);
  const summary: AnonymiseResult["summary"] = {
    slug: parsed.slug,
    rows: 0,
    columns: names.length,
    headerLine,
    delimiter,
    encoding,
    lineEnding:
      row.ending === "\r\n"
        ? "crlf"
        : row.ending === "\n"
          ? "lf"
          : row.ending === "\r"
            ? "cr"
            : "none",
    hasBom: bom.length > 0,
    keptColumnsCount: kept.size,
    pseudonymisedColumnsCount: names.length - kept.size,
    keptCells: 0,
    pseudonymisedCells: 0,
    emptyCells: 0,
    multilinePseudonymisedCells: 0,
    currenciesCount: 0,
    unknownCurrencyRowsCount: 0,
  };
  const codes = new Set<string>();
  const output = [prefix];
  let pos = row.end;
  while (pos < text.length) {
    const record = recordAt(text, pos, separator);
    if (!record) throw new Error("Invalid CSV");
    pos = record.end;
    if (record.cells.length === 1 && record.cells[0]?.raw === "" && names.length > 1) {
      output.push(record.ending);
      continue;
    }
    if (record.cells.length !== names.length) throw new Error("Unexpected column count");
    if (
      parsed.profile &&
      !parsed.headerLine &&
      matchesProfile(
        parsed.profile,
        record.cells.map(({ value }) => value),
      )
    ) {
      throw new Error("Ambiguous header");
    }
    let unknown = false;
    const cells = record.cells.map((cell, index) => {
      const column = names[index];
      if (column === undefined) throw new Error("Missing header");
      const value = cell.value.trim();
      if (!value) {
        summary.emptyCells++;
        return cell.raw;
      }
      if (currencyNames.has(column) && /^[a-zA-Z]{3}$/.test(value)) {
        const code = value.toUpperCase();
        codes.add(code);
        if (!currencies.has(code)) unknown = true;
      }
      if (kept.has(column)) {
        summary.keptCells++;
        return cell.raw;
      }
      summary.pseudonymisedCells++;
      if (/[\r\n]/.test(cell.value)) summary.multilinePseudonymisedCells++;
      return pseudonym(cell, index + 1, parsed.key, separator);
    });
    summary.rows++;
    if (unknown) summary.unknownCurrencyRowsCount++;
    output.push(cells.join(separator), record.ending);
  }
  summary.currenciesCount = codes.size;
  return { bytes: encode(output.join(""), decoded), summary };
}

function main() {
  const { values } = parseArgs({
    options: {
      input: { type: "string" },
      output: { type: "string" },
      slug: { type: "string" },
      keep: { type: "string", multiple: true },
      "keep-col": { type: "string", multiple: true },
      profile: { type: "string" },
      delimiter: { type: "string" },
      "header-line": { type: "string" },
      "key-env": { type: "string", default: "SUMDOOR_ANONYMISE_KEY" },
      "currency-col": { type: "string" },
      "foreign-currency-col": { type: "string" },
    },
  });
  if (!values.input || !values.output) throw new Error("Missing file");
  const keep = [
    ...(values.keep ?? []).flatMap((list) => list.split(",")),
    ...(values["keep-col"] ?? []),
  ];
  const headerLine = values["header-line"];
  if (headerLine !== undefined && !/^[1-9]\d*$/.test(headerLine)) {
    throw new Error("Invalid header line");
  }
  const options = optionsSchema.parse({
    slug: values.slug,
    keep: keep.length ? keep : undefined,
    profile: values.profile,
    delimiter: values.delimiter,
    headerLine: headerLine === undefined ? undefined : Number(headerLine),
    currencyCol: values["currency-col"],
    foreignCurrencyCol: values["foreign-currency-col"],
    key: process.env[values["key-env"]] || randomBytes(32),
  });
  const result = anonymiseCsv(readFileSync(values.input), options);
  mkdirSync(dirname(values.output), { recursive: true });
  writeFileSync(values.output, result.bytes, { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify(result.summary));
}

if (import.meta.main) {
  try {
    main();
  } catch {
    console.error("Cannot anonymise CSV. Check the options, file format and unused output path.");
    process.exitCode = 1;
  }
}
