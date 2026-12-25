import { describe, expect, test } from "bun:test";

import { convert } from "../money";
import {
  ABSENT_FX_SNAPSHOT,
  effectiveDateOf,
  type MoneyCurrency,
  snapshotAtEffectiveDate,
  snapshotAtPurchaseRate,
} from "./index";

const GBP = { code: "GBP", exponent: 2 };
const EUR = { code: "EUR", exponent: 2 };
const USD = { code: "USD", exponent: 2 };
const JPY = { code: "JPY", exponent: 0 };
const BHD = { code: "BHD", exponent: 3 };
const DAY = "2026-10-30";

describe("effectiveDateOf (ADR 0012 D3)", () => {
  test("takes the authorised date, else the booked date", () => {
    expect([
      effectiveDateOf({ authorizedDate: "2026-10-29", bookedDate: "2026-10-31" }),
      effectiveDateOf({ authorizedDate: "2026-10-29", bookedDate: null }),
      effectiveDateOf({ authorizedDate: null, bookedDate: "2026-10-31" }),
    ]).toEqual(["2026-10-29", "2026-10-29", "2026-10-31"]);
  });

  test("refuses a row that has neither date", () => {
    expect(() => effectiveDateOf({ authorizedDate: null, bookedDate: null })).toThrow(
      "a Transaction needs an authorised date or a booked date",
    );
  });
});

describe("[control:B12-S2-RATE-OR-NONE] snapshotAtEffectiveDate (I10, ADR 0003 D4, ADR 0012 D4)", () => {
  const goldens: ReadonlyArray<
    readonly [string, number, MoneyCurrency, MoneyCurrency, string, number]
  > = [
    ["JPY to GBP, a tie to the even 0", 1, JPY, GBP, "0.0050000000", 0],
    ["JPY to GBP, a tie to the even 2", 3, JPY, GBP, "0.0050000000", 2],
    ["JPY to GBP, an outflow", -3, JPY, GBP, "0.0050000000", -2],
    ["GBP to JPY, a tie to the even 190", 100, GBP, JPY, "190.5000000000", 190],
    ["GBP to JPY, an outflow", -300, GBP, JPY, "190.5000000000", -572],
    ["EUR to GBP", 100, EUR, GBP, "0.8550000000", 86],
    ["USD to GBP", -300, USD, GBP, "0.7850000000", -236],
    ["USD to BHD", 1, USD, BHD, "0.4750000000", 5],
    ["BHD to GBP", 3000, BHD, GBP, "2.1050000000", 632],
    ["BHD to JPY", 1000, BHD, JPY, "396.5000000000", 396],
    ["an amount of 0", 0, EUR, GBP, "0.8550000000", 0],
  ];

  test.each(goldens)(
    "I10_missing_rate_blocks: %s takes the converted amount, the rate and its date, and none with no rate",
    (_pair, amountMinor, currency, base, rate, baseAmountMinor) => {
      const row = { amountMinor, currency, base, effectiveDate: DAY };
      const snapshot = snapshotAtEffectiveDate({ ...row, rate: { rate, rateDate: DAY } });
      expect(snapshot).toEqual({
        baseAmountMinor,
        baseCurrency: base.code,
        fxRate: rate,
        fxRateDate: DAY,
      });
      expect(snapshot.baseAmountMinor).toBe(
        convert(amountMinor, rate, currency.exponent, base.exponent),
      );
      expect(snapshotAtEffectiveDate({ ...row, rate: null })).toEqual({
        baseAmountMinor: null,
        baseCurrency: null,
        fxRate: null,
        fxRateDate: null,
      });
    },
  );

  test.each(["2026-10-29", "2026-10-31"])(
    "I10_missing_rate_blocks: a rate of %s gives no snapshot to a row of 2026-10-30",
    (rateDate) => {
      expect(
        snapshotAtEffectiveDate({
          amountMinor: -500,
          currency: EUR,
          base: GBP,
          effectiveDate: DAY,
          rate: { rate: "0.8338000000", rateDate },
        }),
      ).toEqual(ABSENT_FX_SNAPSHOT);
    },
  );

  test("a row in the Base currency takes its own amount at rate 1 and its own date, with no rate read", () => {
    expect(
      snapshotAtEffectiveDate({
        amountMinor: -1234,
        currency: GBP,
        base: GBP,
        effectiveDate: DAY,
        rate: null,
      }),
    ).toEqual({
      baseAmountMinor: -1234,
      baseCurrency: "GBP",
      fxRate: "1.0000000000",
      fxRateDate: DAY,
    });
  });

  test("a dated rate of exactly 1 between two currencies gives a whole snapshot", () => {
    expect(
      snapshotAtEffectiveDate({
        amountMinor: 250,
        currency: USD,
        base: EUR,
        effectiveDate: DAY,
        rate: { rate: "1.0000000000", rateDate: DAY },
      }),
    ).toEqual({
      baseAmountMinor: 250,
      baseCurrency: "EUR",
      fxRate: "1.0000000000",
      fxRateDate: DAY,
    });
  });

  test("a Space with no Base currency and a row with no amount get none", () => {
    const row = {
      amountMinor: 100,
      currency: EUR,
      base: GBP,
      effectiveDate: DAY,
      rate: { rate: "0.8338000000", rateDate: DAY },
    };
    expect(snapshotAtEffectiveDate({ ...row, base: null })).toEqual(ABSENT_FX_SNAPSHOT);
    expect(snapshotAtEffectiveDate({ ...row, amountMinor: null })).toEqual(ABSENT_FX_SNAPSHOT);
    expect(snapshotAtEffectiveDate({ ...row, base: EUR, amountMinor: null })).toEqual(
      ABSENT_FX_SNAPSHOT,
    );
  });
});

describe("snapshotAtPurchaseRate (ADR 0003 D4, ADR 0013 D5)", () => {
  const purchase = {
    currency: "USD",
    baseAmountMinor: -7850,
    baseCurrency: "GBP",
    fxRate: "0.7850000000",
    fxRateDate: "2026-04-01",
  };

  test("gives a refund the rate and the date of its purchase, and converts its own amount", () => {
    expect(
      snapshotAtPurchaseRate({ amountMinor: 300, currency: USD, base: GBP, purchase }),
    ).toEqual({
      baseAmountMinor: 236,
      baseCurrency: "GBP",
      fxRate: "0.7850000000",
      fxRateDate: "2026-04-01",
    });
  });

  test("I10_missing_rate_blocks: gives none where the purchase has none, or the refund has no amount", () => {
    expect(
      snapshotAtPurchaseRate({
        amountMinor: 300,
        currency: USD,
        base: null,
        purchase: { currency: "USD", ...ABSENT_FX_SNAPSHOT },
      }),
    ).toEqual(ABSENT_FX_SNAPSHOT);
    expect(
      snapshotAtPurchaseRate({ amountMinor: null, currency: USD, base: GBP, purchase }),
    ).toEqual(ABSENT_FX_SNAPSHOT);
  });

  test("refuses the rate of a purchase in another currency", () => {
    expect(() =>
      snapshotAtPurchaseRate({ amountMinor: 300, currency: EUR, base: GBP, purchase }),
    ).toThrow("a refund in EUR cannot take the rate of a purchase in USD");
  });
});
