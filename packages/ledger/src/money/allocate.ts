import { assertSafeInteger, MoneyError } from "./errors";

type RemainderEntry = {
  readonly index: number;
  readonly remainder: bigint;
};

/** Splits integer minor units across non-negative weights by largest remainder, ties to earlier. */
export function allocate(total: number, weights: readonly number[]): number[] {
  const safeTotal = assertSafeInteger(total, "total");
  if (!Array.isArray(weights) || weights.length === 0) {
    throw new MoneyError("invalid_weights", "weights must be a non-empty list");
  }
  const parsedWeights: bigint[] = [];
  let weightSum = 0n;
  for (const weight of weights) {
    if (typeof weight !== "number" || !Number.isSafeInteger(weight) || weight < 0) {
      throw new MoneyError("invalid_weights", "each weight must be a non-negative safe integer");
    }
    const bigWeight = BigInt(weight);
    parsedWeights.push(bigWeight);
    weightSum += bigWeight;
  }
  if (weightSum === 0n) {
    throw new MoneyError("invalid_weights", "weights must have a positive sum");
  }
  if (safeTotal === 0) {
    return parsedWeights.map(() => 0);
  }

  const negative = safeTotal < 0;
  const magnitude = BigInt(negative ? -safeTotal : safeTotal);
  const bases: bigint[] = [];
  const remainders: RemainderEntry[] = [];
  let distributed = 0n;

  for (const [index, weight] of parsedWeights.entries()) {
    if (weight === 0n) {
      bases.push(0n);
      continue;
    }
    const scaled = magnitude * weight;
    const base = scaled / weightSum;
    const remainder = scaled % weightSum;
    bases.push(base);
    distributed += base;
    if (remainder > 0n) {
      remainders.push({ index, remainder });
    }
  }

  remainders.sort((a, b) => {
    if (b.remainder > a.remainder) return 1;
    if (b.remainder < a.remainder) return -1;
    return a.index - b.index;
  });

  const leftover = Number(magnitude - distributed);
  for (let i = 0; i < leftover; i += 1) {
    const entry = remainders[i];
    if (entry === undefined) break;
    const current = bases[entry.index];
    if (current !== undefined) {
      bases[entry.index] = current + 1n;
    }
  }

  return bases.map((base) => {
    const part = Number(base);
    if (part === 0) return 0;
    return negative ? -part : part;
  });
}
