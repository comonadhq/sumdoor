import type { Db } from "@sumdoor/db/queries/db";
import { currencyExponents } from "@sumdoor/db/queries/fx_snapshots";
import { MoneyError } from "@sumdoor/ledger/money";
import type { Read } from "@sumdoor/permissions/read";
import { z } from "zod";

import { today } from "../../api/today";
import { timeZone } from "../access/read-contracts";
import { type ConvertedAmount, convertOn, rateOn, type RateRead } from "./read-contracts";

// Source: B12 Open question 29; the ECB asks for its name as the source, and for a statement that a figure was calculated.
export const ECB_SOURCE =
  "Source: European Central Bank (ECB) euro foreign exchange reference rates";
export const CALCULATED_RATE =
  "A rate that does not start from EUR is calculated from these euro rates";

const FIRST_STORABLE_DATE = "0001-01-01";

const CURRENCY = z.string().regex(/^[A-Z]{3}$/, { error: "a currency code is three capitals" });
const DATE = z.iso
  .date()
  .refine((date) => date >= FIRST_STORABLE_DATE, { error: "a date starts at year 1" })
  .meta({ description: "The day of the rate. Without it, today in the time zone of the User." });

const SOURCE = z.literal("ecb").meta({ description: `${ECB_SOURCE}. ${CALCULATED_RATE}.` });
const RATE = z.string().meta({ description: "A decimal string with ten decimals." });
const RATE_DATE = z.iso
  .date()
  .meta({ description: "The day of the rate used: the day asked, or the last day with rates." });

const RATE_MISSING = z.object({
  state: z.literal("not_available"),
  reason: z.literal("missing_rate"),
});

export const FX_RATE_INPUT = z.strictObject({
  base: CURRENCY.meta({ description: "The currency that the rate prices, one unit of it." }),
  quote: CURRENCY.meta({ description: "The currency that the rate is given in." }),
  date: DATE.optional(),
});

export const FX_RATE_READ = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("ready"),
    data: z.object({
      base: z.string(),
      quote: z.string(),
      date: z.iso.date(),
      rateDate: RATE_DATE,
      rate: RATE,
      source: SOURCE,
    }),
  }),
  RATE_MISSING,
]) satisfies z.ZodType<Read<unknown>>;

export const FX_CONVERT_INPUT = z.strictObject({
  amountMinor: z.int().meta({ description: "The amount in minor units of `currency`." }),
  currency: CURRENCY.meta({ description: "The currency of the amount." }),
  to: CURRENCY.meta({ description: "The currency to convert into." }),
  date: DATE.optional(),
});

export const FX_CONVERT_READ = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("ready"),
    data: z.object({
      amountMinor: z.int().meta({ description: "The converted amount in its minor units." }),
      currency: z.string(),
      rate: RATE,
      rateDate: RATE_DATE,
      source: SOURCE,
    }),
  }),
  RATE_MISSING,
]) satisfies z.ZodType<Read<unknown>>;

type Refusal = { readonly code: "BAD_REQUEST"; readonly reason: string };

export type FxAnswer<T> =
  { readonly ok: true; readonly read: T } | { readonly ok: false; readonly refusal: Refusal };

const refused = (reason: string) =>
  ({ ok: false, refusal: { code: "BAD_REQUEST", reason } }) as const;

async function unknownCurrencyField(
  db: Db,
  codes: Readonly<Record<string, string>>,
): Promise<string | undefined> {
  const known = await currencyExponents(db, new Set(Object.values(codes)));
  return Object.entries(codes).find(([, code]) => !known.has(code))?.[0];
}

const dayOf = async (db: Db, spaceId: string, date: string | undefined) =>
  date ?? today(await timeZone(db, spaceId));

export async function readFxRate(
  db: Db,
  spaceId: string,
  { base, quote, date: asked }: z.output<typeof FX_RATE_INPUT>,
): Promise<FxAnswer<z.output<typeof FX_RATE_READ>>> {
  const unknown = await unknownCurrencyField(db, { base, quote });
  if (unknown !== undefined) return refused(`${unknown}: unknown currency`);
  const date = await dayOf(db, spaceId, asked);
  const read = await rateOn(db, { base, quote, date });
  if (read.state !== "ready") return { ok: true, read };
  return {
    ok: true,
    read: { state: "ready", data: { base, quote, date, ...read.data, source: "ecb" } },
  };
}

export async function readFxConversion(
  db: Db,
  spaceId: string,
  { amountMinor, currency, to, date: asked }: z.output<typeof FX_CONVERT_INPUT>,
): Promise<FxAnswer<z.output<typeof FX_CONVERT_READ>>> {
  const unknown = await unknownCurrencyField(db, { currency, to });
  if (unknown !== undefined) return refused(`${unknown}: unknown currency`);
  const date = await dayOf(db, spaceId, asked);
  let read: RateRead<ConvertedAmount>;
  try {
    read = await convertOn(db, { amountMinor, currency, to, date });
  } catch (error) {
    if (error instanceof MoneyError && error.code === "out_of_range") {
      return refused("amountMinor: the converted amount is too large");
    }
    throw error;
  }
  if (read.state !== "ready") return { ok: true, read };
  return { ok: true, read: { state: "ready", data: { ...read.data, source: "ecb" } } };
}
