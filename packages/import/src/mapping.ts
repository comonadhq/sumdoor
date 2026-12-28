import type {
  IMPORT_BATCH_SIGNAGES,
  IMPORT_PRESET_DATE_FORMATS,
  IMPORT_PRESET_DECIMAL_SEPARATORS,
} from "@sumdoor/db/vocabularies";
import { z } from "zod";

const dateFormats = ["dmy", "mdy", "ymd"] as const satisfies typeof IMPORT_PRESET_DATE_FORMATS;
const separators = ["point", "comma"] as const satisfies typeof IMPORT_PRESET_DECIMAL_SEPARATORS;
export const signages = [
  "outflow_negative",
  "outflow_positive",
] as const satisfies typeof IMPORT_BATCH_SIGNAGES;
export const delimiter = z.enum(["comma", "semicolon", "tab", "pipe"]);
export const encoding = z.enum(["utf-8", "utf-16le", "utf-16be", "windows-1252"]);
export type Delimiter = z.infer<typeof delimiter>;
export type Encoding = z.infer<typeof encoding>;
export type Signage = (typeof signages)[number];
export type DateFormat = (typeof dateFormats)[number];
export type DecimalSeparator = (typeof separators)[number];
export type Currencies = ReadonlyMap<string, number>;

const slug = z.string().regex(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/);
const column = z.string().min(1);
const columns = {
  date: column,
  description: column,
  counterparty: column.optional(),
  amount: column.optional(),
  amount_out: column.optional(),
  amount_in: column.optional(),
  fee: column.optional(),
  balance: column.optional(),
  currency: column.optional(),
  original_amount: column.optional(),
  original_currency: column.optional(),
  state: column.optional(),
};
const fields = {
  ...columns,
  state_completed: z
    .array(z.string().refine((value) => value.trim() !== ""))
    .min(1)
    .optional(),
  currency_code: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
};
const keys = z.strictObject(fields);
export type Columns = z.infer<typeof keys>;
export const columnKeys = z.strictObject(columns).keyof().options;

export function definedMapping<T extends object>(mapping: T) {
  const defined = { ...mapping };
  for (const key in defined) {
    if (Object.hasOwn(defined, key) && defined[key] === undefined) delete defined[key];
  }
  return defined;
}

export function headerNames(header: readonly string[]) {
  return new Set(header.map((cell) => cell.trim()));
}

function validMapping(mapping: Columns, header: readonly string[], currencies: Currencies) {
  const names = headerNames(header);
  const mapped = columnKeys.map((key) => mapping[key]).filter((name) => name !== undefined);
  const {
    amount,
    amount_out,
    amount_in,
    currency,
    currency_code,
    original_amount,
    original_currency,
    state,
    state_completed,
  } = mapping;
  return (
    names.size === header.length &&
    new Set(mapped).size === mapped.length &&
    mapped.every((name) => names.has(name)) &&
    (amount !== undefined
      ? amount_out === undefined && amount_in === undefined
      : amount_out !== undefined && amount_in !== undefined) &&
    (currency !== undefined
      ? currency_code === undefined
      : currency_code !== undefined && currencies.has(currency_code)) &&
    (original_amount === undefined) === (original_currency === undefined) &&
    (state === undefined) === (state_completed === undefined)
  );
}

const answer = keys.omit({ fee: true, state: true, state_completed: true });
const choices = {
  date_format: z.enum(dateFormats).optional(),
  decimal_separator: z.enum(separators).optional(),
};

function validAnswer(mapping: Columns, header: readonly string[], currencies: Currencies) {
  const holder = /(?:account|card)[\s_\p{Pd}]*(?:holder|owner|member)/iu;
  return validMapping(mapping, header, currencies) && !holder.test(mapping.counterparty ?? "");
}

export function mappingAnswerSchema(header: readonly string[], currencies: Currencies) {
  return answer.refine((mapping) => validAnswer(mapping, header, currencies));
}

export function callerMappingSchema(header: readonly string[], currencies: Currencies) {
  return answer.extend(choices).refine((mapping) => validAnswer(mapping, header, currencies));
}

export function presetMappingSchema(currencies: Currencies) {
  return keys
    .extend({ header: z.array(z.string().trim().min(1)).min(1) })
    .refine((mapping) => validMapping(mapping, mapping.header, currencies));
}

export function transactionPresetSchema(currencies: Currencies) {
  return z.strictObject({
    slug,
    target: z.literal("transactions"),
    mapping: presetMappingSchema(currencies),
    signage: z.enum(signages),
    dateFormat: z.enum(dateFormats),
    decimalSeparator: z.enum(separators),
  });
}

export type TransactionPreset = z.infer<ReturnType<typeof transactionPresetSchema>>;

export const batchMapping = keys.extend({
  header_line: z.int().positive(),
  delimiter,
  encoding,
  ...choices,
  preset: slug.optional(),
});
export function batchMappingSchema(header: readonly string[], currencies: Currencies) {
  return batchMapping.refine((mapping) => validMapping(mapping, header, currencies));
}
export type BatchMapping = z.infer<ReturnType<typeof batchMappingSchema>>;
