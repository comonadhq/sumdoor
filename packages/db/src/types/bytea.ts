// `bytea` ⇄ bytes. Drizzle 0.45 has no `bytea` builder and `drizzle-kit pull` leaves the column
// untyped, so the derived schema maps it here (`private.provider_credentials`'s encrypted tokens).
// postgres.js reads a bytea as a Buffer and writes a Buffer as one.
//
// Through a relational nested read too. Drizzle 0.45's relational queries (RQB v1) build a nested
// `with:` relation as `json_build_array(...)`, which is read through `JSON.parse` (fx-rate.ts), so a
// bytea arrives here as the hex text Postgres prints for it, `\x00ff`. Every byte is in that text,
// so it is decoded. Anything else — a number, or text in another form, which
// `bytea_output = escape` would give — throws ByteaError rather than become bytes the row never
// held: `new Uint8Array("\\x00ff")` is an empty array and `new Uint8Array(5)` is five zero bytes. The
// message says what arrived by its type and length, never its content, which is ciphertext. Measured
// on drizzle-orm 0.45.3; round-trip.test.ts holds both reads.
//
// That refusal is the nested read's alone. On a core select postgres.js (3.4.9) reads the text
// Postgres sends as hex before this type sees it, whatever `bytea_output` is, so under `escape` the
// Buffer that arrives here need not hold the stored bytes, and nothing throws: the four bytes of
// `abcd` arrived as the one byte 0xcd. The stack runs the default, `hex`, and nothing in this
// package sets or checks the setting.
import { customType } from "drizzle-orm/pg-core";

// What Postgres prints for a bytea under `bytea_output = hex`, its default: `\x`, then two lower-case
// hex digits for each byte. The digits are matched as one run and their number checked beside it,
// never as a repeated pair. This file first matched them as `((?:[0-9a-f]{2})*)`, and on bun 1.4.2
// that stops matching valid hex text at 1,671,167 pairs on macOS arm64 and at 1,622,016 on Linux
// arm64 (without the capture group at 2,088,959 and 2,064,383), so a bytea of that size was refused
// as not hex text. round-trip.test.ts decodes 3,000,000 bytes, past all four.
const HEX_TEXT = /^\\x[0-9a-f]*$/;
const isHexText = (value: string) => value.length % 2 === 0 && HEX_TEXT.test(value);

export class ByteaError extends TypeError {
  override name = "ByteaError";
}

/** A bytea as the driver returns it → its bytes: a Buffer from a core select, hex text from a nested read. */
export function byteaFromDriver(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (typeof value === "string" && isHexText(value)) {
    return new Uint8Array(Buffer.from(value.slice(2), "hex"));
  }
  const arrived =
    typeof value === "string"
      ? `a string of ${value.length} characters`
      : `a value of type ${typeof value}`;
  throw new ByteaError(`bytea: ${arrived} is neither bytes nor Postgres's hex text (\\x…)`);
}

export const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => "bytea",
  fromDriver: (value) => byteaFromDriver(value),
  toDriver: (value) => Buffer.from(value.buffer, value.byteOffset, value.byteLength),
});
