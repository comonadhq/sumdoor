// The repository runs one drizzle-kit command with this file: `pull`, through `bun run schema:derive`
// and `bun run schema:drift` (tooling/stack/derive-schema.ts), which pass the database URL and a
// temporary output directory. SQL is the schema's source (ADR 0003 D5): `generate`, `migrate`, `push`,
// `drop`, `export` and `up` work from TypeScript towards the database, so they are refused here,
// before they connect.
import { defineConfig } from "drizzle-kit";

const REFUSED_COMMANDS = new Set(["generate", "migrate", "push", "drop", "export", "up"]);
const command = process.argv.slice(2).find((arg) => REFUSED_COMMANDS.has(arg));
if (command !== undefined) {
  throw new Error(
    `drizzle-kit ${command} is refused: SQL in packages/supabase/supabase/schemas is the schema's source and packages/db/src/schema is derived from it (ADR 0003 D5). Run \`bun run schema:derive\`.`,
  );
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is unset: run drizzle-kit through \`bun run schema:derive\``);
  }
  return value;
}

export default defineConfig({
  dialect: "postgresql",
  dbCredentials: { url: required("NECH_DRIZZLE_URL") },
  out: required("NECH_DRIZZLE_OUT"),
  // The schemas the derived files cover; `util` holds functions only, and Supabase's own schemas are
  // never derived.
  schemaFilter: ["public", "private"],
  // Property keys in camelCase (`amountMinor`), the spelling the doors use (ADR 0006).
  introspect: { casing: "camel" },
});
