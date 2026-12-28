import { amount, figure, type Figures, inferDecimal } from "./amount";
import type { CsvFile, CsvRecord } from "./csv";
import { calendarDate, inferDateFormat, tomorrow } from "./date";
import {
  type BatchMapping,
  batchMappingSchema,
  columnKeys,
  type Columns,
  type Currencies,
  type DateFormat,
  type DecimalSeparator,
  type Signage,
  signages,
} from "./mapping";

export const INVALID_ROW_CODES = [
  "date_missing",
  "date_unreadable",
  "date_after_load",
  "amount_missing",
  "amount_unreadable",
  "amount_excess_precision",
  "amount_out_of_range",
  "amount_ambiguous",
] as const;
export const CURRENCY_REASONS = [
  "currency_missing",
  "currency_unreadable",
  "currency_unknown",
  "currency_left_out",
] as const;
type InvalidCode = (typeof INVALID_ROW_CODES)[number];
type CurrencyReason = (typeof CURRENCY_REASONS)[number];
type Choice = "date_format" | "decimal_separator" | "signage";
type RowOrder = "ascending" | "descending";
type Foreign =
  | { originalAmountMinor: number; originalCurrency: string }
  | { originalAmountMinor?: undefined; originalCurrency?: undefined };
export type ImportRow = Foreign & {
  line: number;
  bookedDate: string;
  description: string;
  counterparty: string | null;
  amountMinor: number;
  currency: string;
};
interface Options {
  currencies: Currencies;
  loadDate: string;
  leftOut?: ReadonlySet<string>;
  mapping?: Columns & Pick<BatchMapping, "date_format" | "decimal_separator">;
  signage?: Signage;
}
interface Candidate extends Figures {
  line: number;
  currency: string;
  exponent: number;
  date: string;
  description: string;
  counterparty: string | null;
  balance: string;
  originalCurrency: string;
  originalAmount: string;
}

function classify(
  record: CsvRecord,
  indices: Map<string, number>,
  mapping: Columns,
  options: Options,
): Candidate | CurrencyReason | "skipped" {
  const cell = (key: string | undefined) =>
    key ? (record.cells[indices.get(key) ?? -1] ?? "") : "";
  if (mapping.state_completed && !mapping.state_completed.includes(cell(mapping.state)))
    return "skipped";
  if (columnKeys.every((key) => !cell(mapping[key]).trim())) return "skipped";
  const code = mapping.currency_code ?? cell(mapping.currency).trim();
  if (!code) return "currency_missing";
  if (!/^[a-zA-Z]{3}$/.test(code)) return "currency_unreadable";
  const currency = code.toUpperCase();
  const exponent = options.currencies.get(currency);
  if (exponent === undefined) return "currency_unknown";
  if (options.leftOut?.has(currency)) return "currency_left_out";
  const rawCounterparty = cell(mapping.counterparty);
  return {
    line: record.line,
    currency,
    exponent,
    date: cell(mapping.date).trim(),
    description: cell(mapping.description),
    counterparty: rawCounterparty.trim() ? rawCounterparty : null,
    out: cell(mapping.amount ?? mapping.amount_out),
    incoming: cell(mapping.amount_in),
    fee: cell(mapping.fee),
    balance: cell(mapping.balance),
    originalAmount: cell(mapping.original_amount),
    originalCurrency: cell(mapping.original_currency).trim(),
  };
}

function foreign(
  row: Candidate,
  mark: DecimalSeparator,
  currencies: Currencies,
  net: number,
): Foreign {
  if (!/^[a-zA-Z]{3}$/.test(row.originalCurrency)) return {};
  const originalCurrency = row.originalCurrency.toUpperCase();
  const exponent = currencies.get(originalCurrency);
  if (originalCurrency === row.currency || exponent === undefined) return {};
  const value = figure(row.originalAmount, mark, exponent);
  if (typeof value !== "number") return {};
  return {
    originalCurrency,
    originalAmountMinor: net < 0 && value !== 0 ? -Math.abs(value) : Math.abs(value),
  };
}

function inferBalance(rows: Candidate[], mark: DecimalSeparator, known?: Signage) {
  const orders: RowOrder[] = ["ascending", "descending"];
  let matches = signages
    .filter((sign) => !known || sign === known)
    .flatMap((sign) => orders.map((order) => ({ sign, order })));
  const previous = new Map<string, { row: Candidate; balance: number }>();
  for (const row of rows) {
    const balance = figure(row.balance, mark, row.exponent);
    const prior = previous.get(row.currency);
    if (typeof balance !== "number") {
      previous.delete(row.currency);
      continue;
    }
    if (prior) {
      matches = matches.filter((candidate) => {
        const forward = candidate.order === "ascending";
        const delta = forward ? balance - prior.balance : prior.balance - balance;
        const movement = amount(forward ? row : prior.row, mark, row.exponent, candidate.sign);
        return movement === delta;
      });
    }
    previous.set(row.currency, { row, balance });
  }
  const first = matches[0];
  return {
    signage: matches.every((m) => m.sign === first?.sign) ? first?.sign : undefined,
    order: matches.every((m) => m.order === first?.order) ? first?.order : undefined,
  };
}

function judge(
  row: Candidate,
  order: DateFormat,
  mark: DecimalSeparator,
  sign: Signage,
  latest: string,
  currencies: Currencies,
): ImportRow | InvalidCode {
  if (!row.date) return "date_missing";
  const bookedDate = calendarDate(row.date, order);
  if (!bookedDate) return "date_unreadable";
  if (bookedDate > latest) return "date_after_load";
  const amountMinor = amount(row, mark, row.exponent, sign);
  if (typeof amountMinor !== "number") return amountMinor;
  return {
    line: row.line,
    bookedDate,
    description: row.description,
    counterparty: row.counterparty,
    amountMinor,
    currency: row.currency,
    ...foreign(row, mark, currencies, amountMinor),
  };
}

export function parseImport(file: CsvFile, options: Options) {
  const preset = options.mapping ? undefined : file.preset;
  const { header: _header, ...presetColumns } = preset?.mapping ?? {};
  const parsed = batchMappingSchema(file.header, options.currencies).safeParse({
    ...(options.mapping ?? presetColumns),
    header_line: file.header_line,
    encoding: file.encoding,
    delimiter: file.delimiter,
    preset: preset?.slug,
    date_format: options.mapping?.date_format ?? preset?.dateFormat,
    decimal_separator: options.mapping?.decimal_separator ?? preset?.decimalSeparator,
  });
  if (!parsed.success) return { kind: "refused", reason: "invalid_mapping" } as const;
  const mapping = parsed.data;
  if (mapping.preset === undefined) delete mapping.preset;
  if (mapping.date_format === undefined) delete mapping.date_format;
  if (mapping.decimal_separator === undefined) delete mapping.decimal_separator;
  const indices = new Map(file.header.map((name, index) => [name.trim(), index]));
  const candidates: Candidate[] = [];
  const omitted: { line: number; reason: CurrencyReason }[] = [];
  const skipped: number[] = [];
  for (const record of file.records) {
    const row = classify(record, indices, mapping, options);
    if (row === "skipped") skipped.push(record.line);
    else if (typeof row === "string") omitted.push({ line: record.line, reason: row });
    else candidates.push(row);
  }
  const order = mapping.date_format ?? inferDateFormat(candidates.map((r) => r.date));
  const mark =
    mapping.decimal_separator ??
    inferDecimal(
      candidates.flatMap((r) => [r.out, r.incoming, r.fee, r.balance, r.originalAmount]),
    );
  const given = options.signage ?? preset?.signage;
  const detected = mapping.balance && mark ? inferBalance(candidates, mark, given) : undefined;
  const signage = given ?? detected?.signage;
  const choices: Choice[] = [];
  if (order) mapping.date_format = order;
  else choices.push("date_format");
  if (mark) mapping.decimal_separator = mark;
  else choices.push("decimal_separator");
  if (!signage) choices.push("signage");
  const metadata = {
    mapping,
    choices,
    rowOrder: detected?.order,
    skipped,
    omitted,
    currencies: [...new Set(candidates.map((r) => r.currency))],
  };
  if (!order || !mark) return { kind: "choice", ...metadata, signage } as const;
  const rows: ImportRow[] = [];
  const invalid: { line: number; reason: InvalidCode }[] = [];
  const latest = tomorrow(options.loadDate);
  const previewSign = signage ?? "outflow_negative";
  for (const row of candidates) {
    const result = judge(row, order, mark, previewSign, latest, options.currencies);
    if (typeof result === "string") invalid.push({ line: row.line, reason: result });
    else rows.push(result);
  }
  return { kind: "preview", ...metadata, signage: previewSign, rows, invalid } as const;
}
