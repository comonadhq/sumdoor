// Data API exposure (DS-75): the local stack's PostgREST exposes no table schema, so a User's JWT
// reaches `public` only through the doors (tRPC to the API), never straight over /rest/v1 — where the
// column grants a door needs would let the User skip the door's checks. `private` is never exposed
// (ADR 0009). The hosted project's Data API setting matches it (B04).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const CONFIG = resolve(import.meta.dir, "../packages/supabase/supabase/config.toml");

type SupabaseConfig = { api?: { schemas?: unknown } };

describe("Supabase Data API exposure", () => {
  test("[api] schemas exposes graphql_public only, never public or private", () => {
    const config = Bun.TOML.parse(readFileSync(CONFIG, "utf8")) as SupabaseConfig;
    expect(config.api?.schemas).toEqual(["graphql_public"]);
  });
});
