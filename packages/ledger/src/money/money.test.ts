import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  allocate,
  convert,
  decimalToMinor,
  minorToDecimal,
  MoneyError,
  type MoneyErrorCode,
  roundHalfEven,
} from "./index";

const MAX = Number.MAX_SAFE_INTEGER;
const TWO_53 = 2 ** 53;

function expectMoneyError(
  run: () => unknown,
  code: MoneyErrorCode,
  forbiddenSnippets: readonly string[] = [],
): MoneyError {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(MoneyError);
  expect(caught).toBeInstanceOf(RangeError);
  if (!(caught instanceof MoneyError)) {
    throw new Error("expected MoneyError");
  }
  expect(caught.name).toBe("MoneyError");
  expect(caught.code).toBe(code);
  for (const snippet of forbiddenSnippets) {
    expect(caught.message).not.toContain(snippet);
  }
  return caught;
}

describe("roundHalfEven", () => {
  test("rounds positive and negative ties to the nearest even bigint", () => {
    expect(roundHalfEven(1n, 2n)).toBe(0n);
    expect(roundHalfEven(3n, 2n)).toBe(2n);
    expect(roundHalfEven(5n, 2n)).toBe(2n);
    expect(roundHalfEven(7n, 2n)).toBe(4n);
    expect(roundHalfEven(-1n, 2n)).toBe(0n);
    expect(roundHalfEven(-3n, 2n)).toBe(-2n);
    expect(roundHalfEven(-5n, 2n)).toBe(-2n);
    expect(roundHalfEven(-7n, 2n)).toBe(-4n);
  });

  test("rounds non-ties above and below half and handles bigints past 2^53", () => {
    expect(roundHalfEven(0n, 7n)).toBe(0n);
    expect(roundHalfEven(1n, 3n)).toBe(0n);
    expect(roundHalfEven(2n, 3n)).toBe(1n);
    expect(roundHalfEven(-1n, 3n)).toBe(0n);
    expect(roundHalfEven(-2n, 3n)).toBe(-1n);
    expect(roundHalfEven(1000000000000000000005n, 10n)).toBe(100000000000000000000n);
    expect(roundHalfEven(1000000000000000000015n, 10n)).toBe(100000000000000000002n);
    expect(roundHalfEven(-1000000000000000000015n, 10n)).toBe(-100000000000000000002n);
  });

  test("refuses non-positive denominators and non-bigint arguments without leaking values", () => {
    expectMoneyError(() => roundHalfEven(12345n, 0n), "non_positive_denominator", ["12345"]);
    expectMoneyError(() => roundHalfEven(12345n, -4n), "non_positive_denominator", ["12345", "-4"]);
    expectMoneyError(() => Reflect.apply(roundHalfEven, undefined, [5, 2n]), "not_bigint", ["5"]);
    expectMoneyError(() => Reflect.apply(roundHalfEven, undefined, [5n, 2]), "not_bigint", ["2"]);
  });
});

describe("[control:P7-ALLOCATE] allocate", () => {
  test("matches P7 and ADR 0003 goldens with exact sum and tie-to-earlier", () => {
    expect(allocate(1000, [1, 1, 1])).toEqual([334, 333, 333]);
    expect(allocate(2000, [1, 1, 1])).toEqual([667, 667, 666]);
    expect(allocate(-1000, [1, 1, 1])).toEqual([-334, -333, -333]);
    expect(allocate(5, [3, 3, 1])).toEqual([2, 2, 1]);
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocate(0, [1, 2, 3])).toEqual([0, 0, 0]);
    const negZero = allocate(-0, [1, 2]);
    expect(negZero).toEqual([0, 0]);
    expect(Object.is(negZero[0], 0)).toBe(true);
  });

  test("gives zero weights zero without negative zero and avoids overflow on large weights", () => {
    const withZero = allocate(-5, [0, 1, 1]);
    expect(withZero).toEqual([0, -3, -2]);
    expect(Object.is(withZero[0], 0)).toBe(true);
    const large = allocate(MAX, [MAX, MAX]);
    expect(large).toEqual([4503599627370496, 4503599627370495]);
    expect(large.reduce((sum, part) => sum + part, 0)).toBe(MAX);
  });

  test("refuses invalid totals and weights without leaking amounts", () => {
    expectMoneyError(() => allocate(123.45, [1, 1]), "not_safe_integer", ["123.45"]);
    expectMoneyError(() => allocate(TWO_53, [1, 1]), "not_safe_integer", [String(TWO_53)]);
    expectMoneyError(() => allocate(1000, []), "invalid_weights", ["1000"]);
    expectMoneyError(() => allocate(1000, [0, 0]), "invalid_weights", ["1000"]);
    expectMoneyError(() => allocate(1000, [1, -2]), "invalid_weights", ["1000", "-2"]);
    expectMoneyError(() => allocate(1000, [1, 0.5]), "invalid_weights", ["1000", "0.5"]);
    expectMoneyError(() => allocate(1000, [1, TWO_53]), "invalid_weights", [
      "1000",
      String(TWO_53),
    ]);
  });
});

describe("[control:P7-CONVERT] convert", () => {
  test("matches P7 JPY/GBP, EUR/GBP, USD/GBP and three-exponent BHD goldens", () => {
    expect(convert(1, "0.005", 0, 2)).toBe(0);
    expect(convert(3, "0.005", 0, 2)).toBe(2);
    expect(convert(5, "0.005", 0, 2)).toBe(2);
    expect(convert(7, "0.005", 0, 2)).toBe(4);
    expect(convert(-3, "0.005", 0, 2)).toBe(-2);

    expect(convert(100, "190.5", 2, 0)).toBe(190);
    expect(convert(300, "190.5", 2, 0)).toBe(572);
    expect(convert(-100, "190.5", 2, 0)).toBe(-190);
    expect(convert(-300, "190.5", 2, 0)).toBe(-572);

    expect(convert(100, "0.8550000000", 2, 2)).toBe(86);
    expect(convert(300, "0.8550000000", 2, 2)).toBe(256);
    expect(convert(-100, "0.8550000000", 2, 2)).toBe(-86);
    expect(convert(1000, "0.8550000000", 2, 2)).toBe(855);

    expect(convert(100, "0.7850000000", 2, 2)).toBe(78);
    expect(convert(300, "0.7850000000", 2, 2)).toBe(236);
    expect(convert(-300, "0.7850000000", 2, 2)).toBe(-236);
    expect(convert(1000, "0.7850000000", 2, 2)).toBe(785);

    expect(convert(100, "0.4750000000", 2, 3)).toBe(475);
    expect(convert(1, "0.4750000000", 2, 3)).toBe(5);
    expect(convert(1000, "2.1050000000", 3, 2)).toBe(210);
    expect(convert(3000, "2.1050000000", 3, 2)).toBe(632);
    expect(convert(1000, "396.5000000000", 3, 0)).toBe(396);
    expect(convert(3000, "396.5000000000", 3, 0)).toBe(1190);
  });

  test("returns positive zero for zero amounts and rounds once at the end", () => {
    expect(Object.is(convert(0, "1.25", 2, 2), 0)).toBe(true);
    expect(Object.is(convert(-0, "1.25", 2, 2), 0)).toBe(true);
    expect(convert(1, "1.149", 2, 2)).toBe(1);
    expect(convert(100, "0.0050000001", 0, 2)).toBe(50);
  });

  test("refuses safe-integer overflow, invalid rates, exponents and amounts without leaking amounts", () => {
    expectMoneyError(() => convert(MAX, "2", 2, 2), "out_of_range", [String(MAX)]);
    expectMoneyError(() => convert(-MAX, "2", 2, 2), "out_of_range", [String(MAX)]);
    expectMoneyError(() => convert(100, "0", 2, 2), "invalid_rate", ["100"]);
    expectMoneyError(() => convert(100, "0.0000000000", 2, 2), "invalid_rate", ["100"]);
    expectMoneyError(() => convert(100, "-1.25", 2, 2), "invalid_rate", ["100"]);
    expectMoneyError(() => convert(100, "+1.25", 2, 2), "invalid_rate", ["100"]);
    expectMoneyError(() => convert(100, "1e-3", 2, 2), "invalid_rate", ["100"]);
    expectMoneyError(() => convert(100, ".5", 2, 2), "invalid_rate", ["100"]);
    expectMoneyError(() => convert(100, "1.", 2, 2), "invalid_rate", ["100"]);
    expectMoneyError(() => convert(100, " 1.25", 2, 2), "invalid_rate", ["100"]);
    expectMoneyError(() => Reflect.apply(convert, undefined, [100, 1.25, 2, 2]), "invalid_rate", [
      "100",
    ]);
    expectMoneyError(() => convert(0, "0", 2, 2), "invalid_rate");
    expectMoneyError(() => convert(100, "1", -1, 2), "invalid_exponent", ["100"]);
    expectMoneyError(() => convert(100, "1", 2, 19), "invalid_exponent", ["100"]);
    expectMoneyError(() => convert(100, "1", 1.5, 2), "invalid_exponent", ["100"]);
    expectMoneyError(() => convert(12.5, "1", 2, 2), "not_safe_integer", ["12.5"]);
    expectMoneyError(() => convert(TWO_53, "1", 2, 2), "not_safe_integer", [String(TWO_53)]);
  });
});

describe("[control:P7-DECIMAL] decimalToMinor and minorToDecimal", () => {
  test("converts exact decimals and float traps across exponents 0, 2, 3 and 18", () => {
    expect(decimalToMinor("12.34", 2)).toBe(1234);
    expect(decimalToMinor("12.3", 2)).toBe(1230);
    expect(decimalToMinor("12", 2)).toBe(1200);
    expect(decimalToMinor("-12.34", 2)).toBe(-1234);
    expect(decimalToMinor("0.1", 2)).toBe(10);
    expect(decimalToMinor("0.29", 2)).toBe(29);
    expect(decimalToMinor("19.99", 2)).toBe(1999);
    expect(decimalToMinor("12.3400", 2)).toBe(1234);
    expect(decimalToMinor("12.000", 0)).toBe(12);
    expect(decimalToMinor("1.005", 3)).toBe(1005);
    expect(decimalToMinor("0.000000000000000001", 18)).toBe(1);
    expect(decimalToMinor("90071992547409.91", 2)).toBe(MAX);
    expect(decimalToMinor("-90071992547409.91", 2)).toBe(-MAX);
    expect(Object.is(decimalToMinor("-0", 2), 0)).toBe(true);
    expect(Object.is(decimalToMinor("-0.00", 2), 0)).toBe(true);
  });

  test("formats minor units back to canonical decimal strings and round-trips", () => {
    expect(minorToDecimal(0, 0)).toBe("0");
    expect(minorToDecimal(-0, 0)).toBe("0");
    expect(minorToDecimal(0, 2)).toBe("0.00");
    expect(minorToDecimal(-0, 2)).toBe("0.00");
    expect(minorToDecimal(5, 2)).toBe("0.05");
    expect(minorToDecimal(-5, 2)).toBe("-0.05");
    expect(minorToDecimal(1234, 2)).toBe("12.34");
    expect(minorToDecimal(-1234, 2)).toBe("-12.34");
    expect(minorToDecimal(100, 0)).toBe("100");
    expect(minorToDecimal(-100, 0)).toBe("-100");
    expect(minorToDecimal(1000, 3)).toBe("1.000");
    expect(minorToDecimal(1, 18)).toBe("0.000000000000000001");
    expect(minorToDecimal(MAX, 2)).toBe("90071992547409.91");
    expect(minorToDecimal(-MAX, 2)).toBe("-90071992547409.91");

    for (const exp of [0, 2, 3, 6, 18]) {
      for (const amount of [0, 1, -1, 42, -42, 100000, -100000, MAX, -MAX]) {
        expect(decimalToMinor(minorToDecimal(amount, exp), exp)).toBe(amount);
      }
    }
  });

  test("refuses malformed decimals, excess precision, overflow and bad exponents without leaking amounts", () => {
    for (const bad of ["", " 1", "1 ", "+1", ".5", "1.", "1e2", "1,23", "NaN", "Infinity"]) {
      expectMoneyError(() => decimalToMinor(bad, 2), "invalid_decimal", bad === "" ? [] : [bad]);
    }
    expectMoneyError(
      () => Reflect.apply(decimalToMinor, undefined, [12.34, 2]),
      "invalid_decimal",
      ["12.34"],
    );
    expectMoneyError(() => decimalToMinor("12.345", 2), "excess_precision", ["12.345"]);
    expectMoneyError(() => decimalToMinor("12.5", 0), "excess_precision", ["12.5"]);
    expectMoneyError(() => decimalToMinor("-0.0001", 3), "excess_precision", ["0.0001"]);
    expectMoneyError(() => decimalToMinor("90071992547409.92", 2), "out_of_range", [
      "90071992547409.92",
    ]);
    expectMoneyError(() => decimalToMinor("-90071992547409.92", 2), "out_of_range", [
      "90071992547409.92",
    ]);
    expectMoneyError(() => decimalToMinor("9007199254740992", 0), "out_of_range", [
      "9007199254740992",
    ]);
    expectMoneyError(() => decimalToMinor("10.00", -1), "invalid_exponent", ["10.00"]);
    expectMoneyError(() => decimalToMinor("10.00", 19), "invalid_exponent", ["10.00"]);
    expectMoneyError(() => minorToDecimal(12.5, 2), "not_safe_integer", ["12.5"]);
    expectMoneyError(() => minorToDecimal(TWO_53, 2), "not_safe_integer", [String(TWO_53)]);
    expectMoneyError(() => minorToDecimal(100, -1), "invalid_exponent", ["100"]);
    expectMoneyError(() => minorToDecimal(100, 19), "invalid_exponent", ["100"]);
  });
});

describe("packages/ledger/src/money purity", () => {
  test("has no I/O imports, clock, environment, randomness or float parsing", () => {
    const dir = import.meta.dir;
    const sources = readdirSync(dir).filter(
      (name) => name.endsWith(".ts") && !name.endsWith(".test.ts"),
    );
    expect(sources.length).toBeGreaterThan(0);
    const forbidden = [
      /@sumdoor\/db/,
      /@sumdoor\/supabase/,
      /\bnode:/,
      /\bfetch\s*\(/,
      /\bparseFloat\b/,
      /\bDate\b/,
      /\bprocess\.env\b/,
      /\bMath\.random\b/,
    ];
    for (const file of sources) {
      const content = readFileSync(join(dir, file), "utf8");
      for (const pattern of forbidden) {
        expect(content).not.toMatch(pattern);
      }
    }
  });
});
