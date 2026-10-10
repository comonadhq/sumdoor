// The guards every `bigint` column type shares (ADR 0003 D2): Postgres's int8 text ⇄ an exact JS
// number. A value outside ±(2^53 − 1) cannot be held exactly by a JS number, so reading one throws
// instead of rounding and writing one throws before the query runs; `-0` is written and read as 0.
// minorUnits() (money) and safeInteger() (every other bigint) are built from these and differ only in
// their error class and in the name and noun their messages carry ("amount", "value"), so no `BigInt`
// ever reaches a door through either.

// What Postgres prints for a bigint: an optional minus sign and decimal digits, nothing else.
const BIGINT_TEXT = /^-?\d+$/;

export interface ExactIntegerGuards {
  /** A bigint as the driver returns it (postgres.js gives int8 as a string) → an exact JS number. */
  fromDriver: (value: unknown) => number;
  /** A JS number → the decimal text Postgres reads as a bigint; refuses anything but a safe integer. */
  toDriver: (value: unknown) => string;
}

/** The guards for one column type: `type` names it in every message, `fail` builds its error. */
export function exactIntegerGuards(
  type: string,
  what: string,
  fail: (message: string) => RangeError,
): ExactIntegerGuards {
  return {
    fromDriver(value) {
      const text = typeof value === "bigint" || typeof value === "number" ? String(value) : value;
      if (typeof text !== "string" || !BIGINT_TEXT.test(text)) {
        throw fail(`${type}: ${String(value)} is not an integer ${what}`);
      }
      const n = Number(text);
      if (!Number.isSafeInteger(n)) {
        throw fail(
          `${type}: ${text} is outside ±(2^53 − 1) and cannot be read as an exact number (ADR 0003 D2)`,
        );
      }
      return n === 0 ? 0 : n;
    },
    toDriver(value) {
      if (typeof value !== "number" || !Number.isSafeInteger(value)) {
        throw fail(
          `${type}: ${String(value)} is not an integer ${what} within ±(2^53 − 1) (ADR 0003 D2)`,
        );
      }
      return String(value === 0 ? 0 : value);
    },
  };
}
