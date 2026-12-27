export type DatabaseRefusal = { readonly sqlstate: string; readonly constraint: string | null };

export function databaseRefusalOf(error: unknown): DatabaseRefusal | null {
  const seen = new Set<unknown>();
  for (let at: unknown = error; at instanceof Error && !seen.has(at); at = at.cause) {
    seen.add(at);
    if (at.name === "PostgresError" && "code" in at && typeof at.code === "string") {
      const constraint = "constraint_name" in at ? at.constraint_name : undefined;
      return {
        sqlstate: at.code,
        constraint: typeof constraint === "string" ? constraint : null,
      };
    }
  }
  return null;
}

export const sqlstateOf = (error: unknown): string | null =>
  databaseRefusalOf(error)?.sqlstate ?? null;
