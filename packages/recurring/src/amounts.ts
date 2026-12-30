import type { HistoryRow } from "./types";

export const membershipTolerancePct = 25;
const fixedSeed = 2;
const variableSeed = 40;

type Variation = Pick<HistoryRow, "amountAgnostic" | "variableAmount">;

export function tolerancePct(price: Variation, count: number, total: bigint, squares: bigint) {
  if (price.amountAgnostic) return variableSeed;
  if (count < 3) return price.variableAmount ? variableSeed : fixedSeed;

  // Compare squared percentages to round the population CV up without converting money to floats.
  const squaredTotal = total * total;
  const variance = (BigInt(count) * squares - squaredTotal) * 10000n;
  let low = fixedSeed;
  let high = variableSeed;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (BigInt(mid * mid) * squaredTotal < variance) low = mid + 1;
    else high = mid;
  }
  return low;
}
