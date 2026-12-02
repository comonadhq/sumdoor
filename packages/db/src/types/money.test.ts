// The money types without a database (ADR 0003 D2–D3): the conversions every read and write goes
// through. round-trip.test.ts proves the same through Postgres.
import { describe, expect, test } from "bun:test";

import { FxRateError, fxRateFromDriver, fxRateToDriver } from "./fx-rate";
import { MinorUnitsError, minorUnitsFromDriver, minorUnitsToDriver } from "./minor-units";
import { SafeIntegerError, safeIntegerFromDriver, safeIntegerToDriver } from "./safe-integer";

const MAX = Number.MAX_SAFE_INTEGER; // 2^53 − 1
const TWO_53 = 2 ** 53;

// Each type refuses for more than one reason (not a bigint's text; past the limit), and the two
// bigint types share their guards, so a refusal is matched by its class and by its message: an
// assertion on "throws" alone would pass when the wrong guard, or the other type's, did the refusing.
const NOT_AN_INTEGER = /^minorUnits: .* is not an integer amount$/;
const PAST_THE_LIMIT =
  /^minorUnits: -?\d+ is outside ±\(2\^53 − 1\) and cannot be read as an exact number \(ADR 0003 D2\)$/;
const NOT_WRITABLE =
  /^minorUnits: .* is not an integer amount within ±\(2\^53 − 1\) \(ADR 0003 D2\)$/;

function refusal(run: () => unknown): Error {
  try {
    run();
  } catch (e) {
    if (e instanceof Error) return e;
    throw e;
  }
  throw new Error("expected a refusal, and the value was accepted");
}

function expectRefusal(run: () => unknown, type: new (message: string) => Error, message: RegExp) {
  const error = refusal(run);
  expect(error).toBeInstanceOf(type);
  expect(error.name).toBe(type.name);
  expect(error.message).toMatch(message);
}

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
      expectRefusal(() => minorUnitsFromDriver(text), MinorUnitsError, PAST_THE_LIMIT);
    }
  });

  test("throws on anything that is not a bigint's decimal text", () => {
    // "1.5" and "abc" would also be refused past the limit check (1.5 and NaN are not safe integers),
    // so each is held to the text guard's own message.
    for (const value of [
      "",
      " 1",
      "1.5",
      "1e3",
      "0x10",
      "abc",
      "+1",
      "1_000",
      null,
      undefined,
      {},
    ]) {
      expectRefusal(() => minorUnitsFromDriver(value), MinorUnitsError, NOT_AN_INTEGER);
    }
  });

  test("accepts a driver that hands over a bigint or a number, under the same limit", () => {
    expect(minorUnitsFromDriver(BigInt(MAX))).toBe(MAX);
    expect(minorUnitsFromDriver(-1234)).toBe(-1234);
    expectRefusal(() => minorUnitsFromDriver(BigInt(TWO_53)), MinorUnitsError, PAST_THE_LIMIT);
    expectRefusal(() => minorUnitsFromDriver(1.5), MinorUnitsError, NOT_AN_INTEGER);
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
      expectRefusal(() => minorUnitsToDriver(value), MinorUnitsError, NOT_WRITABLE);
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
    for (const text of ["9007199254740992", "-9007199254740992"]) {
      expectRefusal(
        () => safeIntegerFromDriver(text),
        SafeIntegerError,
        /^safeInteger: -?\d+ is outside ±\(2\^53 − 1\)/,
      );
    }
    for (const text of ["1.5", "1e3", "", null]) {
      expectRefusal(
        () => safeIntegerFromDriver(text),
        SafeIntegerError,
        /^safeInteger: .* is not an integer value$/,
      );
    }
    for (const value of [TWO_53, 1.5, Number.NaN, "1", 1n]) {
      expectRefusal(
        () => safeIntegerToDriver(value),
        SafeIntegerError,
        /^safeInteger: .* is not an integer value within ±\(2\^53 − 1\)/,
      );
    }
  });

  test("the two bigint types refuse with different errors: neither is the other's", () => {
    const money = refusal(() => minorUnitsFromDriver("9007199254740992"));
    const count = refusal(() => safeIntegerFromDriver("9007199254740992"));
    expect(money).toBeInstanceOf(MinorUnitsError);
    expect(money).not.toBeInstanceOf(SafeIntegerError);
    expect(count).toBeInstanceOf(SafeIntegerError);
    expect(count).not.toBeInstanceOf(MinorUnitsError);
    expect(refusal(() => fxRateToDriver("-1"))).not.toBeInstanceOf(MinorUnitsError);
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
      expectRefusal(
        () => fxRateToDriver(value),
        FxRateError,
        /^fxRate: .* is not a decimal string with at most 10 integer digits and 10 decimals \(ADR 0003 D3\)$/,
      );
    }
  });

  test("reads Postgres's decimal text as it is, and refuses NaN and Infinity", () => {
    expect(fxRateFromDriver("1.2500000000")).toBe("1.2500000000");
    for (const value of ["NaN", "Infinity", "-Infinity", 1.25]) {
      expectRefusal(
        () => fxRateFromDriver(value),
        FxRateError,
        /^fxRate: .* is not a decimal rate$/,
      );
    }
  });
});
