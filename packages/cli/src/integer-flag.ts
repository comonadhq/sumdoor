import { InvalidArgumentError } from "commander";

const BASE_10_INTEGER = /^-?\d+$/;

export function parseIntegerFlag(raw: string): number {
  const value = Number(raw);
  if (!BASE_10_INTEGER.test(raw) || !Number.isSafeInteger(value)) {
    throw new InvalidArgumentError(
      `Give a base-10 integer from ${Number.MIN_SAFE_INTEGER} to ${Number.MAX_SAFE_INTEGER}.`,
    );
  }
  return value;
}
