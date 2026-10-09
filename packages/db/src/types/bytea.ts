// `bytea` ⇄ bytes. Drizzle 0.45 has no `bytea` builder and `drizzle-kit pull` leaves the column
// untyped, so the derived schema maps it here (`private.provider_credentials`'s encrypted tokens).
// postgres.js reads a bytea as a Buffer and writes a Buffer as one.
import { customType } from "drizzle-orm/pg-core";

export const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => "bytea",
  fromDriver: (value) => new Uint8Array(value),
  toDriver: (value) => Buffer.from(value.buffer, value.byteOffset, value.byteLength),
});
