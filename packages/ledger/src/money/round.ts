import { MoneyError } from "./errors";

/** Rounds the exact quotient `numerator / denominator` to the nearest bigint, ties to even. */
export function roundHalfEven(numerator: bigint, denominator: bigint): bigint {
  if (typeof numerator !== "bigint" || typeof denominator !== "bigint") {
    throw new MoneyError("not_bigint", "numerator and denominator must be bigints");
  }
  if (denominator <= 0n) {
    throw new MoneyError("non_positive_denominator", "denominator must be positive");
  }
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  if (remainder === 0n) {
    return quotient;
  }
  const twiceAbsRemainder = (remainder < 0n ? -remainder : remainder) * 2n;
  if (twiceAbsRemainder < denominator) {
    return quotient;
  }
  const step = numerator < 0n ? -1n : 1n;
  if (twiceAbsRemainder > denominator) {
    return quotient + step;
  }
  return quotient % 2n === 0n ? quotient : quotient + step;
}
