// Every `bigint` that is not money (ADR 0003 D1 keeps `<name>_minor bigint` for money): a count or a
// measure such as B24's `messages.gateway_cost_micro_usd`. SQL `bigint` ⇄ an exact JS `number`, with
// minorUnits()'s guards (exact-integer.ts): a value outside ±(2^53 − 1) throws on read and on write
// rather than rounding, and no `BigInt` reaches a door. It is a separate type so that `minorUnits()`
// keeps meaning money: the derivation maps a bigint by its column name — `*_minor` → minorUnits(),
// any other → safeInteger() (tooling/stack/derive-schema.ts). Not a `bigint` identity column: Drizzle
// 0.45.3 gives a custom type no identity builder, so the derivation refuses one by name.
import { customType } from "drizzle-orm/pg-core";
import { exactIntegerGuards } from "./exact-integer";

export class SafeIntegerError extends RangeError {
  override name = "SafeIntegerError";
}

const guards = exactIntegerGuards("safeInteger", "value", (m) => new SafeIntegerError(m));

/** A bigint as the driver returns it (postgres.js gives int8 as a string) → an exact JS number. */
export const safeIntegerFromDriver = guards.fromDriver;

/** A JS number → the decimal text Postgres reads as a bigint; refuses anything but a safe integer. */
export const safeIntegerToDriver = guards.toDriver;

/** `safeInteger("row_count")`: a `bigint` that is not money, read and written as an exact JS number. */
export const safeInteger = customType<{ data: number; driverData: string }>({
  dataType: () => "bigint",
  // Passed as they are, not wrapped: see minor-units.ts.
  fromDriver: safeIntegerFromDriver,
  toDriver: safeIntegerToDriver,
});
