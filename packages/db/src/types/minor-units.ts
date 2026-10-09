// Money amounts (ADR 0003 D2): SQL `bigint` minor units ⇄ a JS `number`. Every amount column is
// `<name>_minor bigint` (ADR 0003 D1), and this is the only Drizzle type that reads or writes one, so no
// `BigInt` ever reaches tRPC, REST, MCP or the CLI. A value outside ±(2^53 − 1) cannot be held exactly
// by a JS number: reading one throws instead of rounding, and writing one throws before the query runs.
// ±(2^53 − 1) minor units is about 90 trillion GBP. The guards are exact-integer.ts's, shared with
// safeInteger(), the type of every bigint that is not money.
import { customType } from "drizzle-orm/pg-core";
import { exactIntegerGuards } from "./exact-integer";

export class MinorUnitsError extends RangeError {
  override name = "MinorUnitsError";
}

const guards = exactIntegerGuards("minorUnits", "amount", (m) => new MinorUnitsError(m));

/** A bigint as the driver returns it (postgres.js gives int8 as a string) → an exact JS number. */
export const minorUnitsFromDriver = guards.fromDriver;

/** A JS number → the decimal text Postgres reads as a bigint; refuses anything but a safe integer. */
export const minorUnitsToDriver = guards.toDriver;

/** `minorUnits("amount_minor")`: a `bigint` column read and written as an exact JS number. */
export const minorUnits = customType<{ data: number; driverData: string }>({
  dataType: () => "bigint",
  // Passed as they are, not wrapped: the derivation tells minorUnits() from safeInteger() — both
  // `bigint` — by these functions (tooling/stack/derive-schema.ts, `modelOf`).
  fromDriver: minorUnitsFromDriver,
  toDriver: minorUnitsToDriver,
});
