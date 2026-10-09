// The database the packages/db tests run against: DATABASE_URL when set (a lane's .env), else the
// default stack's API login (docs/DEPLOYMENT.md §5.5). The tests create only temporary tables and
// read the catalog, so `nech_api`, which holds no table privilege, is enough.
import postgres from "postgres";

export const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://nech_api:nech_api@127.0.0.1:54822/postgres";

/** A one-connection client (temporary tables live on one session), checked before any test runs. */
export async function connect(): Promise<postgres.Sql> {
  const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => {}, connect_timeout: 5 });
  try {
    await sql`select 1`;
  } catch (e) {
    await sql.end({ timeout: 1 });
    const host = new URL(DATABASE_URL).host;
    throw new Error(
      `the local stack at ${host} is not reachable (${e instanceof Error ? e.message : String(e)}): start it with \`cd packages/supabase && supabase start\``,
    );
  }
  return sql;
}
