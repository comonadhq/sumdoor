import { assertExponent, assertSafeInteger, bigintToSafeNumber, MoneyError } from "./errors";

const SIGNED_DECIMAL = /^-?\d+(?:\.\d+)?$/;

/** Parses a plain base-10 decimal string into exact safe-integer minor units without rounding. */
export function decimalToMinor(decimal: string, exponent: number): number {
  const safeExp = assertExponent(exponent);
  if (typeof decimal !== "string" || !SIGNED_DECIMAL.test(decimal)) {
    throw new MoneyError("invalid_decimal", "decimal must be a plain base-10 decimal string");
  }
  const negative = decimal.startsWith("-");
  const unsigned = negative ? decimal.slice(1) : decimal;
  const dot = unsigned.indexOf(".");
  const intPart = dot === -1 ? unsigned : unsigned.slice(0, dot);
  const fracPart = dot === -1 ? "" : unsigned.slice(dot + 1);

  if (fracPart.length > safeExp) {
    const extra = fracPart.slice(safeExp);
    for (let i = 0; i < extra.length; i += 1) {
      if (extra[i] !== "0") {
        throw new MoneyError(
          "excess_precision",
          "decimal has non-zero digits beyond the currency exponent",
        );
      }
    }
  }

  const keptFrac = fracPart.slice(0, safeExp).padEnd(safeExp, "0");
  const magnitude = BigInt(intPart + keptFrac);
  const signed = negative ? -magnitude : magnitude;
  return bigintToSafeNumber(signed);
}

/** Formats safe-integer minor units as a canonical base-10 decimal string with `.` as the mark. */
export function minorToDecimal(amountMinor: number, exponent: number): string {
  const safeAmount = assertSafeInteger(amountMinor, "amountMinor");
  const safeExp = assertExponent(exponent);
  if (safeAmount === 0) {
    return safeExp === 0 ? "0" : `0.${"0".repeat(safeExp)}`;
  }
  const negative = safeAmount < 0;
  const digits = BigInt(negative ? -safeAmount : safeAmount).toString();
  if (safeExp === 0) {
    return negative ? `-${digits}` : digits;
  }
  const padded = digits.padStart(safeExp + 1, "0");
  const splitAt = padded.length - safeExp;
  const formatted = `${padded.slice(0, splitAt)}.${padded.slice(splitAt)}`;
  return negative ? `-${formatted}` : formatted;
}
