import { assertExponent, assertSafeInteger, bigintToSafeNumber, MoneyError } from "./errors";
import { roundHalfEven } from "./round";

const POSITIVE_DECIMAL = /^\d+(?:\.\d+)?$/;

/** Converts integer minor units across currency exponents using one final half-even rounding. */
export function convert(
  amountMinor: number,
  rate: string,
  expSrc: number,
  expBase: number,
): number {
  const safeAmount = assertSafeInteger(amountMinor, "amountMinor");
  const safeSrc = assertExponent(expSrc);
  const safeBase = assertExponent(expBase);
  if (typeof rate !== "string" || !POSITIVE_DECIMAL.test(rate)) {
    throw new MoneyError("invalid_rate", "rate must be a positive decimal string");
  }
  const dot = rate.indexOf(".");
  const intPart = dot === -1 ? rate : rate.slice(0, dot);
  const fracPart = dot === -1 ? "" : rate.slice(dot + 1);
  const rateDigits = BigInt(intPart + fracPart);
  if (rateDigits <= 0n) {
    throw new MoneyError("invalid_rate", "rate must be a positive decimal string");
  }
  if (safeAmount === 0) {
    return 0;
  }

  const power = safeBase - safeSrc - fracPart.length;
  const product = BigInt(safeAmount) * rateDigits;
  const rounded =
    power >= 0 ? product * 10n ** BigInt(power) : roundHalfEven(product, 10n ** BigInt(-power));
  return bigintToSafeNumber(rounded);
}
