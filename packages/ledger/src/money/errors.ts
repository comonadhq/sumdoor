export const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
export const MIN_EXPONENT = 0;
export const MAX_EXPONENT = 18;

export type MoneyErrorCode =
  | "not_safe_integer"
  | "not_bigint"
  | "invalid_exponent"
  | "invalid_weights"
  | "invalid_rate"
  | "non_positive_denominator"
  | "invalid_decimal"
  | "excess_precision"
  | "out_of_range";

/** Refusal thrown by `@sumdoor/ledger/money` without leaking input or output amounts (ADR 0022 D8). */
export class MoneyError extends RangeError {
  override readonly name = "MoneyError";
  readonly code: MoneyErrorCode;

  constructor(code: MoneyErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export function assertSafeInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new MoneyError("not_safe_integer", `${label} must be a safe integer`);
  }
  return value === 0 ? 0 : value;
}

export function assertExponent(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < MIN_EXPONENT ||
    value > MAX_EXPONENT
  ) {
    throw new MoneyError("invalid_exponent", "exponent must be an integer between 0 and 18");
  }
  return value === 0 ? 0 : value;
}

export function bigintToSafeNumber(value: bigint): number {
  if (value > MAX_SAFE_BIGINT || value < -MAX_SAFE_BIGINT) {
    throw new MoneyError("out_of_range", "amount is outside the safe integer range");
  }
  return value === 0n ? 0 : Number(value);
}
