// The database the packages/db tests run against: DATABASE_URL when the environment sets it, else
// the default stack's API login (docs/DEPLOYMENT.md §5.5). Under `bun run test` the variable reaches
// these tests because packages/db/turbo.json passes it through (tooling/toolchain.test.ts holds it).
// The tests create only temporary tables and read the catalog, so `sumdoor_api`, which holds no table
// privilege, is enough.
import postgres from "postgres";

export const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://sumdoor_api:sumdoor_api@127.0.0.1:54822/postgres";

/** A one-connection client (temporary tables live on one session), checked before any test runs. */
export async function connect(): Promise<postgres.Sql> {
  const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => {}, connect_timeout: 5 });
  try {
    await sql`select 1`;
  } catch (e) {
    await sql.end({ timeout: 1 });
    const host = new URL(DATABASE_URL).host;
    throw new Error(
      `\`select 1\` failed at ${host} (${e instanceof Error ? e.message : String(e)}): if no local stack runs, start a lane with \`bun run stack:new <lane>\`, or the default stack in the main checkout with \`bun run dev-bootstrap\``,
    );
  }
  return sql;
}
