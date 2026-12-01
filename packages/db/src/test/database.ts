// Default stack `sumdoor_api` fallback when `DATABASE_URL` is unset (ADR 0009 D4).
// Role-scoped tests use `roles.ts`; local loopback `ANALYZE` tests use `owner.ts`.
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
