// `jsonb` ⇄ the JSON value postgres.js has already parsed (AGENTS.md §9, "drizzle's jsonb column
// re-parses a jsonb STRING"). Drizzle's own `jsonb()` runs `JSON.parse` on any string it receives, so
// a stored jsonb string such as "1968" would come back as the number 1968; this type hands back
// exactly what the driver parsed. It relies on postgres.js's default jsonb parser, which the Drizzle
// postgres-js driver leaves in place. Writes are serialised once, as Drizzle's `jsonb()` does. A value
// read from jsonb is `unknown` until a zod schema at the door narrows it.
import { customType } from "drizzle-orm/pg-core";

export const jsonbValue = customType<{ data: unknown; driverData: unknown }>({
  dataType: () => "jsonb",
  fromDriver: (value) => value,
  toDriver: (value) => JSON.stringify(value),
});
