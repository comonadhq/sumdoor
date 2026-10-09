// The money types without a database (ADR 0003 D2–D3): the conversions every read and write goes
// through. round-trip.test.ts proves the same through Postgres.
import { describe, expect, test } from "bun:test";
import { FxRateError, fxRateFromDriver, fxRateToDriver } from "./fx-rate";
import { MinorUnitsError, minorUnitsFromDriver, minorUnitsToDriver } from "./minor-units";
import { SafeIntegerError, safeIntegerFromDriver, safeIntegerToDriver } from "./safe-integer";

const MAX = Number.MAX_SAFE_INTEGER; // 2^53 − 1
const TWO_53 = 2 ** 53;

describe("minorUnits from the driver", () => {
  test("reads ±(2^53 − 1), zero and ordinary amounts as exact numbers", () => {
    expect(minorUnitsFromDriver("9007199254740991")).toBe(MAX);
    expect(minorUnitsFromDriver("-9007199254740991")).toBe(-MAX);
    expect(minorUnitsFromDriver("0")).toBe(0);
    expect(minorUnitsFromDriver("-1234")).toBe(-1234);
    expect(Object.is(minorUnitsFromDriver("-0"), 0)).toBe(true);
  });

  test("throws on 2^53 and beyond, in both directions, rather than rounding", () => {
    for (const text of [
      "9007199254740992",
      "-9007199254740992",
      "9007199254740993",
      `1${"0".repeat(20)}`,
    ]) {
      expect(() => minorUnitsFromDriver(text)).toThrow(MinorUnitsError);
    }
  });

  test("throws on anything that is not a bigint's decimal text", () => {
    for (const value of ["", " 1", "1.5", "1e3", "0x10", "abc", null, undefined, {}]) {
      expect(() => minorUnitsFromDriver(value)).toThrow(MinorUnitsError);
    }
  });

  test("accepts a driver that hands over a bigint or a number, under the same limit", () => {
    expect(minorUnitsFromDriver(BigInt(MAX))).toBe(MAX);
    expect(() => minorUnitsFromDriver(BigInt(TWO_53))).toThrow(MinorUnitsError);
    expect(() => minorUnitsFromDriver(1.5)).toThrow(MinorUnitsError);
  });
});

describe("minorUnits to the driver", () => {
  test("writes safe integers as decimal text", () => {
    expect(minorUnitsToDriver(MAX)).toBe("9007199254740991");
    expect(minorUnitsToDriver(-MAX)).toBe("-9007199254740991");
    expect(minorUnitsToDriver(-0)).toBe("0");
  });

  test("refuses 2^53, a fraction, NaN, Infinity, a string and a BigInt", () => {
    for (const value of [
      TWO_53,
      -TWO_53,
      1.5,
      0.1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      "1",
      1n,
    ]) {
      expect(() => minorUnitsToDriver(value)).toThrow(MinorUnitsError);
    }
  });
});

describe("safeInteger (every bigint that is not money)", () => {
  test("holds minorUnits()'s limits with its own error, in both directions", () => {
    expect(safeIntegerFromDriver("9007199254740991")).toBe(MAX);
    expect(safeIntegerFromDriver("-9007199254740991")).toBe(-MAX);
    expect(Object.is(safeIntegerFromDriver("-0"), 0)).toBe(true);
    expect(safeIntegerToDriver(-MAX)).toBe("-9007199254740991");
    expect(safeIntegerToDriver(-0)).toBe("0");
    for (const text of ["9007199254740992", "-9007199254740992", "1.5", "1e3", "", null]) {
      expect(() => safeIntegerFromDriver(text)).toThrow(SafeIntegerError);
    }
    for (const value of [TWO_53, 1.5, Number.NaN, "1", 1n]) {
      expect(() => safeIntegerToDriver(value)).toThrow(SafeIntegerError);
    }
  });
});

describe("fxRate", () => {
  test("writes an unsigned decimal of up to 10 integer digits and 10 decimals unchanged", () => {
    for (const rate of ["0.0051234567", "9999999999.9999999999", "1", "1.25", "0"]) {
      expect(fxRateToDriver(rate)).toBe(rate);
    }
  });

  test("refuses an 11th decimal, an 11th integer digit, a sign, an exponent and a number", () => {
    for (const value of [
      "0.00512345671",
      "12345678901",
      "-1",
      "+1",
      "1e-5",
      ".5",
      "1.",
      " 1",
      "NaN",
      1.25,
      null,
    ]) {
      expect(() => fxRateToDriver(value)).toThrow(FxRateError);
    }
  });

  test("reads Postgres's decimal text as it is, and refuses NaN and Infinity", () => {
    expect(fxRateFromDriver("1.2500000000")).toBe("1.2500000000");
    for (const value of ["NaN", "Infinity", "-Infinity", 1.25]) {
      expect(() => fxRateFromDriver(value)).toThrow(FxRateError);
    }
  });
});
