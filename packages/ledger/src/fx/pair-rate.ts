import { roundHalfEven } from "../money/round";

const RATE_DECIMALS = 10;
const RATE_SCALE = 10n ** BigInt(RATE_DECIMALS);
const MAX_SCALED_RATE = 10n ** 20n - 1n;
const RATE = /^(\d{1,10})(?:\.(\d{1,10}))?$/;

function scaledRate(rate: string): bigint {
  const match = RATE.exec(rate);
  const scaled =
    match === null ? 0n : BigInt(`${match[1]}${(match[2] ?? "").padEnd(RATE_DECIMALS, "0")}`);
  if (scaled === 0n) {
    throw new RangeError("a rate must be a positive decimal string that numeric(20,10) holds");
  }
  return scaled;
}

/**
 * Gives the units of the quote currency that one unit of the base currency buys (I10).
 * It takes the two EUR rates of one date. It rounds once to ten decimals, a tie to the even digit.
 * It gives null for a rate that numeric(20,10) cannot hold.
 */
export function pairRate(rates: {
  readonly baseRate: string;
  readonly quoteRate: string;
}): string | null {
  const scaled = roundHalfEven(
    scaledRate(rates.quoteRate) * RATE_SCALE,
    scaledRate(rates.baseRate),
  );
  if (scaled === 0n || scaled > MAX_SCALED_RATE) return null;
  const digits = scaled.toString().padStart(RATE_DECIMALS + 1, "0");
  return `${digits.slice(0, -RATE_DECIMALS)}.${digits.slice(-RATE_DECIMALS)}`;
}
