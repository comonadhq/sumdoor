import { isDeepStrictEqual } from "node:util";

import {
  callerMappingSchema,
  type Columns,
  type Currencies,
  definedMapping,
  mappingAnswerSchema,
  mappingRequest,
  parseImport,
  readCsv,
  type TransactionPreset,
} from "@sumdoor/import";
import type { ExtractionProvider } from "@sumdoor/llm";

import { extractionProvider } from "../../api/extraction";
import { today } from "../../api/today";

interface MappingOptions {
  currencies: Currencies;
  presets: readonly TransactionPreset[];
  mapping?: unknown;
  provider?: ExtractionProvider | null;
}

export function matchesPreset(preset: TransactionPreset, columns: unknown) {
  if (!columns || typeof columns !== "object" || Array.isArray(columns)) return false;
  const { header: _header, ...expected } = preset.mapping;
  const defaults = {
    date_format: preset.dateFormat,
    decimal_separator: preset.decimalSeparator,
    counterparty: expected.counterparty,
  };
  return isDeepStrictEqual(
    { ...defaults, ...expected },
    { ...defaults, ...definedMapping(columns) },
  );
}

const unavailable = { kind: "refused", reason: "unavailable", status: 503 } as const;

export async function proposeMapping(bytes: Uint8Array, options: MappingOptions) {
  const { currencies, presets, provider = extractionProvider } = options;
  const file = readCsv(bytes, presets);
  if (file.kind === "refused") return file;
  const { header, preset } = file;
  let mapping: Columns | undefined;
  if (options.mapping !== undefined && !(preset && matchesPreset(preset, options.mapping))) {
    const result = callerMappingSchema(header, currencies).safeParse(options.mapping);
    if (!result.success) return { kind: "refused", reason: "invalid_mapping" } as const;
    mapping = result.data;
  } else if (!preset) {
    if (!provider) return unavailable;
    const input = mappingRequest(file);
    if (input.kind === "refused") return input;
    const result = await provider.extract({
      role: "fast",
      schema: mappingAnswerSchema(header, currencies),
      request: input.request,
    });
    if (!result.ok) {
      if (result.refusal === "unavailable") return unavailable;
      return {
        kind: "ready",
        header,
        refusal: result.refusal,
        mapping: null,
        source: null,
        currencies: null,
      } as const;
    }
    mapping = result.answer;
  }
  const parsed = parseImport(file, { mapping, currencies, loadDate: today("Etc/UTC") });
  if (parsed.kind === "refused") return parsed;
  return {
    kind: "ready",
    header,
    mapping: parsed.mapping,
    source: parsed.mapping.preset ?? (options.mapping === undefined ? "model" : "caller"),
    currencies: parsed.currencies,
  } as const;
}
