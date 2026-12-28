import { expect, test } from "bun:test";

import { mappingRequest, readCsv, transactionPresetSchema } from "@sumdoor/import";
import { type ExtractionProvider, fakeProvider, goldenSchema } from "@sumdoor/llm";

import { createExtractionProvider } from "../../../api/extraction";
import { proposeMapping } from "../import-mapping";

const encode = (text: string) => new TextEncoder().encode(text);
const currencies = new Map([["EUR", 2]]);
const columns = { date: "Day", description: "Text", amount: "Amount", currency: "Unit" };
const preset = transactionPresetSchema(currencies).parse({
  slug: "sample",
  target: "transactions",
  mapping: { ...columns, header: ["Day", "Text", "Amount", "Unit"] },
  signage: "outflow_negative",
  dateFormat: "ymd",
  decimalSeparator: "point",
});
const data = encode("Day,Text,Amount,Unit\n2026-01-02,Tea,-1.70,EUR");
const unmatched = encode("\nBooked,Memo,Total (EUR)\n2026-01-10,Book,-7.90");
const options = { currencies, presets: [preset] };

test("explicit undefined mapping fields keep the preset and its defaults", async () => {
  const mapping = {
    ...columns,
    balance: undefined,
    date_format: undefined,
    decimal_separator: undefined,
  };
  expect(await proposeMapping(data, { ...options, mapping })).toEqual(
    await proposeMapping(data, options),
  );
});

test("[control:B11-ROUTE] duplicates stop both paths, unique headers use the preset or caller without extraction", async () => {
  const calls: string[] = [];
  const provider: ExtractionProvider = {
    extract: async (call) => {
      calls.push(call.role);
      return { ok: false, refusal: "unavailable" };
    },
  };
  const deps = { ...options, provider };
  for (const mapping of [undefined, columns]) {
    const duplicate = encode("Day,Text,Amount, \ufeffAmount ,Unit\n2026-01-02,Tea,-1,-2,EUR");
    expect(await proposeMapping(duplicate, { ...deps, mapping })).toEqual({
      kind: "refused",
      reason: "duplicate_headers",
    });
  }
  expect(await proposeMapping(data, deps)).toMatchObject({
    kind: "ready",
    source: "sample",
    mapping: { ...columns, preset: "sample" },
    currencies: ["EUR"],
  });
  const given = await proposeMapping(data, {
    ...deps,
    mapping: { ...columns, date_format: "mdy" },
  });
  expect(given).toMatchObject({ kind: "ready", source: "caller", mapping: columns });
  expect(given).not.toHaveProperty("mapping.preset");
  expect(
    await proposeMapping(encode("Day,Text,Amount,amount,Unit"), {
      ...deps,
      mapping: { ...columns, amount: "amount" },
    }),
  ).toMatchObject({ kind: "ready", source: "caller", mapping: { amount: "amount" } });
  expect(await proposeMapping(data, { ...deps, mapping: { ...columns, date: "Missing" } })).toEqual(
    {
      kind: "refused",
      reason: "invalid_mapping",
    },
  );
  expect(calls).toEqual([]);
  expect(await proposeMapping(unmatched, deps)).toEqual({
    kind: "refused",
    reason: "unavailable",
    status: 503,
  });
  expect(calls).toEqual(["fast"]);
});

test("without a production key only a model request is unavailable", async () => {
  const provider = createExtractionProvider({ NODE_ENV: "production" });
  expect(provider).toBeNull();
  const deps = { ...options, provider };
  expect(await proposeMapping(unmatched, deps)).toEqual({
    kind: "refused",
    reason: "unavailable",
    status: 503,
  });
  expect(await proposeMapping(data, deps)).toMatchObject({ kind: "ready", source: "sample" });
  expect(await proposeMapping(data, { ...deps, mapping: columns })).toMatchObject({
    kind: "ready",
    source: "sample",
  });
});

test("[control:B11-INFER] the local provider replays the masked file and proposes batch keys", async () => {
  const provider = createExtractionProvider({});
  expect(await proposeMapping(unmatched, { ...options, provider })).toEqual({
    kind: "ready",
    source: "model",
    header: ["Booked", "Memo", "Total (EUR)"],
    currencies: ["EUR"],
    mapping: {
      date: "Booked",
      description: "Memo",
      amount: "Total (EUR)",
      currency_code: "EUR",
      header_line: 2,
      date_format: "ymd",
      decimal_separator: "point",
      delimiter: "comma",
      encoding: "utf-8",
    },
  });
  expect(await proposeMapping(encode("Not,In,Goldens"), { ...options, provider })).toEqual({
    kind: "ready",
    header: ["Not", "In", "Goldens"],
    refusal: "no_golden",
    mapping: null,
    source: null,
    currencies: null,
  });
});

test("[control:B11-REFUSE] invalid model answers leave the file for manual mapping", async () => {
  const bytes = encode("Day,Text,Amount,Out,In,Unit\n2026-01-02,Tea,2,2,,EUR");
  const file = readCsv(bytes);
  if (file.kind === "refused") throw Error(file.reason);
  const input = mappingRequest(file);
  if (input.kind === "refused") throw Error(input.reason);
  for (const invalid of [
    { date: "Missing" },
    { counterparty: "Text" },
    { amount_out: "Out", amount_in: "In" },
    { date: "Amount" },
    { balance: "Amount" },
    { currency: "Amount" },
    { original_amount: "Out", original_currency: "Out" },
    { original_amount: "Out", original_currency: "Unit" },
    { description: "Day" },
  ]) {
    const provider = fakeProvider([
      goldenSchema.parse({ request: input.request, answer: { ...columns, ...invalid } }),
    ]);
    expect(await proposeMapping(bytes, { ...options, provider })).toEqual({
      kind: "ready",
      header: file.header,
      refusal: "invalid_answer",
      mapping: null,
      source: null,
      currencies: null,
    });
  }
});

test("only the matching preset may supply a fee and completed states", async () => {
  const header = [...preset.mapping.header, "Fee", "State"];
  const restricted = { ...columns, fee: "Fee", state: "State", state_completed: ["Done"] };
  const sample = encode(header.join(",") + "\n2026-01-02,Tea,-1.70,EUR,0,Done");
  const presets = [{ ...preset, mapping: { ...restricted, header } }];
  for (const mapping of [
    restricted,
    { ...restricted, date_format: "ymd", decimal_separator: "point" },
  ]) {
    expect(await proposeMapping(sample, { currencies, presets, mapping })).toMatchObject({
      kind: "ready",
      source: "sample",
      mapping: { ...restricted, preset: "sample" },
    });
  }
  for (const extra of [
    { state_completed: ["Other"] },
    { unexpected: "State" },
    { decimal_separator: "comma" },
  ]) {
    expect(
      await proposeMapping(sample, { currencies, presets, mapping: { ...restricted, ...extra } }),
    ).toEqual({
      kind: "refused",
      reason: "invalid_mapping",
    });
  }
});
